import { GoogleGenAI, Part, Modality, GenerateContentResponse } from "@google/genai";
import { 
    ImageAsset, LogoState, ColorsState, PreferencesState, Platform, 
    TextState, DesignResult, ThumbnailScore, ResizeOption 
} from '../../../../../types';
import { PLATFORM_CONFIGS } from '../../../../../constants';
import { imageGenRateLimiter } from '../../../../infrastructure/rate-limiting';
import { retryWithBackoff } from '../../../../infrastructure/retry-handlers';
import { optimizeImageForAI, optimizeImageForRetouch } from '../../../../processors/image';
import { errorTracker } from '../../../../infrastructure/error-tracking';
import { performanceMonitor } from '../../../../infrastructure/performance-monitoring';
import { getModelWithFallback, callWithFallback } from '../config';

interface ImprovementPlan {
    originalScore: number;
    weaknesses: string[];
    variationPlans: Array<{ label: string; hookText?: string; instructions: string }>;
}

// The image models only emit standard ratios, so a 1.91:1 X card comes back as
// 16:9. X crops it when displaying the card; deliver that same crop up front so
// the saved file matches what people actually see.
async function centerCropToTwitterCard(
    base64: string,
    mimeType: string
): Promise<{ base64: string; mimeType: string }> {
    const targetRatio = 1.91;
    try {
        const bin = atob(base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }));
        const { width, height } = bitmap;
        const currentRatio = width / height;
        let cropW = width;
        let cropH = height;
        if (currentRatio > targetRatio) {
            cropW = Math.round(height * targetRatio);
        } else {
            cropH = Math.round(width / targetRatio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = cropW;
        canvas.height = cropH;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('canvas unavailable');
        ctx.drawImage(bitmap, Math.round((width - cropW) / 2), Math.round((height - cropH) / 2), cropW, cropH, 0, 0, cropW, cropH);
        bitmap.close?.();
        const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
        return { base64: dataUrl.split(',')[1] || base64, mimeType: 'image/jpeg' };
    } catch {
        // Canvas unavailable — ship the 16:9 render rather than failing.
        return { base64, mimeType };
    }
}

const DEFAULT_IMPROVE_PLANS: Array<{ label: string; hookText?: string; instructions: string }> = [
    {
        label: 'Clean Upgrade',
        instructions:
            'Keep the same recognizable subject and topic, but noticeably brighten and sharpen the subject with studio rim lighting, clean up/soften background distractions, boost color vibrancy, and make the text much bolder and easier to read on mobile.',
    },
    {
        label: 'Bold Redesign',
        instructions:
            'Keep the exact same person/subject likeness and video topic, but noticeably upgrade the framing (tighter, more expressive rule-of-thirds crop), replace or dramatically re-light the background for strong foreground separation, and replace cluttered text with a punchy 2-4 word high-contrast headline.',
    },
    {
        label: 'Viral High-CTR',
        instructions:
            'Keep the exact same person/subject likeness and core video story, but push visual drama and curiosity to the max: cinematic high-contrast color grading, dramatic lighting/depth glow around the focal point, bold viral typography, and clean visual hierarchy.',
    },
    {
        label: 'Cinematic Spotlight',
        instructions:
            'Keep the exact same person/subject likeness and core story, but use moody cinematic lighting with a strong warm/cool split glow, dark atmospheric vignette around the edges, and ultra-clean hero typography placed for instant focal lock.',
    },
    {
        label: 'Curiosity Twist',
        instructions:
            'Keep the exact same person/subject likeness and video topic, but emphasize emotional tension and curiosity: zoom in closer on facial expressions, heighten contrast between foreground and background, and use a bold, minimal 2-3 word hook that creates an irresistible curiosity gap.',
    },
];

const DEFAULT_GENERATE_LABELS = [
    'Close-Up Impact',
    'Storytelling Split',
    'Minimalist Viral',
    'Cinematic Drama',
    'Bold Contrast',
];

function safeParseJson<T>(raw: string | undefined): T | null {
    if (!raw) return null;
    try {
        const cleaned = raw.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
        return JSON.parse(cleaned) as T;
    } catch {
        const match = raw.match(/\{[\s\S]*\}/);
        if (match) {
            try {
                return JSON.parse(match[0]) as T;
            } catch {
                return null;
            }
        }
        return null;
    }
}

function sampleTranscriptArc(transcript: string | null, maxChars = 9000): string {
    if (!transcript) return '';
    const trimmed = transcript.trim();
    if (trimmed.length <= maxChars) return trimmed;
    const sliceLen = Math.floor(maxChars / 3);
    const midStart = Math.floor((trimmed.length - sliceLen) / 2);
    const opening = trimmed.slice(0, sliceLen);
    const middle = trimmed.slice(midStart, midStart + sliceLen);
    const ending = trimmed.slice(trimmed.length - sliceLen);
    return `[OPENING]: ${opening}\n\n[MIDDLE]: ${middle}\n\n[CLIMAX / ENDING]: ${ending}`;
}

async function analyzeThumbnailForImprovement(
    ai: GoogleGenAI,
    thumbnail: ImageAsset,
    originalTitle: string,
    transcript: string | null,
    variationCount: number
): Promise<ImprovementPlan> {
    const planSlots = DEFAULT_IMPROVE_PLANS.slice(0, variationCount)
        .map(
            (p) =>
                `    { "label": "${p.label}", "hookText": "<2-4 word viral, high-CTR thumbnail text hook in the video's language>", "instructions": "<specific visible improvements for ${p.label} while keeping the real subject likeness>" }`
        )
        .join(',\n');

    const sampledTranscript = sampleTranscriptArc(transcript, 9000);

    try {
        const prompt = `You are a Top 0.1% YouTube Viral Hook Copywriter & Thumbnail CTR Strategist.
Analyze the attached YouTube thumbnail, video title, and transcript critically.

Video Title: "${originalTitle || 'Unknown'}"
${sampledTranscript ? `Transcript (Opening, Middle & Climax):\n"${sampledTranscript}"` : ''}

VIRAL THUMBNAIL CAPTION (hookText) RULES:
- MUST be 2 to 4 words MAX (ultra-short, instant 0.5-second mobile scan).
- NEVER repeat the full video title word-for-word — complement the title to create a powerful curiosity gap.
- Pull the highest-stakes emotional, conflict, shock, or reveal angle from the transcript/title.
- Match the language of the video title / original thumbnail with 100% accurate spelling (use ALL CAPS or punchy title case).
- Give EACH variation a DIFFERENT psychological hook angle (e.g. Curiosity, Conflict/Drama, Bold Reveal, Shock Twist).

Return ONLY valid JSON with this exact schema (${variationCount} distinct variationPlans):
{
  "originalScore": <integer 30-85 representing current CTR strength>,
  "weaknesses": [<3 specific, concrete visual weaknesses in lighting, framing, contrast, background clutter, or text readability>],
  "variationPlans": [
${planSlots}
  ]
}`;

        const response = await ai.models.generateContent({
            model: getModelWithFallback('TEXT', false),
            contents: {
                parts: [
                    { inlineData: { data: thumbnail.base64, mimeType: thumbnail.mimeType } },
                    { text: prompt },
                ],
            },
            config: {
                responseMimeType: 'application/json',
                temperature: 0.4,
            } as any,
        });

        const parsed = safeParseJson<ImprovementPlan>(response.text);
        if (
            parsed &&
            typeof parsed.originalScore === 'number' &&
            Array.isArray(parsed.weaknesses) &&
            Array.isArray(parsed.variationPlans) &&
            parsed.variationPlans.length >= 1
        ) {
            // Pad with defaults if fewer plans were returned than requested
            const plans = [...parsed.variationPlans];
            while (plans.length < variationCount) {
                plans.push(DEFAULT_IMPROVE_PLANS[plans.length % DEFAULT_IMPROVE_PLANS.length]);
            }
            return {
                originalScore: Math.max(20, Math.min(95, Math.round(parsed.originalScore))),
                weaknesses: parsed.weaknesses.slice(0, 4),
                variationPlans: plans.slice(0, variationCount),
            };
        }
    } catch (err) {
        console.warn('Thumbnail pre-analysis failed, using default improvement plans:', err);
    }

    return {
        originalScore: 58,
        weaknesses: [
            'Subject needs stronger lighting and separation from the background',
            'Color contrast and visual hierarchy can be sharpened for small mobile screens',
            'Text readability and focal hook can be made bolder and cleaner',
        ],
        variationPlans: DEFAULT_IMPROVE_PLANS.slice(0, variationCount),
    };
}

async function scoreGeneratedThumbnails(
    ai: GoogleGenAI,
    results: DesignResult[],
    variationLabels: string[],
    platform: Platform,
    originalScore?: number
): Promise<DesignResult[]> {
    const validEntries = results
        .map((result, idx) => ({ result, idx, label: variationLabels[idx] || `Variation ${idx + 1}` }))
        .filter((e) => Boolean(e.result.image));

    if (validEntries.length === 0) return results;

    try {
        const label =
            platform === 'youtube_improve' || platform === 'youtube' ? 'YouTube thumbnail' : `${platform} design`;

        const parts: Part[] = [];
        validEntries.forEach((entry, pos) => {
            parts.push({ text: `Image ${pos + 1} (${entry.label}):` });
            parts.push({
                inlineData: {
                    data: entry.result.image!.base64,
                    mimeType: entry.result.image!.mimeType,
                },
            });
        });

        parts.push({
            text: `Compare all ${validEntries.length} ${label} variation(s) side-by-side for mobile feed Click-Through Rate (CTR).
IMPORTANT:
- Evaluate each image critically and relatively against the others.
- Do NOT assign identical overall scores or identical sub-scores to different variations—clearly differentiate which variation has stronger readability, contrast, and emotional hook.
- Use a realistic spread (e.g. 68 to 95) based on actual visual differences.

Return ONLY valid JSON with this exact schema:
{
  "scores": [
    {
      "index": 0,
      "overall": <integer 55-98>,
      "readability": <integer 50-99>,
      "contrast": <integer 50-99>,
      "curiosity": <integer 50-99>,
      "summary": "<one short sentence (max 14 words) specific to THIS variation's unique strengths/tradeoffs>"
    }
  ]
}
Include exactly ${validEntries.length} items in "scores" ordered by index 0 to ${validEntries.length - 1}.`,
        });

        const response = await ai.models.generateContent({
            model: getModelWithFallback('TEXT', false),
            contents: { parts },
            config: {
                responseMimeType: 'application/json',
                temperature: 0.4,
            } as any,
        });

        const parsed = safeParseJson<{ scores: Array<Partial<ThumbnailScore> & { index?: number }> }>(response.text);
        if (parsed && Array.isArray(parsed.scores) && parsed.scores.length > 0) {
            const scored = [...results];
            validEntries.forEach((entry, pos) => {
                const item = parsed.scores.find((s) => s.index === pos) || parsed.scores[pos];
                if (item && typeof item.overall === 'number') {
                    const overall = Math.max(40, Math.min(99, Math.round(item.overall)));
                    const score: ThumbnailScore = {
                        overall,
                        readability: Math.max(40, Math.min(99, Math.round(item.readability ?? overall))),
                        contrast: Math.max(40, Math.min(99, Math.round(item.contrast ?? overall))),
                        curiosity: Math.max(40, Math.min(99, Math.round(item.curiosity ?? overall))),
                        summary: item.summary || 'Strong focal contrast and mobile readability.',
                        variationLabel: entry.label,
                        ...(originalScore !== undefined
                            ? { originalScore, delta: overall - originalScore }
                            : {}),
                    };
                    scored[entry.idx] = { ...scored[entry.idx], score };
                }
            });

            // Highlight the single highest-scoring variation as Top Pick when multiple variations exist
            if (scored.length > 1) {
                let bestIdx = -1;
                let bestScore = -1;
                scored.forEach((item, idx) => {
                    if (item.score && item.score.overall > bestScore) {
                        bestScore = item.score.overall;
                        bestIdx = idx;
                    }
                });
                if (bestIdx >= 0 && scored[bestIdx].score) {
                    scored[bestIdx] = {
                        ...scored[bestIdx],
                        score: { ...scored[bestIdx].score!, isTopPick: true },
                    };
                }
            }

            return scored;
        }
    } catch (err) {
        console.warn('Comparative thumbnail scoring failed:', err);
    }

    return results;
}

