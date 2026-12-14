import React, { FC, useEffect, useRef, useState } from 'react';
import type { GoogleGenAI } from '@google/genai';
import { toast } from 'react-toastify';
import { ColorsState, ImageAsset, LogoState, PreferencesState, SavedCharacter } from '../../types';
import { generateDesign } from '../../core/services/ai-providers/gemini';
import { resizeThumbnailForSize } from '../../core/services/ai-providers/gemini/adapters/designService';
import { apiRequest, getAuthToken } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import { CREDIT_COSTS, deductCredits, hasEnoughCredits } from '../../services/payments/creditService';
import { triggerOutOfCreditsModal } from './OutOfCreditsModal';
import {
    saveImageToLibrary,
    SavedLaunchPackRecord,
    saveLaunchPack,
    fetchLaunchPacks,
    deleteLaunchPack,
    getAuthedLibraryFileUrl,
} from '../../services/libraryService';
import { exportOrShareFile, exportOrShareImage, exportOrShareImages, getApiBaseUrl, isNativeApp, notifySavedOnDevice } from '../../lib/capacitor';

const resolveApiUrl = (p: string) => `${getApiBaseUrl()}${p}`;
import { fileToBase64, imageUrlToBase64 } from '../../shared/utils/image-utils';
import { fetchTranscript } from '../../shared/utils/youtube-utils';

interface FullLaunchPackModalProps {
    ai: GoogleGenAI;
    savedCharacters: SavedCharacter[];
    logo: LogoState;
    colors: ColorsState;
    preferences: PreferencesState;
    defaultInput?: string;
    brandChannelName?: string;
    brandNicheBio?: string;
    onClose: () => void;
}

interface ClipHookIdea {
    title: string;
    hook: string;
    payoff: string;
    startRatio?: number;
    durationSec?: number;
    viralityScore?: number;
}

interface CarouselSlideResult {
    slideNumber: number;
    headline: string;
    caption: string;
    image?: ImageAsset;
    error?: string;
}

interface RenderedViralClip {
    id: string;
    title?: string;
    clip_url: string;
    start_time: number;
    end_time: number;
    duration?: number;
}

interface RepurposeJobState {
    jobId: string;
    status: string;
    progress: number;
    statusText: string;
    clips: RenderedViralClip[];
    error?: string;
}

interface LaunchPackResult {
    videoTopic: string;
    viralTitles: string[];
    thumbnails: { kind: 'improved' | 'concept'; label: string; headline: string; image?: ImageAsset; error?: string }[];
    shortsCover?: ImageAsset;
    shortsCoverError?: string;
    carouselSlides: CarouselSlideResult[];
    clipHooks: ClipHookIdea[];
    socialPosts: {
        instagram: string;
        twitter: string;
        linkedin: string;
        youtubePinned: string;
    };
    hashtags: string[];
}

interface PackChecklist {
    improvedThumb: boolean;
    newConceptThumb: boolean;
    shortsCover: boolean;
    promoCarousel: boolean;
    viralClips: boolean;
}

/** Extract up to 4 crisp JPEG frames from a local video file directly in the browser (fast, zero server wait). */
async function extractLocalVideoSnapshots(file: File): Promise<{ duration: number; snapshots: ImageAsset[] }> {
    return new Promise((resolve) => {
        const objectUrl = URL.createObjectURL(file);
        const video = document.createElement('video');
        video.preload = 'metadata';
        video.muted = true;
        video.playsInline = true;
        video.src = objectUrl;

        const finish = (duration: number, snapshots: ImageAsset[]) => {
            URL.revokeObjectURL(objectUrl);
            resolve({ duration, snapshots });
        };

        video.onerror = () => finish(0, []);

        video.onloadedmetadata = async () => {
            const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
            if (!duration) {
                finish(0, []);
                return;
            }
            const fractions = [0.14, 0.38, 0.62, 0.84];
            const snapshots: ImageAsset[] = [];
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');

            for (let i = 0; i < fractions.length; i++) {
                const targetTime = Math.min(Math.max(duration * fractions[i], 0.5), Math.max(duration - 0.5, 0.5));
                try {
                    await new Promise<void>((res, rej) => {
                        const timer = window.setTimeout(() => rej(new Error('seek timeout')), 4500);
                        video.onseeked = () => {
                            window.clearTimeout(timer);
                            res();
                        };
                        video.currentTime = targetTime;
                    });
                    if (ctx && video.videoWidth > 0 && video.videoHeight > 0) {
                        const maxW = 960;
                        const scale = Math.min(1, maxW / video.videoWidth);
                        canvas.width = Math.round(video.videoWidth * scale);
                        canvas.height = Math.round(video.videoHeight * scale);
                        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                        const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
                        snapshots.push({
                            id: `vid_snap_${i}_${Date.now()}`,
                            url: dataUrl,
                            base64: dataUrl.split(',')[1],
                            mimeType: 'image/jpeg',
                        });
                    }
                } catch {
                    // skip frame if seek fails
                }
            }
            finish(duration, snapshots);
        };
    });
}

