import { ImageAsset } from '../../types';
import { getAuthToken } from '../../lib/api';
import { getApiBaseUrl } from '../../lib/capacitor';

export interface ScoredVideoFrame extends ImageAsset {
    timestamp?: number;
    reason?: 'audio_peak' | 'scene_anchor' | 'timeline_anchor' | 'burst_best' | string;
    qualityScore?: number;
    sharpness?: number;
    brightness?: number;
    contrast?: number;
    colorfulness?: number;
    meanLuma?: number;
    isUsable?: boolean;
}

export interface VideoSignalContactSheet {
    base64: string;
    mimeType: string;
    url: string;
    width: number;
    height: number;
    cols: number;
    rows: number;
    frameCount: number;
}

export interface VideoSignalAnalysis {
    duration: number;
    width: number;
    height: number;
    fps?: number;
    hasAudio?: boolean;
    sceneCuts: number[];
    shots: Array<{ index: number; start: number; end: number; duration: number }>;
    silencePeriods: Array<{ start: number; end: number }>;
    peakAudioMoments: Array<{ time: number; rmsDb?: number; intensity: number }>;
    audioStats?: {
        meanRmsDb?: number | null;
        maxRmsDb?: number | null;
        overallVolume?: number;
        speechPresence?: number;
        silenceCount?: number;
    };
    frames: ScoredVideoFrame[];
    thumbnailCandidates: ScoredVideoFrame[];
    contactSheet?: VideoSignalContactSheet | null;
    videoSummaryMd: string;
    processingTimeMs?: number;
}

const MAX_FRAME_WIDTH = 1024;
const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm|mkv|avi|3gp|3g2|mpeg|mpg|ts|mts|m2ts|ogg|ogv|flv|wmv|hevc)$/i;
const NON_VIDEO_EXT_RE = /\.(jpg|jpeg|png|gif|webp|heic|heif|svg|pdf|txt|doc|docx|zip|mp3|wav|m4a)$/i;

/**
 * Fast browser-side pixel quality scorer (Laplacian sharpness + brightness + contrast)
 * matching the server's deterministic frame scoring when running locally in Canvas.
 */
export function scoreCanvasFrameQuality(
    sourceCanvas: HTMLCanvasElement
): { qualityScore: number; sharpness: number; brightness: number; contrast: number; meanLuma: number; isUsable: boolean } {
    try {
        const w = 160;
        const h = 90;
        const probe = document.createElement('canvas');
        probe.width = w;
        probe.height = h;
        const pCtx = probe.getContext('2d', { willReadFrequently: true });
        if (!pCtx) {
            return { qualityScore: 55, sharpness: 0.5, brightness: 0.5, contrast: 0.5, meanLuma: 128, isUsable: true };
        }
        pCtx.drawImage(sourceCanvas, 0, 0, w, h);
        const data = pCtx.getImageData(0, 0, w, h).data;
        const n = w * h;
        const gray = new Float32Array(n);

        let sum = 0;
        let sumSq = 0;
        let satSum = 0;
        for (let i = 0, p = 0; i < n; i++, p += 4) {
            const r = data[p];
            const g = data[p + 1];
            const b = data[p + 2];
            const l = 0.299 * r + 0.587 * g + 0.114 * b;
            gray[i] = l;
            sum += l;
            sumSq += l * l;
            satSum += Math.max(r, g, b) - Math.min(r, g, b);
        }

        const meanLuma = sum / n;
        const stdLuma = Math.sqrt(Math.max(0, sumSq / n - meanLuma * meanLuma));
        const meanSpread = satSum / n;

        const x0 = Math.floor(w * 0.12);
        const x1 = Math.ceil(w * 0.88);
        const y0 = Math.floor(h * 0.1);
        const y1 = Math.ceil(h * 0.88);
        let lapSum = 0;
        let lapSq = 0;
        let lapCount = 0;
        for (let y = Math.max(1, y0); y < Math.min(h - 1, y1); y++) {
            const row = y * w;
            for (let x = Math.max(1, x0); x < Math.min(w - 1, x1); x++) {
                const lap =
                    4 * gray[row + x] -
                    gray[row + x - 1] -
                    gray[row + x + 1] -
                    gray[row - w + x] -
                    gray[row + w + x];
                lapSum += lap;
                lapSq += lap * lap;
                lapCount++;
            }
        }
        const lapMean = lapCount > 0 ? lapSum / lapCount : 0;
        const lapVar = lapCount > 0 ? Math.max(0, lapSq / lapCount - lapMean * lapMean) : 0;

        const sharpnessNorm = Math.max(0, Math.min(1, Math.log1p(lapVar) / Math.log1p(1200)));
        let brightnessNorm = 1;
        if (meanLuma < 24) brightnessNorm = (meanLuma / 24) * 0.25;
        else if (meanLuma < 75) brightnessNorm = 0.25 + ((meanLuma - 24) / 51) * 0.75;
        else if (meanLuma > 235) brightnessNorm = Math.max(0.1, ((255 - meanLuma) / 20) * 0.4);
        else if (meanLuma > 195) brightnessNorm = 1 - ((meanLuma - 195) / 40) * 0.4;

        const contrastNorm = Math.max(0, Math.min(1, stdLuma / 65));
        const colorfulnessNorm = Math.max(0, Math.min(1, meanSpread / 75));
        const rawScore = sharpnessNorm * 45 + brightnessNorm * 25 + contrastNorm * 20 + colorfulnessNorm * 10;
        const isBlackOrFlat = meanLuma < 18 || stdLuma < 10;
        const qualityScore = Math.round(Math.max(1, Math.min(100, isBlackOrFlat ? rawScore * 0.25 : rawScore)));

        return {
            qualityScore,
            sharpness: Math.round(sharpnessNorm * 100) / 100,
            brightness: Math.round((meanLuma / 255) * 100) / 100,
            contrast: Math.round(contrastNorm * 100) / 100,
            meanLuma: Math.round(meanLuma),
            isUsable: !isBlackOrFlat && qualityScore >= 28,
        };
    } catch {
        return { qualityScore: 55, sharpness: 0.5, brightness: 0.5, contrast: 0.5, meanLuma: 128, isUsable: true };
    }
}

