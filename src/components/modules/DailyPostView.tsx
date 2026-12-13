import React, { FC, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { toast } from 'react-toastify';
import type { GoogleGenAI } from '@google/genai';
import {
    ColorsState,
    ImageAsset,
    LogoState,
    PreferencesState,
    SavedCharacter,
    TextState,
} from '../../types';
import { generateDesign, editImage, upscaleImage } from '../../core/services/ai-providers/gemini';
import { fileToBase64 } from '../../shared/utils/image-utils';
import { optimizeImage } from '../../core/processors/image';
import { optimizeImageForAI } from '../../core/processors/image';
import { apiRequest, getAuthToken } from '../../lib/api';
import { getApiBaseUrl } from '../../lib/capacitor';
import { OutfitSelector } from './OutfitSelector';
import { MagicStudioModal } from '../modals/MagicStudioModal';
import { useAuth } from '../../contexts/AuthContext';
import { CREDIT_COSTS, deductCredits, hasEnoughCredits } from '../../services/payments/creditService';
import { triggerOutOfCreditsModal } from '../modals/OutOfCreditsModal';
import { saveImageToLibrary, fetchLibraryFileAsDataUrl, deleteLibraryItem } from '../../services/libraryService';
import { consumeSharedText, exportOrShareImage, isNativeApp, notifySavedOnDevice } from '../../lib/capacitor';
import { CarouselBuilder } from './CarouselBuilder';
import {
    CarouselAspectRatio,
    CarouselTextPosition,
    getOverlayThemeSpec,
    renderCarouselSlideWithOverlay,
} from './carouselOverlayRenderer';
import {
    PhotoFinishBar,
    PhotoFinishState,
    DEFAULT_PHOTO_FINISH,
    buildPhotoFinishCssFilter,
    renderFinishedImageDataUrl,
} from './PhotoFinishBar';
import {
    SavedSignatureSeries,
    buildSeriesDirective,
    getSeriesTemplate,
} from '../../features/signatureSeries';
import { takeCheckHandoff } from '../../features/new-shell/checkHandoff';
import type { PhotoCheckBrief } from '../../features/new-shell/checkHandoff';
import { PHOTO_CHECK_PASS_MARK, getPhotoCheckTone, inventRebuildConcept, rememberPhotoCheck, runPhotoCheck } from '../../lib/photoCheck';
import type { PhotoCheckResult } from '../../lib/photoCheck';
import {
    NICHE_PLAYBOOKS,
    buildPlaybookIdeaBlock,
    buildPlaybookPhotoLine,
    detectNichePlaybook,
} from '../../lib/nichePlaybooks';
import { buildLocalTrendContext, fetchLiveTrendRadar, formatTrendRadarBlock } from '../../lib/localContext';

interface DailyIdeaCard {
    angle: string;
    emoji: string;
    title: string;
    topic: string;
    headline: string;
    postTypeId: string;
}

export interface SavedProductRef {
    id: string;
    name: string;
    price?: string;
    description?: string;
    photo?: ImageAsset | null;
}

const isAcceptedImageFile = (file: File): boolean =>
    file.type.startsWith('image/') || /\.(heic|heif|jpg|jpeg|png|webp|gif)$/i.test(file.name || '');

const getTodayDateKey = () => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

const buildDailyIdeasCacheKey = (dateKey: string, profileSig: string) => {
    const slug = profileSig.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48);
    return `crevo.dailyIdeas.v8.${dateKey}.${slug || 'default'}`;
};