export const FullLaunchPackModal: FC<FullLaunchPackModalProps> = ({
    ai,
    savedCharacters,
    logo,
    colors,
    preferences,
    defaultInput = '',
    brandChannelName,
    brandNicheBio,
    onClose,
}) => {
    const { user, refreshCredits } = useAuth();
    const videoFileInputRef = useRef<HTMLInputElement>(null);
    const faceFileInputRef = useRef<HTMLInputElement>(null);

    const [videoInput, setVideoInput] = useState(defaultInput);
    const [uploadedVideoFile, setUploadedVideoFile] = useState<File | null>(null);
    const [uploadedVideoDuration, setUploadedVideoDuration] = useState<number>(0);
    const [videoSnapshots, setVideoSnapshots] = useState<ImageAsset[]>([]);
    const [selectedCharIds, setSelectedCharIds] = useState<string[]>(() =>
        savedCharacters.length > 0 ? [savedCharacters[0].id] : []
    );
    const [customFacePhotos, setCustomFacePhotos] = useState<ImageAsset[]>([]);
    const [useVideoVisuals, setUseVideoVisuals] = useState(true);
    const [keepExactWords, setKeepExactWords] = useState(false);
    const [matchDesignAcrossFormats, setMatchDesignAcrossFormats] = useState(false);
    const [reloadingKey, setReloadingKey] = useState<string | null>(null);

    const packContextRef = useRef<{
        resolvedTopic: string;
        transcriptSnippet: string | null;
        snap0: ImageAsset | null;
        snap1: ImageAsset | null;
        snap2: ImageAsset | null;
        workingSnapshots: ImageAsset[];
        improvedScene: string;
        newConceptScene: string;
        shortsCoverScene: string;
        shortsCoverHeadline: string;
        carouselScenes: string[];
        heroDesignImage: ImageAsset | null;
    } | null>(null);

    const PHYSIQUE_IDENTITY_LOCK =
        'STRICT 100% IDENTITY & PHYSIQUE LOCK: Preserve the EXACT same real person across every asset — identical facial structure, eyes, nose, lips, skin tone, hair, age, AND exact real body build/physique (neck, shoulders, chest, torso, arms, weight, posture). NEVER slim, bulk up, alter body shape, swap faces, or make them look like a different person or plastic AI.';

    const [checklist, setChecklist] = useState<PackChecklist>({
        improvedThumb: true,
        newConceptThumb: true,
        shortsCover: true,
        promoCarousel: false,
        viralClips: false,
    });

    const [isExtractingVideo, setIsExtractingVideo] = useState(false);
    const [extractedYouTube, setExtractedYouTube] = useState<{
        url: string;
        title: string;
        thumbnail: ImageAsset | null;
        transcript: string | null;
    } | null>(null);

    const [isGenerating, setIsGenerating] = useState(false);
    const [stageText, setStageText] = useState('');
    const [activeTab, setActiveTab] = useState<'thumbnails' | 'shorts' | 'carousel' | 'promo'>('thumbnails');
    const [pack, setPack] = useState<LaunchPackResult | null>(null);
    const [repurposeJob, setRepurposeJob] = useState<RepurposeJobState | null>(null);
    const [savedPacks, setSavedPacks] = useState<SavedLaunchPackRecord[]>([]);
    const [showSavedPacks, setShowSavedPacks] = useState(false);
    const [isLoadingSavedPacks, setIsLoadingSavedPacks] = useState(false);
    const [currentPackId, setCurrentPackId] = useState<string | null>(null);
    const currentPackIdRef = useRef<string | null>(null);
    const savedLibraryUrlsRef = useRef<Record<string, string>>({});
    const activeRepurposeJobIdRef = useRef<string | undefined>(undefined);
    const [showYtFeedPreview, setShowYtFeedPreview] = useState(false);
    const [ytFeedDarkMode, setYtFeedDarkMode] = useState(true);

    const refreshSavedPacksList = async () => {
        if (!user) return;
        setIsLoadingSavedPacks(true);
        try {
            const res = await fetchLaunchPacks();
            setSavedPacks(Array.isArray(res?.packs) ? res.packs : []);
        } catch {
            // silent ignore when offline
        } finally {
            setIsLoadingSavedPacks(false);
        }
    };

    useEffect(() => {
        if (user) {
            refreshSavedPacksList();
        }
    }, [user]);

    const persistPackToAccount = async (packToSave: LaunchPackResult, jobIdOverride?: string) => {
        if (!user) return;
        try {
            const urls = savedLibraryUrlsRef.current;
            const ctx = packContextRef.current;
            const lightweightPack = {
                videoTopic: packToSave.videoTopic,
                viralTitles: packToSave.viralTitles,
                thumbnails: packToSave.thumbnails.map((t, idx) => ({
                    kind: t.kind,
                    label: t.label,
                    headline: t.headline,
                    libraryUrl: urls[`thumb_${idx}`] || undefined,
                })),
                shortsCoverLibraryUrl: urls.shorts || undefined,
                carouselSlides: packToSave.carouselSlides.map((s, idx) => ({
                    slideNumber: s.slideNumber,
                    headline: s.headline,
                    caption: s.caption,
                    libraryUrl: urls[`slide_${idx}`] || undefined,
                })),
                clipHooks: packToSave.clipHooks,
                socialPosts: packToSave.socialPosts,
                hashtags: packToSave.hashtags,
                topicContext: ctx
                    ? {
                          resolvedTopic: ctx.resolvedTopic,
                          improvedScene: ctx.improvedScene,
                          newConceptScene: ctx.newConceptScene,
                          shortsCoverScene: ctx.shortsCoverScene,
                          shortsCoverHeadline: ctx.shortsCoverHeadline,
                          carouselScenes: ctx.carouselScenes,
                      }
                    : undefined,
            };
            const res = await saveLaunchPack({
                id: currentPackIdRef.current || undefined,
                topic: packToSave.videoTopic,
                pack_data: lightweightPack,
                repurpose_job_id: jobIdOverride ?? activeRepurposeJobIdRef.current,
            });
            if (res?.id) {
                currentPackIdRef.current = res.id;
                setCurrentPackId(res.id);
                refreshSavedPacksList();
            }
        } catch {
            // non-blocking persistence
        }
    };

    const handleOpenSavedPack = async (record: SavedLaunchPackRecord) => {
        const d = record.pack_data || {};
        const nextUrls: Record<string, string> = {};
        const mkSavedImg = (libUrl?: string, tag?: string): ImageAsset | undefined => {
            if (!libUrl) return undefined;
            if (tag) nextUrls[tag] = libUrl;
            return {
                id: `saved_${record.id}_${tag || 'img'}`,
                base64: '',
                mimeType: 'image/png',
                url: getAuthedLibraryFileUrl(libUrl),
            };
        };

        const restoredThumbnails: LaunchPackResult['thumbnails'] = Array.isArray(d.thumbnails)
            ? d.thumbnails.map((t: any, idx: number) => ({
                  kind: t.kind === 'concept' ? 'concept' : 'improved',
                  label: String(t.label || 'Thumbnail'),
                  headline: String(t.headline || ''),
                  image: mkSavedImg(t.libraryUrl, `thumb_${idx}`),
              }))
            : [];
        const restoredShortsCover = mkSavedImg(d.shortsCoverLibraryUrl, 'shorts');
        const restoredSlides: CarouselSlideResult[] = Array.isArray(d.carouselSlides)
            ? d.carouselSlides.map((s: any, idx: number) => ({
                  slideNumber: Number(s.slideNumber || idx + 1),
                  headline: String(s.headline || ''),
                  caption: String(s.caption || ''),
                  image: mkSavedImg(s.libraryUrl, `slide_${idx}`),
              }))
            : [];

        savedLibraryUrlsRef.current = nextUrls;
        currentPackIdRef.current = record.id;
        setCurrentPackId(record.id);
        activeRepurposeJobIdRef.current = record.repurpose_job_id || undefined;

        const restoredPack: LaunchPackResult = {
            videoTopic: String(d.videoTopic || record.topic || 'Saved Launch Pack'),
            viralTitles: Array.isArray(d.viralTitles) ? d.viralTitles.map(String) : [record.topic],
            thumbnails: restoredThumbnails,
            shortsCover: restoredShortsCover,
            carouselSlides: restoredSlides,
            clipHooks: Array.isArray(d.clipHooks) ? d.clipHooks : [],
            socialPosts: d.socialPosts || {
                instagram: '',
                twitter: '',
                linkedin: '',
                youtubePinned: '',
            },
            hashtags: Array.isArray(d.hashtags) ? d.hashtags.map(String) : [],
        };

        const tc = d.topicContext || {};
        packContextRef.current = {
            resolvedTopic: String(tc.resolvedTopic || restoredPack.videoTopic),
            transcriptSnippet: null,
            snap0: null,
            snap1: null,
            snap2: null,
            workingSnapshots: [],
            improvedScene: String(tc.improvedScene || restoredPack.videoTopic),
            newConceptScene: String(tc.newConceptScene || restoredPack.videoTopic),
            shortsCoverScene: String(tc.shortsCoverScene || restoredPack.videoTopic),
            shortsCoverHeadline: String(tc.shortsCoverHeadline || restoredPack.videoTopic),
            carouselScenes: Array.isArray(tc.carouselScenes) ? tc.carouselScenes.map(String) : [],
            heroDesignImage: restoredThumbnails[0]?.image || null,
        };

        setPack(restoredPack);
        setShowSavedPacks(false);
        setRepurposeJob(null);

        if (restoredThumbnails.length > 0) setActiveTab('thumbnails');
        else if (restoredShortsCover || record.repurpose_job_id) setActiveTab('shorts');
        else if (restoredSlides.length > 0) setActiveTab('carousel');
        else setActiveTab('promo');

        if (record.repurpose_job_id) {
            try {
                const res = await apiRequest<{ job: any }>(
                    `/api/repurpose/jobs/${encodeURIComponent(record.repurpose_job_id)}`
                );
                const j = res?.job;
                if (j) {
                    setRepurposeJob({
                        jobId: j.id,
                        status: j.status,
                        progress: Number(j.progress || 0),
                        statusText: j.status_text || j.status,
                        clips: Array.isArray(j.clips) ? j.clips : [],
                        error: j.error_message,
                    });
                }
            } catch {
                // ignore if job expired
            }
        }
        toast.success('Opened saved Launch Pack!');
    };

    const handleDeleteSavedPack = async (id: string) => {
        try {
            await deleteLaunchPack(id);
            setSavedPacks((prev) => prev.filter((p) => p.id !== id));
            if (currentPackIdRef.current === id) {
                currentPackIdRef.current = null;
                setCurrentPackId(null);
            }
            toast.success('Saved pack removed.');
        } catch {
            toast.error('Could not remove saved pack.');
        }
    };

    const primaryFacePhotos: ImageAsset[] = [
        ...savedCharacters.filter((c) => selectedCharIds.includes(c.id)).flatMap((c) => c.photos),
        ...customFacePhotos,
    ];
    const toggleSelectedCharacter = (charId: string) => {
        setSelectedCharIds((prev) =>
            prev.includes(charId) ? prev.filter((id) => id !== charId) : [...prev, charId]
        );
    };
    const handleCustomFaceSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files: File[] = Array.from(e.target.files || []);
        e.target.value = '';
        if (files.length === 0) return;
        try {
            const added: ImageAsset[] = [];
            for (const f of files.slice(0, 3)) {
                if (!f.type.startsWith('image/') && !/\.(heic|heif)$/i.test(f.name)) continue;
                const { base64, mimeType } = await fileToBase64(f);
                added.push({
                    id: `pack_face_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    base64,
                    mimeType,
                    url: `data:${mimeType};base64,${base64}`,
                });
            }
            if (added.length > 0) {
                setCustomFacePhotos((prev) => [...prev, ...added].slice(0, 4));
                toast.success('Face photo added to Full Pack!');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not read face photo.');
        }
    };
    const looksLikeYouTubeUrl = /(?:youtube\.com|youtu\.be)/i.test(videoInput.trim());
    const hasVideoSource = Boolean(uploadedVideoFile || looksLikeYouTubeUrl);

    // Dynamic credit calculation based on selected checklist items
    const imageCredits =
        (checklist.improvedThumb ? CREDIT_COSTS.DESIGN_PER_VARIATION : 0) +
        (checklist.newConceptThumb ? CREDIT_COSTS.DESIGN_PER_VARIATION : 0) +
        (checklist.shortsCover ? CREDIT_COSTS.DESIGN_PER_VARIATION : 0) +
        (checklist.promoCarousel ? 3 * CREDIT_COSTS.DESIGN_PER_VARIATION : 0);
    const viralClipsCredits = checklist.viralClips && hasVideoSource ? 3 : 0;
    const totalEstimatedCredits = imageCredits + viralClipsCredits;

    const toggleCheck = (key: keyof PackChecklist) => {
        setChecklist((prev) => ({ ...prev, [key]: !prev[key] }));
    };

    // Poll background viral video repurpose job when active
    useEffect(() => {
        if (!repurposeJob?.jobId) return;
        if (repurposeJob.status === 'completed' || repurposeJob.status === 'failed') return;

        const timer = window.setInterval(async () => {
            try {
                const res = await apiRequest<{ job: any }>(`/api/repurpose/jobs/${encodeURIComponent(repurposeJob.jobId)}`);
                const j = res?.job;
                if (!j) return;
                setRepurposeJob({
                    jobId: j.id,
                    status: j.status,
                    progress: Number(j.progress || 0),
                    statusText: j.status_text || j.status,
                    clips: Array.isArray(j.clips) ? j.clips : [],
                    error: j.error_message,
                });
                if (j.status === 'completed') {
                    toast.success('🎬 Viral short clips are ready to download!');
                    refreshCredits().catch(() => {});
                } else if (j.status === 'failed') {
                    toast.error(j.error_message || 'Viral clip rendering failed.');
                }
            } catch {
                // retry on next interval
            }
        }, 5000);

        return () => window.clearInterval(timer);
    }, [repurposeJob?.jobId, repurposeJob?.status, refreshCredits]);

    const handleVideoFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setUploadedVideoFile(file);
        setExtractedYouTube(null);
        if (!videoInput.trim() || looksLikeYouTubeUrl) {
            setVideoInput(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
        }
        setChecklist((prev) => ({ ...prev, viralClips: true }));
        setIsExtractingVideo(true);
        try {
            const { duration, snapshots } = await extractLocalVideoSnapshots(file);
            setUploadedVideoDuration(duration);
            setVideoSnapshots(snapshots);
            if (snapshots.length > 0) {
                toast.success(`Extracted ${snapshots.length} real snapshots from your video!`);
            }
        } catch {
            toast.warning('Video loaded, but snapshots could not be extracted in this browser.');
        } finally {
            setIsExtractingVideo(false);
        }
    };

    const extractYouTubeAssets = async (
        rawInput: string
    ): Promise<{ title: string; thumbnail: ImageAsset | null; transcript: string | null }> => {
        const trimmed = rawInput.trim();
        if (!/(?:youtube\.com|youtu\.be)/i.test(trimmed)) {
            return { title: trimmed, thumbnail: null, transcript: null };
        }
        if (extractedYouTube && extractedYouTube.url === trimmed) {
            return {
                title: extractedYouTube.title,
                thumbnail: extractedYouTube.thumbnail,
                transcript: extractedYouTube.transcript,
            };
        }

        let title = trimmed;
        let thumbnail: ImageAsset | null = null;
        let transcript: string | null = null;

        const [metaResult, transcriptResult] = await Promise.allSettled([
            fetch(`https://noembed.com/embed?url=${encodeURIComponent(trimmed)}`).then((r) => (r.ok ? r.json() : null)),
            fetchTranscript(trimmed).catch(() => null),
        ]);

        if (transcriptResult.status === 'fulfilled' && transcriptResult.value) {
            transcript = transcriptResult.value;
        }

        if (metaResult.status === 'fulfilled' && metaResult.value) {
            const data = metaResult.value;
            if (data?.title) title = String(data.title).trim();
            const thumbUrl = data?.thumbnail_url ? String(data.thumbnail_url) : '';
            if (thumbUrl) {
                try {
                    const { base64, mimeType } = await imageUrlToBase64(thumbUrl);
                    thumbnail = {
                        id: `yt_pack_${Date.now()}`,
                        url: thumbUrl,
                        base64,
                        mimeType,
                    };
                } catch (err) {
                    console.warn('Could not load YouTube thumbnail base64:', err);
                }
            }
        }

        setExtractedYouTube({ url: trimmed, title, thumbnail, transcript });
        return { title, thumbnail, transcript };
    };

    const handleFetchYouTubePreview = async () => {
        if (isExtractingVideo) return;
        if (!looksLikeYouTubeUrl) {
            toast.info('Paste a YouTube link in the box first, then tap Fetch YouTube.');
            return;
        }
        setIsExtractingVideo(true);
        try {
            const assets = await extractYouTubeAssets(videoInput);
            if (assets.thumbnail || assets.transcript) {
                toast.success(
                    `Loaded YouTube ${assets.thumbnail ? 'thumbnail' : ''}${assets.thumbnail && assets.transcript ? ' & ' : ''}${assets.transcript ? 'transcript' : ''}!`
                );
            } else {
                toast.info('Video title loaded.');
            }
        } catch {
            toast.error('Could not extract YouTube video assets.');
        } finally {
            setIsExtractingVideo(false);
        }
    };

    /** Upload local video or import YouTube video and queue 3 captioned 1080p viral clips. */
    const startViralClipsJob = async (
        topicTitle: string,
        clipHooks: ClipHookIdea[]
    ): Promise<{ frames: ImageAsset[]; jobId?: string }> => {
        let uploadId = '';
        let duration = uploadedVideoDuration || 120;
        const serverFrames: ImageAsset[] = [];

        if (uploadedVideoFile) {
            setStageText('Uploading video for 1080p viral clips...');
            const token = getAuthToken();
            const uploadRes = await fetch(resolveApiUrl('/api/video/upload'), {
                method: 'POST',
                headers: {
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                    'Content-Type': uploadedVideoFile.type || 'video/mp4',
                },
                body: uploadedVideoFile,
            });
            if (!uploadRes.ok) {
                const errData = await uploadRes.json().catch(() => ({}));
                throw new Error(errData?.error || 'Video upload failed for viral clips.');
            }
            const upJson = await uploadRes.json();
            uploadId = upJson.uploadId;
        } else if (looksLikeYouTubeUrl) {
            setStageText('Importing YouTube video (3%)...');
            const impInit = await apiRequest<any>('/api/video/import-url', {
                method: 'POST',
                body: JSON.stringify({ url: videoInput.trim(), async: true }),
            });
            let imp = impInit;
            if (impInit?.importJobId) {
                const startTs = Date.now();
                while (Date.now() - startTs < 11 * 60 * 1000) {
                    await new Promise((r) => setTimeout(r, 650));
                    const st = await apiRequest<any>(
                        `/api/video/import-url/status/${encodeURIComponent(impInit.importJobId)}`
                    );
                    if (st?.stage) {
                        setStageText(`${st.stage} (${Math.round(st.progress || 0)}%)`);
                    }
                    if (st?.status === 'completed' && st.result) {
                        imp = st.result;
                        break;
                    }
                    if (st?.status === 'failed') {
                        throw new Error(st?.error || 'Could not import YouTube video.');
                    }
                }
            }
            uploadId = imp.uploadId;
            duration = Number(imp.duration || 120);
            const preferredFrames =
                Array.isArray(imp?.signals?.thumbnailCandidates) && imp.signals.thumbnailCandidates.length > 0
                    ? imp.signals.thumbnailCandidates
                    : Array.isArray(imp?.frames)
                      ? imp.frames
                      : [];
            if (preferredFrames.length > 0) {
                preferredFrames.slice(0, 4).forEach((f: any, idx: number) => {
                    const dataUrl = typeof f === 'string' ? f : f?.url || f?.dataUrl || '';
                    if (dataUrl.startsWith('data:image/')) {
                        serverFrames.push({
                            id: `yt_frame_${idx}_${Date.now()}`,
                            url: dataUrl,
                            base64: dataUrl.split(',')[1],
                            mimeType: 'image/jpeg',
                        });
                    }
                });
                if (serverFrames.length > 0) {
                    setVideoSnapshots(serverFrames);
                }
            }
        }

        if (!uploadId) return { frames: serverFrames };

        // Build 3 viral clip windows using transcript hook timestamps when available, avoiding overlaps
        const safeDur = Math.max(duration, 45);
        const fallbackRatios = [0.08, 0.36, 0.66];
        const usedWindows: Array<{ start: number; end: number }> = [];
        const clipSpecs = [0, 1, 2].map((idx) => {
            const hook = clipHooks[idx];
            const clipLen = Math.min(
                45,
                Math.max(15, Number(hook?.durationSec) || Math.floor(safeDur / 4))
            );
            const rawRatio =
                typeof hook?.startRatio === 'number' && Number.isFinite(hook.startRatio)
                    ? Math.max(0.02, Math.min(0.9, hook.startRatio))
                    : fallbackRatios[idx];
            let startTime = Math.max(0, Math.min(Math.floor(safeDur * rawRatio), Math.max(0, safeDur - clipLen)));
            for (const prev of usedWindows) {
                if (startTime < prev.end && startTime + clipLen > prev.start) {
                    startTime = Math.min(Math.max(0, prev.end + 2), Math.max(0, safeDur - clipLen));
                }
            }
            const endTime = Math.min(safeDur, startTime + clipLen);
            usedWindows.push({ start: startTime, end: endTime });
            return {
                title: hook?.title || `Viral Clip ${idx + 1}`,
                startTime,
                endTime,
                viralityScore: Math.max(70, Math.min(99, Number(hook?.viralityScore) || 94 - idx * 3)),
                hookText: hook?.hook || '',
            };
        });

        setStageText('Queuing 3 captioned 1080p viral clips in background...');
        const jobRes = await apiRequest<any>('/api/repurpose/jobs', {
            method: 'POST',
            body: JSON.stringify({
                uploadId,
                originalTitle: topicTitle,
                clipSpecs,
                includeCaptions: true,
                captionStyle: 'hormozi',
                captionPosition: 'bottom',
                cropMode: 'auto_track',
                includeTransitions: true,
                notifyByEmail: true,
            }),
        });

        let jobId: string | undefined;
        if (jobRes?.job?.id) {
            jobId = jobRes.job.id;
            setRepurposeJob({
                jobId: jobRes.job.id,
                status: jobRes.job.status || 'processing',
                progress: Number(jobRes.job.progress || 10),
                statusText: jobRes.job.status_text || 'Rendering 1080p viral clips...',
                clips: [],
            });
        }
        return { frames: serverFrames, jobId };
    };

    const handleGeneratePack = async () => {
        if (isGenerating) return;
        if (!videoInput.trim() && !uploadedVideoFile) {
            toast.warning('Paste a YouTube link, upload a video, or enter your video topic.');
            return;
        }
        if (totalEstimatedCredits === 0 && !checklist.improvedThumb && !checklist.newConceptThumb && !checklist.shortsCover && !checklist.promoCarousel && !checklist.viralClips) {
            toast.warning('Select at least one item in your Full Pack checklist.');
            return;
        }

        if (user && totalEstimatedCredits > 0) {
            const ok = await hasEnoughCredits(user.id, totalEstimatedCredits);
            if (!ok) {
                triggerOutOfCreditsModal({
                    requiredCredits: totalEstimatedCredits,
                    actionLabel: 'Building Full Launch Pack',
                });
                toast.error(`Insufficient credits. Selected Full Pack requires ${totalEstimatedCredits} credits.`);
                return;
            }
        }

        setIsGenerating(true);
        setPack(null);
        setRepurposeJob(null);
        currentPackIdRef.current = null;
        setCurrentPackId(null);
        savedLibraryUrlsRef.current = {};
        activeRepurposeJobIdRef.current = undefined;
        setShowSavedPacks(false);
        setStageText(
            looksLikeYouTubeUrl
                ? 'Extracting YouTube thumbnail, title & transcript...'
                : uploadedVideoFile
                  ? 'Analyzing your uploaded video snapshots...'
                  : 'Scripting your complete multi-platform launch pack...'
        );

        try {
            const ytAssets = looksLikeYouTubeUrl
                ? await extractYouTubeAssets(videoInput)
                : { title: videoInput.trim() || uploadedVideoFile?.name || 'My Video', thumbnail: null, transcript: null };

            const resolvedTopic = ytAssets.title || videoInput.trim();
            const rawTranscript = ytAssets.transcript ? ytAssets.transcript.trim() : '';
            const transcriptSnippet = rawTranscript ? rawTranscript.slice(0, 6000) : null;
            const annotatedTranscript = rawTranscript
                ? (() => {
                      const third = Math.max(1, Math.floor(rawTranscript.length / 3));
                      return `[EARLY ~10-35%]: ${rawTranscript.slice(0, Math.min(1800, third))}\n[MIDDLE ~35-65%]: ${rawTranscript.slice(third, Math.min(third * 2, third + 1800))}\n[LATE ~65-90%]: ${rawTranscript.slice(third * 2, Math.min(rawTranscript.length, third * 2 + 1800))}`;
                  })()
                : null;
            let workingSnapshots: ImageAsset[] = [...videoSnapshots];

            // Gather visual preview frames for blueprint AI
            const primarySourceVisual: ImageAsset | null = useVideoVisuals
                ? ytAssets.thumbnail || workingSnapshots[0] || null
                : null;

            setStageText('Scripting viral titles, clip hooks, carousel & platform posts...');

            // Step 1: Generate complete launch blueprint
            const planParts: any[] = [];
            if (primarySourceVisual?.base64 && primarySourceVisual?.mimeType) {
                planParts.push({
                    inlineData: { data: primarySourceVisual.base64, mimeType: primarySourceVisual.mimeType },
                });
            }
            planParts.push({
                text: `You are an elite 1M-subscriber YouTube & multi-platform creator strategist.
Create a complete, ready-to-post Full Launch Pack for this video: "${resolvedTopic}".
Creator context: ${brandChannelName || ''} ${brandNicheBio || ''}.${
                    annotatedTranscript
                        ? `\n\nActual Video Transcript Excerpt with Timeline Sections (extract real quotes, numbers, stories, high-retention hooks, and estimate where each clip occurs via startRatio 0.05..0.85):\n${annotatedTranscript}`
                        : ''
                }${
                    primarySourceVisual
                        ? '\n\nThe attached image is a real frame/thumbnail from this video — ground EVERY visual concept in this EXACT real person (same face, hair, skin tone, and body physique) and real setting.'
                        : ''
                }${
                    keepExactWords
                        ? '\n\nSTRICT KEEP-EXACT-WORDS MODE IS ON: Read the exact words already printed on the attached thumbnail (or if none, use the exact words from the video title) and return those EXACT verbatim words in "originalThumbnailWords" AND use them unchanged for "improvedThumb.headline", "newConceptThumb.headline", and "shortsCoverHeadline". Do NOT invent new wording.'
                        : ''
                }

CRITICAL WRITING RULES:
- Sound like a real top creator talking to their audience — punchy, curious, human, zero fluff.
- STRICTLY BANNED AI CLICHÉS: NEVER use "unleash", "elevate", "game-changer", "dive in", "delve", "unlock", "revolutionize", or "in today's fast-paced world".
- Make the 3 Carousel slides a CONNECTED 3-PART FOLLOW-UP STORY: Slide 1 = scroll-stopping curiosity hook -> Slide 2 = the core proof/breakdown from the video -> Slide 3 = clear payoff + "Watch the full video" CTA.

Return STRICT JSON only (no markdown fences):
{
  "originalThumbnailWords": "Exact text currently visible on the thumbnail if any, otherwise empty string",
  "viralTitles": ["High-CTR YouTube Title 1", "High-CTR YouTube Title 2", "High-CTR YouTube Title 3"],
  "improvedThumb": {"label": "Improved Original", "headline": "2-4 WORD HOOK", "scene": "Upgraded, higher-contrast, higher-CTR version of the original video thumbnail keeping the exact same person, physique, and visual subject"},
  "newConceptThumb": {"label": "Brand-New Viral Concept", "headline": "2-4 WORD HOOK", "scene": "Fresh, bold alternative viral thumbnail concept for A/B testing keeping the exact same person and physique"},
  "shortsCoverHeadline": "2-4 WORD VERTICAL HOOK",
  "shortsCoverScene": "High-energy 9:16 vertical Shorts/Reels cover composition matching this exact video, same person and physique",
  "carouselSlides": [
    {"headline": "SLIDE 1 HOOK", "caption": "Curiosity-gap opener that makes people swipe to slide 2", "scene": "Visual direction for slide 1 matching the video subject"},
    {"headline": "SLIDE 2 THE PROOF", "caption": "Specific insight, step, or proof directly following up slide 1", "scene": "Visual direction for slide 2 continuing the story"},
    {"headline": "SLIDE 3 THE PAYOFF", "caption": "Result + direct CTA to watch the full video", "scene": "Visual direction for slide 3 closing the loop"}
  ],
  "clipHooks": [
    {"title": "Clip 1 Title", "hook": "Exact 0-3s spoken hook line", "payoff": "Key viral moment / twist", "startRatio": 0.12, "durationSec": 28, "viralityScore": 95},
    {"title": "Clip 2 Title", "hook": "Exact 0-3s spoken hook line", "payoff": "Key viral moment / twist", "startRatio": 0.44, "durationSec": 30, "viralityScore": 92},
    {"title": "Clip 3 Title", "hook": "Exact 0-3s spoken hook line", "payoff": "Key viral moment / twist", "startRatio": 0.74, "durationSec": 26, "viralityScore": 90}
  ],
  "socialPosts": {
    "instagram": "Human, high-engagement Instagram/Facebook launch post with clean line breaks and a genuine comment question",
    "twitter": "Punchy X/Twitter launch hook under 250 chars that sparks clicks and replies",
    "linkedin": "Sharp, value-first LinkedIn post with short scannable lines and zero corporate buzzwords",
    "youtubePinned": "Warm, conversational YouTube pinned comment that invites real replies"
  },
  "hashtags": ["#youtube", "#creator", "#contentcreator", "#videomarketing"]
}`,
            });

            const planRes = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    contents: { parts: planParts },
                }),
            });

            const raw =
                planRes?.text ||
                planRes?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') ||
                '';
            const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
            const match = cleaned.match(/\{[\s\S]*\}/);
            const parsed = JSON.parse((match ? match[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1'));

            const clipHooks: ClipHookIdea[] = (Array.isArray(parsed.clipHooks) ? parsed.clipHooks : [])
                .slice(0, 3)
                .map((c: any, idx: number) => ({
                    title: String(c?.title || `Viral Clip ${idx + 1}`),
                    hook: String(c?.hook || ''),
                    payoff: String(c?.payoff || ''),
                    startRatio: typeof c?.startRatio === 'number' ? c.startRatio : undefined,
                    durationSec: typeof c?.durationSec === 'number' ? c.durationSec : undefined,
                    viralityScore: typeof c?.viralityScore === 'number' ? c.viralityScore : undefined,
                }));

            // Kick off background 1080p viral clips job early (also pulls extra frames for YouTube!)
            if (checklist.viralClips && hasVideoSource) {
                try {
                    const { frames: importedFrames, jobId } = await startViralClipsJob(resolvedTopic, clipHooks);
                    if (jobId) activeRepurposeJobIdRef.current = jobId;
                    if (importedFrames.length > 0 && workingSnapshots.length === 0) {
                        workingSnapshots = importedFrames;
                    }
                } catch (clipErr: any) {
                    toast.error(clipErr?.message || 'Could not start viral clips job (continuing with visuals).');
                }
            }

            const exactOriginalWords = keepExactWords
                ? String(parsed.originalThumbnailWords || '').trim()
                : '';
            const keepWordsDirective = keepExactWords
                ? exactOriginalWords
                    ? ` KEEP EXACT ORIGINAL WORDS VERBATIM: Render ONLY "${exactOriginalWords}" — do NOT change, replace, or invent new wording.`
                    : ' KEEP EXACT ORIGINAL WORDS VERBATIM: Keep the exact original words already visible on the source thumbnail unchanged — do NOT rewrite or invent new wording.'
                : '';

            const improvedConcept = parsed.improvedThumb || {
                label: 'Improved Original',
                headline: exactOriginalWords || resolvedTopic.split(/\s+/).slice(0, 4).join(' ').toUpperCase(),
                scene: resolvedTopic,
            };
            const newConcept = parsed.newConceptThumb || {
                label: 'Brand-New Viral Concept',
                headline: exactOriginalWords || resolvedTopic.split(/\s+/).slice(0, 4).join(' ').toUpperCase(),
                scene: resolvedTopic,
            };
            if (keepExactWords && exactOriginalWords) {
                improvedConcept.headline = exactOriginalWords;
                newConcept.headline = exactOriginalWords;
            }

            const plannedThumbnails: LaunchPackResult['thumbnails'] = [];
            if (checklist.improvedThumb) {
                plannedThumbnails.push({
                    kind: 'improved',
                    label: String(improvedConcept.label || 'Improved Original'),
                    headline: String(improvedConcept.headline || ''),
                });
            }
            if (checklist.newConceptThumb) {
                plannedThumbnails.push({
                    kind: 'concept',
                    label: String(newConcept.label || 'Brand-New Concept'),
                    headline: String(newConcept.headline || ''),
                });
            }

            const rawSlides = Array.isArray(parsed.carouselSlides) ? parsed.carouselSlides.slice(0, 3) : [];
            const plannedSlides: CarouselSlideResult[] = checklist.promoCarousel
                ? [0, 1, 2].map((idx) => ({
                      slideNumber: idx + 1,
                      headline: String(rawSlides[idx]?.headline || `TAKEAWAY #${idx + 1}`),
                      caption: String(rawSlides[idx]?.caption || ''),
                  }))
                : [];

            const workingPack: LaunchPackResult = {
                videoTopic: resolvedTopic,
                viralTitles: Array.isArray(parsed.viralTitles) ? parsed.viralTitles.slice(0, 3).map(String) : [resolvedTopic],
                thumbnails: plannedThumbnails,
                carouselSlides: plannedSlides,
                clipHooks,
                socialPosts: {
                    instagram: String(parsed?.socialPosts?.instagram || `New video is live: ${resolvedTopic}`).trim(),
                    twitter: String(parsed?.socialPosts?.twitter || `Just dropped: ${resolvedTopic}`).trim(),
                    linkedin: String(parsed?.socialPosts?.linkedin || `New breakdown: ${resolvedTopic}`).trim(),
                    youtubePinned: String(parsed?.socialPosts?.youtubePinned || `What was your favorite takeaway? Drop it below!`).trim(),
                },
                hashtags: Array.isArray(parsed.hashtags)
                    ? parsed.hashtags.map((h: any) => {
                          const s = String(h).trim();
                          return s.startsWith('#') ? s : `#${s}`;
                      })
                    : ['#youtube', '#creator'],
            };

            setPack({ ...workingPack });
            if (plannedThumbnails.length > 0) setActiveTab('thumbnails');
            else if (checklist.shortsCover || checklist.viralClips) setActiveTab('shorts');
            else if (checklist.promoCarousel) setActiveTab('carousel');
            else setActiveTab('promo');

            let visualsGenerated = 0;

            // Helper to pick distinct real video snapshots across assets so each piece looks fresh
            const snap0 = useVideoVisuals ? ytAssets.thumbnail || workingSnapshots[0] || null : null;
            const snap1 = useVideoVisuals ? workingSnapshots[1] || workingSnapshots[0] || ytAssets.thumbnail || null : null;
            const snap2 = useVideoVisuals ? workingSnapshots[2] || workingSnapshots[0] || ytAssets.thumbnail || null : null;
            const shortsCoverHeadline = keepExactWords && exactOriginalWords
                ? exactOriginalWords
                : String(parsed.shortsCoverHeadline || workingPack.thumbnails[0]?.headline || '').trim();
            const shortsCoverScene = String(parsed.shortsCoverScene || resolvedTopic);
            const carouselScenes = [0, 1, 2].map((idx) => String(rawSlides[idx]?.scene || plannedSlides[idx]?.caption || resolvedTopic));

            packContextRef.current = {
                resolvedTopic,
                transcriptSnippet,
                snap0,
                snap1,
                snap2,
                workingSnapshots,
                improvedScene: String(improvedConcept.scene || resolvedTopic),
                newConceptScene: String(newConcept.scene || resolvedTopic),
                shortsCoverScene,
                shortsCoverHeadline,
                carouselScenes,
                heroDesignImage: null,
            };

            let heroDesignImage: ImageAsset | null = null;

            // Step 2: Generate selected 16:9 Thumbnails
            for (let i = 0; i < workingPack.thumbnails.length; i++) {
                const item = workingPack.thumbnails[i];
                const isImproved = item.kind === 'improved';
                setStageText(
                    isImproved
                        ? 'Upgrading your Improved 16:9 Thumbnail...'
                        : 'Creating your Brand-New Viral Concept Thumbnail...'
                );
                try {
                    const sourceImg = isImproved ? snap0 : snap1;
                    const imgs: ImageAsset[] = isImproved
                        ? [
                              ...primaryFacePhotos,
                              ...(sourceImg
                                  ? [{ ...sourceImg, id: sourceImg.id.startsWith('yt_') ? sourceImg.id : `yt_pack_${Date.now()}` }]
                                  : []),
                          ]
                        : [
                              ...primaryFacePhotos,
                              ...(sourceImg ? [{ ...sourceImg, id: `pack_concept_snap_${Date.now()}` }] : []),
                          ];

                    const thumbScene = isImproved ? improvedConcept.scene || resolvedTopic : newConcept.scene || resolvedTopic;
                    const thumbBrief = `${keepExactWords ? '[KEEP_EXACT_WORDS] ' : ''}${resolvedTopic}. ${PHYSIQUE_IDENTITY_LOCK}${keepWordsDirective} Visual concept: ${thumbScene}`;
                    const res = await generateDesign(
                        ai,
                        imgs,
                        logo,
                        colors,
                        { ...preferences, variations: 1 },
                        isImproved && sourceImg ? 'youtube_improve' : 'youtube',
                        transcriptSnippet,
                        thumbBrief,
                        {
                            headline: item.headline.trim(),
                            headlineFont: 'Montserrat',
                            headlineSize: 56,
                            headlineWeight: 'bold',
                            headlineItalic: false,
                            headlineColor: '#FFFFFF',
                            subheadline: '',
                            subheadlineFont: 'Inter',
                            subheadlineSize: 24,
                            subheadlineWeight: 'normal',
                            subheadlineItalic: false,
                            subheadlineColor: '#FFFFFF',
                            body: thumbBrief,
                            author: '',
                        },
                        isImproved ? 'improve' : 'reimagine',
                        null,
                        '16:9'
                    );
                    const img = res?.[0]?.image;
                    if (img) {
                        if (!heroDesignImage) {
                            heroDesignImage = img;
                            if (packContextRef.current) packContextRef.current.heroDesignImage = img;
                        }
                        workingPack.thumbnails[i] = { ...workingPack.thumbnails[i], image: img, error: undefined };
                        visualsGenerated++;
                        setPack({ ...workingPack, thumbnails: [...workingPack.thumbnails] });
                        if (user && img.url?.startsWith('data:image/')) {
                            const saved = await saveImageToLibrary({
                                dataUrl: img.url,
                                type: 'thumbnail',
                                title: `Full Pack ${item.label}: ${resolvedTopic.slice(0, 38)}`,
                                platform: 'youtube',
                                aspectRatio: '16:9',
                            });
                            if (saved?.file_url) {
                                savedLibraryUrlsRef.current[`thumb_${i}`] = saved.file_url;
                            }
                        }
                    } else {
                        workingPack.thumbnails[i] = { ...workingPack.thumbnails[i], error: 'No thumbnail returned.' };
                        setPack({ ...workingPack, thumbnails: [...workingPack.thumbnails] });
                    }
                } catch (e: any) {
                    console.error('Launch pack thumbnail error:', e);
                    workingPack.thumbnails[i] = { ...workingPack.thumbnails[i], error: e?.message || 'Generation failed.' };
                    setPack({ ...workingPack, thumbnails: [...workingPack.thumbnails] });
                }
            }

            // Step 3: Optional 9:16 Shorts / Reels Cover
            if (checklist.shortsCover) {
                setStageText(
                    matchDesignAcrossFormats && heroDesignImage
                        ? 'Adapting your exact Thumbnail design to 9:16 Shorts Cover...'
                        : 'Designing 9:16 Shorts / Reels Cover...'
                );
                try {
                    let shortImg: ImageAsset | undefined;
                    if (matchDesignAcrossFormats && heroDesignImage) {
                        const adapted = await resizeThumbnailForSize(ai, heroDesignImage, {
                            id: 'pack_shorts_9_16',
                            label: 'Shorts / Reels 9:16',
                            aspectRatio: '9:16',
                            description: '9:16 vertical YouTube Shorts, TikTok & Instagram Reels cover keeping the exact same person, physique, design, colors, and wording',
                        });
                        shortImg = adapted?.image;
                    } else {
                        const shortsImgs: ImageAsset[] = [
                            ...primaryFacePhotos,
                            ...(snap2 ? [{ ...snap2, id: `pack_shorts_snap_${Date.now()}` }] : []),
                        ];
                        const shortsBrief = `${resolvedTopic}. ${PHYSIQUE_IDENTITY_LOCK}${keepWordsDirective} Recompose the real video subject cleanly into a vertical 9:16 Shorts/Reels cover: ${shortsCoverScene}`;
                        const shortRes = await generateDesign(
                            ai,
                            shortsImgs,
                            logo,
                            colors,
                            { ...preferences, variations: 1 },
                            'tiktok',
                            transcriptSnippet,
                            shortsBrief,
                            {
                                headline: shortsCoverHeadline,
                                headlineFont: 'Montserrat',
                                headlineSize: 52,
                                headlineWeight: 'bold',
                                headlineItalic: false,
                                headlineColor: '#FFFFFF',
                                subheadline: '',
                                subheadlineFont: 'Inter',
                                subheadlineSize: 24,
                                subheadlineWeight: 'normal',
                                subheadlineItalic: false,
                                subheadlineColor: '#FFFFFF',
                                body: shortsBrief,
                                author: '',
                            },
                            'improve',
                            null,
                            '9:16'
                        );
                        shortImg = shortRes?.[0]?.image;
                    }
                    if (shortImg) {
                        workingPack.shortsCover = shortImg;
                        workingPack.shortsCoverError = undefined;
                        visualsGenerated++;
                        setPack({ ...workingPack });
                        if (user && shortImg.url?.startsWith('data:image/')) {
                            const saved = await saveImageToLibrary({
                                dataUrl: shortImg.url,
                                type: 'thumbnail',
                                title: `Full Pack Shorts Cover: ${resolvedTopic.slice(0, 38)}`,
                                platform: 'tiktok',
                                aspectRatio: '9:16',
                            });
                            if (saved?.file_url) {
                                savedLibraryUrlsRef.current.shorts = saved.file_url;
                            }
                        }
                    } else {
                        workingPack.shortsCoverError = 'No cover returned.';
                        setPack({ ...workingPack });
                    }
                } catch (e: any) {
                    console.error('Launch pack shorts cover error:', e);
                    workingPack.shortsCoverError = e?.message || 'Generation failed.';
                    setPack({ ...workingPack });
                }
            }

            // Step 4: Optional 3-Slide Promo Carousel (4:5)
            if (checklist.promoCarousel && workingPack.carouselSlides.length > 0) {
                for (let sIdx = 0; sIdx < workingPack.carouselSlides.length; sIdx++) {
                    const slide = workingPack.carouselSlides[sIdx];
                    setStageText(
                        matchDesignAcrossFormats && heroDesignImage
                            ? `Adapting cohesive Carousel Slide ${sIdx + 1} of 3 (4:5)...`
                            : `Designing Promo Carousel Slide ${sIdx + 1} of ${workingPack.carouselSlides.length}...`
                    );
                    try {
                        let slideImg: ImageAsset | undefined;
                        if (matchDesignAcrossFormats && heroDesignImage && sIdx === 0) {
                            const adapted = await resizeThumbnailForSize(ai, heroDesignImage, {
                                id: 'pack_carousel_slide_1',
                                label: 'Instagram 4:5 Slide 1',
                                aspectRatio: '4:5',
                                description: '4:5 Instagram & LinkedIn portrait cover slide keeping the exact same person, physique, design, colors, and typography',
                            });
                            slideImg = adapted?.image;
                        } else {
                            const slideSnap =
                                matchDesignAcrossFormats && heroDesignImage
                                    ? heroDesignImage
                                    : useVideoVisuals
                                      ? workingSnapshots[sIdx % Math.max(workingSnapshots.length, 1)] || ytAssets.thumbnail || null
                                      : null;
                            const slideImgs: ImageAsset[] = [
                                ...primaryFacePhotos,
                                ...(slideSnap ? [{ ...slideSnap, id: `pack_slide_${sIdx}_${Date.now()}` }] : []),
                            ];
                            const cohesiveNote =
                                matchDesignAcrossFormats && heroDesignImage
                                    ? ' MATCH THE EXACT SAME VISUAL DESIGN SYSTEM, COLOR PALETTE, TYPOGRAPHY STYLE, AND LIGHTING as the attached hero thumbnail so this slide looks like part of the exact same unified campaign.'
                                    : '';
                            const slide1Anchor = sIdx > 0 ? workingPack.carouselSlides[0]?.image || heroDesignImage || null : null;
                            const anchorRules = slide1Anchor
                                ? ' [REF_COPY_RULES: Match Slide 1 typography font family, color palette, lighting grade, and layout grid while creating a fresh visual scene and rendering ONLY this slide’s exact headline & subtext.]'
                                : '';
                            const slideBrief = `Instagram/LinkedIn 4:5 Carousel Slide ${sIdx + 1} of 3 for "${resolvedTopic}". ${PHYSIQUE_IDENTITY_LOCK}${cohesiveNote} Visual scene: ${carouselScenes[sIdx]}. Clean bold editorial typography, high mobile readability.${anchorRules}`;
                            const slideRes = await generateDesign(
                                ai,
                                slideImgs,
                                logo,
                                colors,
                                { ...preferences, variations: 1 },
                                'daily_post',
                                transcriptSnippet,
                                slideBrief,
                                {
                                    headline: slide.headline,
                                    headlineFont: 'Montserrat',
                                    headlineSize: 54,
                                    headlineWeight: 'bold',
                                    headlineItalic: false,
                                    headlineColor: '#FFFFFF',
                                    subheadline: slide.caption,
                                    subheadlineFont: 'Inter',
                                    subheadlineSize: 24,
                                    subheadlineWeight: 'normal',
                                    subheadlineItalic: false,
                                    subheadlineColor: '#F3F4F6',
                                    body: slideBrief,
                                    author: '',
                                },
                                'improve',
                                slide1Anchor,
                                '4:5'
                            );
                            slideImg = slideRes?.[0]?.image;
                        }
                        if (slideImg) {
                            workingPack.carouselSlides[sIdx] = { ...workingPack.carouselSlides[sIdx], image: slideImg, error: undefined };
                            visualsGenerated++;
                            setPack({ ...workingPack, carouselSlides: [...workingPack.carouselSlides] });
                            if (user && slideImg.url?.startsWith('data:image/')) {
                                const saved = await saveImageToLibrary({
                                    dataUrl: slideImg.url,
                                    type: 'thumbnail',
                                    title: `Full Pack Carousel #${sIdx + 1}: ${resolvedTopic.slice(0, 34)}`,
                                    platform: 'daily_post',
                                    aspectRatio: '4:5',
                                });
                                if (saved?.file_url) {
                                    savedLibraryUrlsRef.current[`slide_${sIdx}`] = saved.file_url;
                                }
                            }
                        } else {
                            workingPack.carouselSlides[sIdx] = { ...workingPack.carouselSlides[sIdx], error: 'No slide returned.' };
                            setPack({ ...workingPack, carouselSlides: [...workingPack.carouselSlides] });
                        }
                    } catch (e: any) {
                        console.error('Launch pack carousel slide error:', e);
                        workingPack.carouselSlides[sIdx] = { ...workingPack.carouselSlides[sIdx], error: e?.message || 'Generation failed.' };
                        setPack({ ...workingPack, carouselSlides: [...workingPack.carouselSlides] });
                    }
                }
            }

            if (visualsGenerated > 0 && user) {
                await deductCredits(
                    user.id,
                    `Full Launch Pack (${visualsGenerated} visuals)`,
                    visualsGenerated * CREDIT_COSTS.DESIGN_PER_VARIATION,
                    { feature: 'full_launch_pack', count: visualsGenerated }
                );
                await refreshCredits();
            }

            if (user) {
                await persistPackToAccount(workingPack);
            }

            toast.success('🚀 Your Full Launch Pack is ready!');
        } catch (err: any) {
            toast.error(err?.message || 'Could not generate Full Launch Pack.');
        } finally {
            setIsGenerating(false);
            setStageText('');
        }
    };

    const copyText = (txt: string, label: string) => {
        navigator.clipboard?.writeText(txt).then(() => toast.success(`${label} copied!`));
    };

    const [isExportingPack, setIsExportingPack] = useState(false);

    const handleDownloadEntirePack = async () => {
        if (!pack || isExportingPack) return;
        const images: { imageUrl: string; filename: string }[] = [];
        pack.thumbnails.forEach((t, idx) => {
            if (t.image?.url) {
                images.push({
                    imageUrl: t.image.url,
                    filename: `0${idx + 1}-thumbnail-${t.kind}-16x9.png`,
                });
            }
        });
        if (pack.shortsCover?.url) {
            images.push({
                imageUrl: pack.shortsCover.url,
                filename: `03-shorts-reels-cover-9x16.png`,
            });
        }
        pack.carouselSlides.forEach((s) => {
            if (s.image?.url) {
                images.push({
                    imageUrl: s.image.url,
                    filename: `04-carousel-slide-${String(s.slideNumber).padStart(2, '0')}-4x5.png`,
                });
            }
        });

        const copySections: string[] = [
            `CREVO AI — FULL LAUNCH PACK`,
            `Topic: ${pack.videoTopic}`,
            `========================================`,
            ``,
            `--- VIRAL YOUTUBE TITLES ---`,
            ...pack.viralTitles.map((t, i) => `${i + 1}. ${t}`),
            ``,
            `--- SHORT-FORM CLIP HOOKS ---`,
            ...pack.clipHooks.map(
                (c, i) => `${i + 1}. ${c.title}\n   Hook: ${c.hook}\n   Payoff: ${c.payoff}`
            ),
            ``,
            `--- INSTAGRAM POST ---`,
            pack.socialPosts.instagram || '',
            ``,
            `--- X / TWITTER POST ---`,
            pack.socialPosts.twitter || '',
            ``,
            `--- LINKEDIN POST ---`,
            pack.socialPosts.linkedin || '',
            ``,
            `--- YOUTUBE PINNED COMMENT ---`,
            pack.socialPosts.youtubePinned || '',
            ``,
            `--- HASHTAGS ---`,
            pack.hashtags.join(' '),
        ];
        const fullCopyText = copySections.join('\n');

        if (images.length === 0) {
            copyText(fullCopyText, 'All launch posts & scripts');
            return;
        }

        setIsExportingPack(true);
        try {
            const slug = pack.videoTopic
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-|-$/g, '')
                .slice(0, 32) || 'launch-pack';
            const mode = await exportOrShareImages({
                images,
                zipFilename: `crevo-full-pack-${slug}.zip`,
                shareText: pack.socialPosts.instagram || pack.videoTopic,
                captionText: fullCopyText,
            });
            if (mode === 'saved') {
                notifySavedOnDevice(`Saved all ${images.length} visuals to Gallery`);
            } else if (mode === 'shared') {
                toast.success(`Opened share sheet with all ${images.length} pack visuals!`);
            } else {
                toast.success(`Downloaded entire Full Pack (${images.length} visuals + all captions & scripts)!`);
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not bundle launch pack.');
        } finally {
            setIsExportingPack(false);
        }
    };

    const handleExportAsset = async (imageUrl: string, filename: string, shareText?: string) => {
        try {
            const mode = await exportOrShareImage({
                imageUrl,
                filename,
                shareText,
                preferNativeShare: Boolean(shareText),
            });
            if (mode === 'saved') {
                notifySavedOnDevice('Saved to Gallery');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not export image.');
        }
    };

    const handleDownloadPackClip = async (fileUrl: string, idx: number) => {
        try {
            toast.info('Saving MP4 clip…');
            const mode = await exportOrShareFile({
                fileUrl,
                filename: `crevo-viral-clip-${idx + 1}.mp4`,
                mimeType: 'video/mp4',
                dialogTitle: 'Save or Share Viral Clip',
            });
            if (mode === 'saved') {
                notifySavedOnDevice('Clip saved to Gallery');
            } else if (mode === 'downloaded') {
                toast.success('Clip download started!');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not download MP4 clip.');
        }
    };

    const handleReloadSingleAsset = async (
        target: { type: 'thumb'; index: number } | { type: 'shorts' } | { type: 'slide'; index: number }
    ) => {
        if (!pack || !packContextRef.current || reloadingKey || isGenerating) return;
        const key =
            target.type === 'thumb'
                ? `thumb_${target.index}`
                : target.type === 'shorts'
                  ? 'shorts'
                  : `slide_${target.index}`;

        if (user) {
            const ok = await hasEnoughCredits(user.id, CREDIT_COSTS.DESIGN_PER_VARIATION);
            if (!ok) {
                triggerOutOfCreditsModal({
                    requiredCredits: CREDIT_COSTS.DESIGN_PER_VARIATION,
                    actionLabel: 'Regenerating Launch Pack Asset',
                });
                toast.error(`You need ${CREDIT_COSTS.DESIGN_PER_VARIATION} credits to regenerate this asset.`);
                return;
            }
        }

        const ctx = packContextRef.current;
        const keepWordsNote = keepExactWords
            ? ' KEEP EXACT ORIGINAL WORDS VERBATIM — do NOT rewrite or invent new headline wording.'
            : '';

        setReloadingKey(key);
        try {
            let newImg: ImageAsset | undefined;
            if (target.type === 'thumb') {
                const item = pack.thumbnails[target.index];
                if (!item) return;
                const isImproved = item.kind === 'improved';
                const sourceImg = isImproved ? ctx.snap0 : ctx.snap1;
                const imgs: ImageAsset[] = isImproved
                    ? [
                          ...primaryFacePhotos,
                          ...(sourceImg
                              ? [{ ...sourceImg, id: sourceImg.id.startsWith('yt_') ? sourceImg.id : `yt_pack_${Date.now()}` }]
                              : []),
                      ]
                    : [
                          ...primaryFacePhotos,
                          ...(sourceImg ? [{ ...sourceImg, id: `pack_concept_snap_${Date.now()}` }] : []),
                      ];
                const thumbBrief = `${keepExactWords ? '[KEEP_EXACT_WORDS] ' : ''}${ctx.resolvedTopic}. ${PHYSIQUE_IDENTITY_LOCK}${keepWordsNote} Fresh variation of: ${
                    isImproved ? ctx.improvedScene : ctx.newConceptScene
                }`;
                const res = await generateDesign(
                    ai,
                    imgs,
                    logo,
                    colors,
                    { ...preferences, variations: 1 },
                    isImproved && sourceImg ? 'youtube_improve' : 'youtube',
                    ctx.transcriptSnippet,
                    thumbBrief,
                    {
                        headline: item.headline.trim(),
                        headlineFont: 'Montserrat',
                        headlineSize: 56,
                        headlineWeight: 'bold',
                        headlineItalic: false,
                        headlineColor: '#FFFFFF',
                        subheadline: '',
                        subheadlineFont: 'Inter',
                        subheadlineSize: 24,
                        subheadlineWeight: 'normal',
                        subheadlineItalic: false,
                        subheadlineColor: '#FFFFFF',
                        body: thumbBrief,
                        author: '',
                    },
                    isImproved ? 'improve' : 'reimagine',
                    null,
                    '16:9'
                );
                newImg = res?.[0]?.image;
                if (newImg) {
                    if (target.index === 0) ctx.heroDesignImage = newImg;
                    setPack((prev) =>
                        prev
                            ? {
                                  ...prev,
                                  thumbnails: prev.thumbnails.map((t, idx) =>
                                      idx === target.index ? { ...t, image: newImg, error: undefined } : t
                                  ),
                              }
                            : prev
                    );
                }
            } else if (target.type === 'shorts') {
                if (matchDesignAcrossFormats && ctx.heroDesignImage) {
                    const adapted = await resizeThumbnailForSize(ai, ctx.heroDesignImage, {
                        id: 'pack_shorts_9_16',
                        label: 'Shorts / Reels 9:16',
                        aspectRatio: '9:16',
                        description: '9:16 vertical YouTube Shorts, TikTok & Instagram Reels cover keeping the exact same person, physique, design, colors, and wording',
                    });
                    newImg = adapted?.image;
                } else {
                    const shortsImgs: ImageAsset[] = [
                        ...primaryFacePhotos,
                        ...(ctx.snap2 ? [{ ...ctx.snap2, id: `pack_shorts_snap_${Date.now()}` }] : []),
                    ];
                    const shortsBrief = `${ctx.resolvedTopic}. ${PHYSIQUE_IDENTITY_LOCK}${keepWordsNote} Fresh 9:16 Shorts/Reels cover: ${ctx.shortsCoverScene}`;
                    const shortRes = await generateDesign(
                        ai,
                        shortsImgs,
                        logo,
                        colors,
                        { ...preferences, variations: 1 },
                        'tiktok',
                        ctx.transcriptSnippet,
                        shortsBrief,
                        {
                            headline: ctx.shortsCoverHeadline,
                            headlineFont: 'Montserrat',
                            headlineSize: 52,
                            headlineWeight: 'bold',
                            headlineItalic: false,
                            headlineColor: '#FFFFFF',
                            subheadline: '',
                            subheadlineFont: 'Inter',
                            subheadlineSize: 24,
                            subheadlineWeight: 'normal',
                            subheadlineItalic: false,
                            subheadlineColor: '#FFFFFF',
                            body: shortsBrief,
                            author: '',
                        },
                        'improve',
                        null,
                        '9:16'
                    );
                    newImg = shortRes?.[0]?.image;
                }
                if (newImg) {
                    setPack((prev) => (prev ? { ...prev, shortsCover: newImg, shortsCoverError: undefined } : prev));
                }
            } else if (target.type === 'slide') {
                const slide = pack.carouselSlides[target.index];
                if (!slide) return;
                if (matchDesignAcrossFormats && ctx.heroDesignImage && target.index === 0) {
                    const adapted = await resizeThumbnailForSize(ai, ctx.heroDesignImage, {
                        id: 'pack_carousel_slide_1',
                        label: 'Instagram 4:5 Slide 1',
                        aspectRatio: '4:5',
                        description: '4:5 Instagram & LinkedIn portrait cover slide keeping the exact same person, physique, design, colors, and typography',
                    });
                    newImg = adapted?.image;
                } else {
                    const slideSnap =
                        matchDesignAcrossFormats && ctx.heroDesignImage
                            ? ctx.heroDesignImage
                            : ctx.workingSnapshots[target.index % Math.max(ctx.workingSnapshots.length, 1)] || ctx.snap0;
                    const slideImgs: ImageAsset[] = [
                        ...primaryFacePhotos,
                        ...(slideSnap ? [{ ...slideSnap, id: `pack_slide_reload_${target.index}_${Date.now()}` }] : []),
                    ];
                    const cohesiveNote =
                        matchDesignAcrossFormats && ctx.heroDesignImage
                            ? ' MATCH THE EXACT SAME VISUAL DESIGN SYSTEM, COLOR PALETTE, TYPOGRAPHY STYLE, AND LIGHTING as the attached hero thumbnail.'
                            : '';
                    const slide1Anchor = target.index > 0 ? pack.carouselSlides[0]?.image || ctx.heroDesignImage || null : null;
                    const anchorRules = slide1Anchor
                        ? ' [REF_COPY_RULES: Match Slide 1 typography font family, color palette, lighting grade, and layout grid while creating a fresh scene and rendering ONLY this slide’s exact headline & subtext.]'
                        : '';
                    const slideBrief = `Instagram/LinkedIn 4:5 Carousel Slide ${slide.slideNumber} of 3 for "${ctx.resolvedTopic}". ${PHYSIQUE_IDENTITY_LOCK}${cohesiveNote} Fresh variation: ${ctx.carouselScenes[target.index] || slide.caption}.${anchorRules}`;
                    const slideRes = await generateDesign(
                        ai,
                        slideImgs,
                        logo,
                        colors,
                        { ...preferences, variations: 1 },
                        'daily_post',
                        ctx.transcriptSnippet,
                        slideBrief,
                        {
                            headline: slide.headline,
                            headlineFont: 'Montserrat',
                            headlineSize: 54,
                            headlineWeight: 'bold',
                            headlineItalic: false,
                            headlineColor: '#FFFFFF',
                            subheadline: slide.caption,
                            subheadlineFont: 'Inter',
                            subheadlineSize: 24,
                            subheadlineWeight: 'normal',
                            subheadlineItalic: false,
                            subheadlineColor: '#F3F4F6',
                            body: slideBrief,
                            author: '',
                        },
                        'improve',
                        slide1Anchor,
                        '4:5'
                    );
                    newImg = slideRes?.[0]?.image;
                }
                if (newImg) {
                    setPack((prev) =>
                        prev
                            ? {
                                  ...prev,
                                  carouselSlides: prev.carouselSlides.map((s, idx) =>
                                      idx === target.index ? { ...s, image: newImg, error: undefined } : s
                                  ),
                              }
                            : prev
                    );
                }
            }

            if (newImg && user) {
                await deductCredits(user.id, 'Full Pack Single Asset Reload', CREDIT_COSTS.DESIGN_PER_VARIATION, {
                    feature: 'full_launch_pack_reload',
                    target: key,
                });
                await refreshCredits();
                if (newImg.url?.startsWith('data:image/')) {
                    const saved = await saveImageToLibrary({
                        dataUrl: newImg.url,
                        type: 'thumbnail',
                        title: `Full Pack Reload (${key}): ${ctx.resolvedTopic.slice(0, 32)}`,
                        platform: target.type === 'shorts' ? 'tiktok' : target.type === 'slide' ? 'daily_post' : 'youtube',
                        aspectRatio: target.type === 'shorts' ? '9:16' : target.type === 'slide' ? '4:5' : '16:9',
                    });
                    if (saved?.file_url) {
                        const urlKey =
                            target.type === 'shorts'
                                ? 'shorts'
                                : target.type === 'slide'
                                  ? `slide_${target.index}`
                                  : `thumb_${target.index}`;
                        savedLibraryUrlsRef.current[urlKey] = saved.file_url;
                        if (pack) {
                            const updatedPack: LaunchPackResult = {
                                ...pack,
                                thumbnails:
                                    target.type === 'thumb'
                                        ? pack.thumbnails.map((t, idx) =>
                                              idx === target.index ? { ...t, image: newImg } : t
                                          )
                                        : pack.thumbnails,
                                shortsCover: target.type === 'shorts' ? newImg : pack.shortsCover,
                                carouselSlides:
                                    target.type === 'slide'
                                        ? pack.carouselSlides.map((s, idx) =>
                                              idx === target.index ? { ...s, image: newImg } : s
                                          )
                                        : pack.carouselSlides,
                            };
                            persistPackToAccount(updatedPack);
                        }
                    }
                }
                toast.success('Fresh variation ready!');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not regenerate this asset.');
        } finally {
            setReloadingKey(null);
        }
    };

    const pillStyle = (active: boolean): React.CSSProperties => ({
        padding: '6px 11px',
        borderRadius: '999px',
        border: active ? '1.5px solid #571c86' : '1px solid #d8ccf0',
        background: active ? '#571c86' : '#ffffff',
        color: active ? '#ffffff' : '#374151',
        fontSize: '12px',
        fontWeight: 700,
        cursor: 'pointer',
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
    });

    const previewVisuals: ImageAsset[] = [
        ...(extractedYouTube?.thumbnail ? [extractedYouTube.thumbnail] : []),
        ...videoSnapshots,
    ].slice(0, 4);

    return (
        <div
            className="modal-overlay"
            onClick={onClose}
            style={{ zIndex: 1350, padding: '8px', alignItems: 'center', justifyContent: 'center' }}
        >
            <div
                onClick={(e) => e.stopPropagation()}
                style={{
                    width: 'min(920px, 100%)',
                    maxHeight: '95dvh',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    borderRadius: '16px',
                    background: '#ffffff',
                    color: '#111827',
                    boxShadow: '0 24px 64px rgba(15, 10, 30, 0.35)',
                }}
            >
                {/* Pinned Compact Header */}
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '10px',
                        padding: '12px 16px',
                        background: 'linear-gradient(135deg, #4c1d95 0%, #7e22ce 100%)',
                        color: '#ffffff',
                        flexShrink: 0,
                    }}
                >
                    <div style={{ minWidth: 0, flex: 1 }}>
                        <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800 }}>
                            🚀 1-Video Full Launch Pack
                        </h3>
                        <p style={{ margin: '2px 0 0', fontSize: '11.5px', color: '#e9d5ff', lineHeight: 1.3 }}>
                            Thumbnails, Shorts Cover, Viral Clips, Carousel &amp; Social Posts in one go
                        </p>
                    </div>
                    {user && (
                        <button
                            type="button"
                            onClick={() => {
                                setShowSavedPacks((v) => !v);
                                if (!showSavedPacks) refreshSavedPacksList();
                            }}
                            style={{
                                padding: '6px 10px',
                                borderRadius: '8px',
                                border: '1px solid rgba(255,255,255,0.35)',
                                background: showSavedPacks ? '#ffffff' : 'rgba(255,255,255,0.16)',
                                color: showSavedPacks ? '#571c86' : '#ffffff',
                                fontSize: '11.5px',
                                fontWeight: 700,
                                cursor: 'pointer',
                                flexShrink: 0,
                                whiteSpace: 'nowrap',
                            }}
                        >
                            📂 Saved Packs ({savedPacks.length})
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close launch pack"
                        style={{
                            width: '32px',
                            height: '32px',
                            borderRadius: '8px',
                            border: 'none',
                            background: 'rgba(255,255,255,0.18)',
                            color: '#ffffff',
                            fontSize: '20px',
                            cursor: 'pointer',
                            flexShrink: 0,
                        }}
                    >
                        &times;
                    </button>
                </div>

                {/* Single Smooth Scrollable Body (keeps full screen usable on phones & app!) */}
                <div
                    style={{
                        flex: 1,
                        minHeight: 0,
                        overflowY: 'auto',
                        WebkitOverflowScrolling: 'touch',
                        paddingBottom: 'calc(18px + env(safe-area-inset-bottom, 0px))',
                    }}
                >
                {showSavedPacks && user && (
                    <div
                        style={{
                            padding: '12px 16px',
                            background: '#f3eefc',
                            borderBottom: '1px solid #d8ccf0',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '8px',
                        }}
                    >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: '12.5px', fontWeight: 800, color: '#571c86' }}>
                                📂 Recent Launch Packs (kept 7 days)
                            </span>
                            <button
                                type="button"
                                onClick={() => setShowSavedPacks(false)}
                                style={{
                                    border: 'none',
                                    background: 'transparent',
                                    color: '#6b7280',
                                    fontSize: '12px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                }}
                            >
                                Hide
                            </button>
                        </div>
                        {isLoadingSavedPacks ? (
                            <div style={{ fontSize: '12px', color: '#6b7280' }}>Loading saved packs...</div>
                        ) : savedPacks.length === 0 ? (
                            <div style={{ fontSize: '12px', color: '#6b7280' }}>
                                No saved Launch Packs yet. Generate a pack and it auto-saves here for 7 days!
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '210px', overflowY: 'auto' }}>
                                {savedPacks.map((rec) => {
                                    const thumbCount = Array.isArray(rec.pack_data?.thumbnails) ? rec.pack_data.thumbnails.length : 0;
                                    const slideCount = Array.isArray(rec.pack_data?.carouselSlides) ? rec.pack_data.carouselSlides.length : 0;
                                    return (
                                        <div
                                            key={rec.id}
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                gap: '10px',
                                                padding: '8px 10px',
                                                borderRadius: '10px',
                                                background: '#ffffff',
                                                border: currentPackId === rec.id ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                            }}
                                        >
                                            <div style={{ minWidth: 0, flex: 1 }}>
                                                <div
                                                    style={{
                                                        fontSize: '12.5px',
                                                        fontWeight: 700,
                                                        color: '#111827',
                                                        overflow: 'hidden',
                                                        textOverflow: 'ellipsis',
                                                        whiteSpace: 'nowrap',
                                                    }}
                                                >
                                                    {rec.topic}
                                                </div>
                                                <div style={{ fontSize: '11px', color: '#6b7280' }}>
                                                    {thumbCount} thumbs · {slideCount} slides
                                                    {rec.repurpose_job_id ? ' · 🎬 clips' : ''} ·{' '}
                                                    {new Date(rec.created_at).toLocaleDateString()}
                                                </div>
                                            </div>
                                            <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                                                <button
                                                    type="button"
                                                    onClick={() => handleOpenSavedPack(rec)}
                                                    style={{
                                                        padding: '5px 10px',
                                                        borderRadius: '7px',
                                                        border: 'none',
                                                        background: '#571c86',
                                                        color: '#ffffff',
                                                        fontSize: '11.5px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    Open
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleDeleteSavedPack(rec.id)}
                                                    title="Delete saved pack"
                                                    style={{
                                                        padding: '5px 8px',
                                                        borderRadius: '7px',
                                                        border: '1px solid #fecaca',
                                                        background: '#fef2f2',
                                                        color: '#b91c1c',
                                                        fontSize: '11.5px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    🗑️
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}
                {/* Clean Pro Controls Panel (Step 1 Source → Step 2 Pack Grid → Step 3 Smart Locks → Build CTA) */}
                <div
                    style={{
                        padding: '16px',
                        borderBottom: pack ? '1px solid #ede6fa' : 'none',
                        background: '#f8f7fc',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '14px',
                    }}
                >
                    <input
                        ref={videoFileInputRef}
                        type="file"
                        accept="video/*"
                        style={{ display: 'none' }}
                        onChange={handleVideoFileSelected}
                    />

                    {/* STEP 1: VIDEO SOURCE */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <div style={{ fontSize: '11px', fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#6b7280' }}>
                            1. Video Source
                        </div>
                        <input
                            type="text"
                            value={videoInput}
                            onChange={(e) => {
                                setVideoInput(e.target.value);
                                if (extractedYouTube && e.target.value.trim() !== extractedYouTube.url) {
                                    setExtractedYouTube(null);
                                }
                            }}
                            placeholder="Paste YouTube URL or type your video topic..."
                            style={{
                                width: '100%',
                                boxSizing: 'border-box',
                                padding: '11px 13px',
                                borderRadius: '11px',
                                border: '1.5px solid #d8ccf0',
                                fontSize: '14.5px',
                                color: '#111827',
                                background: '#ffffff',
                                outline: 'none',
                            }}
                        />
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                            <button
                                type="button"
                                onClick={handleFetchYouTubePreview}
                                disabled={isExtractingVideo || isGenerating}
                                style={{
                                    padding: '10px 10px',
                                    borderRadius: '10px',
                                    border: looksLikeYouTubeUrl || extractedYouTube ? '1.5px solid #6d28d9' : '1.5px solid #e2d9f3',
                                    background: extractedYouTube ? '#f3e8ff' : '#ffffff',
                                    color: '#4c1d95',
                                    fontSize: '12.5px',
                                    fontWeight: 700,
                                    cursor: isExtractingVideo ? 'wait' : 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: '6px',
                                }}
                            >
                                <span>📥</span>
                                <span>{isExtractingVideo ? 'Fetching...' : extractedYouTube ? 'YouTube Ready ✓' : 'Fetch YouTube'}</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => videoFileInputRef.current?.click()}
                                disabled={isExtractingVideo || isGenerating}
                                style={{
                                    padding: '10px 10px',
                                    borderRadius: '10px',
                                    border: uploadedVideoFile ? '1.5px solid #6d28d9' : '1.5px solid #e2d9f3',
                                    background: uploadedVideoFile ? '#f3e8ff' : '#ffffff',
                                    color: '#4c1d95',
                                    fontSize: '12.5px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: '6px',
                                }}
                            >
                                <span>📹</span>
                                <span>{uploadedVideoFile ? 'Video Ready ✓' : 'Upload Video'}</span>
                            </button>
                        </div>
                    </div>

                    {/* Extracted Visual Snapshots Preview Strip (compact, non-heavy) */}
                    {(previewVisuals.length > 0 || extractedYouTube?.transcript) && (
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '10px',
                                flexWrap: 'wrap',
                                padding: '10px 12px',
                                borderRadius: '12px',
                                background: '#ffffff',
                                border: '1px solid #e4dcf2',
                            }}
                        >
                            <div style={{ display: 'flex', gap: '6px', alignItems: 'center', overflowX: 'auto' }}>
                                {previewVisuals.map((snap, i) => (
                                    <img
                                        key={snap.id}
                                        src={snap.url}
                                        alt={`Video frame ${i + 1}`}
                                        style={{
                                            width: '64px',
                                            height: '36px',
                                            objectFit: 'cover',
                                            borderRadius: '6px',
                                            border: '1px solid #d8ccf0',
                                            flexShrink: 0,
                                        }}
                                    />
                                ))}
                            </div>
                            <div style={{ flex: 1, minWidth: '170px', fontSize: '11.5px' }}>
                                <div style={{ fontWeight: 700, color: '#111827', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {uploadedVideoFile
                                        ? `${uploadedVideoFile.name} (${previewVisuals.length} frames)`
                                        : extractedYouTube?.title}
                                </div>
                                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '3px' }}>
                                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: '#4c1d95', fontWeight: 700, cursor: 'pointer' }}>
                                        <input
                                            type="checkbox"
                                            checked={useVideoVisuals}
                                            onChange={(e) => setUseVideoVisuals(e.target.checked)}
                                        />
                                        Use video visuals
                                    </label>
                                    {extractedYouTube?.transcript && (
                                        <span style={{ color: '#059669', fontWeight: 700 }}>✓ Transcript loaded</span>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* STEP 2: SYMMETRIC 2-COLUMN PACK DELIVERABLES GRID */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: '11px', fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#6b7280' }}>
                                2. What&apos;s In Your Pack
                            </span>
                            <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#571c86', background: '#efe7fb', padding: '2px 9px', borderRadius: '999px' }}>
                                {totalEstimatedCredits} credits total
                            </span>
                        </div>
                        <div
                            style={{
                                display: 'grid',
                                gridTemplateColumns: 'repeat(auto-fit, minmax(148px, 1fr))',
                                gap: '8px',
                            }}
                        >
                            {(
                                [
                                    {
                                        key: 'improvedThumb' as const,
                                        icon: '🖼️',
                                        title: 'Improved Thumb',
                                        sub: `${CREDIT_COSTS.DESIGN_PER_VARIATION} cr · 16:9`,
                                        active: checklist.improvedThumb,
                                        disabled: false,
                                    },
                                    {
                                        key: 'newConceptThumb' as const,
                                        icon: '✨',
                                        title: 'New Concept',
                                        sub: `${CREDIT_COSTS.DESIGN_PER_VARIATION} cr · 16:9`,
                                        active: checklist.newConceptThumb,
                                        disabled: false,
                                    },
                                    {
                                        key: 'shortsCover' as const,
                                        icon: '📱',
                                        title: 'Shorts Cover',
                                        sub: `${CREDIT_COSTS.DESIGN_PER_VARIATION} cr · 9:16`,
                                        active: checklist.shortsCover,
                                        disabled: false,
                                    },
                                    {
                                        key: 'promoCarousel' as const,
                                        icon: '🎠',
                                        title: '3-Slide Carousel',
                                        sub: `+${3 * CREDIT_COSTS.DESIGN_PER_VARIATION} cr · 4:5`,
                                        active: checklist.promoCarousel,
                                        disabled: false,
                                    },
                                    {
                                        key: 'viralClips' as const,
                                        icon: '🎬',
                                        title: '3 Viral Clips MP4',
                                        sub: hasVideoSource ? '+3 cr · 1080p' : 'Add video first',
                                        active: checklist.viralClips && hasVideoSource,
                                        disabled: !hasVideoSource,
                                    },
                                ]
                            ).map((item) => (
                                <button
                                    key={item.key}
                                    type="button"
                                    onClick={() => {
                                        if (item.disabled) {
                                            toast.info('Paste a YouTube link or upload a video to include 1080p Viral Short Clips!');
                                            return;
                                        }
                                        toggleCheck(item.key);
                                    }}
                                    style={{
                                        padding: '10px 11px',
                                        borderRadius: '12px',
                                        border: item.active ? '1.5px solid #571c86' : '1.5px solid #e5e1f0',
                                        background: item.active ? '#f5efff' : '#ffffff',
                                        opacity: item.disabled ? 0.6 : 1,
                                        cursor: 'pointer',
                                        textAlign: 'left',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '4px',
                                        position: 'relative',
                                        transition: 'all 0.15s ease',
                                    }}
                                >
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                                        <span style={{ fontSize: '16px', lineHeight: 1 }}>{item.icon}</span>
                                        <span
                                            style={{
                                                width: '18px',
                                                height: '18px',
                                                borderRadius: '50%',
                                                background: item.active ? '#571c86' : '#f3f4f6',
                                                color: item.active ? '#ffffff' : '#9ca3af',
                                                fontSize: '11px',
                                                fontWeight: 800,
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                            }}
                                        >
                                            {item.active ? '✓' : '+'}
                                        </span>
                                    </div>
                                    <div style={{ fontSize: '12.5px', fontWeight: 800, color: item.active ? '#3b0764' : '#1f2937', lineHeight: 1.2 }}>
                                        {item.title}
                                    </div>
                                    <div style={{ fontSize: '11px', fontWeight: 600, color: item.active ? '#6d28d9' : '#6b7280' }}>
                                        {item.sub}
                                    </div>
                                </button>
                            ))}

                            {/* 6th Tile: Always-Included Free Copy & Scripts (balances the 2x3 grid cleanly!) */}
                            <div
                                style={{
                                    padding: '10px 11px',
                                    borderRadius: '12px',
                                    border: '1.5px solid #bbf7d0',
                                    background: '#f0fdf4',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '4px',
                                }}
                            >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                                    <span style={{ fontSize: '16px', lineHeight: 1 }}>📝</span>
                                    <span
                                        style={{
                                            padding: '1px 6px',
                                            borderRadius: '999px',
                                            background: '#16a34a',
                                            color: '#ffffff',
                                            fontSize: '9.5px',
                                            fontWeight: 800,
                                        }}
                                    >
                                        FREE
                                    </span>
                                </div>
                                <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#14532d', lineHeight: 1.2 }}>
                                    Titles &amp; Posts
                                </div>
                                <div style={{ fontSize: '11px', fontWeight: 600, color: '#15803d' }}>
                                    IG · X · LI · YT Hooks
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* STEP 3: PRO TOGGLE SWITCHES (Clean Card) */}
                    <div
                        style={{
                            background: '#ffffff',
                            border: '1px solid #e5e1f0',
                            borderRadius: '12px',
                            overflow: 'hidden',
                        }}
                    >
                        {[
                            {
                                label: '🔒 Keep exact thumbnail words',
                                hint: 'Do not rewrite existing wording',
                                checked: keepExactWords,
                                toggle: () => setKeepExactWords((p) => !p),
                            },
                            {
                                label: '🎨 Same design across all formats',
                                hint: 'Match 9:16 & 4:5 to hero thumbnail',
                                checked: matchDesignAcrossFormats,
                                toggle: () => setMatchDesignAcrossFormats((p) => !p),
                            },
                        ].map((row, idx, arr) => (
                            <button
                                key={row.label}
                                type="button"
                                onClick={row.toggle}
                                style={{
                                    width: '100%',
                                    padding: '10px 12px',
                                    background: 'transparent',
                                    border: 'none',
                                    borderBottom: '1px solid #f3f0fa',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: '10px',
                                    cursor: 'pointer',
                                    textAlign: 'left',
                                }}
                            >
                                <div style={{ minWidth: 0 }}>
                                    <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#1f2937' }}>{row.label}</div>
                                    <div style={{ fontSize: '11px', color: '#6b7280', marginTop: '1px' }}>{row.hint}</div>
                                </div>
                                <div
                                    style={{
                                        width: '40px',
                                        height: '22px',
                                        borderRadius: '999px',
                                        background: row.checked ? '#571c86' : '#d1d5db',
                                        padding: '2px',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: row.checked ? 'flex-end' : 'flex-start',
                                        flexShrink: 0,
                                        transition: 'background 0.18s ease',
                                    }}
                                >
                                    <div
                                        style={{
                                            width: '18px',
                                            height: '18px',
                                            borderRadius: '50%',
                                            background: '#ffffff',
                                            boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                                        }}
                                    />
                                </div>
                            </button>
                        ))}
                        <div style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            <input
                                ref={faceFileInputRef}
                                type="file"
                                accept="image/*"
                                multiple
                                style={{ display: 'none' }}
                                onChange={handleCustomFaceSelected}
                            />
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                <div>
                                    <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#1f2937' }}>👤 Face &amp; physique lock</div>
                                    <div style={{ fontSize: '11px', color: '#6b7280' }}>Pick Brand Kit characters or upload face photos</div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => faceFileInputRef.current?.click()}
                                    style={{
                                        padding: '5px 10px',
                                        borderRadius: '999px',
                                        border: '1px dashed #c4b5fd',
                                        background: '#faf7ff',
                                        color: '#571c86',
                                        fontSize: '11.5px',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                    }}
                                >
                                    + Face Photo
                                </button>
                            </div>
                            {(savedCharacters.length > 0 || customFacePhotos.length > 0) && (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                                    {savedCharacters.map((char) => {
                                        const active = selectedCharIds.includes(char.id);
                                        return (
                                            <button
                                                key={char.id}
                                                type="button"
                                                onClick={() => toggleSelectedCharacter(char.id)}
                                                style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '5px',
                                                    padding: '3px 9px 3px 4px',
                                                    borderRadius: '999px',
                                                    border: active ? '1.5px solid #571c86' : '1px solid #d1d5db',
                                                    background: active ? '#f5efff' : '#ffffff',
                                                    color: active ? '#4c1d95' : '#374151',
                                                    fontSize: '11.5px',
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                }}
                                            >
                                                {char.photos[0]?.url && (
                                                    <img
                                                        src={char.photos[0].url}
                                                        alt={char.name}
                                                        style={{ width: '18px', height: '18px', borderRadius: '50%', objectFit: 'cover' }}
                                                    />
                                                )}
                                                {char.name}
                                            </button>
                                        );
                                    })}
                                    {customFacePhotos.map((photo, idx) => (
                                        <div
                                            key={photo.id}
                                            style={{
                                                position: 'relative',
                                                width: '30px',
                                                height: '30px',
                                                borderRadius: '8px',
                                                overflow: 'hidden',
                                                border: '1.5px solid #571c86',
                                            }}
                                        >
                                            <img src={photo.url} alt={`Face ${idx + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                            <button
                                                type="button"
                                                aria-label="Remove face photo"
                                                onClick={() => setCustomFacePhotos((prev) => prev.filter((p) => p.id !== photo.id))}
                                                style={{
                                                    position: 'absolute',
                                                    top: 0,
                                                    right: 0,
                                                    width: '14px',
                                                    height: '14px',
                                                    border: 'none',
                                                    background: 'rgba(17,24,39,0.8)',
                                                    color: '#fff',
                                                    fontSize: '10px',
                                                    lineHeight: 1,
                                                    cursor: 'pointer',
                                                    padding: 0,
                                                }}
                                            >
                                                ×
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* PRIMARY ACTION CTA AT BOTTOM OF CONTROLS (Natural Thumb Zone!) */}
                    <button
                        type="button"
                        onClick={handleGeneratePack}
                        disabled={isGenerating}
                        style={{
                            width: '100%',
                            padding: '14px 18px',
                            borderRadius: '12px',
                            border: 'none',
                            background: 'linear-gradient(135deg, #571c86 0%, #9333ea 100%)',
                            color: '#ffffff',
                            fontSize: '15px',
                            fontWeight: 800,
                            cursor: isGenerating ? 'wait' : 'pointer',
                            boxShadow: '0 8px 22px rgba(87, 28, 134, 0.28)',
                        }}
                    >
                        {isGenerating ? `⏳ ${stageText || 'Building Full Pack...'}` : `🚀 Build Full Pack (${totalEstimatedCredits} credits)`}
                    </button>
                </div>

                {/* Results Content (only takes space when generating or pack is ready) */}
                {(isGenerating || pack) && (
                <div style={{ padding: '16px' }}>
                    {isGenerating && !pack && (
                        <div style={{ textAlign: 'center', padding: '32px 16px' }}>
                            <div className="spinner" style={{ width: '36px', height: '36px', margin: '0 auto 14px' }} />
                            <div style={{ fontSize: '15px', fontWeight: 800, color: '#571c86' }}>{stageText}</div>
                            <div style={{ fontSize: '12.5px', color: '#6b7280', marginTop: '4px' }}>
                                Building your complete multi-platform launch kit...
                            </div>
                        </div>
                    )}

                    {pack && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                            {isGenerating && stageText && (
                                <div style={{ padding: '10px 14px', borderRadius: '10px', background: '#f5f0ff', border: '1px solid #d8ccf0', fontSize: '13px', fontWeight: 700, color: '#571c86' }}>
                                    ⏳ {stageText}
                                </div>
                            )}

                            {/* Clean Tabs + 1-Click Download Entire Pack */}
                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid #ede6fa', paddingBottom: '10px' }}>
                                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                    {pack.thumbnails.length > 0 && (
                                        <button type="button" onClick={() => setActiveTab('thumbnails')} style={pillStyle(activeTab === 'thumbnails')}>
                                            🖼️ Thumbnails &amp; Titles
                                        </button>
                                    )}
                                    <button type="button" onClick={() => setActiveTab('shorts')} style={pillStyle(activeTab === 'shorts')}>
                                        📱 Shorts, Hooks {repurposeJob ? '& MP4 Clips' : ''}
                                    </button>
                                    {pack.carouselSlides.length > 0 && (
                                        <button type="button" onClick={() => setActiveTab('carousel')} style={pillStyle(activeTab === 'carousel')}>
                                            🎠 Carousel ({pack.carouselSlides.length})
                                        </button>
                                    )}
                                    <button type="button" onClick={() => setActiveTab('promo')} style={pillStyle(activeTab === 'promo')}>
                                        📣 Social Posts (IG / X / LI / YT)
                                    </button>
                                </div>
                                {!isGenerating && (
                                    <button
                                        type="button"
                                        onClick={handleDownloadEntirePack}
                                        disabled={isExportingPack}
                                        style={{
                                            padding: '7px 14px',
                                            borderRadius: '999px',
                                            border: 'none',
                                            background: 'linear-gradient(135deg, #16a34a 0%, #15803d 100%)',
                                            color: '#ffffff',
                                            fontSize: '12px',
                                            fontWeight: 800,
                                            cursor: isExportingPack ? 'wait' : 'pointer',
                                            boxShadow: '0 4px 12px rgba(22, 163, 74, 0.25)',
                                        }}
                                    >
                                        {isExportingPack
                                            ? 'Packing...'
                                            : isNativeApp()
                                              ? '💾 Export Entire Pack'
                                              : '📦 Download Entire Pack (.zip)'}
                                    </button>
                                )}
                            </div>

                            {/* Tab 1: Thumbnails & Viral Titles */}
                            {activeTab === 'thumbnails' && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                                    {pack.thumbnails.some((t) => Boolean(t.image?.url)) && (
                                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                                            <button
                                                type="button"
                                                onClick={() => setShowYtFeedPreview((v) => !v)}
                                                style={{
                                                    padding: '6px 12px',
                                                    borderRadius: '999px',
                                                    border: showYtFeedPreview ? '1.5px solid #dc2626' : '1px solid #d8ccf0',
                                                    background: showYtFeedPreview ? '#fef2f2' : '#ffffff',
                                                    color: showYtFeedPreview ? '#b91c1c' : '#571c86',
                                                    fontSize: '12px',
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                }}
                                            >
                                                {showYtFeedPreview ? '📺 Hide YouTube Feed A/B Preview' : '📱 Preview in YouTube Feed (A/B Test)'}
                                            </button>
                                            {showYtFeedPreview && (
                                                <button
                                                    type="button"
                                                    onClick={() => setYtFeedDarkMode((d) => !d)}
                                                    style={{
                                                        padding: '5px 10px',
                                                        borderRadius: '999px',
                                                        border: '1px solid #d1d5db',
                                                        background: ytFeedDarkMode ? '#111827' : '#f9fafb',
                                                        color: ytFeedDarkMode ? '#ffffff' : '#111827',
                                                        fontSize: '11.5px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    {ytFeedDarkMode ? '🌙 Dark Mode' : '☀️ Light Mode'}
                                                </button>
                                            )}
                                        </div>
                                    )}

                                    {showYtFeedPreview && (
                                        <div
                                            style={{
                                                padding: '14px',
                                                borderRadius: '14px',
                                                background: ytFeedDarkMode ? '#0f0f0f' : '#ffffff',
                                                border: ytFeedDarkMode ? '1px solid #272727' : '1px solid #e5e7eb',
                                                display: 'grid',
                                                gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))',
                                                gap: '16px',
                                            }}
                                        >
                                            {pack.thumbnails
                                                .filter((t) => Boolean(t.image?.url))
                                                .map((thumb, idx) => {
                                                    const channelLabel = brandChannelName?.trim() || 'Your Channel';
                                                    const titlePreview = pack.viralTitles[idx] || pack.viralTitles[0] || pack.videoTopic;
                                                    return (
                                                        <div key={`yt_ab_${idx}`} style={{ display: 'flex', flexDirection: 'column', gap: '9px' }}>
                                                            <div
                                                                style={{
                                                                    fontSize: '10.5px',
                                                                    fontWeight: 800,
                                                                    letterSpacing: '0.04em',
                                                                    textTransform: 'uppercase',
                                                                    color: ytFeedDarkMode ? '#a855f7' : '#6b21a8',
                                                                }}
                                                            >
                                                                Option {idx === 0 ? 'A' : 'B'} · {thumb.label}
                                                            </div>
                                                            <div style={{ position: 'relative', aspectRatio: '16 / 9', borderRadius: '12px', overflow: 'hidden', background: '#1f2937' }}>
                                                                <img
                                                                    src={thumb.image!.url}
                                                                    alt={thumb.label}
                                                                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                                                />
                                                                <span
                                                                    style={{
                                                                        position: 'absolute',
                                                                        right: '6px',
                                                                        bottom: '6px',
                                                                        background: 'rgba(0,0,0,0.82)',
                                                                        color: '#ffffff',
                                                                        fontSize: '11px',
                                                                        fontWeight: 700,
                                                                        padding: '2px 5px',
                                                                        borderRadius: '4px',
                                                                    }}
                                                                >
                                                                    12:48
                                                                </span>
                                                            </div>
                                                            <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                                                                <div
                                                                    style={{
                                                                        width: '34px',
                                                                        height: '34px',
                                                                        borderRadius: '999px',
                                                                        background: 'linear-gradient(135deg, #571c86 0%, #9333ea 100%)',
                                                                        color: '#ffffff',
                                                                        fontSize: '14px',
                                                                        fontWeight: 800,
                                                                        display: 'flex',
                                                                        alignItems: 'center',
                                                                        justifyContent: 'center',
                                                                        flexShrink: 0,
                                                                    }}
                                                                >
                                                                    {channelLabel.charAt(0).toUpperCase()}
                                                                </div>
                                                                <div style={{ minWidth: 0, flex: 1 }}>
                                                                    <div
                                                                        style={{
                                                                            fontSize: '14px',
                                                                            fontWeight: 600,
                                                                            lineHeight: 1.3,
                                                                            color: ytFeedDarkMode ? '#f1f1f1' : '#0f0f0f',
                                                                            display: '-webkit-box',
                                                                            WebkitLineClamp: 2,
                                                                            WebkitBoxOrient: 'vertical',
                                                                            overflow: 'hidden',
                                                                        }}
                                                                    >
                                                                        {titlePreview}
                                                                    </div>
                                                                    <div
                                                                        style={{
                                                                            marginTop: '3px',
                                                                            fontSize: '12px',
                                                                            color: ytFeedDarkMode ? '#aaaaaa' : '#606060',
                                                                        }}
                                                                    >
                                                                        {channelLabel} · 128K views · 2 hours ago
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                        </div>
                                    )}

                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '14px' }}>
                                        {pack.thumbnails.map((thumb, idx) => (
                                            <div key={idx} style={{ border: '1px solid #e4dcf2', borderRadius: '14px', overflow: 'hidden', background: '#faf8fd' }}>
                                                <div style={{ aspectRatio: '16 / 9', background: '#ede6fa', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '10px', textAlign: 'center' }}>
                                                    {thumb.image?.url ? (
                                                        <img src={thumb.image.url} alt={thumb.label} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                                    ) : thumb.error || !isGenerating ? (
                                                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
                                                            <span style={{ fontSize: '12px', color: '#b91c1c', fontWeight: 700 }}>
                                                                {thumb.error || 'Thumbnail did not finish'}
                                                            </span>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleReloadSingleAsset({ type: 'thumb', index: idx })}
                                                                disabled={Boolean(reloadingKey) || isGenerating}
                                                                style={{ padding: '6px 12px', borderRadius: '8px', border: 'none', background: '#571c86', color: '#ffffff', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
                                                            >
                                                                {reloadingKey === `thumb_${idx}` ? 'Retrying...' : `🔄 Retry (${CREDIT_COSTS.DESIGN_PER_VARIATION} cr)`}
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <span style={{ fontSize: '12px', color: '#6b7280', fontWeight: 600 }}>Generating...</span>
                                                    )}
                                                </div>
                                                <div style={{ padding: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                                                    <div>
                                                        <div style={{ fontSize: '11px', fontWeight: 800, color: '#7e22ce', textTransform: 'uppercase' }}>{thumb.label}</div>
                                                        <div style={{ fontSize: '13px', fontWeight: 700, color: '#111827' }}>{thumb.headline}</div>
                                                    </div>
                                                    {thumb.image?.url && (
                                                        <div style={{ display: 'flex', gap: '6px', flexShrink: 0 }}>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleReloadSingleAsset({ type: 'thumb', index: idx })}
                                                                disabled={Boolean(reloadingKey) || isGenerating}
                                                                title={`Regenerate this thumbnail (${CREDIT_COSTS.DESIGN_PER_VARIATION} credits)`}
                                                                style={{ padding: '6px 9px', borderRadius: '8px', border: '1px solid #d8ccf0', background: '#ffffff', color: '#571c86', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
                                                            >
                                                                {reloadingKey === `thumb_${idx}` ? '...' : '🔄'}
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleExportAsset(thumb.image!.url, `crevo-pack-${thumb.kind}.png`)}
                                                                style={{ padding: '6px 12px', borderRadius: '8px', border: 'none', background: '#571c86', color: '#ffffff', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
                                                            >
                                                                {isNativeApp() ? 'Save' : 'Download'}
                                                            </button>
                                                        </div>
                                                    )}
                                                </div>
                                            </div>
                                        ))}
                                    </div>

                                    <div style={{ border: '1px solid #e4dcf2', borderRadius: '12px', padding: '14px', background: '#ffffff' }}>
                                        <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#571c86', marginBottom: '8px' }}>
                                            🔥 3 High-CTR Viral Titles (Click to Copy)
                                        </div>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                            {pack.viralTitles.map((t, i) => (
                                                <button
                                                    key={i}
                                                    type="button"
                                                    onClick={() => copyText(t, `Title #${i + 1}`)}
                                                    style={{ textAlign: 'left', padding: '9px 12px', borderRadius: '8px', border: '1px solid #ede6fa', background: '#faf8fd', color: '#111827', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}
                                                >
                                                    {i + 1}. {t}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Tab 2: Shorts Cover, Clip Hooks & Live 1080p MP4 Clips */}
                            {activeTab === 'shorts' && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                                    {/* Live Repurpose MP4 Job Card */}
                                    {repurposeJob && (
                                        <div style={{ border: '1.5px solid #c4b5fd', borderRadius: '14px', padding: '14px', background: '#f5f0ff' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
                                                <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#4c1d95' }}>
                                                    🎬 1080p Captioned Viral Short Clips ({repurposeJob.progress}%)
                                                </div>
                                                <span style={{ fontSize: '11.5px', fontWeight: 700, color: repurposeJob.status === 'completed' ? '#059669' : '#7e22ce' }}>
                                                    {repurposeJob.statusText}
                                                </span>
                                            </div>
                                            {repurposeJob.status !== 'completed' && repurposeJob.status !== 'failed' && (
                                                <div style={{ width: '100%', height: '8px', borderRadius: '999px', background: '#e4dcf2', overflow: 'hidden' }}>
                                                    <div style={{ width: `${Math.max(8, repurposeJob.progress)}%`, height: '100%', background: 'linear-gradient(90deg, #571c86, #9333ea)', transition: 'width 0.4s ease' }} />
                                                </div>
                                            )}
                                            {repurposeJob.clips.length > 0 && (
                                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px', marginTop: '12px' }}>
                                                    {repurposeJob.clips.map((c, idx) => {
                                                        const token = getAuthToken();
                                                        const fileUrl = `${resolveApiUrl(c.clip_url)}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
                                                        return (
                                                            <div key={c.id || idx} style={{ background: '#ffffff', borderRadius: '10px', padding: '10px', border: '1px solid #d8ccf0' }}>
                                                                <video
                                                                    src={fileUrl}
                                                                    controls
                                                                    playsInline
                                                                    style={{ width: '100%', borderRadius: '8px', maxHeight: '260px', background: '#000' }}
                                                                />
                                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '8px', gap: '6px' }}>
                                                                    <span style={{ fontSize: '12px', fontWeight: 700, color: '#111827' }}>
                                                                        {c.title || `Viral Clip ${idx + 1}`}
                                                                    </span>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleDownloadPackClip(fileUrl, idx)}
                                                                        style={{ padding: '6px 10px', borderRadius: '6px', border: 'none', background: '#571c86', color: '#ffffff', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
                                                                    >
                                                                        ⬇️ Download MP4
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '16px', alignItems: 'start' }}>
                                        {checklist.shortsCover && (
                                            <div style={{ border: '1px solid #e4dcf2', borderRadius: '14px', overflow: 'hidden', background: '#faf8fd' }}>
                                                <div style={{ aspectRatio: '9 / 16', background: '#ede6fa', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '10px', textAlign: 'center' }}>
                                                    {pack.shortsCover?.url ? (
                                                        <img src={pack.shortsCover.url} alt="9:16 Shorts Cover" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                                    ) : pack.shortsCoverError || !isGenerating ? (
                                                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
                                                            <span style={{ fontSize: '12px', color: '#b91c1c', fontWeight: 700 }}>
                                                                {pack.shortsCoverError || 'Cover did not finish'}
                                                            </span>
                                                            <button
                                                                type="button"
                                                                onClick={() => handleReloadSingleAsset({ type: 'shorts' })}
                                                                disabled={Boolean(reloadingKey) || isGenerating}
                                                                style={{ padding: '6px 12px', borderRadius: '8px', border: 'none', background: '#571c86', color: '#ffffff', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
                                                            >
                                                                {reloadingKey === 'shorts' ? 'Retrying...' : `🔄 Retry (${CREDIT_COSTS.DESIGN_PER_VARIATION} cr)`}
                                                            </button>
                                                        </div>
                                                    ) : (
                                                        <span style={{ fontSize: '12px', color: '#6b7280' }}>Generating 9:16...</span>
                                                    )}
                                                </div>
                                                {pack.shortsCover?.url && (
                                                    <div style={{ padding: '10px', display: 'flex', gap: '6px' }}>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleReloadSingleAsset({ type: 'shorts' })}
                                                            disabled={Boolean(reloadingKey) || isGenerating}
                                                            title={`Regenerate 9:16 Cover (${CREDIT_COSTS.DESIGN_PER_VARIATION} credits)`}
                                                            style={{ padding: '8px 10px', borderRadius: '8px', border: '1px solid #d8ccf0', background: '#ffffff', color: '#571c86', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
                                                        >
                                                            {reloadingKey === 'shorts' ? '...' : '🔄'}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleExportAsset(pack.shortsCover!.url, 'crevo-shorts-cover.png')}
                                                            style={{ flex: 1, padding: '8px', borderRadius: '8px', border: 'none', background: '#571c86', color: '#ffffff', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
                                                        >
                                                            {isNativeApp() ? 'Save 9:16' : 'Download 9:16'}
                                                        </button>
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                            <div style={{ fontSize: '13px', fontWeight: 800, color: '#571c86' }}>
                                                🎯 3 Viral Clip Hooks (For Shorts / Reels / TikTok)
                                            </div>
                                            {pack.clipHooks.map((clip, i) => (
                                                <div key={i} style={{ padding: '12px', borderRadius: '12px', border: '1px solid #e4dcf2', background: '#faf8fd' }}>
                                                    <div style={{ fontSize: '13px', fontWeight: 800, color: '#111827', marginBottom: '4px' }}>
                                                        Clip {i + 1}: {clip.title}
                                                    </div>
                                                    <div style={{ fontSize: '12.5px', color: '#4c1d95', fontWeight: 600 }}>
                                                        <strong>Hook (0–3s):</strong> &ldquo;{clip.hook}&rdquo;
                                                    </div>
                                                    <div style={{ fontSize: '12px', color: '#4b5563', marginTop: '3px' }}>
                                                        <strong>Payoff:</strong> {clip.payoff}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Tab 3: Promo Carousel */}
                            {activeTab === 'carousel' && (
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
                                    {pack.carouselSlides.map((slide) => (
                                        <div key={slide.slideNumber} style={{ border: '1px solid #e4dcf2', borderRadius: '14px', overflow: 'hidden', background: '#faf8fd' }}>
                                            <div style={{ aspectRatio: '4 / 5', background: '#ede6fa', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '10px', textAlign: 'center' }}>
                                                {slide.image?.url ? (
                                                    <img src={slide.image.url} alt={`Slide ${slide.slideNumber}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                                ) : slide.error || !isGenerating ? (
                                                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
                                                        <span style={{ fontSize: '12px', color: '#b91c1c', fontWeight: 700 }}>
                                                            {slide.error || `Slide ${slide.slideNumber} did not finish`}
                                                        </span>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleReloadSingleAsset({ type: 'slide', index: slide.slideNumber - 1 })}
                                                            disabled={Boolean(reloadingKey) || isGenerating}
                                                            style={{ padding: '6px 12px', borderRadius: '8px', border: 'none', background: '#571c86', color: '#ffffff', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
                                                        >
                                                            {reloadingKey === `slide_${slide.slideNumber - 1}` ? 'Retrying...' : `🔄 Retry (${CREDIT_COSTS.DESIGN_PER_VARIATION} cr)`}
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <span style={{ fontSize: '12px', color: '#6b7280', fontWeight: 600 }}>Generating slide {slide.slideNumber}...</span>
                                                )}
                                            </div>
                                            <div style={{ padding: '10px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                                                <div style={{ minWidth: 0 }}>
                                                    <div style={{ fontSize: '11px', fontWeight: 800, color: '#7e22ce' }}>SLIDE {slide.slideNumber}</div>
                                                    <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#111827', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                        {slide.headline}
                                                    </div>
                                                </div>
                                                {slide.image?.url && (
                                                    <div style={{ display: 'flex', gap: '5px', flexShrink: 0 }}>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleReloadSingleAsset({ type: 'slide', index: slide.slideNumber - 1 })}
                                                            disabled={Boolean(reloadingKey) || isGenerating}
                                                            title={`Regenerate Slide ${slide.slideNumber} (${CREDIT_COSTS.DESIGN_PER_VARIATION} credits)`}
                                                            style={{ padding: '5px 8px', borderRadius: '8px', border: '1px solid #d8ccf0', background: '#ffffff', color: '#571c86', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer' }}
                                                        >
                                                            {reloadingKey === `slide_${slide.slideNumber - 1}` ? '...' : '🔄'}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleExportAsset(slide.image!.url, `crevo-carousel-slide-${slide.slideNumber}.png`)}
                                                            style={{ padding: '5px 10px', borderRadius: '8px', border: 'none', background: '#571c86', color: '#ffffff', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer' }}
                                                        >
                                                            Save
                                                        </button>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {/* Tab 4: Platform-Tailored Social Posts */}
                            {activeTab === 'promo' && (
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '12px' }}>
                                    {(
                                        [
                                            { label: '📸 Instagram / Facebook', key: 'instagram' as const },
                                            { label: '𝕏 X / Twitter Post', key: 'twitter' as const },
                                            { label: '💼 LinkedIn Post', key: 'linkedin' as const },
                                            { label: '📌 YouTube Pinned Comment', key: 'youtubePinned' as const },
                                        ]
                                    ).map(({ label, key }) => {
                                        const textVal = pack.socialPosts[key];
                                        const withTags = key === 'instagram' ? `${textVal}\n\n${pack.hashtags.join(' ')}` : textVal;
                                        return (
                                            <div key={key} style={{ border: '1px solid #e4dcf2', borderRadius: '12px', padding: '13px', background: '#faf8fd', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                    <span style={{ fontSize: '12.5px', fontWeight: 800, color: '#571c86' }}>{label}</span>
                                                    <button
                                                        type="button"
                                                        onClick={() => copyText(withTags, label)}
                                                        style={{ padding: '5px 10px', borderRadius: '7px', border: 'none', background: '#571c86', color: '#ffffff', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer' }}
                                                    >
                                                        Copy
                                                    </button>
                                                </div>
                                                <div style={{ fontSize: '12.5px', lineHeight: 1.55, color: '#1f2937', whiteSpace: 'pre-wrap' }}>
                                                    {textVal}
                                                </div>
                                            </div>
                                        );
                                    })}
                                    <div style={{ gridColumn: '1 / -1', display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', paddingTop: '4px' }}>
                                        <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#6b7280' }}>Hashtags:</span>
                                        {pack.hashtags.map((tag, i) => (
                                            <span key={i} style={{ padding: '4px 9px', borderRadius: '999px', background: '#ede6fa', color: '#571c86', fontSize: '12px', fontWeight: 700 }}>
                                                {tag}
                                            </span>
                                        ))}
                                        <button
                                            type="button"
                                            onClick={() => copyText(pack.hashtags.join(' '), 'Hashtags')}
                                            style={{ marginLeft: 'auto', padding: '4px 10px', borderRadius: '7px', border: '1px solid #d8ccf0', background: '#ffffff', color: '#571c86', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer' }}
                                        >
                                            Copy Hashtags
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </div>
                )}
                </div>
            </div>
        </div>
    );
};
