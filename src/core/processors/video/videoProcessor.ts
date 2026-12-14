/**
 * Video Processing Service using FFmpeg.wasm
 * 
 * This service handles:
 * - Video clipping/trimming
 * - Format conversion
 * - Aspect ratio conversion (9:16 for shorts, etc.)
 * - Resolution adjustment
 * - Audio extraction and processing
 */

import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import { ClipMetadata } from '../../../types/repurpose';
import { getAuthToken } from '../../../lib/api';
import { getApiBaseUrl } from '../../../lib/capacitor';
import { scoreCanvasFrameQuality } from '../../../shared/utils/video-utils';

const API_BASE = getApiBaseUrl();

// FFmpeg instance (singleton) + cached input file to avoid rewriting 100MB+ per clip
let ffmpegInstance: FFmpeg | null = null;
let isFFmpegLoaded = false;
let cachedInputFile: File | Blob | null = null;
const CACHED_INPUT_NAME = 'input.mp4';

// Server-side native FFmpeg upload cache (uploads once per video, cuts clips in ~1-2s each)
let serverFFmpegAvailable = true;
let serverUploadedFile: File | Blob | null = null;
let serverUploadId: string | null = null;


export async function ensureServerVideoUpload(
    videoFile: File | Blob,
    onUploadProgress?: (percent: number) => void
): Promise<string | null> {
    if (!serverFFmpegAvailable) return null;
    const token = getAuthToken();
    if (!token) return null;
    if (serverUploadedFile === videoFile && serverUploadId) {
        onUploadProgress?.(100);
        return serverUploadId;
    }
    const uploaded = await uploadVideoWithProgress(videoFile, token, onUploadProgress);
    serverUploadId = uploaded.uploadId;
    serverUploadedFile = videoFile;
    return serverUploadId;
}

export function setServerUploadCache(fileMarker: File | Blob, uploadId: string): void {
    serverUploadedFile = fileMarker;
    serverUploadId = uploadId;
    serverFFmpegAvailable = true;
}

export function getCachedServerUploadId(fileMarker?: File | Blob | null): string | null {
    if (!serverUploadId) return null;
    if (fileMarker && serverUploadedFile && serverUploadedFile !== fileMarker) return null;
    return serverUploadId;
}

export async function clearCachedVideoInput(): Promise<void> {
    if (serverUploadId) {
        const idToDelete = serverUploadId;
        serverUploadId = null;
        serverUploadedFile = null;
        const token = getAuthToken();
        if (token) {
            fetch(`${API_BASE}/api/video/upload/${encodeURIComponent(idToDelete)}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${token}` },
            }).catch(() => {});
        }
    }
    if (ffmpegInstance && isFFmpegLoaded && cachedInputFile) {
        try {
            await ffmpegInstance.deleteFile(CACHED_INPUT_NAME);
        } catch {
            // ignore
        }
    }
    cachedInputFile = null;
}