/**
 * Call the server's deterministic FFmpeg+Sharp signal analyzer (`/api/video/analyze-signals`).
 * Accepts either a cached `uploadId` (instant, zero re-upload) or a `sourceFile`.
 * Returns `null` cleanly if unauthenticated or unavailable so callers can fall back seamlessly.
 */
export async function analyzeVideoSignalsOnServer(options: {
    uploadId?: string | null;
    sourceFile?: File | Blob | null;
    start?: number;
    end?: number;
    maxFrames?: number;
    mode?: 'full' | 'thumbnail';
    buildContactSheet?: boolean;
}): Promise<VideoSignalAnalysis | null> {
    const token = getAuthToken();
    if (!token) return null;

    const apiBase = getApiBaseUrl();
    const maxFrames = Math.min(16, Math.max(4, options.maxFrames || 12));
    const mode = options.mode === 'thumbnail' ? 'thumbnail' : 'full';
    const buildContactSheet = options.buildContactSheet !== false;

    try {
        let res: Response;
        if (options.uploadId) {
            res = await fetch(`${apiBase}/api/video/analyze-signals`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    uploadId: options.uploadId,
                    start: Math.max(0, options.start || 0),
                    end: options.end && options.end > 0 ? options.end : null,
                    maxFrames,
                    mode,
                    buildContactSheet,
                }),
            });
        } else if (options.sourceFile && options.sourceFile.size > 0) {
            // Avoid streaming gigantic multi-GB files directly from Thumbnail Studio if unnecessary
            if (options.sourceFile.size > 250 * 1024 * 1024) {
                return null;
            }
            const params = new URLSearchParams({
                start: String(Math.max(0, options.start || 0)),
                end: String(Math.max(0, options.end || 0)),
                count: String(maxFrames),
                mode,
                contactSheet: buildContactSheet ? '1' : '0',
            });
            res = await fetch(`${apiBase}/api/video/analyze-signals?${params.toString()}`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/octet-stream',
                },
                body: options.sourceFile,
            });
        } else {
            return null;
        }

        if (!res.ok) return null;
        const data = await res.json();
        if (!data || !Array.isArray(data.frames)) return null;
        return data as VideoSignalAnalysis;
    } catch (err) {
        console.warn('[Video Signals] Server signal analysis unavailable, using fallback:', err);
        return null;
    }
}

/**
 * Mobile-safe video file check.
 * Android Gallery/Files and iOS Safari frequently report an empty MIME type ("")
 * or "application/octet-stream" or generic content names for valid phone videos.
 */
export function isSupportedVideoFile(file: File): boolean {
    if (!file) return false;
    const type = (file.type || '').toLowerCase().trim();
    const name = (file.name || '').trim();
    if (type.startsWith('video/')) return true;
    if (VIDEO_EXT_RE.test(name)) return true;
    if (type.startsWith('image/') || type.startsWith('text/') || type === 'application/pdf') return false;
    if (!NON_VIDEO_EXT_RE.test(name)) return true;
    return false;
}

