import fs from 'fs';

const FAL_RUN_BASE_URL = 'https://fal.run';
const FAL_STORAGE_INITIATE_URLS = [
    'https://rest.alpha.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3',
    'https://rest.fal.ai/storage/upload/initiate?storage_type=fal-cdn-v3',
];
const DEFAULT_FAL_RETOUCH_ENDPOINT = 'microsoft/mai-image-2.7/edit';
const DEFAULT_FAL_T2I_ENDPOINT = 'microsoft/mai-image-2.7/text-to-image';
const DEFAULT_FAL_EDIT_FALLBACK = 'fal-ai/nano-banana-2/edit';
const DEFAULT_FAL_T2I_FALLBACK = 'fal-ai/nano-banana-2';
const DEFAULT_FAL_UPSCALE_PRIMARY = 'fal-ai/seedvr/upscale/image';
const DEFAULT_FAL_UPSCALE_FALLBACK = 'fal-ai/recraft/upscale/crisp';
const DEFAULT_FAL_TEXT_ENDPOINT = 'openrouter/router';
const DEFAULT_FAL_VISION_ENDPOINT = 'openrouter/router/vision';
const DEFAULT_FAL_TEXT_PRIMARY_MODEL = 'openai/gpt-4o-mini';
const DEFAULT_FAL_TEXT_SECONDARY_MODEL = 'google/gemini-3.5-flash';

function normalizeFalAspectRatio(aspectRatio) {
    if (!aspectRatio) return undefined;
    const norm = String(aspectRatio).trim();
    if (norm === '1.91:1') return '16:9';
    if (['16:9', '9:16', '1:1', '4:5', '4:3', '3:4', '3:2', '2:3'].includes(norm)) {
        return norm;
    }
    return undefined;
}

function mapAspectRatioToFalImageSize(aspectRatio) {
    if (!aspectRatio) return undefined;
    const norm = String(aspectRatio).trim();
    switch (norm) {
        case '16:9':
        case '1.91:1':
            return 'landscape_16_9';
        case '9:16':
            return 'portrait_16_9';
        case '1:1':
            return 'square_hd';
        case '4:5':
            return { width: 896, height: 1120 };
        case '4:3':
            return 'landscape_4_3';
        case '3:4':
            return 'portrait_4_3';
        case '3:2':
            return 'landscape_3_2';
        case '2:3':
            return 'portrait_3_2';
        default:
            return undefined;
    }
}

export function isFalModel(model) {
    if (!model || typeof model !== 'string') return false;
    const trimmed = model.trim().toLowerCase();
    return trimmed.startsWith('fal:') || trimmed.startsWith('fal/');
}

export function isFalUpscaleModel(model) {
    if (!isFalModel(model)) return false;
    const lower = model.trim().toLowerCase();
    return lower === 'fal:upscale' || lower === 'fal/upscale' || lower.includes('upscale');
}

// openai/gpt-image-* exposes separate edit (needs image_urls) and text-to-image variants.
// Keep one client-side model id and pick the right variant from the presence of reference images.
function withGptImageVariant(endpoint, hasImages) {
    const match = endpoint.match(/^(openai\/gpt-image-[^/]+(?:\/[^/]+)?)\/(edit|text-to-image)$/i);
    if (!match) return endpoint;
    return `${match[1]}/${hasImages ? 'edit' : 'text-to-image'}`;
}

// google/nano-banana-3 exposes an edit endpoint (/edit, takes image_urls) and a
// bare text-to-image endpoint; pick the right one from the presence of references.
function withNanoBanana3Variant(endpoint, hasImages) {
    if (!/^google\/nano-banana-3(?:\/edit)?$/i.test(endpoint)) return endpoint;
    return hasImages ? 'google/nano-banana-3/edit' : 'google/nano-banana-3';
}

function resolveFalEndpoint(model) {
    if (!model || typeof model !== 'string') {
        return process.env.FAL_RETOUCH_MODEL || DEFAULT_FAL_RETOUCH_ENDPOINT;
    }
    const stripped = model.trim().replace(/^fal[:/]/i, '').trim();
    if (!stripped || stripped === 'retouch' || stripped === 'mai-image-2.7') {
        return process.env.FAL_RETOUCH_MODEL || DEFAULT_FAL_RETOUCH_ENDPOINT;
    }
    return stripped;
}

