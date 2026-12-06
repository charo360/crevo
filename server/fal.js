const FAL_RUN_BASE_URL = 'https://fal.run';
const DEFAULT_FAL_RETOUCH_ENDPOINT = 'microsoft/mai-image-2.7/edit';

export function isFalModel(model) {
    if (!model || typeof model !== 'string') return false;
    const trimmed = model.trim().toLowerCase();
    return trimmed.startsWith('fal:') || trimmed.startsWith('fal/');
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
    const textChunks = [];
    const imageUrls = [];

    if (systemInstruction) {
        const sysText =
            typeof systemInstruction === 'string'
                ? systemInstruction
                : Array.isArray(systemInstruction?.parts)
                  ? systemInstruction.parts.map((p) => p?.text || '').join('\n')
                  : '';
        if (sysText.trim()) textChunks.push(sysText.trim());
    }

    const collectPart = (part) => {
        if (!part) return;
        if (typeof part === 'string') {
            if (part.trim()) textChunks.push(part.trim());
            return;
        }
        if (typeof part.text === 'string' && part.text.trim()) {
            textChunks.push(part.text.trim());
            return;
        }
        if (part.inlineData?.data && part.inlineData?.mimeType) {
            imageUrls.push(`data:${part.inlineData.mimeType};base64,${part.inlineData.data}`);
            return;
        }
        if (part.image_url?.url && typeof part.image_url.url === 'string') {
            imageUrls.push(part.image_url.url);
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

    const prompt = textChunks.join('\n\n').slice(0, 19500).trim();
    return { prompt, imageUrls: imageUrls.slice(0, 5) };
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

export async function generateWithFal({ model, contents, config = {} }) {
    const apiKey = (process.env.FAL_KEY || '').trim();
    if (!apiKey) {
        const err = new Error('FAL_KEY is not configured on the server.');
        err.status = 500;
        throw err;
    }

    const endpoint = resolveFalEndpoint(model);
    const { prompt, imageUrls } = extractPromptAndImages(contents, config?.systemInstruction);

    if (!prompt) {
        const err = new Error('A retouch prompt is required for fal.ai.');
        err.status = 400;
        throw err;
    }
    if (imageUrls.length === 0) {
        const err = new Error('At least one input image is required for fal.ai image editing.');
        err.status = 400;
        throw err;
    }

    const payload = {
        prompt,
        image_urls: imageUrls,
        resolution: process.env.FAL_RETOUCH_RESOLUTION || '1K',
        output_format: 'png',
        sync_mode: true,
    };

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 95000);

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

    const firstImage = Array.isArray(data?.images) ? data.images[0] : data?.image;
    const inlineData = await resolveOutputImage(firstImage);
    if (!inlineData) {
        const err = new Error(`fal.ai (${endpoint}) did not return a valid output image.`);
        err.status = 502;
        throw err;
    }

    return {
        text: '',
        model: `fal:${endpoint}`,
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
