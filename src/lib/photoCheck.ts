import { apiRequest } from './api';

// Single source of truth for the post-quality rubric. The free Pre-Post Check
// and the rebuild re-check in Daily Post both use this prompt, so the same
// photo scores the same way in both places.
export const PHOTO_CHECK_PASS_MARK = 75;
export const PHOTO_CHECK_SOLID_MARK = 65;

const CHECK_CACHE_KEY = 'crevo.photoCheck.cache.v5';
const CHECK_CACHE_LIMIT = 60;
// A cached score is only a shortcut, not permanent truth: expiry lets a retuned
// rubric or model re-score the same photo instead of pinning an old number forever.
const CHECK_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// The same shot re-encoded differs by ~5 bits; a different generation of the
// same scene differs by ~12+. Keep the match in between.
const FINGERPRINT_MATCH_BITS = 6;

export interface PhotoCheckResult {
    score: number;
    verdict: string;
    strengths: string[];
    fixes: string[];
    captionTip: string;
}

export type PhotoCheckTone = 'good' | 'ok' | 'weak';

export const getPhotoCheckTone = (score: number): PhotoCheckTone =>
    score >= PHOTO_CHECK_PASS_MARK ? 'good' : score >= PHOTO_CHECK_SOLID_MARK ? 'ok' : 'weak';

export const buildPhotoCheckPrompt = (context: string) => `You are a strict but fair social media art director. Score this real post BEFORE it goes live on Instagram / TikTok for how well it will stop the scroll and earn saves or shares in a busy mobile feed.

${context ? `The creator says this post is about: "${context}"` : 'No caption context was provided — judge the image alone.'}

Judge ONLY what you can actually see, on these gates:
1. Thumb-stop power — subject, contrast and clarity at phone size in a crowded feed.
2. Text on image — if any text exists: exact spelling, contrast and mobile legibility. No text is fine for photo-first posts.
3. Integrity — warped hands or fingers, unnatural eyes, plastic skin, garbled text, AI artifacts.
4. Feed framing — crop quality, clutter, safe framing for a 4:5 or 1:1 feed post.
5. Hook clarity — does the image (plus the caption context) promise something specific worth stopping for? If no caption context was provided, score the visual alone and do NOT penalize the absence of text or a caption.

Scoring calibration (use these anchors so the same photo scores the same way every run):
- 90-95: exceptional, striking, magazine-level scroll-stopper.
- 85-89: clearly strong, vivid and clean, ready to post.
- 75-84: solid real-camera post with only minor nits — still ready to post.
- 65-74: decent but flat, cluttered or under-polished — needs small fixes.
- 50-64: visible problems (weak subject, poor light, awkward crop).
- below 50: broken image or obvious AI artifacts.
A clean, well-exposed, real-camera post with a clear subject and no visible defects belongs in the 80s — do not reserve the 80s for perfection. Be honest — never inflate the score.

Return STRICT JSON only (no markdown fences):
{"score":74,"verdict":"Solid — two quick fixes will lift it","strengths":["...","..."],"fixes":["...","..."],"captionTip":"one strong first-line caption hook"}
- verdict: one short honest sentence.
- strengths: 2-3 specific things that actually work.
- fixes: 2-3 concrete actions, most impactful first; return [] if genuinely ready.
- captionTip: one short caption opening line, no hashtags, no emojis.`;

const extractText = (res: any): string => {
    const parts = res?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
        return parts.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('\n').trim();
    }
    return typeof res?.text === 'string' ? res.text.trim() : '';
};