function uploadVideoWithProgress(
    videoFile: File | Blob,
    token: string,
    onUploadProgress?: (percent: number) => void
): Promise<{ uploadId: string; size: number }> {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${API_BASE}/api/video/upload`, true);
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');

        xhr.upload.onprogress = (event) => {
            if (event.lengthComputable && event.total > 0) {
                const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
                onUploadProgress?.(pct);
            }
        };

        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
                try {
                    const parsed = JSON.parse(xhr.responseText);
                    onUploadProgress?.(100);
                    resolve(parsed);
                } catch {
                    reject(new Error('Invalid upload response from server'));
                }
            } else {
                let errMsg = `Video upload failed (${xhr.status})`;
                try {
                    const parsed = JSON.parse(xhr.responseText);
                    if (parsed?.error) errMsg = parsed.error;
                } catch {
                    // ignore
                }
                reject(new Error(errMsg));
            }
        };

        xhr.onerror = () => reject(new Error('Network error while uploading video'));
        xhr.ontimeout = () => reject(new Error('Video upload timed out'));
        xhr.send(videoFile);
    });
}

async function processVideoClipOnServer(
    videoFile: File | Blob,
    startTime: number,
    endTime: number,
    options: {
        aspectRatio?: '9:16' | '16:9' | '1:1' | '4:5';
        fps?: number;
        includeAudio?: boolean;
        includeTransitions?: boolean;
        includeCaptions?: boolean;
        captionStyle?: 'hormozi' | 'green' | 'mrbeast' | 'neon' | 'minimal';
        captionPosition?: 'bottom' | 'middle' | 'top';
        cropMode?: 'center' | 'auto_track' | 'split_podcast' | 'blur_fit' | 'left' | 'right';
        onUploadProgress?: (percent: number) => void;
    }
): Promise<{ blob: Blob; metadata: ClipMetadata } | null> {
    if (!serverFFmpegAvailable) return null;
    const token = getAuthToken();
    if (!token) return null;

    if (serverUploadedFile !== videoFile || !serverUploadId) {
        const uploaded = await uploadVideoWithProgress(videoFile, token, options.onUploadProgress);
        serverUploadId = uploaded.uploadId;
        serverUploadedFile = videoFile;
    }

    const duration = Math.max(1, endTime - startTime);
    const fps = options.fps || 30;
    const clipRes = await fetch(`${API_BASE}/api/video/clip`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            uploadId: serverUploadId,
            startTime,
            endTime,
            aspectRatio: options.aspectRatio || '9:16',
            fps,
            includeAudio: options.includeAudio !== false,
            includeTransitions: options.includeTransitions === true,
            includeCaptions: options.includeCaptions === true,
        captionStyle: options.captionStyle || 'hormozi',
        captionPosition: options.captionPosition || 'bottom',
        cropMode: options.cropMode || 'auto_track',
        }),
    });

    if (clipRes.status === 501) {
        serverFFmpegAvailable = false;
        return null;
    }

    if (!clipRes.ok) {
        const errData = await clipRes.json().catch(() => ({}));
        throw new Error(errData?.error || `Server clip failed (${clipRes.status})`);
    }

    const blob = await clipRes.blob();
    const width = clipRes.headers.get('X-Clip-Width') || '720';
    const height = clipRes.headers.get('X-Clip-Height') || '1280';
    const captionsApplied = clipRes.headers.get('X-Captions-Applied') === 'true';

    const metadata: ClipMetadata = {
        frame_count: Math.ceil(duration * fps),
        fps,
        resolution: `${width}x${height}`,
        file_size: blob.size,
        audio_enabled: options.includeAudio !== false,
        captions_enabled: captionsApplied,
    };

    return { blob, metadata };
}

/**
 * Initialize FFmpeg
 */
async function getFFmpeg(): Promise<FFmpeg> {
    if (ffmpegInstance && isFFmpegLoaded) {
        return ffmpegInstance;
    }

    const candidates = [
        'https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm',
        'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm',
        'https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd',
    ];

    let lastError: unknown = null;
    for (const baseURL of candidates) {
        try {
            const ffmpeg = new FFmpeg();
            await ffmpeg.load({
                coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
                wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
            });
            ffmpegInstance = ffmpeg;
            isFFmpegLoaded = true;
            return ffmpeg;
        } catch (err) {
            console.warn(`FFmpeg load failed from ${baseURL}, trying fallback...`, err);
            lastError = err;
        }
    }

    throw lastError instanceof Error
        ? lastError
        : new Error('Failed to load FFmpeg video processor in browser');
}

/**
 * Process video file: clip, resize, convert format (optimized for speed in WASM)
 */
export async function processVideoClip(
    videoFile: File | Blob,
    startTime: number,
    endTime: number,
    options: {
        outputFormat?: 'mp4' | 'webm';
        aspectRatio?: '9:16' | '16:9' | '1:1' | '4:5';
        resolution?: { width: number; height: number };
        fps?: number;
        includeAudio?: boolean;
        includeTransitions?: boolean;
        includeCaptions?: boolean;
        captionStyle?: 'hormozi' | 'green' | 'mrbeast' | 'neon' | 'minimal';
        captionPosition?: 'bottom' | 'middle' | 'top';
        cropMode?: 'center' | 'auto_track' | 'split_podcast' | 'blur_fit' | 'left' | 'right';
        onUploadProgress?: (percent: number) => void;
    } = {}
): Promise<{ blob: Blob; metadata: ClipMetadata }> {
    // 1. Prefer fast native server-side FFmpeg (works on HTTP & HTTPS, handles large videos cleanly)
    try {
        const serverResult = await processVideoClipOnServer(videoFile, startTime, endTime, options);
        if (serverResult) {
            return serverResult;
        }
    } catch (serverErr: any) {
        console.warn('Server-side FFmpeg failed, attempting browser FFmpeg fallback:', serverErr?.message || serverErr);
    }

    // 2. Fallback to browser FFmpeg.wasm (e.g., local dev without native ffmpeg installed)
    const ffmpeg = await getFFmpeg();
    const inputFileName = CACHED_INPUT_NAME;
    const outputFileName = `output_${Date.now()}.${options.outputFormat || 'mp4'}`;
    
    try {
        // Write input file to FFmpeg filesystem ONLY ONCE per video
        if (cachedInputFile !== videoFile) {
            const videoData = await fetchFile(videoFile);
            await ffmpeg.writeFile(inputFileName, videoData);
            cachedInputFile = videoFile;
        }
        
        const duration = Math.max(1, endTime - startTime);
        
        // Use crisp 720p dimensions in WASM (4x faster encoding than 1080p with sharp mobile playback)
        let outputWidth = 720;
        let outputHeight = 1280;
        
        if (options.aspectRatio === '9:16') {
            outputWidth = 720;
            outputHeight = 1280;
        } else if (options.aspectRatio === '16:9') {
            outputWidth = 1280;
            outputHeight = 720;
        } else if (options.aspectRatio === '1:1') {
            outputWidth = 720;
            outputHeight = 720;
        } else if (options.aspectRatio === '4:5') {
            outputWidth = 720;
            outputHeight = 900;
        }
        
        const fps = options.fps || 30;
        const filterComplex = `[0:v]scale=${outputWidth}:${outputHeight}:force_original_aspect_ratio=increase,crop=${outputWidth}:${outputHeight}[v]`;
        
        // Put -ss BEFORE -i for fast keyframe seeking (10x faster than post-input seeking)
        const args = [
            '-ss', Math.max(0, startTime).toString(),
            '-i', inputFileName,
            '-t', duration.toString(),
            '-filter_complex', filterComplex,
            '-map', '[v]',
            '-c:v', 'libx264',
            '-preset', 'ultrafast',
            '-crf', '24',
            '-r', fps.toString(),
        ];
        
        if (options.includeAudio !== false) {
            args.push('-map', '0:a?', '-c:a', 'aac', '-b:a', '128k');
        }
        
        args.push(
            '-movflags', '+faststart',
            '-pix_fmt', 'yuv420p',
            outputFileName
        );
        
        // Execute FFmpeg
        await ffmpeg.exec(args);
        
        // Read output file
        const outputData = await ffmpeg.readFile(outputFileName);
        const blob = new Blob([outputData], { type: `video/${options.outputFormat || 'mp4'}` });
        
        // Clean up output file only (keep cached inputFileName for subsequent clips)
        await ffmpeg.deleteFile(outputFileName);
        
        // Get metadata
        const metadata: ClipMetadata = {
            frame_count: Math.ceil(duration * fps),
            fps,
            resolution: `${outputWidth}x${outputHeight}`,
            file_size: blob.size,
            audio_enabled: options.includeAudio !== false,
            captions_enabled: false,
        };
        
        return { blob, metadata };
    } catch (error: any) {
        console.error('Error processing video clip:', error);
        throw new Error(`Failed to process video clip: ${error.message}`);
    }
}

/**
 * Get video metadata (duration, resolution, etc.)
 */
export async function getVideoMetadata(videoFile: File | Blob): Promise<{
    duration: number;
    width: number;
    height: number;
    fps: number;
    bitrate: number;
    codec: string;
}> {
    const url = URL.createObjectURL(videoFile);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = url;

    return new Promise((resolve) => {
        let done = false;
        const finish = (meta: { duration: number; width: number; height: number; fps: number; bitrate: number; codec: string }) => {
            if (done) return;
            done = true;
            video.onloadedmetadata = null;
            video.onerror = null;
            URL.revokeObjectURL(url);
            resolve(meta);
        };
        video.onloadedmetadata = () => {
            finish({
                duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 60,
                width: video.videoWidth || 1080,
                height: video.videoHeight || 1920,
                fps: 30,
                bitrate: 0,
                codec: 'h264',
            });
        };
        video.onerror = () => {
            finish({
                duration: 60,
                width: 1080,
                height: 1920,
                fps: 30,
                bitrate: 0,
                codec: 'mobile-hevc',
            });
        };
        video.load();
        setTimeout(() => {
            finish({
                duration: 60,
                width: 1080,
                height: 1920,
                fps: 30,
                bitrate: 0,
                codec: 'mobile-fallback',
            });
        }, 6000);
    });
}

/**
 * Generate thumbnail from video at specific timestamp using native HTML5 video + canvas
 * (instant, ~50ms, works on HTTP/HTTPS with zero FFmpeg.wasm overhead)
 */
export async function generateThumbnail(
    videoFile: File | Blob,
    timestamp: number,
    maxDimension: number = 720,
    _unusedHeight?: number
): Promise<Blob> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(videoFile);
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.style.position = 'fixed';
        video.style.left = '-9999px';
        video.style.top = '-9999px';
        video.style.width = '2px';
        video.style.height = '2px';
        video.style.opacity = '0.001';
        video.style.pointerEvents = 'none';
        document.body.appendChild(video);
        video.src = url;

        let finished = false;
        let candidates: number[] = [];
        let candidateIndex = 0;
        let bestCandidate: { score: number; canvas: HTMLCanvasElement } | null = null;

        const cleanup = () => {
            video.onloadeddata = null;
            video.onseeked = null;
            video.onerror = null;
            video.pause();
            video.removeAttribute('src');
            video.load();
            if (video.parentNode) video.parentNode.removeChild(video);
            URL.revokeObjectURL(url);
        };

        const finishResolve = (blob: Blob) => {
            if (finished) return;
            finished = true;
            window.clearTimeout(timeoutId);
            cleanup();
            resolve(blob);
        };

        const finishReject = (err: Error) => {
            if (finished) return;
            finished = true;
            window.clearTimeout(timeoutId);
            cleanup();
            reject(err);
        };

        const encodeBestAndResolve = () => {
            if (finished) return;
            if (!bestCandidate) {
                finishReject(new Error('Failed to capture any video thumbnail frame'));
                return;
            }
            bestCandidate.canvas.toBlob(
                (blob) => {
                    if (blob) {
                        finishResolve(blob);
                    } else {
                        finishReject(new Error('Failed to encode thumbnail JPEG'));
                    }
                },
                'image/jpeg',
                0.9
            );
        };

        const timeoutId = window.setTimeout(() => {
            if (bestCandidate) {
                encodeBestAndResolve();
            } else {
                finishReject(new Error('Thumbnail generation timed out'));
            }
        }, 15000);

        const seekNext = () => {
            if (finished) return;
            if (candidateIndex >= candidates.length) {
                encodeBestAndResolve();
                return;
            }
            const target = candidates[candidateIndex++];
            try {
                video.currentTime = target;
            } catch {
                encodeBestAndResolve();
            }
        };

        video.onloadeddata = () => {
            if (finished) return;
            const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 10;
            const minSafe = dur > 2.5 ? 1.0 : dur * 0.2;
            const maxSafe = Math.max(minSafe, dur - (dur > 2.5 ? 1.0 : 0.2));
            const clamp = (t: number) => Math.min(maxSafe, Math.max(minSafe, t));
            candidates = [
                clamp(timestamp > 1 ? timestamp : dur * 0.35),
                clamp(dur * 0.22),
                clamp(dur * 0.5),
                clamp(dur * 0.65),
                clamp(dur * 0.78),
            ];
            seekNext();
        };

        video.onseeked = () => {
            if (finished) return;
            requestAnimationFrame(() => {
                if (finished) return;
                try {
                    const vw = video.videoWidth || 720;
                    const vh = video.videoHeight || 1280;
                    const scale = Math.min(1, maxDimension / Math.max(vw, vh));
                    const outW = Math.max(2, Math.round(vw * scale));
                    const outH = Math.max(2, Math.round(vh * scale));

                    const canvas = document.createElement('canvas');
                    canvas.width = outW;
                    canvas.height = outH;
                    const ctx = canvas.getContext('2d', { willReadFrequently: true });
                    if (!ctx) {
                        finishReject(new Error('Canvas 2D context unavailable'));
                        return;
                    }

                    ctx.drawImage(video, 0, 0, outW, outH);
                    const metrics = scoreCanvasFrameQuality(canvas);

                    if (!bestCandidate || metrics.qualityScore > bestCandidate.score) {
                        bestCandidate = { score: metrics.qualityScore, canvas };
                    }

                    // Early-exit once we already hit an exceptionally crisp, bright frame
                    if (metrics.qualityScore >= 82 && candidateIndex >= 2) {
                        encodeBestAndResolve();
                        return;
                    }

                    seekNext();
                } catch (err: any) {
                    if (bestCandidate) {
                        encodeBestAndResolve();
                    } else {
                        finishReject(new Error('Failed to draw video thumbnail: ' + (err?.message || err)));
                    }
                }
            });
        };

        video.onerror = () => {
            finishReject(new Error('Failed to load video for thumbnail'));
        };
    });
}

/**
 * Extract frames from video at specific timestamps
 */
export async function extractFramesAtTimes(
    videoFile: File | Blob,
    timestamps: number[]
): Promise<{ timestamp: number; blob: Blob }[]> {
    const ffmpeg = await getFFmpeg();
    const inputFileName = 'input.mp4';
    
    try {
        const videoData = await fetchFile(videoFile);
        await ffmpeg.writeFile(inputFileName, videoData);
        
        const frames: { timestamp: number; blob: Blob }[] = [];
        
        for (const timestamp of timestamps) {
            const outputFileName = `frame_${timestamp}.jpg`;
            
            await ffmpeg.exec([
                '-i', inputFileName,
                '-ss', timestamp.toString(),
                '-vframes', '1',
                '-q:v', '2', // High quality
                outputFileName
            ]);
            
            const frameData = await ffmpeg.readFile(outputFileName);
            const blob = new Blob([frameData], { type: 'image/jpeg' });
            frames.push({ timestamp, blob });
            
            await ffmpeg.deleteFile(outputFileName);
        }
        
        await ffmpeg.deleteFile(inputFileName);
        
        return frames;
    } catch (error: any) {
        console.error('Error extracting frames:', error);
        throw new Error(`Failed to extract frames: ${error.message}`);
    }
}

/**
 * Convert video URL to File/Blob
 */
export async function videoUrlToBlob(videoUrl: string): Promise<Blob> {
    try {
        const response = await fetch(videoUrl);
        if (!response.ok) {
            throw new Error(`Failed to fetch video: ${response.statusText}`);
        }
        return await response.blob();
    } catch (error: any) {
        console.error('Error converting video URL to blob:', error);
        throw new Error(`Failed to convert video URL to blob: ${error.message}`);
    }
}

