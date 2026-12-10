import React, { FC, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { GoogleGenAI } from '@google/genai';
import { toast } from 'react-toastify';
import { ColorsState, ImageAsset, LogoState, PreferencesState, SavedCharacter } from '../../types';
import { editImage, generateDesign } from '../../core/services/ai-providers/gemini';
import { fileToBase64 } from '../../shared/utils/image-utils';
import { fetchTranscript } from '../../shared/utils/youtube-utils';
import { optimizeImage } from '../../core/processors/image';
import { apiRequest } from '../../lib/api';
import {
    CarouselTextPosition,
    getOverlayThemeSpec,
    renderCarouselSlideWithOverlay,
} from './carouselOverlayRenderer';
import { useAuth } from '../../contexts/AuthContext';
import { CREDIT_COSTS, deductCredits, hasEnoughCredits } from '../../services/payments/creditService';
import { triggerOutOfCreditsModal } from '../modals/OutOfCreditsModal';
import {
    saveImageToLibrary,
    SavedCarouselRecord,
    saveCarouselDeck,
    fetchCarouselDecks,
    deleteCarouselDeck,
    getAuthedLibraryFileUrl,
} from '../../services/libraryService';
import { exportOrShareImage, exportOrShareImages, isNativeApp, notifySavedOnDevice } from '../../lib/capacitor';
import { GenerationProgress } from '../design/GenerationProgress';

interface CarouselSlidePlan {
    slideNumber: number;
    role: string;
    headline: string;
    subtext: string;
    visualScene: string;
    customPhoto?: ImageAsset;
}

interface GeneratedCarouselSlide extends CarouselSlidePlan {
    image?: ImageAsset;
    error?: string;
    hasLiveOverlay?: boolean;
}

interface CarouselBuilderProps {
    ai: GoogleGenAI;
    savedCharacters: SavedCharacter[];
    logo: LogoState;
    colors: ColorsState;
    preferences: PreferencesState;
    brandChannelName?: string;
    brandNicheBio?: string;
}

const CAROUSEL_FORMATS: { id: string; label: string; aspectRatio: '4:5' | '9:16' | '1:1' }[] = [
    { id: 'ig_4x5', label: 'Instagram 4:5', aspectRatio: '4:5' },
    { id: 'tiktok_9x16', label: 'TikTok Photo 9:16', aspectRatio: '9:16' },
    { id: 'linkedin_1x1', label: 'LinkedIn 1:1', aspectRatio: '1:1' },
];

interface CarouselStyleTemplate {
    id: string;
    label: string;
    emoji: string;
    previewBg: string;
    previewAccent: string;
    headlineColor: string;
    subtextColor: string;
    headlineFont: string;
    prefStyle: string;
    directive: string;
}

const CAROUSEL_STYLE_TEMPLATES: CarouselStyleTemplate[] = [
    {
        id: 'editorial_photo',
        label: 'Editorial Photo',
        emoji: '📸',
        previewBg: 'linear-gradient(135deg, #1f1630 0%, #571c86 100%)',
        previewAccent: '#f5d0fe',
        headlineColor: '#FFFFFF',
        subtextColor: '#F3E8FF',
        headlineFont: 'Montserrat',
        prefStyle: 'Modern Minimalist',
        directive: 'Full-bleed cinematic real-world photography with shallow depth of field, subtle dark vignette behind bold crisp white sans-serif typography, luxury creator aesthetic.',
    },
    {
        id: 'dark_luxury',
        label: 'Dark Luxury',
        emoji: '🖤',
        previewBg: 'linear-gradient(135deg, #09090b 0%, #27272a 100%)',
        previewAccent: '#fbbf24',
        headlineColor: '#FFFFFF',
        subtextColor: '#FDE68A',
        headlineFont: 'Montserrat',
        prefStyle: 'Luxury Dark',
        directive: 'Moody high-contrast obsidian dark studio lighting, rim-lit cinematic portrait, ultra-clean white & subtle warm gold editorial typography, Iman Gadzhi / luxury brand magazine feel.',
    },
    {
        id: 'clean_card',
        label: 'Clean Card',
        emoji: '📝',
        previewBg: 'linear-gradient(135deg, #fafaf9 0%, #ede9fe 100%)',
        previewAccent: '#111827',
        headlineColor: '#111827',
        subtextColor: '#4B5563',
        headlineFont: 'Inter',
        prefStyle: 'Modern Minimalist',
        directive: 'Ultra-clean bright editorial social card layout on warm off-white/cream paper aesthetic with sharp black bold typography on top and a crisp rounded lifestyle photo of the creator framed neatly below, Apple Notes / modern founder carousel look.',
    },
    {
        id: 'viral_pop',
        label: 'Viral Pop',
        emoji: '⚡',
        previewBg: 'linear-gradient(135deg, #4f46e5 0%, #ec4899 100%)',
        previewAccent: '#fef08a',
        headlineColor: '#FFFFFF',
        subtextColor: '#FEF08A',
        headlineFont: 'Montserrat',
        prefStyle: 'Bold & Vibrant',
        directive: 'High-energy viral creator visual with punchy studio lighting, vibrant color contrast, bold oversized headline with high-visibility yellow/accent highlight words, maximum scroll-stopping power.',
    },
    {
        id: 'magazine',
        label: 'Magazine',
        emoji: '📰',
        previewBg: 'linear-gradient(135deg, #292524 0%, #78350f 100%)',
        previewAccent: '#fed7aa',
        headlineColor: '#FFFFFF',
        subtextColor: '#FFEDD5',
        headlineFont: 'Playfair Display',
        prefStyle: 'Editorial Magazine',
        directive: 'High-fashion GQ / Vogue editorial magazine spread layout with warm 35mm film color grading, refined serif headline + crisp minimalist subtitle, authentic candid portrait photography.',
    },
];

const CAROUSEL_STORY_ANGLES: string[] = [
    'Personal confession with an unexpected plot twist (start in the middle of a real moment)',
    'Spicy unpopular opinion / myth-buster that challenges mainstream advice',
    'A painful mistake or failure and the exact turning point that fixed it',
    'Before vs. After transformation story showing one specific mindset shift',
    'Fascinating human psychology / subtle social behavior people instantly recognize',
    'Behind-the-scenes reality check (what people think vs. what actually happens)',
    'The quiet, invisible habit silently holding most people back',
    'A single vivid conversation or moment that changed everything',
    'Brutally honest Expectation vs. Reality breakdown people will share with friends',
    'Things I stopped doing that unexpectedly improved my life/results',
    'A tiny, hyper-specific daily detail with huge compounding payoff',
    'Raw advice I wish someone had told me 5 years ago',
    'Why most people quit right before the breakthrough (and what changes)',
    'A real 30-day experiment and the surprising outcome nobody expects',
    'Subtle green flags vs. red flags told through a relatable mini-story',
    'A counter-intuitive shortcut or rule that sounds wrong until you try it',
];

const BROAD_CREATIVE_DOMAINS: string[] = [
    'confidence, presence & social charisma',
    'modern relationships, dating & attraction psychology',
    'money mindset, career leaps & smart wealth habits',
    'creative entrepreneurship, content & building an audience',
    'mental clarity, overthinking & protecting your peace',
    'fitness, energy & physical glow-up habits',
    'friendships, boundaries & reading people',
    'travel, solo adventures & stepping out of your comfort zone',
    'style, first impressions & quiet luxury aesthetics',
    'focus, deep work & beating burnout without hustle culture',
];

const buildCarouselStoryPrompt = (params: {
    formatLabel: string;
    slideCount: number;
    topic: string;
    creatorContext: string;
}) => {
    const { formatLabel, slideCount, topic, creatorContext } = params;
    const arcGuide =
        slideCount === 3
            ? `3-SLIDE STORY ARC (every slide must advance the story — ZERO filler slides):
- Slide 1 ("Hook & Setup"): Scroll-stopping opening line that drops the reader straight into a real moment, tension, or bold promise. Subtext sets up the curiosity gap so they MUST swipe.
- Slide 2 ("The Shift"): The turning point / core realization or specific real-world move that changes everything. Must directly continue Slide 1's narrative — NEVER repeat Slide 1's words or cram a whole list into one sentence.
- Slide 3 ("The Payoff"): The strongest climax, twist, or unforgettable takeaway that completes the story. Tuck a natural 4-6 word CTA at the very end of the subtext (e.g. "Save this before your next one."). NEVER make Slide 3 a lazy generic "Want more? Save and follow." slide!`
            : `5-SLIDE STORY ARC (every slide must advance the story — ZERO filler slides):
- Slide 1 ("Hook & Opening"): Scroll-stopping opening that drops the reader into the tension or bold promise. Subtext creates an irresistible swipe pull.
- Slide 2 ("The Problem / Tension"): The relatable mistake, struggle, or backstory that makes the reader nod "that's me."
- Slide 3 ("The Turning Point"): The unexpected shift, rule, or real-world moment that flips the situation.
- Slide 4 ("The Deep Payoff"): The concrete example, proof, or exact move that hits hardest and delivers real value.
- Slide 5 ("The Climax & Takeaway"): The unforgettable closing lesson or twist that ties back to Slide 1. Tuck a natural 4-6 word CTA at the very end of the subtext (e.g. "Save this so you actually use it."). NEVER waste Slide 5 on an empty "Want more? Save and follow." slide!`;

    return `You are an elite viral social media storyteller for ${formatLabel}.
Turn this creator's idea into a gripping, cohesive ${slideCount}-slide STORY carousel where each slide flows seamlessly into the next like pages of a story: "${topic}".
Creator context: ${creatorContext}.

${arcGuide}

STRICT STORYTELLING RULES:
1. CONTINUOUS NARRATIVE: Slide 2 must feel like the next sentence/chapter after Slide 1, Slide 3 after Slide 2, etc. Reading all headlines in order must read like one connected, punchy story.
2. ZERO REPETITION: Never repeat the same phrase or premise across two slides.
3. MATCH THE BEAT COUNT: Do NOT promise "3 tricks" or "5 steps" in Slide 1 unless each trick/step actually gets its own dedicated slide. If there are ${slideCount} slides, craft a story arc that fits ${slideCount} beats cleanly.
4. PUNCHY & HUMAN: Headlines max 7-9 words, conversational, emotional, specific. Subtext 1-2 short punchy lines (max 18 words) that deepen the moment. ZERO AI clichés ("unleash", "elevate", "game-changer", "unlock", "master the art", "want more? save and follow").
5. VISUAL STORY PROGRESSION: Give each slide a distinct, cinematic real-world photo scene ("visualScene") featuring the same creator in the same cohesive visual world, progressing visually from opening moment → middle action → closing payoff.

Return STRICT JSON only (no markdown fences):
{
  "slides": [
    {"slideNumber": 1, "role": "Hook & Opening", "headline": "Punchy story headline", "subtext": "Short vivid continuation line", "visualScene": "Specific real-world photo direction featuring the creator"}
  ],
  "caption": "Engaging first-person story caption that expands on the carousel and invites comments/saves",
  "hashtags": ["#storytelling", "#creator", "#tips"]
}`;
};

export const CarouselBuilder: FC<CarouselBuilderProps> = ({
    ai,
    savedCharacters,
    logo,
    colors,
    preferences,
    brandChannelName,
    brandNicheBio,
}) => {
    const { user, refreshCredits } = useAuth();
    const [formatId, setFormatId] = useState<string>('ig_4x5');
    const [templateId, setTemplateId] = useState<string>('editorial_photo');
    const [lockStyleToSlide1, setLockStyleToSlide1] = useState<boolean>(true);
    const [useBrandColors, setUseBrandColors] = useState<boolean>(false);
    const [liveEditableText, setLiveEditableText] = useState<boolean>(true);
    const [creatorHandle, setCreatorHandle] = useState<string>(() =>
        brandChannelName ? `@${brandChannelName.replace(/^@/, '').replace(/\s+/g, '').toLowerCase()}` : ''
    );
    const [showSwipeCue, setShowSwipeCue] = useState<boolean>(true);
    const [textPosition, setTextPosition] = useState<CarouselTextPosition>('bottom');
    const [fontScale, setFontScale] = useState<number>(1);
    const [isImportingYt, setIsImportingYt] = useState<boolean>(false);
    const [showYtImportBox, setShowYtImportBox] = useState<boolean>(false);
    const [ytImportUrl, setYtImportUrl] = useState<string>('');
    const [slideCount, setSlideCount] = useState<3 | 5>(5);
    const [reloadingSlideIdx, setReloadingSlideIdx] = useState<number | null>(null);
    const [fixingTextSlideIdx, setFixingTextSlideIdx] = useState<number | null>(null);
    const touchStartXRef = useRef<number | null>(null);
    const previewSectionRef = useRef<HTMLDivElement>(null);
    const slidePhotoInputRef = useRef<HTMLInputElement>(null);
    const pendingSlidePhotoIdxRef = useRef<number | null>(null);
    const [topic, setTopic] = useState<string>('');
    const [selectedPhotos, setSelectedPhotos] = useState<ImageAsset[]>(() =>
        savedCharacters.length === 1 ? savedCharacters[0].photos : []
    );
    const [isSuggesting, setIsSuggesting] = useState(false);
    const [isDrafting, setIsDrafting] = useState(false);
    const [draftSlides, setDraftSlides] = useState<CarouselSlidePlan[]>([]);
    const [useExactDraftWords, setUseExactDraftWords] = useState(false);
    const [isGenerating, setIsGenerating] = useState(false);
    const generatingRef = useRef(false);
    const [progressText, setProgressText] = useState('');
    const [progressStep, setProgressStep] = useState(0);
    const [progressElapsedSec, setProgressElapsedSec] = useState(0);
    const progressStartedAtRef = useRef(0);
    const [slides, setSlides] = useState<GeneratedCarouselSlide[]>([]);
    const [activeSlideIdx, setActiveSlideIdx] = useState(0);
    const [caption, setCaption] = useState('');
    const [hashtags, setHashtags] = useState<string[]>([]);
    const [isExporting, setIsExporting] = useState(false);
    const [savedDecks, setSavedDecks] = useState<SavedCarouselRecord[]>([]);
    const [showSavedDecks, setShowSavedDecks] = useState(false);
    const [isLoadingSavedDecks, setIsLoadingSavedDecks] = useState(false);
    const [isSavingLibrary, setIsSavingLibrary] = useState(false);
    const [currentDeckId, setCurrentDeckId] = useState<string | null>(null);
    const currentDeckIdRef = useRef<string | null>(null);
    const savedBgUrlsRef = useRef<Record<number, string>>({});
    // Library ids per slide, so regenerating/editing replaces the saved copy
    // instead of piling duplicate "Carousel Slide N" items into My Library.
    const savedSlideIdsRef = useRef<Record<number, string>>({});
    const savedBgIdsRef = useRef<Record<number, string>>({});

    const refreshSavedDecksList = async () => {
        if (!user) return;
        setIsLoadingSavedDecks(true);
        try {
            const res = await fetchCarouselDecks();
            setSavedDecks(Array.isArray(res?.decks) ? res.decks : []);
        } catch {
            // silent when offline
        } finally {
            setIsLoadingSavedDecks(false);
        }
    };

    const autoSelectedCharRef = useRef<boolean>(false);
    const syncedHandleRef = useRef<boolean>(false);

    useEffect(() => {
        if (!isGenerating) return;
        const interval = window.setInterval(() => {
            setProgressElapsedSec(Math.round((Date.now() - progressStartedAtRef.current) / 1000));
        }, 1000);
        return () => window.clearInterval(interval);
    }, [isGenerating]);

    useEffect(() => {
        if (brandChannelName && !creatorHandle && !syncedHandleRef.current) {
            syncedHandleRef.current = true;
            setCreatorHandle(`@${brandChannelName.replace(/^@/, '').replace(/\s+/g, '').toLowerCase()}`);
        }
    }, [brandChannelName, creatorHandle]);

    useEffect(() => {
        if (savedCharacters.length === 1 && !autoSelectedCharRef.current) {
            autoSelectedCharRef.current = true;
            setSelectedPhotos((prev) => (prev.length === 0 ? savedCharacters[0].photos : prev));
        }
    }, [savedCharacters]);

    useEffect(() => {
        if (user) {
            refreshSavedDecksList();
        }
    }, [user]);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const angleCursorRef = useRef<number>(Math.floor(Math.random() * CAROUSEL_STORY_ANGLES.length));
    const domainCursorRef = useRef<number>(Math.floor(Math.random() * BROAD_CREATIVE_DOMAINS.length));
    const recentTopicsRef = useRef<string[]>([]);

    const selectedFormat = CAROUSEL_FORMATS.find((f) => f.id === formatId) || CAROUSEL_FORMATS[0];
    const selectedTemplate = CAROUSEL_STYLE_TEMPLATES.find((t) => t.id === templateId) || CAROUSEL_STYLE_TEMPLATES[0];

    const selectedCarouselProfiles = savedCharacters.filter((c) =>
        selectedPhotos.some((p) => p.characterId === c.id)
    );
    const activeCarouselNiche = [
        selectedCarouselProfiles
            .map((c) => (c.niche?.trim() ? `${c.name}: ${c.niche.trim()}` : ''))
            .filter(Boolean)
            .join(' | '),
        (brandNicheBio || '').trim(),
        (brandChannelName || '').trim() ? `Brand: ${brandChannelName!.trim()}` : '',
    ]
        .filter(Boolean)
        .join(' · ');
    const shortProfileBadgeLabel =
        selectedCarouselProfiles.find((c) => c.niche?.trim())?.niche?.trim() ||
        (brandNicheBio || '').trim() ||
        selectedCarouselProfiles.map((c) => c.name).join(', ') ||
        (brandChannelName || '').trim();

    const toggleCharacter = (char: SavedCharacter) => {
        const exists = selectedPhotos.some((p) => p.characterId === char.id);
        if (exists) {
            setSelectedPhotos((prev) => prev.filter((p) => p.characterId !== char.id));
        } else {
            setSelectedPhotos((prev) => [...prev, ...char.photos]);
        }
    };

    const handleUploadPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const { base64, mimeType } = await fileToBase64(file);
            const asset: ImageAsset = {
                id: `carousel_face_${Date.now()}`,
                base64,
                mimeType,
                url: `data:${mimeType};base64,${base64}`,
            };
            setSelectedPhotos((prev) => [...prev, asset]);
            toast.success('Face photo added to carousel!');
        } catch {
            toast.error('Could not read photo.');
        } finally {
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    };

    const handleSuggestTopic = async () => {
        if (isSuggesting || isGenerating) return;
        setIsSuggesting(true);
        try {
            // Rotate through distinct storytelling archetypes & domains on every tap so suggestions never repeat
            angleCursorRef.current = (angleCursorRef.current + 1 + Math.floor(Math.random() * 3)) % CAROUSEL_STORY_ANGLES.length;
            domainCursorRef.current = (domainCursorRef.current + 1 + Math.floor(Math.random() * 2)) % BROAD_CREATIVE_DOMAINS.length;
            const chosenAngle = CAROUSEL_STORY_ANGLES[angleCursorRef.current];
            const customNiche = activeCarouselNiche.trim();
            const topicDomain = customNiche
                ? `${customNiche} (tailor specifically to this creator profile, exploring a fresh, unexpected sub-angle within this niche)`
                : BROAD_CREATIVE_DOMAINS[domainCursorRef.current];
            const avoidBlock =
                recentTopicsRef.current.length > 0
                    ? `\nDO NOT repeat, rephrase, or stay on the same theme as any of these previous suggestions:\n- ${recentTopicsRef.current.slice(-8).join('\n- ')}`
                    : '';

            const res = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    contents: {
                        parts: [
                            {
                                text: `Brainstorm 1 ultra-creative, fresh, scroll-stopping ${slideCount}-slide STORY carousel topic for ${selectedFormat.label}.
Domain / Niche: ${topicDomain}
Storytelling Angle to use this time: ${chosenAngle}${avoidBlock}

Rules:
- Make it feel like a real human creator's viral post — specific, vivid, emotionally hooking, and curiosity-driven.
- It must naturally unfold as a ${slideCount}-slide story (not a boring generic listicle).
- BANNED clichés: "morning routine", "5 habits of successful people", "consistency is key", "unlock your potential", "level up your life", "productivity hacks".
- Return ONLY the plain 1-sentence topic/story premise (no quotes, no numbering, no markdown, no intro).`,
                            },
                        ],
                    },
                }),
            });
            const raw =
                res?.text ||
                res?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') ||
                '';
            const cleaned = raw.trim().replace(/^["']|["']$/g, '');
            if (cleaned) {
                recentTopicsRef.current = [...recentTopicsRef.current.slice(-9), cleaned];
                setTopic(cleaned);
                toast.success('Fresh story topic ready!');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not suggest a topic.');
        } finally {
            setIsSuggesting(false);
        }
    };

    const handleImportYouTubeToCarousel = async (overrideUrl?: string) => {
        if (isImportingYt || isDrafting || isGenerating) return;
        const candidateUrl = (overrideUrl || ytImportUrl || topic).trim();
        if (!/(?:youtube\.com|youtu\.be)/i.test(candidateUrl)) {
            setShowYtImportBox(true);
            return;
        }
        setIsImportingYt(true);
        try {
            const [metaRes, transcriptRes] = await Promise.allSettled([
                fetch(`https://noembed.com/embed?url=${encodeURIComponent(candidateUrl)}`).then((r) => (r.ok ? r.json() : null)),
                fetchTranscript(candidateUrl).catch(() => null),
            ]);
            const videoTitle =
                metaRes.status === 'fulfilled' && metaRes.value?.title
                    ? String(metaRes.value.title).trim()
                    : 'YouTube Video Breakdown';
            const transcript =
                transcriptRes.status === 'fulfilled' && transcriptRes.value
                    ? transcriptRes.value.slice(0, 7500)
                    : '';

            const promptContext = transcript
                ? `${videoTitle}\n\nVideo Transcript Highlights:\n${transcript}`
                : videoTitle;

            const planRes = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    contents: {
                        parts: [
                            {
                                text: buildCarouselStoryPrompt({
                                    formatLabel: selectedFormat.label,
                                    slideCount,
                                    topic: promptContext,
                                    creatorContext: activeCarouselNiche || 'personal creator',
                                }),
                            },
                        ],
                    },
                }),
            });

            const raw =
                planRes?.text ||
                planRes?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') ||
                '';
            const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
            const match = cleaned.match(/\{[\s\S]*\}/);
            const parsed = JSON.parse((match ? match[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1'));

            const planned: CarouselSlidePlan[] = (Array.isArray(parsed.slides) ? parsed.slides : [])
                .slice(0, slideCount)
                .map((s: any, idx: number) => ({
                    slideNumber: idx + 1,
                    role: String(s?.role || (idx === 0 ? 'Hook Cover' : idx === slideCount - 1 ? 'Call to Action' : `Point ${idx}`)),
                    headline: String(s?.headline || `Slide ${idx + 1}`).trim(),
                    subtext: String(s?.subtext || '').trim(),
                    visualScene: String(s?.visualScene || videoTitle).trim(),
                }));

            if (planned.length === 0) throw new Error('Could not build slides from this YouTube video.');
            setTopic(videoTitle);
            setDraftSlides(planned);
            setUseExactDraftWords(true);
            setShowYtImportBox(false);
            setYtImportUrl('');
            if (parsed.caption) setCaption(String(parsed.caption).trim());
            if (Array.isArray(parsed.hashtags)) {
                setHashtags(
                    parsed.hashtags
                        .map((h: any) => String(h).trim())
                        .filter(Boolean)
                        .map((h: string) => (h.startsWith('#') ? h : `#${h}`))
                );
            }
            toast.success(`Imported ${planned.length} story slides from YouTube! Edit freely before generating.`);
        } catch (err: any) {
            toast.error(err?.message || 'Could not import YouTube video right now.');
        } finally {
            setIsImportingYt(false);
        }
    };

    const handleDraftFromIdea = async () => {
        if (isDrafting || isGenerating) return;
        if (!topic.trim()) {
            toast.warning('Write your idea in the box above first, then click Draft Slides.');
            return;
        }
        if (/(?:youtube\.com|youtu\.be)/i.test(topic.trim())) {
            await handleImportYouTubeToCarousel(topic.trim());
            return;
        }
        setIsDrafting(true);
        try {
            const planRes = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    contents: {
                        parts: [
                            {
                                text: buildCarouselStoryPrompt({
                                    formatLabel: selectedFormat.label,
                                    slideCount,
                                    topic: topic.trim(),
                                    creatorContext: activeCarouselNiche || 'personal creator',
                                }),
                            },
                        ],
                    },
                }),
            });

            const raw =
                planRes?.text ||
                planRes?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') ||
                '';
            const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
            const match = cleaned.match(/\{[\s\S]*\}/);
            const parsed = JSON.parse((match ? match[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1'));

            const planned: CarouselSlidePlan[] = (Array.isArray(parsed.slides) ? parsed.slides : [])
                .slice(0, slideCount)
                .map((s: any, idx: number) => ({
                    slideNumber: idx + 1,
                    role: String(s?.role || (idx === 0 ? 'Hook Cover' : idx === slideCount - 1 ? 'Call to Action' : `Point ${idx}`)),
                    headline: String(s?.headline || `Slide ${idx + 1}`).trim(),
                    subtext: String(s?.subtext || '').trim(),
                    visualScene: String(s?.visualScene || topic.trim()).trim(),
                }));

            if (planned.length === 0) throw new Error('Could not draft slides.');
            setDraftSlides(planned);
            setUseExactDraftWords(true);
            if (parsed.caption) setCaption(String(parsed.caption).trim());
            if (Array.isArray(parsed.hashtags)) {
                setHashtags(
                    parsed.hashtags
                        .map((h: any) => String(h).trim())
                        .filter(Boolean)
                        .map((h: string) => (h.startsWith('#') ? h : `#${h}`))
                );
            }
            toast.success(`Drafted ${planned.length} slides for free — edit any wording below, then click Generate!`);
        } catch (err: any) {
            toast.error(err?.message || 'Could not draft slides right now.');
        } finally {
            setIsDrafting(false);
        }
    };

    const handleOpenOwnWords = () => {
        const lines = topic
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
        const initial: CarouselSlidePlan[] = Array.from({ length: slideCount }, (_, idx) => {
            const existing = draftSlides[idx];
            const fromLine = lines[idx] || '';
            return {
                slideNumber: idx + 1,
                role: idx === 0 ? 'Hook Cover' : idx === slideCount - 1 ? 'Call to Action' : `Slide ${idx + 1}`,
                headline: existing?.headline || fromLine || '',
                subtext: existing?.subtext || '',
                visualScene: existing?.visualScene || topic.trim() || 'Clean modern creator lifestyle photo',
            };
        });
        setDraftSlides(initial);
        setUseExactDraftWords(true);
    };

    const updateDraftSlide = (idx: number, field: 'headline' | 'subtext', value: string) => {
        setDraftSlides((prev) => prev.map((s, i) => (i === idx ? { ...s, [field]: value } : s)));
    };

    const handleAddDraftSlide = () => {
        if (draftSlides.length >= 7) return;
        setDraftSlides((prev) => [
            ...prev,
            {
                slideNumber: prev.length + 1,
                role: 'Extra Point',
                headline: '',
                subtext: '',
                visualScene: topic.trim() || 'Clean modern creator lifestyle photo',
            },
        ]);
    };

    const handleRemoveDraftSlide = (idx: number) => {
        if (draftSlides.length <= 2) return;
        setDraftSlides((prev) =>
            prev.filter((_, i) => i !== idx).map((s, i) => ({ ...s, slideNumber: i + 1 }))
        );
    };

    const handleAttachSlidePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        const targetIdx = pendingSlidePhotoIdxRef.current;
        pendingSlidePhotoIdxRef.current = null;
        e.target.value = '';
        if (!file || targetIdx === null) return;
        try {
            const { base64, mimeType } = await fileToBase64(file);
            const photoAsset: ImageAsset = {
                id: `carousel_slide_photo_${targetIdx}_${Date.now()}`,
                base64,
                mimeType,
                url: `data:${mimeType};base64,${base64}`,
            };
            setDraftSlides((prev) =>
                prev.map((s, i) => (i === targetIdx ? { ...s, customPhoto: photoAsset } : s))
            );
            toast.success(`Attached real photo to Slide ${targetIdx + 1}!`);
        } catch (err: any) {
            toast.error(err?.message || 'Could not read slide photo.');
        }
    };

    const auditCarouselSlide = async (
        slideImg: ImageAsset,
        expectedHeadline: string,
        expectedSubtext: string,
        referencePhoto: ImageAsset | null,
        checkText: boolean
    ): Promise<{ passed: boolean; reason: string }> => {
        try {
            const tiny = await optimizeImage(slideImg.base64, slideImg.mimeType, {
                maxWidth: 768,
                maxHeight: 768,
                quality: 0.85,
                maxSizeKB: 350,
                format: 'image/jpeg',
            });
            const expectedLines = checkText
                ? [
                    expectedHeadline ? `Headline: "${expectedHeadline}"` : '',
                    expectedSubtext ? `Subtext: "${expectedSubtext}"` : '',
                ]
                    .filter(Boolean)
                    .join(' | ')
                : '';

            const gates: string[] = [];
            if (referencePhoto?.base64) {
                gates.push('Identity Match: the person must unmistakably be the SAME real person as IMAGE A (same face, skin tone, hair, gender and body build) — not a different person or a plastic AI face.');
            }
            gates.push('Anatomy & Artifacts: no warped hands/eyes, no melted objects, no garbled pseudo-text anywhere on the image.');
            gates.push("Framing Completeness: if the subject's legs are part of the shot, BOTH feet must be fully inside the frame — FAIL on ankles, shins, knees or feet chopped by the frame edge (a deliberate clean crop at mid-thigh or waist is fine).");
            if (expectedLines) {
                gates.push(`Text Accuracy: inspect ALL visible text against expected text (${expectedLines}). FAIL ONLY if words are misspelled/garbled, a requested headline/subtext line is missing, text overlaps/covers the person's face, or letters are cut off at the edges.`);
            }
            const gateBlock = gates.map((g, i) => `${i + 1}. ${g}`).join('\n');

            const parts: any[] = [];
            if (referencePhoto?.base64) {
                parts.push({ text: 'IMAGE A — REAL REFERENCE PHOTO OF THE PERSON (ground-truth identity):' });
                parts.push({ inlineData: { data: referencePhoto.base64, mimeType: referencePhoto.mimeType } });
            }
            parts.push({ text: 'IMAGE B — CAROUSEL SLIDE OUTPUT TO AUDIT BEFORE DELIVERY:' });
            parts.push({ inlineData: { data: tiny.base64, mimeType: tiny.mimeType } });
            parts.push({
                text: `Audit IMAGE B before it is shown to the user.
Check these critical gates:
${gateBlock}

Only fail (passed: false) if there is a clear, noticeable defect in one of the gates above.
Return STRICT JSON only: {"passed":true,"reason":""} or {"passed":false,"reason":"1 sentence describing the concrete defect to fix"}`,
            });

            const res = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    contents: { parts },
                }),
            });
            const raw =
                res?.text ||
                res?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') ||
                '';
            const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
            const match = cleaned.match(/\{[\s\S]*\}/);
            const parsed = JSON.parse((match ? match[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1'));
            return {
                passed: parsed?.passed !== false,
                reason: typeof parsed?.reason === 'string' ? parsed.reason.trim() : '',
            };
        } catch {
            return { passed: true, reason: '' };
        }
    };

    const generateCarouselCaptionFromSlides = async (plannedSlides: CarouselSlidePlan[]) => {
        try {
            const summary = plannedSlides
                .map((s) => `Slide ${s.slideNumber}: ${s.headline}${s.subtext ? ` (${s.subtext})` : ''}`)
                .join('\n');
            const res = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    contents: {
                        parts: [
                            {
                                text: `Write an engaging, human, ready-to-post ${selectedFormat.label} caption and 4-6 hashtags for a carousel with these slides:\n${summary}\nCreator niche: ${activeCarouselNiche || 'personal creator'}.\nZero AI clichés. Return STRICT JSON only: {"caption":"...","hashtags":["#tag1","#tag2"]}`,
                            },
                        ],
                    },
                }),
            });
            const raw =
                res?.text ||
                res?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') ||
                '';
            const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
            const match = cleaned.match(/\{[\s\S]*\}/);
            const parsed = JSON.parse((match ? match[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1'));
            if (typeof parsed?.caption === 'string' && parsed.caption.trim()) {
                setCaption(parsed.caption.trim());
            }
            if (Array.isArray(parsed?.hashtags)) {
                setHashtags(
                    parsed.hashtags
                        .map((h: any) => String(h).trim())
                        .filter(Boolean)
                        .map((h: string) => (h.startsWith('#') ? h : `#${h}`))
                );
            }
        } catch {
            // Non-blocking
        }
    };

    const renderOneCarouselSlide = async (
        s: CarouselSlidePlan,
        totalCount: number,
        slide1Anchor: ImageAsset | null,
        activeColors: ColorsState,
        topicLabel: string,
        isReload = false
    ): Promise<ImageAsset> => {
        const useAnchor = lockStyleToSlide1 && s.slideNumber > 1 && slide1Anchor !== null;
        const refRules = useAnchor
            ? liveEditableText
                ? ` [REF_COPY_RULES: Copy ONLY the exact color palette, lighting grade, photography look, and visual mood from Slide 1 so all slides look like one cohesive deck. DO NOT copy Slide 1's scene, pose, or camera angle — create this slide's fresh text-free visual scene.]`
                : ` [REF_COPY_RULES: Copy ONLY the exact typography font family, text placement/box style, color palette, lighting grade, and visual layout grid from Slide 1 so this entire carousel looks like one cohesive professionally designed deck. DO NOT copy Slide 1's scene, pose, camera angle, or wording — create this slide's fresh visual scene and render ONLY this slide's exact headline & subtext.]`
            : '';
        const slidePhotos: ImageAsset[] = s.customPhoto
            ? [s.customPhoto, ...selectedPhotos.filter((p) => p.id !== s.customPhoto?.id)]
            : selectedPhotos;
        const customPhotoHint = s.customPhoto
            ? ' Design this slide cleanly around the attached uploaded real photo while preserving its subject, face, and outfit authentically.'
            : '';

        const negativeSpaceZone =
            textPosition === 'top' ? 'upper third' : textPosition === 'center' ? 'center area' : 'lower third';
        const textModeDirective = liveEditableText
            ? templateId === 'clean_card'
                ? 'Render ONLY pure, text-free editorial photography (ZERO text, ZERO words, ZERO letters anywhere on the image).'
                : `Render ONLY pure, text-free photography (STRICTLY ZERO text, ZERO letters, ZERO watermarks anywhere on the image) with clean uncluttered negative space in the ${negativeSpaceZone} so crisp headline typography can be placed cleanly over it.`
            : 'Crisp typo-free high-contrast typography';

        const baseBody = `CAROUSEL SLIDE ${s.slideNumber} OF ${totalCount} (${s.role}) for ${selectedFormat.label} about "${topicLabel}". VISUAL TEMPLATE: ${selectedTemplate.directive} Visual scene: ${s.visualScene}.${customPhotoHint}${isReload ? ` Fresh composition variation #${Date.now() % 97}.` : ''} ${textModeDirective}, 100% real face & physique lock.${refRules}`;
        const generateSlide = (bodyText: string) =>
            generateDesign(
                ai,
                slidePhotos,
                logo,
                activeColors,
                {
                    ...preferences,
                    variations: 1,
                    style: selectedTemplate.prefStyle || preferences.style || 'Modern Minimalist',
                },
                'daily_post',
                null,
                `Slide ${s.slideNumber}/${totalCount} (${s.role}) of a cohesive ${selectedFormat.label} carousel about "${topicLabel}".`,
                {
                    headline: liveEditableText ? '' : s.headline,
                    headlineFont: selectedTemplate.headlineFont,
                    headlineSize: 52,
                    headlineWeight: 'bold',
                    headlineItalic: false,
                    headlineColor: selectedTemplate.headlineColor,
                    subheadline: liveEditableText ? '' : s.subtext,
                    subheadlineFont: 'Inter',
                    subheadlineSize: 24,
                    subheadlineWeight: 'normal',
                    subheadlineItalic: false,
                    subheadlineColor: selectedTemplate.subtextColor,
                    body: bodyText,
                    author: '',
                },
                'improve',
                useAnchor ? slide1Anchor : null,
                selectedFormat.aspectRatio
            );

        const results = await generateSlide(baseBody);

        let img = results?.[0]?.image;
        if (!img) {
            throw new Error('Slide generation returned no image.');
        }

        // Vision QA: identity / anatomy / framing always, typography only when AI-baked (Live Editable Text has 0% typo risk)
        const auditRef = slidePhotos[0] || null;
        const checkText = !liveEditableText;
        let qa = await auditCarouselSlide(img, s.headline, s.subtext, auditRef, checkText);
        if (!qa.passed && qa.reason) {
            try {
                const retryRes = await generateSlide(
                    `${baseBody} Fresh composition variation #${Date.now() % 97}. [MANDATORY QUALITY FIX — CORRECT THESE ISSUES]: ${qa.reason}`
                );
                const retryImg = retryRes?.[0]?.image;
                if (retryImg?.url) {
                    const retryQa = await auditCarouselSlide(retryImg, s.headline, s.subtext, auditRef, checkText);
                    if (retryQa.passed) {
                        img = retryImg;
                        qa = retryQa;
                    }
                }
            } catch (retryErr) {
                console.warn('Carousel slide quality retry skipped:', retryErr);
            }
        }

        // Last-resort surgical text fix when typography is AI-baked
        if (!qa.passed && !liveEditableText) {
            try {
                const exactH = s.headline.trim();
                const exactSub = s.subtext.trim();
                const fixPrompt = `SURGICAL TEXT-ONLY FIX: Keep 100% of the photograph, person's face, pose, lighting, background, and layout IDENTICAL. Fix ONLY the overlaid typography (${qa.reason || 'spelling/legibility'}) so every word is 100% accurately spelled with generous margins:\n- Exact Headline: "${exactH}"${exactSub ? `\n- Exact Subtext: "${exactSub}"` : ''}`;
                const fixed = await editImage(ai, img, fixPrompt, null);
                if (fixed?.url) {
                    img = fixed;
                }
            } catch {
                // Keep initial slide if free silent fix fails
            }
        }

        return img;
    };

    const resolveExportableSlideUrl = async (s: GeneratedCarouselSlide, total: number): Promise<string> => {
        if (!s.image?.url) throw new Error('Slide image not ready.');
        if (!(s.hasLiveOverlay ?? liveEditableText)) {
            return s.image.url;
        }
        return renderCarouselSlideWithOverlay(s.image.url, {
            headline: s.headline,
            subtext: s.subtext,
            templateId,
            aspectRatio: selectedFormat.aspectRatio,
            slideNumber: s.slideNumber,
            totalSlides: total,
            creatorHandle,
            showSwipeCue,
            textPosition,
            fontScale,
        });
    };

    const saveSlideAssetsToLibrary = async (
        slideObj: GeneratedCarouselSlide,
        total: number,
        slideIdx: number,
        titlePrefix = ''
    ): Promise<void> => {
        if (!user || !slideObj.image?.url) return;
        const usesLive = slideObj.hasLiveOverlay ?? liveEditableText;
        let finishedUrl = slideObj.image.url;
        if (usesLive) {
            finishedUrl = await resolveExportableSlideUrl(slideObj, total).catch(() => slideObj.image!.url);
        }
        let finishedSaved: { id: string; file_url: string } | null = null;
        if (finishedUrl.startsWith('data:image/')) {
            finishedSaved = await saveImageToLibrary({
                dataUrl: finishedUrl,
                type: 'thumbnail',
                title: `${titlePrefix}Carousel Slide ${slideObj.slideNumber}: ${slideObj.headline}`,
                platform: 'daily_post',
                aspectRatio: selectedFormat.aspectRatio,
                replaceId: savedSlideIdsRef.current[slideIdx] || undefined,
            });
            if (finishedSaved) savedSlideIdsRef.current[slideIdx] = finishedSaved.id;
        }
        if (usesLive && slideObj.image.url.startsWith('data:image/')) {
            const bgSaved = await saveImageToLibrary({
                dataUrl: slideObj.image.url,
                type: 'carousel_bg',
                title: `Carousel Base ${slideObj.slideNumber}`,
                platform: 'daily_post',
                aspectRatio: selectedFormat.aspectRatio,
                replaceId: savedBgIdsRef.current[slideIdx] || undefined,
            });
            if (bgSaved?.file_url) {
                savedBgUrlsRef.current[slideIdx] = bgSaved.file_url;
            }
            if (bgSaved?.id) savedBgIdsRef.current[slideIdx] = bgSaved.id;
        } else if (finishedSaved?.file_url && !savedBgUrlsRef.current[slideIdx]) {
            savedBgUrlsRef.current[slideIdx] = finishedSaved.file_url;
        }
    };

    const persistCarouselDeck = async (
        slidesList: GeneratedCarouselSlide[],
        overrides?: { topic?: string; caption?: string; hashtags?: string[] }
    ) => {
        if (!user || slidesList.length === 0) return;
        try {
            const cleanTopic = (overrides?.topic ?? topic.trim()) || slidesList[0]?.headline || 'Saved Carousel';
            const deckData = {
                topic: cleanTopic,
                formatId,
                templateId,
                liveEditableText,
                creatorHandle,
                showSwipeCue,
                textPosition,
                fontScale,
                caption: overrides?.caption ?? caption,
                hashtags: overrides?.hashtags ?? hashtags,
                slides: slidesList.map((s, idx) => ({
                    slideNumber: s.slideNumber,
                    role: s.role,
                    headline: s.headline,
                    subtext: s.subtext,
                    visualScene: s.visualScene,
                    hasLiveOverlay: s.hasLiveOverlay ?? liveEditableText,
                    bgLibraryUrl: savedBgUrlsRef.current[idx] || '',
                })),
            };
            const res = await saveCarouselDeck({
                id: currentDeckIdRef.current || undefined,
                topic: cleanTopic,
                deck_data: deckData,
            });
            if (res?.id) {
                currentDeckIdRef.current = res.id;
                setCurrentDeckId(res.id);
                refreshSavedDecksList();
            }
        } catch {
            // non-blocking
        }
    };

    const handleOpenSavedDeck = (record: SavedCarouselRecord) => {
        const d = record.deck_data || {};
        const nextBgUrls: Record<number, string> = {};
        if (typeof d.formatId === 'string') setFormatId(d.formatId);
        if (typeof d.templateId === 'string') setTemplateId(d.templateId);
        if (typeof d.liveEditableText === 'boolean') setLiveEditableText(d.liveEditableText);
        if (typeof d.creatorHandle === 'string') setCreatorHandle(d.creatorHandle);
        if (typeof d.showSwipeCue === 'boolean') setShowSwipeCue(d.showSwipeCue);
        if (d.textPosition === 'top' || d.textPosition === 'center' || d.textPosition === 'bottom') {
            setTextPosition(d.textPosition);
        }
        if (typeof d.fontScale === 'number') setFontScale(d.fontScale);
        setTopic(String(d.topic || record.topic || ''));
        setCaption(String(d.caption || ''));
        setHashtags(Array.isArray(d.hashtags) ? d.hashtags.map(String) : []);

        const restoredSlides: GeneratedCarouselSlide[] = Array.isArray(d.slides)
            ? d.slides.map((s: any, idx: number) => {
                  const bgUrl = typeof s.bgLibraryUrl === 'string' ? s.bgLibraryUrl : '';
                  if (bgUrl) nextBgUrls[idx] = bgUrl;
                  return {
                      slideNumber: Number(s.slideNumber || idx + 1),
                      role: String(s.role || `Slide ${idx + 1}`),
                      headline: String(s.headline || ''),
                      subtext: String(s.subtext || ''),
                      visualScene: String(s.visualScene || ''),
                      hasLiveOverlay: typeof s.hasLiveOverlay === 'boolean' ? s.hasLiveOverlay : true,
                      image: bgUrl
                          ? {
                                id: `saved_carousel_${record.id}_${idx}`,
                                base64: '',
                                mimeType: 'image/png',
                                url: getAuthedLibraryFileUrl(bgUrl),
                            }
                          : undefined,
                  };
              })
            : [];

        savedBgUrlsRef.current = nextBgUrls;
        savedSlideIdsRef.current = {};
        savedBgIdsRef.current = {};
        currentDeckIdRef.current = record.id;
        setCurrentDeckId(record.id);
        setSlides(restoredSlides);
        setActiveSlideIdx(0);
        setShowSavedDecks(false);
        requestAnimationFrame(() => {
            previewSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        toast.success('Opened saved carousel — edit text or export anytime!');
    };

    const handleDeleteSavedDeck = async (id: string) => {
        try {
            await deleteCarouselDeck(id);
            setSavedDecks((prev) => prev.filter((d) => d.id !== id));
            if (currentDeckIdRef.current === id) {
                currentDeckIdRef.current = null;
                setCurrentDeckId(null);
            }
            toast.success('Saved carousel deleted.');
        } catch {
            toast.error('Could not delete saved carousel.');
        }
    };

    const handleSaveEditedSlidesToLibrary = async () => {
        const ready = slides.filter((s) => s.image?.url);
        if (!user || ready.length === 0 || isSavingLibrary) return;
        setIsSavingLibrary(true);
        try {
            const total = slides.length;
            await Promise.all(
                slides.map(async (s, idx) => {
                    if (!s.image?.url) return;
                    const exportUrl = await resolveExportableSlideUrl(s, total);
                    if (exportUrl.startsWith('data:image/')) {
                        const saved = await saveImageToLibrary({
                            dataUrl: exportUrl,
                            type: 'thumbnail',
                            title: `Carousel Slide ${s.slideNumber}: ${s.headline}`,
                            platform: 'daily_post',
                            aspectRatio: selectedFormat.aspectRatio,
                            replaceId: savedSlideIdsRef.current[idx] || undefined,
                        });
                        if (saved) savedSlideIdsRef.current[idx] = saved.id;
                    }
                })
            );
            await persistCarouselDeck(slides);
            toast.success('Updated slides saved to My Library!');
        } catch (err: any) {
            toast.error(err?.message || 'Could not save updated slides to Library.');
        } finally {
            setIsSavingLibrary(false);
        }
    };

    const handleGenerateCarousel = async () => {
        if (isGenerating || generatingRef.current) return;
        generatingRef.current = true;
        setIsGenerating(true);
        const hasCustomDraft = useExactDraftWords && draftSlides.some((s) => s.headline.trim().length > 0);
        if (!topic.trim() && !hasCustomDraft) {
            generatingRef.current = false;
            setIsGenerating(false);
            toast.warning('Enter a carousel idea or paste your own slide words first.');
            return;
        }

        const effectiveSlideCount = hasCustomDraft
            ? draftSlides.filter((s) => s.headline.trim().length > 0).length
            : slideCount;
        const requiredCredits = effectiveSlideCount * CREDIT_COSTS.DESIGN_PER_VARIATION;
        if (user) {
            const hasCredits = await hasEnoughCredits(user.id, requiredCredits);
            if (!hasCredits) {
                generatingRef.current = false;
                setIsGenerating(false);
                triggerOutOfCreditsModal({
                    requiredCredits,
                    actionLabel: `Generating a ${effectiveSlideCount}-slide Carousel`,
                });
                toast.error(`Insufficient credits. A ${effectiveSlideCount}-slide carousel requires ${requiredCredits} credits.`);
                return;
            }
        }

        progressStartedAtRef.current = Date.now();
        setProgressStep(0);
        setProgressElapsedSec(0);
        if (!hasCustomDraft) {
            setCaption('');
            setHashtags([]);
        }
        requestAnimationFrame(() => {
            previewSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
        setProgressText(
            hasCustomDraft
                ? `Preparing your ${effectiveSlideCount} custom slides...`
                : `Scripting ${slideCount} cohesive slides...`
        );

        try {
            let plannedSlides: CarouselSlidePlan[] = [];
            let resolvedCaption = caption.trim();
            let resolvedHashtags = [...hashtags];

            if (hasCustomDraft) {
                plannedSlides = draftSlides
                    .filter((s) => s.headline.trim().length > 0)
                    .map((s, idx) => ({
                        ...s,
                        slideNumber: idx + 1,
                        headline: s.headline.trim(),
                        subtext: s.subtext.trim(),
                        visualScene: s.visualScene?.trim() || topic.trim() || s.headline.trim(),
                    }));
                if (!caption.trim() && plannedSlides.length > 0) {
                    generateCarouselCaptionFromSlides(plannedSlides);
                }
            } else {
                // Step 1: Script all slides + caption & hashtags
                const planRes = await apiRequest<any>('/api/ai/generate', {
                    method: 'POST',
                    body: JSON.stringify({
                        model: 'google/gemini-3.5-flash',
                        contents: {
                            parts: [
                                {
                                    text: buildCarouselStoryPrompt({
                                        formatLabel: selectedFormat.label,
                                        slideCount,
                                        topic: topic.trim(),
                                        creatorContext: activeCarouselNiche || 'personal creator',
                                    }),
                                },
                            ],
                        },
                    }),
                });

                const raw =
                    planRes?.text ||
                    planRes?.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') ||
                    '';
                const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
                const match = cleaned.match(/\{[\s\S]*\}/);
                const parsed = JSON.parse((match ? match[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1'));

                plannedSlides = (Array.isArray(parsed.slides) ? parsed.slides : [])
                    .slice(0, slideCount)
                    .map((s: any, idx: number) => ({
                        slideNumber: idx + 1,
                        role: String(s?.role || (idx === 0 ? 'Hook Cover' : idx === slideCount - 1 ? 'Call to Action' : `Point ${idx}`)),
                        headline: String(s?.headline || `Slide ${idx + 1}`).trim(),
                        subtext: String(s?.subtext || '').trim(),
                        visualScene: String(s?.visualScene || topic.trim()).trim(),
                    }));

                resolvedCaption = String(parsed.caption || '').trim();
                setCaption(resolvedCaption);
                if (Array.isArray(parsed.hashtags)) {
                    resolvedHashtags = parsed.hashtags
                        .map((h: any) => String(h).trim())
                        .filter(Boolean)
                        .map((h: string) => (h.startsWith('#') ? h : `#${h}`));
                    setHashtags(resolvedHashtags);
                }
            }

            if (plannedSlides.length === 0) {
                throw new Error('Could not generate slide plan. Please try again.');
            }

            // Only now replace the visible deck: if planning fails, the previous
            // slides stay on screen instead of being wiped by the error.
            setSlides([]);
            setActiveSlideIdx(0);
            currentDeckIdRef.current = null;
            setCurrentDeckId(null);
            savedBgUrlsRef.current = {};
            savedSlideIdsRef.current = {};
            savedBgIdsRef.current = {};

            const activeColors: ColorsState = useBrandColors
                ? colors
                : { primary: '', secondary: '', accent: '', background: '' };
            const topicLabel = topic.trim() || plannedSlides[0]?.headline || 'Carousel';
            const workingSlides: GeneratedCarouselSlide[] = plannedSlides.map((s) => ({ ...s }));
            setSlides([...workingSlides]);

            let generatedCount = 0;
            let slide1AnchorImage: ImageAsset | null = null;

            const processSlide = async (idx: number, anchor: ImageAsset | null) => {
                const s = workingSlides[idx];
                try {
                    const img = await renderOneCarouselSlide(
                        s,
                        workingSlides.length,
                        anchor,
                        activeColors,
                        topicLabel,
                        false
                    );
                    const updatedSlide: GeneratedCarouselSlide = {
                        ...s,
                        image: img,
                        error: undefined,
                        hasLiveOverlay: liveEditableText,
                    };
                    workingSlides[idx] = updatedSlide;
                    if (idx === 0) {
                        slide1AnchorImage = img;
                        setActiveSlideIdx(0);
                    }
                    generatedCount++;
                    setSlides([...workingSlides]);
                    await saveSlideAssetsToLibrary(updatedSlide, workingSlides.length, idx);
                } catch (slideErr: any) {
                    workingSlides[idx] = { ...s, error: slideErr?.message || 'Failed to generate slide.' };
                    setSlides([...workingSlides]);
                }
            };

            // Slide 1 runs first to establish consistent deck style, then Slides 2..N run in pairs (2x faster)
            setProgressStep(1);
            setProgressText(`Designing Slide 1 of ${workingSlides.length}: "${workingSlides[0].headline}"...`);
            await processSlide(0, null);

            for (let i = 1; i < workingSlides.length; i += 2) {
                const batch = i + 1 < workingSlides.length ? [i, i + 1] : [i];
                setProgressText(
                    batch.length === 2
                        ? `Designing Slides ${i + 1} & ${i + 2} of ${workingSlides.length}...`
                        : `Designing Slide ${i + 1} of ${workingSlides.length}...`
                );
                await Promise.all(batch.map((idx) => processSlide(idx, slide1AnchorImage)));
            }

            setProgressStep(2);
            setProgressText('Quality check done — saving your carousel...');
            if (generatedCount > 0 && user) {
                await deductCredits(
                    user.id,
                    `Face-Locked Carousel (${generatedCount} slides)`,
                    generatedCount * CREDIT_COSTS.DESIGN_PER_VARIATION,
                    { feature: 'carousel', slideCount: generatedCount }
                );
                await refreshCredits();
                await persistCarouselDeck(workingSlides, {
                    topic: topicLabel,
                    caption: resolvedCaption,
                    hashtags: resolvedHashtags,
                });
            }

            if (generatedCount > 0) {
                toast.success(`${generatedCount}-slide carousel ready to post!`);
            } else {
                toast.error('Could not generate carousel slides. Please try again.');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Failed to generate carousel.');
        } finally {
            generatingRef.current = false;
            setIsGenerating(false);
            setProgressText('');
        }
    };

    const currentSlide = slides[activeSlideIdx];

    const updateGeneratedSlideText = (idx: number, field: 'headline' | 'subtext', value: string) => {
        setSlides((prev) => prev.map((s, i) => (i === idx ? { ...s, [field]: value } : s)));
    };

    const handleReloadSingleSlide = async (idx: number) => {
        const target = slides[idx];
        if (!target || isGenerating || reloadingSlideIdx !== null || fixingTextSlideIdx !== null) return;
        const cost = CREDIT_COSTS.DESIGN_PER_VARIATION;
        if (user) {
            const ok = await hasEnoughCredits(user.id, cost);
            if (!ok) {
                triggerOutOfCreditsModal({ requiredCredits: cost, actionLabel: `Reload Slide ${target.slideNumber}` });
                toast.error(`Requires ${cost} credits to reload this slide.`);
                return;
            }
        }
        setReloadingSlideIdx(idx);
        try {
            const anchor = lockStyleToSlide1 && idx > 0 && slides[0]?.image ? slides[0].image : null;
            const activeColors: ColorsState = useBrandColors
                ? colors
                : { primary: '', secondary: '', accent: '', background: '' };
            const img = await renderOneCarouselSlide(
                target,
                slides.length,
                anchor,
                activeColors,
                topic.trim() || target.headline,
                true
            );
            const updatedSlide: GeneratedCarouselSlide = {
                ...target,
                image: img,
                error: undefined,
                hasLiveOverlay: liveEditableText,
            };
            const nextSlides = slides.map((s, i) => (i === idx ? updatedSlide : s));
            setSlides(nextSlides);
            if (user) {
                await deductCredits(user.id, `Reload Carousel Slide ${target.slideNumber}`, cost, {
                    feature: 'carousel_reload',
                });
                await refreshCredits();
                await saveSlideAssetsToLibrary(updatedSlide, nextSlides.length, idx);
                await persistCarouselDeck(nextSlides);
            }
            toast.success(`Slide ${target.slideNumber} reloaded!`);
        } catch (err: any) {
            toast.error(err?.message || 'Could not reload slide.');
        } finally {
            setReloadingSlideIdx(null);
        }
    };

    const handleFixSlideText = async (idx: number) => {
        const target = slides[idx];
        if (!target?.image || isGenerating || reloadingSlideIdx !== null || fixingTextSlideIdx !== null) return;
        const cost = CREDIT_COSTS.DESIGN_PER_VARIATION;
        if (user) {
            const ok = await hasEnoughCredits(user.id, cost);
            if (!ok) {
                triggerOutOfCreditsModal({ requiredCredits: cost, actionLabel: `Fix Text on Slide ${target.slideNumber}` });
                toast.error(`Requires ${cost} credits to fix slide text.`);
                return;
            }
        }
        setFixingTextSlideIdx(idx);
        try {
            const exactHeadline = target.headline.trim();
            const exactSubtext = target.subtext.trim();
            const fixPrompt = `SURGICAL TEXT-ONLY FIX: Keep 100% of the photograph, person's exact face, pose, outfit, lighting, background, and layout IDENTICAL — do NOT change the photo or subject at all!
Replace or correct ONLY the overlaid text so that every single letter is 100% perfectly spelled, razor-sharp, high-contrast, properly centered with generous safe margins, and zero typos or clipped letters:
- Exact Headline: "${exactHeadline}"${exactSubtext ? `\n- Exact Subtext: "${exactSubtext}"` : '\n- No extra subtext.'}
Render ONLY the exact wording above cleanly and legibly.`;
            const updated = await editImage(ai, target.image, fixPrompt, null);
            setSlides((prev) => prev.map((s, i) => (i === idx ? { ...s, image: updated, error: undefined } : s)));
            if (user) {
                await deductCredits(user.id, `Fix Text on Carousel Slide ${target.slideNumber}`, cost, {
                    feature: 'carousel_fix_text',
                });
                await refreshCredits();
                if (updated.url?.startsWith('data:image/')) {
                    const saved = await saveImageToLibrary({
                        dataUrl: updated.url,
                        type: 'thumbnail',
                        title: `Carousel Slide ${target.slideNumber} (Fixed): ${target.headline}`,
                        platform: 'daily_post',
                        aspectRatio: selectedFormat.aspectRatio,
                        replaceId: savedSlideIdsRef.current[idx] || undefined,
                    });
                    if (saved) savedSlideIdsRef.current[idx] = saved.id;
                }
            }
            toast.success(`Text fixed cleanly on Slide ${target.slideNumber}!`);
        } catch (err: any) {
            toast.error(err?.message || 'Could not fix text on this slide.');
        } finally {
            setFixingTextSlideIdx(null);
        }
    };

    const handleExportCurrentSlide = async (preferShare: boolean) => {
        if (!currentSlide?.image || isExporting) return;
        setIsExporting(true);
        try {
            const fullCaption = [caption, hashtags.join(' ')].filter(Boolean).join('\n\n');
            const exportUrl = await resolveExportableSlideUrl(currentSlide, slides.length);
            const mode = await exportOrShareImage({
                imageUrl: exportUrl,
                filename: `crevo-carousel-slide-${activeSlideIdx + 1}-${Date.now()}.png`,
                shareText: preferShare ? fullCaption : undefined,
                preferNativeShare: preferShare,
            });
            if (mode === 'saved') {
                notifySavedOnDevice('Slide saved to Gallery');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not export slide.');
        } finally {
            setIsExporting(false);
        }
    };

    const handleExportDeck = async (postNowMode: boolean) => {
        const ready = slides.filter((s) => s.image?.url);
        if (ready.length === 0 || isExporting) return;
        setIsExporting(true);
        try {
            const fullCaption = [caption, hashtags.join(' ')].filter(Boolean).join('\n\n');
            if (postNowMode && fullCaption) {
                await navigator.clipboard?.writeText(fullCaption).catch(() => {});
            }
            const total = slides.length;
            const resolvedUrls = await Promise.all(ready.map((s) => resolveExportableSlideUrl(s, total)));
            const mode = await exportOrShareImages({
                images: ready.map((s, i) => ({
                    imageUrl: resolvedUrls[i],
                    filename: `slide-${String(s.slideNumber).padStart(2, '0')}.png`,
                })),
                zipFilename: `crevo-carousel-${ready.length}-slides-${Date.now()}.zip`,
                shareText: fullCaption || undefined,
                captionText: fullCaption || undefined,
            });
            if (mode === 'saved') {
                notifySavedOnDevice(
                    postNowMode && fullCaption
                        ? `Caption copied & ${ready.length} slides saved to Gallery`
                        : `Saved all ${ready.length} slides to Gallery`
                );
            } else if (mode === 'shared') {
                toast.success(
                    postNowMode && fullCaption
                        ? `Caption copied! Select your ${ready.length} slides to post.`
                        : `Opened share sheet with all ${ready.length} slides!`
                );
            } else {
                toast.success(
                    postNowMode && fullCaption
                        ? `Caption copied & downloaded ${ready.length} slides!`
                        : ready.length > 1
                          ? `Downloaded all ${ready.length} slides in one ZIP!`
                          : 'Downloaded slide!'
                );
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not export slides.');
        } finally {
            setIsExporting(false);
        }
    };

    const handleCopyCaption = () => {
        const full = [caption, hashtags.join(' ')].filter(Boolean).join('\n\n');
        if (!full) return;
        navigator.clipboard?.writeText(full).then(() => toast.success('Caption & hashtags copied!'));
    };

    return (
        <div
            style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))',
                gap: '16px',
                alignItems: 'start',
            }}
        >
            {/* LEFT: Super Simple Carousel Controls */}
            <div
                style={{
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
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                    <div>
                        <h3 style={{ margin: '0 0 4px', fontSize: '16px', fontWeight: 800, color: '#111827' }}>
                            🎠 Face-Locked Multi-Slide Carousel
                        </h3>
                        <p style={{ margin: 0, fontSize: '12.5px', color: '#6b7280' }}>
                            1 topic → cohesive swipeable slides locked to your real face &amp; brand style.
                        </p>
                    </div>
                    {user && (
                        <button
                            type="button"
                            onClick={() => {
                                setShowSavedDecks((v) => !v);
                                if (!showSavedDecks) refreshSavedDecksList();
                            }}
                            style={{
                                padding: '6px 10px',
                                borderRadius: '9px',
                                border: showSavedDecks ? '1.5px solid #571c86' : '1px solid #d8ccf0',
                                background: showSavedDecks ? '#571c86' : '#faf7ff',
                                color: showSavedDecks ? '#ffffff' : '#571c86',
                                fontSize: '11.5px',
                                fontWeight: 800,
                                cursor: 'pointer',
                                flexShrink: 0,
                                whiteSpace: 'nowrap',
                            }}
                        >
                            📂 Saved ({savedDecks.length})
                        </button>
                    )}
                </div>

                {showSavedDecks && user && (
                    <div
                        style={{
                            padding: '10px 12px',
                            borderRadius: '11px',
                            background: '#faf7ff',
                            border: '1px solid #d8ccf0',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '6px',
                        }}
                    >
                        <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#571c86' }}>
                            📂 Saved Carousels (kept 7 days · edit or download anytime)
                        </div>
                        {isLoadingSavedDecks ? (
                            <div style={{ fontSize: '11.5px', color: '#6b7280' }}>Loading saved carousels...</div>
                        ) : savedDecks.length === 0 ? (
                            <div style={{ fontSize: '11.5px', color: '#6b7280' }}>
                                No saved carousels yet. Generate one and it saves here automatically!
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', maxHeight: '185px', overflowY: 'auto' }}>
                                {savedDecks.map((rec) => {
                                    const count = Array.isArray(rec.deck_data?.slides) ? rec.deck_data.slides.length : 0;
                                    return (
                                        <div
                                            key={rec.id}
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                gap: '8px',
                                                padding: '7px 9px',
                                                borderRadius: '8px',
                                                background: '#ffffff',
                                                border: currentDeckId === rec.id ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                            }}
                                        >
                                            <div style={{ minWidth: 0, flex: 1 }}>
                                                <div
                                                    style={{
                                                        fontSize: '12px',
                                                        fontWeight: 700,
                                                        color: '#111827',
                                                        overflow: 'hidden',
                                                        textOverflow: 'ellipsis',
                                                        whiteSpace: 'nowrap',
                                                    }}
                                                >
                                                    {rec.topic}
                                                </div>
                                                <div style={{ fontSize: '10.5px', color: '#6b7280' }}>
                                                    {count} slides · {new Date(rec.created_at).toLocaleDateString()}
                                                </div>
                                            </div>
                                            <div style={{ display: 'flex', gap: '5px', flexShrink: 0 }}>
                                                <button
                                                    type="button"
                                                    onClick={() => handleOpenSavedDeck(rec)}
                                                    style={{
                                                        padding: '4px 9px',
                                                        borderRadius: '6px',
                                                        border: 'none',
                                                        background: '#571c86',
                                                        color: '#ffffff',
                                                        fontSize: '11px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    Open
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleDeleteSavedDeck(rec.id)}
                                                    title="Delete saved carousel"
                                                    style={{
                                                        padding: '4px 7px',
                                                        borderRadius: '6px',
                                                        border: '1px solid #fecaca',
                                                        background: '#fef2f2',
                                                        color: '#b91c1c',
                                                        fontSize: '11px',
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

                {/* 1. Format & Slide Count (clean symmetric rows on mobile) */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '6px' }}>
                        {CAROUSEL_FORMATS.map((fmt) => {
                            const active = formatId === fmt.id;
                            return (
                                <button
                                    key={fmt.id}
                                    type="button"
                                    onClick={() => setFormatId(fmt.id)}
                                    style={{
                                        padding: '8px 6px',
                                        borderRadius: '10px',
                                        border: active ? '1.5px solid #571c86' : '1px solid #e5e7eb',
                                        background: active ? '#571c86' : '#f9fafb',
                                        color: active ? '#ffffff' : '#374151',
                                        fontSize: '11.5px',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                        whiteSpace: 'nowrap',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                    }}
                                >
                                    {fmt.label.replace(' Photo ', ' ')}
                                </button>
                            );
                        })}
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                        {([3, 5] as const).map((cnt) => (
                            <button
                                key={cnt}
                                type="button"
                                onClick={() => setSlideCount(cnt)}
                                style={{
                                    padding: '8px 10px',
                                    borderRadius: '10px',
                                    border: slideCount === cnt ? '1.5px solid #571c86' : '1px solid #e5e7eb',
                                    background: slideCount === cnt ? '#faf5ff' : '#ffffff',
                                    color: slideCount === cnt ? '#571c86' : '#374151',
                                    fontSize: '12px',
                                    fontWeight: 800,
                                    cursor: 'pointer',
                                }}
                            >
                                {cnt} Slides
                            </button>
                        ))}
                    </div>
                </div>

                {/* 1b. Visual Carousel Style Templates + Slide-1 Style Lock */}
                <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', flexWrap: 'wrap', gap: '6px' }}>
                        <label style={{ fontSize: '12px', fontWeight: 800, color: '#374151' }}>
                            Visual Style Template
                        </label>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            <button
                                type="button"
                                onClick={() => setLiveEditableText((prev) => !prev)}
                                style={{
                                    padding: '3px 9px',
                                    borderRadius: '999px',
                                    border: liveEditableText ? '1px solid #571c86' : '1px solid #d1d5db',
                                    background: liveEditableText ? '#f3e8ff' : '#f9fafb',
                                    color: liveEditableText ? '#571c86' : '#6b7280',
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                }}
                                title="Crisp vector text rendered cleanly over AI photography — edit any word instantly for free with 0% typos"
                            >
                                {liveEditableText ? '✍️ Live Editable Text (Free Edits)' : '🎨 AI Baked Text'}
                            </button>
                            <button
                                type="button"
                                onClick={() => setUseBrandColors((prev) => !prev)}
                                style={{
                                    padding: '3px 9px',
                                    borderRadius: '999px',
                                    border: useBrandColors ? '1px solid #571c86' : '1px solid #d1d5db',
                                    background: useBrandColors ? '#f3e8ff' : '#f9fafb',
                                    color: useBrandColors ? '#571c86' : '#6b7280',
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                }}
                                title="Optional: tint slides with your Brand Kit colors instead of the template's native palette"
                            >
                                {useBrandColors ? '🎨 Brand Colors ON' : '🎨 Template Colors'}
                            </button>
                            <button
                                type="button"
                                onClick={() => setLockStyleToSlide1((prev) => !prev)}
                                style={{
                                    padding: '3px 9px',
                                    borderRadius: '999px',
                                    border: lockStyleToSlide1 ? '1px solid #571c86' : '1px solid #d1d5db',
                                    background: lockStyleToSlide1 ? '#f3e8ff' : '#f9fafb',
                                    color: lockStyleToSlide1 ? '#571c86' : '#6b7280',
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                }}
                                title="Passes Slide 1 as the visual style anchor so Slides 2–5 match its exact palette and look"
                            >
                                {lockStyleToSlide1 ? '🔒 Style Locked to Slide 1' : '🔓 Free Style Per Slide'}
                            </button>
                        </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(105px, 1fr))', gap: '7px' }}>
                        {CAROUSEL_STYLE_TEMPLATES.map((tpl) => {
                            const active = templateId === tpl.id;
                            return (
                                <button
                                    key={tpl.id}
                                    type="button"
                                    onClick={() => setTemplateId(tpl.id)}
                                    style={{
                                        padding: '8px 8px',
                                        borderRadius: '10px',
                                        border: active ? '2px solid #571c86' : '1px solid #e5e7eb',
                                        background: active ? '#faf5ff' : '#ffffff',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        alignItems: 'flex-start',
                                        gap: '5px',
                                        textAlign: 'left',
                                    }}
                                >
                                    <div
                                        style={{
                                            width: '100%',
                                            height: '24px',
                                            borderRadius: '6px',
                                            background: tpl.previewBg,
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            padding: '0 7px',
                                            boxSizing: 'border-box',
                                        }}
                                    >
                                        <span style={{ fontSize: '12px' }}>{tpl.emoji}</span>
                                        <span
                                            style={{
                                                width: '18px',
                                                height: '4px',
                                                borderRadius: '999px',
                                                background: tpl.previewAccent,
                                            }}
                                        />
                                    </div>
                                    <span style={{ fontSize: '11.5px', fontWeight: 800, color: active ? '#571c86' : '#1f2937' }}>
                                        {tpl.label}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* 2. Face Lock Picker */}
                <div>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 800, color: '#374151', marginBottom: '6px' }}>
                        Lock Your Face (Brand Kit or Upload)
                    </label>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                        {savedCharacters.map((char) => {
                            const active = selectedPhotos.some((p) => p.characterId === char.id);
                            return (
                                <button
                                    key={char.id}
                                    type="button"
                                    onClick={() => toggleCharacter(char)}
                                    style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '6px',
                                        padding: '4px 10px 4px 5px',
                                        borderRadius: '999px',
                                        border: active ? '2px solid #571c86' : '1px solid #e5e7eb',
                                        background: active ? '#faf5ff' : '#ffffff',
                                        color: '#111827',
                                        fontSize: '12px',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                    }}
                                >
                                    {char.photos[0]?.url && (
                                        <img
                                            src={char.photos[0].url}
                                            alt={char.name}
                                            style={{ width: '22px', height: '22px', borderRadius: '50%', objectFit: 'cover' }}
                                        />
                                    )}
                                    {char.name}
                                </button>
                            );
                        })}
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept="image/*"
                            onChange={handleUploadPhoto}
                            style={{ display: 'none' }}
                        />
                        <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            style={{
                                padding: '6px 11px',
                                borderRadius: '999px',
                                border: '1px dashed #c4b5fd',
                                background: '#faf7ff',
                                color: '#571c86',
                                fontSize: '12px',
                                fontWeight: 700,
                                cursor: 'pointer',
                            }}
                        >
                            + Add Face Photo
                        </button>
                    </div>
                    {selectedPhotos.some((p) => !p.characterId) && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
                            {selectedPhotos
                                .filter((p) => !p.characterId)
                                .map((photo, idx) => (
                                    <div
                                        key={photo.id}
                                        style={{
                                            position: 'relative',
                                            width: '54px',
                                            height: '54px',
                                            borderRadius: '10px',
                                            overflow: 'hidden',
                                            border: '2px solid #571c86',
                                            background: '#faf7ff',
                                        }}
                                    >
                                        <img
                                            src={photo.url}
                                            alt={`Uploaded photo ${idx + 1}`}
                                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                        />
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setSelectedPhotos((prev) => prev.filter((p) => p.id !== photo.id))
                                            }
                                            aria-label="Remove uploaded photo"
                                            style={{
                                                position: 'absolute',
                                                top: '2px',
                                                right: '2px',
                                                width: '18px',
                                                height: '18px',
                                                borderRadius: '50%',
                                                border: 'none',
                                                background: 'rgba(17, 24, 39, 0.78)',
                                                color: '#ffffff',
                                                fontSize: '12px',
                                                lineHeight: 1,
                                                cursor: 'pointer',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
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

                {/* 3. Topic */}
                <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', gap: '6px', flexWrap: 'wrap' }}>
                        <label style={{ fontSize: '12px', fontWeight: 800, color: '#374151' }}>
                            Carousel Topic
                        </label>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            <button
                                type="button"
                                onClick={() => handleImportYouTubeToCarousel()}
                                disabled={isImportingYt || isDrafting || isGenerating}
                                style={{
                                    padding: '4px 10px',
                                    borderRadius: '999px',
                                    border: '1px solid #fecaca',
                                    background: '#fef2f2',
                                    color: '#b91c1c',
                                    fontSize: '11.5px',
                                    fontWeight: 700,
                                    cursor: isImportingYt ? 'wait' : 'pointer',
                                }}
                            >
                                {isImportingYt ? 'Importing...' : '📺 From YouTube'}
                            </button>
                            <button
                                type="button"
                                onClick={handleSuggestTopic}
                                disabled={isSuggesting || isGenerating}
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
                                {isSuggesting ? 'Thinking...' : '✨ Suggest Topic'}
                            </button>
                        </div>
                    </div>
                    {showYtImportBox && (
                        <div style={{ display: 'flex', gap: '6px', marginBottom: '8px', alignItems: 'center' }}>
                            <input
                                type="url"
                                value={ytImportUrl}
                                onChange={(e) => setYtImportUrl(e.target.value)}
                                placeholder="Paste YouTube video link..."
                                style={{
                                    flex: 1,
                                    padding: '8px 10px',
                                    borderRadius: '9px',
                                    border: '1.5px solid #d8ccf0',
                                    fontSize: '12.5px',
                                    color: '#111827',
                                }}
                            />
                            <button
                                type="button"
                                onClick={() => handleImportYouTubeToCarousel(ytImportUrl)}
                                disabled={isImportingYt || !ytImportUrl.trim()}
                                style={{
                                    padding: '8px 12px',
                                    borderRadius: '9px',
                                    border: 'none',
                                    background: '#b91c1c',
                                    color: '#ffffff',
                                    fontSize: '12px',
                                    fontWeight: 700,
                                    cursor: isImportingYt ? 'wait' : 'pointer',
                                    whiteSpace: 'nowrap',
                                }}
                            >
                                {isImportingYt ? 'Pulling...' : 'Pull Slides'}
                            </button>
                            <button
                                type="button"
                                onClick={() => setShowYtImportBox(false)}
                                style={{ border: 'none', background: 'transparent', color: '#6b7280', fontSize: '16px', cursor: 'pointer', padding: '0 4px' }}
                            >
                                ×
                            </button>
                        </div>
                    )}
                    <textarea
                        value={topic}
                        onChange={(e) => setTopic(e.target.value)}
                        rows={3}
                        placeholder="Write your idea (e.g., 5 mistakes keeping your videos under 1,000 views) — or paste 1 slide headline per line..."
                        style={{
                            width: '100%',
                            boxSizing: 'border-box',
                            padding: '10px 12px',
                            borderRadius: '10px',
                            border: '1.5px solid #d8ccf0',
                            fontSize: '13.5px',
                            color: '#111827',
                            resize: 'vertical',
                            fontFamily: 'inherit',
                        }}
                    />
                    <div style={{ marginTop: '5px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '11px', color: '#6b7280' }}>
                            {shortProfileBadgeLabel
                                ? `🎯 Tailoring topics to: ${shortProfileBadgeLabel.slice(0, 68)}${shortProfileBadgeLabel.length > 68 ? '…' : ''}`
                                : '💡 Tip: Set your Niche/Role in Brand Kit so Suggest Topic tailors to you'}
                        </span>
                        <Link to="/dashboard/brand-kit" style={{ fontSize: '11px', fontWeight: 700, color: '#7e22ce', textDecoration: 'none' }}>
                            {shortProfileBadgeLabel ? 'Edit Profile →' : 'Set in Brand Kit →'}
                        </Link>
                    </div>

                    {/* Draft & Review (Free) OR Write / Paste My Own Exact Words */}
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '8px' }}>
                        <button
                            type="button"
                            onClick={handleDraftFromIdea}
                            disabled={isDrafting || isGenerating}
                            style={{
                                padding: '9px 8px',
                                borderRadius: '10px',
                                border: '1.5px solid #c4b5fd',
                                background: '#faf5ff',
                                color: '#571c86',
                                fontSize: '12px',
                                fontWeight: 700,
                                cursor: isDrafting ? 'wait' : 'pointer',
                            }}
                        >
                            {isDrafting ? 'Drafting...' : '✨ Draft Slides (Free)'}
                        </button>
                        <button
                            type="button"
                            onClick={handleOpenOwnWords}
                            disabled={isDrafting || isGenerating}
                            style={{
                                padding: '9px 8px',
                                borderRadius: '10px',
                                border: useExactDraftWords ? '1.5px solid #571c86' : '1.5px solid #e5e7eb',
                                background: useExactDraftWords ? '#f3e8ff' : '#ffffff',
                                color: '#374151',
                                fontSize: '12px',
                                fontWeight: 700,
                                cursor: 'pointer',
                            }}
                        >
                            ✍️ My Own Words
                        </button>
                    </div>

                    {/* Editable Slide Wording Preview (lets user review/customize every word before spending credits) */}
                    {useExactDraftWords && draftSlides.length > 0 && (
                        <div
                            style={{
                                marginTop: '10px',
                                padding: '12px',
                                borderRadius: '12px',
                                background: '#faf7ff',
                                border: '1px solid #d8ccf0',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '8px',
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                <span style={{ fontSize: '12px', fontWeight: 800, color: '#571c86' }}>
                                    ✍️ Your Story Slides (edit freely — used verbatim)
                                </span>
                                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                                    {topic.trim() && (
                                        <button
                                            type="button"
                                            onClick={handleDraftFromIdea}
                                            disabled={isDrafting || isGenerating}
                                            style={{
                                                background: '#ffffff',
                                                border: '1px solid #d8ccf0',
                                                borderRadius: '999px',
                                                padding: '2px 9px',
                                                color: '#571c86',
                                                fontSize: '11px',
                                                fontWeight: 700,
                                                cursor: isDrafting ? 'wait' : 'pointer',
                                            }}
                                        >
                                            {isDrafting ? 'Drafting...' : '🔄 Re-draft Story'}
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setUseExactDraftWords(false);
                                            setDraftSlides([]);
                                        }}
                                        style={{
                                            background: 'transparent',
                                            border: 'none',
                                            color: '#6b7280',
                                            fontSize: '11.5px',
                                            fontWeight: 700,
                                            cursor: 'pointer',
                                        }}
                                    >
                                        Clear
                                    </button>
                                </div>
                            </div>
                            <input
                                ref={slidePhotoInputRef}
                                type="file"
                                accept="image/*"
                                onChange={handleAttachSlidePhoto}
                                style={{ display: 'none' }}
                            />
                            {draftSlides.map((s, idx) => (
                                <div
                                    key={idx}
                                    style={{
                                        background: '#ffffff',
                                        border: '1px solid #e4dcf2',
                                        borderRadius: '9px',
                                        padding: '8px 10px',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '5px',
                                    }}
                                >
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                                        <span style={{ fontSize: '10.5px', fontWeight: 800, color: '#7e22ce', textTransform: 'uppercase' }}>
                                            Slide {idx + 1} · {s.role}
                                        </span>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                            {s.customPhoto ? (
                                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '1px 6px 1px 2px', borderRadius: '999px', background: '#f3e8ff', border: '1px solid #c4b5fd' }}>
                                                    <img src={s.customPhoto.url} alt="" style={{ width: '16px', height: '16px', borderRadius: '50%', objectFit: 'cover' }} />
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            setDraftSlides((prev) =>
                                                                prev.map((item, i) => (i === idx ? { ...item, customPhoto: undefined } : item))
                                                            )
                                                        }
                                                        style={{ border: 'none', background: 'transparent', color: '#571c86', fontSize: '11px', fontWeight: 800, cursor: 'pointer', padding: 0 }}
                                                    >
                                                        ×
                                                    </button>
                                                </div>
                                            ) : (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        pendingSlidePhotoIdxRef.current = idx;
                                                        slidePhotoInputRef.current?.click();
                                                    }}
                                                    style={{ padding: '2px 7px', borderRadius: '999px', border: '1px solid #d8ccf0', background: '#faf7ff', color: '#571c86', fontSize: '10.5px', fontWeight: 700, cursor: 'pointer' }}
                                                >
                                                    📷 Photo
                                                </button>
                                            )}
                                            {draftSlides.length > 2 && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleRemoveDraftSlide(idx)}
                                                    aria-label={`Remove Slide ${idx + 1}`}
                                                    style={{ padding: '1px 6px', borderRadius: '6px', border: '1px solid #fecaca', background: '#fef2f2', color: '#dc2626', fontSize: '11px', fontWeight: 800, cursor: 'pointer' }}
                                                >
                                                    ×
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    <input
                                        type="text"
                                        value={s.headline}
                                        onChange={(e) => updateDraftSlide(idx, 'headline', e.target.value)}
                                        placeholder={`Slide ${idx + 1} exact headline...`}
                                        style={{
                                            width: '100%',
                                            boxSizing: 'border-box',
                                            padding: '7px 9px',
                                            borderRadius: '7px',
                                            border: '1px solid #d8ccf0',
                                            fontSize: '12.5px',
                                            fontWeight: 700,
                                            color: '#111827',
                                        }}
                                    />
                                    <input
                                        type="text"
                                        value={s.subtext}
                                        onChange={(e) => updateDraftSlide(idx, 'subtext', e.target.value)}
                                        placeholder="Optional short subtext..."
                                        style={{
                                            width: '100%',
                                            boxSizing: 'border-box',
                                            padding: '6px 9px',
                                            borderRadius: '7px',
                                            border: '1px solid #ede6fa',
                                            fontSize: '12px',
                                            color: '#4b5563',
                                        }}
                                    />
                                </div>
                            ))}
                            {draftSlides.length < 7 && (
                                <button
                                    type="button"
                                    onClick={handleAddDraftSlide}
                                    style={{
                                        padding: '7px',
                                        borderRadius: '8px',
                                        border: '1px dashed #c4b5fd',
                                        background: '#ffffff',
                                        color: '#571c86',
                                        fontSize: '12px',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                    }}
                                >
                                    + Add Slide ({draftSlides.length}/7)
                                </button>
                            )}
                        </div>
                    )}
                </div>

                <button
                    type="button"
                    onClick={handleGenerateCarousel}
                    disabled={isGenerating}
                    style={{
                        width: '100%',
                        padding: '13px 16px',
                        borderRadius: '12px',
                        border: 'none',
                        background: 'linear-gradient(135deg, #571c86 0%, #9333ea 100%)',
                        color: '#ffffff',
                        fontSize: '14.5px',
                        fontWeight: 800,
                        cursor: isGenerating ? 'wait' : 'pointer',
                        boxShadow: '0 8px 20px rgba(87, 28, 134, 0.25)',
                    }}
                >
                    {isGenerating
                        ? progressText || `Generating ${slideCount} slides...`
                        : useExactDraftWords && draftSlides.some((s) => s.headline.trim())
                          ? `🎠 Generate Using My Exact Slides (${draftSlides.filter((s) => s.headline.trim()).length * CREDIT_COSTS.DESIGN_PER_VARIATION} credits)`
                          : `🎠 Generate ${slideCount}-Slide Carousel (${slideCount * CREDIT_COSTS.DESIGN_PER_VARIATION} credits)`}
                </button>
            </div>

            {/* RIGHT: Swipeable Carousel Preview */}
            <div
                ref={previewSectionRef}
                style={{
                    background: '#ffffff',
                    borderRadius: '16px',
                    border: '1px solid #e4dcf2',
                    padding: '18px',
                    boxShadow: '0 4px 18px rgba(87, 28, 134, 0.05)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '14px',
                }}
            >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                    <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#111827' }}>
                        Carousel Preview {slides.length > 0 ? `(${activeSlideIdx + 1}/${slides.length})` : ''}
                    </h3>
                    {slides.some((s) => s.image) && (
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            <button
                                type="button"
                                onClick={() => handleExportCurrentSlide(false)}
                                disabled={!currentSlide?.image || isExporting}
                                style={{
                                    padding: '6px 11px',
                                    borderRadius: '8px',
                                    border: '1px solid #d8ccf0',
                                    background: '#ffffff',
                                    color: '#374151',
                                    fontSize: '12px',
                                    fontWeight: 700,
                                    cursor: isExporting ? 'wait' : 'pointer',
                                }}
                            >
                                ⬇️ Save Slide
                            </button>
                            <button
                                type="button"
                                onClick={() => handleExportCurrentSlide(true)}
                                disabled={!currentSlide?.image || isExporting}
                                style={{
                                    padding: '6px 11px',
                                    borderRadius: '8px',
                                    border: '1px solid #d8ccf0',
                                    background: '#faf7ff',
                                    color: '#571c86',
                                    fontSize: '12px',
                                    fontWeight: 700,
                                    cursor: isExporting ? 'wait' : 'pointer',
                                }}
                            >
                                📤 Share Slide
                            </button>
                            <button
                                type="button"
                                onClick={() => handleExportDeck(false)}
                                disabled={isExporting}
                                style={{
                                    padding: '6px 12px',
                                    borderRadius: '8px',
                                    border: '1px solid #d8ccf0',
                                    background: '#ffffff',
                                    color: '#571c86',
                                    fontSize: '12px',
                                    fontWeight: 700,
                                    cursor: isExporting ? 'wait' : 'pointer',
                                }}
                            >
                                {isExporting
                                    ? 'Preparing...'
                                    : isNativeApp()
                                      ? `💾 Save All (${slides.filter((s) => s.image).length})`
                                      : `📦 ZIP (${slides.filter((s) => s.image).length})`}
                            </button>
                            <button
                                type="button"
                                onClick={() => handleExportDeck(true)}
                                disabled={isExporting}
                                style={{
                                    padding: '6px 12px',
                                    borderRadius: '8px',
                                    border: 'none',
                                    background: 'linear-gradient(135deg, #571c86 0%, #9333ea 100%)',
                                    color: '#ffffff',
                                    fontSize: '12px',
                                    fontWeight: 800,
                                    cursor: isExporting ? 'wait' : 'pointer',
                                }}
                            >
                                {isExporting ? 'Preparing...' : '📲 Post Carousel'}
                            </button>
                        </div>
                    )}
                </div>

                {isGenerating && (
                    <GenerationProgress
                        compact
                        title={progressText || 'Building your carousel...'}
                        stages={['Scripting your slides', 'Designing slide images', 'Quality check & save']}
                        currentStep={progressStep}
                        elapsedSec={progressElapsedSec}
                        style={{ maxWidth: '100%' }}
                    />
                )}

                {slides.length === 0 && !isGenerating ? (
                    <div
                        style={{
                            minHeight: '340px',
                            borderRadius: '12px',
                            border: '1px dashed #d8ccf0',
                            background: '#faf8fd',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: '24px',
                            textAlign: 'center',
                            color: '#6b7280',
                        }}
                    >
                        <div style={{ fontSize: '36px', marginBottom: '8px' }}>🎠</div>
                        <p style={{ margin: 0, fontWeight: 700, color: '#374151' }}>
                            Your swipeable slides will appear here
                        </p>
                        <p style={{ margin: '4px 0 0', fontSize: '12.5px' }}>
                            Enter a topic and tap Generate to create a face-locked carousel.
                        </p>
                    </div>
                ) : slides.length === 0 ? null : (
                    <>
                        {/* Active Slide Frame (supports mobile touch swipe left/right) */}
                        <div
                            onTouchStart={(e) => {
                                touchStartXRef.current = e.touches[0]?.clientX ?? null;
                            }}
                            onTouchEnd={(e) => {
                                if (touchStartXRef.current === null || slides.length < 2) return;
                                const endX = e.changedTouches[0]?.clientX ?? touchStartXRef.current;
                                const delta = endX - touchStartXRef.current;
                                touchStartXRef.current = null;
                                if (Math.abs(delta) > 40) {
                                    if (delta < 0) {
                                        setActiveSlideIdx((prev) => (prev + 1) % slides.length);
                                    } else {
                                        setActiveSlideIdx((prev) => (prev - 1 + slides.length) % slides.length);
                                    }
                                }
                            }}
                            style={{ position: 'relative', borderRadius: '12px', overflow: 'hidden', background: '#130e1c', minHeight: '300px', display: 'flex', alignItems: 'center', justifyContent: 'center', touchAction: 'pan-y' }}
                        >
                            {reloadingSlideIdx === activeSlideIdx || fixingTextSlideIdx === activeSlideIdx ? (
                                <div style={{ padding: '60px 20px', textAlign: 'center', color: '#e9d5ff' }}>
                                    <div className="spinner" style={{ margin: '0 auto 10px' }} />
                                    <p style={{ margin: 0, fontSize: '13px', fontWeight: 700 }}>
                                        {fixingTextSlideIdx === activeSlideIdx
                                            ? `Fixing text on Slide ${currentSlide?.slideNumber}...`
                                            : `Reloading Slide ${currentSlide?.slideNumber}...`}
                                    </p>
                                </div>
                            ) : currentSlide?.image ? (
                                (() => {
                                    const showLive = currentSlide.hasLiveOverlay ?? liveEditableText;
                                    const theme = getOverlayThemeSpec(templateId);
                                    const ratioCss = selectedFormat.aspectRatio.replace(':', ' / ');
                                    const cleanHandle = creatorHandle.trim()
                                        ? creatorHandle.trim().startsWith('@')
                                            ? creatorHandle.trim()
                                            : `@${creatorHandle.trim()}`
                                        : '';
                                    if (!showLive) {
                                        return (
                                            <img
                                                src={currentSlide.image.url}
                                                alt={`Slide ${currentSlide.slideNumber}`}
                                                style={{ width: '100%', maxHeight: '460px', objectFit: 'contain', display: 'block' }}
                                            />
                                        );
                                    }
                                    if (theme.isLightCard) {
                                        return (
                                            <div
                                                style={{
                                                    position: 'relative',
                                                    width: '100%',
                                                    maxWidth: '400px',
                                                    aspectRatio: ratioCss,
                                                    background: '#FAFAF7',
                                                    padding: '26px 22px 14px',
                                                    boxSizing: 'border-box',
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    justifyContent: 'space-between',
                                                    gap: '10px',
                                                }}
                                            >
                                                {slides.length > 1 && (
                                                    <span style={{ position: 'absolute', top: '12px', right: '14px', padding: '2px 9px', borderRadius: '999px', background: 'rgba(17,24,39,0.85)', color: '#fff', fontSize: '10.5px', fontWeight: 700 }}>
                                                        {currentSlide.slideNumber} / {slides.length}
                                                    </span>
                                                )}
                                                <div style={{ paddingTop: '6px' }}>
                                                    {currentSlide.headline && (
                                                        <div style={{ fontFamily: theme.fontFamily, fontWeight: 800, fontSize: `${Math.round(19 * fontScale)}px`, lineHeight: 1.15, color: theme.headlineColor }}>
                                                            {currentSlide.headline}
                                                        </div>
                                                    )}
                                                    {currentSlide.subtext && (
                                                        <div style={{ marginTop: '6px', fontSize: `${Math.round(11.5 * fontScale)}px`, fontWeight: 500, lineHeight: 1.35, color: theme.subtextColor }}>
                                                            {currentSlide.subtext}
                                                        </div>
                                                    )}
                                                </div>
                                                <div style={{ flex: 1, minHeight: 0, borderRadius: '12px', overflow: 'hidden', border: '1px solid rgba(17,24,39,0.08)' }}>
                                                    <img
                                                        src={currentSlide.image.url}
                                                        alt={`Slide ${currentSlide.slideNumber}`}
                                                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                                    />
                                                </div>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', minHeight: '16px', fontSize: '10.5px', fontWeight: 700 }}>
                                                    <span style={{ color: 'rgba(17,24,39,0.72)' }}>{cleanHandle}</span>
                                                    {showSwipeCue && currentSlide.slideNumber < slides.length && (
                                                        <span style={{ padding: '2px 8px', borderRadius: '999px', background: 'rgba(87,28,134,0.12)', color: '#571c86', fontWeight: 800 }}>
                                                            Swipe →
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    }
                                    return (
                                        <div
                                            style={{
                                                position: 'relative',
                                                width: '100%',
                                                maxWidth: selectedFormat.aspectRatio === '9:16' ? '275px' : '420px',
                                                aspectRatio: ratioCss,
                                                overflow: 'hidden',
                                                background: '#09090b',
                                            }}
                                        >
                                            <img
                                                src={currentSlide.image.url}
                                                alt={`Slide ${currentSlide.slideNumber}`}
                                                style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: '50% 28%', display: 'block' }}
                                            />
                                            <div
                                                style={{
                                                    position: 'absolute',
                                                    inset: 0,
                                                    background:
                                                        textPosition === 'top'
                                                            ? `linear-gradient(180deg, rgba(${theme.scrimRgb},0.84) 0%, rgba(${theme.scrimRgb},0.48) 38%, rgba(${theme.scrimRgb},0) 65%, rgba(${theme.scrimRgb},0.68) 100%)`
                                                            : textPosition === 'center'
                                                              ? `linear-gradient(180deg, rgba(${theme.scrimRgb},0.2) 0%, rgba(${theme.scrimRgb},0.65) 45%, rgba(${theme.scrimRgb},0.65) 65%, rgba(${theme.scrimRgb},0.72) 100%)`
                                                              : `linear-gradient(180deg, rgba(${theme.scrimRgb},0) 35%, rgba(${theme.scrimRgb},0.45) 62%, rgba(${theme.scrimRgb},0.88) 100%)`,
                                                    pointerEvents: 'none',
                                                }}
                                            />
                                            {slides.length > 1 && (
                                                <span style={{ position: 'absolute', top: '12px', right: '14px', padding: '3px 9px', borderRadius: '999px', background: 'rgba(15,10,26,0.58)', border: '1px solid rgba(255,255,255,0.25)', color: '#ffffff', fontSize: '10.5px', fontWeight: 700, pointerEvents: 'none' }}>
                                                    {currentSlide.slideNumber} / {slides.length}
                                                </span>
                                            )}
                                            <div
                                                style={{
                                                    position: 'absolute',
                                                    left: '18px',
                                                    right: '18px',
                                                    ...(textPosition === 'top'
                                                        ? { top: '34px' }
                                                        : textPosition === 'center'
                                                          ? { top: '50%', transform: 'translateY(-50%)' }
                                                          : { bottom: '38px' }),
                                                    pointerEvents: 'none',
                                                    textShadow: '0 2px 10px rgba(0,0,0,0.65)',
                                                }}
                                            >
                                                {currentSlide.headline && (
                                                    <div style={{ fontFamily: theme.fontFamily, fontWeight: 800, fontSize: `${Math.round(19 * fontScale)}px`, lineHeight: 1.15, color: theme.headlineColor }}>
                                                        {currentSlide.headline}
                                                    </div>
                                                )}
                                                {currentSlide.subtext && (
                                                    <div style={{ marginTop: '5px', fontSize: `${Math.round(11.5 * fontScale)}px`, fontWeight: 600, lineHeight: 1.32, color: theme.subtextColor }}>
                                                        {currentSlide.subtext}
                                                    </div>
                                                )}
                                            </div>
                                            <div style={{ position: 'absolute', left: '18px', right: '18px', bottom: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '10.5px', fontWeight: 700, pointerEvents: 'none' }}>
                                                <span style={{ color: 'rgba(255,255,255,0.9)', textShadow: '0 1px 4px rgba(0,0,0,0.6)' }}>{cleanHandle}</span>
                                                {showSwipeCue && currentSlide.slideNumber < slides.length && (
                                                    <span style={{ padding: '2px 8px', borderRadius: '999px', background: 'rgba(255,255,255,0.18)', color: '#ffffff', fontWeight: 800 }}>
                                                        Swipe →
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })()
                            ) : (
                                <div style={{ padding: '40px 20px', textAlign: 'center', color: '#e9d5ff' }}>
                                    {currentSlide?.error ? (
                                        <p style={{ margin: 0 }}>{currentSlide.error}</p>
                                    ) : (
                                        <>
                                            <div className="spinner" style={{ margin: '0 auto 10px' }} />
                                            <p style={{ margin: 0, fontSize: '13px' }}>Designing Slide {currentSlide?.slideNumber}...</p>
                                        </>
                                    )}
                                </div>
                            )}

                            {/* Prev / Next arrows */}
                            {slides.length > 1 && (
                                <>
                                    <button
                                        type="button"
                                        onClick={() => setActiveSlideIdx((prev) => (prev - 1 + slides.length) % slides.length)}
                                        aria-label="Previous slide"
                                        style={{
                                            position: 'absolute',
                                            left: '10px',
                                            top: '50%',
                                            transform: 'translateY(-50%)',
                                            width: '34px',
                                            height: '34px',
                                            borderRadius: '50%',
                                            border: 'none',
                                            background: 'rgba(17,24,39,0.75)',
                                            color: '#ffffff',
                                            fontSize: '18px',
                                            cursor: 'pointer',
                                        }}
                                    >
                                        ‹
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setActiveSlideIdx((prev) => (prev + 1) % slides.length)}
                                        aria-label="Next slide"
                                        style={{
                                            position: 'absolute',
                                            right: '10px',
                                            top: '50%',
                                            transform: 'translateY(-50%)',
                                            width: '34px',
                                            height: '34px',
                                            borderRadius: '50%',
                                            border: 'none',
                                            background: 'rgba(17,24,39,0.75)',
                                            color: '#ffffff',
                                            fontSize: '18px',
                                            cursor: 'pointer',
                                        }}
                                    >
                                        ›
                                    </button>
                                </>
                            )}
                        </div>

                        {/* Slide Selector Strip */}
                        <div style={{ display: 'flex', gap: '6px', overflowX: 'auto', paddingBottom: '2px' }}>
                            {slides.map((s, idx) => {
                                const active = idx === activeSlideIdx;
                                return (
                                    <button
                                        key={s.slideNumber}
                                        type="button"
                                        onClick={() => setActiveSlideIdx(idx)}
                                        style={{
                                            flex: '1 0 auto',
                                            padding: '6px 10px',
                                            borderRadius: '8px',
                                            border: active ? '2px solid #571c86' : '1px solid #e5e7eb',
                                            background: active ? '#faf5ff' : '#ffffff',
                                            color: active ? '#571c86' : '#374151',
                                            fontSize: '11.5px',
                                            fontWeight: 700,
                                            cursor: 'pointer',
                                        }}
                                    >
                                        Slide {s.slideNumber} {s.image ? '✓' : '…'}
                                    </button>
                                );
                            })}
                        </div>

                        {/* Per-Slide 1-by-1 Reload & Surgical Text Fix Controls */}
                        {currentSlide && !isGenerating && (
                            <div
                                style={{
                                    background: '#faf8fd',
                                    border: '1px solid #e4dcf2',
                                    borderRadius: '10px',
                                    padding: '10px 12px',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '7px',
                                }}
                            >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                                    <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#571c86' }}>
                                        Slide {currentSlide.slideNumber} · Tweak Text, Fix Typos or Reload
                                    </span>
                                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                        {currentSlide.image && !(currentSlide.hasLiveOverlay ?? liveEditableText) && (
                                            <button
                                                type="button"
                                                onClick={() => handleFixSlideText(activeSlideIdx)}
                                                disabled={reloadingSlideIdx !== null || fixingTextSlideIdx !== null}
                                                style={{
                                                    padding: '5px 10px',
                                                    borderRadius: '7px',
                                                    border: '1px solid #c4b5fd',
                                                    background: '#ffffff',
                                                    color: '#571c86',
                                                    fontSize: '11.5px',
                                                    fontWeight: 700,
                                                    cursor: fixingTextSlideIdx !== null ? 'wait' : 'pointer',
                                                }}
                                            >
                                                {fixingTextSlideIdx === activeSlideIdx ? 'Fixing...' : `✏️ Fix Text Only (${CREDIT_COSTS.DESIGN_PER_VARIATION} cr)`}
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => handleReloadSingleSlide(activeSlideIdx)}
                                            disabled={reloadingSlideIdx !== null || fixingTextSlideIdx !== null}
                                            style={{
                                                padding: '5px 10px',
                                                borderRadius: '7px',
                                                border: 'none',
                                                background: '#571c86',
                                                color: '#ffffff',
                                                fontSize: '11.5px',
                                                fontWeight: 700,
                                                cursor: reloadingSlideIdx !== null ? 'wait' : 'pointer',
                                            }}
                                        >
                                            {reloadingSlideIdx === activeSlideIdx ? 'Reloading...' : `🔄 Reload Slide (${CREDIT_COSTS.DESIGN_PER_VARIATION} cr)`}
                                        </button>
                                    </div>
                                </div>
                                <input
                                    type="text"
                                    value={currentSlide.headline}
                                    onChange={(e) => updateGeneratedSlideText(activeSlideIdx, 'headline', e.target.value)}
                                    placeholder="Slide headline..."
                                    style={{
                                        width: '100%',
                                        boxSizing: 'border-box',
                                        padding: '6px 9px',
                                        borderRadius: '7px',
                                        border: '1px solid #d8ccf0',
                                        fontSize: '12px',
                                        fontWeight: 700,
                                        color: '#111827',
                                        background: '#ffffff',
                                    }}
                                />
                                <input
                                    type="text"
                                    value={currentSlide.subtext}
                                    onChange={(e) => updateGeneratedSlideText(activeSlideIdx, 'subtext', e.target.value)}
                                    placeholder="Slide subtext..."
                                    style={{
                                        width: '100%',
                                        boxSizing: 'border-box',
                                        padding: '5px 9px',
                                        borderRadius: '7px',
                                        border: '1px solid #ede6fa',
                                        fontSize: '11.5px',
                                        color: '#4b5563',
                                        background: '#ffffff',
                                    }}
                                />
                                {(currentSlide.hasLiveOverlay ?? liveEditableText) && (
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', paddingTop: '4px' }}>
                                        <input
                                            type="text"
                                            value={creatorHandle}
                                            onChange={(e) => setCreatorHandle(e.target.value)}
                                            placeholder="@yourhandle"
                                            style={{
                                                width: '112px',
                                                padding: '4px 8px',
                                                borderRadius: '7px',
                                                border: '1px solid #d8ccf0',
                                                fontSize: '11px',
                                                color: '#111827',
                                                background: '#ffffff',
                                            }}
                                        />
                                        {templateId !== 'clean_card' && (
                                            <div style={{ display: 'inline-flex', borderRadius: '7px', overflow: 'hidden', border: '1px solid #d8ccf0' }}>
                                                {(['bottom', 'center', 'top'] as const).map((pos) => (
                                                    <button
                                                        key={pos}
                                                        type="button"
                                                        onClick={() => setTextPosition(pos)}
                                                        style={{
                                                            padding: '4px 7px',
                                                            border: 'none',
                                                            background: textPosition === pos ? '#571c86' : '#ffffff',
                                                            color: textPosition === pos ? '#ffffff' : '#4b5563',
                                                            fontSize: '10.5px',
                                                            fontWeight: 700,
                                                            cursor: 'pointer',
                                                            textTransform: 'capitalize',
                                                        }}
                                                    >
                                                        {pos}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#ffffff', border: '1px solid #d8ccf0', borderRadius: '7px', padding: '2px 6px' }}>
                                            <button type="button" onClick={() => setFontScale((s) => Math.max(0.8, Number((s - 0.1).toFixed(2))))} style={{ border: 'none', background: 'transparent', fontWeight: 800, color: '#571c86', cursor: 'pointer', padding: '0 3px' }}>A-</button>
                                            <span style={{ fontSize: '10.5px', color: '#4b5563', fontWeight: 700 }}>{Math.round(fontScale * 100)}%</span>
                                            <button type="button" onClick={() => setFontScale((s) => Math.min(1.25, Number((s + 0.1).toFixed(2))))} style={{ border: 'none', background: 'transparent', fontWeight: 800, color: '#571c86', cursor: 'pointer', padding: '0 3px' }}>A+</button>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setShowSwipeCue((prev) => !prev)}
                                            style={{
                                                padding: '4px 8px',
                                                borderRadius: '7px',
                                                border: showSwipeCue ? '1px solid #571c86' : '1px solid #d1d5db',
                                                background: showSwipeCue ? '#f3e8ff' : '#ffffff',
                                                color: showSwipeCue ? '#571c86' : '#6b7280',
                                                fontSize: '10.5px',
                                                fontWeight: 700,
                                                cursor: 'pointer',
                                            }}
                                        >
                                            {showSwipeCue ? '✓ Swipe →' : 'Swipe → Off'}
                                        </button>
                                        {user && currentSlide.image && (
                                            <button
                                                type="button"
                                                onClick={handleSaveEditedSlidesToLibrary}
                                                disabled={isSavingLibrary}
                                                style={{
                                                    padding: '4px 9px',
                                                    borderRadius: '7px',
                                                    border: '1px solid #571c86',
                                                    background: '#571c86',
                                                    color: '#ffffff',
                                                    fontSize: '10.5px',
                                                    fontWeight: 700,
                                                    cursor: isSavingLibrary ? 'wait' : 'pointer',
                                                }}
                                            >
                                                {isSavingLibrary ? 'Saving...' : '💾 Save Edits to Library'}
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Caption & Hashtags */}
                        {caption && (
                            <div style={{ background: '#faf8fd', border: '1px solid #e9defa', borderRadius: '10px', padding: '12px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                                    <span style={{ fontSize: '12px', fontWeight: 800, color: '#4c1d95' }}>Ready-to-Post Caption</span>
                                    <button
                                        type="button"
                                        onClick={handleCopyCaption}
                                        style={{
                                            padding: '4px 10px',
                                            borderRadius: '999px',
                                            border: '1px solid #d8ccf0',
                                            background: '#ffffff',
                                            color: '#571c86',
                                            fontSize: '11.5px',
                                            fontWeight: 700,
                                            cursor: 'pointer',
                                        }}
                                    >
                                        📋 Copy All
                                    </button>
                                </div>
                                <p style={{ margin: '0 0 6px', fontSize: '12.5px', color: '#1f2937', whiteSpace: 'pre-wrap' }}>{caption}</p>
                                {hashtags.length > 0 && (
                                    <p style={{ margin: 0, fontSize: '12px', color: '#7e22ce', fontWeight: 600 }}>{hashtags.join(' ')}</p>
                                )}
                            </div>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};