export const parsePhotoCheckResult = (raw: string): PhotoCheckResult => {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse((match ? match[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1'));
    const score = Math.max(0, Math.min(100, Math.round(Number(parsed?.score) || 0)));
    return {
        score,
        verdict: typeof parsed?.verdict === 'string' ? parsed.verdict.trim() : '',
        strengths: Array.isArray(parsed?.strengths)
            ? parsed.strengths.filter((s: unknown) => typeof s === 'string' && s.trim()).slice(0, 3)
            : [],
        fixes: Array.isArray(parsed?.fixes)
            ? parsed.fixes.filter((s: unknown) => typeof s === 'string' && s.trim()).slice(0, 3)
            : [],
        captionTip: typeof parsed?.captionTip === 'string' ? parsed.captionTip.trim() : '',
    };
};

// The scoring model samples slightly even at temperature 0, so the same photo
// could score differently on re-upload. Fingerprint the pixels and cache the
// verdict so a photo that passed keeps passing (and re-checks are instant).
async function computeImageFingerprint(image: { base64: string; mimeType: string }): Promise<string> {
    try {
        const bin = atob(image.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const bitmap = await createImageBitmap(new Blob([bytes], { type: image.mimeType }));
        const width = 17;
        const height = 16;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('canvas unavailable');
        ctx.drawImage(bitmap, 0, 0, width, height);
        bitmap.close?.();
        const { data } = ctx.getImageData(0, 0, width, height);
        const gray: number[] = [];
        for (let i = 0; i < data.length; i += 4) {
            gray.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
        }
        let hash = '';
        for (let y = 0; y < height; y++) {
            let row = 0;
            for (let x = 0; x < width - 1; x++) {
                row = (row << 1) | (gray[y * width + x] > gray[y * width + x + 1] ? 1 : 0);
            }
            hash += row.toString(16).padStart(4, '0');
        }
        return hash;
    } catch {
        let hash = 2166136261;
        for (let i = 0; i < image.base64.length; i += 97) {
            hash ^= image.base64.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return `${(hash >>> 0).toString(16).padStart(8, '0').repeat(8)}`;
    }
}

function hammingDistanceHex(a: string, b: string): number {
    if (!a || !b || a.length !== b.length) return Number.POSITIVE_INFINITY;
    let distance = 0;
    for (let i = 0; i < a.length; i++) {
        let diff = parseInt(a[i], 16) ^ parseInt(b[i], 16);
        while (diff) {
            distance += diff & 1;
            diff >>= 1;
        }
    }
    return distance;
}

interface CachedCheck {
    fp: string;
    context: string;
    result: PhotoCheckResult;
    at: number;
}

function readCheckCache(): CachedCheck[] {
    try {
        const raw = window.localStorage.getItem(CHECK_CACHE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed)
            ? parsed.filter(
                  (entry) =>
                      typeof entry?.fp === 'string' &&
                      typeof entry?.at === 'number' &&
                      Date.now() - entry.at < CHECK_CACHE_TTL_MS
              )
            : [];
    } catch {
        return [];
    }
}

function writeCheckCache(entries: CachedCheck[]) {
    try {
        window.localStorage.setItem(CHECK_CACHE_KEY, JSON.stringify(entries.slice(0, CHECK_CACHE_LIMIT)));
    } catch {
        // Storage full or unavailable — checks still work, just without the cache.
    }
}

export async function runPhotoCheck(
    image: { base64: string; mimeType: string },
    context = ''
): Promise<PhotoCheckResult> {    const normalizedContext = context.trim().toLowerCase();
    const fingerprint = await computeImageFingerprint(image);

    const entries = readCheckCache();
    let hit: CachedCheck | null = null;
    let hitDistance = FINGERPRINT_MATCH_BITS + 1;
    for (const entry of entries) {
        if (entry.context !== normalizedContext) continue;
        const distance = hammingDistanceHex(entry.fp, fingerprint);
        if (distance < hitDistance) {
            hit = entry;
            hitDistance = distance;
        }
    }
    if (hit?.result) {
        if (hitDistance > 0) {
            // Learn this exact encoding too, so the next upload matches exactly.
            writeCheckCache([
                { fp: fingerprint, context: normalizedContext, result: hit.result, at: Date.now() },
                ...entries,
            ]);
        }
        return hit.result;
    }

    const res = await apiRequest<any>('/api/ai/generate', {
        method: 'POST',
        body: JSON.stringify({
            model: 'google/gemini-3.5-flash',
            contents: {
                parts: [
                    { inlineData: { data: image.base64, mimeType: image.mimeType } },
                    { text: buildPhotoCheckPrompt(normalizedContext) },
                ],
            },
            config: { temperature: 0, responseMimeType: 'application/json' },
        }),
    });
    const result = parsePhotoCheckResult(extractText(res));

    // A 0 means the model answer was unusable — never cache that, or the photo is
    // pinned to 0/100 for the life of the cache.
    if (result.score > 0) {
        writeCheckCache([
            { fp: fingerprint, context: normalizedContext, result, at: Date.now() },
            ...entries,
        ]);
    }

    return result;
}

// Bind a delivery copy (the saved/downloaded file) to the verdict that was just
// shown, so re-uploading it returns the same score instead of resampling.
export async function rememberPhotoCheck(
    image: { base64: string; mimeType: string },
    context: string,
    result: PhotoCheckResult
): Promise<void> {
    try {
        const fingerprint = await computeImageFingerprint(image);
        const normalizedContext = context.trim().toLowerCase();
        const entries = readCheckCache().filter(
            (entry) => !(entry.context === normalizedContext && entry.fp === fingerprint)
        );
        writeCheckCache([{ fp: fingerprint, context: normalizedContext, result, at: Date.now() }, ...entries]);
    } catch {
        // Best effort — the next check simply re-scores.
    }
}

export interface RebuildConcept {
    concept: string;
    caption: string;
}

export async function inventRebuildConcept(
    image: { base64: string; mimeType: string },
    check: PhotoCheckResult & { context?: string }
): Promise<RebuildConcept> {
    const prompt = `You are a social media creative director planning a REBUILD of a real photo that scored ${check.score}/100.

${check.context ? `The creator says this post is about: "${check.context}".` : 'No caption context was provided.'}
What already works: ${check.strengths.join('; ') || 'the person and the story'}.
What must be fixed: ${check.fixes.join('; ') || 'contrast, clarity and framing'}.

Invent ONE fresh, specific scene concept that keeps the same real person and story but re-stages it so the new photo clearly fixes every listed issue and becomes a scroll-stopping feed post. Use a bold close-up or waist-up composition (never a wide or full-body shot): the person should fill most of the frame with tack-sharp eyes and face, no clipped hands or limbs, and a simplified background with no distracting strangers or clutter. Be concrete and visual: action/expression, camera angle, framing/crop, lighting, color grade, setting. No text overlays, no watermarks. Also write one short first-line caption hook for this concept (no hashtags, no emojis).

Return STRICT JSON only:
{"concept":"one vivid sentence describing the new shot","caption":"one short first-line caption hook"}`;

    const res = await apiRequest<any>('/api/ai/generate', {
        method: 'POST',
        body: JSON.stringify({
            model: 'google/gemini-3.5-flash',
            contents: {
                parts: [
                    { inlineData: { data: image.base64, mimeType: image.mimeType } },
                    { text: prompt },
                ],
            },
            config: { temperature: 0.4, responseMimeType: 'application/json' },
        }),
    });
    const cleaned = extractText(res).replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    try {
        const parsed = JSON.parse((match ? match[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1'));
        return {
            concept: typeof parsed?.concept === 'string' ? parsed.concept.trim() : '',
            caption: typeof parsed?.caption === 'string' ? parsed.caption.trim() : '',
        };
    } catch {
        return { concept: '', caption: '' };
    }
}