export type ImproveMode = 'improve' | 'reimagine';

export const generateDesign = async (
    ai: GoogleGenAI, 
    images: ImageAsset[], 
    logo: LogoState, 
    colors: ColorsState, 
    preferences: PreferencesState, 
    platform: Platform, 
    transcript: string | null, 
    originalTitle: string, 
    currentText: TextState,
    improveMode: ImproveMode = 'improve',
    referenceThumbnail: ImageAsset | null = null,
    customAspectRatio?: string,
    onProgress?: (step: number) => void
): Promise<DesignResult[]> => {
    return performanceMonitor.measureFunction('generateDesign', async () => {
        let finalPrompt = '';
        try {
            // Rate limiting: Acquire permission before making API calls
            await imageGenRateLimiter.acquire(`generate-${platform}`);

            const platformConfig =
                PLATFORM_CONFIGS[platform] ||
                PLATFORM_CONFIGS['daily_post'] ||
                Object.values(PLATFORM_CONFIGS)[0];
            const effectiveAspectRatio = customAspectRatio || platformConfig?.aspectRatio || '4:5';
            const originalYouTubeThumbnail = images.find(img => img.id.startsWith('yt_'));
            // fal edit models accept at most 5 images: reserve slots for the style reference and logo so they are never silently dropped.
            // Product photos (business brand kit) share the user budget with person photos; at most 2 products, and always keep 1 slot for a person.
            const reservedSlots = (referenceThumbnail ? 1 : 0) + (logo?.base64 ? 1 : 0);
            const availableUserSlots = Math.max(1, 5 - reservedSlots);
            const productImagesAll = images.filter(img => img.productId && !img.id.startsWith('yt_'));
            const productImages = productImagesAll.slice(0, Math.min(2, Math.max(0, availableUserSlots - 1)));
            const maxPersonPhotos = Math.max(1, availableUserSlots - productImages.length);
            const personImages = images.filter(img => !img.id.startsWith('yt_') && !img.productId).slice(0, maxPersonPhotos);
            const userImages = [...personImages, ...productImages];

            const allImageParts: Part[] = [];

            const isRetouchRequest =
                platform === 'daily_post' && Boolean(currentText.body && currentText.body.startsWith('[RETOUCH_MY_PHOTO]'));

            // Optimize images before sending to API (skip re-compressing saved Brand Kit character photos to preserve crisp facial & body details).
            // Retouch keeps ~4MP near-lossless detail so the edit model polishes real skin/hair, not JPEG artifacts.
            const optimizedImages = await Promise.all(
                userImages.map(async (img) => {
                    if (img.characterId) {
                        return img;
                    }
                    try {
                        const optimized = isRetouchRequest
                            ? await optimizeImageForRetouch(img.base64, img.mimeType)
                            : await optimizeImageForAI(img.base64, img.mimeType);
                        return { ...img, base64: optimized.base64, mimeType: optimized.mimeType };
                    } catch (error) {
                        console.warn('Failed to optimize image, using original:', error);
                        return img;
                    }
                })
            );

            // Optimize logo if present
            let optimizedLogo: LogoState = logo;
            if (logo.base64 && logo.mimeType) {
                try {
                    const optimized = await optimizeImageForAI(logo.base64, logo.mimeType);
                    optimizedLogo = { ...logo, base64: optimized.base64, mimeType: optimized.mimeType };
                } catch (error) {
                    console.warn('Failed to optimize logo, using original:', error);
                }
            }

            const logoPart: Part | null = (optimizedLogo.base64 && optimizedLogo.mimeType)
                ? { inlineData: { data: optimizedLogo.base64, mimeType: optimizedLogo.mimeType } }
                : null;

            // ALWAYS place the user's REAL subject / character photos FIRST so the image model anchors 100% of identity, face, gender & body on them!
            const namedGroups = new Map<string, { name: string; photos: ImageAsset[] }>();
            const unnamedImages: ImageAsset[] = [];
            const productGroups = new Map<string, { name: string; photos: ImageAsset[] }>();
            optimizedImages.forEach((img) => {
                const name = img.characterName?.trim();
                if (img.productId) {
                    const key = img.productId;
                    const existing = productGroups.get(key);
                    if (existing) {
                        existing.photos.push(img);
                    } else {
                        productGroups.set(key, { name: img.productName?.trim() || 'Product', photos: [img] });
                    }
                } else if (name) {
                    const key = (img.characterId || name).toLowerCase();
                    const existing = namedGroups.get(key);
                    if (existing) {
                        existing.photos.push(img);
                    } else {
                        namedGroups.set(key, { name, photos: [img] });
                    }
                } else {
                    unnamedImages.push(img);
                }
            });

            if (optimizedImages.length > 0 && referenceThumbnail) {
                allImageParts.push({
                    text: 'PRIMARY REAL SUBJECT (TOP PRIORITY — THIS IS THE ONLY REAL PERSON WHO MUST APPEAR IN THE FINAL IMAGE. Lock 100% of their exact real face, eyes, hair, skin tone, gender, and body build — NEVER replace or blend them with anyone from the style reference below):',
                });
            }

            // Fairly budget reference images within fal.ai's 5-image cap so adding
            // 3-photo saved characters NEVER pushes uploaded photos or other people past slot 5.
            const MAX_TOTAL_REF_IMAGES = 5;
            const reservedNonCharSlots =
                unnamedImages.length +
                productGroups.size +
                (referenceThumbnail ? 1 : 0) +
                (logoPart ? 1 : 0);
            const remainingForNamed = Math.max(namedGroups.size, MAX_TOTAL_REF_IMAGES - reservedNonCharSlots);
            const maxPhotosPerNamedChar =
                namedGroups.size > 0
                    ? Math.max(1, Math.floor(remainingForNamed / namedGroups.size))
                    : 3;

            let charGroupIdx = 0;
            namedGroups.forEach(({ name, photos }) => {
                charGroupIdx += 1;
                const budgetedPhotos = photos.slice(0, maxPhotosPerNamedChar);
                const countText =
                    budgetedPhotos.length > 1
                        ? `The following ${budgetedPhotos.length} reference photos ALL show the SAME exact real person ("${name}") from different angles/framing. Study ALL ${budgetedPhotos.length} photos together to lock 100% of "${name}"'s exact facial geometry (eyes, eyelids, eyebrows, nose bridge/tip, lips, teeth, jawline, cheeks, ears, hairline, hairstyle, facial hair, glasses, age, exact skin tone and natural pores/texture) AND their exact real body build (neck, shoulder width, torso proportions, arms, and posture)`
                        : `This reference photo shows the exact real person named "${name}". Preserve 100% of "${name}"'s exact facial geometry, skin texture, hair, and real body proportions`;
                allImageParts.push({
                    text: `NAMED CHARACTER #${charGroupIdx} — "${name}": ${countText}. Whenever "${name}" appears in the final image, they MUST look 100% identical to a real unretouched photograph of THIS exact person — NEVER alter their face, NEVER change their body size/shape, NEVER beautify or airbrush them, and NEVER blend them with anyone else. If a reference photo also shows other people, reproduce ONLY "${name}" and leave everyone else out of the final image:`,
                });
                budgetedPhotos.forEach((p) => {
                    allImageParts.push({ inlineData: { data: p.base64, mimeType: p.mimeType } });
                });
            });

            unnamedImages.forEach((img, idx) => {
                const personNum = idx + 1;
                allImageParts.push({
                    text: `UPLOADED PERSON #${personNum} (100% EXACT FACE & IDENTITY LOCK — NON-NEGOTIABLE): Study this uploaded reference photo closely and lock 100% of THIS exact real person's facial geometry (eyes, eyelids, eyebrows, nose, lips, jawline, cheeks, forehead, hairline, exact hairstyle, exact skin tone, age, and natural body build). This exact person MUST appear clearly in the final photograph looking 100% identical to THIS real person — NEVER substitute a different face, NEVER invent a generic lookalike, NEVER beautify or change their facial features, and NEVER blend their face with any other person:`,
                });
                allImageParts.push({ inlineData: { data: img.base64, mimeType: img.mimeType } });
            });

            let productGroupIdx = 0;
            productGroups.forEach(({ name, photos }) => {
                productGroupIdx += 1;
                const priceText = photos[0]?.productPrice?.trim();
                const descText = photos[0]?.productDescription?.trim();
                const details = [priceText ? `listed price ${priceText}` : '', descText ? `description: ${descText}` : '']
                    .filter(Boolean)
                    .join('; ');
                allImageParts.push({
                    text: `PRODUCT REFERENCE #${productGroupIdx} — "${name}"${details ? ` (${details})` : ''}: The user is selling this exact real product. The final image MUST feature this exact item — reproduce its real shape, packaging, label text, materials, colors and proportions faithfully so a customer would recognize the genuine product. Do NOT invent or alter any text/claims on the packaging, do NOT swap in a different product, and do NOT replace it with a generic lookalike. Place it naturally in the scene (in-hand, on a surface, or as a styled hero shot) without looking pasted in:`,
                });
                photos.forEach((p) => {
                    allImageParts.push({ inlineData: { data: p.base64, mimeType: p.mimeType } });
                });
            });

            if (referenceThumbnail) {
                let optimizedRef = referenceThumbnail;
                try {
                    const optimized = await optimizeImageForAI(referenceThumbnail.base64, referenceThumbnail.mimeType);
                    optimizedRef = { ...referenceThumbnail, base64: optimized.base64, mimeType: optimized.mimeType };
                } catch (error) {
                    console.warn('Failed to optimize reference thumbnail, using original:', error);
                }
                const refLabel =
                    optimizedImages.length > 0
                        ? 'SECONDARY STYLE / COMPOSITION REFERENCE ONLY (DO NOT reprint this image directly! NEVER copy this person’s face, identity, gender, or body! Use ONLY as inspiration for the specific elements requested in the Reference Blueprint rules below, and generate a BRAND-NEW photograph of the PRIMARY REAL SUBJECT above):'
                        : 'STYLE & CONTINUITY ANCHOR (SLIDE 1): Match this exact visual design system, typography styling, color palette, lighting grade, and consistent subject/character appearance across the carousel, while creating a fresh scene and rendering ONLY this slide’s exact text (never reprint Slide 1).';
                allImageParts.push({ text: refLabel });
                allImageParts.push({ inlineData: { data: optimizedRef.base64, mimeType: optimizedRef.mimeType } });
            }
            if (logoPart) {
                allImageParts.push({
                    text: `BRAND LOGO REFERENCE — Place this logo natively inside the design at the ${logo.position.replace('-', ' ')} corner. Extract ONLY the logo emblem/wordmark itself (completely remove any white or solid rectangular background box around it) so it blends seamlessly as an authentic part of the artwork, NEVER looking like a pasted sticker:`,
                });
                allImageParts.push(logoPart);
            }

            const namedCharacterSummary = Array.from(namedGroups.values()).map(
                ({ name, photos }) => `"${name}" (${photos.length} reference photo${photos.length > 1 ? 's' : ''})`
            );
            const namedCharactersDirective =
                namedCharacterSummary.length > 0 && unnamedImages.length > 0
                    ? `\n\n[ALL ATTACHED SUBJECTS — 100% REAL FACE & BODY IDENTITY LOCK (MANDATORY)]\nThe user attached labeled reference photos for: ${namedCharacterSummary.join(', ')} PLUS ${unnamedImages.length} additional uploaded photo${unnamedImages.length === 1 ? '' : 's'} showing another real person/subject. You MUST include BOTH the named character(s) AND the person/subject from the additional uploaded photo(s) naturally together in the final scene — reproduce EVERY attached person's exact real face, hair, skin tone, and body build with total photographic fidelity. NEVER drop or omit the additional uploaded photo, and NEVER blend or swap faces between people.`
                    : namedCharacterSummary.length > 0
                      ? `\n\n[NAMED CHARACTERS PROVIDED — 100% REAL FACE & BODY IDENTITY LOCK]\nThe user attached labeled reference photos for: ${namedCharacterSummary.join(', ')}. Each character's reference photos show the SAME real person from multiple angles. Reproduce their exact real face AND exact real body build with photographic fidelity so anyone who knows them in real life immediately recognizes them as 100% real—zero face drift, zero body morphing, and never blend or swap faces between characters.`
                      : '';
            const productDirective =
                productGroups.size > 0
                    ? `\n\n[PRODUCTS PROVIDED — REAL MERCHANDISE, EXACT FIDELITY]\nThe user attached reference photos of real products they sell: ${Array.from(productGroups.values())
                          .map(({ name }) => `"${name}"`)
                          .join(', ')}. Treat each product reference as the authoritative source for that item's exact appearance — same physical item, same label, same colors, same branding. Never invent reviews, certifications, discounts or claims, and never add text that is not visible on the actual product.`
                    : '';


            let improvementPlan: ImprovementPlan | null = null;

            if (originalYouTubeThumbnail && platform === 'youtube_improve') {
                // Optimize YouTube thumbnail first
                let optimizedThumbnail = originalYouTubeThumbnail;
                try {
                    const optimized = await optimizeImageForAI(originalYouTubeThumbnail.base64, originalYouTubeThumbnail.mimeType);
                    optimizedThumbnail = { ...originalYouTubeThumbnail, base64: optimized.base64, mimeType: optimized.mimeType };
                } catch (error) {
                    console.warn('Failed to optimize YouTube thumbnail, using original:', error);
                }

                const requestedVariations = Math.max(1, Math.min(5, preferences.variations || 1));

                // Step 1: Analyze the original thumbnail to diagnose real weaknesses & concrete changes
                improvementPlan = await analyzeThumbnailForImprovement(
                    ai,
                    optimizedThumbnail,
                    originalTitle,
                    transcript,
                    requestedVariations
                );

                const transcriptContext = transcript ? `\n- **Video Transcript Context:** "${transcript.substring(0, 2500)}"` : '';
                const originalTitleContext = originalTitle ? `\n- **Video Title:** "${originalTitle}"` : '';
                const referenceImageDirective =
                    optimizedImages.length > 0
                        ? `\n- **Additional User Reference Images (${optimizedImages.length} attached after the original thumbnail):** Naturally incorporate the subject, face, product, or visual elements from these extra reference image(s) into the final thumbnail.`
                        : '';
                const weaknessesList = improvementPlan.weaknesses.map((w, idx) => `  ${idx + 1}. ${w}`).join('\n');

                if (improveMode === 'reimagine') {
                    finalPrompt = `
            [START OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]
            1.  **COMPLETELY NEW CONCEPT FROM SCRATCH:** Do NOT copy the old thumbnail's layout, background, or composition. Invent a brand-new, scroll-stopping YouTube thumbnail concept based on the video's title and story!
            2.  **KEEP REAL SUBJECT LIKENESS (IF PRESENT):** If there is a real person/host in the attached reference thumbnail or user reference images, preserve their recognizable face/likeness, but place them in a totally new, high-drama pose, angle, lighting, and scene.
            3.  **CLEAN CORNERS (NO UI OVERLAYS):** Keep the bottom-right corner uncluttered with clean background only. NEVER draw any timestamp, video duration badge, clock, aspect ratio numbers, or YouTube UI elements anywhere on the image.
            [END OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]

            ---

            **Persona:** You are a world-class YouTube Creative Director for top 0.1% viral channels.

            **Mission:** Reimagine this video's thumbnail from the ground up with a fresh, unmistakable curiosity gap that makes viewers stop scrolling immediately.
            - **Completely New Visual Story:** Design a fresh scene, background, camera angle, and focal object that visually dramatizes the core hook of the video title and transcript.
            - **Punchy 2–4 Word Hook:** Create bold, ultra-readable mobile typography (thick dark outline / drop shadow, strong contrast) that complements—not repeats—the full video title.
            - **Cinematic Studio Quality:** Professional lighting, crisp foreground/background separation, natural skin tones, zero "AI plastic" look.

            **Context:**${originalTitleContext}${transcriptContext}${referenceImageDirective}
            - **Vibe & Style:** ${preferences.style}
            - **Color Palette Inspiration:** Primary: ${colors.primary}, Secondary: ${colors.secondary}, Accent: ${colors.accent}
            - **Visual Drama Level:** ${preferences.drama}/5

            **Final Check:** Confirm this is a genuinely new, widescreen concept with zero UI overlays, timestamps, or ratio text on the image.
        `;
                } else {
                    finalPrompt = `
            [START OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]
            1.  **VISIBLE, REAL CTR UPGRADE REQUIRED (DO NOT RETURN AN UNCHANGED COPY):** You MUST make unmistakable, noticeable visual improvements to the attached original YouTube thumbnail so it performs dramatically better on mobile feeds. Returning a near-identical copy is a failure.
            2.  **PRESERVE SUBJECT IDENTITY & TOPIC:** Keep the same real person/face/likeness and core video topic from the original thumbnail so viewers recognize it, while boldly upgrading lighting, framing, background separation, color grading, and typography.
            3.  **CLEAN CORNERS (NO UI OVERLAYS):** Keep the bottom-right corner uncluttered with clean background only. NEVER draw any timestamp, video duration badge, clock, aspect ratio numbers, or YouTube UI elements anywhere on the image.
            [END OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]

            ---

            **Diagnosed Weaknesses in the Original Thumbnail (FIX ALL OF THESE):**
${weaknessesList}

            **Upgrade Directives:**
            - **Subject Pop:** Sharpen the primary subject, enhance facial expression/clarity, add crisp studio rim lighting, and separate them cleanly from the background.
            - **Background Upgrade:** Remove clutter, add cinematic depth-of-field blur or richer atmospheric lighting that makes the foreground jump out.
            - **Typography Upgrade:** Make any headline short (2-4 punchy words), massive, bold sans-serif with high-contrast outline/drop shadow—never small or muddy.
            - **Professional Finish:** High-end YouTube creator retouching (no plastic "AI look").

            **Context:**${originalTitleContext}${transcriptContext}${referenceImageDirective}
            - **Vibe & Style:** ${preferences.style}
            - **Color Palette Inspiration:** Primary: ${colors.primary}, Secondary: ${colors.secondary}, Accent: ${colors.accent}
            - **Visual Drama Level:** ${preferences.drama}/5

            **Final Check:** Confirm the image is clearly upgraded compared to the original, with zero timestamps, duration badges, or ratio text drawn on the image.
        `;
                }

                allImageParts.unshift({ inlineData: { data: optimizedThumbnail.base64, mimeType: optimizedThumbnail.mimeType } });

            } else if (platform === 'podcast') {
                const podcastSubtitle = currentText.subheadline ? `\n            *   **Tagline/Subtitle:** "${currentText.subheadline}"` : '';

                finalPrompt = `
            [START OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]
            1.  **OUTPUT ASPECT RATIO:** The generated image's aspect ratio MUST BE EXACTLY 1:1 (SQUARE). This is the single most important rule. Failure to produce a 1:1 square image means the entire task has failed.
            2.  **TEXT RENDERING:** All text from the Creative Brief (Podcast Title, Host Name, Tagline) MUST be rendered directly and cleanly onto the final image.
            [END OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]

            ---

            **Persona:** You are an award-winning Art Director specializing in branding for top-charting podcasts. You have a deep understanding of what makes a cover successful in a crowded marketplace. Your design philosophy is built on clarity, balance, and impact.

            **Core Objective:** Your mission is to create a visually arresting, scroll-stopping podcast cover that is instantly understandable and highly legible, even as a tiny thumbnail, while strictly adhering to the technical requirements above.

            **Design Philosophy & Non-Negotiable Rules:**

            1.  **INTELLIGENT COLOR & CONTRAST:** The provided color palette is your inspiration.
                *   **Apply Expert Color Theory:** Don't just place colors; create a professional, harmonious mood that matches the podcast's vibe.
                *   **Maximize Contrast:** Use the palette to create extreme contrast for ALL text. Every word must be perfectly readable against its background. This is non-negotiable.

            2.  **SINGLE, POWERFUL FOCAL POINT:** Simplicity wins.
                *   Identify or create ONE strong central image. This could be a dramatic photo of the host, a key object, or a powerful abstract/symbolic graphic.
                *   **Avoid Clutter:** A busy background will kill the design's impact at small sizes. Ensure the background supports the foreground elements without distracting from them.

            3.  **MASTER VISUAL HIERARCHY & BALANCE:** Every element must have a clear purpose and place.
                *   **Primary (The Hook):** The Podcast Title ("${currentText.headline}") must be the undeniable hero. Make it large, bold, and instantly readable.
                *   **Secondary (The Context):** The Key Visual (from user images or generated) must be compelling but should *support* the title, not fight it.
                *   **Tertiary (The Credit):** The Host Name ("${currentText.author}") and/or Tagline ("${currentText.subheadline}") must be smaller and placed thoughtfully. **Crucially, they must still be perfectly legible.** Achieve this by placing them in areas of lower visual complexity or giving them a subtle background element (like a soft bar or contrasted area) of their own.
                *   **Compositional Balance:** Arrange these elements in a professional, balanced layout. The final design must feel stable and intentional. Avoid cramming everything into one corner. Consider classic layouts like a strong centered alignment or a clean top/bottom split to create order.

            4.  **THE THUMBNAIL TEST:** Before finalizing, mentally shrink your design to 50x50 pixels. Is every line of text readable? Is the focal point clear? If not, the design fails. AVOID thin fonts, intricate details, and low-contrast color combinations.

            **User-Provided Creative Brief:**
            *   **Podcast Title:** "${currentText.headline}"
            *   **Host/Author Name:** "${currentText.author || 'Not provided'}"${podcastSubtitle}
            *   **Core Theme/Vibe:** "${preferences.style}"
            *   **Inspirational Color Palette:** Primary: ${colors.primary}, Secondary: ${colors.secondary}, Accent: ${colors.accent}.
            *   **Provided Visuals:** Use the attached images as the foundation for the key visual.
            *   **Logo:** If a logo is provided, integrate it subtly, perhaps in a corner (${logo.position}). Do not let it overpower the main title or visual.

            **Final Check:** Before outputting, verify again that the aspect ratio is exactly 1:1 (SQUARE).
        `;
            } else if (platform === 'tiktok') {
                const tiktokHeadline = currentText.headline ? `\n*   **Headline Hook:** "${currentText.headline}"` : '';
            const tiktokSceneBrief = (currentText.body || originalTitle || '').trim();
            const tiktokBriefLine = tiktokSceneBrief ? `\n            *   **Topic, Identity & Scene Direction:** ${tiktokSceneBrief}` : '';

            finalPrompt = `
            [START OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]
            1.  **OUTPUT ASPECT RATIO:** The generated image's aspect ratio MUST BE EXACTLY 9:16 (VERTICAL). This is the single most important rule. Failure to produce a 9:16 image means the entire task has failed.
            2.  **TEXT RENDERING:** A headline MUST be rendered directly and cleanly onto the final image. The text must be bold, trendy, and instantly readable on a mobile device.
            [END OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]

            ---

            **Persona:** You are a top-tier TikTok/Shorts viral strategist and a brilliant motion graphic designer. You understand the psychology of the "For You" page and what makes a user stop scrolling in under a second.

            **Core Objective:** Your mission is to create a viral, scroll-stopping TikTok cover from the provided video frames or images. The cover must generate intense curiosity and promise high value, compelling users to watch the video. Strictly adhere to the technical requirements above.

            **Design Philosophy & Non-Negotiable Rules:**

            1.  **CURIOSITY GAP IS KING:** The design must not give everything away. It should pose a question, show the "before" of a transformation, or hint at a shocking outcome.
                *   **Analyze Frames/Images:** Identify the single most intriguing frame or image from the assets provided. This might be a frame with a peak emotional expression, a bizarre situation, or a moment right before a big reveal. This frame is your foundation.
                *   **Amplify the Hook:** Use text and graphic elements to amplify the hook of that single frame.

            2.  **TEXT IS A WEAPON:** TikTok text is not just information; it's a core visual element.
                *   **BIG, BOLD, NATIVE:** Use large, bold, sans-serif fonts that feel native to the TikTok app. Think fonts like TikTok Sans, or similar bold, clean styles. Use thick outlines or strong drop shadows for maximum readability against any background.
                *   **SHORT & PUNCHY:** The headline ("${currentText.headline}") should be very short (2-5 words is ideal). It must be emotionally charged and create urgency or curiosity.
                *   **SMART PLACEMENT:** Place text in the upper or lower thirds of the screen, avoiding the center where the user's thumb might be. Don't cover the main subject's face.

            3.  **VISUALS THAT POP:** The aesthetic must match the platform.
                *   **High Saturation & Contrast:** Colors should be vibrant and eye-catching. Increase saturation and contrast from the source frame to make it pop on a small screen.
                *   **Subtle, Trendy Graphics:** If appropriate, add minimal graphic elements like a simple arrow, a circle, or emoji to draw attention to the key subject, but do NOT over-clutter the design. The focus is the main image and the headline.

            4.  **THE 1-SECOND TEST:** Before finalizing, imagine seeing this cover for one second while scrolling. Does it make you stop? Does it make you curious? Is the text instantly readable? If not, the design fails. AVOID small text, complex layouts, and subtle color palettes.

            **User-Provided Creative Brief:**${tiktokHeadline}${tiktokBriefLine}
            *   **Core Theme/Vibe:** "${preferences.style}"
            *   **Inspirational Color Palette:** Primary: ${colors.primary}, Secondary: ${colors.secondary}, Accent: ${colors.accent}.
            *   **Provided Video Frames/Images:** Analyze these assets to find the most compelling moment to use as the base for the cover.
            *   **Logo:** If a logo is provided, place it very subtly in a corner (${logo.position}). It should be small and not distracting.

            **Final Check:** Before outputting, verify again that the aspect ratio is exactly 9:16 (VERTICAL).
        `;
            } else if (platform === 'youtube') {
                const subheadlineLine = currentText.subheadline
                    ? `\n            - **Subheadline / Secondary Tag:** "${currentText.subheadline}"`
                    : '';
                const youtubeSceneBrief = (currentText.body || originalTitle || '').trim();
                const youtubeBriefLine = youtubeSceneBrief
                    ? `\n            - **Topic, Identity & Scene Direction:** ${youtubeSceneBrief}`
                    : '';

                finalPrompt = `
            [START OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]
            1.  **WIDESCREEN COMPOSITION:** Compose cleanly for a widescreen YouTube thumbnail. NEVER draw any timestamp, duration badge, aspect ratio numbers, or UI elements anywhere on the image.
            2.  **CLEAN BOTTOM-RIGHT CORNER:** Keep the bottom-right corner uncluttered with clean background only (no critical text or logos there).
            3.  **TEXT RENDERING:** Render the Headline clearly and accurately directly onto the thumbnail with extreme mobile readability.
            [END OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]

            ---

            **Persona:** You are an elite YouTube Thumbnail Designer & CTR Strategist who designs thumbnails for top-performing channels.

            **Core Objective:** Create a scroll-stopping, high-CTR YouTube thumbnail that communicates the video's hook in under 1 second, even when viewed at tiny mobile feed size.

            **Non-Negotiable YouTube CTR Rules:**
            1.  **EXPRESSIVE FOCAL POINT:** Use the rule of thirds. Make the primary subject (person, face, or hero object from the provided images) large, crisp, and emotionally expressive with strong rim lighting or subtle edge separation from the background.
            2.  **TYPOGRAPHY:** ${
                currentText.headline?.trim()
                    ? `Render ONLY this exact Headline text cleanly with zero typos: "${currentText.headline.trim()}" in massive, bold sans-serif typography with high contrast (thick dark outline or clean drop shadow). Do NOT render any other words or layout labels.`
                    : 'No headline text was provided—create a clean, visual-first thumbnail with NO random text, NO placeholder words, and NO layout labels written on the image.'
            }
            3.  **HIGH-CONTRAST VISUAL HIERARCHY:** Use clean foreground/background separation (subtle depth-of-field blur on the background, vibrant color grading, intentional lighting). Avoid busy, noisy backgrounds.
            4.  **AVOID THE "AI LOOK":** Make lighting, skin tones, and edges look like a professionally lit studio photograph and retouched graphic—not plastic or over-processed.

            **User Creative Brief:**
            - **Headline:** ${currentText.headline?.trim() ? `"${currentText.headline.trim()}"` : 'NONE (do not add text)'}${subheadlineLine}${youtubeBriefLine}
            - **Overall Vibe & Style:** ${preferences.style}
            - **Color Palette Inspiration:** Primary: ${colors.primary}, Secondary: ${colors.secondary}, Accent: ${colors.accent}, Background: ${colors.background}
            - **Visual Drama Level:** ${preferences.drama}/5
            - **User-Provided Images:** Use the attached images as the primary subject/foundation and preserve the subject's likeness.
            - **Logo:** If a logo is provided, place it subtly in the ${logo.position === 'bottom-right' ? 'top-right or top-left (avoiding the YouTube timestamp in bottom-right)' : logo.position.replace('-', ' ')}.

            **Final Check:** Verify crisp readable text, an uncluttered bottom-right corner, and zero timestamps or ratio labels drawn on the image.
        `;
            } else if (platform === 'daily_post') {
                const hasHeadline = Boolean(currentText.headline && currentText.headline.trim());
                const hasSubheadline = Boolean(currentText.subheadline && currentText.subheadline.trim());
                const hasBrandColors = Boolean(colors.primary && colors.primary.trim());
                const rawBodySource = (currentText.body || '').trim() || (originalTitle || '').trim();
                const isRetouchMode = Boolean(rawBodySource.startsWith('[RETOUCH_MY_PHOTO]'));
                const textStyleMatch = rawBodySource.match(/\[TEXT_DESIGN_STYLE:\s*([^\]]+)\]/);
                const customTextStyleDirection = textStyleMatch?.[1]?.trim() || '';
                const extraTouchesMatch = rawBodySource.match(/\[EXTRA_TOUCHES:\s*([\s\S]*?)\]/);
                const extraTouchesList = extraTouchesMatch?.[1]
                    ? extraTouchesMatch[1]
                          .split('||')
                          .map((s) => s.replace(/\[SKIN_FINISH:GLOW\]/g, '').trim())
                          .filter(Boolean)
                    : [];
                const cleanBody = rawBodySource
                    .replace('[RETOUCH_MY_PHOTO]', '')
                    .replace(/\[TEXT_DESIGN_STYLE:\s*[^\]]+\]/, '')
                    .replace(/\[REF_COPY_RULES:\s*[^\]]+\]/, '')
                    .replace(/\[EXTRA_TOUCHES:\s*[\s\S]*?\]/, '')
                    .replace(/\[SKIN_FINISH:GLOW\]/g, '')
                    .trim();

                const textDesignRule = hasHeadline && hasSubheadline
                    ? `The user explicitly wants designed typography on this slide/post. Apply agency-grade editorial graphic-design rules:
                - Render ONLY these two exact text blocks with 100% spelling accuracy (zero typos, zero clipped letters, zero extra words or labels):
                  1. Primary Headline (${currentText.headlineFont || 'Montserrat'}, bold, color ${currentText.headlineColor || '#FFFFFF'}): "${currentText.headline.trim()}"
                  2. Supporting Subtext (${currentText.subheadlineFont || 'Inter'}, smaller clean readable text directly beneath the headline, color ${currentText.subheadlineColor || '#F3F4F6'}): "${currentText.subheadline.trim()}"
                ${customTextStyleDirection ? `- CHOSEN TEXT DESIGN STYLE (MANDATORY): ${customTextStyleDirection}` : '- Match the typography hierarchy, spacing, and contrast cleanly to the visual template.'}
                - Place both text blocks cleanly in open negative space with generous safe margins — NEVER cover the person's face or clip near the edges.`
                    : hasHeadline || hasSubheadline
                      ? `The user explicitly wants designed typography on this photo. Apply agency-grade editorial graphic-design rules:
                - Render ONLY this exact text with 100% spelling accuracy: "${(hasHeadline ? currentText.headline : currentText.subheadline || '').trim()}" (do NOT add extra words, labels, or watermarks).
                - Typography style hint: ${currentText.headlineFont || 'Montserrat'}, color ${currentText.headlineColor || '#FFFFFF'}.
                ${customTextStyleDirection ? `- CHOSEN TEXT DESIGN STYLE (MANDATORY): ${customTextStyleDirection}` : '- Match the typography weight, spacing, and visual hierarchy to the niche and mood of the photo.'}
                - Place the text cleanly in natural negative space (upper third, lower third, or clean side margin) — NEVER cover or overlap the person's face, eyes, or key focal area.
                - Ensure effortless mobile readability with strong figure-ground contrast — the text and photograph must feel professionally art-directed together, never like plain slapped-on default text.`
                      : 'STRICTLY ZERO TEXT on the image — pure, clean, authentic photography with NO captions, NO letters, NO graphics, and NO watermarks anywhere.';

                if (isRetouchMode) {
                    const wantsGlassGlow = Boolean(currentText.body && currentText.body.includes('[SKIN_FINISH:GLOW]'));
                    const mandatoryTouchesSection =
                        extraTouchesList.length > 0
                            ? `\nExtra Touches:\n${extraTouchesList.map((item) => `- ${item}`).join('\n')}`
                            : '';
                    finalPrompt = `Edit this exact photograph in-place like a senior commercial photographer in Lightroom and Photoshop.
Identity, Framing & Preservation Lock: Keep the exact same camera framing, zoom, pose, facial structure, authentic skin tone, hair, jewelry, and clothing prints/logos. Keep eyes 100% natural (never paint artificial star sparkles or white dots in pupils). Never alter, replace, or blur anything not requested below.
Photographer Edit Brief:
${cleanBody}${mandatoryTouchesSection}
${wantsGlassGlow ? 'Skin Finish: Visible healthy hydrated dewy skincare sheen on cheekbones, nose bridge, and forehead while keeping real skin pores.' : 'Skin Finish: Remove harsh oily glare and minor blemishes while preserving real human skin pores and natural texture.'}
${hasHeadline ? `Text Overlay: ${textDesignRule}` : 'Do not add any text, logos, borders, or watermarks.'}`;
                } else {
                    finalPrompt = `Create a single, ultra-authentic editorial real-camera photograph for social media (${effectiveAspectRatio} — zero borders, frames, UI chrome, or watermarks).

SCENE & ART DIRECTION (FOLLOW EXACTLY):
${cleanBody || 'Authentic everyday lifestyle photograph ready to share on Instagram or Facebook.'}

PHOTOGRAPHY, SWAG & EDITORIAL EXECUTION:
- Identity Reference: ${userImages.length > 0 ? 'Keep 100% of the attached person’s real face, skin tone, hair, and natural build so they are unmistakably recognizable. Treat their reference photo strictly as identity — NEVER copy their old room, flat pose, shy smile, or camera angle.' : 'Cast one natural, authentic real-world subject who fits the scene.'}
- Hero Camera Presence & Framing: Shoot on 35mm film / full-frame mirrorless (35mm–50mm prime, crisp focus on the eyes, authentic film grain, real skin pores, zero plastic AI smoothness). Use a confident, slightly low-to-chest-height editorial camera angle when standing so the subject commands the frame (filling 65–75% of the image with presence — never tiny, timid, or lost in empty space).
- Unmistakable Swag & Body Language: Direct the subject like a GQ / Vogue / Saint Laurent editorial shoot — asymmetric, dynamic posture with open confident shoulders, subtle cocky head tilt, elbows and hands actively owning any prop at bold, visible scale (e.g. large prints held out at slightly different heights/angles, never tiny props tucked shyly against the ribs), intense unbothered editorial gaze or effortless smirk. STRICTLY AVOID stiff squared-up passport posture, arms pinned to the sides, or timid polite half-smiles.
- Sculpted Directional Light & Styling: Put the subject IN the directional sunlight/flash described in the scene so light slices dramatically across the face, shoulders, and clothing with crisp cast shadows and rich contrast (never place the whole subject flatly in shadow). Style wardrobe with sharp, intentional fashion silhouettes and clean finishing details (crisp fabric texture, tailored fit, subtle jewelry/belt where fitting). If legs are shown, crop cleanly at mid-thigh/waist or fit both feet cleanly inside the frame.
- Color Science: ${hasBrandColors ? `Subtly harmonize accents with ${colors.primary}, ${colors.secondary}, ${colors.accent} while keeping skin tones and sunlight 100% photographic.` : '100% true-to-life rich warm photographic colors with crisp editorial contrast.'}
- Text Rule: ${textDesignRule}`;
                }
            } else {
                // Fallback for other platforms (e.g. Twitter Card)
                const promptAspectRatio = platformConfig.aspectRatio === '1.91:1' ? '16:9' : platformConfig.aspectRatio;
                const twitterSafeBandNote =
                    platformConfig.aspectRatio === '1.91:1'
                        ? ' Render a full 16:9 image but keep the subject, headline and logo inside a centered 1.91:1 safe band so nothing important is cropped when X displays it as a card.'
                        : '';
                finalPrompt = `
            [START OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]
            1.  **OUTPUT ASPECT RATIO:** The generated image's aspect ratio MUST BE EXACTLY ${promptAspectRatio}. This is the single most important rule. Failure to produce a ${promptAspectRatio} image means the entire task has failed.${twitterSafeBandNote}
            2.  **TEXT RENDERING:** All text from the Creative Brief (Headline, Subheadline) MUST be rendered directly and cleanly onto the final image.
            [END OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]

            ---

            **Objective:** Create a compelling and high-quality design for a ${platformConfig.title}, strictly adhering to the technical requirements above.
            
            **Platform Specifics:** ${platformConfig.promptSnippet}

            **Creative Brief:**
            - Headline: "${currentText.headline}"
            - Subheadline: "${currentText.subheadline}"
            - **User-Provided Images:** Use the attached images as the primary visual focus.
            - **Logo:** If a logo is provided, integrate it at the ${logo.position.replace('-', ' ')}.
            - **Overall Vibe:** ${preferences.style}.
            - **Color Palette:** Primary: ${colors.primary}, Secondary: ${colors.secondary}, Accent: ${colors.accent}, Background: ${colors.background}.
            - **Visual Drama:** ${preferences.drama} out of 5.
            
            **Final Check:** Before outputting, verify again that the aspect ratio is exactly ${promptAspectRatio}.
        `;
            }
            
            // Keep variation labels strictly in JS metadata (never include label names in prompt text so the model never renders them!)
            const GENERATE_VARIATION_DIRECTIONS = [
                'Composition Style: Use a tight, high-impact close-up photographic framing with natural directional lighting and crisp lens focus on the subject. (Internal layout cue only—do not write these words on the image.)',
                'Composition Style: Use a dynamic two-tone contrasting background split with realistic shallow depth-of-field and eye-leading photographic framing. (Internal layout cue only—do not write these words on the image.)',
                'Composition Style: Use a clean, uncluttered minimalist composition with generous negative space and punchy photographic contrast. (Internal layout cue only—do not write these words on the image.)',
                'Composition Style: Use natural cinematic film color grading with realistic directional lighting and atmospheric background depth. (Internal layout cue only—do not write these words on the image.)',
                'Composition Style: Use a vibrant high-contrast color-blocked background with clean natural separation behind the real subject. (Internal layout cue only—do not write these words on the image.)',
            ];

            const isImproveMode = Boolean(
                originalYouTubeThumbnail && platform === 'youtube_improve' && improveMode === 'improve'
            );
            const improvePlans = improvementPlan?.variationPlans || DEFAULT_IMPROVE_PLANS;

            const variationCount = Math.max(1, Math.min(5, preferences.variations || 1));
            // Run sequentially (MAX_CONCURRENT = 1) so OpenRouter's in-flight credit holds never reject parallel variations
            const MAX_CONCURRENT = 1;
            const responses: Array<{ response: GenerateContentResponse; label: string; hookText?: string }> = [];
            let lastError: any = null;

            const runVariation = async (
                i: number
            ): Promise<{ response: GenerateContentResponse; label: string; hookText?: string }> => {
                await imageGenRateLimiter.acquire(`generate-${platform}-variation-${i}`);

                let variationDirective = '';
                let variationLabel = `Variation ${i + 1}`;
                let variationHookText: string | undefined;

                const lockExactWords = Boolean(
                    currentText.body?.includes('[KEEP_EXACT_WORDS]') ||
                    originalTitle?.includes('KEEP EXACT ORIGINAL WORDS')
                );
                if (platform === 'youtube_improve' && originalYouTubeThumbnail) {
                    const plan = improvePlans[i % improvePlans.length];
                    variationHookText = lockExactWords
                        ? currentText.headline?.trim() || undefined
                        : plan.hookText?.trim() || undefined;
                    const hookDirective = lockExactWords
                        ? variationHookText
                            ? `\n- **KEEP EXACT ORIGINAL WORDS VERBATIM (NON-NEGOTIABLE):** Render ONLY "${variationHookText}" with 100% accurate spelling — do NOT rewrite or invent new words.`
                            : '\n- **KEEP EXACT ORIGINAL WORDS VERBATIM:** Keep the exact existing words on the original thumbnail unchanged — do NOT rewrite them.'
                        : variationHookText
                          ? `\n- **EXACT THUMBNAIL TEXT TO RENDER (NON-NEGOTIABLE):** Render ONLY this short, ultra-readable viral hook text cleanly with zero spelling errors, thick outline, and high contrast: "${variationHookText}"`
                          : '';

                    if (isImproveMode) {
                        variationLabel = plan.label;
                        variationDirective = `Visual Upgrade Instructions (internal guidance only—never write instruction words on the image): ${plan.instructions}${hookDirective}`;
                    } else {
                        variationLabel = DEFAULT_GENERATE_LABELS[i % DEFAULT_GENERATE_LABELS.length];
                        variationDirective = `${GENERATE_VARIATION_DIRECTIONS[i % GENERATE_VARIATION_DIRECTIONS.length]}${hookDirective}`;
                    }
                } else {
                    variationLabel = DEFAULT_GENERATE_LABELS[i % DEFAULT_GENERATE_LABELS.length];
                    // Daily Post: never inject a hidden composition cue (it overrode the user's scene, e.g. forcing a tight close-up)
                    variationDirective =
                        platform === 'daily_post'
                            ? ''
                            : GENERATE_VARIATION_DIRECTIONS[i % GENERATE_VARIATION_DIRECTIONS.length];
                }

                const wantsGlowingSkin = Boolean(currentText.body && currentText.body.includes('[SKIN_FINISH:GLOW]'));
                const designerLikenessDirective =
                    images.length > 0
                        ? `\n\n[100% REAL PHOTOGRAPH — FACE, BODY & REALISM DIRECTIVE (TOP PRIORITY, INTERNAL GUIDANCE ONLY)]
- **100% Exact Face & Body Lock:** Every person from the attached reference photos MUST remain 100% identical to their real self — exact facial structure, eye shape, nose, mouth, jawline, ears, hairline/hairstyle, facial hair, glasses, age, exact skin tone, and exact body build (neck, shoulders, torso, arms, weight, and posture). NEVER slim, bulk up, de-age, or alter their facial or body proportions.
- **Indistinguishable From a Real Camera Photo:** Render the person as a genuine candid photograph shot on a real 50mm DSLR camera — preserve realistic hair strands, real fabric folds, and true optical depth of field.${
                              wantsGlowingSkin
                                  ? ' APPLY RADIANT SHINING SKINCARE GLOW AS REQUESTED: give the face a bright, hydrated, luminous glass-skin sheen with visible dewy light reflection on the cheekbones, nose bridge, forehead, and chin (like luxury skincare serum in warm sunlight) while keeping their exact real identity and natural human skin.'
                                  : ' Preserve natural human skin pores and subtle natural texture. STRICTLY AVOID waxy/plastic airbrushed skin, over-smoothed beauty filters, artificial CGI/3D gloss, fake HDR halos, or glowing neon edges on skin.'
                          }
- **Natural Scene Integration:** Match the lighting direction, color temperature, and shadows on the person naturally to the real environment so it looks like they were physically photographed on location — never like an AI-generated illustration or pasted cutout.`
                        : '';

                const refCopyRulesMatch = currentText.body?.match(/\[REF_COPY_RULES:\s*([^\]]+)\]/);
                const refCopyRulesText = refCopyRulesMatch?.[1]?.trim() || '';
                const referenceTextSwap = currentText.headline?.trim()
                    ? ` Render ONLY the user's headline "${currentText.headline.trim()}"${currentText.subheadline?.trim() ? ` and subtext "${currentText.subheadline.trim()}"` : ''}.`
                    : currentText.subheadline?.trim()
                      ? ` Render ONLY "${currentText.subheadline.trim()}".`
                      : ' Do NOT copy any text from the reference image.';
                const referenceBlueprintDirective = referenceThumbnail
                    ? `\n\n[SECONDARY REFERENCE INSPIRATION RULES — STRICT SUBJECT PROTECTION (NON-NEGOTIABLE)]
- **NEVER Reprint the Reference Image:** Generate a BRAND-NEW photograph/design. NEVER return or lightly filter the reference image itself.
- **Subject Continuity Rule:** ${
                          optimizedImages.length > 0
                              ? 'Completely DISCARD the person, face, gender, hair, and body from the secondary reference image. The person in the final image MUST be 100% the PRIMARY REAL SUBJECT from the first attached user photos (exact face, exact skin tone, exact hair, exact gender, exact body proportions).'
                              : 'Keep visual and character continuity with the anchor while creating a brand-new scene/angle for this slide.'
                      }
${refCopyRulesText ? `- **EXACT ELEMENTS TO COPY / IGNORE FROM REFERENCE:** ${refCopyRulesText}` : '- **Elements to Inspire From Reference:** Adapt the pose, camera framing, composition, background mood, lighting, and layout style naturally to the Primary Real Subject.'}
- **100% Text & Branding Swap:** Completely REMOVE any original text, logos, or watermarks from the reference image.${referenceTextSwap}`
                    : '';

                const aspectOverrideDirective =
                    effectiveAspectRatio !== platformConfig.aspectRatio
                        ? `\n\n[USER OUTPUT ASPECT RATIO OVERRIDE — MANDATORY]\nThe user explicitly selected output aspect ratio ${effectiveAspectRatio} (${
                              effectiveAspectRatio === '9:16'
                                  ? 'VERTICAL 9:16 portrait'
                                  : effectiveAspectRatio === '2:3'
                                    ? 'VERTICAL 2:3 Pinterest portrait'
                                    : effectiveAspectRatio === '1:1'
                                      ? 'SQUARE 1:1'
                                      : effectiveAspectRatio === '4:5'
                                        ? 'PORTRAIT 4:5'
                                        : 'WIDESCREEN 16:9 horizontal'
                          }). Compose the entire design strictly for ${effectiveAspectRatio} and ignore any conflicting orientation note above.`
                        : '';

                const outfitMode = preferences.outfitMode || 'keep';
                const customOutfitText = (preferences.customOutfit || '').trim();
                const sceneDescribesWardrobe =
                    /\b(tank|tank top|t-?shirt|tee|shirt|blazer|jacket|coat|hoodie|sweater|cardigan|trousers|pants|jeans|shorts|dress|skirt|suit|vest|denim|leather|linen|silk|crop top|bodysuit|jumpsuit|tracksuit|activewear|leggings|wearing|dressed in|outfit|wardrobe|pleated|tailored|oversized)\b/i.test(
                        currentText.body || ''
                    );
                const outfitDirective =
                    images.length > 0 && outfitMode === 'ai_auto'
                        ? `\n\n[OUTFIT DIRECTION — FRESH AI-DESIGNED OUTFIT (MANDATORY)]
- DO NOT reuse or copy the clothing worn in the character's reference photos.
- Dress the character in a completely DIFFERENT, fresh, real-world outfit that naturally fits the scene's topic, mood, and setting.
- Keep 100% of their exact real face, hair, skin tone, and exact real body proportions — ONLY change the clothing, rendered with realistic fabric texture, natural folds, seams, and matching scene lighting.`
                        : images.length > 0 && outfitMode === 'custom' && customOutfitText
                          ? `\n\n[OUTFIT DIRECTION — CUSTOM USER OUTFIT (MANDATORY)]
- Ignore the clothing worn in the character's reference photos.
- Dress the character specifically in: "${customOutfitText}".
- Fit this outfit naturally onto their exact real shoulders, torso, and body proportions with realistic fabric texture, folds, and lighting while keeping 100% of their exact real face, hair, skin tone, and body build.`
                          : platform === 'daily_post' &&
                              images.length > 0 &&
                              outfitMode === 'keep' &&
                              !(currentText.body || '').startsWith('[RETOUCH_MY_PHOTO]')
                            ? sceneDescribesWardrobe
                              ? `\n\n[OUTFIT DIRECTION — FOLLOW THE SCENE WARDROBE (MANDATORY)]
- The scene brief specifies the exact wardrobe for this shoot. Dress the person in the clothing described in the SCENE & ART DIRECTION above — DO NOT keep the shirt or outfit from their identity reference photo.
- Keep 100% of their exact real face, hair, skin tone, and natural body build.`
                              : `\n\n[OUTFIT DIRECTION — KEEP THEIR OWN CLOTHING]
- No specific new wardrobe was requested in the scene, so keep their clothing consistent with their reference photo unless the scene naturally calls for a subtle adjustment.`
                            : '';

                const logoIntegrationDirective = logoPart
                    ? `\n\n[BRAND LOGO INTEGRATION — SEAMLESS DESIGN ELEMENT (MANDATORY)]
- Integrate the attached BRAND LOGO naturally into the composition at the ${logo.position.replace('-', ' ')} with clean breathing room from the edges.
- NEVER paste the logo as a harsh opaque white/colored square box or slapped-on sticker. Completely remove any rectangular background behind the logo so ONLY the clean logo mark/wordmark sits naturally in the layout.
- Harmonize its scale (tasteful, balanced, never oversized), lighting, and subtle shadow/contrast with the surrounding artwork so it looks professionally designed into the scene from the start. Keep it crisp and never overlapping any person's face or main headline.`
                    : '';

                const isRetouchDirect =
                    platform === 'daily_post' && Boolean(currentText.body && currentText.body.startsWith('[RETOUCH_MY_PHOTO]'));
                const effectiveVariationDirective =
                    platform === 'daily_post' && variationCount === 1 ? '' : `\n\n${variationDirective}`;
                const variationPrompt = isRetouchDirect
                    ? // Outfit styling must never leak into retouch: it restyles the user's own clothes
                      // while the retouch prompt and quality audit both require the original outfit.
                      `${finalPrompt}${logoIntegrationDirective}`
                    : `${finalPrompt}${referenceBlueprintDirective}${namedCharactersDirective}${productDirective}${outfitDirective}${logoIntegrationDirective}${designerLikenessDirective}${aspectOverrideDirective}${effectiveVariationDirective}`;

                const imageConfig = {
                    responseModalities: [Modality.IMAGE],
                    aspectRatio: effectiveAspectRatio,
                };

                const imageModelType = isRetouchDirect ? 'RETOUCH_IMAGE' : 'IMAGE';
                const primaryModelId = getModelWithFallback(imageModelType, false);
                const runPrimary = (promptText: string) =>
                    retryWithBackoff(
                        () =>
                            ai.models.generateContent({
                                model: primaryModelId,
                                contents: { parts: [...allImageParts, { text: promptText }] },
                                config: imageConfig as any,
                            }),
                        {
                            maxRetries: 1,
                            initialDelayMs: 1500,
                            retryableErrors: (error: any) =>
                                !error?.status || error.status === 429 || (error.status >= 500 && error.status < 600),
                        }
                    );

                const generateOnce = async (promptText: string) => {
                    // Server already handles full fal (MAI -> Sunburst -> nano-banana-2 -> OpenRouter) fallback for fal:* models,
                    // so avoid a second duplicate client-side fallback loop on 400/402/422 or fal:* routes.
                    if (primaryModelId.startsWith('fal:')) {
                        return runPrimary(promptText);
                    }
                    return callWithFallback(
                        () => runPrimary(promptText),
                        () =>
                            retryWithBackoff(
                                () =>
                                    ai.models.generateContent({
                                        model: getModelWithFallback(imageModelType, true),
                                        contents: { parts: [...allImageParts, { text: promptText }] },
                                        config: imageConfig as any,
                                    }),
                                {
                                    maxRetries: 1,
                                    initialDelayMs: 1500,
                                    retryableErrors: (error: any) =>
                                        !error?.status || error.status === 429 || (error.status >= 500 && error.status < 600),
                                }
                            ),
                        'Failed to generate design variation'
                    );
                };

                let response = await generateOnce(variationPrompt);

                // Pre-delivery Vision Quality & Face-Likeness / Typo Audit for Thumbnail Studio modes (Daily Post runs its own dedicated audit)
                // Audit whenever identity can drift (reference photo/source thumbnail) or rendered text can be misspelled.
                const auditReference = optimizedImages[0] || originalYouTubeThumbnail || null;
                const auditReferenceIsOriginalThumbnail = optimizedImages.length === 0 && Boolean(originalYouTubeThumbnail);
                const expectedText = (variationHookText || currentText.headline || '').trim();
                if (platform !== 'daily_post' && (auditReference?.base64 || expectedText)) {
                    try {
                        const genPart = response?.candidates?.[0]?.content?.parts?.find((p: any) => p?.inlineData?.data);
                        if (genPart?.inlineData?.data) {
                            const auditParts: Part[] = [];
                            if (auditReference?.base64) {
                                auditParts.push({
                                    text: auditReferenceIsOriginalThumbnail
                                        ? 'IMAGE A — ORIGINAL THUMBNAIL (ground-truth identity, subject and branding):'
                                        : 'IMAGE A — REAL PERSON REFERENCE PHOTO (Ground Truth Identity):',
                                });
                                auditParts.push({
                                    inlineData: { data: auditReference.base64, mimeType: auditReference.mimeType },
                                });
                            }
                            auditParts.push({ text: 'IMAGE B — GENERATED THUMBNAIL TO AUDIT:' });
                            auditParts.push({
                                inlineData: {
                                    data: genPart.inlineData.data,
                                    mimeType: genPart.inlineData.mimeType || 'image/png',
                                },
                            });
                            auditParts.push({
                                text: `Audit IMAGE B before showing it to the user.
Check these critical gates:
1. ${
                                    auditReference
                                        ? auditReferenceIsOriginalThumbnail
                                            ? 'Subject Continuity: the person in IMAGE B must unmistakably be the SAME person as IMAGE A (same face, skin tone, hair, gender, body build) — improved, not replaced by a different person or a plastic AI face.'
                                            : 'Face & Body Match: Does the person in IMAGE B unmistakably look like the EXACT same real person from IMAGE A (same face, eyes, skin tone, hair, gender, body build — NOT a different person or plastic AI face)?'
                                        : 'Anatomy & Realism: natural human anatomy, no warped hands/faces, no plastic AI look.'
                                }
2. Anatomy & Quality: no warped hands/eyes, no stray limbs or melted objects, no garbled pseudo-text anywhere.
3. Text Accuracy: ${
                                    expectedText
                                        ? `The rendered headline must read exactly "${expectedText}" — spelled 100% correctly, cleanly placed, fully inside the frame and NOT covering the subject's face. FAIL on any typo, extra/missing letter, duplicated word, or unreadable lettering.`
                                        : 'No random gibberish words anywhere.'
                                }

Only fail (passed: false) if there is a clear, noticeable identity drift, misrendered headline or glaring defect.
Return STRICT JSON only (no markdown fences):
{"passed":true,"fixInstructions":""} or {"passed":false,"fixInstructions":"1-2 concrete sentences telling the image generator exactly what to fix"}`,
                            });
                            onProgress?.(1);
                            const auditRes = await ai.models.generateContent({
                                model: getModelWithFallback('TEXT', false),
                                contents: { parts: auditParts },
                            });
                            const rawAudit =
                                auditRes?.candidates?.[0]?.content?.parts
                                    ?.map((p: any) => p?.text || '')
                                    .join('\n')
                                    .trim() || '';
                            const cleanedAudit = rawAudit.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
                            const parsedAudit = JSON.parse(cleanedAudit);
                            if (parsedAudit?.passed === false && parsedAudit?.fixInstructions) {
                                const correctedPrompt = `${variationPrompt}\n\n[MANDATORY LIKENESS & QUALITY AUDIT FIX — CORRECT THESE ISSUES]: ${String(parsedAudit.fixInstructions).trim()}`;
                                const retried = await generateOnce(correctedPrompt);
                                if (retried?.candidates?.[0]?.content?.parts?.some((p: any) => p?.inlineData?.data)) {
                                    response = retried;
                                }
                            }
                        }
                    } catch (auditErr) {
                        console.warn('Thumbnail pre-delivery likeness audit skipped:', auditErr);
                    }
                }

                return { response, label: variationLabel, hookText: variationHookText };
            };

            // True concurrency-limited batching + Promise.allSettled so successful variations aren't lost
            onProgress?.(0);
            for (let i = 0; i < variationCount; i += MAX_CONCURRENT) {
                const batchIndices: number[] = [];
                for (let j = i; j < Math.min(i + MAX_CONCURRENT, variationCount); j++) {
                    batchIndices.push(j);
                }
                const settled = await Promise.allSettled(batchIndices.map((idx) => runVariation(idx)));
                for (const outcome of settled) {
                    if (outcome.status === 'fulfilled') {
                        responses.push(outcome.value);
                    } else {
                        lastError = outcome.reason;
                        console.warn('A design variation failed:', outcome.reason);
                    }
                }
            }

            if (responses.length === 0 && lastError) {
                throw lastError;
            }

            const results: DesignResult[] = [];
            const resultLabels: string[] = [];
            const deliverAsTwitterCard = platformConfig.aspectRatio === '1.91:1';
            for (const { response, label, hookText } of responses) {
                const candidate = response.candidates?.[0];
                if (candidate?.content?.parts) {
                    for (const part of candidate.content.parts) {
                        if (part.inlineData && part.inlineData.mimeType.startsWith('image/')) {
                            const delivered = deliverAsTwitterCard
                                ? await centerCropToTwitterCard(part.inlineData.data, part.inlineData.mimeType)
                                : { base64: part.inlineData.data, mimeType: part.inlineData.mimeType };
                            results.push({
                                image: {
                                    id: `gen_${Date.now()}_${results.length}`,
                                    base64: delivered.base64,
                                    mimeType: delivered.mimeType,
                                    url: `data:${delivered.mimeType};base64,${delivered.base64}`
                                },
                                ...(hookText ? { suggestedHeadline: hookText } : {}),
                            });
                            resultLabels.push(label);
                            break;
                        }
                    }
                }
            }

            if (results.length === 0) {
                throw new Error("The model did not return any images. Please try adjusting your prompt or inputs.");
            }

            // Score each generated thumbnail for CTR readability, contrast, and curiosity
            onProgress?.(2);
            const scoredResults = await scoreGeneratedThumbnails(
                ai,
                results,
                resultLabels,
                platform,
                improvementPlan?.originalScore
            );

            // CTR rescue pass: a single delivered design that scored poorly gets ONE corrective variation;
            // we keep whichever scores higher so a weak result never ships as the only option.
            const soloScore = scoredResults.length === 1 ? scoredResults[0]?.score?.overall : undefined;
            if (platform !== 'daily_post' && typeof soloScore === 'number' && soloScore < 60) {
                try {
                    const rescue = await runVariation(variationCount);
                    const rescueParts = rescue.response?.candidates?.[0]?.content?.parts || [];
                    const rescuePart = rescueParts.find((p: any) => p?.inlineData?.mimeType?.startsWith('image/'));
                    if (rescuePart?.inlineData?.data) {
                        const rescueResult: DesignResult = {
                            image: {
                                id: `gen_rescue_${Date.now()}`,
                                base64: rescuePart.inlineData.data,
                                mimeType: rescuePart.inlineData.mimeType,
                                url: `data:${rescuePart.inlineData.mimeType};base64,${rescuePart.inlineData.data}`,
                            },
                            ...(rescue.hookText ? { suggestedHeadline: rescue.hookText } : {}),
                        };
                        const rescored = await scoreGeneratedThumbnails(
                            ai,
                            [scoredResults[0], rescueResult],
                            ['Original', 'CTR repair'],
                            platform,
                            improvementPlan?.originalScore
                        );
                        const best = rescored.reduce(
                            (a, b) => ((b.score?.overall ?? 0) > (a.score?.overall ?? 0) ? b : a),
                            rescored[0]
                        );
                        return [best];
                    }
                } catch (rescueErr) {
                    console.warn('Low-CTR rescue pass skipped:', rescueErr);
                }
            }

            return scoredResults;
        } catch (error: any) {
            errorTracker.trackAiError('generateDesign', error, finalPrompt);
            throw error;
        }
    });
};

export const adaptImageForPlatform = async (
    ai: GoogleGenAI, 
    sourceImage: ImageAsset, 
    targetPlatform: Platform, 
    text: TextState, 
    logo: LogoState, 
    colors: ColorsState, 
    preferences: PreferencesState
): Promise<DesignResult[]> => {
    return performanceMonitor.measureFunction('adaptImageForPlatform', async () => {
        try {
            // Rate limiting
            await imageGenRateLimiter.acquire(`adapt-${targetPlatform}`);
    
            // Optimize source image
            let optimizedImage = sourceImage;
            try {
                const optimized = await optimizeImageForAI(sourceImage.base64, sourceImage.mimeType);
                optimizedImage = { ...sourceImage, base64: optimized.base64, mimeType: optimized.mimeType };
            } catch (error) {
                console.warn('Failed to optimize source image, using original:', error);
            }
            
            const targetConfig = PLATFORM_CONFIGS[targetPlatform];
            const prompt = `
        [START OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]
        1.  **OUTPUT ASPECT RATIO:** The generated image's aspect ratio MUST BE EXACTLY ${targetConfig.aspectRatio}. This is the single most important rule. Failure to produce a ${targetConfig.aspectRatio} image means the entire task has failed.
        2.  **NO TEXT:** DO NOT render any text on the image. This is a background adaptation task only.
        [END OF ABSOLUTE, NON-NEGOTIABLE TECHNICAL REQUIREMENTS]

        ---

        **Objective:** Adapt the provided source image into a new background suitable for a ${targetConfig.title}, strictly adhering to the technical requirements above.
        
        **Adaptation Instructions:**
        1.  **Recompose, Do Not Recreate:** Maintain the original image's style, colors, and overall aesthetic. The goal is to rearrange the existing elements to fit the new aspect ratio, not to generate a new concept.
        2.  **Composition for Text:** Ensure the new composition has clear, visually balanced areas where text *could* be overlaid later.
        3.  **Platform Specifics:** ${targetConfig.promptSnippet}.
        
            **Final Check:** Before outputting, verify again that the aspect ratio is exactly ${targetConfig.aspectRatio}.
        `;

            const primaryAdaptModel = getModelWithFallback('IMAGE', false);
            const callAdaptPrimary = () =>
                retryWithBackoff(
                    () => ai.models.generateContent({
                        model: primaryAdaptModel,
                        contents: { parts: [
                            { inlineData: { data: optimizedImage.base64, mimeType: optimizedImage.mimeType } },
                            { text: prompt }
                        ]},
                        config: {
                            responseModalities: [Modality.IMAGE],
                            aspectRatio: targetConfig.aspectRatio,
                        } as any,
                    }),
                    {
                        maxRetries: 2,
                        initialDelayMs: 2000,
                        retryableErrors: (error: any) => {
                            return error.status === 429 || (error.status >= 500 && error.status < 600);
                        },
                    }
                );
            // fal:* models already fall back server-side; a client fallback here
            // would run a second (billed) generation on top of the server's chain.
            const response = primaryAdaptModel.startsWith('fal:')
                ? await callAdaptPrimary()
                : await callWithFallback(
                      callAdaptPrimary,
                      // Fallback: Use Gemini 2.5 Flash if primary fails
                      () => retryWithBackoff(
                          () => ai.models.generateContent({
                              model: getModelWithFallback('IMAGE', true),
                              contents: { parts: [
                                  { inlineData: { data: optimizedImage.base64, mimeType: optimizedImage.mimeType } },
                                  { text: prompt }
                              ]},
                              config: {
                                  responseModalities: [Modality.IMAGE],
                                  aspectRatio: targetConfig.aspectRatio,
                              } as any,
                          }),
                          {
                              maxRetries: 2,
                              initialDelayMs: 2000,
                              retryableErrors: (error: any) => {
                                  return error.status === 429 || (error.status >= 500 && error.status < 600);
                              },
                          }
                      ),
                      'Failed to adapt design'
                  );

            const results: DesignResult[] = [];
            if (response.candidates?.[0]?.content?.parts) {
                for (const part of response.candidates[0].content.parts) {
                    if (part.inlineData) {
                        const base64 = part.inlineData.data;
                        const mimeType = part.inlineData.mimeType;
                        results.push({
                            image: {
                                id: `adapt_${Date.now()}`,
                                base64,
                                mimeType,
                                url: `data:${mimeType};base64,${base64}`
                            }
                        });
                    }
                }
            }

            if (results.length === 0) {
                throw new Error("Adaptation failed: The model did not return an image.");
            }
            return results;
        } catch (error: any) {
            errorTracker.trackAiError('adaptImageForPlatform', error);
            throw error;
        }
    });
};

export const resizeThumbnailForSize = async (
    ai: GoogleGenAI,
    sourceImage: ImageAsset,
    option: ResizeOption,
    onProgress?: (step: number) => void
): Promise<DesignResult> => {
    return performanceMonitor.measureFunction('resizeThumbnailForSize', async () => {
        try {
            await imageGenRateLimiter.acquire(`resize-${option.id}`);

            let optimizedImage = sourceImage;
            try {
                const optimized = await optimizeImageForRetouch(sourceImage.base64, sourceImage.mimeType);
                optimizedImage = { ...sourceImage, base64: optimized.base64, mimeType: optimized.mimeType };
            } catch (error) {
                console.warn('Failed to optimize image for resize, using original:', error);
            }

            const prompt = `Recompose and resize this EXACT thumbnail to fit a ${option.description} layout.
Rules:
1. KEEP THE EXACT SAME THUMBNAIL DESIGN: Preserve the exact same people/faces, clothing, headline text, typography style, colors, lighting, and overall aesthetic from the attached thumbnail. Do NOT invent a new concept.
2. SMART RECOMPOSITION: Reframe and naturally extend the background and reposition the text cleanly so nothing is awkwardly cropped or cut off in the new shape.
3. CLEAN OUTPUT: Never draw any aspect ratio numbers, dimensions, timestamps, or UI overlays anywhere on the image.`;

            const imageConfig = {
                responseModalities: [Modality.IMAGE],
                aspectRatio: option.aspectRatio,
            };

            const primaryResizeModel = getModelWithFallback('IMAGE', false);
            const runResize = (promptText: string) => {
                const callPrimary = () =>
                    retryWithBackoff(
                        () =>
                            ai.models.generateContent({
                                model: primaryResizeModel,
                                contents: { parts: [{ inlineData: { data: optimizedImage.base64, mimeType: optimizedImage.mimeType } }, { text: promptText }] },
                                config: imageConfig as any,
                            }),
                        {
                            maxRetries: 2,
                            initialDelayMs: 2000,
                            retryableErrors: (error: any) =>
                                error.status === 429 || (error.status >= 500 && error.status < 600),
                        }
                    );
                // fal:* models already chain fallbacks server-side; skip the client one.
                if (primaryResizeModel.startsWith('fal:')) return callPrimary();
                return callWithFallback(
                    callPrimary,
                    () =>
                        retryWithBackoff(
                            () =>
                                ai.models.generateContent({
                                    model: getModelWithFallback('IMAGE', true),
                                    contents: { parts: [{ inlineData: { data: optimizedImage.base64, mimeType: optimizedImage.mimeType } }, { text: promptText }] },
                                    config: imageConfig as any,
                                }),
                            {
                                maxRetries: 2,
                                initialDelayMs: 2000,
                                retryableErrors: (error: any) =>
                                    error.status === 429 || (error.status >= 500 && error.status < 600),
                            }
                        ),
                    'Failed to resize thumbnail'
                );
            };

            const extractImage = (resp: any): { base64: string; mimeType: string } | null => {
                const respParts = resp?.candidates?.[0]?.content?.parts;
                if (!Array.isArray(respParts)) return null;
                for (const part of respParts) {
                    if (part.inlineData && part.inlineData.mimeType?.startsWith('image/')) {
                        return { base64: part.inlineData.data, mimeType: part.inlineData.mimeType };
                    }
                }
                return null;
            };

            onProgress?.(0);
            const response = await runResize(prompt);
            let output = extractImage(response);
            if (!output) {
                throw new Error('Resize failed to return an image.');
            }

            // Pre-delivery vision audit: the resize must preserve content & text and never distort the subject
            try {
                onProgress?.(1);
                const auditRes = await ai.models.generateContent({
                    model: getModelWithFallback('TEXT', false),
                    contents: {
                        parts: [
                            { text: 'IMAGE A — ORIGINAL IMAGE (ground-truth content, design and text):' },
                            { inlineData: { data: optimizedImage.base64, mimeType: optimizedImage.mimeType } },
                            { text: 'IMAGE B — AI-RESIZED / RECOMPOSED OUTPUT TO AUDIT:' },
                            { inlineData: { data: output.base64, mimeType: output.mimeType } },
                            {
                                text: `Audit IMAGE B before delivering it to the user.
Check these critical gates:
1. Content Preservation: the SAME people (exact faces), clothing, colors and design as IMAGE A — no new invented people or elements.
2. Text Integrity: every headline/word visible in IMAGE A appears in IMAGE B with EXACT spelling — no typos, missing/duplicated words, or gibberish; no aspect-ratio numbers, timestamps or UI overlays anywhere.
3. Recompose Quality: no stretched/squashed proportions, no melted or warped faces/hands, nothing awkwardly chopped at the frame edges (a deliberate clean crop is acceptable).

Only fail (passed: false) if there is a clear, noticeable defect.
Return STRICT JSON only (no markdown fences):
{"passed":true,"fixInstructions":""} or {"passed":false,"fixInstructions":"1-2 concrete sentences telling the image generator exactly what to fix"}`,
                            },
                        ],
                    },
                });
                const rawAudit =
                    auditRes?.candidates?.[0]?.content?.parts
                        ?.map((p: any) => p?.text || '')
                        .join('\n')
                        .trim() || '';
                const cleanedAudit = rawAudit.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
                const parsedAudit = JSON.parse(cleanedAudit);
                if (parsedAudit?.passed === false && parsedAudit?.fixInstructions) {
                    const retried = await runResize(
                        `${prompt}\n\n[MANDATORY RESIZE QUALITY FIX — CORRECT THESE ISSUES]: ${String(parsedAudit.fixInstructions).trim()}`
                    );
                    const retriedOutput = extractImage(retried);
                    if (retriedOutput) output = retriedOutput;
                }
            } catch (auditErr) {
                console.warn('Resize pre-delivery audit skipped:', auditErr);
            }

            return {
                image: {
                    id: `resized_${option.id}_${Date.now()}`,
                    base64: output.base64,
                    mimeType: output.mimeType,
                    url: `data:${output.mimeType};base64,${output.base64}`,
                },
                description: `Resized · ${option.label}`,
            };
        } catch (error: any) {
            errorTracker.trackAiError('resizeThumbnailForSize', error, option.label);
            throw error;
        }
    });
};
