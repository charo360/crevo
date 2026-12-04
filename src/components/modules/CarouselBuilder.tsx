import React, { FC, useRef, useState } from 'react';
import type { GoogleGenAI } from '@google/genai';
import { toast } from 'react-toastify';
import { ColorsState, ImageAsset, LogoState, PreferencesState, SavedCharacter } from '../../types';
import { generateDesign } from '../../core/services/ai-providers/gemini';
import { fileToBase64 } from '../../shared/utils/image-utils';
import { apiRequest } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import { CREDIT_COSTS, deductCredits, hasEnoughCredits } from '../../services/payments/creditService';
import { triggerOutOfCreditsModal } from '../modals/OutOfCreditsModal';
import { saveImageToLibrary } from '../../services/libraryService';
import { exportOrShareImage, exportOrShareImages, isNativeApp } from '../../lib/capacitor';

interface CarouselSlidePlan {
    slideNumber: number;
    role: string;
    headline: string;
    subtext: string;
    visualScene: string;
}

interface GeneratedCarouselSlide extends CarouselSlidePlan {
    image?: ImageAsset;
    error?: string;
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
    const [slideCount, setSlideCount] = useState<3 | 5>(5);
    const [topic, setTopic] = useState<string>('');
    const [selectedPhotos, setSelectedPhotos] = useState<ImageAsset[]>(() =>
        savedCharacters.length === 1 ? savedCharacters[0].photos : []
    );
    const [isSuggesting, setIsSuggesting] = useState(false);
    const [isDrafting, setIsDrafting] = useState(false);
    const [draftSlides, setDraftSlides] = useState<CarouselSlidePlan[]>([]);
    const [useExactDraftWords, setUseExactDraftWords] = useState(false);
    const [isGenerating, setIsGenerating] = useState(false);
    const [progressText, setProgressText] = useState('');
    const [slides, setSlides] = useState<GeneratedCarouselSlide[]>([]);
    const [activeSlideIdx, setActiveSlideIdx] = useState(0);
    const [caption, setCaption] = useState('');
    const [hashtags, setHashtags] = useState<string[]>([]);
    const [isExporting, setIsExporting] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const selectedFormat = CAROUSEL_FORMATS.find((f) => f.id === formatId) || CAROUSEL_FORMATS[0];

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
            const res = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    contents: {
                        parts: [
                            {
                                text: `Suggest 1 viral, high-save ${slideCount}-slide carousel topic for ${selectedFormat.label}.
Creator niche: ${brandNicheBio || brandChannelName || 'content creator & personal growth'}.
Return ONLY the plain 1-sentence topic (no quotes, no numbering, no markdown).`,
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
                setTopic(cleaned);
                toast.success('Carousel topic ready!');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Could not suggest a topic.');
        } finally {
            setIsSuggesting(false);
        }
    };

    const handleDraftFromIdea = async () => {
        if (isDrafting || isGenerating) return;
        if (!topic.trim()) {
            toast.warning('Write your idea in the box above first, then click Draft Slides.');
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
                                text: `You are a viral social media carousel writer for ${selectedFormat.label}.
Turn this creator's idea into a cohesive ${slideCount}-slide carousel draft they can review and edit before generating images: "${topic.trim()}".
Creator context: ${brandNicheBio || brandChannelName || 'personal creator'}.

Rules:
- Slide 1: Scroll-stopping hook cover (max 6 words headline).
- Middle slides: Punchy, actionable value points (max 7 words headline + short 1-line subtext).
- Final slide: Strong Save & Follow call-to-action.
- Sound 100% human — no AI buzzwords ("unleash", "elevate", "game-changer").

Return STRICT JSON only (no markdown fences):
{
  "slides": [
    {"slideNumber": 1, "role": "Hook Cover", "headline": "Short Bold Hook", "subtext": "Optional short subtitle", "visualScene": "Vivid real-world photo direction featuring the creator"}
  ],
  "caption": "Engaging first-person caption encouraging saves and swipes",
  "hashtags": ["#creator", "#tips", "#growth"]
}`,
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

    const handleGenerateCarousel = async () => {
        if (isGenerating) return;
        const hasCustomDraft = useExactDraftWords && draftSlides.some((s) => s.headline.trim().length > 0);
        if (!topic.trim() && !hasCustomDraft) {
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
                triggerOutOfCreditsModal({
                    requiredCredits,
                    actionLabel: `Generating a ${effectiveSlideCount}-slide Carousel`,
                });
                toast.error(`Insufficient credits. A ${effectiveSlideCount}-slide carousel requires ${requiredCredits} credits.`);
                return;
            }
        }

        setIsGenerating(true);
        setSlides([]);
        setActiveSlideIdx(0);
        if (!hasCustomDraft) {
            setCaption('');
            setHashtags([]);
        }
        setProgressText(
            hasCustomDraft
                ? `Preparing your ${effectiveSlideCount} custom slides...`
                : `Scripting ${slideCount} cohesive slides...`
        );

        try {
            let plannedSlides: CarouselSlidePlan[] = [];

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
            } else {
                // Step 1: Script all slides + caption & hashtags
                const planRes = await apiRequest<any>('/api/ai/generate', {
                    method: 'POST',
                    body: JSON.stringify({
                        model: 'google/gemini-3.5-flash',
                        contents: {
                            parts: [
                                {
                                    text: `You are a viral social media carousel director for ${selectedFormat.label}.
Create a cohesive ${slideCount}-slide carousel about: "${topic.trim()}".
Creator context: ${brandNicheBio || brandChannelName || 'personal creator'}.

Rules:
- Slide 1: Scroll-stopping hook cover (max 6 words headline).
- Middle slides: Punchy, actionable value points (max 7 words headline + short 1-line subtext).
- Final slide: Strong Save & Follow call-to-action.
- Keep a consistent visual aesthetic across all slides featuring the creator naturally in each slide.

Return STRICT JSON only (no markdown fences):
{
  "slides": [
    {"slideNumber": 1, "role": "Hook Cover", "headline": "Short Bold Hook", "subtext": "Optional short subtitle", "visualScene": "Vivid real-world photo direction featuring the creator"}
  ],
  "caption": "Engaging first-person caption encouraging saves and swipes",
  "hashtags": ["#creator", "#tips", "#growth"]
}`,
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

                setCaption(String(parsed.caption || '').trim());
                if (Array.isArray(parsed.hashtags)) {
                    setHashtags(
                        parsed.hashtags
                            .map((h: any) => String(h).trim())
                            .filter(Boolean)
                            .map((h: string) => (h.startsWith('#') ? h : `#${h}`))
                    );
                }
            }

            if (plannedSlides.length === 0) {
                throw new Error('Could not generate slide plan. Please try again.');
            }

            const workingSlides: GeneratedCarouselSlide[] = plannedSlides.map((s) => ({ ...s }));
            setSlides([...workingSlides]);

            // Step 2: Generate each slide sequentially so identity & consistency stay crisp and live progress updates
            let generatedCount = 0;
            for (let i = 0; i < workingSlides.length; i++) {
                const s = workingSlides[i];
                setProgressText(`Designing slide ${i + 1} of ${workingSlides.length}: "${s.headline}"...`);
                try {
                    const results = await generateDesign(
                        ai,
                        selectedPhotos,
                        logo,
                        colors,
                        {
                            ...preferences,
                            variations: 1,
                            style: preferences.style || 'Modern Minimalist',
                        },
                        'daily_post',
                        null,
                        `Slide ${i + 1}/${workingSlides.length} (${s.role}) of a cohesive ${selectedFormat.label} carousel about "${topic.trim()}".`,
                        {
                            headline: s.headline,
                            headlineFont: 'Montserrat',
                            headlineSize: 52,
                            headlineWeight: 'bold',
                            headlineItalic: false,
                            headlineColor: '#FFFFFF',
                            subheadline: s.subtext,
                            subheadlineFont: 'Inter',
                            subheadlineSize: 24,
                            subheadlineWeight: 'normal',
                            subheadlineItalic: false,
                            subheadlineColor: '#F3E8FF',
                            body: `CAROUSEL SLIDE ${i + 1} OF ${workingSlides.length} (${s.role}) for ${selectedFormat.label} about "${topic.trim()}". Visual scene: ${s.visualScene}. Keep identical visual identity, cohesive brand palette, clean high-contrast readable typography, and preserve 100% of the exact person's real face and physique from the reference photos.`,
                            author: '',
                        },
                        'improve',
                        null,
                        selectedFormat.aspectRatio
                    );

                    const img = results?.[0]?.image;
                    if (img) {
                        workingSlides[i] = { ...s, image: img };
                        generatedCount++;
                        setSlides([...workingSlides]);
                        if (i === 0) setActiveSlideIdx(0);
                        if (user && img.url?.startsWith('data:image/')) {
                            saveImageToLibrary({
                                dataUrl: img.url,
                                type: 'thumbnail',
                                title: `Carousel Slide ${i + 1}: ${s.headline}`,
                                platform: 'daily_post',
                                aspectRatio: selectedFormat.aspectRatio,
                            });
                        }
                    } else {
                        workingSlides[i] = { ...s, error: 'Slide generation returned no image.' };
                        setSlides([...workingSlides]);
                    }
                } catch (slideErr: any) {
                    workingSlides[i] = { ...s, error: slideErr?.message || 'Failed to generate slide.' };
                    setSlides([...workingSlides]);
                }
            }

            if (generatedCount > 0 && user) {
                await deductCredits(
                    user.id,
                    `Face-Locked Carousel (${generatedCount} slides)`,
                    generatedCount * CREDIT_COSTS.DESIGN_PER_VARIATION,
                    { feature: 'carousel', slideCount: generatedCount }
                );
                await refreshCredits();
            }

            if (generatedCount > 0) {
                toast.success(`${generatedCount}-slide carousel ready to post!`);
            } else {
                toast.error('Could not generate carousel slides. Please try again.');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Failed to generate carousel.');
        } finally {
            setIsGenerating(false);
            setProgressText('');
        }
    };

    const currentSlide = slides[activeSlideIdx];

    const handleExportCurrentSlide = async (preferShare: boolean) => {
        if (!currentSlide?.image || isExporting) return;
        setIsExporting(true);
        try {
            const fullCaption = [caption, hashtags.join(' ')].filter(Boolean).join('\n\n');
            await exportOrShareImage({
                imageUrl: currentSlide.image.url,
                filename: `crevo-carousel-slide-${activeSlideIdx + 1}-${Date.now()}.png`,
                shareText: preferShare ? fullCaption : undefined,
                preferNativeShare: preferShare,
            });
        } catch (err: any) {
            toast.error(err?.message || 'Could not export slide.');
        } finally {
            setIsExporting(false);
        }
    };

    const handleDownloadAllSlides = async () => {
        const ready = slides.filter((s) => s.image?.url);
        if (ready.length === 0 || isExporting) return;
        setIsExporting(true);
        try {
            const fullCaption = [caption, hashtags.join(' ')].filter(Boolean).join('\n\n');
            const mode = await exportOrShareImages({
                images: ready.map((s) => ({
                    imageUrl: s.image!.url,
                    filename: `slide-${String(s.slideNumber).padStart(2, '0')}.png`,
                })),
                zipFilename: `crevo-carousel-${ready.length}-slides-${Date.now()}.zip`,
                shareText: fullCaption || undefined,
                captionText: fullCaption || undefined,
            });
            if (mode === 'shared') {
                toast.success(`Opened share sheet with all ${ready.length} slides!`);
            } else {
                toast.success(
                    ready.length > 1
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
                gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))',
                gap: '20px',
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
                <div>
                    <h3 style={{ margin: '0 0 4px', fontSize: '16px', fontWeight: 800, color: '#111827' }}>
                        🎠 Face-Locked Multi-Slide Carousel
                    </h3>
                    <p style={{ margin: 0, fontSize: '12.5px', color: '#6b7280' }}>
                        1 topic → cohesive swipeable slides locked to your real face &amp; brand style.
                    </p>
                </div>

                {/* 1. Format & Slide Count */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                        {CAROUSEL_FORMATS.map((fmt) => {
                            const active = formatId === fmt.id;
                            return (
                                <button
                                    key={fmt.id}
                                    type="button"
                                    onClick={() => setFormatId(fmt.id)}
                                    style={{
                                        padding: '6px 11px',
                                        borderRadius: '999px',
                                        border: active ? '1.5px solid #571c86' : '1px solid #e5e7eb',
                                        background: active ? '#571c86' : '#f9fafb',
                                        color: active ? '#ffffff' : '#374151',
                                        fontSize: '12px',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                    }}
                                >
                                    {fmt.label}
                                </button>
                            );
                        })}
                    </div>
                    <div style={{ display: 'flex', gap: '6px' }}>
                        {([3, 5] as const).map((cnt) => (
                            <button
                                key={cnt}
                                type="button"
                                onClick={() => setSlideCount(cnt)}
                                style={{
                                    padding: '6px 11px',
                                    borderRadius: '999px',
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
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                        <label style={{ fontSize: '12px', fontWeight: 800, color: '#374151' }}>
                            Carousel Topic
                        </label>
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

                    {/* Draft & Review (Free) OR Write / Paste My Own Exact Words */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
                        <button
                            type="button"
                            onClick={handleDraftFromIdea}
                            disabled={isDrafting || isGenerating}
                            style={{
                                flex: '1 1 160px',
                                padding: '8px 12px',
                                borderRadius: '9px',
                                border: '1.5px solid #c4b5fd',
                                background: '#faf5ff',
                                color: '#571c86',
                                fontSize: '12px',
                                fontWeight: 700,
                                cursor: isDrafting ? 'wait' : 'pointer',
                            }}
                        >
                            {isDrafting ? 'Drafting slides...' : '✨ Draft Slides from Idea (Free)'}
                        </button>
                        <button
                            type="button"
                            onClick={handleOpenOwnWords}
                            disabled={isDrafting || isGenerating}
                            style={{
                                flex: '1 1 160px',
                                padding: '8px 12px',
                                borderRadius: '9px',
                                border: useExactDraftWords ? '1.5px solid #571c86' : '1.5px solid #e5e7eb',
                                background: useExactDraftWords ? '#f3e8ff' : '#ffffff',
                                color: '#374151',
                                fontSize: '12px',
                                fontWeight: 700,
                                cursor: 'pointer',
                            }}
                        >
                            ✍️ Use My Own Words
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
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <span style={{ fontSize: '12px', fontWeight: 800, color: '#571c86' }}>
                                    ✍️ Your Exact Slide Wording (edit freely — used verbatim)
                                </span>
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
                                    <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#7e22ce', textTransform: 'uppercase' }}>
                                        Slide {idx + 1} · {s.role}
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
                                onClick={handleDownloadAllSlides}
                                disabled={isExporting}
                                style={{
                                    padding: '6px 12px',
                                    borderRadius: '8px',
                                    border: 'none',
                                    background: '#571c86',
                                    color: '#ffffff',
                                    fontSize: '12px',
                                    fontWeight: 700,
                                    cursor: isExporting ? 'wait' : 'pointer',
                                }}
                            >
                                {isExporting
                                    ? 'Preparing...'
                                    : isNativeApp()
                                      ? `💾 Export All (${slides.filter((s) => s.image).length})`
                                      : `📦 Download All (${slides.filter((s) => s.image).length})`}
                            </button>
                        </div>
                    )}
                </div>

                {slides.length === 0 ? (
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
                        {isGenerating ? (
                            <>
                                <div className="spinner" style={{ marginBottom: '12px' }} />
                                <p style={{ margin: 0, fontWeight: 700, color: '#571c86' }}>{progressText}</p>
                            </>
                        ) : (
                            <>
                                <div style={{ fontSize: '36px', marginBottom: '8px' }}>🎠</div>
                                <p style={{ margin: 0, fontWeight: 700, color: '#374151' }}>
                                    Your swipeable slides will appear here
                                </p>
                                <p style={{ margin: '4px 0 0', fontSize: '12.5px' }}>
                                    Enter a topic and tap Generate to create a face-locked carousel.
                                </p>
                            </>
                        )}
                    </div>
                ) : (
                    <>
                        {/* Active Slide Frame */}
                        <div style={{ position: 'relative', borderRadius: '12px', overflow: 'hidden', background: '#130e1c', minHeight: '300px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            {currentSlide?.image ? (
                                <img
                                    src={currentSlide.image.url}
                                    alt={`Slide ${currentSlide.slideNumber}`}
                                    style={{ width: '100%', maxHeight: '460px', objectFit: 'contain', display: 'block' }}
                                />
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
