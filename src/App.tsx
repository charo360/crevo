import React, { useState, FC, useRef, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { GoogleGenAI } from "@google/genai";
import { createAiClient } from './core/services/ai-providers/openrouterClient';
import { toast } from 'react-toastify';
import {
    Platform, ImageAsset, SavedCharacter, VideoAsset, LogoState, TextState, ColorsState, 
    PreferencesState, DesignResult, AnalysisResult, 
    EditorState, EditableElement, ImagenAspectRatio, ResizeOption
} from './types';
import { VIBE_STYLES, PLATFORM_CONFIGS } from './constants';
import { 
    generateDesign, resizeThumbnailForSize, generateImage, editImage, 
    upscaleImage, analyzeVideoAndSuggestStyles, extractBestFacesFromVideoFrames
} from './core/services/ai-providers/gemini';
import { extractSmartThumbnailFrames } from './shared/utils/video-utils';
import { loadPreferences, savePreferences, loadEditorState, saveEditorState, clearEditorState } from './shared/utils/storage-utils';
import { Header } from './components/layout/Header';
import { Canvas } from './components/layout/Canvas';
// Sidebar will be imported from components/modules/Sidebar
import { Sidebar } from './components/modules/Sidebar';
import { MagicStudioModal } from './components/modals/MagicStudioModal';
import { PreviewModal } from './components/modals/PreviewModal';
import { FullLaunchPackModal } from './components/modals/FullLaunchPackModal';
import { AssistantPanel } from './components/modals/AssistantPanel';
import { Editor } from './components/modals/Editor';
import { RepurposeModule } from './features/content-repurpose/components/RepurposeModule';
import { YouTubeToolsView } from './components/modules/YouTubeToolsView';
import { DailyPostView, type SavedProductRef } from './components/modules/DailyPostView';
import { CreditManagement } from './components/dashboard/CreditManagement';
import { useAuth } from './contexts/AuthContext';
import { apiRequest } from './lib/api';
import { triggerOutOfCreditsModal } from './components/modals/OutOfCreditsModal';
import { hasEnoughCredits, deductCredits, CREDIT_COSTS } from './services/payments/creditService';
import { saveImageToLibrary } from './services/libraryService';
import { exportOrShareImage, notifySavedOnDevice } from './lib/capacitor';

interface AppProps {
    initialPlatform?: Platform;
    onPlatformChange?: (platform: Platform) => void;
    homePath?: string;
}

export const App: FC<AppProps> = ({ initialPlatform = 'youtube_improve', onPlatformChange, homePath }) => {
    const { user, refreshCredits } = useAuth();
    // Input state
    const [platform, setPlatform] = useState<Platform>(initialPlatform);
    const [outputAspectRatio, setOutputAspectRatio] = useState<string>(
        PLATFORM_CONFIGS[initialPlatform]?.aspectRatio || '16:9'
    );
    
    // Update platform when initialPlatform prop changes
    useEffect(() => {
        setPlatform(initialPlatform);
        setOutputAspectRatio(PLATFORM_CONFIGS[initialPlatform]?.aspectRatio || '16:9');
    }, [initialPlatform]);
    
    // Handle platform change
    const handlePlatformChange = (newPlatform: Platform) => {
        setPlatform(newPlatform);
        setOutputAspectRatio(PLATFORM_CONFIGS[newPlatform]?.aspectRatio || '16:9');
        if (onPlatformChange) {
            onPlatformChange(newPlatform);
        }
    };
    
    const [images, setImages] = useState<ImageAsset[]>([]);
    const [referenceThumbnail, setReferenceThumbnail] = useState<ImageAsset | null>(null);
    const [videoAsset, setVideoAsset] = useState<VideoAsset | null>(null);
    const [trimTimes, setTrimTimes] = useState({ start: 0, end: 1 });
    const [cutoutAssets, setCutoutAssets] = useState<ImageAsset[]>([]);
    const [isExtractingFaces, setIsExtractingFaces] = useState(false);

    const createDefaultText = (): TextState => ({
        headline: '', headlineFont: 'Inter', headlineSize: 48, headlineWeight: 'bold', headlineItalic: false, headlineColor: '#FFFFFF',
        subheadline: '', subheadlineFont: 'Inter', subheadlineSize: 24, subheadlineWeight: 'normal', subheadlineItalic: false, subheadlineColor: '#FFFFFF',
        author: ''
    });

    const [textByPlatform, setTextByPlatform] = useState<Partial<Record<Platform, TextState>>>({});
    const text: TextState = textByPlatform[platform] ?? createDefaultText();
    const setText: React.Dispatch<React.SetStateAction<TextState>> = (updater) => {
        setTextByPlatform(prev => {
            const current = prev[platform] ?? createDefaultText();
            const next = typeof updater === 'function' ? updater(current) : updater;
            return { ...prev, [platform]: next };
        });
    };
    const [logo, setLogo] = useState<LogoState>({
        url: null, base64: null, mimeType: null,
        size: 10, position: 'bottom-right', opacity: 1,
    });
    const [youtubeTranscript, setYoutubeTranscript] = useState<string | null>(null);
    const [originalYoutubeTitle, setOriginalYoutubeTitle] = useState<string>('');

    // Load preferences from localStorage
    const prefs = loadPreferences();
    const [colors, setColors] = useState<ColorsState>(prefs.colors);
    const [preferences, setPreferences] = useState<PreferencesState>(prefs.preferences);
    const [brandChannelName, setBrandChannelName] = useState<string>('');
    const [brandNicheBio, setBrandNicheBio] = useState<string>('');
    const [brandLocation, setBrandLocation] = useState<string>('');
    const [brandVibeTags, setBrandVibeTags] = useState<string[]>([]);
    const [savedCharacters, setSavedCharacters] = useState<SavedCharacter[]>([]);
    const [savedProducts, setSavedProducts] = useState<SavedProductRef[]>([]);
    const [contentMode, setContentMode] = useState<'creator' | 'business'>('creator');
    const brandKitAppliedRef = useRef<boolean>(false);
    const autoSelectedSingleCharRef = useRef<boolean>(false);

    // Auto-load saved Brand Kit (Named Characters, Logo, Brand Colors & Style) once per Studio mount
    useEffect(() => {
        if (!user || brandKitAppliedRef.current) return;
        let cancelled = false;
        apiRequest<{ brandKit: any }>('/api/user/brand-kit')
            .then((res) => {
                if (cancelled) return;
                const bk = res?.brandKit;
                if (!bk) return;
                brandKitAppliedRef.current = true;

                if (typeof bk.channel_name === 'string' && bk.channel_name.trim()) {
                    setBrandChannelName(bk.channel_name.trim());
                }
                if (typeof bk.niche_bio === 'string' && bk.niche_bio.trim()) {
                    setBrandNicheBio(bk.niche_bio.trim());
                }
                if (typeof bk.location === 'string' && bk.location.trim()) {
                    setBrandLocation(bk.location.trim());
                }
                if (Array.isArray(bk.vibe_tags)) {
                    setBrandVibeTags(bk.vibe_tags.filter((t: unknown) => typeof t === 'string' && t.trim()).slice(0, 4));
                }
                if (bk.content_mode === 'business' || bk.content_mode === 'creator') {
                    setContentMode(bk.content_mode);
                }
                if (bk.colors?.primary && bk.colors?.secondary && bk.colors?.accent && bk.colors?.background) {
                    setColors({
                        primary: bk.colors.primary,
                        secondary: bk.colors.secondary,
                        accent: bk.colors.accent,
                        background: bk.colors.background,
                    });
                }
                if (bk.preferred_style) {
                    setPreferences((prev) => ({ ...prev, style: bk.preferred_style }));
                }
                if (typeof bk.logo_data_url === 'string' && bk.logo_data_url.startsWith('data:image/')) {
                    const m = bk.logo_data_url.match(/^data:([^;]+);base64,(.+)$/s);
                    if (m) {
                        setLogo((prev) =>
                            prev.url
                                ? prev
                                : {
                                      ...prev,
                                      url: bk.logo_data_url,
                                      mimeType: m[1],
                                      base64: m[2],
                                      position: bk.logo_position || prev.position,
                                  }
                        );
                    }
                }
                const parsedCharacters: SavedCharacter[] = [];
                if (Array.isArray(bk.characters) && bk.characters.length > 0) {
                    bk.characters.forEach((c: any, cIdx: number) => {
                        const charId = String(c?.id || `brand_char_${cIdx}`);
                        const charName = (typeof c?.name === 'string' && c.name.trim()) || `Character ${cIdx + 1}`;
                        const charNiche = typeof c?.niche === 'string' ? c.niche.trim() : '';
                        const photos: ImageAsset[] = [];
                        if (Array.isArray(c?.photos)) {
                            c.photos.slice(0, 3).forEach((p: any, pIdx: number) => {
                                if (typeof p?.data_url === 'string' && p.data_url.startsWith('data:image/')) {
                                    const m = p.data_url.match(/^data:([^;]+);base64,(.+)$/s);
                                    if (m) {
                                        photos.push({
                                            id: `brand_char_${charId}_p${pIdx}`,
                                            mimeType: m[1],
                                            base64: m[2],
                                            url: p.data_url,
                                            characterId: charId,
                                            characterName: charName,
                                        });
                                    }
                                }
                            });
                        }
                        if (photos.length > 0) {
                            parsedCharacters.push({
                                id: charId,
                                name: charName,
                                ...(charNiche ? { niche: charNiche } : {}),
                                photos,
                            });
                        }
                    });
                } else if (Array.isArray(bk.face_images) && bk.face_images.length > 0) {
                    const legacyMap = new Map<string, SavedCharacter>();
                    bk.face_images.forEach((f: any, idx: number) => {
                        if (typeof f?.data_url === 'string' && f.data_url.startsWith('data:image/')) {
                            const m = f.data_url.match(/^data:([^;]+);base64,(.+)$/s);
                            if (m) {
                                const charName = (typeof f.label === 'string' && f.label.trim()) || `Character ${idx + 1}`;
                                const key = charName.toLowerCase();
                                const existing = legacyMap.get(key);
                                const charId = existing ? existing.id : `brand_char_${f.id || idx}`;
                                const asset: ImageAsset = {
                                    id: `brand_char_${charId}_p${existing ? existing.photos.length : 0}`,
                                    mimeType: m[1],
                                    base64: m[2],
                                    url: f.data_url,
                                    characterId: charId,
                                    characterName: charName,
                                };
                                if (existing) {
                                    if (existing.photos.length < 3) existing.photos.push(asset);
                                } else {
                                    legacyMap.set(key, { id: charId, name: charName, photos: [asset] });
                                }
                            }
                        }
                    });
                    parsedCharacters.push(...Array.from(legacyMap.values()));
                }
                if (parsedCharacters.length > 0) {
                    setSavedCharacters(parsedCharacters);
                    // Auto-select the character when the user has 1 saved character on thumbnail/cover creation modes
                    if (
                        parsedCharacters.length === 1 &&
                        platform !== 'youtube_improve' &&
                        platform !== 'resize' &&
                        !autoSelectedSingleCharRef.current
                    ) {
                        autoSelectedSingleCharRef.current = true;
                        setImages((prev) => (prev.length === 0 ? parsedCharacters[0].photos : prev));
                    }
                }
                // Products catalog (business brand kit) — product photos become generation references in Daily Post
                const parsedProducts: SavedProductRef[] = [];
                if (Array.isArray(bk.products)) {
                    bk.products.slice(0, 6).forEach((p: any, idx: number) => {
                        const productName = typeof p?.name === 'string' ? p.name.trim() : '';
                        if (!productName) return;
                        const productId = String(p?.id || `brand_product_${idx}`);
                        const price = typeof p?.price === 'string' ? p.price.trim() : '';
                        const description = typeof p?.description === 'string' ? p.description.trim() : '';
                        let photo: ImageAsset | null = null;
                        if (typeof p?.photo_data_url === 'string' && p.photo_data_url.startsWith('data:image/')) {
                            const m = p.photo_data_url.match(/^data:([^;]+);base64,(.+)$/s);
                            if (m) {
                                photo = {
                                    id: `brand_product_${productId}_p0`,
                                    mimeType: m[1],
                                    base64: m[2],
                                    url: p.photo_data_url,
                                    productId,
                                    productName,
                                    productPrice: price,
                                    productDescription: description,
                                };
                            }
                        }
                        parsedProducts.push({ id: productId, name: productName, price, description, photo });
                    });
                }
                if (parsedProducts.length > 0) {
                    setSavedProducts(parsedProducts);
                }
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [user]);

    // When switching from Improve Thumbnail to a creation tab, auto-select single saved character once if images is empty
    useEffect(() => {
        if (
            platform !== 'youtube_improve' &&
            platform !== 'resize' &&
            savedCharacters.length === 1 &&
            !autoSelectedSingleCharRef.current
        ) {
            autoSelectedSingleCharRef.current = true;
            setImages((prev) => (prev.length === 0 ? savedCharacters[0].photos : prev));
        }
    }, [platform, savedCharacters]);
    
    // App status state (persist finished results in sessionStorage; never persist in-progress loading overlays)
    const [results, setResults] = useState<DesignResult[]>(() => {
        try {
            const saved = sessionStorage.getItem('revo3.latestResults');
            if (!saved) return [];
            const parsed: DesignResult[] = JSON.parse(saved);
            return parsed
                .filter((r) => !r.isResizing && !r.image?.id?.startsWith('batch_resize_') && !r.image?.id?.startsWith('resizing_'))
                .map((r) => ({ ...r, isEditing: false, isUpscaling: false, isResizing: false }));
        } catch {
            return [];
        }
    });

    const getLibraryResultKey = (item: DesignResult): string | null => {
        if (!item.image?.url) return null;
        return item.image.id || `${item.image.url.slice(0, 80)}_${item.image.url.length}`;
    };

    const savedLibraryIdsRef = useRef<Set<string>>(
        (() => {
            const keys = new Set<string>();
            try {
                const stored = sessionStorage.getItem('revo3.savedLibraryIds');
                if (stored) {
                    const parsed = JSON.parse(stored);
                    if (Array.isArray(parsed)) {
                        parsed.forEach((k) => typeof k === 'string' && keys.add(k));
                    }
                }
                // Also mark any results already restored from sessionStorage so remounting/tab-switching never re-saves them
                const restored = sessionStorage.getItem('revo3.latestResults');
                if (restored) {
                    const parsedResults: DesignResult[] = JSON.parse(restored);
                    if (Array.isArray(parsedResults)) {
                        for (const item of parsedResults) {
                            const key = item.image?.id || (item.image?.url ? `${item.image.url.slice(0, 80)}_${item.image.url.length}` : null);
                            if (key) keys.add(key);
                        }
                    }
                }
            } catch {
                // Ignore sessionStorage errors
            }
            return keys;
        })()
    );

    useEffect(() => {
        const finishedResults = results.filter(
            (r) => !r.isResizing && !r.isEditing && !r.isUpscaling
        );
        if (finishedResults.length === 0) {
            try {
                sessionStorage.removeItem('revo3.latestResults');
            } catch {
                // Ignore
            }
            return;
        }

        // Save to Library first: persisting full base64 results in sessionStorage can throw on
        // quota, and it must never prevent the library save that runs alongside it.
        if (user) {
            let addedAny = false;
            for (const item of finishedResults) {
                const key = getLibraryResultKey(item);
                if (key && item.image?.url?.startsWith('data:image/') && !savedLibraryIdsRef.current.has(key)) {
                    savedLibraryIdsRef.current.add(key);
                    addedAny = true;
                    saveImageToLibrary({
                        dataUrl: item.image.url,
                        type: platform === 'resize' || item.resizedFrom ? 'resize' : 'thumbnail',
                        title: item.variationName || PLATFORM_CONFIGS[platform]?.title || 'Generated Design',
                        platform,
                        aspectRatio: item.resizeSpec?.aspectRatio || PLATFORM_CONFIGS[platform]?.aspectRatio || '',
                    });
                }
            }
            if (addedAny) {
                try {
                    const recentKeys = Array.from(savedLibraryIdsRef.current).slice(-100);
                    sessionStorage.setItem('revo3.savedLibraryIds', JSON.stringify(recentKeys));
                } catch {
                    // Ignore quota errors
                }
            }
        }

        try {
            sessionStorage.setItem('revo3.latestResults', JSON.stringify(finishedResults));
        } catch {
            // Quota exceeded: keep server-backed results only so the UI state can still restore.
            try {
                const lightweight = finishedResults.filter(
                    (r) => !String(r.image?.url || '').startsWith('data:')
                );
                if (lightweight.length > 0) {
                    sessionStorage.setItem('revo3.latestResults', JSON.stringify(lightweight));
                } else {
                    sessionStorage.removeItem('revo3.latestResults');
                }
            } catch {
                try {
                    sessionStorage.removeItem('revo3.latestResults');
                } catch {
                    // Ignore
                }
            }
        }
    }, [results]);
    const [isGenerating, setIsGenerating] = useState(false);
    const [generationStep, setGenerationStep] = useState(0);
    const [generationElapsedSec, setGenerationElapsedSec] = useState(0);
    const generationStartedAtRef = useRef(0);
    const [isBatchResizing, setIsBatchResizing] = useState(false);
    const [isGeneratingImage, setIsGeneratingImage] = useState(false);
    // State updates are async; same-tick double activation would slip past the
    // state guards, so busy flags are mirrored in refs that flip immediately.
    const generatingRef = useRef(false);
    const batchResizeRef = useRef(false);
    const generateImageRef = useRef(false);
    const editConfirmRef = useRef(false);
    const upscaleRef = useRef(false);
    const adaptResizeRef = useRef(false);
    const [isAnalyzing, setIsAnalyzing] = useState(false);
    const [analysisResult, setAnalysisResult] = useState<AnalysisResult | null>(null);
    const [editingImage, setEditingImage] = useState<ImageAsset | null>(null);
    const [editorState, setEditorState] = useState<EditorState | null>(null);
    const [previewingImage, setPreviewingImage] = useState<ImageAsset | null>(null);

    // Crevo Help Guide & Launch Pack State
    const [isAssistantOpen, setIsAssistantOpen] = useState(false);
    const [isLaunchPackOpen, setIsLaunchPackOpen] = useState(false);

    // Mobile Sidebar State
    const [isSidebarOpen, setIsSidebarOpen] = useState(false);
    const [mobileStudioPane, setMobileStudioPane] = useState<'create' | 'results'>('create');

    // Auto-switch to Results pane on mobile when generation starts or finishes
    useEffect(() => {
        if (isGenerating) {
            setMobileStudioPane('results');
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
    }, [isGenerating]);

    // Live elapsed timer for the staged generation checklist
    useEffect(() => {
        if (!isGenerating) return;
        const interval = window.setInterval(() => {
            setGenerationElapsedSec(Math.round((Date.now() - generationStartedAtRef.current) / 1000));
        }, 1000);
        return () => window.clearInterval(interval);
    }, [isGenerating]);

    const ai = useRef<GoogleGenAI>(createAiClient());
    
    // Save preferences to localStorage on change
    useEffect(() => {
        savePreferences(colors, preferences);
    }, [preferences, colors]);

    // Check for a saved editor session on initial load
    useEffect(() => {
        const savedState = loadEditorState();
        if (savedState) {
            if (window.confirm("You have a saved editor project. Would you like to restore it?")) {
                setEditorState(savedState);
            } else {
                clearEditorState();
            }
        }
    }, []);

    const handleGenerate = async (improveMode: 'improve' | 'reimagine' = 'improve') => {
        if (isGenerating || generatingRef.current) return;
        // Latch before the async credit check so a double tap cannot start two runs.
        generatingRef.current = true;
        setIsGenerating(true);

        const requestedVariations = Math.max(1, Number(preferences.variations || 1));
        const requiredCredits = requestedVariations * CREDIT_COSTS.DESIGN_PER_VARIATION;

        // Check credits before generating (2 credits per generated image variation)
        if (user) {
            const hasCredits = await hasEnoughCredits(user.id, requiredCredits);
            if (!hasCredits) {
                generatingRef.current = false;
                setIsGenerating(false);
                triggerOutOfCreditsModal({ requiredCredits, actionLabel: `Generating ${requestedVariations} thumbnail${requestedVariations > 1 ? 's' : ''}` });
                toast.error(`Insufficient credits. Generating ${requestedVariations} image${requestedVariations > 1 ? 's' : ''} requires ${requiredCredits} credits.`);
                return;
            }
        }

        setResults([]);
        generationStartedAtRef.current = Date.now();
        setGenerationStep(0);
        setGenerationElapsedSec(0);
        // Close sidebar on mobile after starting generation
        setIsSidebarOpen(false);

        try {
            let videoFrames: ImageAsset[] = [];
            if (videoAsset) {
                videoFrames = await extractSmartThumbnailFrames(videoAsset.url, trimTimes.start, trimTimes.end, 4, videoAsset.file);
            }
            // Auto-attach any saved character explicitly mentioned by name in the headline/subheadline/body/title
            const combinedPromptText = [
                text.headline,
                text.subheadline,
                text.body,
                originalYoutubeTitle,
            ]
                .filter(Boolean)
                .join(' ');
            const autoMatchedPhotos: ImageAsset[] = [];
            if (savedCharacters.length > 0 && combinedPromptText.trim()) {
                for (const char of savedCharacters) {
                    const alreadyIncluded = images.some((img) => img.characterId === char.id);
                    if (alreadyIncluded) continue;
                    const escaped = char.name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    if (escaped && new RegExp(`\\b${escaped}\\b`, 'i').test(combinedPromptText)) {
                        autoMatchedPhotos.push(...char.photos);
                    }
                }
            }
            const allImages = [...images, ...autoMatchedPhotos, ...videoFrames];
            const results = await generateDesign(
                ai.current,
                allImages,
                logo,
                colors,
                preferences,
                platform,
                youtubeTranscript,
                originalYoutubeTitle,
                text,
                improveMode,
                referenceThumbnail,
                outputAspectRatio,
                (step) => setGenerationStep((prev) => Math.max(prev, step))
            );
            
            // Deduct credits based on actual generated images (2 credits per image) and refresh navbar balance
            if (user) {
                const platformName = PLATFORM_CONFIGS[platform].title;
                const actualCount = Math.max(1, results.length);
                const actualCredits = actualCount * CREDIT_COSTS.DESIGN_PER_VARIATION;
                await deductCredits(user.id, `Generate ${platformName} (${actualCount}x)`, actualCredits, { platform, count: actualCount });
                await refreshCredits();
            }
            
            setResults(results);
            toast.success('Designs generated successfully!');
        } catch (e: any) {
            console.error(e);
            toast.error(`An error occurred: ${e.message || 'Failed to generate designs'}`);
        } finally {
            generatingRef.current = false;
            setIsGenerating(false);
        }
    };

    const handleVideoAssetChange = (nextVideo: VideoAsset | null) => {
        setVideoAsset(nextVideo);
        setAnalysisResult(null);
        setTrimTimes({ start: 0, end: 1 });
        setCutoutAssets([]);
        setImages(prev => prev.filter(img => !img.id.startsWith('face_')));
        setText(createDefaultText());
        setResults([]);
    };

    const handleAnalyzeVideo = async () => {
        if (!videoAsset || isAnalyzing) return;

        if (user) {
            const hasCredits = await hasEnoughCredits(user.id, CREDIT_COSTS.ANALYZE_VIDEO);
            if (!hasCredits) {
                triggerOutOfCreditsModal({ requiredCredits: CREDIT_COSTS.ANALYZE_VIDEO, actionLabel: 'Analyzing video' });
                toast.error(`Insufficient credits. Analyzing video requires ${CREDIT_COSTS.ANALYZE_VIDEO} credit.`);
                return;
            }
        }

        setIsAnalyzing(true);
        setAnalysisResult(null);

        try {
            const frames = await extractSmartThumbnailFrames(videoAsset.url, trimTimes.start, trimTimes.end, 6, videoAsset.file);
            const result = await analyzeVideoAndSuggestStyles(ai.current, frames);
            if (user) {
                await deductCredits(user.id, 'Analyze Video', CREDIT_COSTS.ANALYZE_VIDEO, { feature: 'analyze_video' });
                await refreshCredits();
            }
            setAnalysisResult(result);
            setColors(result.suggestedColors);
            setPreferences(prev => ({ ...prev, style: result.suggestedStyle }));
            if (result.suggestedHeadline || result.suggestedSubheadline) {
                setText(prev => ({
                    ...prev,
                    headline: result.suggestedHeadline || prev.headline,
                    subheadline: result.suggestedSubheadline ?? prev.subheadline,
                }));
            }
            toast.success('Video analyzed — style, colors & headline hooks suggested!');
        } catch (e: any) {
            console.error(e);
            toast.error(`Failed to analyze video: ${e.message || 'Unknown error'}`);
        } finally {
            setIsAnalyzing(false);
        }
    };

    const handleExtractFaces = async () => {
        if (!videoAsset || isExtractingFaces) return;

        if (user) {
            const hasCredits = await hasEnoughCredits(user.id, CREDIT_COSTS.EXTRACT_FACES);
            if (!hasCredits) {
                triggerOutOfCreditsModal({ requiredCredits: CREDIT_COSTS.EXTRACT_FACES, actionLabel: 'Extracting faces' });
                toast.error(`Insufficient credits. Extracting faces requires ${CREDIT_COSTS.EXTRACT_FACES} credit.`);
                return;
            }
        }

        setIsExtractingFaces(true);
        try {
            // Scan signal-selected, sharpness-filtered frames (audio peaks + distinct scenes) to capture peak expressions & distinct people
            const frames = await extractSmartThumbnailFrames(videoAsset.url, trimTimes.start, trimTimes.end, 8, videoAsset.file);
            if (!frames || frames.length === 0) {
                throw new Error("Could not extract frames from the video.");
            }
            const { cutouts, selectedMoments, scannedCount } = await extractBestFacesFromVideoFrames(ai.current, frames);
            const allExtracted = [...cutouts, ...selectedMoments];
            if (user) {
                await deductCredits(user.id, 'Extract Faces', CREDIT_COSTS.EXTRACT_FACES, {
                    feature: 'extract_faces',
                    count: allExtracted.length,
                    scannedFrames: scannedCount,
                });
                await refreshCredits();
            }
            setCutoutAssets(prev => [...prev, ...allExtracted]);
            setImages(prev => [...prev, ...allExtracted]);
            toast.success(
                selectedMoments.length > 0
                    ? `Scanned ${scannedCount} frames — added ${cutouts.length} face cutout + ${selectedMoments.length} best video shot(s) for a realistic thumbnail!`
                    : `Scanned ${scannedCount} frames — extracted ${cutouts.length} sharpest face cutout and added to your Images!`
            );
        } catch (e: any) {
            console.error(e);
            toast.error(`Failed to extract faces: ${e.message || 'Unknown error'}`);
        } finally {
            setIsExtractingFaces(false);
        }
    };

    const handleOpenEditor = (result: DesignResult) => {
        if (!result.image) return;

        const platformConfig = PLATFORM_CONFIGS[platform];
        const [width, height] = platformConfig.aspectRatio.split(':').map(Number);
        const canvasHeight = 720;
        const canvasWidth = (canvasHeight / height) * width;

        const headlineContent = result.suggestedHeadline || text.headline;
        const subheadlineContent = result.suggestedSubheadline || text.subheadline;

        const headlineElement: EditableElement = {
            id: `text_${Date.now()}`, type: 'text',
            x: canvasWidth * 0.1, y: canvasHeight * 0.65,
            width: canvasWidth * 0.8, height: 100, rotation: 0,
            content: headlineContent, fontFamily: text.headlineFont, fontSize: text.headlineSize,
            fontWeight: text.headlineWeight, fontStyle: text.headlineItalic ? 'italic' : 'normal', color: text.headlineColor,
        };
        const subheadlineElement: EditableElement = {
            id: `text_${Date.now()+1}`, type: 'text',
            x: canvasWidth * 0.1, y: canvasHeight * 0.8,
            width: canvasWidth * 0.8, height: 50, rotation: 0,
            content: subheadlineContent, fontFamily: text.subheadlineFont, fontSize: text.subheadlineSize,
            fontWeight: text.subheadlineWeight, fontStyle: text.subheadlineItalic ? 'italic' : 'normal', color: text.subheadlineColor,
        };

        const newEditorState: EditorState = {
            background: result.image,
            elements: [headlineElement, subheadlineElement].filter(el => el.content),
            aspectRatio: platformConfig.aspectRatio,
        };
        setEditorState(newEditorState);
        saveEditorState(newEditorState);
    };
    
    const handleCloseEditor = () => {
        setEditorState(null);
        clearEditorState();
    };

    const handleAdaptDesign = async (sourceImage: ImageAsset, option: ResizeOption) => {
        if (adaptResizeRef.current) return;
        adaptResizeRef.current = true;
        if (user) {
            const hasCredits = await hasEnoughCredits(user.id, CREDIT_COSTS.RESIZE_PER_SIZE);
            if (!hasCredits) {
                adaptResizeRef.current = false;
                triggerOutOfCreditsModal({ requiredCredits: CREDIT_COSTS.RESIZE_PER_SIZE, actionLabel: 'Smart Resize' });
                toast.error(`Insufficient credits. Resizing requires ${CREDIT_COSTS.RESIZE_PER_SIZE} credit per size.`);
                return;
            }
        }

        const tempId = `resizing_${option.id}_${Date.now()}`;
        const placeholderCard: DesignResult = {
            image: { ...sourceImage, id: tempId },
            isResizing: true,
            resizingLabel: option.label,
            resizeStep: 0,
            description: `Resizing · ${option.label}`,
        };

        // Drop a loading card right onto the current canvas without wiping existing thumbnails or switching tabs
        setResults(prev => [...prev, placeholderCard]);

        try {
            const resizedResult = await resizeThumbnailForSize(ai.current, sourceImage, option, (step) =>
                setResults(prev =>
                    prev.map(item =>
                        item.image?.id === tempId ? { ...item, resizeStep: Math.max(item.resizeStep ?? 0, step) } : item
                    )
                )
            );
            if (user) {
                await deductCredits(user.id, `Smart Resize (${option.label})`, CREDIT_COSTS.RESIZE_PER_SIZE, { platform: 'resize', count: 1 });
                await refreshCredits();
            }
            setResults(prev => prev.map(item => (item.image?.id === tempId ? resizedResult : item)));
            toast.success(`Resized to ${option.label} and added to canvas!`);
        } catch (e: any) {
            console.error(e);
            setResults(prev => prev.filter(item => item.image?.id !== tempId));
            toast.error(`Resize failed: ${e.message || 'Unknown error'}`);
        } finally {
            adaptResizeRef.current = false;
        }
    };

    const handleBatchResize = async (sourceImage: ImageAsset, options: ResizeOption[]) => {
        if (isBatchResizing || batchResizeRef.current || options.length === 0) return;
        batchResizeRef.current = true;
        setIsBatchResizing(true);

        const requiredCredits = options.length * CREDIT_COSTS.RESIZE_PER_SIZE;
        if (user) {
            const hasCredits = await hasEnoughCredits(user.id, requiredCredits);
            if (!hasCredits) {
                batchResizeRef.current = false;
                setIsBatchResizing(false);
                triggerOutOfCreditsModal({ requiredCredits, actionLabel: `Smart Resizing ${options.length} size${options.length > 1 ? 's' : ''}` });
                toast.error(`Insufficient credits. Resizing ${options.length} size${options.length > 1 ? 's' : ''} requires ${requiredCredits} credit${requiredCredits > 1 ? 's' : ''}.`);
                return;
            }
        }

        setIsSidebarOpen(false);

        const now = Date.now();
        const placeholders = options.map((opt, idx) => {
            const tempId = `batch_resize_${opt.id}_${now}_${idx}`;
            return {
                tempId,
                option: opt,
                card: {
                    image: { ...sourceImage, id: tempId },
                    isResizing: true,
                    resizingLabel: opt.label,
                    resizeStep: 0,
                    description: `Resizing · ${opt.label}`,
                } as DesignResult,
            };
        });

        // Drop loading cards for all selected sizes onto the canvas
        setResults(prev => [...prev, ...placeholders.map(p => p.card)]);

        let successCount = 0;
        await Promise.allSettled(
            placeholders.map(async ({ tempId, option }) => {
                try {
                    const resized = await resizeThumbnailForSize(ai.current, sourceImage, option, (step) =>
                        setResults(prev =>
                            prev.map(item =>
                                item.image?.id === tempId ? { ...item, resizeStep: Math.max(item.resizeStep ?? 0, step) } : item
                            )
                        )
                    );
                    successCount++;
                    setResults(prev => prev.map(item => (item.image?.id === tempId ? resized : item)));
                } catch (err: any) {
                    console.error(`Resize failed for ${option.label}:`, err);
                    setResults(prev => prev.filter(item => item.image?.id !== tempId));
                    toast.error(`Failed to resize to ${option.label}`);
                }
            })
        );

        if (successCount > 0) {
            if (user) {
                const actualCredits = successCount * CREDIT_COSTS.RESIZE_PER_SIZE;
                await deductCredits(user.id, `Smart Resize (${successCount}x)`, actualCredits, { platform: 'resize', count: successCount });
                await refreshCredits();
            }
            toast.success(`Resized into ${successCount} size${successCount > 1 ? 's' : ''}!`);
        }

        batchResizeRef.current = false;
        setIsBatchResizing(false);
    };

    const handleGenerateImage = async (prompt: string, negativePrompt: string, aspectRatio: ImagenAspectRatio): Promise<ImageAsset | null> => {
        if (isGeneratingImage || generateImageRef.current) return null;
        generateImageRef.current = true;
        setIsGeneratingImage(true);
        // Check credits before generating
        if (user) {
            const hasCredits = await hasEnoughCredits(user.id, CREDIT_COSTS.AI_IMAGE);
            if (!hasCredits) {
                generateImageRef.current = false;
                setIsGeneratingImage(false);
                triggerOutOfCreditsModal({ requiredCredits: CREDIT_COSTS.AI_IMAGE, actionLabel: 'AI Image Generation' });
                toast.error(`Insufficient credits. You need ${CREDIT_COSTS.AI_IMAGE} credits to generate images.`);
                return null;
            }
        }

        try {
            const image = await generateImage(ai.current, prompt, negativePrompt, aspectRatio);
            if (image) {
                // Deduct credits after successful generation
                if (user) {
                    await deductCredits(user.id, 'Generate AI Image', CREDIT_COSTS.AI_IMAGE, { feature: 'image_generation', aspectRatio });
                    await refreshCredits();
                }
                setImages(prev => [...prev, image]);
                toast.success('Image generated successfully!');
            }
            return image;
        } catch (e: any) {
            console.error(e);
            toast.error(`Image generation failed: ${e.message || 'Unknown error'}`);
            return null;
        } finally {
            generateImageRef.current = false;
            setIsGeneratingImage(false);
        }
    };

    const handleConfirmEdit = async (originalImage: ImageAsset, prompt: string, mask: ImageAsset | null) => {
        const originalId = originalImage.id;
        const resultIndex = results.findIndex(r => r.image?.id === originalId);
        if (resultIndex === -1 || editConfirmRef.current) return;
        editConfirmRef.current = true;

        if (user) {
            const hasCredits = await hasEnoughCredits(user.id, CREDIT_COSTS.AI_EDIT);
            if (!hasCredits) {
                editConfirmRef.current = false;
                // Close the editor so it does not sit in "Processing" forever waiting
                // for an edit that will never run.
                setEditingImage(null);
                triggerOutOfCreditsModal({ requiredCredits: CREDIT_COSTS.AI_EDIT, actionLabel: 'AI Image Edit' });
                toast.error(`Insufficient credits. Editing an image requires ${CREDIT_COSTS.AI_EDIT} credits.`);
                return;
            }
        }

        setResults(prev => prev.map((r, i) => i === resultIndex ? { ...r, isEditing: true } : r));
        setEditingImage(null);

        try {
            const editedImage = await editImage(ai.current, originalImage, prompt, mask);
            if (user) {
                await deductCredits(user.id, 'AI Image Edit', CREDIT_COSTS.AI_EDIT, { feature: 'image_edit' });
                await refreshCredits();
            }
            const newResults = results.map(r => r.image?.id === originalId ? { ...r, image: editedImage } : r);
            setResults(newResults);
            toast.success('Image edited successfully!');
        } catch(e: any) {
            console.error(e);
            toast.error(`Failed to edit image: ${e.message || 'Unknown error'}`);
        } finally {
            editConfirmRef.current = false;
            setResults(prev => prev.map((r, i) => i === resultIndex ? { ...r, isEditing: false } : r));
        }
    };
    
    const handleUpscaleImage = async (imageToUpscale: ImageAsset) => {
        const originalId = imageToUpscale.id;
        const resultIndex = results.findIndex(r => r.image?.id === originalId);
        if (resultIndex === -1 || upscaleRef.current) return;
        upscaleRef.current = true;

        if (user) {
            const hasCredits = await hasEnoughCredits(user.id, CREDIT_COSTS.AI_UPSCALE);
            if (!hasCredits) {
                upscaleRef.current = false;
                triggerOutOfCreditsModal({ requiredCredits: CREDIT_COSTS.AI_UPSCALE, actionLabel: 'AI Image Upscale' });
                toast.error(`Insufficient credits. Upscaling an image requires ${CREDIT_COSTS.AI_UPSCALE} credits.`);
                return;
            }
        }
        
        setResults(prev => prev.map((r, i) => i === resultIndex ? { ...r, isUpscaling: true } : r));

        try {
            const upscaledImage = await upscaleImage(ai.current, imageToUpscale);
            if (user) {
                await deductCredits(user.id, 'AI Image Upscale', CREDIT_COSTS.AI_UPSCALE, { feature: 'image_upscale' });
                await refreshCredits();
            }
            const newResults = results.map(r => r.image?.id === originalId ? { ...r, image: upscaledImage } : r);
            setResults(newResults);
            toast.success('Image upscaled successfully!');
        } catch(e: any) {
            console.error(e);
            toast.error(`Failed to upscale image: ${e.message || 'Unknown error'}`);
        } finally {
            upscaleRef.current = false;
            setResults(prev => prev.map((r, i) => i === resultIndex ? { ...r, isUpscaling: false } : r));
        }
    };

    const handleDownloadImage = async (imageToDownload: ImageAsset) => {
        try {
            const mode = await exportOrShareImage({
                imageUrl: imageToDownload.url,
                filename: `crevo-design-${Date.now()}.png`,
            });
            if (mode === 'saved') {
                notifySavedOnDevice('Saved to Gallery');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not export image.');
        }
    };

    return (
        <div className="app-container">
            <Header 
                platform={platform} 
                onPlatformChange={handlePlatformChange}
                onSidebarToggle={() => setIsSidebarOpen(prev => !prev)}
                isSidebarOpen={isSidebarOpen}
                onOpenLaunchPack={() => setIsLaunchPackOpen(true)}
                homePath={homePath}
            />
            {platform === 'repurpose' ? (
                /* Content Repurpose Module - generates short viral videos */
                <div className="studio-scroll-pane" style={{ flex: 1, overflow: 'auto', padding: '24px' }}>
                    <RepurposeModule
                        onCreateCoverThumbnail={({ imageDataUrl, images: pickedImages, title, platform: clipPlatform }) => {
                            const rawUrls = (pickedImages && pickedImages.length > 0 ? pickedImages : [imageDataUrl]).filter(Boolean);
                            const assets: ImageAsset[] = [];
                            rawUrls.forEach((dataUrl, idx) => {
                                const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
                                if (match) {
                                    assets.push({
                                        id: `clip_cover_${Date.now()}_${idx}`,
                                        url: dataUrl,
                                        base64: match[2],
                                        mimeType: match[1],
                                    });
                                }
                            });
                            if (assets.length > 0) {
                                setImages(assets);
                            }
                            const isVerticalClip =
                                clipPlatform === 'youtube_shorts' ||
                                clipPlatform === 'tiktok' ||
                                clipPlatform === 'instagram_reels';
                            const targetPlatform: Platform = isVerticalClip ? 'tiktok' : 'youtube';
                            const targetRatio = isVerticalClip ? '9:16' : '16:9';
                            const shortHeadline = (title || '')
                                .replace(/[#*_`]/g, '')
                                .trim()
                                .split(/\s+/)
                                .slice(0, 6)
                                .join(' ');
                            if (shortHeadline) {
                                setTextByPlatform((prev) => ({
                                    ...prev,
                                    [targetPlatform]: {
                                        ...(prev[targetPlatform] ?? createDefaultText()),
                                        headline: shortHeadline,
                                    },
                                }));
                            }
                            handlePlatformChange(targetPlatform);
                            setOutputAspectRatio(targetRatio);
                            toast.success(
                                assets.length > 1
                                    ? `Picked the ${assets.length} sharpest face shots (${targetRatio})! Click Generate to design your cover.`
                                    : `Sharpest clip frame sent (${targetRatio})! Click Generate to design your cover.`
                            );
                        }}
                    />
                </div>
            ) : platform === 'youtube_tools' ? (
                /* YouTube Thumbnail Downloader & Transcript Extractor */
                <div className="studio-scroll-pane" style={{ flex: 1, overflow: 'auto' }}>
                    <YouTubeToolsView onSwitchPlatform={handlePlatformChange} />
                </div>
            ) : platform === 'daily_post' ? (
                /* Daily Social Post Creator */
                <DailyPostView
                    ai={ai.current}
                    savedCharacters={savedCharacters}
                    savedProducts={savedProducts}
                    contentMode={contentMode}
                    logo={logo}
                    colors={colors}
                    preferences={preferences}
                    onPreferencesChange={setPreferences}
                    brandChannelName={brandChannelName}
                    brandNicheBio={brandNicheBio}
                    brandLocation={brandLocation}
                    brandVibeTags={brandVibeTags}
                />
            ) : (
                /* Design Studio - generates thumbnails and images */
                <>
                <div className="mobile-studio-switcher" role="tablist" aria-label="Studio view">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mobileStudioPane === 'create'}
                        className={`mobile-studio-tab ${mobileStudioPane === 'create' ? 'active' : ''}`}
                        onClick={() => setMobileStudioPane('create')}
                    >
                        ✏️ Create
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mobileStudioPane === 'results'}
                        className={`mobile-studio-tab ${mobileStudioPane === 'results' ? 'active' : ''}`}
                        onClick={() => {
                            setMobileStudioPane('results');
                            window.scrollTo({ top: 0 });
                        }}
                    >
                        ✨ Results {results.length > 0 ? `(${results.length})` : ''}
                    </button>
                </div>
                <main className={`main-content ${mobileStudioPane === 'create' ? 'mobile-pane-create' : 'mobile-pane-results'}`}>
                    {/* Credit Management - shown after Twitter Card */}
                    {platform === 'twitter_card' && (
                        <div style={{ padding: '2rem 1rem', maxWidth: '1200px', margin: '0 auto' }}>
                            <CreditManagement />
                        </div>
                    )}
                    {/* Mobile Sidebar Overlay */}
                    {isSidebarOpen && (
                        <div 
                            className="sidebar-overlay"
                            onClick={() => setIsSidebarOpen(false)}
                        />
                    )}
                    <Sidebar
                        platform={platform}
                        outputAspectRatio={outputAspectRatio}
                        onOutputAspectRatioChange={setOutputAspectRatio}
                        savedCharacters={savedCharacters}
                        text={text} onTextChange={setText}
                        images={images} onImagesChange={setImages}
                        referenceThumbnail={referenceThumbnail} onReferenceThumbnailChange={setReferenceThumbnail}
                        videoAsset={videoAsset} onVideoAssetChange={handleVideoAssetChange}
                        trimTimes={trimTimes} onTrimTimesChange={setTrimTimes}
                        isAnalyzing={isAnalyzing} onAnalyzeVideo={handleAnalyzeVideo}
                        analysisResult={analysisResult} onAnalysisResultChange={setAnalysisResult}
                        onExtractFaces={handleExtractFaces} isExtractingFaces={isExtractingFaces}
                        logo={logo} onLogoChange={setLogo}
                        colors={colors} onColorsChange={setColors}
                        preferences={preferences} onPreferencesChange={setPreferences}
                        onGenerate={handleGenerate}
                        isGenerating={isGenerating}
                        onGenerateImage={handleGenerateImage}
                        isGeneratingImage={isGeneratingImage}
                        onTranscriptChange={setYoutubeTranscript}
                        onOriginalTitleChange={setOriginalYoutubeTitle}
                        onBatchResize={handleBatchResize}
                        isBatchResizing={isBatchResizing}
                        isOpen={isSidebarOpen}
                        onClose={() => setIsSidebarOpen(false)}
                    />
                    <Canvas
                        results={results}
                        isGenerating={isGenerating}
                        platform={platform}
                        generationTitle={
                            platform === 'youtube_improve'
                                ? 'Improving your thumbnail...'
                                : `Designing your ${PLATFORM_CONFIGS[platform]?.title || 'visual'}...`
                        }
                        generationStages={['Creating your design', 'Quality & text audit', 'Scoring clickability']}
                        generationStep={generationStep}
                        generationElapsedSec={generationElapsedSec}
                        onEdit={handleOpenEditor}
                        onAiEdit={(image) => setEditingImage(image)}
                        onUpscale={handleUpscaleImage}
                        onDownload={handleDownloadImage}
                        onPreview={(image) => setPreviewingImage(image)}
                        onAdapt={handleAdaptDesign}
                        onClearCanvas={() => setResults([])}
                        onOpenLaunchPack={() => setIsLaunchPackOpen(true)}
                    />
                </main>
                </>
            )}
            {editorState && (
                <Editor
                    initialState={editorState}
                    onClose={handleCloseEditor}
                    assets={cutoutAssets}
                />
            )}
            {editingImage && (
                <MagicStudioModal
                    image={editingImage}
                    onConfirm={handleConfirmEdit}
                    onCancel={() => setEditingImage(null)}
                />
            )}
            {isLaunchPackOpen && (
                <FullLaunchPackModal
                    ai={ai.current}
                    savedCharacters={savedCharacters}
                    logo={logo}
                    colors={colors}
                    preferences={preferences}
                    defaultInput={originalYoutubeTitle || text.headline}
                    brandChannelName={brandChannelName}
                    brandNicheBio={brandNicheBio}
                    onClose={() => setIsLaunchPackOpen(false)}
                />
            )}
            {previewingImage && (
                <PreviewModal
                    image={previewingImage}
                    defaultTitle={text.headline || originalYoutubeTitle}
                    defaultChannelName={brandChannelName}
                    onFixCtr={(img, fixPrompt) => handleConfirmEdit(img, fixPrompt, null)}
                    onCancel={() => setPreviewingImage(null)}
                />
            )}
            <button
                type="button"
                className={`assistant-fab ${isAssistantOpen ? 'open' : ''}`}
                onClick={() => setIsAssistantOpen(prev => !prev)}
                title={isAssistantOpen ? 'Close Help Guide' : 'Crevo Help Guide'}
                aria-label={isAssistantOpen ? 'Close Help Guide' : 'Open Crevo Help Guide'}
            >
                {isAssistantOpen ? (
                    <span className="assistant-fab-glyph">&times;</span>
                ) : (
                    <span className="assistant-fab-glyph">?</span>
                )}
            </button>
            {isAssistantOpen && (
                <AssistantPanel
                    onClose={() => setIsAssistantOpen(false)}
                />
            )}
        </div>
    );
};