function extractPromptAndImages(contents, systemInstruction) {
    const segments = [];
    const imageUrls = [];

    if (systemInstruction) {
        const sysText =
            typeof systemInstruction === 'string'
                ? systemInstruction
                : Array.isArray(systemInstruction?.parts)
                  ? systemInstruction.parts.map((p) => p?.text || '').join('\n')
                  : '';
        if (sysText.trim()) segments.push({ type: 'text', text: sysText.trim() });
    }

    const collectPart = (part) => {
        if (!part) return;
        if (typeof part === 'string') {
            if (part.trim()) segments.push({ type: 'text', text: part.trim() });
            return;
        }
        if (typeof part.text === 'string' && part.text.trim()) {
            segments.push({ type: 'text', text: part.text.trim() });
            return;
        }
        if (part.inlineData?.data && part.inlineData?.mimeType) {
            imageUrls.push(`data:${part.inlineData.mimeType};base64,${part.inlineData.data}`);
            segments.push({ type: 'image', index: imageUrls.length });
            return;
        }
        if (part.image_url?.url && typeof part.image_url.url === 'string') {
            imageUrls.push(part.image_url.url);
            segments.push({ type: 'image', index: imageUrls.length });
        }
    };

    if (typeof contents === 'string') {
        collectPart(contents);
    } else if (contents && !Array.isArray(contents) && Array.isArray(contents.parts)) {
        for (const p of contents.parts) collectPart(p);
    } else if (Array.isArray(contents)) {
        for (const item of contents) {
            if (item && typeof item === 'object' && Array.isArray(item.parts)) {
                for (const p of item.parts) collectPart(p);
            } else {
                collectPart(item);
            }
        }
    }

    // fal receives text and images separately, so keep the original interleaved order meaningful:
    // when several images are sent, mark each position in the prompt so labels like "the following photos show Sarah" still point at the right image.
    const multiImage = imageUrls.length > 1;
    const textChunks = [];
    let pendingMarkers = [];
    const flushMarkers = () => {
        if (pendingMarkers.length > 0) {
            textChunks.push(pendingMarkers.join(' '));
            pendingMarkers = [];
        }
    };
    for (const seg of segments) {
        if (seg.type === 'text') {
            flushMarkers();
            textChunks.push(seg.text);
        } else if (multiImage && seg.index <= 8) {
            pendingMarkers.push(`[Image ${seg.index}]`);
        }
    }
    flushMarkers();

    if (imageUrls.length > 8) {
        console.warn(`fal.ai accepts at most 8 images; dropping ${imageUrls.length - 8} extra image(s).`);
    }
    const prompt = textChunks.join('\n\n').slice(0, 19500).trim();
    return { prompt, imageUrls: imageUrls.slice(0, 8) };
}

async function resolveOutputImage(imageEntry) {
    const url = imageEntry?.url;
    if (!url || typeof url !== 'string') return null;

    if (url.startsWith('data:')) {
        const match = url.match(/^data:([^;]+);base64,(.+)$/s);
        if (match) {
            return { mimeType: match[1], data: match[2] };
        }
        return null;
    }

    if (url.startsWith('http://') || url.startsWith('https://')) {
        const res = await fetch(url);
        if (!res.ok) return null;
        const mimeType = imageEntry?.content_type || res.headers.get('content-type') || 'image/png';
        const buffer = Buffer.from(await res.arrayBuffer());
        return { mimeType, data: buffer.toString('base64') };
    }

    return null;
}