async function extractFramesViaServerFFmpeg(
    sourceFile: File | Blob,
    startTime: number,
    endTime: number,
    frameCount: number
): Promise<ImageAsset[]> {
    const token = getAuthToken();
    if (!token) {
        throw new Error('Please sign in to process this video format.');
    }
    const params = new URLSearchParams({
        start: String(Math.max(0, startTime || 0)),
        end: String(Math.max(0, endTime || 0)),
        count: String(Math.min(8, Math.max(1, frameCount || 5))),
    });
    const res = await fetch(`${getApiBaseUrl()}/api/video/extract-frames?${params.toString()}`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/octet-stream',
        },
        body: sourceFile,
    });
    if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error || 'Could not extract frames from this video.');
    }
    const data = await res.json();
    if (!Array.isArray(data?.frames) || data.frames.length === 0) {
        throw new Error('Could not extract any frames from this video.');
    }
    return data.frames as ImageAsset[];
}

function extractFramesInBrowser(
    videoUrl: string,
    startTime: number,
    endTime: number,
    frameCount: number
): Promise<ImageAsset[]> {
    return new Promise((resolve, reject) => {
        if (!videoUrl || videoUrl.includes('youtube.com') || videoUrl.includes('youtu.be')) {
            reject(new Error('Please upload a local video file (.mp4, .mov, .webm) to extract frames.'));
            return;
        }

        const video = document.createElement('video');
        video.preload = 'auto';
        video.muted = true;
        video.playsInline = true;
        video.setAttribute('playsinline', 'true');
        video.setAttribute('webkit-playsinline', 'true');
        video.style.position = 'fixed';
        video.style.opacity = '0';
        video.style.width = '1px';
        video.style.height = '1px';
        video.style.pointerEvents = 'none';
        video.style.left = '-9999px';
        document.body.appendChild(video);

        if (!videoUrl.startsWith('blob:') && !videoUrl.startsWith('data:')) {
            video.crossOrigin = 'anonymous';
        }

        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        const frames: ImageAsset[] = [];

        let started = false;
        let framesExtracted = 0;
        let settled = false;
        let effectiveStart = Math.max(0, startTime || 0);
        let effectiveEnd = endTime || 0;
        let interval = 0;

        const cleanup = () => {
            video.onloadedmetadata = null;
            video.onloadeddata = null;
            video.onseeked = null;
            video.onerror = null;
            try {
                video.pause();
                video.removeAttribute('src');
                video.load();
                if (video.parentNode) video.parentNode.removeChild(video);
            } catch {
                // ignore
            }
        };

        const finishOk = () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(frames);
        };

        const finishErr = (msg: string) => {
            if (settled) return;
            settled = true;
            cleanup();
            if (frames.length > 0) {
                resolve(frames);
            } else {
                reject(new Error(msg));
            }
        };

        const captureCurrentFrame = () => {
            if (frames.length >= frameCount || settled) return;
            try {
                context?.drawImage(video, 0, 0, canvas.width, canvas.height);
                const quality = scoreCanvasFrameQuality(canvas);
                const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
                const ts = Math.round((video.currentTime || 0) * 100) / 100;
                frames.push({
                    id: `frame_${Date.now()}_${framesExtracted}`,
                    url: dataUrl,
                    base64: dataUrl.split(',')[1],
                    mimeType: 'image/jpeg',
                    timestamp: ts,
                    qualityScore: quality.qualityScore,
                    sharpness: quality.sharpness,
                    brightness: quality.brightness,
                    contrast: quality.contrast,
                    meanLuma: quality.meanLuma,
                    isUsable: quality.isUsable,
                } as ScoredVideoFrame);
                framesExtracted++;
                seekNext(framesExtracted);
            } catch (err) {
                finishErr(`Error extracting frame: ${err}`);
            }
        };

        const seekNext = (index: number) => {
            if (index >= frameCount || settled) {
                finishOk();
                return;
            }
            const rawTime = effectiveStart + index * interval;
            const maxSeek = Math.max(0, (video.duration || effectiveEnd) - 0.05);
            const seekTime = Math.min(Math.max(0, rawTime), maxSeek);

            if (Math.abs(video.currentTime - seekTime) < 0.02 && video.readyState >= 2) {
                captureCurrentFrame();
            } else {
                try {
                    video.currentTime = seekTime;
                } catch {
                    finishErr('Browser could not seek this mobile video.');
                }
            }
        };

        const beginExtraction = () => {
            if (started || settled) return;
            started = true;

            const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
            effectiveStart = Math.max(0, Math.min(startTime || 0, duration));
            effectiveEnd = endTime && endTime > effectiveStart ? Math.min(endTime, duration) : duration;
            interval = frameCount > 1 ? (effectiveEnd - effectiveStart) / (frameCount - 1) : 0;

            const naturalWidth = video.videoWidth || 1280;
            const naturalHeight = video.videoHeight || 720;
            const scale = naturalWidth > MAX_FRAME_WIDTH ? MAX_FRAME_WIDTH / naturalWidth : 1;
            canvas.width = Math.max(1, Math.round(naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(naturalHeight * scale));

            video.onseeked = captureCurrentFrame;
            // On iOS Safari, nudging currentTime slightly forces first frame decode
            const firstSeek = Math.min(Math.max(0.05, effectiveStart), Math.max(0, duration - 0.05));
            try {
                video.currentTime = firstSeek;
            } catch {
                seekNext(0);
            }
        };

        video.onloadedmetadata = beginExtraction;
        video.onloadeddata = beginExtraction;
        video.onerror = () => {
            finishErr('Browser could not decode this video format.');
        };

        video.src = videoUrl;
        video.load();

        setTimeout(() => {
            if (!settled) {
                finishErr('Browser video decoding timed out.');
            }
        }, 12000);
    });
}

