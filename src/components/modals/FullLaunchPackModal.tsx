import React, { FC, useState } from 'react';
import type { GoogleGenAI } from '@google/genai';
import { toast } from 'react-toastify';
import { ColorsState, ImageAsset, LogoState, PreferencesState, SavedCharacter } from '../../types';
import { generateDesign } from '../../core/services/ai-providers/gemini';
import { apiRequest } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import { CREDIT_COSTS, deductCredits, hasEnoughCredits } from '../../services/payments/creditService';
import { triggerOutOfCreditsModal } from './OutOfCreditsModal';
import { saveImageToLibrary } from '../../services/libraryService';
import { exportOrShareImage, isNativeApp } from '../../lib/capacitor';
import { imageUrlToBase64 } from '../../shared/utils/image-utils';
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
}

interface LaunchPackResult {
    videoTopic: string;
    viralTitles: string[];
    thumbnails: { label: string; headline: string; image?: ImageAsset }[];
    shortsCover?: ImageAsset;
    clipHooks: ClipHookIdea[];
    promoCaption: string;
    hashtags: string[];
}

const PACK_CREDIT_COST = 3 * CREDIT_COSTS.DESIGN_PER_VARIATION; // 2 YT thumbnails + 1 Shorts cover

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
    const [videoInput, setVideoInput] = useState(defaultInput);
    const [useFaceLock, setUseFaceLock] = useState(savedCharacters.length > 0);
    const [useVideoThumbnail, setUseVideoThumbnail] = useState(true);
    const [isExtractingVideo, setIsExtractingVideo] = useState(false);
    const [extractedVideo, setExtractedVideo] = useState<{
        url: string;
        title: string;
        thumbnail: ImageAsset | null;
        transcript: string | null;
    } | null>(null);
    const [isGenerating, setIsGenerating] = useState(false);
    const [stageText, setStageText] = useState('');
    const [activeTab, setActiveTab] = useState<'thumbnails' | 'shorts' | 'promo'>('thumbnails');
    const [pack, setPack] = useState<LaunchPackResult | null>(null);

    const primaryFacePhotos = useFaceLock && savedCharacters.length > 0 ? savedCharacters[0].photos : [];
    const looksLikeYouTubeUrl = /(?:youtube\.com|youtu\.be)/i.test(videoInput.trim());

    const extractYouTubeAssets = async (
        rawInput: string
    ): Promise<{ title: string; thumbnail: ImageAsset | null; transcript: string | null }> => {
        const trimmed = rawInput.trim();
        if (!/(?:youtube\.com|youtu\.be)/i.test(trimmed)) {
            return { title: trimmed, thumbnail: null, transcript: null };
        }
        // Reuse cached extraction if user already fetched this exact URL
        if (extractedVideo && extractedVideo.url === trimmed) {
            return {
                title: extractedVideo.title,
                thumbnail: extractedVideo.thumbnail,
                transcript: extractedVideo.transcript,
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

        setExtractedVideo({ url: trimmed, title, thumbnail, transcript });
        return { title, thumbnail, transcript };
    };

    const handleFetchYouTubePreview = async () => {
        if (!looksLikeYouTubeUrl || isExtractingVideo) return;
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

    const handleGeneratePack = async () => {
        if (isGenerating) return;
        if (!videoInput.trim()) {
            toast.warning('Paste a YouTube link or enter your video title/topic.');
            return;
        }

        if (user) {
            const ok = await hasEnoughCredits(user.id, PACK_CREDIT_COST);
            if (!ok) {
                triggerOutOfCreditsModal({
                    requiredCredits: PACK_CREDIT_COST,
                    actionLabel: 'Generating Full Launch Pack',
                });
                toast.error(`Insufficient credits. Full Launch Pack requires ${PACK_CREDIT_COST} credits.`);
                return;
            }
        }

        setIsGenerating(true);
        setPack(null);
        setStageText(
            looksLikeYouTubeUrl
                ? 'Extracting YouTube thumbnail, title & transcript...'
                : 'Analyzing video & scripting your full launch strategy...'
        );

        try {
            const ytAssets = await extractYouTubeAssets(videoInput);
            const resolvedTopic = ytAssets.title || videoInput.trim();
            const sourceThumb = useVideoThumbnail ? ytAssets.thumbnail : null;
            const transcriptSnippet = ytAssets.transcript ? ytAssets.transcript.slice(0, 4000) : null;

            setStageText('Scripting viral titles, clip hooks & thumbnail concepts...');

            // Step 1: Generate complete launch blueprint (titles, thumbnail concepts, clip hooks, promo post)
            const planParts: any[] = [];
            if (sourceThumb?.base64 && sourceThumb?.mimeType) {
                planParts.push({
                    inlineData: { data: sourceThumb.base64, mimeType: sourceThumb.mimeType },
                });
            }
            planParts.push({
                text: `You are a top YouTube growth & multi-platform launch producer.
Create a complete Launch Pack for this video: "${resolvedTopic}".
Creator context: ${brandChannelName || ''} ${brandNicheBio || ''}.${
                    transcriptSnippet
                        ? `\n\nActual Video Transcript Excerpt (use real moments, hooks, and specifics from this transcript):\n${transcriptSnippet}`
                        : ''
                }${
                    sourceThumb
                        ? '\n\nThe attached image is the video’s CURRENT YouTube thumbnail — study its subject, setting, and visual style, and design stronger, higher-CTR upgraded concepts built around the real video.'
                        : ''
                }

Return STRICT JSON only (no markdown fences):
{
  "viralTitles": ["High-CTR YouTube Title 1", "High-CTR YouTube Title 2", "High-CTR YouTube Title 3"],
  "thumbnailConcepts": [
    {"label": "High-Curiosity Angle", "headline": "2-4 WORD HOOK", "scene": "Vivid high-CTR thumbnail composition upgrading the real video visuals with expressive emotion and bold visual contrast"},
    {"label": "Bold Result Angle", "headline": "2-4 WORD HOOK", "scene": "Second distinct viral thumbnail composition grounded in this exact video"}
  ],
  "shortsCoverHeadline": "2-4 WORD VERTICAL HOOK",
  "shortsCoverScene": "High-energy 9:16 vertical Shorts/Reels cover composition matching this exact video",
  "clipHooks": [
    {"title": "Clip 1 Title", "hook": "Opening 3-second spoken hook", "payoff": "Key takeaway / viral moment"},
    {"title": "Clip 2 Title", "hook": "Opening 3-second spoken hook", "payoff": "Key takeaway / viral moment"},
    {"title": "Clip 3 Title", "hook": "Opening 3-second spoken hook", "payoff": "Key takeaway / viral moment"}
  ],
  "promoCaption": "Punchy multi-platform launch announcement post for Instagram, X, and LinkedIn driving clicks to the new video",
  "hashtags": ["#youtube", "#creator", "#contentcreator"]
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

            const thumbConcepts = (Array.isArray(parsed.thumbnailConcepts) ? parsed.thumbnailConcepts : []).slice(0, 2);
            while (thumbConcepts.length < 2) {
                thumbConcepts.push({
                    label: thumbConcepts.length === 0 ? 'High-CTR Angle' : 'Alternate Angle',
                    headline: resolvedTopic.split(/\s+/).slice(0, 4).join(' ').toUpperCase(),
                    scene: resolvedTopic,
                });
            }

            const workingPack: LaunchPackResult = {
                videoTopic: resolvedTopic,
                viralTitles: Array.isArray(parsed.viralTitles) ? parsed.viralTitles.slice(0, 3).map(String) : [resolvedTopic],
                thumbnails: thumbConcepts.map((c: any) => ({
                    label: String(c?.label || 'Thumbnail'),
                    headline: String(c?.headline || ''),
                })),
                clipHooks: (Array.isArray(parsed.clipHooks) ? parsed.clipHooks : []).slice(0, 3).map((c: any, idx: number) => ({
                    title: String(c?.title || `Viral Clip ${idx + 1}`),
                    hook: String(c?.hook || ''),
                    payoff: String(c?.payoff || ''),
                })),
                promoCaption: String(parsed.promoCaption || `New video is live: ${resolvedTopic}`).trim(),
                hashtags: Array.isArray(parsed.hashtags)
                    ? parsed.hashtags.map((h: any) => {
                          const s = String(h).trim();
                          return s.startsWith('#') ? s : `#${s}`;
                      })
                    : ['#youtube', '#creator'],
            };

            setPack({ ...workingPack });
            let visualsGenerated = 0;

            // Step 2: Generate 2 YouTube 16:9 Thumbnails (using actual YouTube thumbnail via youtube_improve when available)
            const ytImagesForThumb: ImageAsset[] = [
                ...primaryFacePhotos,
                ...(sourceThumb ? [{ ...sourceThumb, id: sourceThumb.id.startsWith('yt_') ? sourceThumb.id : `yt_pack_${Date.now()}` }] : []),
            ];
            const thumbPlatform = sourceThumb ? 'youtube_improve' : 'youtube';

            for (let i = 0; i < thumbConcepts.length; i++) {
                const concept = thumbConcepts[i];
                setStageText(`Designing YouTube Thumbnail ${i + 1} of 2...`);
                try {
                    const res = await generateDesign(
                        ai,
                        ytImagesForThumb,
                        logo,
                        colors,
                        { ...preferences, variations: 1 },
                        thumbPlatform,
                        transcriptSnippet,
                        `${resolvedTopic}. Visual concept: ${concept.scene || resolvedTopic}`,
                        {
                            headline: String(concept.headline || '').trim(),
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
                            author: '',
                        },
                        'improve',
                        null,
                        '16:9'
                    );
                    const img = res?.[0]?.image;
                    if (img) {
                        workingPack.thumbnails[i] = { ...workingPack.thumbnails[i], image: img };
                        visualsGenerated++;
                        setPack({ ...workingPack, thumbnails: [...workingPack.thumbnails] });
                        if (user && img.url?.startsWith('data:image/')) {
                            saveImageToLibrary({
                                dataUrl: img.url,
                                type: 'thumbnail',
                                title: `Launch Pack Thumbnail ${i + 1}: ${resolvedTopic.slice(0, 40)}`,
                                platform: 'youtube',
                                aspectRatio: '16:9',
                            });
                        }
                    }
                } catch (e) {
                    console.error('Launch pack thumbnail error:', e);
                }
            }

            // Step 3: Generate 1 Vertical 9:16 Shorts/Reels Cover (include video thumbnail as primary visual asset!)
            setStageText('Designing 9:16 Shorts / Reels Cover...');
            try {
                const shortsSourceImages: ImageAsset[] = [
                    ...primaryFacePhotos,
                    ...(sourceThumb ? [{ ...sourceThumb, id: `pack_video_asset_${Date.now()}` }] : []),
                ];
                const shortRes = await generateDesign(
                    ai,
                    shortsSourceImages,
                    logo,
                    colors,
                    { ...preferences, variations: 1 },
                    'tiktok',
                    transcriptSnippet,
                    `${resolvedTopic}. Recompose the attached video visual cleanly into a vertical 9:16 Shorts/Reels cover: ${parsed.shortsCoverScene || resolvedTopic}`,
                    {
                        headline: String(parsed.shortsCoverHeadline || workingPack.thumbnails[0]?.headline || '').trim(),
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
                        author: '',
                    },
                    'improve',
                    null,
                    '9:16'
                );
                const shortImg = shortRes?.[0]?.image;
                if (shortImg) {
                    workingPack.shortsCover = shortImg;
                    visualsGenerated++;
                    setPack({ ...workingPack });
                    if (user && shortImg.url?.startsWith('data:image/')) {
                        saveImageToLibrary({
                            dataUrl: shortImg.url,
                            type: 'thumbnail',
                            title: `Launch Pack Shorts Cover: ${resolvedTopic.slice(0, 40)}`,
                            platform: 'tiktok',
                            aspectRatio: '9:16',
                        });
                    }
                }
            } catch (e) {
                console.error('Launch pack shorts cover error:', e);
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

            toast.success('Full Launch Pack is ready!');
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

    const handleExportAsset = async (imageUrl: string, filename: string, shareText?: string) => {
        try {
            await exportOrShareImage({
                imageUrl,
                filename,
                shareText,
                preferNativeShare: Boolean(shareText),
            });
        } catch (err: any) {
            toast.error(err?.message || 'Could not export image.');
        }
    };

    return (
        <div className="modal-overlay" onClick={onClose} style={{ zIndex: 1350 }}>
            <div
                onClick={(e) => e.stopPropagation()}
                style={{
                    width: 'min(880px, 96vw)',
                    maxHeight: '92vh',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    borderRadius: '18px',
                    background: '#ffffff',
                    color: '#111827',
                    boxShadow: '0 24px 64px rgba(15, 10, 30, 0.35)',
                }}
            >
                {/* Header */}
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '16px 20px',
                        background: 'linear-gradient(135deg, #4c1d95 0%, #7e22ce 100%)',
                        color: '#ffffff',
                    }}
                >
                    <div>
                        <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 800 }}>
                            🚀 1-Video Full Launch Pack
                        </h3>
                        <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#e9d5ff' }}>
                            2 Thumbnails + 3 Viral Titles + 9:16 Shorts Cover + 3 Clip Hooks + Promo Post
                        </p>
                    </div>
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
                        }}
                    >
                        &times;
                    </button>
                </div>

                {/* Simple 1-Input Bar */}
                <div style={{ padding: '16px 20px', borderBottom: '1px solid #ede6fa', background: '#faf8fd', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
                        <input
                            type="text"
                            value={videoInput}
                            onChange={(e) => {
                                setVideoInput(e.target.value);
                                if (extractedVideo && e.target.value.trim() !== extractedVideo.url) {
                                    setExtractedVideo(null);
                                }
                            }}
                            placeholder="Paste a YouTube URL or type your video title / topic..."
                            style={{
                                flex: '1 1 260px',
                                padding: '11px 14px',
                                borderRadius: '10px',
                                border: '1.5px solid #d8ccf0',
                                fontSize: '14px',
                                color: '#111827',
                                background: '#ffffff',
                            }}
                        />
                        {looksLikeYouTubeUrl && (
                            <button
                                type="button"
                                onClick={handleFetchYouTubePreview}
                                disabled={isExtractingVideo || isGenerating}
                                style={{
                                    padding: '11px 14px',
                                    borderRadius: '10px',
                                    border: '1.5px solid #d8ccf0',
                                    background: '#ffffff',
                                    color: '#571c86',
                                    fontSize: '13px',
                                    fontWeight: 700,
                                    cursor: isExtractingVideo ? 'wait' : 'pointer',
                                    whiteSpace: 'nowrap',
                                }}
                            >
                                {isExtractingVideo ? 'Extracting...' : '📥 Fetch Video'}
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={handleGeneratePack}
                            disabled={isGenerating}
                            style={{
                                padding: '11px 18px',
                                borderRadius: '10px',
                                border: 'none',
                                background: 'linear-gradient(135deg, #571c86 0%, #9333ea 100%)',
                                color: '#ffffff',
                                fontSize: '13.5px',
                                fontWeight: 800,
                                cursor: isGenerating ? 'wait' : 'pointer',
                                whiteSpace: 'nowrap',
                            }}
                        >
                            {isGenerating ? 'Building Pack...' : `🚀 Get Full Pack (${PACK_CREDIT_COST} credits)`}
                        </button>
                    </div>
                    {extractedVideo && (
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '12px',
                                padding: '10px 12px',
                                borderRadius: '10px',
                                background: '#ffffff',
                                border: '1px solid #d8ccf0',
                            }}
                        >
                            {extractedVideo.thumbnail?.url && (
                                <img
                                    src={extractedVideo.thumbnail.url}
                                    alt="Extracted YouTube thumbnail"
                                    style={{
                                        width: '96px',
                                        height: '54px',
                                        objectFit: 'cover',
                                        borderRadius: '6px',
                                        flexShrink: 0,
                                    }}
                                />
                            )}
                            <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#111827', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                    {extractedVideo.title}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginTop: '4px', fontSize: '11.5px' }}>
                                    {extractedVideo.thumbnail && (
                                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', color: '#4c1d95', fontWeight: 700, cursor: 'pointer' }}>
                                            <input
                                                type="checkbox"
                                                checked={useVideoThumbnail}
                                                onChange={(e) => setUseVideoThumbnail(e.target.checked)}
                                            />
                                            Use video thumbnail as visual base
                                        </label>
                                    )}
                                    {extractedVideo.transcript && (
                                        <span style={{ color: '#059669', fontWeight: 700 }}>✓ Transcript loaded</span>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', fontSize: '12px', color: '#6b7280' }}>
                        {savedCharacters.length > 0 ? (
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer', color: '#4c1d95', fontWeight: 700 }}>
                                <input
                                    type="checkbox"
                                    checked={useFaceLock}
                                    onChange={(e) => setUseFaceLock(e.target.checked)}
                                />
                                Lock Brand Kit face ({savedCharacters[0].name})
                            </label>
                        ) : (
                            <span>Tip: Save your face in Brand Kit to auto-lock your identity in every Launch Pack.</span>
                        )}
                        {stageText && <span style={{ fontWeight: 700, color: '#7e22ce' }}>{stageText}</span>}
                    </div>
                </div>

                {/* Body */}
                <div style={{ flex: 1, overflowY: 'auto', padding: '18px 20px' }}>
                    {!pack ? (
                        <div style={{ textAlign: 'center', padding: '44px 16px', color: '#6b7280' }}>
                            {isGenerating ? (
                                <>
                                    <div className="spinner" style={{ margin: '0 auto 14px' }} />
                                    <p style={{ margin: 0, fontWeight: 700, color: '#571c86' }}>{stageText}</p>
                                </>
                            ) : (
                                <>
                                    <div style={{ fontSize: '40px', marginBottom: '10px' }}>🚀</div>
                                    <h4 style={{ margin: '0 0 6px', fontSize: '16px', color: '#111827' }}>
                                        One click. Everything you need to launch a video.
                                    </h4>
                                    <p style={{ margin: 0, fontSize: '13px', maxWidth: '460px', marginInline: 'auto', lineHeight: 1.5 }}>
                                        Paste your YouTube link or video title above and tap <strong>Get Full Pack</strong> to generate thumbnails, viral titles, a 9:16 Shorts cover, clip hooks, and a ready-to-share promo post.
                                    </p>
                                </>
                            )}
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                            {/* Pack Tabs */}
                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                {[
                                    { id: 'thumbnails', label: '🖼️ Thumbnails & Titles' },
                                    { id: 'shorts', label: '📱 Shorts Cover & Hooks' },
                                    { id: 'promo', label: '💬 Promo Post' },
                                ].map((t) => {
                                    const active = activeTab === t.id;
                                    return (
                                        <button
                                            key={t.id}
                                            type="button"
                                            onClick={() => setActiveTab(t.id as any)}
                                            style={{
                                                padding: '7px 14px',
                                                borderRadius: '999px',
                                                border: active ? 'none' : '1px solid #dfd5f0',
                                                background: active ? '#571c86' : '#ffffff',
                                                color: active ? '#ffffff' : '#374151',
                                                fontSize: '12.5px',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                            }}
                                        >
                                            {t.label}
                                        </button>
                                    );
                                })}
                            </div>

                            {activeTab === 'thumbnails' && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px' }}>
                                        {pack.thumbnails.map((item, idx) => (
                                            <div key={idx} style={{ border: '1px solid #e5ddf4', borderRadius: '12px', overflow: 'hidden', background: '#faf8fd' }}>
                                                <div style={{ aspectRatio: '16 / 9', background: '#130e1c', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                                    {item.image ? (
                                                        <img src={item.image.url} alt={item.label} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                                    ) : (
                                                        <div className="spinner" />
                                                    )}
                                                </div>
                                                <div style={{ padding: '10px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                                                    <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#111827' }}>{item.label}</span>
                                                    {item.image && (
                                                        <button
                                                            type="button"
                                                            onClick={() => handleExportAsset(item.image!.url, `crevo-launch-thumb-${idx + 1}.png`)}
                                                            style={{
                                                                padding: '5px 11px',
                                                                borderRadius: '8px',
                                                                border: 'none',
                                                                background: '#571c86',
                                                                color: '#ffffff',
                                                                fontSize: '12px',
                                                                fontWeight: 700,
                                                                cursor: 'pointer',
                                                            }}
                                                        >
                                                            {isNativeApp() ? '📤 Share / Save' : '⬇️ Download'}
                                                        </button>
                                                    )}
                                                </div>
                                            </div>
                                        ))}
                                    </div>

                                    <div>
                                        <h4 style={{ margin: '0 0 8px', fontSize: '13.5px', fontWeight: 800, color: '#111827' }}>
                                            🔥 3 Viral YouTube Title Hooks
                                        </h4>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                            {pack.viralTitles.map((title, idx) => (
                                                <div
                                                    key={idx}
                                                    style={{
                                                        display: 'flex',
                                                        justifyContent: 'space-between',
                                                        alignItems: 'center',
                                                        gap: '10px',
                                                        padding: '10px 12px',
                                                        borderRadius: '10px',
                                                        border: '1px solid #e5ddf4',
                                                        background: '#ffffff',
                                                    }}
                                                >
                                                    <span style={{ fontSize: '13.5px', fontWeight: 600, color: '#111827' }}>{title}</span>
                                                    <button
                                                        type="button"
                                                        onClick={() => copyText(title, 'Title')}
                                                        style={{
                                                            padding: '5px 10px',
                                                            borderRadius: '8px',
                                                            border: '1px solid #d8ccf0',
                                                            background: '#faf7ff',
                                                            color: '#571c86',
                                                            fontSize: '12px',
                                                            fontWeight: 700,
                                                            cursor: 'pointer',
                                                            whiteSpace: 'nowrap',
                                                        }}
                                                    >
                                                        📋 Copy
                                                    </button>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}

                            {activeTab === 'shorts' && (
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px', alignItems: 'start' }}>
                                    <div style={{ border: '1px solid #e5ddf4', borderRadius: '12px', overflow: 'hidden', background: '#faf8fd' }}>
                                        <div style={{ aspectRatio: '9 / 16', maxHeight: '380px', background: '#130e1c', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto' }}>
                                            {pack.shortsCover ? (
                                                <img src={pack.shortsCover.url} alt="Shorts cover" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                            ) : (
                                                <div className="spinner" />
                                            )}
                                        </div>
                                        {pack.shortsCover && (
                                            <div style={{ padding: '10px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                <span style={{ fontSize: '12.5px', fontWeight: 700 }}>9:16 Shorts / Reels Cover</span>
                                                <button
                                                    type="button"
                                                    onClick={() => handleExportAsset(pack.shortsCover!.url, `crevo-shorts-cover-${Date.now()}.png`)}
                                                    style={{
                                                        padding: '5px 11px',
                                                        borderRadius: '8px',
                                                        border: 'none',
                                                        background: '#571c86',
                                                        color: '#ffffff',
                                                        fontSize: '12px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    {isNativeApp() ? '📤 Share / Save' : '⬇️ Download'}
                                                </button>
                                            </div>
                                        )}
                                    </div>

                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                        <h4 style={{ margin: 0, fontSize: '13.5px', fontWeight: 800 }}>✂️ 3 Viral Short Clip Hook Scripts</h4>
                                        {pack.clipHooks.map((clip, idx) => (
                                            <div key={idx} style={{ padding: '12px', borderRadius: '10px', border: '1px solid #e5ddf4', background: '#ffffff' }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                                                    <strong style={{ fontSize: '13px', color: '#4c1d95' }}>{idx + 1}. {clip.title}</strong>
                                                    <button
                                                        type="button"
                                                        onClick={() => copyText(`${clip.title}\nHook: ${clip.hook}\nPayoff: ${clip.payoff}`, 'Clip script')}
                                                        style={{
                                                            padding: '3px 9px',
                                                            borderRadius: '6px',
                                                            border: '1px solid #d8ccf0',
                                                            background: '#faf7ff',
                                                            color: '#571c86',
                                                            fontSize: '11px',
                                                            fontWeight: 700,
                                                            cursor: 'pointer',
                                                        }}
                                                    >
                                                        📋 Copy
                                                    </button>
                                                </div>
                                                <p style={{ margin: '0 0 4px', fontSize: '12.5px', color: '#111827' }}><strong>Hook:</strong> {clip.hook}</p>
                                                <p style={{ margin: 0, fontSize: '12px', color: '#6b7280' }}><strong>Payoff:</strong> {clip.payoff}</p>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {activeTab === 'promo' && (
                                <div style={{ border: '1px solid #e5ddf4', borderRadius: '12px', padding: '16px', background: '#faf8fd' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                                        <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 800, color: '#4c1d95' }}>
                                            Ready-to-Post Launch Announcement
                                        </h4>
                                        <div style={{ display: 'flex', gap: '8px' }}>
                                            <button
                                                type="button"
                                                onClick={() => copyText(`${pack.promoCaption}\n\n${pack.hashtags.join(' ')}`, 'Promo post')}
                                                style={{
                                                    padding: '6px 12px',
                                                    borderRadius: '8px',
                                                    border: '1px solid #d8ccf0',
                                                    background: '#ffffff',
                                                    color: '#571c86',
                                                    fontSize: '12px',
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                }}
                                            >
                                                📋 Copy Caption
                                            </button>
                                            {pack.thumbnails[0]?.image && (
                                                <button
                                                    type="button"
                                                    onClick={() =>
                                                        handleExportAsset(
                                                            pack.thumbnails[0].image!.url,
                                                            `crevo-launch-promo-${Date.now()}.png`,
                                                            `${pack.promoCaption}\n\n${pack.hashtags.join(' ')}`
                                                        )
                                                    }
                                                    style={{
                                                        padding: '6px 12px',
                                                        borderRadius: '8px',
                                                        border: 'none',
                                                        background: '#571c86',
                                                        color: '#ffffff',
                                                        fontSize: '12px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    📤 Share Image + Caption
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    <p style={{ margin: '0 0 10px', fontSize: '13.5px', lineHeight: 1.6, color: '#111827', whiteSpace: 'pre-wrap' }}>
                                        {pack.promoCaption}
                                    </p>
                                    <p style={{ margin: 0, fontSize: '12.5px', fontWeight: 600, color: '#7e22ce' }}>
                                        {pack.hashtags.join(' ')}
                                    </p>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};