async function postFalJson(endpoint, payload, apiKey, timeoutMs = 95000) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    let rawText = '';
    try {
        response = await fetch(`${FAL_RUN_BASE_URL}/${endpoint}`, {
            method: 'POST',
            headers: {
                Authorization: `Key ${apiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
        });
        rawText = await response.text();
    } finally {
        clearTimeout(timeoutId);
    }

    let data = null;
    try {
        data = JSON.parse(rawText);
    } catch {
        data = null;
    }

    if (!response.ok) {
        const detail =
            (typeof data?.detail === 'string' ? data.detail : JSON.stringify(data?.detail || '')) ||
            data?.error?.message ||
            data?.message ||
            rawText.slice(0, 300) ||
            `fal.ai request failed with status ${response.status}`;
        const err = new Error(`fal.ai (${endpoint}): ${detail}`);
        err.status = response.status;
        throw err;
    }

    return data;
}

function getCleanFalKey() {
    return (process.env.FAL_KEY || '').replace(/[\r\n\s]+/g, '');
}

export function hasFalKey() {
    return Boolean(getCleanFalKey());
}

export async function upscaleWithFal({ contents, config = {} }) {
    const apiKey = getCleanFalKey();
    if (!apiKey) {
        const err = new Error('FAL_KEY is not configured on the server.');
        err.status = 500;
        throw err;
    }

    const { imageUrls } = extractPromptAndImages(contents, config?.systemInstruction);
    const sourceUrl = imageUrls[0];
    if (!sourceUrl) {
        const err = new Error('An input image is required for super-resolution upscaling.');
        err.status = 400;
        throw err;
    }

    const factor = Math.max(1.5, Math.min(4, Number(config?.upscaleFactor) || 2));
    const primaryEndpoint = process.env.FAL_UPSCALE_MODEL || DEFAULT_FAL_UPSCALE_PRIMARY;

    let data = null;
    let usedEndpoint = primaryEndpoint;
    try {
        data = await postFalJson(
            primaryEndpoint,
            {
                image_url: sourceUrl,
                upscale_mode: 'factor',
                upscale_factor: factor,
                noise_scale: 0.08,
                output_format: 'jpg',
                sync_mode: true,
            },
            apiKey,
            95000
        );
    } catch (primaryErr) {
        console.warn(`fal.ai upscaler (${primaryEndpoint}) failed (${primaryErr.message}); trying Recraft Crisp...`);
        usedEndpoint = DEFAULT_FAL_UPSCALE_FALLBACK;
        data = await postFalJson(
            usedEndpoint,
            {
                image_url: sourceUrl,
                sync_mode: true,
            },
            apiKey,
            95000
        );
    }

    const firstImage = data?.image || (Array.isArray(data?.images) ? data.images[0] : null);
    const inlineData = await resolveOutputImage(firstImage);
    if (!inlineData) {
        const err = new Error(`fal.ai (${usedEndpoint}) did not return a valid upscaled image.`);
        err.status = 502;
        throw err;
    }

    return {
        text: '',
        model: `fal:${usedEndpoint}`,
        candidates: [
            {
                content: {
                    role: 'model',
                    parts: [{ inlineData }],
                },
            },
        ],
    };
}

export async function generateWithFal({ model, contents, config = {} }) {
    if (isFalUpscaleModel(model)) {
        return upscaleWithFal({ contents, config });
    }

    const apiKey = getCleanFalKey();
    if (!apiKey) {
        const err = new Error('FAL_KEY is not configured on the server.');
        err.status = 500;
        throw err;
    }

    const rawModel = typeof model === 'string' ? model.trim() : '';
    const isAutoMode = !rawModel || /\/auto$|:auto$/i.test(rawModel);
    const { prompt, imageUrls } = extractPromptAndImages(contents, config?.systemInstruction);

    if (!prompt) {
        const err = new Error('A prompt is required for fal.ai image generation.');
        err.status = 400;
        throw err;
    }

    let endpoint;
    if (isAutoMode) {
        endpoint =
            imageUrls.length > 0
                ? process.env.FAL_EDIT_MODEL || DEFAULT_FAL_RETOUCH_ENDPOINT
                : process.env.FAL_T2I_MODEL || DEFAULT_FAL_T2I_ENDPOINT;
    } else {
        endpoint = resolveFalEndpoint(rawModel);
        if (/^openai\/gpt-image-/i.test(endpoint)) {
            endpoint = withGptImageVariant(endpoint, imageUrls.length > 0);
        } else if (/^google\/nano-banana-3/i.test(endpoint)) {
            endpoint = withNanoBanana3Variant(endpoint, imageUrls.length > 0);
        } else if (imageUrls.length === 0 && /\/edit$/i.test(endpoint)) {
            endpoint = process.env.FAL_T2I_MODEL || DEFAULT_FAL_T2I_ENDPOINT;
        }
    }

    const rawAspectRatio = config?.aspectRatio || config?.imageConfig?.aspectRatio;
    const mappedSize = rawAspectRatio ? mapAspectRatioToFalImageSize(rawAspectRatio) : undefined;
    const normalizedRatio = normalizeFalAspectRatio(rawAspectRatio);
    // In-place retouch must not be re-staged into the selected social ratio: the prompt
    // requires identical framing, so let the edit model keep the source composition.
    const preserveSourceFraming = imageUrls.length > 0 && /\[RETOUCH_MY_PHOTO\]/i.test(prompt);

    const isGptImageFamily = /^openai\/gpt-image-/i.test(endpoint);
    const isNb3Family = /^google\/nano-banana-3/i.test(endpoint);

    const buildPayloadFor = (ep) => {
        const isGpt = /^openai\/gpt-image-/i.test(ep);
        const isFlux3 = /^blackforestlabs\/flux-3/i.test(ep);
        const isSeedream = /^fal-ai\/bytedance\/seedream\//i.test(ep);
        const isNb3 = /^google\/nano-banana-3/i.test(ep);
        const send = imageUrls.length > 0 && !/text-to-image/i.test(ep);

        if (isGpt) {
            return {
                prompt,
                ...(send ? { image_urls: imageUrls.slice(0, 8) } : {}),
                image_size: (!preserveSourceFraming && mappedSize) || 'auto',
                quality: config?.imageQuality || 'high',
                num_images: 1,
                output_format: 'png',
                sync_mode: true,
            };
        }
        if (isSeedream) {
            return {
                prompt,
                ...(send ? { image_urls: imageUrls.slice(0, 5) } : {}),
                image_size: (!preserveSourceFraming && mappedSize) || 'auto',
                num_images: 1,
                enable_safety_checker: true,
                sync_mode: true,
            };
        }
        if (isFlux3) {
            return {
                prompt,
                ...(send ? { image_urls: imageUrls.slice(0, 5) } : {}),
                aspect_ratio: preserveSourceFraming ? 'auto' : normalizedRatio || 'auto',
                resolution: String(
                    process.env.FAL_IMAGE_RESOLUTION || process.env.FAL_RETOUCH_RESOLUTION || '1k'
                ).toLowerCase(),
                output_format: 'png',
                sync_mode: true,
            };
        }
        if (isNb3) {
            return {
                prompt,
                ...(send ? { image_urls: imageUrls.slice(0, 5) } : {}),
                aspect_ratio: preserveSourceFraming ? 'auto' : normalizedRatio || 'auto',
                resolution: String(
                    process.env.FAL_IMAGE_RESOLUTION || process.env.FAL_RETOUCH_RESOLUTION || '1K'
                ).toUpperCase(),
                num_images: 1,
                output_format: 'png',
                sync_mode: true,
            };
        }
        const payload = {
            prompt,
            resolution: process.env.FAL_IMAGE_RESOLUTION || process.env.FAL_RETOUCH_RESOLUTION || '1K',
            output_format: 'png',
            sync_mode: true,
        };
        if (send) {
            payload.image_urls = imageUrls.slice(0, 5);
        }
        if ((isAutoMode || imageUrls.length === 0) && mappedSize) {
            payload.image_size = mappedSize;
        }
        return payload;
    };

    const payload = buildPayloadFor(endpoint);

    let usedEndpoint = endpoint;
    let data;
    try {
        data = await postFalJson(endpoint, payload, apiKey, isGptImageFamily ? 150000 : 95000);
    } catch (primaryErr) {
        if (isNb3Family) {
            // Nano Banana 3 is the default engine; Sunburst is the quality backstop.
            usedEndpoint =
                imageUrls.length > 0
                    ? process.env.FAL_NB3_FALLBACK_MODEL || 'openai/gpt-image-2.5/sunburst/edit'
                    : process.env.FAL_NB3_FALLBACK_MODEL || 'openai/gpt-image-2.5/sunburst/text-to-image';
            console.warn(`fal.ai (${endpoint}) failed (${primaryErr.message}); retrying on ${usedEndpoint}...`);
            data = await postFalJson(usedEndpoint, buildPayloadFor(usedEndpoint), apiKey, 150000);
        } else if (/^microsoft\/mai-image-2\.7/i.test(endpoint)) {
            // MAI is the identity-faithful retouch default; Sunburst is the quality
            // backstop, then Nano Banana 2 as the last in-provider fallback.
            const sunburstEndpoint =
                imageUrls.length > 0
                    ? process.env.FAL_RETOUCH_FALLBACK_MODEL || 'openai/gpt-image-2.5/sunburst/edit'
                    : process.env.FAL_RETOUCH_FALLBACK_MODEL || 'openai/gpt-image-2.5/sunburst/text-to-image';
            console.warn(`fal.ai (${endpoint}) failed (${primaryErr.message}); retrying on ${sunburstEndpoint}...`);
            try {
                data = await postFalJson(sunburstEndpoint, buildPayloadFor(sunburstEndpoint), apiKey, 150000);
                usedEndpoint = sunburstEndpoint;
            } catch (sunburstErr) {
                usedEndpoint =
                    imageUrls.length > 0
                        ? process.env.FAL_EDIT_FALLBACK_MODEL || DEFAULT_FAL_EDIT_FALLBACK
                        : process.env.FAL_T2I_FALLBACK_MODEL || DEFAULT_FAL_T2I_FALLBACK;
                console.warn(`fal.ai (${sunburstEndpoint}) failed (${sunburstErr.message}); retrying on ${usedEndpoint}...`);
                data = await postFalJson(usedEndpoint, buildPayloadFor(usedEndpoint), apiKey, 95000);
            }
        } else {
            if (!isGptImageFamily) {
                throw primaryErr;
            }
            usedEndpoint =
                imageUrls.length > 0
                    ? process.env.FAL_EDIT_FALLBACK_MODEL || 'google/nano-banana-3/edit'
                    : process.env.FAL_T2I_FALLBACK_MODEL || 'google/nano-banana-3';
            console.warn(`fal.ai (${endpoint}) failed (${primaryErr.message}); retrying on ${usedEndpoint}...`);
            data = await postFalJson(usedEndpoint, buildPayloadFor(usedEndpoint), apiKey, 95000);
        }
    }
    const firstImage = Array.isArray(data?.images) ? data.images[0] : data?.image;
    const inlineData = await resolveOutputImage(firstImage);
    if (!inlineData) {
        const err = new Error(`fal.ai (${usedEndpoint}) did not return a valid output image.`);
        err.status = 502;
        throw err;
    }

    return {
        text: '',
        model: `fal:${usedEndpoint}`,
        candidates: [
            {
                content: {
                    role: 'model',
                    parts: [{ inlineData }],
                },
            },
        ],
    };
}

export async function generateTextWithFal({ model, contents, config = {} }) {
    const apiKey = getCleanFalKey();
    if (!apiKey) {
        const err = new Error('FAL_KEY is not configured on the server.');
        err.status = 500;
        throw err;
    }

    let systemPrompt = '';
    if (config?.systemInstruction) {
        systemPrompt =
            typeof config.systemInstruction === 'string'
                ? config.systemInstruction.trim()
                : Array.isArray(config.systemInstruction?.parts)
                  ? config.systemInstruction.parts.map((p) => p?.text || '').join('\n').trim()
                  : '';
    }
    if (config?.responseMimeType === 'application/json') {
        systemPrompt = systemPrompt
            ? `${systemPrompt}\n\nReturn ONLY valid JSON with no markdown code fences or extra commentary.`
            : 'Return ONLY valid JSON with no markdown code fences or extra commentary.';
    }

    const { prompt, imageUrls } = extractPromptAndImages(contents, null);
    if (!prompt) {
        const err = new Error('A prompt is required for fal.ai text generation.');
        err.status = 400;
        throw err;
    }

    const endpoint = imageUrls.length > 0 ? DEFAULT_FAL_VISION_ENDPOINT : DEFAULT_FAL_TEXT_ENDPOINT;
    const requestedMaxTokens = Number(config?.maxOutputTokens || config?.max_tokens || 0);
    const maxTokens =
        Number.isFinite(requestedMaxTokens) && requestedMaxTokens > 0
            ? Math.min(Math.floor(requestedMaxTokens), 16384)
            : 4096;

    const requestedModel =
        typeof model === 'string' ? model.trim().replace(/^fal[:/]/i, '').trim() : '';
    const candidateModels = Array.from(
        new Set([
            ...(requestedModel.includes('/') ? [requestedModel] : []),
            process.env.FAL_TEXT_FALLBACK_MODEL || DEFAULT_FAL_TEXT_PRIMARY_MODEL,
            DEFAULT_FAL_TEXT_SECONDARY_MODEL,
        ])
    );

    let lastErr = null;
    for (const candidateModel of candidateModels) {
        try {
            const requiresReasoning = /gemini-3\.|claude-(sonnet|opus)-5|gpt-5/i.test(candidateModel);
            const effectiveMaxTokens = requiresReasoning ? Math.max(maxTokens, 2500) : maxTokens;
            const payload = {
                prompt,
                model: candidateModel,
                max_tokens: effectiveMaxTokens,
                ...(systemPrompt ? { system_prompt: systemPrompt } : {}),
                ...(typeof config?.temperature === 'number' ? { temperature: config.temperature } : {}),
                ...(requiresReasoning ? { reasoning: true } : {}),
                ...(imageUrls.length > 0 ? { image_urls: imageUrls } : {}),
            };
            const data = await postFalJson(endpoint, payload, apiKey, 65000);
            const text = typeof data?.output === 'string' ? data.output.trim() : '';
            if (!data?.error && text) {
                return {
                    text,
                    model: `fal:${endpoint}:${candidateModel}`,
                    candidates: [
                        {
                            content: {
                                role: 'model',
                                parts: [{ text }],
                            },
                        },
                    ],
                };
            }
            const errMsg = data?.error || `fal.ai (${endpoint}/${candidateModel}) returned empty text output.`;
            throw new Error(typeof errMsg === 'string' ? errMsg : JSON.stringify(errMsg));
        } catch (err) {
            lastErr = err;
            console.warn(`fal.ai text fallback (${endpoint}/${candidateModel}) failed:`, err?.message || err);
        }
    }

    const finalErr = lastErr instanceof Error ? lastErr : new Error('fal.ai text fallback failed.');
    if (!finalErr.status) finalErr.status = 502;
    throw finalErr;
}

async function uploadBufferToFalStorage(buffer, fileName, contentType, apiKey) {
    let lastErr = null;
    for (const initiateUrl of FAL_STORAGE_INITIATE_URLS) {
        try {
            const initRes = await fetch(initiateUrl, {
                method: 'POST',
                headers: {
                    Authorization: `Key ${apiKey}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ content_type: contentType, file_name: fileName }),
            });
            const initText = await initRes.text();
            let initData = null;
            try {
                initData = JSON.parse(initText);
            } catch {
                initData = null;
            }
            if (!initRes.ok || !initData?.upload_url || !initData?.file_url) {
                throw new Error(`storage initiate failed (${initRes.status}): ${initText.slice(0, 200)}`);
            }
            const putRes = await fetch(initData.upload_url, {
                method: 'PUT',
                headers: { 'Content-Type': contentType },
                body: buffer,
            });
            if (!putRes.ok) {
                throw new Error(`storage upload failed (${putRes.status}): ${(await putRes.text()).slice(0, 200)}`);
            }
            return initData.file_url;
        } catch (err) {
            lastErr = err;
        }
    }
    throw lastErr instanceof Error ? lastErr : new Error('fal.ai storage upload failed.');
}