export const extractFramesFromVideo = async (
    videoUrl: string,
    startTime: number,
    endTime: number,
    frameCount: number,
    sourceFile?: File | Blob
): Promise<ScoredVideoFrame[]> => {
    try {
        return (await extractFramesInBrowser(videoUrl, startTime, endTime, frameCount)) as ScoredVideoFrame[];
    } catch (browserErr: any) {
        console.warn('[Frame Extraction] Browser decoder failed, trying server FFmpeg fallback:', browserErr?.message);
        if (sourceFile) {
            return (await extractFramesViaServerFFmpeg(sourceFile, startTime, endTime, frameCount)) as ScoredVideoFrame[];
        }
        throw new Error('Could not decode this video in your mobile browser. Please try again.');
    }
};

/**
 * Smart thumbnail candidate extraction:
 * 1. Tries server-side deterministic signal analysis (scene cuts + audio peaks + micro-burst sharpness).
 * 2. Falls back to browser oversampled burst extraction + Canvas Laplacian sharpness/exposure filtering
 *    so blurry, dark, or transition frames are dropped BEFORE calling Gemini vision.
 */
export const extractSmartThumbnailFrames = async (
    videoUrl: string,
    startTime: number,
    endTime: number,
    targetCount: number = 8,
    sourceFile?: File | Blob | null,
    uploadId?: string | null
): Promise<ScoredVideoFrame[]> => {
    // 1. Prefer server deterministic signal pass when uploadId or reasonable local file is available
    if (uploadId || (sourceFile && sourceFile.size > 0 && sourceFile.size <= 250 * 1024 * 1024)) {
        const signals = await analyzeVideoSignalsOnServer({
            uploadId,
            sourceFile,
            start: startTime,
            end: endTime,
            maxFrames: Math.min(14, Math.max(targetCount, 8)),
            mode: 'thumbnail',
            buildContactSheet: false,
        });
        if (signals && (signals.thumbnailCandidates?.length > 0 || signals.frames?.length > 0)) {
            const combined = [...(signals.thumbnailCandidates || []), ...(signals.frames || [])];
            const deduped: ScoredVideoFrame[] = [];
            const seenTs = new Set<number>();
            for (const f of combined) {
                const key = Math.round((f.timestamp || 0) * 10);
                if (!seenTs.has(key)) {
                    seenTs.add(key);
                    deduped.push(f);
                }
                if (deduped.length >= targetCount) break;
            }
            if (deduped.length > 0) {
                return deduped;
            }
        }
    }

    // 2. Browser oversampling + Canvas sharpness/exposure filtering
    const oversampleCount = Math.min(16, Math.max(targetCount + 4, Math.round(targetCount * 1.75)));
    const allFrames = await extractFramesFromVideo(videoUrl, startTime, endTime, oversampleCount, sourceFile || undefined);
    if (allFrames.length <= targetCount) {
        return allFrames;
    }

    // Group into targetCount buckets across time and keep the sharpest, best-lit frame in each bucket
    // so we preserve full temporal diversity (different people / moments) while killing motion blur!
    const picked: ScoredVideoFrame[] = [];
    const bucketSize = allFrames.length / targetCount;
    for (let b = 0; b < targetCount; b++) {
        const from = Math.floor(b * bucketSize);
        const to = Math.max(from + 1, Math.floor((b + 1) * bucketSize));
        const bucket = allFrames.slice(from, to);
        bucket.sort((x, y) => (y.qualityScore ?? 50) - (x.qualityScore ?? 50));
        if (bucket[0]) {
            picked.push({ ...bucket[0], reason: 'burst_best' });
        }
    }

    // Prefer usable frames if enough exist
    const usable = picked.filter((f) => f.isUsable !== false);
    return usable.length >= Math.min(3, targetCount) ? usable : picked;
};