// Keep AI suggestions to plain, real words: strip tags/markdown/URLs and flag
// invented-looking tokens so a garbled suggestion never reaches the topic field.
const cleanSuggestionText = (value: unknown): string => {
    if (typeof value !== 'string') return '';
    return value
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ')
        .replace(/https?:\/\/\S+/gi, ' ')
        .replace(/[*_#>|`~^]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
        .trim();
};

const hasGibberishWord = (text: string): boolean => {
    const words: string[] = text.match(/[A-Za-z][A-Za-z'’-]*/g) || [];
    return words.some((word) => {
        const core = word.replace(/['’-]/g, '');
        if (core.length < 2) return false;
        if (/^[A-Z]{2,5}$/.test(core)) return false;
        if (!/[aeiouy]/i.test(core)) return core.length > 2;
        if (/(.)\1{3,}/i.test(core)) return true;
        return /[bcdfghjklmnpqrstvwxz]{6,}/i.test(core);
    });
};

interface SocialTarget {
    id: string;
    label: string;
    shortLabel: string;
    aspectRatio: '4:5' | '2:3' | '1:1' | '16:9' | '9:16';
    captionStyle: string;
}

const SOCIAL_TARGETS: SocialTarget[] = [
    {
        id: 'instagram_portrait',
        label: 'Instagram Post (4:5)',
        shortLabel: 'Instagram 4:5',
        aspectRatio: '4:5',
        captionStyle: 'authentic, natural first-person Instagram caption with real personality, relaxed confidence, a casual question or vibe line, and 4-6 natural hashtags',
    },
    {
        id: 'facebook_post',
        label: 'Facebook Post (4:5)',
        shortLabel: 'Facebook',
        aspectRatio: '4:5',
        captionStyle: 'warm, relatable, real-person Facebook post written like talking to friends and followers — natural, conversational, zero corporate buzzwords, 0-3 light hashtags',
    },
    {
        id: 'instagram_square',
        label: 'Square Post (1:1)',
        shortLabel: 'Square 1:1',
        aspectRatio: '1:1',
        captionStyle: 'natural, engaging social caption with a genuine human voice, short readable lines, and 4-6 relevant hashtags',
    },
    {
        id: 'linkedin',
        label: 'LinkedIn (1:1)',
        shortLabel: 'LinkedIn 1:1',
        aspectRatio: '1:1',
        captionStyle: 'sharp, authentic first-person LinkedIn post with short scannable lines, a real insight, zero fluff, and 3-4 hashtags',
    },
    {
        id: 'x_twitter',
        label: 'X / Twitter (16:9)',
        shortLabel: 'X / Twitter 16:9',
        aspectRatio: '16:9',
        captionStyle: 'concise, natural, high-punch X/Twitter post under 250 characters with 0-2 hashtags max',
    },
    {
        id: 'story_reels',
        label: 'Story / Reels (9:16)',
        shortLabel: 'Story 9:16',
        aspectRatio: '9:16',
        captionStyle: 'short, punchy, effortless Story/Reels/TikTok caption with 3-5 natural hashtags',
    },
    {
        id: 'pinterest_pin',
        label: 'Pinterest Pin (2:3)',
        shortLabel: 'Pinterest 2:3',
        aspectRatio: '2:3',
        captionStyle: 'clean, searchable Pinterest Pin description written naturally with clear style/aesthetic keywords people search on Pinterest and 3-5 relevant hashtags',
    },
    {
        id: 'youtube_community',
        label: 'YT Community (1:1)',
        shortLabel: 'YT Community',
        aspectRatio: '1:1',
        captionStyle: 'warm YouTube Community post written directly to subscribers inviting real comments, with 0-2 hashtags',
    },
];

interface PostTypeOption {
    id: string;
    label: string;
    isPhotoFirst: boolean;
    visualGuidance: string;
}

const POST_TYPES: PostTypeOption[] = [
    {
        id: 'lifestyle',
        label: '📸 Real Photo / Swag',
        isPhotoFirst: true,
        visualGuidance: 'Candid, high-engagement real-camera portrait with natural confident pose, authentic swag, flattering camera angle, real lens depth-of-field, and zero graphic overlays.',
    },
    {
        id: 'editorial',
        label: '✨ Luxury / Editorial',
        isPhotoFirst: true,
        visualGuidance: 'High-end magazine-style real DSLR portrait with clean architectural or studio backdrop, refined natural lighting, confident relaxed posture, and authentic film-grade realism.',
    },
    {
        id: 'fitness',
        label: '💪 Fitness / Active',
        isPhotoFirst: true,
        visualGuidance: 'Authentic real-camera gym, outdoor run, or athletic lifestyle photograph with natural sweat/lighting realism, dynamic posture, and true-to-life body build.',
    },
    {
        id: 'tip',
        label: '💡 Tip / Value Card',
        isPhotoFirst: false,
        visualGuidance: 'Clean, modern creator value-post combining a real candid photograph of the person with crisp, readable editorial typography.',
    },
    {
        id: 'quote',
        label: '💬 Quote / Hot Take',
        isPhotoFirst: false,
        visualGuidance: 'Bold minimalist social statement post with strong contrast, authentic photographic atmosphere, and clean typography.',
    },
    {
        id: 'promo',
        label: '🚀 Promo / Launch',
        isPhotoFirst: false,
        visualGuidance: 'Clean, premium announcement post with natural photography of the person and crisp modern headline layout.',
    },
];

const POST_TYPE_SIGNALS: Array<{ id: string; re: RegExp }> = [
    { id: 'promo', re: /\b(sale|launch|launching|discount|offer|promo|new drop|shop|book(ing)? now|enroll|sign ?up|out now|pre[- ]?order|link in bio)\b/i },
    { id: 'fitness', re: /\b(gym|work ?out|lift|lifting|deadlift|squat|bench|warm[- ]?up|run|running|jog|cardio|muscle|protein|abs|leg day|training|reps|sets|push[- ]?ups?|pull[- ]?ups?|yoga|pilates|stretch)\b/i },
    { id: 'quote', re: /\b(quote|mindset|hot take|unpopular opinion|reminder|truth is|lesson|mantra)\b/i },
    { id: 'tip', re: /\b(tips?|how to|mistakes?|guide|checklist|hacks?|should|ways to|things to|avoid|do this|before you)\b/i },
];

const inferPostTypeId = (topic: string, niche: string): string | null => {
    if (!topic.trim()) return null;
    for (const signal of POST_TYPE_SIGNALS) {
        if (signal.re.test(topic)) return signal.id;
    }
    if (/fitness|gym|workout|personal train/i.test(niche)) return 'fitness';
    return null;
};

interface DailyPostViewProps {
    ai: GoogleGenAI;
    savedCharacters: SavedCharacter[];
    savedProducts?: SavedProductRef[];
    contentMode?: 'creator' | 'business';
    logo: LogoState;
    colors: ColorsState;
    preferences: PreferencesState;
    onPreferencesChange: (p: PreferencesState) => void;
    brandChannelName?: string;
    brandNicheBio?: string;
    brandLocation?: string;
    brandVibeTags?: string[];
}

const CREATIVE_SCENE_SEEDS = [
    'rooftop terrace at dusk with warm city skyline lights',
    'luxury hotel balcony or resort poolside in soft natural daylight',
    'confident full-length mirror outfit-check in a stylish modern room',
    'candid night city street with warm neon bokeh and streetlights',
    'sleek car interior or stepping out of a car with relaxed confidence',
    'sunlit modern bedroom or loft with soft morning window light',
    'high-fashion studio flash editorial portrait with crisp shadows',
    'upscale evening lounge or moody restaurant candlelight ambiance',
    'urban street-style crosswalk stride shot candidly on a 50mm lens',
    'beachfront or waterfront breeze in crisp late-afternoon light',
    'behind-the-scenes creator setup with natural candid laugh or glance',
    'stylish minimalist architectural staircase or marble lobby',
    'cozy late-night home aesthetic with warm lamp light',
    'post-workout athletic shot in natural daylight or sleek modern gym',
];

const CAPTION_TONE_STYLES = [
    'Ultra-short confident 1-liner (4 to 9 words total, casual, minimal emojis)',
    'Casual everyday check-in or relatable thought about today (1-2 natural sentences)',
    'Playful, direct question to followers that invites real replies in the comments',
    'Real, grounded mini-story or honest personal observation (2 short lines)',
    'Witty, understated, cool one-sentence caption with dry charm',
    'Warm, personal note written directly to friends and followers',
];

const RETOUCH_LOCATION_PRESETS = [
    'City Night Street',
    'Aesthetic Café Patio',
    'Luxury Hotel Lobby',
    'Sunny Beachfront',
    'Modern Rooftop Terrace',
    'Clean Photo Studio',
    'Upscale Evening Lounge',
    'European Cobblestone Street',
];

interface RetouchProPreset {
    id: string;
    label: string;
    subtitle: string;
    directive: string;
}

const RETOUCH_PRO_PRESETS: RetouchProPreset[] = [
    {
        id: 'photographer_auto',
        label: '📷 Photographer Auto-Pro',
        subtitle: 'Smart pro eye · no fake edits',
        directive:
            'Master photographer retouch: inspect the photo and fix only what genuinely elevates it — balanced exposure, clean white balance, subtle dynamic range, remove harsh oily glare and temporary blemishes while keeping real pores, crisp natural clarity on eyes/hair/fabric, and rich true-to-life color grading. Never add unrequested makeup, never alter or blur the background unless requested.',
    },
    {
        id: 'soft_glam',
        label: '✨ Soft Glam Glow',
        subtitle: 'IG beauty & smooth glow',
        directive:
            'Soft-glam beauty retouch: remove oily forehead/nose glare, minor spots, and under-eye shadows into smooth radiant skin with realistic pores; neatly groomed brows, defined lashes, soft hydrated lip tint, subtle warm cheek glow, and flattering portrait light.',
    },
    {
        id: 'sunset_golden',
        label: '🌅 Sunset Golden',
        subtitle: 'Warm golden-hour sun',
        directive:
            'Golden-hour relighting: warm late-afternoon honey-gold sunlight gently warming cheekbones, hair edge, and shoulders with subtle golden rim light and rich warm glowing skin.',
    },
    {
        id: 'studio_portrait',
        label: '📸 Studio Portrait',
        subtitle: 'Pro softbox clarity',
        directive:
            'Pro studio portrait retouch: soft directional key light with subtle cheekbone contour, balanced satin-matte skin eliminating oily hotspots, crisp eyelashes/hair/fabric detail, and rich deep blacks.',
    },
    {
        id: 'vogue_glam',
        label: '💎 Full Vogue Glam',
        subtitle: 'Editorial makeup glow',
        directive:
            'Editorial glam makeup retouch: sculpted brows, defined dark lash line and fuller lashes, warm bronze cheek contour, subtle cheekbone highlight, rich glossy satin lips, smooth even magazine skin, and luxury contrast.',
    },
    {
        id: 'digicam_film',
        label: '🎞️ G7X / 35mm Film',
        subtitle: 'Viral IG flash & film',
        directive:
            'Kodak Portra 400 / Canon G7X film grade: crisp luminous subject against deeper filmic shadows, creamy highlight roll-off, warm true skin tones without white glare, and subtle 35mm grain.',
    },
];

type RetouchIntensityId = 'natural' | 'balanced' | 'bold';

const RETOUCH_INTENSITY_OPTIONS: { id: RetouchIntensityId; label: string; directive: string }[] = [
    {
        id: 'natural',
        label: 'Natural',
        directive: 'Strength: Natural Lightroom polish — gentle glare removal, subtle skin evening, clean balanced exposure and true-to-life color.',
    },
    {
        id: 'balanced',
        label: 'Pro Editorial',
        directive: 'Strength: Pro editorial — clear oily glare/blemish cleanup with real pores, flattering balanced lighting, crisp clarity, and rich editorial color.',
    },
    {
        id: 'bold',
        label: 'Bold Studio',
        directive: 'Strength: Bold studio finish — sculpted lighting depth, high-clarity skin radiance with real pores, and rich high-contrast luxury color.',
    },
];

interface RetouchExtraTouchOption {
    id: string;
    group: 'vibe' | 'glow';
    label: string;
    prompt: string;
}

const RETOUCH_EXTRA_TOUCHES: RetouchExtraTouchOption[] = [
    // Camera & Aesthetic Vibes (Gen-Z / IG / TikTok favorites)
    {
        id: 'digicam_flash',
        group: 'vibe',
        label: '📸 Digicam / G7X Flash',
        prompt: 'authentic Canon G7X / early-2000s direct on-camera flash photography look: crisp bright flash pop on the subject, natural soft shadow falloff behind them, rich contrast, candid night-out digicam aesthetic (never fake filter overlays)',
    },
    {
        id: 'film_35mm',
        group: 'vibe',
        label: '🎞️ 35mm Film Look',
        prompt: 'authentic Kodak Portra 400 35mm analog film color grade: warm true-to-life skin tones, creamy highlight roll-off, rich editorial shadows, and subtle organic analog film grain',
    },
    {
        id: 'creamy_bokeh',
        group: 'vibe',
        label: '🔍 Creamy Bokeh Blur',
        prompt: 'shot on an 85mm f/1.4 portrait lens: razor-sharp focus on the subject’s eyes and face with a naturally soft, creamy optical bokeh blur in the background',
    },
    {
        id: 'sun_kissed',
        group: 'vibe',
        label: '☀️ Sun-Kissed Glow',
        prompt: 'warm directional natural sunlight gently catching the edge of their hair, cheekbones, and shoulders with crisp, lively natural catchlights in their eyes',
    },
    // Invisible Glow-Up & Cleanup (zero plastic AI look)
    {
        id: 'clear_skin',
        group: 'glow',
        label: '🫧 Clear Skin (Real Pores)',
        prompt: 'invisible editorial skin retouch: gently remove temporary blemishes and tired under-eye shadows while strictly preserving 100% real human skin pores, natural texture, freckles, and facial structure (zero airbrushed or waxy plastic skin)',
    },
    {
        id: 'glowing_skin',
        group: 'glow',
        label: '✨ Shining / Glass Skin',
        prompt: 'give the person a bright shining, radiant glowing skincare face — clearly visible luminous hydrated dewy shine reflecting warm light on the cheekbones, nose bridge, forehead, and chin like luxury skincare glow, smooth even radiant complexion while keeping their exact real face',
    },
    {
        id: 'matte_skin',
        group: 'glow',
        label: '🧴 Matte Skin (No Shine)',
        prompt: 'soften and remove oily glare and bright specular hotspots on the forehead, nose, chin, and cheeks into a clean, balanced natural soft-matte finish while strictly preserving 100% real human skin pores and natural skin tone (never flat, chalky, or plastic)',
    },
    {
        id: 'bright_smile',
        group: 'glow',
        label: '😁 Natural Bright Smile',
        prompt: 'subtle, realistic teeth brightening and clean smile polish — strictly natural ivory-white shade, never fake neon-white veneers',
    },
    {
        id: 'soft_makeup',
        group: 'glow',
        label: '💄 Clean-Girl Makeup',
        prompt: 'subtle clean-girl soft natural makeup: even skin tone, subtle healthy dewy glow, natural lip tint, softly defined lashes — zero heavy filter look',
    },
    {
        id: 'glam_makeup',
        group: 'glow',
        label: '✨ Editorial Glam',
        prompt: 'tasteful editorial glam makeup: clean defined eyes, subtle cheekbone highlight, polished lip — realistic skin texture, never airbrushed plastic',
    },
    {
        id: 'neat_hair',
        group: 'glow',
        label: '💇 Fresh Styled Hair',
        prompt: 'neatly styled, healthy natural shine, flyaway-free hair keeping their exact natural hairstyle, hair texture, and hairline',
    },
    {
        id: 'sunglasses',
        group: 'glow',
        label: '🕶️ Trendy Sunglasses',
        prompt: 'stylish modern sunglasses naturally fitted to their face with realistic light reflections',
    },
    {
        id: 'jewelry',
        group: 'glow',
        label: '💎 Minimal Jewelry',
        prompt: 'tasteful modern minimal jewelry (sleek hoops/studs, delicate chain, or clean watch) matching their outfit and vibe',
    },
    {
        id: 'remove_strangers',
        group: 'glow',
        label: '👥 Remove Strangers',
        prompt: 'cleanly remove all photobombers, crowds, and background strangers while seamlessly reconstructing the authentic background behind them',
    },
    {
        id: 'clean_bg',
        group: 'glow',
        label: '🧹 Declutter Background',
        prompt: 'cleanly remove messy background clutter, wires, trash, or distracting objects while keeping the real scene authentic',
    },
];

const CREATE_SHOT_TOUCH_IDS = [
    'digicam_flash',
    'film_35mm',
    'creamy_bokeh',
    'sun_kissed',
    'glowing_skin',
    'sunglasses',
    'jewelry',
];

const REFERENCE_COPY_OPTIONS = [
    { id: 'pose', label: '🧍 Pose & Angle' },
    { id: 'background', label: '🌍 Background & Lighting' },
    { id: 'style', label: '🎨 Style & Layout' },
    { id: 'outfit', label: '👕 Copy Outfit' },
];

interface TextDesignStyleOption {
    id: string;
    label: string;
    directive: string;
}

const TEXT_DESIGN_STYLES: TextDesignStyleOption[] = [
    {
        id: 'auto',
        label: '✨ Auto Design',
        directive:
            'Art-direct the typography to match the photo mood and niche — clean editorial hierarchy, crisp mobile readability, subtle natural gradient or soft drop shadow for contrast, placed in open negative space away from the face.',
    },
    {
        id: 'magazine',
        label: '📰 Magazine Cover',
        directive:
            'Style the text like a high-fashion Vogue/GQ editorial magazine cover: refined high-contrast serif or tall condensed editorial display type, generous letter-spacing, subtle depth integration (e.g., clean upper-third masthead placement), never obscuring the subject’s face.',
    },
    {
        id: 'bold_viral',
        label: '🔥 Bold Viral Hook',
        directive:
            'Style the text as a scroll-stopping stacked bold display headline: heavy modern geometric sans-serif, tight line-height, key word highlighted in a clean accent color, crisp legibility over a subtle natural dark vignette/gradient in the lower or upper third.',
    },
    {
        id: 'luxury_minimal',
        label: '💎 Luxury Minimal',
        directive:
            'Style the text with understated luxury restraint: thin-to-medium tracked-out modern sans-serif or refined serif, clean small-to-medium scale with generous breathing room, crisp white or warm cream tone with delicate natural shadow — effortless high-end aesthetic.',
    },
    {
        id: 'editorial_quote',
        label: '💬 Editorial Quote',
        directive:
            'Style the text as an art-directed quote layout: clean balanced multi-line typography with a tasteful vertical accent bar or subtle quotation styling, set over a soft natural darkened gradient area so every word reads effortlessly on mobile.',
    },
    {
        id: 'frosted_glass',
        label: '🏷️ Frosted Glass Bar',
        directive:
            'Style the text inside a sleek, modern translucent frosted-glass pill/bar (subtle blur, soft light border, clean crisp sans-serif text) positioned cleanly near the bottom or top margin without touching the person’s face.',
    },
];

function extractTextFromAiResponse(res: any): string {
    const parts = res?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
        return parts.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('\n').trim();
    }
    return typeof res?.text === 'string' ? res.text.trim() : '';
}

function mapDailyStyleToOverlayTemplate(styleId: string, series?: SavedSignatureSeries | null): string {
    if (series?.enabled) {
        const template = getSeriesTemplate(series.template);
        if (template) return template.overlayTemplate;
    }
    switch (styleId) {
        case 'magazine':
            return 'magazine';
        case 'bold_viral':
            return 'viral_pop';
        case 'luxury_minimal':
            return 'dark_luxury';
        case 'frosted_glass':
            return 'clean_card';
        case 'editorial_quote':
        case 'auto':
        default:
            return 'editorial_photo';
    }
}

export const DailyPostView: FC<DailyPostViewProps> = ({
    ai,
    savedCharacters,
    savedProducts = [],
    contentMode = 'creator',
    logo,
    colors,
    preferences,
    onPreferencesChange,
    brandChannelName = '',
    brandNicheBio = '',
    brandLocation = '',
    brandVibeTags = [],
}) => {
    const { user, refreshCredits } = useAuth();
    const { pathname } = useLocation();
    const brandKitTo = pathname.startsWith('/app') ? '/app/brand' : '/dashboard/brand-kit';
    const uploadInputRef = useRef<HTMLInputElement>(null);
    const retouchInputRef = useRef<HTMLInputElement>(null);
    const referenceInputRef = useRef<HTMLInputElement>(null);
    const previewCardRef = useRef<HTMLDivElement>(null);

    const scrollToPreview = () => {
        requestAnimationFrame(() => {
            previewCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    };

    const [dailyMode, setDailyMode] = useState<'create' | 'retouch' | 'carousel'>('create');
    const [targetId, setTargetId] = useState<string>('instagram_portrait');
    const [postTypeId, setPostTypeId] = useState<string>('lifestyle');
    const [nicheText, setNicheText] = useState<string>(brandNicheBio);
    const [industryOverride, setIndustryOverride] = useState<string>('auto');
    const [topic, setTopic] = useState<string>('');
    const [headlineOnImage, setHeadlineOnImage] = useState<string>('');
    const [retouchHeadline, setRetouchHeadline] = useState<string>('');
    const [textDesignStyleId, setTextDesignStyleId] = useState<string>('auto');
    const [liveTextOverlay, setLiveTextOverlay] = useState<boolean>(true);
    const [overlayPosition, setOverlayPosition] = useState<CarouselTextPosition>('bottom');
    const [overlayFontScale, setOverlayFontScale] = useState<number>(1);
    const [createBestOfTwo, setCreateBestOfTwo] = useState<boolean>(false);
    const activeHeadline = dailyMode === 'retouch' ? retouchHeadline : headlineOnImage;
    const setActiveHeadline = dailyMode === 'retouch' ? setRetouchHeadline : setHeadlineOnImage;
    const [includeLogo, setIncludeLogo] = useState<boolean>(false);
    const [useBrandColors, setUseBrandColors] = useState<boolean>(false);
    const [attachedImages, setAttachedImages] = useState<ImageAsset[]>([]);
    const [uploadedPhotos, setUploadedPhotos] = useState<ImageAsset[]>([]);
    const [attachedProductIds, setAttachedProductIds] = useState<string[]>([]);
    const [adhocProducts, setAdhocProducts] = useState<SavedProductRef[]>([]);
    const productUploadInputRef = useRef<HTMLInputElement>(null);
    const [referencePost, setReferencePost] = useState<ImageAsset | null>(null);
    const [pinterestUrl, setPinterestUrl] = useState<string>('');
    const [isLoadingPinterest, setIsLoadingPinterest] = useState<boolean>(false);
    const [refCopyElements, setRefCopyElements] = useState<string[]>(['pose', 'background', 'style']);
    const [retouchPhoto, setRetouchPhoto] = useState<ImageAsset | null>(null);
    const [retouchStyle, setRetouchStyle] = useState<'keep_bg' | 'change_bg'>('keep_bg');
    const [retouchPresetId, setRetouchPresetId] = useState<string>('photographer_auto');
    const [retouchIntensity, setRetouchIntensity] = useState<RetouchIntensityId>('balanced');
    const [retouchLocation, setRetouchLocation] = useState<string>('');
    const [retouchTouches, setRetouchTouches] = useState<string[]>([]);
    const [photoFinish, setPhotoFinish] = useState<PhotoFinishState>(DEFAULT_PHOTO_FINISH);
    const [createTouches, setCreateTouches] = useState<string[]>([]);
    const [retouchCustomNote, setRetouchCustomNote] = useState<string>('');
    const [showOriginalBefore, setShowOriginalBefore] = useState<boolean>(false);
    const [comparePercent, setComparePercent] = useState<number>(50);
    const [retouchCandidates, setRetouchCandidates] = useState<ImageAsset[]>([]);
    const [activeCandidateIdx, setActiveCandidateIdx] = useState<number>(0);
    const [candidateScores, setCandidateScores] = useState<number[]>([]);
    const [candidateScoresVerified, setCandidateScoresVerified] = useState<boolean[]>([]);
    const autoSelectedRef = useRef<boolean>(false);
    const participantsTouchedRef = useRef<boolean>(false);
    const [autoAttachedCharId, setAutoAttachedCharId] = useState<string | null>(null);
    const recentIdeasRef = useRef<string[]>([]);
    const recentCaptionsRef = useRef<string[]>([]);
    const lastSuggestedTopicRef = useRef<string>('');
    const sceneSeedCursorRef = useRef<number>(Math.floor(Math.random() * CREATIVE_SCENE_SEEDS.length));
    const captionToneCursorRef = useRef<number>(Math.floor(Math.random() * CAPTION_TONE_STYLES.length));

    useEffect(() => {
        if (brandNicheBio && !nicheText) {
            setNicheText(brandNicheBio);
        }
    }, [brandNicheBio]);

    const [isSuggesting, setIsSuggesting] = useState<boolean>(false);
    const [isAdaptingCast, setIsAdaptingCast] = useState<boolean>(false);
    const castAdaptReqIdRef = useRef<number>(0);
    const [dailyIdeas, setDailyIdeas] = useState<DailyIdeaCard[]>([]);
    const [isLoadingDailyIdeas, setIsLoadingDailyIdeas] = useState<boolean>(false);
    const [seededFromToday, setSeededFromToday] = useState<boolean>(false);
    const [isSavingNiche, setIsSavingNiche] = useState<boolean>(false);
    const [isSavingLibrary, setIsSavingLibrary] = useState<boolean>(false);
    const [editingLibraryId, setEditingLibraryId] = useState<string | null>(null);
    const [editingBackgroundId, setEditingBackgroundId] = useState<string | null>(null);
    const [showRetouchOptions, setShowRetouchOptions] = useState<boolean>(false);
    const [showCreateOptions, setShowCreateOptions] = useState<boolean>(false);
    const [isSharingImage, setIsSharingImage] = useState<boolean>(false);
    const [isGenerating, setIsGenerating] = useState<boolean>(false);
    // State updates are async; a same-tick double activation would slip past the
    // state guard, so the busy flags are mirrored in refs for immediate blocking.
    const generatingRef = useRef(false);
    const magicEditRef = useRef(false);
    const upscaleRef = useRef(false);
    const [generationStage, setGenerationStage] = useState<string>('');
    const [generationStep, setGenerationStep] = useState<number>(0);
    const [generationElapsedSec, setGenerationElapsedSec] = useState<number>(0);
    const generationStartedAtRef = useRef<number>(0);
    const postTypeTouchedRef = useRef<boolean>(false);
    const [isEditing, setIsEditing] = useState<boolean>(false);
    const [isUpscaling, setIsUpscaling] = useState<boolean>(false);
    const [showMagicEditModal, setShowMagicEditModal] = useState<boolean>(false);
    const [isRegeneratingCaption, setIsRegeneratingCaption] = useState<boolean>(false);

    const [generatedImage, setGeneratedImage] = useState<ImageAsset | null>(null);
    const [postCheckScore, setPostCheckScore] = useState<number | null>(null);
    const generatedImageUrl = generatedImage?.url || null;
    const [caption, setCaption] = useState<string>('');
    const [hashtags, setHashtags] = useState<string[]>([]);
    const [signatureSeries, setSignatureSeries] = useState<SavedSignatureSeries | null>(null);
    const [isBrandKitReady, setIsBrandKitReady] = useState<boolean>(false);
    const [hasSavedRetouchDefaults, setHasSavedRetouchDefaults] = useState<boolean>(false);
    const [isSavingRetouchDefaults, setIsSavingRetouchDefaults] = useState<boolean>(false);
    const retouchDefaultsAppliedRef = useRef<boolean>(false);
    const autoGenerateAfterSeedRef = useRef<boolean>(false);
    const generateStarterRef = useRef<() => void>(() => {});
    const aliveRef = useRef<boolean>(true);
    const [checkBrief, setCheckBrief] = useState<PhotoCheckBrief | null>(null);

    useEffect(() => {
        aliveRef.current = true;
        return () => {
            aliveRef.current = false;
        };
    }, []);

    const selectedTarget = SOCIAL_TARGETS.find((t) => t.id === targetId) || SOCIAL_TARGETS[0];
    const selectedPostType = POST_TYPES.find((p) => p.id === postTypeId) || POST_TYPES[0];
    const allProducts = [...savedProducts, ...adhocProducts];
    const selectedTextDesignStyle =
        TEXT_DESIGN_STYLES.find((s) => s.id === textDesignStyleId) || TEXT_DESIGN_STYLES[0];

    const generationStepLabels =
        dailyMode === 'retouch'
            ? ['Retouching your photo', 'Quality & face audit', 'Writing your caption']
            : ['Creating your photo', 'Quality & face audit', 'Writing your caption'];

    useEffect(() => {
        if (!isGenerating) return;
        const id = window.setInterval(() => {
            if (generationStartedAtRef.current) {
                setGenerationElapsedSec(Math.floor((Date.now() - generationStartedAtRef.current) / 1000));
            }
        }, 1000);
        return () => window.clearInterval(id);
    }, [isGenerating]);

    // Derive active profile/character context so every idea, topic & caption matches who is selected
    const selectedProfileChars = savedCharacters.filter((c) =>
        attachedImages.some((img) => img.characterId === c.id)
    );
    const selectedProfileContext = selectedProfileChars
        .map((c) => (c.niche?.trim() ? `${c.name} (${c.niche.trim()})` : c.name))
        .join(', ');
    // Names reach ideas/captions only for people the user picked on purpose — an
    // auto-attached profile is just the default face, not a chosen voice.
    const selectedExplicitChars = selectedProfileChars.filter((c) => c.id !== autoAttachedCharId);
    const explicitProfileContext = selectedExplicitChars
        .map((c) => (c.niche?.trim() ? `${c.name} (${c.niche.trim()})` : c.name))
        .join(', ');
    const activeProfileNiche =
        selectedProfileChars
            .map((c) => c.niche?.trim())
            .filter(Boolean)
            .join(' · ') ||
        nicheText.trim() ||
        brandNicheBio.trim();
    // Which real-world playbook does this creator's industry follow? The selected
    // saved profile wins; the niche text / saved bio fills in for personal use.
    const activePlaybook = useMemo(() => {
        const forced =
            industryOverride !== 'auto' ? NICHE_PLAYBOOKS.find((p) => p.id === industryOverride) : null;
        if (forced) return forced;
        return detectNichePlaybook(activeProfileNiche, selectedProfileContext, nicheText);
    }, [industryOverride, activeProfileNiche, selectedProfileContext, nicheText]);

    useEffect(() => {
        try {
            const saved = localStorage.getItem(`crevo.industry.v1.${user?.id || 'anon'}`);
            setIndustryOverride(
                saved && (saved === 'auto' || NICHE_PLAYBOOKS.some((p) => p.id === saved)) ? saved : 'auto'
            );
        } catch {
            // ignore storage errors
        }
    }, [user?.id]);

    const handleIndustryChange = (value: string) => {
        setIndustryOverride(value);
        try {
            localStorage.setItem(`crevo.industry.v1.${user?.id || 'anon'}`, value);
        } catch {
            // ignore storage errors
        }
    };
    const fullCreatorContext = [
        brandChannelName?.trim() ? `Brand/Channel: ${brandChannelName.trim()}` : '',
        explicitProfileContext ? `Selected Profile(s): ${explicitProfileContext}` : '',
        activeProfileNiche ? `Niche/About: ${activeProfileNiche}` : '',
    ]
        .filter(Boolean)
        .join(' | ');
    const dailyIdeasCacheKey = buildDailyIdeasCacheKey(
        getTodayDateKey(),
        `${brandChannelName.trim()}|${selectedProfileContext}|${activeProfileNiche}|${activePlaybook.id}`
    );

    useEffect(() => {
        try {
            const cached = localStorage.getItem(dailyIdeasCacheKey);
            if (cached) {
                const parsed = JSON.parse(cached);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    setDailyIdeas(parsed);
                    return;
                }
            }
        } catch {
            // ignore storage errors
        }
        setDailyIdeas([]);
    }, [dailyIdeasCacheKey]);

    const handleSaveNicheToProfile = async () => {
        if (!user || isSavingNiche) return;
        setIsSavingNiche(true);
        try {
            await apiRequest('/api/user/brand-kit/niche', {
                method: 'PATCH',
                body: JSON.stringify({ niche_bio: nicheText.trim() }),
            });
            toast.success('Niche saved to your Brand Kit profile!');
        } catch (err: any) {
            toast.error(err?.message || 'Could not save niche right now.');
        } finally {
            setIsSavingNiche(false);
        }
    };

    // Load the saved Signature Series + default Retouch look from the Brand Kit
    useEffect(() => {
        let cancelled = false;
        apiRequest<{ brandKit: any }>('/api/user/brand-kit')
            .then((res) => {
                if (cancelled) return;
                const bk = res?.brandKit;
                const savedSeries = bk?.series;
                if (savedSeries && typeof savedSeries === 'object' && getSeriesTemplate(savedSeries.template)) {
                    setSignatureSeries({
                        enabled: savedSeries.enabled === true,
                        name: typeof savedSeries.name === 'string' ? savedSeries.name : '',
                        template: savedSeries.template,
                    });
                }
                const defaults = bk?.retouch_defaults;
                if (defaults && !retouchDefaultsAppliedRef.current) {
                    retouchDefaultsAppliedRef.current = true;
                    if (RETOUCH_PRO_PRESETS.some((p) => p.id === defaults.preset_id)) {
                        setRetouchPresetId(defaults.preset_id);
                    }
                    if (['natural', 'balanced', 'bold'].includes(defaults.intensity)) {
                        setRetouchIntensity(defaults.intensity as RetouchIntensityId);
                    }
                    if (Array.isArray(defaults.touches)) {
                        setRetouchTouches(
                            defaults.touches.filter((id: unknown) =>
                                RETOUCH_EXTRA_TOUCHES.some((t) => t.id === id)
                            )
                        );
                    }
                    setHasSavedRetouchDefaults(true);
                }
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) setIsBrandKitReady(true);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const handleSaveRetouchDefaults = async () => {
        if (isSavingRetouchDefaults) return;
        setIsSavingRetouchDefaults(true);
        try {
            await apiRequest('/api/user/brand-kit/retouch-defaults', {
                method: 'PATCH',
                body: JSON.stringify({
                    preset_id: retouchPresetId,
                    intensity: retouchIntensity,
                    touches: retouchTouches,
                }),
            });
            setHasSavedRetouchDefaults(true);
            toast.success('Default look saved — Retouch will start with this look every time.');
        } catch (err: any) {
            toast.error(err?.message || 'Could not save your default look.');
        } finally {
            setIsSavingRetouchDefaults(false);
        }
    };

    // Auto-select single saved character once, but label it so it's never a silent surprise
    useEffect(() => {
        if (savedCharacters.length === 1 && !autoSelectedRef.current) {
            autoSelectedRef.current = true;
            setAttachedImages((prev) => (prev.length === 0 ? savedCharacters[0].photos : prev));
            setAutoAttachedCharId(savedCharacters[0].id);
        }
    }, [savedCharacters]);

    // Consume text/links shared into Crevo AI from Android Share Sheet
    useEffect(() => {
        const applyShared = (textVal: string | null) => {
            if (!textVal) return;
            setDailyMode('create');
            setTopic(textVal);
            setSeededFromToday(true);
            toast.info('Loaded shared link/idea into Daily Post!');
        };
        applyShared(consumeSharedText());
        const handler = (e: Event) => {
            const custom = e as CustomEvent<string>;
            if (typeof custom.detail === 'string' && custom.detail.trim()) {
                applyShared(custom.detail.trim());
            }
        };
        window.addEventListener('crevo:shared-text', handler);
        return () => window.removeEventListener('crevo:shared-text', handler);
    }, []);

    // Shared by the mount handoff and the `crevo:dailypost-apply` event, which the
    // new shell fires when its target route is the Daily Post page already open —
    // navigating to the same path is a no-op, so the seed must be applied directly.
    const applyIncomingDailyPost = (
        seed: any,
        checkedImage: ImageAsset | null,
        brief: PhotoCheckBrief | null
    ) => {
        setCheckBrief(brief);
        let seedMode: 'create' | 'retouch' | 'carousel' = 'create';
        if (seed?.dailyMode === 'create' || seed?.dailyMode === 'retouch' || seed?.dailyMode === 'carousel') {
            seedMode = seed.dailyMode;
            setDailyMode(seed.dailyMode);
        }
        if (typeof seed?.topic === 'string' && seed.topic.trim()) {
            setTopic(seed.topic.trim());
            setSeededFromToday(true);
        }
        if (typeof seed?.headline === 'string') {
            setHeadlineOnImage(seed.headline);
        }
        if (typeof seed?.postTypeId === 'string' && POST_TYPES.some((p) => p.id === seed.postTypeId)) {
            postTypeTouchedRef.current = true;
            setPostTypeId(seed.postTypeId);
        }
        if (checkedImage) {
            if (seedMode === 'retouch') {
                setRetouchPhoto(checkedImage);
                if (seed?.autoGenerate === true) {
                    autoGenerateAfterSeedRef.current = true;
                } else {
                    toast.info('Your checked photo is loaded — choose your look, then tap Retouch.');
                }
            } else {
                setAttachedImages([checkedImage]);
                if (seed?.autoGenerate === true) {
                    autoGenerateAfterSeedRef.current = true;
                } else {
                    toast.info('Your checked photo is loaded — add a topic or headline, then tap Generate.');
                }
            }
        }
    };

    // Consume deep-link seed handed over by the new app shell (Today card / Create sheet)
    useEffect(() => {
        const { image: checkedImage, brief } = takeCheckHandoff();
        let seed: any = null;
        try {
            const raw = sessionStorage.getItem('crevo.dailyPost.seed');
            if (raw) sessionStorage.removeItem('crevo.dailyPost.seed');
            seed = raw ? JSON.parse(raw) : null;
        } catch {
            // ignore malformed seeds
        }
        applyIncomingDailyPost(seed, checkedImage, brief);

        const handler = (event: Event) => {
            const detail = (event as CustomEvent).detail || {};
            applyIncomingDailyPost(detail.seed ?? null, detail.image ?? null, detail.brief ?? null);
        };
        window.addEventListener('crevo:dailypost-apply', handler);
        return () => window.removeEventListener('crevo:dailypost-apply', handler);
        // Mount-only: the handler reads refs/setters, not reactive state.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Reopen a saved Daily Post from My Library with its live headline overlay still editable
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const raw = sessionStorage.getItem('crevo.dailyPost.edit');
                if (!raw) return;
                sessionStorage.removeItem('crevo.dailyPost.edit');
                const payload = JSON.parse(raw);
                const recipe = payload?.recipe || {};
                if (!payload?.libraryId || !recipe?.backgroundId) return;
                const bgDataUrl = await fetchLibraryFileAsDataUrl(`/api/library/file/${recipe.backgroundId}`);
                if (!bgDataUrl) {
                    toast.error('The original photo for this saved post has expired — generate a fresh one.');
                    return;
                }
                if (cancelled) return;
                const mode = recipe.mode === 'retouch' ? 'retouch' : 'create';
                setDailyMode(mode);
                if (typeof recipe.targetId === 'string' && SOCIAL_TARGETS.some((t) => t.id === recipe.targetId)) {
                    setTargetId(recipe.targetId);
                }
                if (typeof recipe.headline === 'string') {
                    if (mode === 'retouch') setRetouchHeadline(recipe.headline);
                    else setHeadlineOnImage(recipe.headline);
                }
                if (
                    typeof recipe.templateStyleId === 'string' &&
                    TEXT_DESIGN_STYLES.some((s) => s.id === recipe.templateStyleId)
                ) {
                    setTextDesignStyleId(recipe.templateStyleId);
                }
                if (recipe.position === 'top' || recipe.position === 'center' || recipe.position === 'bottom') {
                    setOverlayPosition(recipe.position);
                }
                if (typeof recipe.fontScale === 'number') {
                    setOverlayFontScale(Math.max(0.8, Math.min(1.3, recipe.fontScale)));
                }
                if (typeof recipe.caption === 'string') setCaption(recipe.caption);
                if (Array.isArray(recipe.hashtags)) setHashtags(recipe.hashtags.map(String));
                if (typeof recipe.topic === 'string') setTopic(recipe.topic);
                setLiveTextOverlay(true);
                setPhotoFinish(DEFAULT_PHOTO_FINISH);
                setGeneratedImage({ id: `lib_${payload.libraryId}`, url: bgDataUrl });
                setEditingLibraryId(String(payload.libraryId));
                setEditingBackgroundId(String(recipe.backgroundId));
                setTimeout(() => scrollToPreview(), 350);
            } catch {
                // ignore malformed edit handoff
            }
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    const collectCastThumbnails = async (imgs: ImageAsset[]) => {
        const personImgs = imgs.filter((img) => !img.productId);
        const representatives: Array<{ label: string; img: ImageAsset }> = [];
        const seenCharIds = new Set<string>();
        for (const img of personImgs) {
            if (img.characterId) {
                if (seenCharIds.has(img.characterId)) continue;
                seenCharIds.add(img.characterId);
                representatives.push({
                    label: img.characterName?.trim() || 'Saved character',
                    img,
                });
            } else {
                representatives.push({
                    label: `Uploaded person #${representatives.filter((r) => r.label.startsWith('Uploaded')).length + 1}`,
                    img,
                });
            }
            if (representatives.length >= 4) break;
        }
        const parts: any[] = [];
        const labels: string[] = [];
        for (const rep of representatives) {
            if (!rep.img.base64 || !rep.img.mimeType) continue;
            try {
                const tiny = await optimizeImage(rep.img.base64, rep.img.mimeType, {
                    maxWidth: 384,
                    maxHeight: 384,
                    quality: 0.7,
                    maxSizeKB: 75,
                    format: 'image/jpeg',
                });
                parts.push({ inlineData: { data: tiny.base64, mimeType: tiny.mimeType } });
                labels.push(rep.label);
            } catch {
                // Skip thumbnail if compression fails
            }
        }
        return { parts, labels, count: representatives.length };
    };

    const adaptSceneToCast = async (nextImages: ImageAsset[], currentTopic: string, currentHeadline: string) => {
        const cleanCurrentTopic = currentTopic.trim();
        if (dailyMode !== 'create' || cleanCurrentTopic.length < 12) return;
        const reqId = ++castAdaptReqIdRef.current;
        setIsAdaptingCast(true);
        try {
            const { parts, labels, count } = await collectCastThumbnails(nextImages);
            if (count === 0) return;

            const castLine =
                count === 1
                    ? `1 person total (${labels[0] || 'attached subject'})`
                    : `${count} people together in the SAME scene (${labels.join(' + ')})`;

            const namedInCast = Array.from(
                new Set(
                    nextImages
                        .filter((img) => !img.productId && img.characterName?.trim())
                        .map((img) => img.characterName!.trim())
                )
            );

            const prompt = `You are a top fashion & social media creative director. Look closely at the ${parts.length} attached person photo(s) to see the EXACT number of people, each person's gender, apparent age/vibe, and natural styling.

Current post idea (written BEFORE the user changed who is in the photo):
- Current Scene / Topic: ${cleanCurrentTopic}
- Current Text on Image: ${currentHeadline.trim() || '(none — keep empty "")'}
- NEW Cast in This Post: ${castLine}
- Named character(s) still in cast: ${namedInCast.length > 0 ? namedInCast.join(', ') : '(none — do NOT keep any removed person’s name!)'}

TASK: Adapt the scene so it looks 100% natural, stylish, and real for THIS EXACT CAST (${castLine}), keeping the same core location, lighting, camera vibe, and viral hook energy while adapting poses, body language, wardrobe, pronouns, and social chemistry to the exact gender(s) you see in the photos:
- If 1 person (Solo Woman): adapt pronouns ("she/her"), wardrobe, posture, and editorial styling authentically for HER — remove any leftover male name/pronouns or menswear.
- If 1 person (Solo Man): adapt pronouns ("he/him"), wardrobe, posture, and editorial styling authentically for HIM — remove any leftover female name/pronouns or womenswear.
- If 2 people — Man + Woman: adapt into a natural, magnetic editorial duo/co-model/couple shot — complementary wardrobe styling (his look paired naturally with her look), authentic chemistry, balanced framing so BOTH faces are clear and sharp.
- If 2 people — Woman + Woman: adapt into an effortless, high-style editorial duo / best-friend shot — coordinated fashion looks, natural shared energy, confident poses side-by-side or mid-stride.
- If 2 people — Man + Man: adapt into a sharp, confident brotherhood / menswear campaign / creative collaborators shot — relaxed shoulder-to-shoulder or staggered street-editorial stance with strong independent swag and natural masculine spacing (never awkward romantic posing).
- If 3+ people (Group): stage an effortless staggered editorial group moment where EVERY person is clearly visible and naturally interacting.
- Keep plain, vivid photography English (1-3 sentences). NEVER mention "uploaded photo" or "reference image".
- For "headline": if Current Text on Image was empty, return "". Otherwise keep it punchy and self-explanatory (updating any outdated name/pronoun if needed).

Return STRICT JSON only (no markdown fences):
{"topic":"...","headline":"..."}`;

            const res = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    contents: { parts: [...parts, { text: prompt }] },
                    config: { maxOutputTokens: 700, temperature: 0.7 },
                }),
            });
            if (castAdaptReqIdRef.current !== reqId) return;
            const raw = extractTextFromAiResponse(res);
            const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
            const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
            const sanitized = (jsonMatch ? jsonMatch[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1');
            const parsed = JSON.parse(sanitized);
            const adaptedTopic = cleanSuggestionText(parsed.topic);
            if (adaptedTopic && !hasGibberishWord(adaptedTopic)) {
                setTopic(adaptedTopic);
                lastSuggestedTopicRef.current = adaptedTopic;
                if (currentHeadline.trim() && typeof parsed.headline === 'string') {
                    const adaptedHeadline = cleanSuggestionText(parsed.headline);
                    if (adaptedHeadline && !hasGibberishWord(adaptedHeadline)) {
                        setHeadlineOnImage(adaptedHeadline);
                    }
                }
                toast.success(
                    count > 1
                        ? `Scene adapted for ${count} people based on the photos!`
                        : 'Scene adapted to match the person in your photo!'
                );
            }
        } catch (err) {
            console.warn('Cast prompt adaptation skipped:', err);
        } finally {
            if (castAdaptReqIdRef.current === reqId) {
                setIsAdaptingCast(false);
            }
        }
    };

    const toggleCharacter = (char: SavedCharacter) => {
        participantsTouchedRef.current = true;
        const exists = attachedImages.some((img) => img.characterId === char.id);
        const nextImages = exists
            ? attachedImages.filter((img) => img.characterId !== char.id)
            : [...attachedImages, ...char.photos];
        setAttachedImages(nextImages);
        // Any manual tap makes this an explicit choice (or removes the auto default).
        if (autoAttachedCharId === char.id) setAutoAttachedCharId(null);
        if (nextImages.some((img) => !img.productId) && topic.trim().length >= 12) {
            void adaptSceneToCast(nextImages, topic, headlineOnImage);
        }
    };

    const toggleUploadedPhoto = (photo: ImageAsset) => {
        participantsTouchedRef.current = true;
        const exists = attachedImages.some((img) => img.id === photo.id);
        const nextImages = exists
            ? attachedImages.filter((img) => img.id !== photo.id)
            : [...attachedImages, photo];
        setAttachedImages(nextImages);
        if (nextImages.some((img) => !img.productId) && topic.trim().length >= 12) {
            void adaptSceneToCast(nextImages, topic, headlineOnImage);
        }
    };

    const removeUploadedPhoto = (photoId: string) => {
        participantsTouchedRef.current = true;
        setUploadedPhotos((prev) => prev.filter((p) => p.id !== photoId));
        const nextImages = attachedImages.filter((img) => img.id !== photoId);
        setAttachedImages(nextImages);
        if (nextImages.some((img) => !img.productId) && topic.trim().length >= 12) {
            void adaptSceneToCast(nextImages, topic, headlineOnImage);
        }
    };

    const toggleProduct = (product: SavedProductRef) => {
        setAttachedProductIds((prev) =>
            prev.includes(product.id) ? prev.filter((id) => id !== product.id) : [...prev, product.id]
        );
    };

    const removeAdhocProduct = (productId: string) => {
        setAdhocProducts((prev) => prev.filter((p) => p.id !== productId));
        setAttachedProductIds((prev) => prev.filter((id) => id !== productId));
    };

    const handleAdhocProductUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        if (!isAcceptedImageFile(file)) {
            toast.warning('Please select a JPG, PNG, WebP, or HEIC photo.');
            return;
        }
        try {
            const { base64, mimeType } = await fileToBase64(file);
            let b = base64;
            let m = mimeType;
            try {
                const optimized = await optimizeImage(base64, mimeType, {
                    maxWidth: 1024,
                    maxHeight: 1024,
                    quality: 0.82,
                    maxSizeKB: 300,
                    format: 'image/jpeg',
                });
                b = optimized.base64;
                m = optimized.mimeType;
            } catch {
                // fall back to the original encoding
            }
            const adhocId = `adhoc_product_${Date.now()}`;
            const rawName = file.name.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim();
            const name = rawName ? rawName.charAt(0).toUpperCase() + rawName.slice(1) : 'Uploaded product';
            const product: SavedProductRef = {
                id: adhocId,
                name,
                photo: {
                    id: `${adhocId}_p0`,
                    url: `data:${m};base64,${b}`,
                    base64: b,
                    mimeType: m,
                    productId: adhocId,
                    productName: name,
                },
            };
            setAdhocProducts((prev) => [...prev, product].slice(-3));
            setAttachedProductIds((prev) => [...prev, adhocId]);
            toast.info('Product photo added for this post — mention it in the topic for the strongest result.');
        } catch {
            toast.error('Could not process that photo.');
        }
    };

    const handleUploadPhotos = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files: File[] = Array.from(e.target.files || []);
        e.target.value = '';
        if (files.length === 0) return;
        participantsTouchedRef.current = true;
        try {
            const added: ImageAsset[] = [];
            let skipped = 0;
            for (const file of files.slice(0, 3)) {
                if (!isAcceptedImageFile(file)) {
                    skipped++;
                    continue;
                }
                const { base64, mimeType } = await fileToBase64(file);
                added.push({
                    id: `dp_img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    url: `data:${mimeType};base64,${base64}`,
                    base64,
                    mimeType,
                });
            }
            if (added.length > 0) {
                setUploadedPhotos((prev) => [...prev, ...added]);
                const nextImages = [...attachedImages, ...added];
                setAttachedImages(nextImages);
                if (topic.trim().length >= 12) {
                    void adaptSceneToCast(nextImages, topic, headlineOnImage);
                }
            } else if (skipped > 0) {
                toast.warning('Please select a JPG, PNG, WebP, or HEIC photo.');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not read selected photo.');
        }
    };

    const toggleRetouchTouch = (touchId: string) => {
        setRetouchTouches((prev) => {
            if (prev.includes(touchId)) {
                return prev.filter((id) => id !== touchId);
            }
            // Keep opposing pairs mutually exclusive (soft/glam makeup, glowing/matte skin)
            const exclusivePairs: Record<string, string> = {
                soft_makeup: 'glam_makeup',
                glam_makeup: 'soft_makeup',
                glowing_skin: 'matte_skin',
                matte_skin: 'glowing_skin',
            };
            const excludeId = exclusivePairs[touchId];
            const filtered = excludeId ? prev.filter((id) => id !== excludeId) : prev;
            return [...filtered, touchId];
        });
    };

    const toggleCreateTouch = (touchId: string) => {
        setCreateTouches((prev) => {
            if (prev.includes(touchId)) return prev.filter((id) => id !== touchId);
            // Opposing looks can't both be applied: keep them mutually exclusive (same as Retouch)
            const exclusivePairs: Record<string, string> = {
                soft_makeup: 'glam_makeup',
                glam_makeup: 'soft_makeup',
                glowing_skin: 'matte_skin',
                matte_skin: 'glowing_skin',
            };
            const excludeId = exclusivePairs[touchId];
            const filtered = excludeId ? prev.filter((id) => id !== excludeId) : prev;
            return [...filtered, touchId];
        });
    };

    const toggleRefCopyElement = (id: string) => {
        setRefCopyElements((prev) => {
            if (prev.includes(id)) {
                return prev.length > 1 ? prev.filter((item) => item !== id) : prev;
            }
            return [...prev, id];
        });
    };

    const handleReferencePostUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        if (!isAcceptedImageFile(file)) {
            toast.warning('Please select a JPG, PNG, WebP, or HEIC image.');
            return;
        }
        try {
            const { base64, mimeType } = await fileToBase64(file);
            setReferencePost({
                id: `ref_post_${Date.now()}`,
                url: `data:${mimeType};base64,${base64}`,
                base64,
                mimeType,
            });
            toast.success('Reference style loaded! AI will match this exact look with your face.');
        } catch (err: any) {
            toast.error(err?.message || 'Could not read reference image.');
        }
    };

    const handleLoadPinterestPin = async () => {
        const cleanUrl = pinterestUrl.trim();
        if (!cleanUrl || isLoadingPinterest) return;
        setIsLoadingPinterest(true);
        try {
            const pin = await apiRequest<{ base64: string; mimeType: string; dataUrl: string; title?: string }>(
                '/api/trends/pinterest-pin',
                {
                    method: 'POST',
                    body: JSON.stringify({ url: cleanUrl }),
                }
            );
            if (!pin?.base64 || !pin?.mimeType) {
                throw new Error('Could not extract image from that Pinterest Pin.');
            }
            setReferencePost({
                id: `ref_pin_${Date.now()}`,
                url: pin.dataUrl || `data:${pin.mimeType};base64,${pin.base64}`,
                base64: pin.base64,
                mimeType: pin.mimeType,
            });
            setPinterestUrl('');
            toast.success('Pinterest look loaded! AI will recreate this pose & vibe with your face.');
        } catch (err: any) {
            toast.error(err?.message || 'Could not load that Pinterest link.');
        } finally {
            setIsLoadingPinterest(false);
        }
    };

    const handleRetouchPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        if (!isAcceptedImageFile(file)) {
            toast.warning('Please select a JPG, PNG, WebP, or HEIC photo.');
            return;
        }
        try {
            const { base64, mimeType } = await fileToBase64(file);
            setRetouchPhoto({
                id: `retouch_src_${Date.now()}`,
                url: `data:${mimeType};base64,${base64}`,
                base64,
                mimeType,
            });
            setShowOriginalBefore(false);
        } catch (err: any) {
            toast.error(err?.message || 'Could not read selected photo.');
        }
    };

    const generateSocialCaption = async (postTopic: string, onImageText: string, visualAsset?: ImageAsset | null) => {
        captionToneCursorRef.current =
            (captionToneCursorRef.current + 1 + Math.floor(Math.random() * 2)) % CAPTION_TONE_STYLES.length;
        const toneDirection = CAPTION_TONE_STYLES[captionToneCursorRef.current];
        const avoidCaptions =
            recentCaptionsRef.current.length > 0
                ? `\n- DO NOT repeat wording or themes from these previous captions:\n  ${recentCaptionsRef.current.map((c, i) => `${i + 1}. ${c}`).join('\n  ')}`
                : '';

        const parts: any[] = [];
        let hasVisual = false;
        if (visualAsset?.base64 && visualAsset?.mimeType) {
            try {
                const tiny = await optimizeImage(visualAsset.base64, visualAsset.mimeType, {
                    maxWidth: 512,
                    maxHeight: 512,
                    quality: 0.72,
                    maxSizeKB: 120,
                    format: 'image/jpeg',
                });
                parts.push({ inlineData: { data: tiny.base64, mimeType: tiny.mimeType } });
                hasVisual = true;
            } catch {
                // Continue text-only if preview thumbnail compression fails
            }
        }

        const prompt = `Write a genuine, real-human, ready-to-paste social media caption for ${selectedTarget.label}.
- Caption Tone for THIS post: ${toneDirection}
- ${contentMode === 'business' ? 'About the Business / What It Sells' : 'About the Person / What They Do'}: ${activeProfileNiche || nicheText.trim() || (contentMode === 'business' ? '(small business page)' : '(everyday personal social media user)')}${explicitProfileContext ? `\n- Featured Profile: ${explicitProfileContext}` : ''}${brandChannelName?.trim() ? `\n- ${contentMode === 'business' ? 'Business / Handle' : 'Brand / Handle'}: ${brandChannelName.trim()}` : ''}
- Context of the photo/post: ${postTopic}
- Text on image (if any): ${onImageText || '(none — clean real photo)'}${hasVisual ? '\n- Attached Image: Look closely at the finished photo (outfit, setting, expression, mood, and vibe) and write a caption that naturally fits THIS exact moment without describing camera lighting.' : ''}
- Platform style: ${selectedTarget.captionStyle}${avoidCaptions}

CRITICAL ANTI-CLICHÉ RULES:
- Write like a REAL person posting to their own friends/followers — natural, effortless, varied every single time.
- STRICTLY BANNED OVERUSED PHRASES: NEVER use "golden hour", "chasing sunsets", "main character", "good vibes", "vibes only", "living my best life", "soaking it in", "glow up", "elevate", "unleash", "game-changer", "Crevo", or "AI".
- Do NOT describe the camera lighting unless the user asked you to — talk about the moment, mood, or thought like a real human would.

Return STRICT JSON only (no markdown fences) with this exact shape:
{"caption":"...","hashtags":["#tag1","#tag2"]}`;

        parts.push({ text: prompt });

        const res = await apiRequest<any>('/api/ai/generate', {
            method: 'POST',
            body: JSON.stringify({
                model: 'google/gemini-3.5-flash',
                contents: { parts },
            }),
        });
        const raw = extractTextFromAiResponse(res);
        const cleaned = raw
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/```\s*$/i, '')
            .trim();
        // Extract JSON object if surrounded by extra text and fix invalid escapes like \# or \'
        const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
        const sanitizedJson = (jsonMatch ? jsonMatch[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1');

        const normalizeTags = (arr: any[]): string[] =>
            arr
                .map((h: any) => String(h || '').replace(/^\\+/, '').trim())
                .filter(Boolean)
                .map((h: string) => (h.startsWith('#') ? h : `#${h}`));

        try {
            const parsed = JSON.parse(sanitizedJson);
            const nextCaption = typeof parsed.caption === 'string' ? parsed.caption.trim() : '';
            setCaption(nextCaption);
            if (nextCaption) {
                recentCaptionsRef.current = [nextCaption, ...recentCaptionsRef.current].slice(0, 5);
            }
            setHashtags(Array.isArray(parsed.hashtags) ? normalizeTags(parsed.hashtags) : []);
        } catch {
            // Regex fallback so raw JSON braces never appear in the caption box
            const capMatch = sanitizedJson.match(/"caption"\s*:\s*"([\s\S]*?)"\s*(?:,|\})/);
            const fallbackCaption = capMatch
                ? capMatch[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').trim()
                : cleaned.replace(/^\{|\}$/g, '').trim();
            const tagMatches = sanitizedJson.match(/#[A-Za-z0-9_]+/g) || [];
            setCaption(fallbackCaption);
            if (fallbackCaption) {
                recentCaptionsRef.current = [fallbackCaption, ...recentCaptionsRef.current].slice(0, 5);
            }
            setHashtags(normalizeTags(Array.from(new Set(tagMatches))));
        }
    };

    const handleSuggestIdea = async () => {
        if (isSuggesting) return;
        setIsSuggesting(true);
        try {
            // Rotate to a fresh, non-repeating scene direction on every click.
            // Matched industries get their real photo styles; everyone else the generic pool.
            const seedPool =
                activePlaybook.id === 'generic'
                    ? CREATIVE_SCENE_SEEDS
                    : [...activePlaybook.shots, ...activePlaybook.shots];
            sceneSeedCursorRef.current =
                (sceneSeedCursorRef.current + 1 + Math.floor(Math.random() * 3)) % seedPool.length;
            const freshSceneSeed = seedPool[sceneSeedCursorRef.current];

            // Only treat topic as user input if the user actually typed something different from our last auto-suggestion
            const userTypedSeed =
                topic.trim() && topic.trim() !== lastSuggestedTopicRef.current ? topic.trim() : '';

            const avoidList =
                recentIdeasRef.current.length > 0
                    ? `\n- DO NOT repeat, rephrase, or reuse the setting/theme of any of these recent suggestions:\n  ${recentIdeasRef.current.map((idea, i) => `${i + 1}. ${idea}`).join('\n  ')}`
                    : '';

            const localCtx = buildLocalTrendContext(brandLocation);
            const radar = await fetchLiveTrendRadar(activeProfileNiche || nicheText, brandLocation);
            const radarBlock = formatTrendRadarBlock(radar);
            const castThumbs = await collectCastThumbnails(attachedImages);
            const castGuidanceBlock =
                castThumbs.count > 1
                    ? `\nCAST IN THIS POST (${castThumbs.count} PEOPLE TOGETHER — ${castThumbs.labels.join(' + ')}):
- Look at the attached ${castThumbs.parts.length} photo(s) to see each person's exact gender and vibe!
- Write a native ${castThumbs.count}-person scene featuring ALL of them together with gender-authentic chemistry, posture, spacing, and coordinated styling:
  * Man + Woman: magnetic co-model/couple/editorial duo energy with complementary wardrobe.
  * Woman + Woman: chic editorial duo / best-friend energy with coordinated looks and shared confidence.
  * Man + Man: sharp menswear / brotherhood / collaborators stance with independent swag and natural masculine spacing (never awkward romantic posing).
  * Group (3+): natural staggered editorial group energy.`
                    : castThumbs.count === 1
                      ? `\nCAST IN THIS POST (1 PERSON — ${castThumbs.labels[0]}):
- Look at the attached photo to match THIS exact person's gender, pronouns, wardrobe style, and editorial energy authentically.`
                      : '';
            const prompt = `You are a viral social media creative director helping a real creator get maximum likes, saves, and comments on ${selectedTarget.label}.

First, deeply analyze this creator's niche and audience:
- Brand / Channel: ${brandChannelName?.trim() || '(personal creator)'}
- Selected Profile(s): ${explicitProfileContext || '(none selected — do not use any person\'s name)'}
- About the Creator / Niche: ${activeProfileNiche || '(personal lifestyle & social creator)'}${nicheText.trim() && nicheText.trim() !== activeProfileNiche ? `\n- Additional Focus Note: ${nicheText.trim()}` : ''}${brandVibeTags.length > 0 ? `\n- Personal Aesthetic / Vibe: ${brandVibeTags.join(', ')}` : ''}
- Full Context: ${fullCreatorContext || '(general creator)'}
- Selected Post Vibe: ${selectedPostType.label}
- Fresh Visual Direction Seed (use or adapt specifically to their niche): ${freshSceneSeed}
- User's own rough idea (if any): ${userTypedSeed || '(none — invent a completely fresh, scroll-stopping, high-engagement idea tailored to their exact niche)'}${avoidList}${castGuidanceBlock}

${localCtx.promptBlock}${radarBlock}${buildPlaybookIdeaBlock(activePlaybook)}

CRITICAL RULES:
1. 0.5-SECOND THUMB-STOP TEST (MANDATORY): People scroll past polite, static, "nice" photos in 0.2 seconds. Build an unmistakable visual pattern-interrupt into the photo (strong light/shadow contrast, crisp flash, real mid-stride movement, magnetic eye contact, candid backstage tension, or an unfinished story moment — NEVER generic standing-and-smiling filler) and, if text-led, a sharp hook that triggers instant curiosity, recognition, a save, or a comment debate.
2. ROLE REALITY CHECK (CRITICAL): Stay 100% faithful to what THIS exact person actually does. NEVER confuse them with an adjacent trade (e.g. a model poses, shoots, attends castings/fittings and shares editorial or off-duty portraits — NEVER sewing, tailoring, pinning fabric, or operating a sewing machine; a food reviewer eats/tries food — NEVER working as a restaurant chef). Before answering, verify: would a real person in this exact role actually post this today? If not, discard it and write a real one.
2. Make the idea 100% tailored to what THEIR specific audience loves to interact with right now in ${localCtx.monthYear} and in their local area/season (glamorous, confident, relatable, bold, or high-value depending on their niche — always Instagram/Facebook safe and tasteful).
2. Pick ONE real post type from the industry playbook above and describe it as that creator would actually post it today. Write in plain, everyday English, the way a real person in this niche would type a post idea. Name what's in the photo and the moment in simple real words. NO camera/lens/film words (e.g. "35mm", "high-angle shot", "bathed in light"), NO clock times ("11:15 PM"), NO invented props, NO hashtags, NO brackets, NO markdown. Every word must be a real, correctly spelled English word — never invent or garble words.
3. STRICTLY BANNED CLICHÉS: NEVER default to "coffee", "coffee shop", "holding a latte", or "café" unless the user explicitly wrote coffee in their niche or idea.
4. NEVER mention "Crevo", "AI", or any app/tool name unless it's in their niche.
5. NEVER write a person's name in the topic or headline unless that exact name appears in Selected Profile(s) above. Never invent names.
6. If Post Vibe is photo-first (${selectedPostType.isPhotoFirst ? 'YES' : 'NO'}), leave "headline" as an empty string "" so it stays a pure, real photograph. Otherwise write a punchy 4-11 word scroll-stopping hook for "headline" in real words that makes 100% instant sense ALL BY ITSELF to a stranger without any extra title or explanation (never cryptic quotes or missing context).
7. Vary where the photo happens. Use a place this person really goes (home, street, food spot, gym, travel, outdoors) — never assume every idea belongs in a bedroom or the same room as their saved photos.

Return STRICT JSON only (no markdown fences):
{"topic":"1-2 sentence real post idea in plain everyday words: what's in the photo and the moment","headline":"${selectedPostType.isPhotoFirst ? '' : 'Short 3-6 word hook in real words'}"}`;

            const res = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: castThumbs.parts.length > 0 ? 'google/gemini-3.5-flash' : 'anthropic/claude-sonnet-5.5',
                    contents: { parts: [...castThumbs.parts, { text: prompt }] },
                    config: { maxOutputTokens: 900, temperature: 0.9 },
                }),
            });
            const raw = extractTextFromAiResponse(res);
            const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
            const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
            const sanitizedJson = (jsonMatch ? jsonMatch[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1');
            const parsed = JSON.parse(sanitizedJson);
            const nextTopic = cleanSuggestionText(parsed.topic);
            if (!nextTopic || hasGibberishWord(nextTopic)) {
                throw new Error('The idea came back garbled — try again.');
            }
            setTopic(nextTopic);
            lastSuggestedTopicRef.current = nextTopic;
            recentIdeasRef.current = [nextTopic, ...recentIdeasRef.current].slice(0, 8);
            const nextHeadline = cleanSuggestionText(parsed.headline);
            setHeadlineOnImage(hasGibberishWord(nextHeadline) ? '' : nextHeadline);
            toast.success('Fresh post idea ready!');
        } catch (err: any) {
            toast.error(err?.message || 'Could not suggest an idea right now.');
        } finally {
            setIsSuggesting(false);
        }
    };

    const handleFetchDailyIdeas = async () => {
        if (isLoadingDailyIdeas) return;
        setIsLoadingDailyIdeas(true);
        const storedSharedRecent: string[] = (() => {
            if (!user?.id) return [];
            try {
                const raw = localStorage.getItem(`crevo.todayIdea.recent.${user.id}`);
                const parsed = raw ? JSON.parse(raw) : [];
                if (!Array.isArray(parsed)) return [];
                return parsed
                    .map((item: any) =>
                        typeof item === 'string'
                            ? item
                            : item && typeof item === 'object'
                              ? `${item.title || ''}${item.scene ? ` — ${item.scene}` : ''}`.trim()
                              : ''
                    )
                    .filter(Boolean)
                    .slice(-10);
            } catch {
                return [];
            }
        })();
        const allAvoidIdeas = Array.from(new Set([...recentIdeasRef.current, ...storedSharedRecent])).slice(0, 12);
        const ideasAvoidList =
            allAvoidIdeas.length > 0
                ? `\n- ZERO REPETITION LOCK (STRICT): NEVER repeat, remix, or slightly vary ANY prop, gimmick, location, or action from these recently shown ideas (e.g., if a previous idea showed holding photos/prints, NEVER generate another idea holding photos, prints, polaroids, or frames):\n  ${allAvoidIdeas.map((t, i) => `${i + 1}. ${t}`).join('\n  ')}`
                : '';
        try {
            const localCtx = buildLocalTrendContext(brandLocation);
            const radar = await fetchLiveTrendRadar(activeProfileNiche || nicheText, brandLocation);
            const radarBlock = formatTrendRadarBlock(radar);
            const prompt = `You are a viral social media strategist creating Today's 3 Daily Post Ideas for a creator on ${selectedTarget.label}.

Creator context:
- Channel / Brand: ${brandChannelName?.trim() || '(personal creator)'}
- Selected Profile(s): ${explicitProfileContext || '(none selected — do not use any person\'s name)'}
- Niche / Bio: ${activeProfileNiche || '(personal lifestyle, creator growth & everyday moments)'}${nicheText.trim() && nicheText.trim() !== activeProfileNiche ? `\n- Additional Focus Note: ${nicheText.trim()}` : ''}${brandVibeTags.length > 0 ? `\n- Personal Aesthetic / Vibe: ${brandVibeTags.join(', ')}` : ''}

${localCtx.promptBlock}${radarBlock}${buildPlaybookIdeaBlock(activePlaybook)}

Generate exactly 3 distinct ideas for today (${localCtx.dateLabel}) using real post types creators actually publish right now:
1. angle: "POV / Relatable", emoji: "💬", postTypeId: "quote"
2. angle: "Hot Take", emoji: "🔥", postTypeId: "quote"
3. angle: "Photo Dump / BTS", emoji: "📸", postTypeId: "lifestyle"

RULES:
- 0.5-SECOND THUMB-STOP TEST (MANDATORY): People scroll past safe, polite posts in 0.2 seconds. Every idea MUST feature a genuine visual stop-trigger (striking light contrast, candid mid-motion energy, direct eye contact, backstage access, or an unfinished story moment — NEVER stiff standing-and-smiling filler) and sharp hooks that spark immediate saves, shares, or comments.
- ROLE REALITY CHECK (CRITICAL): Stay 100% faithful to what THIS exact person actually does. NEVER confuse their profession with an adjacent trade (e.g. a model poses, shoots, attends castings/fittings and shares editorial or off-duty portraits — NEVER sewing, tailoring, pinning fabric, or operating a sewing machine). If an idea would make a real person in this niche say "what is this?", discard it and write a real one.
- Tailor 100% to the creator's niche, current ${localCtx.monthYear} social trends, and their local area/season. Each of the 3 ideas must be a different real post type from the industry playbook above, described the way a real person in that industry would type it.
- Each "topic" is one real post in plain, everyday English: what's in the photo and the moment or message. No camera/lens/film words, no clock times, no invented props, no hashtags, no brackets, no markdown. Every word must be a real, correctly spelled English word.
- Banned clichés: "golden hour", "grind"/"hustle" poses, "blessed", arms-crossed power stance, generic standing-and-smiling-at-camera.
- Never mention "Crevo" or "AI" unless it's in their niche.
- Never write a person's name in "topic", "title" or "headline" unless that exact name appears in Selected Profile(s) above. Never invent names.
- Vary the location across the 3 ideas: use places this person really goes (home, street, food spots, gym, travel, outdoors). Never make them all a bedroom scene.
- STANDALONE HOOK RULE (CRITICAL): Viewers on Instagram/TikTok NEVER see the card "title" — they ONLY see the photo + "headline". Any non-empty "headline" MUST make 100% instant sense ALL BY ITSELF in 1 second with zero missing context or cryptic quotes (e.g. BAD: "POV: 'Quick one tomorrow' at 11:42pm"; GOOD: "POV: your agent texts '7am casting tomorrow' mid-dessert").
- Image 1 (POV): "headline" must start with "POV:" and be instantly clear and relatable on its own.
- Image 2 (Hot Take): "headline" is a bold, self-explanatory 4-10 word opinion on the image, in real words.
- Image 3 (Photo Dump / BTS): "headline" must be "" — photo-first, like most real feed posts.${ideasAvoidList}

Return STRICT JSON array only (no markdown fences):
[{"angle":"POV / Relatable","emoji":"💬","title":"Short 4-6 word card title in plain words","topic":"1-2 sentences in plain everyday words: the real post and what's in the photo","headline":"POV: ...","postTypeId":"quote"}]`;

            const res = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'anthropic/claude-sonnet-5.5',
                    contents: { parts: [{ text: prompt }] },
                    config: { maxOutputTokens: 1400, temperature: 0.9 },
                }),
            });
            const raw = extractTextFromAiResponse(res);
            const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
            const arrMatch = cleaned.match(/\[[\s\S]*\]/);
            const sanitizedJson = (arrMatch ? arrMatch[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1');
            const parsed = JSON.parse(sanitizedJson);
            if (!Array.isArray(parsed) || parsed.length === 0) {
                throw new Error('Could not parse daily ideas');
            }
            const normalized: DailyIdeaCard[] = parsed.slice(0, 3).map((item: any, idx: number) => ({
                angle: String(item?.angle || (idx === 0 ? 'POV / Relatable' : idx === 1 ? 'Hot Take' : 'Photo Dump / BTS')),
                emoji: String(item?.emoji || (idx === 0 ? '💬' : idx === 1 ? '🔥' : '📸')),
                title: cleanSuggestionText(item?.title) || 'Today’s Post Idea',
                topic: cleanSuggestionText(item?.topic),
                headline: cleanSuggestionText(item?.headline),
                postTypeId: POST_TYPES.some((p) => p.id === item?.postTypeId) ? item.postTypeId : 'lifestyle',
            })).filter((i) => i.topic.length > 0 && !hasGibberishWord(i.topic) && !hasGibberishWord(i.title));

            if (normalized.length === 0) {
                throw new Error('The ideas came back garbled — try again.');
            }

            if (normalized.length > 0) {
                setDailyIdeas(normalized);
                recentIdeasRef.current = [
                    ...normalized.map((n) => `${n.title} — ${n.topic.slice(0, 120)}`),
                    ...recentIdeasRef.current,
                ].slice(0, 12);
                try {
                    localStorage.setItem(dailyIdeasCacheKey, JSON.stringify(normalized));
                } catch {
                    // Ignore storage errors
                }
                toast.success("Today's 3 post ideas are ready!");
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not load daily ideas right now.');
        } finally {
            setIsLoadingDailyIdeas(false);
        }
    };

    const handleApplyDailyIdea = (idea: DailyIdeaCard) => {
        postTypeTouchedRef.current = true;
        setPostTypeId(idea.postTypeId);
        setTopic(idea.topic);
        setHeadlineOnImage(idea.headline);
        lastSuggestedTopicRef.current = idea.topic;
        toast.success(`Loaded "${idea.title}" — tap Generate when ready!`);
    };

    const extractReferenceShotSheet = async (refImg: ImageAsset, copyFlags: string[]): Promise<string> => {
        const wantPose = copyFlags.includes('pose');
        const wantBg = copyFlags.includes('background');
        const wantStyle = copyFlags.includes('style');
        const wantOutfit = copyFlags.includes('outfit');

        const extractPrompt = `You are a professional photography director analyzing a reference photo to create a shot sheet for a DIFFERENT person.
Describe ONLY the elements marked YES below in vivid, concrete, camera-ready detail, and COMPLETELY OMIT everything marked NO:
- Pose, posture, hand placement, head tilt, framing & camera angle: ${wantPose ? 'YES — describe precisely' : 'NO — omit completely'}
- Background location, setting, props, lighting direction & time of day: ${wantBg ? 'YES — describe precisely' : 'NO — omit completely'}
- Photography style, lens look, color grading & composition mood: ${wantStyle ? 'YES — describe precisely' : 'NO — omit completely'}
- Clothing / outfit details: ${wantOutfit ? 'YES — describe the outfit style clearly' : 'NO — STRICTLY DO NOT MENTION ANY CLOTHING, DRESS, SHIRT, OR OUTFIT AT ALL'}

CRITICAL: NEVER describe the reference person's face, gender, age, skin tone, hair, or body type — refer to the subject strictly as "the subject". Return 1 concise paragraph of pure photography direction (no markdown, no bullet points).`;

        const res = await apiRequest<any>('/api/ai/generate', {
            method: 'POST',
            body: JSON.stringify({
                model: 'google/gemini-3.5-flash',
                contents: {
                    parts: [
                        { inlineData: { data: refImg.base64, mimeType: refImg.mimeType } },
                        { text: extractPrompt },
                    ],
                },
            }),
        });
        return extractTextFromAiResponse(res);
    };

    const diagnosePhotoForRetouch = async (
        srcPhoto: ImageAsset,
        opts: {
            presetLabel: string;
            intensityLabel: string;
            changeBg: boolean;
            wantsBokeh: boolean;
            wantsBgCleanup: boolean;
            wantsMakeup: boolean;
            selectedTouches: string[];
            customNote: string;
        }
    ): Promise<string> => {
        try {
            const bgConstraint = opts.changeBg
                ? 'User requested a brand-new background.'
                : !opts.wantsBokeh && !opts.wantsBgCleanup
                  ? 'STRICT BACKGROUND LOCK: Do NOT suggest blurring, bokeh, altering, removing, or changing anything in the background — keep the real background 100% untouched and sharp exactly as shot.'
                  : 'Preserve the exact real background location/objects; apply ONLY the user-requested background touch (bokeh or cleanup).';

            const makeupConstraint = opts.wantsMakeup
                ? 'Apply the requested makeup style tastefully.'
                : 'STRICT NO MAKEUP: Do NOT suggest adding lipstick, blush, eyeliner, or lashes.';

            const userSelectionLine = opts.selectedTouches.length
                ? `User explicitly selected: ${opts.selectedTouches.join(', ')}.`
                : 'User selected no extra touches.';

            const diagPrompt = `You are a master commercial photographer opening this raw photo in Lightroom + Photoshop before editing.
Look closely at THIS specific photo and decide ONLY the exact fixes it genuinely needs to look its best, while strictly leaving everything unselected untouched.

Edit Scope:
- Preset: ${opts.presetLabel} (${opts.intensityLabel} strength)
- ${userSelectionLine}${opts.customNote ? ` Custom note: "${opts.customNote}".` : ''}
- ${bgConstraint}
- ${makeupConstraint}

Write a concise 3-line surgical photographer edit plan (plain sentences, under 90 words total, no markdown):
1. Exposure, White Balance & Contrast: exact shadows, harsh glare, flat exposure, or color cast in THIS photo to balance naturally.
2. Skin & Natural Detail: exact skin tone/melanin richness to protect (never lighten or ash out), oily hotspots or under-eye fatigue to clean while preserving real pores, and natural eyes/lashes/hair/fabric to crisp up.
3. User-Requested Polish & Color: exact color harmony and how to execute the user's selected look/touches cleanly without touching anything unselected.`;

            const res = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    contents: {
                        parts: [
                            { inlineData: { data: srcPhoto.base64, mimeType: srcPhoto.mimeType } },
                            { text: diagPrompt },
                        ],
                    },
                }),
            });
            return extractTextFromAiResponse(res).replace(/\s+/g, ' ').trim().slice(0, 650);
        } catch (err) {
            console.warn('Pre-retouch vision diagnosis skipped:', err);
            return '';
        }
    };

    const auditGeneratedDailyPost = async (
        candidate: ImageAsset,
        subjectRefs: ImageAsset[],
        opts: {
            mode: 'create' | 'retouch';
            requestedHeadline: string;
            requestedOutfit: string;
            sceneSummary: string;
            requestedTouches?: string[];
            wantsGlowingSkin?: boolean;
        }
    ): Promise<{ passed: boolean; fixInstructions: string }> => {
        try {
            const parts: any[] = [];
            const primaryRef = subjectRefs[0];
            // Audit images are downscaled: the raw 12MP upload plus a full-size candidate
            // can time out the request, which previously made the audit silently pass.
            const tinyOptimize = (img: ImageAsset) =>
                optimizeImageForAI(img.base64, img.mimeType)
                    .then((o) => ({ ...img, base64: o.base64, mimeType: o.mimeType }))
                    .catch(() => img);
            if (primaryRef?.base64 && primaryRef?.mimeType) {
                const auditRef = await tinyOptimize(primaryRef);
                parts.push({ text: 'IMAGE A — ORIGINAL REAL PERSON PHOTO (Ground Truth Identity):' });
                parts.push({ inlineData: { data: auditRef.base64, mimeType: auditRef.mimeType } });
            }
            const auditCandidate = await tinyOptimize(candidate);
            parts.push({ text: 'IMAGE B — GENERATED OUTPUT TO AUDIT BEFORE DELIVERY:' });
            parts.push({ inlineData: { data: auditCandidate.base64, mimeType: auditCandidate.mimeType } });

            const touchesList = (opts.requestedTouches || []).filter(Boolean);
            const touchesPromptLine =
                touchesList.length > 0
                    ? `\n- Requested Extra Touches (EVERY ONE MUST BE VISIBLY APPLIED): ${touchesList.join(' | ')}`
                    : '';
            const touchesGateLine =
                touchesList.length > 0
                    ? `\n${opts.mode === 'create' ? 6 : 5}. Requested Extra Touches Compliance (verify EVERY requested touch — ${touchesList.join(', ')} — is clearly and naturally applied in IMAGE B; fail if any requested touch was ignored or missing)`
                    : '';
            const bodyFramingGateLine =
                opts.mode === 'create'
                    ? '\n5. Full-Body Framing Completeness (inspect the bottom and side frame edges: if the subject\'s legs are part of the shot, BOTH feet/shoes must be fully visible inside the frame — FAIL if ankles, shins, knees or feet are chopped off by the frame edge or the legs end abruptly mid-calf; a deliberate clean portrait crop at mid-thigh or waist is acceptable)'
                    : '';

            const auditPrompt = `You are a strict Quality Assurance Photo Editor auditing IMAGE B before it is shown to a real user.
Compare IMAGE B against ${primaryRef ? 'IMAGE A (the real person) and ' : ''}these exact user requirements:
- Mode: ${opts.mode === 'retouch' ? 'Retouch My Photo (MUST preserve exact face, body, pose & expression from IMAGE A)' : 'Create New Shot'}
- Requested Scene/Brief: ${opts.sceneSummary}
- Requested Outfit: ${opts.requestedOutfit}
- Requested Text on Image: ${opts.requestedHeadline ? `"${opts.requestedHeadline}" (must be spelled 100% accurately and NOT cover the face)` : 'STRICTLY ZERO TEXT (must have no stray words, watermarks, or gibberish)'}${touchesPromptLine}

Check these critical integrity gates:
1. Face, Framing & Logo Lock${
                primaryRef
                    ? opts.mode === 'create'
                        ? ' (is the person in IMAGE B unmistakably the same real person as IMAGE A — same face, skin tone, hair, gender and body build? The scene, background, pose, framing and camera angle are EXPECTED to differ from IMAGE A because this is a NEW shot — do NOT fail for that)'
                        : ' (does IMAGE B match IMAGE A 1:1 in face identity, authentic skin tone, head size/camera framing, clothing prints/logos, and same background location without zooming in or swapping background vehicles/objects?)'
                    : ' (natural human anatomy?)'
            }
2. Natural Eyes & Real-Camera Integrity (eyes MUST look 100% natural — FAIL immediately if artificial star sparkles, white starbursts, or glowing marble dots were drawn in the eyes; no warped hands/fingers or distorted features)
3. Outfit & Scene Compliance (follows the requested outfit and scene/location)
4. Text Accuracy (exact spelling & clean placement if requested, OR zero stray text if blank)${opts.mode === 'retouch' ? '\n5. Pro In-Place Retouch Polish (check that oily forehead/nose glare is reduced, skin looks cleaner and more radiant, and lighting/color/soft background blur visibly improved over raw IMAGE A — while strictly preserving 1:1 framing, exact face, exact logos, and natural sparkle-free eyes)' : ''}${bodyFramingGateLine}${touchesGateLine}

Only fail (passed: false) if there is a clear, noticeable defect or a missed requested touch in the gates above.
Return STRICT JSON only (no markdown fences):
{"passed":true,"fixInstructions":""}
or if failed:
{"passed":false,"fixInstructions":"1-2 concise, concrete sentences telling the image generator exactly what to fix"}`;

            parts.push({ text: auditPrompt });

            const res = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    contents: { parts },
                }),
            });
            const raw = extractTextFromAiResponse(res);
            const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
            const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
            const sanitizedJson = (jsonMatch ? jsonMatch[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1');
            const parsed = JSON.parse(sanitizedJson);
            return {
                passed: parsed?.passed !== false,
                fixInstructions: typeof parsed?.fixInstructions === 'string' ? parsed.fixInstructions.trim() : '',
            };
        } catch (err) {
            console.warn('Pre-delivery vision audit skipped:', err);
            return { passed: true, fixInstructions: '' };
        }
    };

    const rankRetouchCandidates = async (
        originalPhoto: ImageAsset,
        candidates: ImageAsset[],
        opts: {
            allowBgChange: boolean;
            wantsBokeh: boolean;
            wantsBgCleanup: boolean;
            sceneSummary: string;
            requestedOutfit: string;
            requestedTouches: string[];
        }
    ): Promise<{
        winnerIndex: number;
        combinedScores: number[];
        verifiedScores: boolean[];
        passed: boolean;
        fixInstructions: string;
    }> => {
        if (candidates.length === 0) {
            return { winnerIndex: 0, combinedScores: [], verifiedScores: [], passed: true, fixInstructions: '' };
        }

        const metricsPromise = apiRequest<{
            available?: boolean;
            results?: Array<{
                index: number;
                objectiveScore: number;
                alignmentScore: number;
                aspectDelta: number;
                toneShift: number;
                passedGate: boolean;
            }>;
        }>('/api/ai/verify-retouch', {
            method: 'POST',
            body: JSON.stringify({
                originalDataUrl: originalPhoto.url,
                candidates: candidates.map((c) => c.url),
                allowBgChange: opts.allowBgChange,
            }),
        }).catch(() => ({ available: false, results: [] }));

        const visionPromise = (async () => {
            try {
                const origTiny = await optimizeImage(originalPhoto.base64, originalPhoto.mimeType, {
                    maxWidth: 768,
                    maxHeight: 768,
                    quality: 0.85,
                    maxSizeKB: 350,
                    format: 'image/jpeg',
                });
                const candTinies = await Promise.all(
                    candidates.map((c) =>
                        optimizeImage(c.base64, c.mimeType, {
                            maxWidth: 768,
                            maxHeight: 768,
                            quality: 0.85,
                            maxSizeKB: 350,
                            format: 'image/jpeg',
                        }).catch(() => ({ base64: c.base64, mimeType: c.mimeType }))
                    )
                );

                const parts: any[] = [
                    { text: 'ORIGINAL PHOTO (Ground Truth Face, Identity & Framing):' },
                    { inlineData: { data: origTiny.base64, mimeType: origTiny.mimeType } },
                ];
                candTinies.forEach((c, idx) => {
                    parts.push({ text: `CANDIDATE ${idx}:` });
                    parts.push({ inlineData: { data: c.base64, mimeType: c.mimeType } });
                });

                const touchesStr = opts.requestedTouches.filter(Boolean).join(', ') || 'Photographer Auto-Pro';
                const strictBgLock = !opts.allowBgChange && !opts.wantsBokeh && !opts.wantsBgCleanup;
                const bgExpectation = opts.allowBgChange
                    ? 'New background requested'
                    : strictBgLock
                      ? 'STRICT 1:1 BACKGROUND LOCK — real background MUST remain 100% identical, un-blurred, and un-edited'
                      : 'In-place background (only requested bokeh or cleanup allowed)';
                parts.push({
                    text: `Compare ${candidates.length} retouched candidate(s) against ORIGINAL PHOTO.
Brief: ${opts.sceneSummary} | Outfit: ${opts.requestedOutfit} | Look & Touches: ${touchesStr} | Background rule: ${bgExpectation}.

Score each candidate strictly (0-100):
- identityScore: 100 = identical bone structure, eye shape, skin tone, hair & clothing logos (${opts.allowBgChange ? 'exact person fidelity' : 'zero zoom/crop/background swap'}).
- qualityScore: 100 = clean glare/blemish removal with natural pores, balanced photographer exposure/color, zero waxy plastic look, all requested touches applied, and zero unrequested changes.
- hasEyeSparkles: true ONLY if fake stars, starbursts, or marble white dots were painted inside the eyes/pupils.
- backgroundAltered: ${strictBgLock ? 'true if the candidate changed, replaced, removed objects from, or noticeably blurred the real background when strict background lock was active.' : 'false'}

Pick the best candidate as winnerIndex (0${candidates.length > 1 ? ` or ${candidates.length - 1}` : ''}).
If ALL candidates have serious defects, altered the background unexpectedly, or missed requested edits, write concise fixInstructions; otherwise "".
Return STRICT JSON only:
{"winnerIndex":0,"scores":[{"index":0,"identityScore":90,"qualityScore":90,"hasEyeSparkles":false,"backgroundAltered":false,"defects":""}],"fixInstructions":""}`,
                });

                const res = await apiRequest<any>('/api/ai/generate', {
                    method: 'POST',
                    body: JSON.stringify({
                        model: 'google/gemini-3.5-flash',
                        contents: { parts },
                    }),
                });
                const raw = extractTextFromAiResponse(res);
                const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
                const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
                const sanitized = (jsonMatch ? jsonMatch[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1');
                return JSON.parse(sanitized);
            } catch (err) {
                console.warn('Best-of-2 vision scorer skipped:', err);
                return null;
            }
        })();

        const [metricsRes, visionRes] = await Promise.all([metricsPromise, visionPromise]);
        const verifiedScores = candidates.map((_, idx) => {
            const hasMetric = Boolean(metricsRes?.results?.some((r) => r.index === idx));
            const hasVision =
                Array.isArray(visionRes?.scores) &&
                visionRes.scores.some((s: any, fallbackIdx: number) => Number(s?.index ?? fallbackIdx) === idx);
            return hasMetric || hasVision;
        });
        const combinedScores: number[] = candidates.map((_, idx) => {
            const metric = metricsRes?.results?.find((r) => r.index === idx);
            const vScore = Array.isArray(visionRes?.scores)
                ? visionRes.scores.find((s: any) => s.index === idx) || visionRes.scores[idx]
                : null;

            const objectiveScore = metric ? metric.objectiveScore : 82;
            const identityScore = typeof vScore?.identityScore === 'number' ? vScore.identityScore : 85;
            const qualityScore = typeof vScore?.qualityScore === 'number' ? vScore.qualityScore : 85;
            const visionAvg = identityScore * 0.55 + qualityScore * 0.45;
            let total = Math.round(visionAvg * 0.65 + objectiveScore * 0.35);

            if (vScore?.hasEyeSparkles) total -= 35;
            if (!opts.allowBgChange && !opts.wantsBokeh && !opts.wantsBgCleanup && vScore?.backgroundAltered) {
                total -= 30;
            }
            if (metric && !metric.passedGate) total -= 20;
            return Math.max(0, Math.min(100, total));
        });

        let winnerIndex = 0;
        let bestScore = -1;
        combinedScores.forEach((sc, idx) => {
            if (sc > bestScore) {
                bestScore = sc;
                winnerIndex = idx;
            }
        });

        return {
            winnerIndex,
            combinedScores,
            verifiedScores,
            // Without any verifier data the score is a placeholder: never present it as audited
            // and never trigger a paid retry against an unverified verdict.
            passed: verifiedScores.some(Boolean) ? bestScore >= 72 : true,
            fixInstructions: typeof visionRes?.fixInstructions === 'string' ? visionRes.fixInstructions.trim() : '',
        };
    };

    const handleGenerateDailyPost = async () => {
        if (isGenerating || generatingRef.current) return;
        setEditingLibraryId(null);
        setEditingBackgroundId(null);
        const cleanTopic = topic.trim();
        const cleanHeadline = activeHeadline.trim();
        const useLiveOverlay = liveTextOverlay && cleanHeadline.length > 0;
        // A check rebuild is one tap: single fast candidate, the analysis supplies the direction.
        const useBestOfTwo = createBestOfTwo && !checkBrief;

        if (dailyMode === 'retouch') {
            if (!retouchPhoto) {
                toast.error('Please upload the photo you want to retouch first.');
                return;
            }
            if (retouchStyle === 'change_bg' && !retouchLocation.trim()) {
                toast.error('Pick or type the new location/background you want.');
                return;
            }
        } else if (!cleanTopic && !cleanHeadline && !referencePost && !checkBrief) {
            toast.error('Enter a topic, upload a Reference Design, or click "Suggest Idea" first.');
            return;
        }

        const requiredCredits =
            dailyMode === 'create' && useBestOfTwo
                ? 2 * CREDIT_COSTS.DESIGN_PER_VARIATION
                : CREDIT_COSTS.DESIGN_PER_VARIATION;
        // Latch before the async credit check so a double tap cannot start two runs.
        generatingRef.current = true;
        setIsGenerating(true);
        if (user) {
            const hasCredits = await hasEnoughCredits(user.id, requiredCredits);
            if (!hasCredits) {
                generatingRef.current = false;
                setIsGenerating(false);
                triggerOutOfCreditsModal({
                    requiredCredits,
                    actionLabel: dailyMode === 'retouch' ? 'Retouching Your Photo' : 'Generating a Daily Social Post',
                });
                toast.error(`You need ${requiredCredits} credits to continue.`);
                return;
            }
        }

        setPostCheckScore(null);
        setShowOriginalBefore(false);
        setRetouchCandidates([]);
        setActiveCandidateIdx(0);
        setCandidateScores([]);
        setPhotoFinish(DEFAULT_PHOTO_FINISH);
        scrollToPreview();
        generationStartedAtRef.current = Date.now();
        setGenerationElapsedSec(0);
        setGenerationStep(0);
        const inferredPostTypeId =
            dailyMode !== 'retouch' && !postTypeTouchedRef.current
                ? inferPostTypeId(cleanTopic, nicheText)
                : null;
        if (inferredPostTypeId && inferredPostTypeId !== postTypeId) setPostTypeId(inferredPostTypeId);
        const effectivePostType =
            POST_TYPES.find((p) => p.id === (inferredPostTypeId || postTypeId)) || POST_TYPES[0];
        setGenerationStage(
            dailyMode === 'retouch'
                ? 'Retouching your photo with pro lighting...'
                : referencePost
                  ? 'Analyzing reference shot sheet & creating your photo...'
                  : `Designing your ${selectedTarget.shortLabel} post...`
        );
        try {
            let imagesForGen: ImageAsset[] = [];
            let bodyPrompt = '';
            let captionContext = '';
            let requestedTouchLabels: string[] = [];

            const wantsBgChange = retouchStyle === 'change_bg';
            const wantsBokeh = retouchTouches.includes('creamy_bokeh');
            const wantsBgCleanup = retouchTouches.includes('clean_bg') || retouchTouches.includes('remove_strangers');
            const wantsMakeup =
                retouchPresetId === 'soft_glam' ||
                retouchPresetId === 'vogue_glam' ||
                retouchTouches.includes('soft_makeup') ||
                retouchTouches.includes('glam_makeup');
            const wantsOutfitChange = (preferences.outfitMode || 'keep') !== 'keep';

            if (dailyMode === 'retouch' && retouchPhoto) {
                imagesForGen = [retouchPhoto];
                const loc = retouchLocation.trim();
                const selectedPreset =
                    RETOUCH_PRO_PRESETS.find((p) => p.id === retouchPresetId) || RETOUCH_PRO_PRESETS[0];
                const selectedIntensity =
                    RETOUCH_INTENSITY_OPTIONS.find((opt) => opt.id === retouchIntensity) || RETOUCH_INTENSITY_OPTIONS[1];
                const selectedTouchObjs = RETOUCH_EXTRA_TOUCHES.filter((t) => retouchTouches.includes(t.id));
                const selectedTouchPrompts = selectedTouchObjs.map((t) => t.prompt);
                requestedTouchLabels = [selectedPreset.label, ...selectedTouchObjs.map((t) => t.label)];
                if (retouchCustomNote.trim()) {
                    selectedTouchPrompts.push(retouchCustomNote.trim());
                    requestedTouchLabels.push(retouchCustomNote.trim());
                }

                const doNotTouchLines: string[] = [];
                if (!wantsBgChange && !wantsBokeh && !wantsBgCleanup) {
                    doNotTouchLines.push(
                        'Background: Keep 100% identical and untouched — DO NOT change, replace, remove objects from, or artificially blur the real background.'
                    );
                } else if (!wantsBgChange && wantsBokeh && !wantsBgCleanup) {
                    doNotTouchLines.push(
                        'Background: Keep every real background object identical in place; apply ONLY smooth optical bokeh blur.'
                    );
                } else if (!wantsBgChange && wantsBgCleanup) {
                    doNotTouchLines.push(
                        'Background: Keep the exact same real scene; perform ONLY the requested stranger/clutter cleanup.'
                    );
                }
                if (!wantsMakeup) {
                    doNotTouchLines.push('No Makeup: Do not add lipstick, blush, eyeliner, or fake lashes.');
                }
                if (!wantsOutfitChange) {
                    doNotTouchLines.push('Outfit & Hair: Keep exact clothing, logos, hairstyle, and accessories untouched.');
                }

                // Stage 1: Free Vision Diagnosis (photographer inspecting the photo before editing)
                setGenerationStage('Analyzing lighting, skin & lens details...');
                const visionDiagnosis = await diagnosePhotoForRetouch(retouchPhoto, {
                    presetLabel: selectedPreset.label,
                    intensityLabel: selectedIntensity.label,
                    changeBg: wantsBgChange,
                    wantsBokeh,
                    wantsBgCleanup,
                    wantsMakeup,
                    selectedTouches: selectedTouchObjs.map((t) => t.label),
                    customNote: retouchCustomNote.trim(),
                });
                setGenerationStage(`Applying ${selectedPreset.label.replace(/^[^\w]+/, '')} studio retouch...`);

                const skinFinishMarker = retouchTouches.includes('glowing_skin') ? ' [SKIN_FINISH:GLOW]' : '';
                const extraTouchesBlock =
                    selectedTouchPrompts.length > 0
                        ? `\nRequested Touches: [EXTRA_TOUCHES: ${selectedTouchPrompts.join(' || ')}]`
                        : '';
                const diagnosisBlock = visionDiagnosis
                    ? `\nPhoto Diagnosis Fixes: ${visionDiagnosis}`
                    : '';
                const checkFixesBlock =
                    checkBrief && checkBrief.fixes.length > 0
                        ? `\nQuality-check fixes (MANDATORY): ${checkBrief.fixes.join('; ')}`
                        : '';
                const doNotTouchBlock = doNotTouchLines.length > 0 ? `\nDo Not Touch: ${doNotTouchLines.join(' ')}` : '';
                bodyPrompt = wantsBgChange
                    ? `[RETOUCH_MY_PHOTO] Place this exact recognizable person naturally in a realistic "${loc}" setting.\nLook (${selectedPreset.label}): ${selectedPreset.directive}\n${selectedIntensity.directive}${doNotTouchBlock}${diagnosisBlock}${checkFixesBlock}${extraTouchesBlock}${skinFinishMarker}`
                    : `[RETOUCH_MY_PHOTO] Retouch this photograph in-place like a master photographer — improve lighting, skin clarity, and color while strictly respecting every Do Not Touch rule below.${doNotTouchBlock}\nLook (${selectedPreset.label}): ${selectedPreset.directive}\n${selectedIntensity.directive}${diagnosisBlock}${checkFixesBlock}${extraTouchesBlock}${skinFinishMarker}`;
                captionContext =
                    wantsBgChange
                        ? `Personal social photo at ${loc}`
                        : retouchCustomNote.trim() || cleanTopic || 'Personal everyday photo shared with friends & followers';
                bodyPrompt += buildSeriesDirective(signatureSeries, { mode: 'retouch', hasNewBackground: wantsBgChange });
            } else {
                // A rebuild starts from the check analysis: invent the stronger concept
                // so the user never has to describe the photo themselves.
                let rebuildConcept = '';
                if (checkBrief) {
                    const sourcePhoto = attachedImages[0];
                    if (sourcePhoto?.base64 && sourcePhoto?.mimeType) {
                        try {
                            setGenerationStage('Inventing a scroll-stopping concept from your check...');
                            const invented = await inventRebuildConcept(sourcePhoto, checkBrief);
                            rebuildConcept = invented.concept;
                            if (rebuildConcept && !cleanTopic) {
                                setTopic(rebuildConcept);
                                setSeededFromToday(true);
                            }
                        } catch (conceptErr) {
                            console.warn('Rebuild concept invention skipped:', conceptErr);
                        }
                    }
                    if (!rebuildConcept) rebuildConcept = checkBrief.captionTip;
                }
                const sceneTopic = cleanTopic || rebuildConcept || cleanHeadline;

                // Auto-attach any saved character mentioned by name in topic/headline
                const combinedText = `${cleanTopic} ${cleanHeadline}`;
                // Name-based auto-attach is only a convenience for users who never made
                // a choice. Once chips or uploads were touched, that explicit choice wins —
                // otherwise a name left in an old idea silently re-adds the other person.
                const autoMatched: ImageAsset[] = [];
                if (!participantsTouchedRef.current) {
                    for (const char of savedCharacters) {
                        if (attachedImages.some((img) => img.characterId === char.id)) continue;
                        const escaped = char.name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        if (escaped && new RegExp(`\\b${escaped}\\b`, 'i').test(combinedText)) {
                            autoMatched.push(...char.photos);
                        }
                    }
                }
                imagesForGen = [...attachedImages, ...autoMatched];
                // Auto-include saved products mentioned by name in topic/headline, plus any the user attached
                const chosenProducts: SavedProductRef[] = allProducts.filter((product) => {
                    if (attachedProductIds.includes(product.id)) return true;
                    const escaped = product.name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    return Boolean(escaped) && new RegExp(`\\b${escaped}\\b`, 'i').test(combinedText);
                });
                imagesForGen = [
                    ...imagesForGen,
                    ...chosenProducts
                        .map((p) => p.photo)
                        .filter((img): img is ImageAsset => Boolean(img)),
                ];
                let extractedShotSheet = '';
                if (referencePost) {
                    try {
                        extractedShotSheet = await extractReferenceShotSheet(referencePost, refCopyElements);
                    } catch (err) {
                        console.warn('Reference shot-sheet extraction skipped:', err);
                    }
                }
                const outfitGuard =
                    referencePost && !refCopyElements.includes('outfit') && (preferences.outfitMode || 'keep') === 'keep'
                        ? ' Keep the Primary Subject in their OWN clothing from their character reference photos.'
                        : '';
                const selectedCreateTouchObjs = RETOUCH_EXTRA_TOUCHES.filter((t) => createTouches.includes(t.id));
                requestedTouchLabels = selectedCreateTouchObjs.map((t) => t.label);
                const createTouchDirective =
                    selectedCreateTouchObjs.length > 0
                        ? ` CAMERA VIBE & STYLE TOUCHES (MANDATORY — VISIBLY APPLY EVERY ONE): ${selectedCreateTouchObjs.map((t) => t.prompt).join('; ')}.${createTouches.includes('glowing_skin') ? ' [SKIN_FINISH:GLOW]' : ''}`
                        : '';
                const nicheForPrompt = nicheText.trim() || activeProfileNiche.trim();
                const hasExplicitScene = Boolean(sceneTopic && sceneTopic.trim().length > 10);
                const playbookPhotoLine = buildPlaybookPhotoLine(activePlaybook, hasExplicitScene);
                const vibeLine =
                    brandVibeTags.length > 0
                        ? `Personal Aesthetic / Vibe: ${brandVibeTags.join(', ')}. `
                        : '';
                const locationLine =
                    brandLocation.trim()
                        ? `Creator's Area / Climate context: ${brandLocation.trim()} (keep natural light, wardrobe, and street/indoor vibe plausible for this area without forcing tourist landmarks). `
                        : '';
                const personImages = imagesForGen.filter((img) => !img.productId);
                const hasPersonReference = personImages.length > 0;
                const attachedPersonNames = Array.from(
                    new Set(
                        personImages
                            .filter((img) => img.characterName?.trim())
                            .map((img) => img.characterName!.trim())
                    )
                );
                const uploadedExtraCount = personImages.filter((img) => !img.characterId).length;
                const totalParticipantCount = attachedPersonNames.length + uploadedExtraCount;
                const participantLock = hasPersonReference
                    ? attachedPersonNames.length > 0 && uploadedExtraCount > 0
                        ? `MANDATORY MULTI-SUBJECT CAST (${totalParticipantCount} PEOPLE TOGETHER): Feature BOTH ${attachedPersonNames.join(' and ')} AND the ${uploadedExtraCount === 1 ? 'person shown in the additional uploaded photo' : `${uploadedExtraCount} people shown in the additional uploaded photos`} TOGETHER in this scene — every attached person MUST clearly appear in the final photograph with 100% faithful face, hair, skin tone, and natural build (never omit or drop the uploaded photo's subject, and never blend their faces). Treat all reference photos strictly as identity — build the new location from the scene.`
                        : uploadedExtraCount > 0
                          ? `ONLY the ${uploadedExtraCount === 1 ? 'exact person shown in the attached uploaded photo' : `${uploadedExtraCount} exact people shown in the attached uploaded photos`} may appear in the final image — reproduce their exact real face, hair, skin tone, and natural build with 100% fidelity, and never add, replace, or duplicate any other person. Treat the uploaded photo strictly as identity: never recreate their old room or background — build the new location from the scene.`
                          : `ONLY the attached participant${attachedPersonNames.length === 1 ? '' : 's'}${
                                attachedPersonNames.length > 0 ? ` (${attachedPersonNames.join(', ')})` : ''
                            } may appear in the final image — never add, replace, or duplicate any other person, even if the scene text mentions someone else. Treat the reference photos strictly as identity: never recreate their room, bed, mirror framing or background — build the new location from the scene.`
                    : 'No real person is attached: if the scene shows a person, cast ONE realistic, anonymous everyday person who fits this niche and the scene — never a celebrity or anyone recognizable — and do NOT render any names, handles or watermarks on the image.';
                const multiSubjectDirection =
                    totalParticipantCount >= 2
                        ? ` MULTI-SUBJECT GENDER & CHEMISTRY DIRECTION (${totalParticipantCount} PEOPLE): Inspect every attached person's gender and build — compose all ${totalParticipantCount} people together with authentic, gender-appropriate editorial chemistry and spacing (Man+Woman: sleek complementary styling & magnetic duo energy; Woman+Woman: chic coordinated editorial best-friend/co-model presence; Man+Man: sharp brotherhood/menswear editorial stance with confident independent spacing, never awkward romantic posing; 3+: staggered editorial framing where every face is unobstructed, well-lit, and tack-sharp).`
                        : '';
                bodyPrompt = `DAILY SOCIAL POST FOR ${selectedTarget.label}. ${nicheForPrompt ? `${contentMode === 'business' ? 'Business Profile / Niche' : 'Creator Niche / Identity'}: ${nicheForPrompt}. ` : ''}${vibeLine}${locationLine}${playbookPhotoLine ? `${playbookPhotoLine} ` : ''}${
                    hasExplicitScene
                        ? `PRIMARY SCENE (SINGLE SOURCE OF TRUTH — STAGE THIS EXACT SCENE): ${sceneTopic}. Style finish: ${effectivePostType.label}. `
                        : `Post Vibe: ${effectivePostType.label}. Visual direction: ${effectivePostType.visualGuidance} `
                }SCROLL-STOPPING PHOTO CRAFT: Frame for instant mobile thumb-stop — strong subject-background separation, crisp dimensional lighting contrast, magnetic natural expression or candid mid-motion energy, razor-sharp focus on the eyes/focal point, zero flat or stiff stock-photo posing.${multiSubjectDirection} ${
                    extractedShotSheet
                        ? `EXACT PHOTOGRAPHY SHOT SHEET TO FOLLOW: ${extractedShotSheet}${outfitGuard} `
                        : ''
                }${!hasExplicitScene ? `Topic & scene: ${sceneTopic || 'Create a brand-new real-camera photograph of the Primary Subject following the shot sheet above'}.` : ''}${createTouchDirective} ${participantLock} ${
                    useLiveOverlay
                        ? `Do NOT render any text, letters, or typography on the image — generate a clean, text-free photograph with calm, uncluttered negative space in the ${overlayPosition} area for a crisp headline overlay.`
                        : cleanHeadline
                          ? `Render ONLY this clean, readable headline on the graphic: "${cleanHeadline}".`
                          : 'Do NOT render any text overlay on the image — make it a clean, authentic, photo-only social post.'
                }`;
                if (chosenProducts.length > 0) {
                    const productList = chosenProducts
                        .map((p) => {
                            const bits = [
                                p.price?.trim() ? `listed price ${p.price.trim()}` : '',
                                p.description?.trim() ? `details: ${p.description.trim()}` : '',
                            ]
                                .filter(Boolean)
                                .join(', ');
                            return `"${p.name}"${bits ? ` (${bits})` : ''}`;
                        })
                        .join('; ');
                    bodyPrompt += ` PRODUCTS TO FEATURE (REAL MERCHANDISE — MANDATORY): ${productList}. Feature ${
                        chosenProducts.length > 1 ? 'these exact products' : 'this exact product'
                    } physically present in the scene (in-hand, on a surface, or as a styled hero shot) with the real label, packaging, colors and branding clearly visible — never a generic lookalike and never invented text, reviews, awards or claims on the packaging. Mention the price only where it fits naturally, never as a parenthetical label.`;
                }
                bodyPrompt += buildSeriesDirective(signatureSeries, {
                    mode: 'create',
                    contentMode: contentMode === 'business' ? 'business' : 'creator',
                });
                if (checkBrief) {
                    const fixes = checkBrief.fixes.length > 0
                        ? checkBrief.fixes.join('; ')
                        : 'stronger subject separation, contrast and color clarity at phone size';
                    bodyPrompt += `\n[PRE-POST CHECK REBUILD — MANDATORY]: The original photo scored ${checkBrief.score}/100.${rebuildConcept ? ` NEW CONCEPT TO STAGE (follow it exactly, do not copy the original framing): "${rebuildConcept}".` : ''} Fix every issue: ${fixes}. Keep what already works: ${checkBrief.strengths.join('; ') || 'the person and the story'}. SHOT DISCIPLINE (MANDATORY): tight waist-up or close-up framing where the person fills 55–70% of the frame; eyes and face tack-sharp with crisp focus; no chopped hands, wrists or limbs; background strangers and clutter removed or completely blurred; bold contrast and rich natural color; clean mobile-safe framing. Target ${PHOTO_CHECK_PASS_MARK}+ on a strict art-director check.${checkBrief.captionTip ? ` The post angle is: "${checkBrief.captionTip}".` : ''}`;
                }
                captionContext = sceneTopic || cleanHeadline || extractedShotSheet.slice(0, 180) || 'Styled social photo';
            }

            const effectiveColors: ColorsState =
                dailyMode === 'create' && useBrandColors
                    ? colors
                    : { primary: '', secondary: '', accent: '', background: '' };
            const effectiveLogo: LogoState = includeLogo
                ? logo
                : { url: null, base64: null, mimeType: null, size: 15, opacity: 100, position: 'top-right' };

            const activeSeriesTemplate = signatureSeries?.enabled
                ? getSeriesTemplate(signatureSeries.template)
                : null;
            const postTextState: TextState = {
                headline: useLiveOverlay ? '' : cleanHeadline,
                headlineFont: activeSeriesTemplate?.headlineFont || 'Montserrat',
                headlineSize: 64,
                headlineWeight: 'bold',
                headlineItalic: false,
                headlineColor: '#ffffff',
                subheadline: '',
                subheadlineFont: 'Inter',
                subheadlineSize: 28,
                subheadlineWeight: 'normal',
                subheadlineItalic: false,
                subheadlineColor: '#f3f4f6',
                body: `${bodyPrompt}${!useLiveOverlay && cleanHeadline ? ` [TEXT_DESIGN_STYLE: ${selectedTextDesignStyle.directive}]` : ''}`,
                author: '',
            };

            const dailyPrefs: PreferencesState = {
                ...preferences,
                variations: 1,
            };

            const sceneHasWardrobe =
                /\b(tank|tank top|t-?shirt|tee|shirt|blazer|jacket|coat|hoodie|sweater|cardigan|trousers|pants|jeans|shorts|dress|skirt|suit|vest|denim|leather|linen|silk|crop top|bodysuit|jumpsuit|tracksuit|activewear|leggings|wearing|dressed in|outfit|wardrobe|pleated|tailored|oversized)\b/i.test(
                    postTextState.body || ''
                );
            const requestedOutfitSummary =
                preferences.outfitMode === 'custom' && preferences.customOutfit?.trim()
                    ? `Custom: ${preferences.customOutfit.trim()}`
                    : preferences.outfitMode === 'ai_auto'
                      ? 'Fresh AI-designed outfit different from reference photo'
                      : dailyMode === 'create' && sceneHasWardrobe
                        ? 'Follow the wardrobe described in the scene brief'
                        : 'Keep outfit from user’s own photo';

            const wantsGlowingSkinPass =
                (dailyMode === 'retouch' && retouchTouches.includes('glowing_skin')) ||
                (dailyMode === 'create' && createTouches.includes('glowing_skin'));

            let finalImage: ImageAsset;
            let captionPromise: Promise<void> | null = null;
            let finalCheckScore: number | null = null;
            let finalCheckResult: PhotoCheckResult | null = null;

            // Score the finished image — the exact bytes saved and downloaded — so a
            // re-upload of the rebuilt file returns the same cached verdict.
            const blobToBase64 = (blob: Blob) =>
                new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
                    reader.onerror = () => reject(reader.error);
                    reader.readAsDataURL(blob);
                });
            const runDeliveryCheck = async (img: ImageAsset) => {
                const finishedUrl = await renderFinishedImageDataUrl(img.url, DEFAULT_PHOTO_FINISH).catch(
                    () => img.url
                );
                let base64 = img.base64;
                let mimeType = img.mimeType;
                if (finishedUrl.startsWith('data:')) {
                    const comma = finishedUrl.indexOf(',');
                    const semi = finishedUrl.indexOf(';');
                    base64 = finishedUrl.slice(comma + 1);
                    mimeType = finishedUrl.slice(5, semi) || 'image/png';
                } else if (/^https?:/i.test(finishedUrl)) {
                    try {
                        const fetched = await fetch(finishedUrl);
                        if (fetched.ok) {
                            const blob = await fetched.blob();
                            const fetchedBase64 = await blobToBase64(blob);
                            if (fetchedBase64) {
                                base64 = fetchedBase64;
                                mimeType = blob.type || mimeType;
                            }
                        }
                    } catch {
                        // Fall back to the in-memory bytes.
                    }
                }
                if (!base64 || !mimeType) {
                    return runPhotoCheck(img, checkBrief?.context || '');
                }
                return runPhotoCheck({ base64, mimeType }, checkBrief?.context || '');
            };

            if (dailyMode === 'retouch' && retouchPhoto) {
                setGenerationStage('Retouching your photo and picking the sharpest result...');
                // fal handles concurrent edits, so best-of-2 retouch runs in parallel (half the wait).
                // Retouch is billed as one variation, so a single successful candidate is still fair.
                const settled = await Promise.allSettled([
                    generateDesign(
                        ai,
                        imagesForGen,
                        effectiveLogo,
                        effectiveColors,
                        dailyPrefs,
                        'daily_post',
                        null,
                        '',
                        postTextState,
                        'improve',
                        null,
                        selectedTarget.aspectRatio
                    ),
                    generateDesign(
                        ai,
                        imagesForGen,
                        effectiveLogo,
                        effectiveColors,
                        dailyPrefs,
                        'daily_post',
                        null,
                        '',
                        postTextState,
                        'improve',
                        null,
                        selectedTarget.aspectRatio
                    ),
                ]);

                const validCandidates: ImageAsset[] = [];
                settled.forEach((outcome, idx) => {
                    if (outcome.status === 'fulfilled') {
                        const img = outcome.value?.[0]?.image;
                        if (img?.url) {
                            validCandidates.push({
                                ...img,
                                id: `${img.id || 'retouch'}_c${idx}_${Date.now()}`,
                            });
                        }
                    }
                });

                if (validCandidates.length === 0) {
                    const firstRejected = settled.find((s) => s.status === 'rejected') as
                        | PromiseRejectedResult
                        | undefined;
                    throw new Error(firstRejected?.reason?.message || 'No retouched image was returned. Please try again.');
                }

                setGenerationStep(1);
                setGenerationStage('Scoring face identity, framing & studio polish...');
                const ranked = await rankRetouchCandidates(retouchPhoto, validCandidates, {
                    allowBgChange: wantsBgChange,
                    wantsBokeh,
                    wantsBgCleanup,
                    sceneSummary: captionContext,
                    requestedOutfit: requestedOutfitSummary,
                    requestedTouches: requestedTouchLabels,
                });

                let winnerIndex = ranked.winnerIndex;
                let scoresList = [...ranked.combinedScores];
                let winner = validCandidates[winnerIndex];

                // Targeted retry only if BOTH candidates fail quality/identity gates
                if (!ranked.passed && ranked.fixInstructions) {
                    setGenerationStage('Refining details for stronger face lock & polish...');
                    try {
                        const retryTextState: TextState = {
                            ...postTextState,
                            body: `${postTextState.body}\n[AUDIT FIX]: ${ranked.fixInstructions}`,
                        };
                        const retryResults = await generateDesign(
                            ai,
                            imagesForGen,
                            effectiveLogo,
                            effectiveColors,
                            dailyPrefs,
                            'daily_post',
                            null,
                            '',
                            retryTextState,
                            'improve',
                            null,
                            selectedTarget.aspectRatio
                        );
                        const retryImg = retryResults?.[0]?.image;
                        if (retryImg?.url) {
                            const retryCheck = await apiRequest<{
                                available?: boolean;
                                results?: Array<{ index: number; objectiveScore: number }>;
                            }>('/api/ai/verify-retouch', {
                                method: 'POST',
                                body: JSON.stringify({
                                    originalDataUrl: retouchPhoto.url,
                                    candidates: [winner.url, retryImg.url],
                                    allowBgChange: retouchStyle === 'change_bg',
                                }),
                            }).catch(() => ({ available: false, results: [] }));
                            const curObj = retryCheck?.results?.find((r) => r.index === 0)?.objectiveScore ?? 0;
                            const retryObj = retryCheck?.results?.find((r) => r.index === 1)?.objectiveScore ?? 0;
                            // Only swap in the retry when it was actually measured; an unavailable
                            // verifier must not let an unaudited image replace the ranked winner.
                            if (retryCheck?.available && retryObj >= curObj - 3) {
                                ranked.verifiedScores[winnerIndex] = true;
                                winner = { ...retryImg, id: `retouch_fix_${Date.now()}` };
                                validCandidates[winnerIndex] = winner;
                                scoresList[winnerIndex] = Math.max(scoresList[winnerIndex] || 75, retryObj);
                            }
                        }
                    } catch (retryErr) {
                        console.warn('Retouch audit auto-retry skipped, keeping best candidate:', retryErr);
                    }
                }

                if (checkBrief) {
                    try {
                        setGenerationStage('Checking your retouch against the quality bar...');
                        const retouchCheck = await runDeliveryCheck(winner);
                        finalCheckResult = retouchCheck;
                        finalCheckScore = retouchCheck.score;
                    } catch (checkErr) {
                        console.warn('Retouch quality re-check skipped:', checkErr);
                    }
                }

                finalImage = winner;
                captionPromise = generateSocialCaption(captionContext, cleanHeadline, finalImage).catch(() => {});
                setRetouchCandidates(validCandidates);
                setActiveCandidateIdx(winnerIndex);
                setCandidateScores(scoresList);
                setCandidateScoresVerified(ranked.verifiedScores);
            } else {
                const candidateCalls = useBestOfTwo ? [0, 1] : [0];
                const createSettled = await Promise.allSettled(
                    candidateCalls.map(() =>
                        generateDesign(
                            ai,
                            imagesForGen,
                            effectiveLogo,
                            effectiveColors,
                            dailyPrefs,
                            'daily_post',
                            null,
                            '',
                            postTextState,
                            'improve',
                            null,
                            selectedTarget.aspectRatio
                        )
                    )
                );

                const createCandidates: ImageAsset[] = [];
                createSettled.forEach((outcome, idx) => {
                    if (outcome.status === 'fulfilled') {
                        const img = outcome.value?.[0]?.image;
                        if (img?.url) {
                            createCandidates.push({
                                ...img,
                                id: `${img.id || 'create'}_c${idx}_${Date.now()}`,
                            });
                        }
                    }
                });

                if (createCandidates.length === 0) {
                    const firstRejected = createSettled.find((s) => s.status === 'rejected') as
                        | PromiseRejectedResult
                        | undefined;
                    throw new Error(firstRejected?.reason?.message || 'No image was returned. Please try again.');
                }

                finalImage = createCandidates[0];
                captionPromise = generateSocialCaption(captionContext, cleanHeadline, finalImage).catch(() => {});
                setGenerationStep(1);
                if (checkBrief) {
                    // Rebuilds are re-scored with the exact Pre-Post Check rubric and the
                    // same context a re-upload would use, so the promised score is honest.
                    setGenerationStage('Checking the rebuild against the quality bar...');
                    try {
                        let bestCheck = await runDeliveryCheck(finalImage);
                        finalCheckResult = bestCheck;
                        finalCheckScore = bestCheck.score;
                        for (let attempt = 0; attempt < 2 && bestCheck.score < PHOTO_CHECK_PASS_MARK; attempt++) {
                            const fixList =
                                bestCheck.fixes.join('; ') ||
                                'increase contrast, color richness and subject clarity at phone size';
                            setGenerationStage(
                                attempt === 0
                                    ? 'Applying the last quality fixes...'
                                    : 'Polishing the final details...'
                            );
                            const retryTextState: TextState = {
                                ...postTextState,
                                body: `${postTextState.body}\n\n[MANDATORY QUALITY FIXES FROM THE CHECK — CORRECT ALL]: ${fixList}\n[SHOT DISCIPLINE — MANDATORY]: tighten the crop so the person fills most of the frame (waist-up or closer); make the eyes and face tack-sharp; remove any clipped hands/wrists; delete or fully blur background strangers and clutter; boost figure-ground contrast and color richness.`,
                            };
                            const retryResults = await generateDesign(
                                ai,
                                imagesForGen,
                                effectiveLogo,
                                effectiveColors,
                                dailyPrefs,
                                'daily_post',
                                null,
                                '',
                                retryTextState,
                                'improve',
                                null,
                                selectedTarget.aspectRatio
                            );
                            const retryImage = retryResults?.[0]?.image;
                            if (!retryImage?.url) break;
                            const nextCheck = await runDeliveryCheck(retryImage).catch(() => null);
                            if (!nextCheck || nextCheck.score <= bestCheck.score) break;
                            finalImage = retryImage;
                            createCandidates[0] = retryImage;
                            bestCheck = nextCheck;
                            finalCheckResult = nextCheck;
                            finalCheckScore = nextCheck.score;
                        }
                    } catch (checkErr) {
                        console.warn('Rebuild quality re-check skipped:', checkErr);
                    }
                } else {
                    // Deliver the single generated image directly without running a hidden
                    // 2nd image retry or extra vision audit calls (keeps cost to 1 image & wait ~35s).
                    setGenerationStage('Finalizing your post...');
                }

                if (createCandidates.length > 1) {
                    setRetouchCandidates(createCandidates);
                    setActiveCandidateIdx(0);
                }
            }

            setGeneratedImage(finalImage);
            scrollToPreview();
            setGenerationStage('Writing caption matched to your finished photo...');
            setGenerationStep(2);
            if (captionPromise) {
                await captionPromise;
            } else {
                await generateSocialCaption(captionContext, cleanHeadline, finalImage).catch(() => {});
            }

            if (user) {
                const actionTitle =
                    dailyMode === 'retouch'
                        ? `Photo Retouch (${selectedTarget.shortLabel})`
                        : `Daily Post (${selectedTarget.shortLabel})`;
                const deducted = await deductCredits(user.id, actionTitle, requiredCredits, {
                    platform: 'daily_post',
                    mode: dailyMode,
                    socialTarget: selectedTarget.id,
                    aspectRatio: selectedTarget.aspectRatio,
                });
                await refreshCredits();
                if (!deducted) {
                    toast.warn('Your image is ready, but the credit deduction did not go through. Check your Credits balance.');
                }
                const finishedBg = await renderFinishedImageDataUrl(
                    finalImage.url,
                    DEFAULT_PHOTO_FINISH
                ).catch(() => finalImage.url);
                let savedUrl = finishedBg;
                let autoEditState: Record<string, any> | undefined;
                if (useLiveOverlay) {
                    savedUrl = await renderCarouselSlideWithOverlay(finishedBg, {
                        headline: cleanHeadline,
                        subtext: '',
                        templateId: overlayTemplateId,
                        aspectRatio: selectedTarget.aspectRatio as CarouselAspectRatio,
                        slideNumber: 1,
                        totalSlides: 1,
                        creatorHandle: '',
                        showSwipeCue: false,
                        textPosition: overlayPosition,
                        fontScale: overlayFontScale,
                        preserveSourceAspect: dailyMode === 'retouch',
                    }).catch(() => finishedBg);
                    const bgSaved = await saveImageToLibrary({
                        dataUrl: finishedBg,
                        type: 'carousel_bg',
                        platform: 'daily_post_bg',
                        title: `BG · ${cleanHeadline}`.slice(0, 80),
                        aspectRatio: selectedTarget.aspectRatio,
                    });
                    if (bgSaved) autoEditState = buildDailyEditState(bgSaved.id);
                }
                const autoSaved = await saveImageToLibrary({
                    dataUrl: savedUrl,
                    type: 'thumbnail',
                    platform: 'daily_post',
                    title: cleanHeadline || captionContext.slice(0, 60) || actionTitle,
                    aspectRatio: selectedTarget.aspectRatio,
                    editState: autoEditState || null,
                }).catch(() => null);
                if (autoSaved) {
                    setEditingLibraryId(autoSaved.id);
                    if (autoEditState?.backgroundId) setEditingBackgroundId(autoEditState.backgroundId);                    if (checkBrief && finalCheckResult) {
                        // Pin the exactly-saved file to the verdict just shown so a
                        // re-upload of this rebuilt photo repeats it instead of
                        // resampling the scoring model.
                        try {
                            const token = getAuthToken();
                            const savedRes = await fetch(`${getApiBaseUrl()}/api/library/file/${autoSaved.id}`, {
                                headers: token ? { Authorization: `Bearer ${token}` } : undefined,
                            });
                            if (savedRes.ok) {
                                const savedBlob = await savedRes.blob();
                                const savedBase64 = await blobToBase64(savedBlob);
                                if (savedBase64) {
                                    // The check sheet optimizes uploads before scoring, so pin
                                    // the verdict to that same optimized encoding. Re-uploading
                                    // the saved file then hits the cache exactly (0 bits).
                                    const savedMime = savedBlob.type || 'image/png';
                                    const optimized = await optimizeImageForAI(savedBase64, savedMime).catch(() => null);
                                    await rememberPhotoCheck(
                                        optimized
                                            ? { base64: optimized.base64, mimeType: optimized.mimeType }
                                            : { base64: savedBase64, mimeType: savedMime },
                                        checkBrief.context,
                                        finalCheckResult
                                    );
                                }
                            }
                        } catch {
                            // The next check simply re-scores.
                        }
                    }
                } else {
                    toast.warn('Generated, but saving to My Library failed. Use Download to keep this image.');
                }
            }

            // The rebuild brief is one-shot: keeping it would pin every later post in this
            // session to the old photo's fixes, disable best-of-2, and inject stale advice.
            setCheckBrief(null);

            setPostCheckScore(finalCheckScore);
            toast.success(
                finalCheckScore !== null
                    ? finalCheckScore >= PHOTO_CHECK_PASS_MARK
                        ? `Quality check passed — ${finalCheckScore}/100. Ready to post!`
                        : finalCheckScore >= 70
                          ? `Rebuilt with your fixes — now ${finalCheckScore}/100 and very close to green.`
                          : `Rebuilt with your fixes — now ${finalCheckScore}/100. Tap Generate to push it further.`
                    : dailyMode === 'retouch'
                      ? 'Photo retouched & quality-checked! Compare Before/After or download.'
                      : 'Daily Post verified & ready! Download the image & copy your caption.'
            );
        } catch (err: any) {
            toast.error(err?.message || 'Failed to generate Daily Post.');
        } finally {
            generatingRef.current = false;
            setIsGenerating(false);
            setGenerationStage('');
            setGenerationStep(0);
            setGenerationElapsedSec(0);
            generationStartedAtRef.current = 0;
        }
    };
    generateStarterRef.current = () => {
        void handleGenerateDailyPost();
    };

    // Auto-start the rebuild promised by Pre-Post Check's "Rebuild this photo"
    useEffect(() => {
        if (!autoGenerateAfterSeedRef.current || !isBrandKitReady) return;
        if (isGenerating) {
            autoGenerateAfterSeedRef.current = false;
            return;
        }
        const readyToGenerate =
            dailyMode === 'retouch'
                ? Boolean(retouchPhoto)
                : Boolean(topic.trim() || headlineOnImage.trim() || checkBrief);
        if (!readyToGenerate) {
            autoGenerateAfterSeedRef.current = false;
            return;
        }
        autoGenerateAfterSeedRef.current = false;
        window.setTimeout(() => {
            if (aliveRef.current) generateStarterRef.current();
        }, 700);
    }, [isBrandKitReady, dailyMode, topic, headlineOnImage, retouchPhoto, isGenerating, checkBrief]);

    const handleRegenerateCaption = async () => {
        if (isRegeneratingCaption) return;
        const captionCtx =
            dailyMode === 'retouch'
                ? retouchStyle === 'change_bg' && retouchLocation.trim()
                    ? `Personal social photo at ${retouchLocation.trim()}`
                    : topic.trim() || 'Personal everyday photo shared with friends & followers'
                : topic.trim() || headlineOnImage.trim() || (generatedImage ? 'Styled social photo' : '');
        if (!captionCtx) return;
        setIsRegeneratingCaption(true);
        try {
            await generateSocialCaption(captionCtx, activeHeadline.trim(), generatedImage);
            toast.success('Fresh caption ready!');
        } catch {
            toast.error('Could not refresh caption.');
        } finally {
            setIsRegeneratingCaption(false);
        }
    };

    const handleCopyCaption = async () => {
        const fullText = [caption.trim(), hashtags.join(' ')].filter(Boolean).join('\n\n');
        if (!fullText) return;
        try {
            await navigator.clipboard.writeText(fullText);
            toast.success('Caption & hashtags copied!');
        } catch {
            toast.error('Could not copy to clipboard.');
        }
    };

    const handleConfirmMagicEdit = async (originalImg: ImageAsset, prompt: string, mask: ImageAsset | null) => {
        if (isEditing || magicEditRef.current) return;
        magicEditRef.current = true;
        if (user) {
            const hasCredits = await hasEnoughCredits(user.id, CREDIT_COSTS.AI_EDIT);
            if (!hasCredits) {
                magicEditRef.current = false;
                triggerOutOfCreditsModal({ requiredCredits: CREDIT_COSTS.AI_EDIT, actionLabel: 'AI Photo Edit' });
                toast.error(`Insufficient credits. AI Edit requires ${CREDIT_COSTS.AI_EDIT} credits.`);
                return;
            }
        }
        setShowMagicEditModal(false);
        setShowOriginalBefore(false);
        setIsEditing(true);
        try {
            const edited = await editImage(ai, originalImg, prompt, mask);
            if (user) {
                await deductCredits(user.id, 'Daily Post AI Edit', CREDIT_COSTS.AI_EDIT, { feature: 'daily_post_edit' });
                await refreshCredits();
                const savedUrl = await buildExportDataUrl(edited.url).catch(() => edited.url);
                const savedItem = await saveImageToLibrary({
                    dataUrl: savedUrl,
                    type: 'thumbnail',
                    platform: 'daily_post',
                    title: `${activeHeadline.trim() || 'Daily Post'} (Edited)`,
                    aspectRatio: selectedTarget.aspectRatio,
                    replaceId: editingLibraryId || undefined,
                }).catch(() => null);
                if (savedItem) setEditingLibraryId(savedItem.id);
            }
            setGeneratedImage(edited);
            setRetouchCandidates((prev) => prev.map((c, i) => (i === activeCandidateIdx ? edited : c)));
            toast.success('Photo edited successfully!');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to edit photo.');
        } finally {
            magicEditRef.current = false;
            setIsEditing(false);
        }
    };

    const handleUpscaleDailyPost = async () => {
        if (!generatedImage || isUpscaling || isEditing || upscaleRef.current) return;
        upscaleRef.current = true;
        if (user) {
            const hasCredits = await hasEnoughCredits(user.id, CREDIT_COSTS.AI_UPSCALE);
            if (!hasCredits) {
                upscaleRef.current = false;
                triggerOutOfCreditsModal({ requiredCredits: CREDIT_COSTS.AI_UPSCALE, actionLabel: 'AI Photo Upscale' });
                toast.error(`Insufficient credits. Upscaling requires ${CREDIT_COSTS.AI_UPSCALE} credits.`);
                return;
            }
        }
        setShowOriginalBefore(false);
        setIsUpscaling(true);
        try {
            const upscaled = await upscaleImage(ai, generatedImage);
            if (user) {
                await deductCredits(user.id, 'Daily Post Upscale', CREDIT_COSTS.AI_UPSCALE, { feature: 'daily_post_upscale' });
                await refreshCredits();
                const savedUrl = await buildExportDataUrl(upscaled.url).catch(() => upscaled.url);
                const savedItem = await saveImageToLibrary({
                    dataUrl: savedUrl,
                    type: 'thumbnail',
                    platform: 'daily_post',
                    title: `${activeHeadline.trim() || 'Daily Post'} (Upscaled HD)`,
                    aspectRatio: selectedTarget.aspectRatio,
                    replaceId: editingLibraryId || undefined,
                }).catch(() => null);
                if (savedItem) setEditingLibraryId(savedItem.id);
            }
            setGeneratedImage(upscaled);
            setRetouchCandidates((prev) => prev.map((c, i) => (i === activeCandidateIdx ? upscaled : c)));
            toast.success('Photo upscaled to crisp HD!');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to upscale photo.');
        } finally {
            upscaleRef.current = false;
            setIsUpscaling(false);
        }
    };

    const overlayTemplateId = mapDailyStyleToOverlayTemplate(textDesignStyleId, signatureSeries);

    const buildDailyEditState = (backgroundId: string) => ({
        kind: 'daily_post',
        version: 1,
        backgroundId,
        mode: dailyMode,
        headline: activeHeadline.trim(),
        templateStyleId: textDesignStyleId,
        position: overlayPosition,
        fontScale: overlayFontScale,
        aspectRatio: selectedTarget.aspectRatio,
        targetId: selectedTarget.id,
        caption,
        hashtags,
        topic,
    });

    const buildExportDataUrl = async (baseUrl: string, finishOverride?: PhotoFinishState): Promise<string> => {
        const finished = await renderFinishedImageDataUrl(baseUrl, finishOverride ?? photoFinish);
        if (liveTextOverlay && activeHeadline.trim()) {
            return renderCarouselSlideWithOverlay(finished, {
                headline: activeHeadline.trim(),
                subtext: '',
                templateId: overlayTemplateId,
                aspectRatio: selectedTarget.aspectRatio as CarouselAspectRatio,
                slideNumber: 1,
                totalSlides: 1,
                creatorHandle: '',
                showSwipeCue: false,
                textPosition: overlayPosition,
                fontScale: overlayFontScale,
                preserveSourceAspect: dailyMode === 'retouch',
            });
        }
        return finished;
    };

    const handleSavePostToLibrary = async () => {
        if (!user || !generatedImageUrl || isSavingLibrary) return;
        setIsSavingLibrary(true);
        try {
            const finishedBg = await renderFinishedImageDataUrl(generatedImageUrl, photoFinish);
            const headline = activeHeadline.trim();
            const useOverlay = liveTextOverlay && headline.length > 0;
            let editState: Record<string, any> | undefined;
            let finalUrl = finishedBg;
            if (useOverlay) {
                finalUrl = await renderCarouselSlideWithOverlay(finishedBg, {
                    headline,
                    subtext: '',
                    templateId: overlayTemplateId,
                    aspectRatio: selectedTarget.aspectRatio as CarouselAspectRatio,
                    slideNumber: 1,
                    totalSlides: 1,
                    creatorHandle: '',
                    showSwipeCue: false,
                    textPosition: overlayPosition,
                    fontScale: overlayFontScale,
                    preserveSourceAspect: dailyMode === 'retouch',
                });
                const bgSaved = await saveImageToLibrary({
                    dataUrl: finishedBg,
                    type: 'carousel_bg',
                    platform: 'daily_post_bg',
                    title: `BG · ${headline}`.slice(0, 80),
                    aspectRatio: selectedTarget.aspectRatio,
                });
                if (bgSaved) editState = buildDailyEditState(bgSaved.id);
            }
            const saved = await saveImageToLibrary({
                dataUrl: finalUrl,
                type: 'thumbnail',
                platform: 'daily_post',
                title: `${headline || topic.trim() || 'Daily Post'}`.slice(0, 80),
                aspectRatio: selectedTarget.aspectRatio,
                editState: editState || null,
                replaceId: editingLibraryId || undefined,
            });
            if (saved) {
                const wasEditing = Boolean(editingLibraryId);
                setEditingLibraryId(saved.id);
                if (editState?.backgroundId) {
                    const previousBg = editingBackgroundId;
                    setEditingBackgroundId(editState.backgroundId);
                    if (previousBg && previousBg !== editState.backgroundId) {
                        deleteLibraryItem(previousBg).catch(() => {});
                    }
                }
                toast.success(
                    wasEditing
                        ? 'Changes saved — your library post is updated!'
                        : 'Finished post saved to My Library!'
                );
            } else {
                toast.error('Could not save post to Library.');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not save post to Library.');
        } finally {
            setIsSavingLibrary(false);
        }
    };

    const handleDownloadImage = async () => {
        if (!generatedImageUrl) return;
        try {
            const finalUrl = await buildExportDataUrl(generatedImageUrl);
            const mode = await exportOrShareImage({
                imageUrl: finalUrl,
                filename: `crevo-daily-post-${selectedTarget.id}-${Date.now()}.png`,
            });
            if (mode === 'saved') {
                notifySavedOnDevice('Saved to Gallery');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not export image.');
        }
    };

    const handleSharePost = async () => {
        if (!generatedImageUrl || isSharingImage) return;
        setIsSharingImage(true);
        try {
            const finalUrl = await buildExportDataUrl(generatedImageUrl);
            const fullCaption = [caption.trim(), hashtags.join(' ')].filter(Boolean).join('\n\n');
            await exportOrShareImage({
                imageUrl: finalUrl,
                filename: `crevo-daily-post-${selectedTarget.id}-${Date.now()}.png`,
                shareText: fullCaption || undefined,
                preferNativeShare: true,
            });
        } catch (err: any) {
            toast.error(err?.message || 'Could not open share sheet.');
        } finally {
            setIsSharingImage(false);
        }
    };

    const nonCharacterUploads = attachedImages.filter((img) => !img.characterId);

    return (
        <div
            className="studio-scroll-pane"
            style={{
                flex: 1,
                overflow: 'auto',
                background: 'linear-gradient(180deg, #faf7ff 0%, #f5f3fa 100%)',
                padding: '14px 12px calc(104px + env(safe-area-inset-bottom, 0px))',
            }}
        >
            <div style={{ maxWidth: '1160px', margin: '0 auto' }}>
                {/* Compact Pro Mobile-First Header */}
                <div style={{ marginBottom: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                    <div style={{ minWidth: 0 }}>
                        <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 900, color: '#111827', lineHeight: 1.2 }}>
                            Daily Post Studio
                        </h1>
                        <p style={{ margin: '2px 0 0', fontSize: '12px', color: '#6b7280' }}>
                            Face-locked visuals, carousels &amp; captions
                        </p>
                    </div>
                    <Link
                        to={brandKitTo}
                        style={{
                            padding: '7px 12px',
                            borderRadius: '10px',
                            border: '1px solid #d8ccf0',
                            background: '#ffffff',
                            color: '#571c86',
                            fontSize: '12px',
                            fontWeight: 700,
                            textDecoration: 'none',
                            whiteSpace: 'nowrap',
                            flexShrink: 0,
                        }}
                    >
                        ⭐ Brand Kit
                    </Link>
                </div>

                {/* Top Mode Switcher: Create | Retouch | Carousel (crisp 1-line segmented control) */}
                <div
                    style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                        gap: '4px',
                        padding: '4px',
                        borderRadius: '13px',
                        background: '#ece6f7',
                        marginBottom: '14px',
                    }}
                >
                    {[
                        { id: 'create', label: '✨ Create' },
                        { id: 'retouch', label: '🪄 Retouch' },
                        { id: 'carousel', label: '🎠 Carousel' },
                    ].map((tab) => {
                        const active = dailyMode === tab.id;
                        return (
                            <button
                                key={tab.id}
                                type="button"
                                onClick={() => setDailyMode(tab.id as any)}
                                style={{
                                    padding: '9px 6px',
                                    borderRadius: '10px',
                                    border: 'none',
                                    background: active ? 'linear-gradient(135deg, #571c86 0%, #7e22ce 100%)' : 'transparent',
                                    color: active ? '#ffffff' : '#4c1d95',
                                    fontSize: '12.5px',
                                    fontWeight: 800,
                                    cursor: 'pointer',
                                    whiteSpace: 'nowrap',
                                    boxShadow: active ? '0 2px 8px rgba(87, 28, 134, 0.22)' : 'none',
                                    transition: 'all 0.15s ease',
                                }}
                            >
                                {tab.label}
                            </button>
                        );
                    })}
                </div>

                {signatureSeries?.enabled && dailyMode !== 'carousel' && (
                    <div
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '8px',
                            flexWrap: 'wrap',
                            padding: '8px 12px',
                            borderRadius: '11px',
                            border: '1px solid #d8ccf0',
                            background: '#faf7ff',
                            marginBottom: '14px',
                        }}
                    >
                        <span style={{ fontSize: '12px', fontWeight: 800, color: '#4c1d95' }}>
                            ✦ Signature Series ·{' '}
                            {signatureSeries.name?.trim() || getSeriesTemplate(signatureSeries.template)?.label || 'On'}
                        </span>
                        <Link
                            to={brandKitTo}
                            style={{ fontSize: '11.5px', fontWeight: 800, color: '#7e22ce', textDecoration: 'none', whiteSpace: 'nowrap' }}
                        >
                            Change ›
                        </Link>
                    </div>
                )}

                {dailyMode === 'carousel' ? (
                    <CarouselBuilder
                        ai={ai}
                        savedCharacters={savedCharacters}
                        logo={logo}
                        colors={colors}
                        preferences={preferences}
                        brandChannelName={brandChannelName}
                        brandNicheBio={nicheText.trim() || activeProfileNiche || brandNicheBio}
                    />
                ) : (
                /* Main 2-column responsive grid (never overflows narrow phones) */
                <div
                    style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))',
                        gap: '16px',
                        alignItems: 'start',
                    }}
                >
                    {/* LEFT: Controls */}
                    <div
                        style={{
                            background: '#ffffff',
                            borderRadius: '16px',
                            border: '1px solid #e4dcf2',
                            padding: '15px',
                            boxShadow: '0 4px 18px rgba(87, 28, 134, 0.05)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '15px',
                        }}
                    >
                        {/* 1. Platform & Size (clean uniform grid) */}
                        <div>
                            <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 800, letterSpacing: '0.04em', textTransform: 'uppercase', color: '#6b7280', marginBottom: '7px' }}>
                                1. Platform &amp; Format
                            </label>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '6px' }}>
                                {SOCIAL_TARGETS.map((t) => {
                                    const active = targetId === t.id;
                                    return (
                                        <button
                                            key={t.id}
                                            type="button"
                                            onClick={() => setTargetId(t.id)}
                                            style={{
                                                padding: '8px 8px',
                                                borderRadius: '10px',
                                                border: active ? '1.5px solid #571c86' : '1px solid #e5e7eb',
                                                background: active ? '#571c86' : '#f9fafb',
                                                color: active ? '#ffffff' : '#374151',
                                                fontSize: '12px',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                                whiteSpace: 'nowrap',
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                textAlign: 'center',
                                            }}
                                        >
                                            {t.shortLabel}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {dailyMode === 'retouch' ? (
                            <>
                                {/* Retouch Step 2: Upload Your Real Photo */}
                                <div>
                                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#374151', marginBottom: '8px' }}>
                                        2. Upload the Photo You Took
                                    </label>
                                    <input
                                        ref={retouchInputRef}
                                        type="file"
                                        accept="image/*,.heic,.heif"
                                        onChange={handleRetouchPhotoUpload}
                                        style={{ display: 'none' }}
                                    />
                                    {retouchPhoto ? (
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px', borderRadius: '12px', background: '#faf7ff', border: '1.5px solid #c4b5fd' }}>
                                            <img
                                                src={retouchPhoto.url}
                                                alt="Original photo to retouch"
                                                style={{ width: '68px', height: '68px', borderRadius: '10px', objectFit: 'cover', display: 'block' }}
                                            />
                                            <div style={{ flex: 1 }}>
                                                <div style={{ fontSize: '13px', fontWeight: 800, color: '#111827' }}>Photo ready for pro retouch</div>
                                                <div style={{ fontSize: '11.5px', color: '#6b7280', marginTop: '2px' }}>
                                                    AI keeps your exact face, body &amp; pose — just upgrades lighting, quality &amp; optional location.
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => retouchInputRef.current?.click()}
                                                    style={{
                                                        marginTop: '6px',
                                                        padding: '4px 10px',
                                                        borderRadius: '8px',
                                                        border: '1px solid #d8ccf0',
                                                        background: '#ffffff',
                                                        color: '#571c86',
                                                        fontSize: '11.5px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    Change Photo
                                                </button>
                                            </div>
                                        </div>
                                    ) : (
                                        <button
                                            type="button"
                                            onClick={() => retouchInputRef.current?.click()}
                                            style={{
                                                width: '100%',
                                                padding: '22px 14px',
                                                borderRadius: '12px',
                                                border: '2px dashed #c4b5fd',
                                                background: '#faf7ff',
                                                color: '#4c1d95',
                                                cursor: 'pointer',
                                                textAlign: 'center',
                                            }}
                                        >
                                            <div style={{ fontSize: '24px', marginBottom: '4px' }}>📷</div>
                                            <div style={{ fontSize: '13.5px', fontWeight: 800 }}>Click to upload your photo</div>
                                            <div style={{ fontSize: '11.5px', color: '#6b7280', marginTop: '3px' }}>
                                                Phone selfie, portrait, or full-body shot — AI makes it look pro-photographer edited
                                            </div>
                                        </button>
                                    )}
                                </div>

                                {/* Retouch Step 3: Keep Background vs Change Location */}
                                <div>
                                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#374151', marginBottom: '8px' }}>
                                        3. What Should AI Upgrade?
                                    </label>
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                                        <button
                                            type="button"
                                            onClick={() => setRetouchStyle('keep_bg')}
                                            style={{
                                                padding: '10px',
                                                borderRadius: '10px',
                                                border: retouchStyle === 'keep_bg' ? '1.5px solid #571c86' : '1px solid #e5e7eb',
                                                background: retouchStyle === 'keep_bg' ? '#f3e8ff' : '#ffffff',
                                                color: retouchStyle === 'keep_bg' ? '#4c1d95' : '#374151',
                                                fontSize: '12px',
                                                fontWeight: 800,
                                                cursor: 'pointer',
                                                textAlign: 'left',
                                            }}
                                        >
                                            ✨ Pro Edit Only
                                            <div style={{ fontSize: '11px', fontWeight: 500, color: '#6b7280', marginTop: '2px' }}>
                                                Keep real background, fix lighting &amp; quality
                                            </div>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setRetouchStyle('change_bg')}
                                            style={{
                                                padding: '10px',
                                                borderRadius: '10px',
                                                border: retouchStyle === 'change_bg' ? '1.5px solid #571c86' : '1px solid #e5e7eb',
                                                background: retouchStyle === 'change_bg' ? '#f3e8ff' : '#ffffff',
                                                color: retouchStyle === 'change_bg' ? '#4c1d95' : '#374151',
                                                fontSize: '12px',
                                                fontWeight: 800,
                                                cursor: 'pointer',
                                                textAlign: 'left',
                                            }}
                                        >
                                            🌍 Change Place
                                            <div style={{ fontSize: '11px', fontWeight: 500, color: '#6b7280', marginTop: '2px' }}>
                                                Same face &amp; pose in a new real location
                                            </div>
                                        </button>
                                    </div>

                                    {retouchStyle === 'change_bg' && (
                                        <div style={{ marginTop: '10px' }}>
                                            <input
                                                type="text"
                                                value={retouchLocation}
                                                onChange={(e) => setRetouchLocation(e.target.value)}
                                                placeholder="Type any place (e.g., Paris street at dusk, luxury yacht, sleek gym)..."
                                                maxLength={140}
                                                style={{
                                                    width: '100%',
                                                    padding: '9px 12px',
                                                    borderRadius: '10px',
                                                    border: '1.5px solid #d8ccf0',
                                                    fontSize: '13px',
                                                    color: '#111827',
                                                }}
                                            />
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: '7px' }}>
                                                {RETOUCH_LOCATION_PRESETS.map((place) => (
                                                    <button
                                                        key={place}
                                                        type="button"
                                                        onClick={() => setRetouchLocation(place)}
                                                        style={{
                                                            padding: '4px 9px',
                                                            borderRadius: '999px',
                                                            border: '1px solid #e4dcf2',
                                                            background: retouchLocation.toLowerCase() === place.toLowerCase() ? '#f3e8ff' : '#ffffff',
                                                            color: '#571c86',
                                                            fontSize: '11px',
                                                            fontWeight: 700,
                                                            cursor: 'pointer',
                                                        }}
                                                    >
                                                        {place}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Collapsible Fine-Tune Toggle (keeps first-run Retouch clean & 2-tap simple) */}
                                <button
                                    type="button"
                                    onClick={() => setShowRetouchOptions((v) => !v)}
                                    style={{
                                        width: '100%',
                                        padding: '10px 12px',
                                        borderRadius: '11px',
                                        border: '1px solid #d8ccf0',
                                        background: showRetouchOptions ? '#f3e8ff' : '#faf7ff',
                                        color: '#4c1d95',
                                        fontSize: '12.5px',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: '8px',
                                    }}
                                >
                                    <span>🎛️ Fine-Tune Look, Touches &amp; Text (Optional)</span>
                                    <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#6b21a8' }}>
                                        {retouchTouches.length > 0 || retouchHeadline.trim() || retouchCustomNote.trim()
                                            ? `${retouchTouches.length + (retouchHeadline.trim() ? 1 : 0) + (retouchCustomNote.trim() ? 1 : 0)} active · `
                                            : ''}
                                        {showRetouchOptions ? '▲ Hide' : '▼ Show'}
                                    </span>
                                </button>

                                {showRetouchOptions && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                                {/* Pro Studio Retouch Look Presets (Evoto / Remini / IC-Light inspired) */}
                                <div>
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '7px', gap: '8px' }}>
                                        <label style={{ fontSize: '12px', fontWeight: 800, color: '#374151', margin: 0 }}>
                                            4. Pro Retouch Look
                                        </label>
                                        <span style={{ fontSize: '10.5px', fontWeight: 700, color: '#7e22ce' }}>
                                            AI Auto-Diagnosis ON
                                        </span>
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px', marginBottom: '10px' }}>
                                        {RETOUCH_PRO_PRESETS.map((preset) => {
                                            const active = retouchPresetId === preset.id;
                                            return (
                                                <button
                                                    key={preset.id}
                                                    type="button"
                                                    onClick={() => setRetouchPresetId(preset.id)}
                                                    style={{
                                                        padding: '9px 10px',
                                                        borderRadius: '10px',
                                                        border: active ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                        background: active ? '#f3e8ff' : '#ffffff',
                                                        color: active ? '#4c1d95' : '#1f2937',
                                                        textAlign: 'left',
                                                        cursor: 'pointer',
                                                        boxShadow: active ? '0 2px 8px rgba(87, 28, 134, 0.12)' : 'none',
                                                    }}
                                                >
                                                    <div style={{ fontSize: '12px', fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                        {preset.label}
                                                    </div>
                                                    <div style={{ fontSize: '10.5px', color: active ? '#6b21a8' : '#6b7280', marginTop: '2px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                                        {preset.subtitle}
                                                    </div>
                                                </button>
                                            );
                                        })}
                                    </div>

                                    {/* 3-Level Retouch Strength Bar */}
                                    <div style={{ fontSize: '10.5px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '5px' }}>
                                        Polish Strength
                                    </div>
                                    <div
                                        style={{
                                            display: 'grid',
                                            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                                            gap: '4px',
                                            background: '#efe9fa',
                                            padding: '3px',
                                            borderRadius: '10px',
                                        }}
                                    >
                                        {RETOUCH_INTENSITY_OPTIONS.map((opt) => {
                                            const active = retouchIntensity === opt.id;
                                            return (
                                                <button
                                                    key={opt.id}
                                                    type="button"
                                                    onClick={() => setRetouchIntensity(opt.id)}
                                                    style={{
                                                        padding: '7px 6px',
                                                        borderRadius: '8px',
                                                        border: 'none',
                                                        background: active ? '#571c86' : 'transparent',
                                                        color: active ? '#ffffff' : '#4b5563',
                                                        fontSize: '11.5px',
                                                        fontWeight: 800,
                                                        cursor: 'pointer',
                                                        whiteSpace: 'nowrap',
                                                    }}
                                                >
                                                    {opt.label}
                                                </button>
                                            );
                                        })}
                                    </div>

                                    <button
                                        type="button"
                                        onClick={handleSaveRetouchDefaults}
                                        disabled={isSavingRetouchDefaults}
                                        style={{
                                            width: '100%',
                                            marginTop: '9px',
                                            padding: '9px 12px',
                                            borderRadius: '10px',
                                            border: hasSavedRetouchDefaults ? '1px solid #a7f3d0' : '1px dashed #c4b5e0',
                                            background: hasSavedRetouchDefaults ? '#ecfdf5' : '#ffffff',
                                            color: hasSavedRetouchDefaults ? '#047857' : '#4c1d95',
                                            fontSize: '12px',
                                            fontWeight: 800,
                                            cursor: isSavingRetouchDefaults ? 'wait' : 'pointer',
                                        }}
                                    >
                                        {isSavingRetouchDefaults
                                            ? 'Saving…'
                                            : hasSavedRetouchDefaults
                                              ? '📌 Default look saved — every Retouch starts here'
                                              : '📌 Use this look as my default Retouch'}
                                    </button>
                                    <p style={{ margin: '5px 0 0', fontSize: '11px', color: '#6b7280' }}>
                                        Stored in your Brand Kit — applies on every device, and can be changed anytime.
                                    </p>
                                </div>

                                {/* Optional Extra Touches: Camera Vibes, Invisible Glow-Up & Cleanup */}
                                <div>
                                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#374151', marginBottom: '6px' }}>
                                        5. Fine-Tune Touches <span style={{ fontWeight: 500, color: '#9ca3af' }}>(optional — mix extras)</span>
                                    </label>
                                    <div style={{ fontSize: '10.5px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '5px' }}>
                                        Camera &amp; Aesthetic Vibe
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px', marginBottom: '10px' }}>
                                        {RETOUCH_EXTRA_TOUCHES.filter((t) => t.group === 'vibe').map((touch) => {
                                            const active = retouchTouches.includes(touch.id);
                                            return (
                                                <button
                                                    key={touch.id}
                                                    type="button"
                                                    onClick={() => toggleRetouchTouch(touch.id)}
                                                    style={{
                                                        padding: '8px 9px',
                                                        borderRadius: '10px',
                                                        border: active ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                        background: active ? '#571c86' : '#ffffff',
                                                        color: active ? '#ffffff' : '#374151',
                                                        fontSize: '11.5px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'space-between',
                                                        gap: '4px',
                                                        textAlign: 'left',
                                                    }}
                                                >
                                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{touch.label}</span>
                                                    {active && <span style={{ flexShrink: 0 }}>✓</span>}
                                                </button>
                                            );
                                        })}
                                    </div>
                                    <div style={{ fontSize: '10.5px', fontWeight: 700, color: '#6b7280', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '5px' }}>
                                        Glow-Up &amp; Cleanup
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px', marginBottom: '10px' }}>
                                        {RETOUCH_EXTRA_TOUCHES.filter((t) => t.group === 'glow').map((touch) => {
                                            const active = retouchTouches.includes(touch.id);
                                            return (
                                                <button
                                                    key={touch.id}
                                                    type="button"
                                                    onClick={() => toggleRetouchTouch(touch.id)}
                                                    style={{
                                                        padding: '8px 9px',
                                                        borderRadius: '10px',
                                                        border: active ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                        background: active ? '#571c86' : '#ffffff',
                                                        color: active ? '#ffffff' : '#374151',
                                                        fontSize: '11.5px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'space-between',
                                                        gap: '4px',
                                                        textAlign: 'left',
                                                    }}
                                                >
                                                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{touch.label}</span>
                                                    {active && <span style={{ flexShrink: 0 }}>✓</span>}
                                                </button>
                                            );
                                        })}
                                    </div>
                                    <input
                                        type="text"
                                        value={retouchCustomNote}
                                        onChange={(e) => setRetouchCustomNote(e.target.value)}
                                        placeholder="Or type anything custom (e.g., vintage flash, gold watch, remove bag behind me)..."
                                        maxLength={160}
                                        style={{
                                            width: '100%',
                                            padding: '9px 12px',
                                            borderRadius: '10px',
                                            border: '1.5px solid #e5e7eb',
                                            fontSize: '13px',
                                            color: '#111827',
                                        }}
                                    />
                                </div>

                                {/* Optional Outfit tweak for Retouch */}
                                {retouchPhoto && (
                                    <div style={{ padding: '10px 12px', borderRadius: '12px', background: '#faf7ff', border: '1px solid #e4dcf2' }}>
                                        <OutfitSelector
                                            preferences={preferences}
                                            onPreferencesChange={onPreferencesChange}
                                            disabled={isGenerating}
                                        />
                                    </div>
                                )}

                                {/* Optional Text on Image */}
                                <div>
                                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#374151', marginBottom: '6px' }}>
                                        6. Text on Image <span style={{ fontWeight: 500, color: '#9ca3af' }}>(optional — leave blank for clean photo)</span>
                                    </label>
                                    <input
                                        type="text"
                                        value={retouchHeadline}
                                        onChange={(e) => setRetouchHeadline(e.target.value)}
                                        placeholder="Optional short headline..."
                                        maxLength={90}
                                        style={{
                                            width: '100%',
                                            padding: '9px 12px',
                                            borderRadius: '10px',
                                            border: '1.5px solid #e5e7eb',
                                            fontSize: '13.5px',
                                            fontWeight: 600,
                                            color: '#111827',
                                        }}
                                    />
                                    {retouchHeadline.trim().length > 0 && (
                                        <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                                <button
                                                    type="button"
                                                    onClick={() => setLiveTextOverlay(true)}
                                                    style={{
                                                        padding: '5px 10px',
                                                        borderRadius: '8px',
                                                        border: liveTextOverlay ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                        background: liveTextOverlay ? '#faf5ff' : '#ffffff',
                                                        color: liveTextOverlay ? '#571c86' : '#4b5563',
                                                        fontSize: '11.5px',
                                                        fontWeight: 800,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    ✨ Live Editable Text (0% typos)
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => setLiveTextOverlay(false)}
                                                    style={{
                                                        padding: '5px 10px',
                                                        borderRadius: '8px',
                                                        border: !liveTextOverlay ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                        background: !liveTextOverlay ? '#faf5ff' : '#ffffff',
                                                        color: !liveTextOverlay ? '#571c86' : '#4b5563',
                                                        fontSize: '11.5px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    🎨 Bake Into AI Image
                                                </button>
                                            </div>
                                            <div>
                                            <div style={{ fontSize: '11px', fontWeight: 800, color: '#571c86', marginBottom: '5px' }}>
                                                🎨 Text Design Style
                                            </div>
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                                                {TEXT_DESIGN_STYLES.map((st) => {
                                                    const active = textDesignStyleId === st.id;
                                                    return (
                                                        <button
                                                            key={st.id}
                                                            type="button"
                                                            onClick={() => setTextDesignStyleId(st.id)}
                                                            style={{
                                                                padding: '4px 9px',
                                                                borderRadius: '999px',
                                                                border: active ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                                background: active ? '#571c86' : '#ffffff',
                                                                color: active ? '#ffffff' : '#374151',
                                                                fontSize: '11px',
                                                                fontWeight: 700,
                                                                cursor: 'pointer',
                                                            }}
                                                        >
                                                            {st.label}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                            </div>
                                        </div>
                                    )}
                                </div>
                                    </div>
                                )}
                            </>
                        ) : (
                            <>
                        {/* 2. Quick Essential Flow: Character / Photo */}
                        <div
                            style={{
                                padding: '12px',
                                borderRadius: '12px',
                                background: '#faf7ff',
                                border: '1px solid #e4dcf2',
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
                                <span style={{ fontSize: '12px', fontWeight: 800, color: '#4c1d95' }}>
                                    2. Character / Photo <span style={{ fontWeight: 500, color: '#6b7280' }}>(who&apos;s in the post)</span>
                                </span>
                                <input
                                    ref={uploadInputRef}
                                    type="file"
                                    accept="image/*,.heic,.heif"
                                    multiple
                                    onChange={handleUploadPhotos}
                                    style={{ display: 'none' }}
                                />
                                <button
                                    type="button"
                                    onClick={() => uploadInputRef.current?.click()}
                                    style={{
                                        padding: '4px 10px',
                                        borderRadius: '8px',
                                        border: '1px solid #d8ccf0',
                                        background: '#ffffff',
                                        color: '#571c86',
                                        fontSize: '11.5px',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                    }}
                                >
                                    + Upload Photo
                                </button>
                            </div>

                            {savedCharacters.length > 0 || uploadedPhotos.length > 0 ? (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                    {savedCharacters.map((char) => {
                                        const selected = attachedImages.some((img) => img.characterId === char.id);
                                        const avatarUrl = char.photos[0]?.url;
                                        return (
                                            <button
                                                key={char.id}
                                                type="button"
                                                onClick={() => toggleCharacter(char)}
                                                style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '6px',
                                                    padding: '4px 10px 4px 4px',
                                                    borderRadius: '999px',
                                                    border: selected ? '1.5px solid #571c86' : '1px solid #d8ccf0',
                                                    background: selected ? 'linear-gradient(135deg, #571c86, #7e22ce)' : '#ffffff',
                                                    color: selected ? '#ffffff' : '#2b2338',
                                                    fontSize: '12px',
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                }}
                                            >
                                                {avatarUrl && (
                                                    <img
                                                        src={avatarUrl}
                                                        alt={char.name}
                                                        style={{ width: '20px', height: '20px', borderRadius: '50%', objectFit: 'cover' }}
                                                    />
                                                )}
                                                <span>{char.name}{char.id === autoAttachedCharId ? ' (auto)' : ''}</span>
                                                <span style={{ fontSize: '10.5px', opacity: 0.8 }}>({char.photos.length})</span>
                                                {selected && <span>✓</span>}
                                            </button>
                                        );
                                    })}
                                    {uploadedPhotos.map((photo, idx) => {
                                        const selected = attachedImages.some((img) => img.id === photo.id);
                                        const label = `Photo ${idx + 1}`;
                                        return (
                                            <button
                                                key={photo.id}
                                                type="button"
                                                onClick={() => toggleUploadedPhoto(photo)}
                                                style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '6px',
                                                    padding: '4px 8px 4px 4px',
                                                    borderRadius: '999px',
                                                    border: selected ? '1.5px solid #571c86' : '1px solid #d8ccf0',
                                                    background: selected ? 'linear-gradient(135deg, #571c86, #7e22ce)' : '#ffffff',
                                                    color: selected ? '#ffffff' : '#2b2338',
                                                    fontSize: '12px',
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                }}
                                            >
                                                <img
                                                    src={photo.url}
                                                    alt={label}
                                                    style={{ width: '20px', height: '20px', borderRadius: '50%', objectFit: 'cover' }}
                                                />
                                                <span>{label}</span>
                                                {selected && <span>✓</span>}
                                                <span
                                                    role="button"
                                                    aria-label={`Remove ${label}`}
                                                    onClick={(ev) => {
                                                        ev.stopPropagation();
                                                        removeUploadedPhoto(photo.id);
                                                    }}
                                                    style={{
                                                        marginLeft: '2px',
                                                        width: '16px',
                                                        height: '16px',
                                                        borderRadius: '50%',
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'center',
                                                        background: selected ? 'rgba(255,255,255,0.22)' : 'rgba(87,28,134,0.1)',
                                                        fontSize: '11px',
                                                        lineHeight: 1,
                                                    }}
                                                >
                                                    ×
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            ) : (
                                <div style={{ fontSize: '12px', color: '#6b7280' }}>
                                    Upload a photo above or{' '}
                                    <Link to={brandKitTo} style={{ color: '#571c86', fontWeight: 700 }}>
                                        save a Named Character
                                    </Link>{' '}
                                    for 1-tap reuse.
                                </div>
                            )}

                            <div style={{ fontSize: '11px', color: '#6b7280', marginTop: '6px', lineHeight: 1.45 }}>
                                {(() => {
                                    const activeLabels = [
                                        ...selectedProfileChars.map(
                                            (c) => `${c.name}${c.id === autoAttachedCharId ? ' (auto)' : ''}`
                                        ),
                                        ...uploadedPhotos
                                            .map((p, idx) =>
                                                attachedImages.some((img) => img.id === p.id) ? `Photo ${idx + 1}` : ''
                                            )
                                            .filter(Boolean),
                                    ];
                                    return activeLabels.length > 0
                                        ? `In this post: ${activeLabels.join(', ')} — tap any chip to select or remove.`
                                        : 'No one selected — AI will create a new person for this photo.';
                                })()}
                            </div>

                            {dailyMode === 'create' && contentMode === 'business' && (
                                <div style={{ marginTop: '8px' }}>
                                    <div style={{ fontSize: '11px', fontWeight: 700, color: '#6b7280', marginBottom: '4px' }}>
                                        🛍️ Products to feature {attachedProductIds.length > 0 ? `(${attachedProductIds.length} attached)` : '(tap to include, or upload a one-off)'}
                                    </div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                        <input
                                            ref={productUploadInputRef}
                                            type="file"
                                            accept="image/*"
                                            style={{ display: 'none' }}
                                            onChange={handleAdhocProductUpload}
                                        />
                                        {allProducts.map((p) => {
                                            const selected = attachedProductIds.includes(p.id);
                                            const isAdhoc = p.id.startsWith('adhoc_product_');
                                            return (
                                                <button
                                                    key={p.id}
                                                    type="button"
                                                    onClick={() => toggleProduct(p)}
                                                    style={{
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        gap: '6px',
                                                        padding: '4px 10px 4px 4px',
                                                        borderRadius: '999px',
                                                        border: selected ? '1.5px solid #b45309' : '1px solid #e7d5b5',
                                                        background: selected ? 'linear-gradient(135deg, #b45309, #d97706)' : '#fffdf7',
                                                        color: selected ? '#ffffff' : '#3f3527',
                                                        fontSize: '12px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    {p.photo?.url ? (
                                                        <img
                                                            src={p.photo.url}
                                                            alt={p.name}
                                                            style={{ width: '20px', height: '20px', borderRadius: '50%', objectFit: 'cover' }}
                                                        />
                                                    ) : (
                                                        <span style={{ fontSize: '13px' }}>🛍️</span>
                                                    )}
                                                    <span>{p.name}</span>
                                                    {p.price?.trim() && <span style={{ fontSize: '10.5px', opacity: 0.8 }}>{p.price.trim()}</span>}
                                                    {selected && <span>✓</span>}
                                                    {isAdhoc && (
                                                        <span
                                                            role="button"
                                                            aria-label={`Remove ${p.name}`}
                                                            onClick={(ev) => {
                                                                ev.stopPropagation();
                                                                removeAdhocProduct(p.id);
                                                            }}
                                                            style={{
                                                                marginLeft: '2px',
                                                                fontSize: '13px',
                                                                lineHeight: 1,
                                                                opacity: 0.85,
                                                                cursor: 'pointer',
                                                            }}
                                                        >
                                                            ×
                                                        </span>
                                                    )}
                                                </button>
                                            );
                                        })}
                                        <button
                                            type="button"
                                            onClick={() => productUploadInputRef.current?.click()}
                                            style={{
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '4px',
                                                padding: '4px 10px',
                                                borderRadius: '999px',
                                                border: '1.5px dashed #e0c99b',
                                                background: '#fffdf7',
                                                color: '#8a5a10',
                                                fontSize: '12px',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                            }}
                                        >
                                            + Product photo
                                        </button>
                                    </div>
                                </div>
                            )}

                            {nonCharacterUploads.filter((u) => !uploadedPhotos.some((p) => p.id === u.id)).length > 0 && (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
                                    {nonCharacterUploads
                                        .filter((u) => !uploadedPhotos.some((p) => p.id === u.id))
                                        .map((img) => (
                                        <div
                                            key={img.id}
                                            style={{
                                                position: 'relative',
                                                width: '48px',
                                                height: '48px',
                                                borderRadius: '8px',
                                                overflow: 'hidden',
                                                border: '1px solid #d8ccf0',
                                            }}
                                        >
                                            <img src={img.url} alt="Uploaded" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const nextImages = attachedImages.filter((i) => i.id !== img.id);
                                                    setAttachedImages(nextImages);
                                                    if (nextImages.some((i) => !i.productId) && topic.trim().length >= 12) {
                                                        void adaptSceneToCast(nextImages, topic, headlineOnImage);
                                                    }
                                                }}
                                                style={{
                                                    position: 'absolute',
                                                    top: '2px',
                                                    right: '2px',
                                                    width: '18px',
                                                    height: '18px',
                                                    borderRadius: '50%',
                                                    border: 'none',
                                                    background: 'rgba(0,0,0,0.75)',
                                                    color: '#fff',
                                                    fontSize: '12px',
                                                    cursor: 'pointer',
                                                    lineHeight: 1,
                                                }}
                                            >
                                                ×
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        {/* 3. Topic + Suggest Idea */}
                        <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', gap: '6px', flexWrap: 'wrap' }}>
                                <label style={{ fontSize: '12px', fontWeight: 800, color: '#374151', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                                    3. What&apos;s today&apos;s post about?
                                    {isAdaptingCast && (
                                        <span style={{ fontSize: '11px', fontWeight: 700, color: '#7c3aed' }}>
                                            ✨ Adapting to your photo(s)...
                                        </span>
                                    )}
                                </label>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                    {attachedImages.some((i) => !i.productId) && topic.trim().length >= 12 && !isAdaptingCast && (
                                        <button
                                            type="button"
                                            onClick={() => void adaptSceneToCast(attachedImages, topic, headlineOnImage)}
                                            disabled={isSuggesting || isGenerating}
                                            style={{
                                                padding: '4px 9px',
                                                borderRadius: '999px',
                                                border: '1px solid #d8ccf0',
                                                background: '#ffffff',
                                                color: '#571c86',
                                                fontSize: '11px',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                            }}
                                            title="Rewrite this scene to match the exact people, count, and genders in your attached photos"
                                        >
                                            🔄 Fit to cast
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={handleSuggestIdea}
                                        disabled={isSuggesting || isGenerating || isAdaptingCast}
                                        style={{
                                            padding: '4px 10px',
                                            borderRadius: '999px',
                                            border: '1px solid #d8ccf0',
                                            background: '#faf7ff',
                                            color: '#571c86',
                                            fontSize: '11.5px',
                                        fontWeight: 700,
                                        cursor: isSuggesting ? 'wait' : 'pointer',
                                    }}
                                >
                                    {isSuggesting ? 'Thinking...' : '✨ Suggest Idea'}
                                </button>
                                </div>
                            </div>
                            <textarea
                                value={topic}
                                onChange={(e) => setTopic(e.target.value)}
                                rows={3}
                                placeholder="e.g., 3 mistakes new YouTubers make with thumbnails, or behind-the-scenes working on my new video..."
                                style={{
                                    width: '100%',
                                    padding: '10px 12px',
                                    borderRadius: '10px',
                                    border: '1.5px solid #d8ccf0',
                                    fontSize: '13.5px',
                                    color: '#111827',
                                    resize: 'vertical',
                                    fontFamily: 'inherit',
                                }}
                            />
                        </div>

                        {/* Today's 3-Idea Drop — only when starting blank; arriving from Today already carries an idea */}
                        {!seededFromToday && (
                        <div
                            style={{
                                background: 'linear-gradient(135deg, #faf5ff 0%, #f3e8ff 100%)',
                                border: '1px solid #e2d4f8',
                                borderRadius: '12px',
                                padding: '12px',
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', marginBottom: dailyIdeas.length > 0 ? '10px' : '0' }}>
                                <div>
                                    <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#4c1d95' }}>
                                        ⚡ Today&apos;s 3 Post Ideas
                                    </div>
                                    <div style={{ fontSize: '11px', color: '#6b7280' }}>
                                        Tailored to your niche — tap any card to load in 1 click
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={handleFetchDailyIdeas}
                                    disabled={isLoadingDailyIdeas || isGenerating}
                                    style={{
                                        padding: '6px 11px',
                                        borderRadius: '999px',
                                        border: 'none',
                                        background: '#571c86',
                                        color: '#ffffff',
                                        fontSize: '11.5px',
                                        fontWeight: 700,
                                        cursor: isLoadingDailyIdeas ? 'wait' : 'pointer',
                                        whiteSpace: 'nowrap',
                                    }}
                                >
                                    {isLoadingDailyIdeas ? 'Generating...' : dailyIdeas.length > 0 ? '↻ Refresh 3' : '✨ Drop 3 Ideas'}
                                </button>
                            </div>
                            {dailyIdeas.length > 0 && (
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '8px' }}>
                                    {dailyIdeas.map((idea, idx) => (
                                        <button
                                            key={idx}
                                            type="button"
                                            onClick={() => handleApplyDailyIdea(idea)}
                                            style={{
                                                textAlign: 'left',
                                                background: '#ffffff',
                                                border: '1px solid #e5daf8',
                                                borderRadius: '10px',
                                                padding: '9px 10px',
                                                cursor: 'pointer',
                                                display: 'flex',
                                                flexDirection: 'column',
                                                gap: '4px',
                                            }}
                                        >
                                            <span style={{ fontSize: '10.5px', fontWeight: 800, color: '#7e22ce', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                                                {idea.emoji} {idea.angle}
                                            </span>
                                            <span style={{ fontSize: '12px', fontWeight: 700, color: '#111827', lineHeight: 1.3 }}>
                                                {idea.title}
                                            </span>
                                            <span style={{ fontSize: '11px', color: '#6b7280', lineHeight: 1.35, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                                                {idea.topic}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                        )}

                        {/* Collapsible Advanced Options Toggle */}
                        <button
                            type="button"
                            onClick={() => setShowCreateOptions((v) => !v)}
                            style={{
                                width: '100%',
                                padding: '10px 12px',
                                borderRadius: '11px',
                                border: '1px solid #d8ccf0',
                                background: showCreateOptions ? '#f3e8ff' : '#faf7ff',
                                color: '#4c1d95',
                                fontSize: '12.5px',
                                fontWeight: 700,
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '8px',
                            }}
                        >
                            <span>🎛️ More Options (Style, Niche, Text, Outfit, Reference)</span>
                            <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#6b21a8', whiteSpace: 'nowrap' }}>
                                {createTouches.length + (headlineOnImage.trim() ? 1 : 0) + (referencePost ? 1 : 0) + (createBestOfTwo ? 1 : 0) > 0
                                    ? `${createTouches.length + (headlineOnImage.trim() ? 1 : 0) + (referencePost ? 1 : 0) + (createBestOfTwo ? 1 : 0)} active · `
                                    : ''}
                                {showCreateOptions ? '▲ Hide' : '▼ Show'}
                            </span>
                        </button>

                        {showCreateOptions && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                        {/* Post Style */}
                        <div>
                            <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 800, letterSpacing: '0.04em', textTransform: 'uppercase', color: '#6b7280', marginBottom: '7px' }}>
                                Post Style
                            </label>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px' }}>
                                {POST_TYPES.map((pt) => {
                                    const active = postTypeId === pt.id;
                                    return (
                                        <button
                                            key={pt.id}
                                            type="button"
                                            onClick={() => {
                                                postTypeTouchedRef.current = true;
                                                setPostTypeId(pt.id);
                                            }}
                                            style={{
                                                padding: '8px 9px',
                                                borderRadius: '10px',
                                                border: active ? '1.5px solid #7e22ce' : '1px solid #e5e7eb',
                                                background: active ? '#f3e8ff' : '#ffffff',
                                                color: active ? '#571c86' : '#374151',
                                                fontSize: '12px',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                                whiteSpace: 'nowrap',
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                textAlign: 'left',
                                            }}
                                        >
                                            {pt.label}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* About You / Niche */}
                        <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', gap: '8px' }}>
                                <label style={{ fontSize: '12px', fontWeight: 800, color: '#374151' }}>
                                    About You / Your Niche <span style={{ fontWeight: 500, color: '#9ca3af' }}>(so AI knows what to suggest)</span>
                                </label>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                                    {user && nicheText.trim() && (
                                        <button
                                            type="button"
                                            onClick={handleSaveNicheToProfile}
                                            disabled={isSavingNiche}
                                            style={{
                                                padding: '3px 8px',
                                                borderRadius: '999px',
                                                border: '1px solid #d8ccf0',
                                                background: '#faf5ff',
                                                color: '#571c86',
                                                fontSize: '10.5px',
                                                fontWeight: 700,
                                                cursor: isSavingNiche ? 'wait' : 'pointer',
                                            }}
                                        >
                                            {isSavingNiche ? 'Saving...' : '💾 Save to Profile'}
                                        </button>
                                    )}
                                    <Link to={brandKitTo} style={{ fontSize: '11px', fontWeight: 700, color: '#7e22ce', textDecoration: 'none' }}>
                                        Brand Kit →
                                    </Link>
                                </div>
                            </div>
                            <input
                                type="text"
                                value={nicheText}
                                onChange={(e) => setNicheText(e.target.value)}
                                maxLength={300}
                                placeholder="e.g., Fitness coach for busy parents, Tech YouTuber, Real estate agent..."
                                style={{
                                    width: '100%',
                                    padding: '9px 12px',
                                    borderRadius: '10px',
                                    border: '1.5px solid #e5e7eb',
                                    fontSize: '13px',
                                    color: '#111827',
                                }}
                            />
                        </div>

                        {/* Industry playbook */}
                        <div>
                            <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 800, letterSpacing: '0.04em', textTransform: 'uppercase', color: '#6b7280', marginBottom: '7px' }}>
                                Your Industry <span style={{ fontWeight: 600, textTransform: 'none', color: '#9ca3af' }}>(optional — ideas &amp; photos match what your industry really posts)</span>
                            </label>
                            <select
                                value={industryOverride}
                                onChange={(e) => handleIndustryChange(e.target.value)}
                                style={{
                                    width: '100%',
                                    padding: '9px 12px',
                                    borderRadius: '10px',
                                    border: '1.5px solid #e5e7eb',
                                    fontSize: '13px',
                                    color: '#111827',
                                    background: '#ffffff',
                                    cursor: 'pointer',
                                }}
                            >
                                <option value="auto">
                                    Auto-detect from my niche{activePlaybook.id !== 'generic' ? ` — ${activePlaybook.label}` : ''}
                                </option>
                                {NICHE_PLAYBOOKS.map((p) => (
                                    <option key={p.id} value={p.id}>{p.label}</option>
                                ))}
                            </select>
                        </div>

                        {/* Optional Camera Vibe & Glow Strip */}
                        <div>
                            <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 800, letterSpacing: '0.04em', textTransform: 'uppercase', color: '#6b7280', marginBottom: '7px' }}>
                                Camera Vibe &amp; Glow <span style={{ fontWeight: 600, textTransform: 'none', color: '#9ca3af' }}>(optional)</span>
                            </label>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '6px' }}>
                                {RETOUCH_EXTRA_TOUCHES.filter((t) => CREATE_SHOT_TOUCH_IDS.includes(t.id)).map((touch) => {
                                    const active = createTouches.includes(touch.id);
                                    return (
                                        <button
                                            key={touch.id}
                                            type="button"
                                            onClick={() => toggleCreateTouch(touch.id)}
                                            style={{
                                                padding: '8px 9px',
                                                borderRadius: '10px',
                                                border: active ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                background: active ? '#571c86' : '#ffffff',
                                                color: active ? '#ffffff' : '#374151',
                                                fontSize: '11.5px',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                gap: '4px',
                                                textAlign: 'left',
                                            }}
                                        >
                                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{touch.label}</span>
                                            {active && <span style={{ flexShrink: 0 }}>✓</span>}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Optional On-Image Headline */}
                        <div>
                            <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#374151', marginBottom: '6px' }}>
                                Text on Image <span style={{ fontWeight: 500, color: '#9ca3af' }}>(optional — leave blank for photo-only)</span>
                            </label>
                            <input
                                type="text"
                                value={headlineOnImage}
                                onChange={(e) => setHeadlineOnImage(e.target.value)}
                                placeholder="e.g., STOP DOING THIS IN 2026"
                                maxLength={90}
                                style={{
                                    width: '100%',
                                    padding: '9px 12px',
                                    borderRadius: '10px',
                                    border: '1.5px solid #e5e7eb',
                                    fontSize: '13.5px',
                                    fontWeight: 600,
                                    color: '#111827',
                                }}
                            />
                            {headlineOnImage.trim().length > 0 && (
                                <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                        <button
                                            type="button"
                                            onClick={() => setLiveTextOverlay(true)}
                                            style={{
                                                padding: '5px 10px',
                                                borderRadius: '8px',
                                                border: liveTextOverlay ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                background: liveTextOverlay ? '#faf5ff' : '#ffffff',
                                                color: liveTextOverlay ? '#571c86' : '#4b5563',
                                                fontSize: '11.5px',
                                                fontWeight: 800,
                                                cursor: 'pointer',
                                            }}
                                        >
                                            ✨ Live Editable Text (0% typos)
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setLiveTextOverlay(false)}
                                            style={{
                                                padding: '5px 10px',
                                                borderRadius: '8px',
                                                border: !liveTextOverlay ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                background: !liveTextOverlay ? '#faf5ff' : '#ffffff',
                                                color: !liveTextOverlay ? '#571c86' : '#4b5563',
                                                fontSize: '11.5px',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                            }}
                                        >
                                            🎨 Bake Into AI Image
                                        </button>
                                    </div>
                                    <div>
                                    <div style={{ fontSize: '11px', fontWeight: 800, color: '#571c86', marginBottom: '5px' }}>
                                        🎨 Text Design Style
                                    </div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                                        {TEXT_DESIGN_STYLES.map((st) => {
                                            const active = textDesignStyleId === st.id;
                                            return (
                                                <button
                                                    key={st.id}
                                                    type="button"
                                                    onClick={() => setTextDesignStyleId(st.id)}
                                                    style={{
                                                        padding: '4px 9px',
                                                        borderRadius: '999px',
                                                        border: active ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                        background: active ? '#571c86' : '#ffffff',
                                                        color: active ? '#ffffff' : '#374151',
                                                        fontSize: '11px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    {st.label}
                                                </button>
                                            );
                                        })}
                                    </div>
                                    </div>
                                </div>
                            )}
                        </div>

                        {attachedImages.length > 0 && (
                            <div style={{ padding: '10px 12px', borderRadius: '12px', background: '#faf7ff', border: '1px solid #e4dcf2' }}>
                                <OutfitSelector
                                    preferences={preferences}
                                    onPreferencesChange={onPreferencesChange}
                                    disabled={isGenerating}
                                />
                            </div>
                        )}

                        {/* 7. Optional Reference Photo / Design to Match */}
                        <div
                            style={{
                                padding: '12px',
                                borderRadius: '12px',
                                background: '#faf7ff',
                                border: '1px solid #e4dcf2',
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', gap: '8px' }}>
                                <span style={{ fontSize: '12px', fontWeight: 800, color: '#4c1d95' }}>
                                    🎯 Match a Reference Photo / Design <span style={{ fontWeight: 500, color: '#6b7280' }}>(optional)</span>
                                </span>
                                <input
                                    ref={referenceInputRef}
                                    type="file"
                                    accept="image/*,.heic,.heif"
                                    onChange={handleReferencePostUpload}
                                    style={{ display: 'none' }}
                                />
                                {!referencePost && (
                                    <button
                                        type="button"
                                        onClick={() => referenceInputRef.current?.click()}
                                        style={{
                                            padding: '4px 10px',
                                            borderRadius: '8px',
                                            border: '1px solid #d8ccf0',
                                            background: '#ffffff',
                                            color: '#571c86',
                                            fontSize: '11.5px',
                                            fontWeight: 700,
                                            cursor: 'pointer',
                                        }}
                                    >
                                        + Upload Reference
                                    </button>
                                )}
                            </div>
                            {referencePost ? (
                                <div style={{ marginTop: '6px' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                        <img
                                            src={referencePost.url}
                                            alt="Reference style blueprint"
                                            style={{ width: '58px', height: '58px', borderRadius: '8px', objectFit: 'cover', border: '1.5px solid #c4b5fd' }}
                                        />
                                        <div style={{ flex: 1 }}>
                                            <div style={{ fontSize: '12px', fontWeight: 800, color: '#111827' }}>
                                                What should AI copy from this reference?
                                            </div>
                                            <div style={{ fontSize: '11px', color: '#6b7280', marginTop: '2px' }}>
                                                Your exact face, gender &amp; body are always 100% protected.
                                            </div>
                                            <div style={{ display: 'flex', gap: '6px', marginTop: '6px' }}>
                                                <button
                                                    type="button"
                                                    onClick={() => referenceInputRef.current?.click()}
                                                    style={{ padding: '3px 8px', borderRadius: '6px', border: '1px solid #d8ccf0', background: '#fff', color: '#571c86', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                                                >
                                                    Replace
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => setReferencePost(null)}
                                                    style={{ padding: '3px 8px', borderRadius: '6px', border: '1px solid #fecaca', background: '#fff5f5', color: '#b91c1c', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                                                >
                                                    Remove
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: '9px' }}>
                                        {REFERENCE_COPY_OPTIONS.map((opt) => {
                                            const active = refCopyElements.includes(opt.id);
                                            return (
                                                <button
                                                    key={opt.id}
                                                    type="button"
                                                    onClick={() => toggleRefCopyElement(opt.id)}
                                                    style={{
                                                        padding: '4px 9px',
                                                        borderRadius: '999px',
                                                        border: active ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                        background: active ? '#571c86' : '#ffffff',
                                                        color: active ? '#ffffff' : '#374151',
                                                        fontSize: '11px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    {opt.label} {active ? '✓' : ''}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                    <div style={{ fontSize: '11.5px', color: '#6b7280', lineHeight: 1.4 }}>
                                        Upload a photo or paste a <strong>Pinterest Pin link</strong> — AI will recreate that exact pose, lighting &amp; style with <strong>your real face</strong>.
                                    </div>
                                    <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                                        <input
                                            type="url"
                                            value={pinterestUrl}
                                            onChange={(e) => setPinterestUrl(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === 'Enter') {
                                                    e.preventDefault();
                                                    void handleLoadPinterestPin();
                                                }
                                            }}
                                            placeholder="Paste Pinterest link (pinterest.com/pin/... or pin.it/...)"
                                            disabled={isLoadingPinterest}
                                            style={{
                                                flex: 1,
                                                padding: '7px 10px',
                                                borderRadius: '8px',
                                                border: '1px solid #d8ccf0',
                                                background: '#ffffff',
                                                fontSize: '12px',
                                                color: '#111827',
                                                minWidth: 0,
                                            }}
                                        />
                                        <button
                                            type="button"
                                            onClick={() => void handleLoadPinterestPin()}
                                            disabled={!pinterestUrl.trim() || isLoadingPinterest}
                                            style={{
                                                padding: '7px 11px',
                                                borderRadius: '8px',
                                                border: 'none',
                                                background: !pinterestUrl.trim() || isLoadingPinterest ? '#c4b5fd' : '#571c86',
                                                color: '#ffffff',
                                                fontSize: '11.5px',
                                                fontWeight: 700,
                                                cursor: !pinterestUrl.trim() || isLoadingPinterest ? 'not-allowed' : 'pointer',
                                                whiteSpace: 'nowrap',
                                            }}
                                        >
                                            {isLoadingPinterest ? 'Loading…' : '📌 Load Pin'}
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Brand Kit independent ON/OFF switches */}
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', padding: '10px 12px', borderRadius: '10px', background: '#f9fafb', border: '1px solid #e5e7eb' }}>
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', fontSize: '12.5px', fontWeight: 700, color: '#374151', cursor: logo.url ? 'pointer' : 'not-allowed', opacity: logo.url ? 1 : 0.55 }}>
                                <input
                                    type="checkbox"
                                    checked={includeLogo && Boolean(logo.url)}
                                    disabled={!logo.url}
                                    onChange={(e) => setIncludeLogo(e.target.checked)}
                                />
                                Include Brand Logo {logo.url ? '(Optional)' : '(Add in Brand Kit)'}
                            </label>
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', fontSize: '12.5px', fontWeight: 700, color: '#374151', cursor: 'pointer' }}>
                                <input
                                    type="checkbox"
                                    checked={useBrandColors}
                                    onChange={(e) => setUseBrandColors(e.target.checked)}
                                />
                                Use Brand Colors
                            </label>
                        </div>

                        <label
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '8px',
                                padding: '9px 12px',
                                borderRadius: '10px',
                                border: createBestOfTwo ? '1.5px solid #7e22ce' : '1px solid #e4dcf2',
                                background: createBestOfTwo ? '#faf5ff' : '#ffffff',
                                cursor: 'pointer',
                            }}
                        >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '7px', fontSize: '12.5px', fontWeight: 700, color: '#374151' }}>
                                <input
                                    type="checkbox"
                                    checked={createBestOfTwo}
                                    onChange={(e) => setCreateBestOfTwo(e.target.checked)}
                                />
                                ✨ Generate 2 Options (Best of 2)
                            </span>
                            <span style={{ fontSize: '11px', fontWeight: 700, color: '#6b7280' }}>
                                {createBestOfTwo ? `${2 * CREDIT_COSTS.DESIGN_PER_VARIATION} cr` : 'Optional'}
                            </span>
                        </label>
                            </div>
                        )}
                            </>
                        )}

                        {/* Generate CTA */}
                        <button
                            type="button"
                            onClick={handleGenerateDailyPost}
                            disabled={isGenerating}
                            style={{
                                width: '100%',
                                padding: '13px 18px',
                                borderRadius: '12px',
                                border: 'none',
                                background: isGenerating
                                    ? '#9ca3af'
                                    : 'linear-gradient(135deg, #571c86 0%, #7e22ce 100%)',
                                color: '#ffffff',
                                fontSize: '15px',
                                fontWeight: 800,
                                cursor: isGenerating ? 'wait' : 'pointer',
                                boxShadow: '0 8px 20px rgba(87, 28, 134, 0.25)',
                            }}
                        >
                            {isGenerating
                                ? dailyMode === 'retouch'
                                    ? 'Retouching Your Photo...'
                                    : 'Creating Your Daily Post...'
                                : dailyMode === 'retouch'
                                  ? `🪄 Retouch My Photo (${CREDIT_COSTS.DESIGN_PER_VARIATION} Credits)`
                                  : `✨ Generate Daily Post (${(createBestOfTwo ? 2 : 1) * CREDIT_COSTS.DESIGN_PER_VARIATION} Credits)`}
                        </button>
                    </div>

                    {/* RIGHT: Generated Post + Ready-to-Paste Caption */}
                    <div
                        ref={previewCardRef}
                        style={{
                            scrollMarginTop: '20px',
                            background: '#ffffff',
                            borderRadius: '16px',
                            border: '1px solid #e4dcf2',
                            padding: '18px',
                            boxShadow: '0 4px 18px rgba(87, 28, 134, 0.05)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '16px',
                        }}
                    >
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                            <h2 style={{ margin: 0, fontSize: '15.5px', fontWeight: 800, color: '#111827' }}>
                                {editingLibraryId ? 'Editing Saved Post' : 'Ready-to-Post Pack'} ({selectedTarget.shortLabel})
                            </h2>
                            {postCheckScore !== null && (() => {
                                const tone = getPhotoCheckTone(postCheckScore);
                                const color = tone === 'good' ? '#15803d' : tone === 'ok' ? '#b45309' : '#b91c1c';
                                const background = tone === 'good' ? '#eaf7ee' : tone === 'ok' ? '#fef4e7' : '#fdecec';
                                const border = tone === 'good' ? '#c9ebd3' : tone === 'ok' ? '#f2ddb8' : '#f6caca';
                                const label = tone === 'good' ? 'Passed' : tone === 'ok' ? 'Close' : 'Needs work';
                                return (
                                    <div
                                        style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: '6px',
                                            alignSelf: 'flex-start',
                                            padding: '5px 10px',
                                            borderRadius: '999px',
                                            fontSize: '12px',
                                            fontWeight: 800,
                                            color,
                                            background,
                                            border: `1px solid ${border}`,
                                        }}
                                    >
                                        <span aria-hidden="true">●</span>
                                        Quality check {postCheckScore}/100 · {label}
                                    </div>
                                );
                            })()}
                            {editingLibraryId && (
                                <div
                                    style={{
                                        padding: '8px 11px',
                                        borderRadius: '10px',
                                        background: '#f5eeff',
                                        border: '1px solid #e2d4f8',
                                        color: '#4c1d95',
                                        fontSize: '12px',
                                        lineHeight: 1.45,
                                    }}
                                >
                                    ✏️ Editing a post from <strong>My Library</strong> — move or rewrite the headline below,
                                    then tap <strong>Save to Library</strong> to update the same item.
                                </div>
                            )}
                            {generatedImage && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                    {/* Primary Share + Download 50/50 row */}
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                                        <button
                                            type="button"
                                            onClick={handleSharePost}
                                            disabled={isSharingImage}
                                            style={{
                                                padding: '9px 12px',
                                                borderRadius: '10px',
                                                border: '1.5px solid #d8ccf0',
                                                background: '#faf7ff',
                                                color: '#571c86',
                                                fontSize: '13px',
                                                fontWeight: 700,
                                                cursor: isSharingImage ? 'wait' : 'pointer',
                                            }}
                                        >
                                            {isSharingImage ? 'Opening...' : '📤 Share'}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleDownloadImage}
                                            style={{
                                                padding: '9px 12px',
                                                borderRadius: '10px',
                                                border: 'none',
                                                background: '#571c86',
                                                color: '#ffffff',
                                                fontSize: '13px',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                            }}
                                        >
                                            {isNativeApp() ? '💾 Save / Export' : '⬇️ Download'}
                                        </button>
                                    </div>
                                    {/* Secondary Tools equal grid */}
                                    <div style={{ display: 'grid', gridTemplateColumns: dailyMode === 'retouch' && retouchPhoto ? 'repeat(4, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))', gap: '6px' }}>
                                        <button
                                            type="button"
                                            disabled={isEditing || isUpscaling}
                                            onClick={() => setShowMagicEditModal(true)}
                                            style={{
                                                padding: '7px 6px',
                                                borderRadius: '9px',
                                                border: '1px solid #d8ccf0',
                                                background: '#ffffff',
                                                color: '#571c86',
                                                fontSize: '11.5px',
                                                fontWeight: 700,
                                                cursor: isEditing || isUpscaling ? 'wait' : 'pointer',
                                                whiteSpace: 'nowrap',
                                            }}
                                        >
                                            {isEditing ? 'Editing...' : '🪄 AI Edit'}
                                        </button>
                                        <button
                                            type="button"
                                            disabled={isUpscaling || isEditing}
                                            onClick={handleUpscaleDailyPost}
                                            style={{
                                                padding: '7px 6px',
                                                borderRadius: '9px',
                                                border: '1px solid #d8ccf0',
                                                background: '#ffffff',
                                                color: '#571c86',
                                                fontSize: '11.5px',
                                                fontWeight: 700,
                                                cursor: isUpscaling || isEditing ? 'wait' : 'pointer',
                                                whiteSpace: 'nowrap',
                                            }}
                                        >
                                            {isUpscaling ? 'Upscaling...' : '⬆️ Upscale'}
                                        </button>
                                        {dailyMode === 'retouch' && retouchPhoto && (
                                            <>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        setComparePercent(50);
                                                        setShowOriginalBefore((prev) => !prev);
                                                    }}
                                                    style={{
                                                        padding: '7px 6px',
                                                        borderRadius: '9px',
                                                        border: '1px solid #d8ccf0',
                                                        background: showOriginalBefore ? '#f3e8ff' : '#ffffff',
                                                        color: '#571c86',
                                                        fontSize: '11.5px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                        whiteSpace: 'nowrap',
                                                    }}
                                                >
                                                    {showOriginalBefore ? '↔️ Hide' : '↔️ Compare'}
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={isGenerating || isEditing || isUpscaling}
                                                    onClick={handleGenerateDailyPost}
                                                    style={{
                                                        padding: '7px 6px',
                                                        borderRadius: '9px',
                                                        border: '1px solid #d8ccf0',
                                                        background: '#ffffff',
                                                        color: '#571c86',
                                                        fontSize: '11.5px',
                                                        fontWeight: 700,
                                                        cursor: isGenerating || isEditing || isUpscaling ? 'wait' : 'pointer',
                                                        whiteSpace: 'nowrap',
                                                    }}
                                                >
                                                    🔄 Re-roll
                                                </button>
                                            </>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>

                        {isGenerating ? (
                            <div
                                style={{
                                    minHeight: '340px',
                                    borderRadius: '12px',
                                    background: 'linear-gradient(135deg, #faf7ff 0%, #f3e8ff 100%)',
                                    border: '1px dashed #c4b5fd',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    padding: '24px',
                                    textAlign: 'center',
                                    color: '#571c86',
                                }}
                            >
                                <div className="spinner" style={{ marginBottom: '12px' }} />
                                <strong style={{ fontSize: '15px' }}>
                                    {generationStage || `Designing your ${selectedTarget.shortLabel} post...`}
                                </strong>
                                <div
                                    style={{
                                        marginTop: '16px',
                                        width: '100%',
                                        maxWidth: '270px',
                                        display: 'grid',
                                        gap: '9px',
                                        textAlign: 'left',
                                    }}
                                >
                                    {generationStepLabels.map((label, idx) => {
                                        const done = generationStep > idx;
                                        const active = generationStep === idx;
                                        return (
                                            <div
                                                key={label}
                                                style={{
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: '9px',
                                                    fontSize: '12.5px',
                                                    fontWeight: active ? 700 : 500,
                                                    color: done ? '#15803d' : active ? '#571c86' : '#a1a1aa',
                                                }}
                                            >
                                                <span
                                                    style={{
                                                        width: '18px',
                                                        height: '18px',
                                                        borderRadius: '50%',
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'center',
                                                        fontSize: '11px',
                                                        background: done ? '#dcfce7' : active ? '#f3e8ff' : '#f4f4f5',
                                                        color: done ? '#15803d' : '#7e22ce',
                                                        flexShrink: 0,
                                                    }}
                                                >
                                                    {done ? '✓' : active ? '●' : ''}
                                                </span>
                                                {label}
                                            </div>
                                        );
                                    })}
                                </div>
                                <span style={{ fontSize: '12px', color: '#6b7280', marginTop: '14px' }}>
                                    {generationElapsedSec > 0
                                        ? `${generationElapsedSec}s — this includes a quality check`
                                        : 'Hang tight — this includes a quality check'}
                                </span>
                            </div>
                        ) : generatedImageUrl ? (
                            <>
                                <div
                                    style={{
                                        position: 'relative',
                                        borderRadius: '12px',
                                        overflow: 'hidden',
                                        background: '#0f172a',
                                        display: 'flex',
                                        justifyContent: 'center',
                                        alignItems: 'center',
                                        maxHeight: '520px',
                                    }}
                                >
                                    {showOriginalBefore && dailyMode === 'retouch' && retouchPhoto ? (
                                        <div
                                            style={{
                                                position: 'relative',
                                                display: 'inline-block',
                                                maxWidth: '100%',
                                                maxHeight: '520px',
                                                userSelect: 'none',
                                                touchAction: 'none',
                                            }}
                                        >
                                            {/* Base layer: After (Retouched) */}
                                            <img
                                                src={generatedImageUrl}
                                                alt="After Retouch"
                                                draggable={false}
                                                style={{
                                                    maxWidth: '100%',
                                                    maxHeight: '520px',
                                                    objectFit: 'contain',
                                                    display: 'block',
                                                    filter: buildPhotoFinishCssFilter(photoFinish),
                                                }}
                                            />
                                            {/* Top clipped layer: Before (Original) */}
                                            <img
                                                src={retouchPhoto.url}
                                                alt="Before Original"
                                                draggable={false}
                                                style={{
                                                    position: 'absolute',
                                                    inset: 0,
                                                    width: '100%',
                                                    height: '100%',
                                                    // Match the After layer's framing and finish exactly,
                                                    // otherwise the slider compares different crops/colors.
                                                    objectFit: 'contain',
                                                    filter: buildPhotoFinishCssFilter(photoFinish),
                                                    clipPath: `inset(0 ${100 - comparePercent}% 0 0)`,
                                                    pointerEvents: 'none',
                                                }}
                                            />
                                            {/* Vertical Divider & Drag Handle */}
                                            <div
                                                style={{
                                                    position: 'absolute',
                                                    top: 0,
                                                    bottom: 0,
                                                    left: `${comparePercent}%`,
                                                    width: '2px',
                                                    background: '#ffffff',
                                                    boxShadow: '0 0 8px rgba(0,0,0,0.6)',
                                                    transform: 'translateX(-1px)',
                                                    pointerEvents: 'none',
                                                }}
                                            >
                                                <div
                                                    style={{
                                                        position: 'absolute',
                                                        top: '50%',
                                                        left: '50%',
                                                        transform: 'translate(-50%, -50%)',
                                                        width: '34px',
                                                        height: '34px',
                                                        borderRadius: '50%',
                                                        background: '#ffffff',
                                                        color: '#571c86',
                                                        fontWeight: 900,
                                                        fontSize: '12px',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'center',
                                                        boxShadow: '0 2px 10px rgba(0,0,0,0.35)',
                                                    }}
                                                >
                                                    ◀▶
                                                </div>
                                            </div>
                                            {/* Corner Badges */}
                                            <span
                                                style={{
                                                    position: 'absolute',
                                                    top: '10px',
                                                    left: '10px',
                                                    padding: '3px 8px',
                                                    borderRadius: '999px',
                                                    background: 'rgba(17,24,39,0.72)',
                                                    color: '#ffffff',
                                                    fontSize: '11px',
                                                    fontWeight: 800,
                                                    pointerEvents: 'none',
                                                }}
                                            >
                                                BEFORE
                                            </span>
                                            <span
                                                style={{
                                                    position: 'absolute',
                                                    top: '10px',
                                                    right: '10px',
                                                    padding: '3px 8px',
                                                    borderRadius: '999px',
                                                    background: 'rgba(87,28,134,0.85)',
                                                    color: '#ffffff',
                                                    fontSize: '11px',
                                                    fontWeight: 800,
                                                    pointerEvents: 'none',
                                                }}
                                            >
                                                AFTER ✨
                                            </span>
                                            {/* Full-overlay accessible range slider (mouse + touch drag) */}
                                            <input
                                                type="range"
                                                min={0}
                                                max={100}
                                                value={comparePercent}
                                                onChange={(e) => setComparePercent(Number(e.target.value))}
                                                aria-label="Drag to compare before and after retouch"
                                                style={{
                                                    position: 'absolute',
                                                    inset: 0,
                                                    width: '100%',
                                                    height: '100%',
                                                    opacity: 0,
                                                    cursor: 'ew-resize',
                                                    margin: 0,
                                                }}
                                            />
                                        </div>
                                    ) : (
                                        <div
                                            style={{
                                                position: 'relative',
                                                display: 'inline-block',
                                                maxWidth: '100%',
                                                maxHeight: '520px',
                                            }}
                                        >
                                            <img
                                                src={generatedImageUrl}
                                                alt="Generated Daily Social Post"
                                                style={{
                                                    maxWidth: '100%',
                                                    maxHeight: '520px',
                                                    objectFit: 'contain',
                                                    display: 'block',
                                                    filter: buildPhotoFinishCssFilter(photoFinish),
                                                    opacity: isEditing || isUpscaling ? 0.5 : 1,
                                                    transition: 'opacity 0.2s ease',
                                                }}
                                            />
                                            {liveTextOverlay &&
                                                activeHeadline.trim() &&
                                                (() => {
                                                    const theme = getOverlayThemeSpec(overlayTemplateId);
                                                    const scrimGradient =
                                                        overlayPosition === 'top'
                                                            ? `linear-gradient(180deg, rgba(${theme.scrimRgb}, 0.82) 0%, rgba(${theme.scrimRgb}, 0.45) 45%, rgba(${theme.scrimRgb}, 0) 75%)`
                                                            : overlayPosition === 'center'
                                                              ? `linear-gradient(180deg, rgba(${theme.scrimRgb}, 0) 15%, rgba(${theme.scrimRgb}, 0.62) 50%, rgba(${theme.scrimRgb}, 0) 85%)`
                                                              : `linear-gradient(0deg, rgba(${theme.scrimRgb}, 0.86) 0%, rgba(${theme.scrimRgb}, 0.48) 45%, rgba(${theme.scrimRgb}, 0) 78%)`;
                                                    return (
                                                        <div
                                                            style={{
                                                                position: 'absolute',
                                                                inset: 0,
                                                                pointerEvents: 'none',
                                                                background: theme.isLightCard ? 'transparent' : scrimGradient,
                                                                display: 'flex',
                                                                flexDirection: 'column',
                                                                justifyContent:
                                                                    overlayPosition === 'top'
                                                                        ? 'flex-start'
                                                                        : overlayPosition === 'center'
                                                                          ? 'center'
                                                                          : 'flex-end',
                                                                padding: '18px',
                                                            }}
                                                        >
                                                            <div
                                                                style={{
                                                                    fontFamily: theme.fontFamily,
                                                                    fontWeight: 800,
                                                                    fontSize: `${Math.round(21 * overlayFontScale)}px`,
                                                                    lineHeight: 1.15,
                                                                    color: theme.isLightCard ? '#111827' : theme.headlineColor,
                                                                    background: theme.isLightCard
                                                                        ? 'rgba(250, 250, 247, 0.92)'
                                                                        : 'transparent',
                                                                    padding: theme.isLightCard ? '10px 12px' : 0,
                                                                    borderRadius: theme.isLightCard ? '10px' : 0,
                                                                    textShadow: theme.isLightCard
                                                                        ? 'none'
                                                                        : '0 2px 12px rgba(0,0,0,0.65)',
                                                                }}
                                                            >
                                                                {activeHeadline.trim()}
                                                            </div>
                                                        </div>
                                                    );
                                                })()}
                                        </div>
                                    )}
                                    {(isEditing || isUpscaling) && (
                                        <div
                                            style={{
                                                position: 'absolute',
                                                inset: 0,
                                                display: 'flex',
                                                flexDirection: 'column',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                background: 'rgba(15, 23, 42, 0.45)',
                                                color: '#ffffff',
                                                gap: '10px',
                                                fontWeight: 800,
                                                fontSize: '14px',
                                            }}
                                        >
                                            <div className="spinner" />
                                            <span>{isUpscaling ? 'Upscaling to crisp HD...' : 'Applying AI Edit...'}</span>
                                        </div>
                                    )}
                                </div>

                                {retouchCandidates.length > 1 && (
                                    <div
                                        style={{
                                            display: 'flex',
                                            gap: '6px',
                                            marginTop: '8px',
                                            marginBottom: '2px',
                                        }}
                                    >
                                        {retouchCandidates.map((cand, idx) => {
                                            const active = idx === activeCandidateIdx;
                                            const score = candidateScores[idx];
                                            const scoreShown = candidateScoresVerified[idx] === true;
                                            const topScore = candidateScores.length ? Math.max(...candidateScores) : null;
                                            const isBest =
                                                dailyMode === 'retouch' &&
                                                topScore !== null &&
                                                score === topScore &&
                                                candidateScores.indexOf(topScore) === idx;
                                            const label = isBest
                                                ? `✨ Best Pick${scoreShown && score ? ` · ${score}` : ''}`
                                                : `Option ${idx + 1}${scoreShown && score ? ` · ${score}` : ''}`;
                                            return (
                                                <button
                                                    key={cand.id || idx}
                                                    type="button"
                                                    onClick={() => {
                                                        setActiveCandidateIdx(idx);
                                                        setGeneratedImage(cand);
                                                    }}
                                                    style={{
                                                        flex: 1,
                                                        padding: '7px 10px',
                                                        borderRadius: '9px',
                                                        border: active ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                        background: active ? '#f3e8ff' : '#ffffff',
                                                        color: active ? '#4c1d95' : '#4b5563',
                                                        fontSize: '11.5px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    {label}
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}

                                {liveTextOverlay && (
                                    <div
                                        style={{
                                            padding: '10px 12px',
                                            borderRadius: '11px',
                                            background: '#faf7ff',
                                            border: '1px solid #e4dcf2',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: '8px',
                                        }}
                                    >
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                            <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#571c86' }}>
                                                ✏️ Live Headline Overlay (0 credits to edit)
                                            </span>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                                                {(['top', 'center', 'bottom'] as CarouselTextPosition[]).map((pos) => (
                                                    <button
                                                        key={pos}
                                                        type="button"
                                                        onClick={() => setOverlayPosition(pos)}
                                                        style={{
                                                            padding: '3px 7px',
                                                            borderRadius: '6px',
                                                            border: overlayPosition === pos ? '1.5px solid #571c86' : '1px solid #d8ccf0',
                                                            background: overlayPosition === pos ? '#571c86' : '#ffffff',
                                                            color: overlayPosition === pos ? '#ffffff' : '#374151',
                                                            fontSize: '10.5px',
                                                            fontWeight: 700,
                                                            cursor: 'pointer',
                                                            textTransform: 'capitalize',
                                                        }}
                                                    >
                                                        {pos}
                                                    </button>
                                                ))}
                                                <button
                                                    type="button"
                                                    onClick={() => setOverlayFontScale((s) => Math.max(0.8, Number((s - 0.1).toFixed(2))))}
                                                    style={{
                                                        padding: '3px 7px',
                                                        borderRadius: '6px',
                                                        border: '1px solid #d8ccf0',
                                                        background: '#ffffff',
                                                        color: '#374151',
                                                        fontSize: '10.5px',
                                                        fontWeight: 800,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    A-
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => setOverlayFontScale((s) => Math.min(1.3, Number((s + 0.1).toFixed(2))))}
                                                    style={{
                                                        padding: '3px 7px',
                                                        borderRadius: '6px',
                                                        border: '1px solid #d8ccf0',
                                                        background: '#ffffff',
                                                        color: '#374151',
                                                        fontSize: '10.5px',
                                                        fontWeight: 800,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    A+
                                                </button>
                                            </div>
                                        </div>
                                        <input
                                            type="text"
                                            value={activeHeadline}
                                            onChange={(e) => setActiveHeadline(e.target.value)}
                                            placeholder="Type or edit headline (leave blank for photo-only)..."
                                            maxLength={90}
                                            style={{
                                                width: '100%',
                                                padding: '7px 10px',
                                                borderRadius: '8px',
                                                border: '1px solid #d8ccf0',
                                                fontSize: '12.5px',
                                                fontWeight: 600,
                                                color: '#111827',
                                            }}
                                        />
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center', justifyContent: 'space-between' }}>
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                                {TEXT_DESIGN_STYLES.map((st) => {
                                                    const active = textDesignStyleId === st.id;
                                                    return (
                                                        <button
                                                            key={st.id}
                                                            type="button"
                                                            onClick={() => setTextDesignStyleId(st.id)}
                                                            style={{
                                                                padding: '3px 8px',
                                                                borderRadius: '999px',
                                                                border: active ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                                                background: active ? '#571c86' : '#ffffff',
                                                                color: active ? '#ffffff' : '#374151',
                                                                fontSize: '10.5px',
                                                                fontWeight: 700,
                                                                cursor: 'pointer',
                                                            }}
                                                        >
                                                            {st.label}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                            {user && generatedImage && (
                                                <button
                                                    type="button"
                                                    onClick={handleSavePostToLibrary}
                                                    disabled={isSavingLibrary}
                                                    style={{
                                                        padding: '4px 10px',
                                                        borderRadius: '8px',
                                                        border: '1px solid #571c86',
                                                        background: '#571c86',
                                                        color: '#ffffff',
                                                        fontSize: '10.5px',
                                                        fontWeight: 700,
                                                        cursor: isSavingLibrary ? 'wait' : 'pointer',
                                                        whiteSpace: 'nowrap',
                                                    }}
                                                >
                                                    {isSavingLibrary
                                                        ? 'Saving...'
                                                        : editingLibraryId
                                                          ? '💾 Save Changes to Library'
                                                          : '💾 Save to Library'}
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                )}

                                <PhotoFinishBar value={photoFinish} onChange={setPhotoFinish} />
                                {user && generatedImage && !liveTextOverlay && (
                                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                        <button
                                            type="button"
                                            onClick={handleSavePostToLibrary}
                                            disabled={isSavingLibrary}
                                            style={{
                                                padding: '5px 11px',
                                                borderRadius: '8px',
                                                border: '1px solid #571c86',
                                                background: '#faf5ff',
                                                color: '#571c86',
                                                fontSize: '11px',
                                                fontWeight: 700,
                                                cursor: isSavingLibrary ? 'wait' : 'pointer',
                                            }}
                                        >
                                            {isSavingLibrary ? 'Saving...' : '💾 Save Photo Finish to Library'}
                                        </button>
                                    </div>
                                )}

                                {/* Caption & Hashtags Box */}
                                <div
                                    style={{
                                        padding: '14px',
                                        borderRadius: '12px',
                                        background: '#faf7ff',
                                        border: '1px solid #e4dcf2',
                                    }}
                                >
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                                        <span style={{ fontSize: '12.5px', fontWeight: 800, color: '#4c1d95' }}>
                                            ✍️ Ready-to-Paste Caption
                                        </span>
                                        <div style={{ display: 'flex', gap: '6px' }}>
                                            <button
                                                type="button"
                                                onClick={handleRegenerateCaption}
                                                disabled={isRegeneratingCaption}
                                                style={{
                                                    padding: '5px 10px',
                                                    borderRadius: '8px',
                                                    border: '1px solid #d8ccf0',
                                                    background: '#ffffff',
                                                    color: '#571c86',
                                                    fontSize: '11.5px',
                                                    fontWeight: 700,
                                                    cursor: isRegeneratingCaption ? 'wait' : 'pointer',
                                                }}
                                            >
                                                {isRegeneratingCaption ? 'Writing...' : '🔄 New Caption'}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={handleCopyCaption}
                                                style={{
                                                    padding: '5px 12px',
                                                    borderRadius: '8px',
                                                    border: 'none',
                                                    background: '#571c86',
                                                    color: '#ffffff',
                                                    fontSize: '11.5px',
                                                    fontWeight: 700,
                                                    cursor: 'pointer',
                                                }}
                                            >
                                                📋 Copy Caption &amp; Tags
                                            </button>
                                        </div>
                                    </div>
                                    <textarea
                                        value={caption}
                                        onChange={(e) => setCaption(e.target.value)}
                                        rows={5}
                                        style={{
                                            width: '100%',
                                            padding: '10px',
                                            borderRadius: '8px',
                                            border: '1px solid #d8ccf0',
                                            background: '#ffffff',
                                            fontSize: '13px',
                                            color: '#111827',
                                            lineHeight: 1.5,
                                            fontFamily: 'inherit',
                                        }}
                                    />
                                    {hashtags.length > 0 && (
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '8px' }}>
                                            {hashtags.map((tag, i) => (
                                                <span
                                                    key={`${tag}_${i}`}
                                                    style={{
                                                        padding: '3px 8px',
                                                        borderRadius: '999px',
                                                        background: '#f3e8ff',
                                                        color: '#571c86',
                                                        fontSize: '11.5px',
                                                        fontWeight: 700,
                                                    }}
                                                >
                                                    {tag}
                                                </span>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            </>
                        ) : (
                            <div
                                style={{
                                    minHeight: '340px',
                                    borderRadius: '12px',
                                    background: '#faf8fd',
                                    border: '2px dashed #e4dcf2',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    padding: '28px',
                                    textAlign: 'center',
                                    color: '#6b7280',
                                }}
                            >
                                <div style={{ fontSize: '36px', marginBottom: '10px' }}>📱</div>
                                <strong style={{ fontSize: '15px', color: '#111827' }}>
                                    Your Daily Post &amp; Caption will appear here
                                </strong>
                                <p style={{ fontSize: '13px', maxWidth: '340px', marginTop: '6px', lineHeight: 1.5 }}>
                                    Pick a platform, enter a topic (or tap <strong>✨ Suggest Idea</strong>), and click <strong>Generate Daily Post</strong>.
                                </p>
                            </div>
                        )}
                    </div>
                </div>
                )}
            </div>
            {showMagicEditModal && generatedImage && (
                <MagicStudioModal
                    image={generatedImage}
                    onConfirm={handleConfirmMagicEdit}
                    onCancel={() => setShowMagicEditModal(false)}
                />
            )}
        </div>
    );
};