// Whisper word-level transcription for karaoke-precise captions.
// Uploads the audio to fal storage (fal-ai/whisper only accepts public URLs) and
// returns [{ start, end, text }] per word so caption cues can use real timestamps.
export async function transcribeAudioWithFal({ filePath, mimeType = 'audio/mpeg', language } = {}) {
    const apiKey = getCleanFalKey();
    if (!apiKey) {
        const err = new Error('FAL_KEY is not configured on the server.');
        err.status = 500;
        throw err;
    }
    if (!filePath || !fs.existsSync(filePath)) {
        const err = new Error('Audio file not found for transcription.');
        err.status = 400;
        throw err;
    }

    const buffer = fs.readFileSync(filePath);
    const fileName = `clip-audio-${Date.now()}.mp3`;
    const audioUrl = await uploadBufferToFalStorage(buffer, fileName, mimeType, apiKey);

    const data = await postFalJson(
        'fal-ai/whisper',
        {
            audio_url: audioUrl,
            task: 'transcribe',
            chunk_level: 'word',
            version: '3',
            batch_size: 64,
            ...(language ? { language } : {}),
        },
        apiKey,
        180000
    );

    const rawChunks = Array.isArray(data?.chunks) ? data.chunks : [];
    const words = [];
    for (const chunk of rawChunks) {
        const start = Number(chunk?.timestamp?.[0]);
        const end = Number(chunk?.timestamp?.[1]);
        const text = String(chunk?.text || '').replace(/\s+/g, ' ').trim();
        if (!text || !/[\p{L}\p{N}]/u.test(text)) continue;
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
        words.push({ start, end, text });
    }

    return {
        text: String(data?.text || '').trim(),
        words,
        language: String(data?.inferred_language || language || ''),
        model: 'fal-ai/whisper',
    };
}
