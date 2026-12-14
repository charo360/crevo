/**
 * Deterministic Video Signal Analyzer (inspired by JuneYaooo/rea-video)
 *
 * Measures objective media signals locally with FFmpeg + Sharp BEFORE spending
 * multimodal LLM calls:
 *  1. Scene/shot cut boundaries & pacing
 *  2. Audio energy timeline (1s RMS loudness), peak excitement moments, and silence pauses
 *  3. Per-frame visual quality scoring (Laplacian sharpness, brightness, contrast, saturation)
 *  4. Visual deduplication across candidate thumbnail frames
 *  5. Layered compact VIDEO.md-style summary + labeled storyboard contact sheet
 *  6. Boundary snapping so viral clips start/end cleanly on speech pauses or scene cuts
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { detectFrameFacesSummary } from './faceDetector.js';

const execFileAsync = promisify(execFile);

let sharpMod = null;
let sharpChecked = false;

async function getSharp() {
    if (!sharpChecked) {
        sharpChecked = true;
        try {
            sharpMod = (await import('sharp')).default;
        } catch (err) {
            console.warn('[videoSignals] sharp unavailable, using lightweight fallback:', err?.message || err);
            sharpMod = null;
        }
    }
    return sharpMod;
}

export function formatTimestamp(seconds) {
    const s = Math.max(0, Math.round(Number(seconds) || 0));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) {
        return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }
    return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Probe exact duration, dimensions, fps, and audio presence via ffprobe.
 */
export async function probeVideoMeta(inputPath) {
    const fallback = { duration: 30, width: 1280, height: 720, fps: 30, hasAudio: false };
    try {
        const { stdout } = await execFileAsync(
            'ffprobe',
            [
                '-v', 'error',
                '-show_entries', 'stream=codec_type,width,height,r_frame_rate:format=duration',
                '-of', 'json',
                inputPath,
            ],
            { timeout: 20000, maxBuffer: 2 * 1024 * 1024 }
        );
        const parsed = JSON.parse(stdout || '{}');
        const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
        const vStream = streams.find((s) => s.codec_type === 'video');
        const hasAudio = streams.some((s) => s.codec_type === 'audio');
        const dur = Number(parsed?.format?.duration || 0);
        let fps = 30;
        if (vStream?.r_frame_rate && String(vStream.r_frame_rate).includes('/')) {
            const [num, den] = String(vStream.r_frame_rate).split('/').map(Number);
            if (num > 0 && den > 0) fps = Math.round((num / den) * 100) / 100;
        }
        return {
            duration: Number.isFinite(dur) && dur > 0 ? dur : fallback.duration,
            width: Number(vStream?.width) || fallback.width,
            height: Number(vStream?.height) || fallback.height,
            fps,
            hasAudio,
        };
    } catch {
        return fallback;
    }
}

/**
 * Fast scene cut detection using downscaled frames so even long videos complete quickly.
 */
export async function detectSceneCuts(
    inputPath,
    { start = 0, end = null, duration = 60, threshold = 0.28 } = {}
) {
    const safeStart = Math.max(0, Number(start) || 0);
    const safeEnd = end && end > safeStart ? end : duration;
    const span = Math.max(1, safeEnd - safeStart);

    // Downsample scan rate on longer videos so analysis stays within a few seconds
    const scanFps = span > 600 ? 1 : span > 180 ? 2 : 4;
    const args = ['-hide_banner'];
    if (safeStart > 0.05) {
        args.push('-ss', safeStart.toFixed(3));
    }
    args.push('-i', inputPath);
    if (end && end > safeStart && end < duration - 0.1) {
        args.push('-t', span.toFixed(3));
    }
    args.push(
        '-an',
        '-vf', `fps=${scanFps},scale=256:-2,select='gt(scene,${threshold})',showinfo`,
        '-f', 'null', '-'
    );

    const cuts = [];
    try {
        const { stderr } = await execFileAsync('ffmpeg', args, {
            timeout: 45000,
            maxBuffer: 8 * 1024 * 1024,
        });
        const text = String(stderr || '');
        const regex = /pts_time:\s*([\d.]+)/g;
        let match;
        while ((match = regex.exec(text)) !== null) {
            const t = Math.round((safeStart + Number(match[1])) * 100) / 100;
            if (Number.isFinite(t) && t > safeStart + 0.3 && t < safeEnd - 0.3) {
                if (cuts.length === 0 || t - cuts[cuts.length - 1] >= 0.6) {
                    cuts.push(t);
                }
            }
        }
    } catch {
        // Scene detection is best-effort enrichment
    }

    // Build contiguous shot segments from cuts
    const boundaries = [safeStart, ...cuts, safeEnd];
    const shots = [];
    for (let i = 0; i < boundaries.length - 1; i++) {
        const s = Math.round(boundaries[i] * 100) / 100;
        const e = Math.round(boundaries[i + 1] * 100) / 100;
        const dur = Math.round((e - s) * 100) / 100;
        if (dur >= 0.25) {
            shots.push({
                index: shots.length,
                start: s,
                end: e,
                duration: dur,
            });
        }
    }

    return { cuts, shots };
}

/**
 * Analyze audio track in a single fast audio-only pass:
 * - Natural silence pauses (for clean clip boundary snapping)
 * - 1-second RMS energy curve & top peak audio moments (laughter, emphasis, drops, reactions)
 */
export async function analyzeAudioTimeline(
    inputPath,
    { start = 0, end = null, duration = 60, silenceNoiseDb = -32, minSilenceSec = 0.45 } = {}
) {
    const safeStart = Math.max(0, Number(start) || 0);
    const safeEnd = end && end > safeStart ? end : duration;
    const span = Math.max(1, safeEnd - safeStart);

    const args = ['-hide_banner'];
    if (safeStart > 0.05) {
        args.push('-ss', safeStart.toFixed(3));
    }
    args.push('-i', inputPath);
    if (end && end > safeStart && end < duration - 0.1) {
        args.push('-t', span.toFixed(3));
    }
    args.push(
        '-vn',
        '-af',
        `silencedetect=noise=${silenceNoiseDb}dB:d=${minSilenceSec},aresample=16000,asetnsamples=n=16000,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`,
        '-f', 'null', '-'
    );

    const silencePeriods = [];
    const rmsTimeline = [];

    try {
        const { stdout, stderr } = await execFileAsync('ffmpeg', args, {
            timeout: 45000,
            maxBuffer: 8 * 1024 * 1024,
        });

        // Parse silencedetect from stderr
        const errText = String(stderr || '');
        const silLines = errText.split(/\r?\n/);
        let openStart = null;
        for (const line of silLines) {
            const sMatch = line.match(/silence_start:\s*([\d.]+)/);
            if (sMatch) {
                openStart = safeStart + Number(sMatch[1]);
                continue;
            }
            const eMatch = line.match(/silence_end:\s*([\d.]+)/);
            if (eMatch) {
                const endTs = safeStart + Number(eMatch[1]);
                const durMatch = line.match(/silence_duration:\s*([\d.]+)/);
                const startTs =
                    openStart !== null
                        ? openStart
                        : durMatch
                          ? Math.max(safeStart, endTs - Number(durMatch[1]))
                          : Math.max(safeStart, endTs - minSilenceSec);
                silencePeriods.push({
                    start: Math.round(startTs * 100) / 100,
                    end: Math.round(endTs * 100) / 100,
                });
                openStart = null;
            }
        }
        if (openStart !== null && safeEnd > openStart + 0.2) {
            silencePeriods.push({
                start: Math.round(openStart * 100) / 100,
                end: Math.round(safeEnd * 100) / 100,
            });
        }

        // Parse 1-second RMS levels from stdout (ametadata file=-)
        const outText = String(stdout || '');
        const lines = outText.split(/\r?\n/);
        let currentPts = null;
        for (const line of lines) {
            const ptsMatch = line.match(/pts_time:([\d.]+)/);
            if (ptsMatch) {
                currentPts = safeStart + Number(ptsMatch[1]);
                continue;
            }
            const rmsMatch = line.match(/lavfi\.astats\.Overall\.RMS_level=(-?[\d.]+|-inf)/i);
            if (rmsMatch && currentPts !== null) {
                const rawVal = rmsMatch[1];
                const rmsDb = rawVal === '-inf' ? -80 : Math.max(-80, Math.min(0, Number(rawVal)));
                if (Number.isFinite(rmsDb)) {
                    rmsTimeline.push({
                        time: Math.round((currentPts + 0.5) * 100) / 100,
                        rmsDb: Math.round(rmsDb * 10) / 10,
                    });
                }
            }
        }
    } catch {
        // Video may have no audio track or unsupported codec — gracefully return empty audio signals
    }

    // Compute overall volume stats and top distinct peak moments
    const validRms = rmsTimeline.filter((p) => p.rmsDb > -65);
    const meanRmsDb =
        validRms.length > 0
            ? Math.round((validRms.reduce((sum, p) => sum + p.rmsDb, 0) / validRms.length) * 10) / 10
            : null;
    const maxRmsDb =
        validRms.length > 0 ? Math.max(...validRms.map((p) => p.rmsDb)) : null;

    // Normalize overall volume to 0..1 (where -45dB -> 0, -8dB -> 1)
    const overallVolume =
        meanRmsDb !== null
            ? Math.max(0.05, Math.min(1, Math.round(((meanRmsDb + 45) / 37) * 100) / 100))
            : 0.5;

    const totalSilence = silencePeriods.reduce((sum, s) => sum + Math.max(0, s.end - s.start), 0);
    const speechPresence = Math.max(0.05, Math.min(1, Math.round((1 - totalSilence / span) * 100) / 100));

    // Peak moments: local maxima significantly above mean RMS, separated by at least 3.5s
    const minPeakGap = Math.max(3, Math.min(8, span / 10));
    const sortedByEnergy = [...validRms].sort((a, b) => b.rmsDb - a.rmsDb);
    const peakAudioMoments = [];
    for (const pt of sortedByEnergy) {
        if (peakAudioMoments.length >= 12) break;
        if (meanRmsDb !== null && pt.rmsDb < meanRmsDb - 2) break;
        const tooClose = peakAudioMoments.some((p) => Math.abs(p.time - pt.time) < minPeakGap);
        if (!tooClose) {
            const denom = Math.max(6, (maxRmsDb ?? -10) - Math.max(-55, (meanRmsDb ?? -30) - 10));
            const intensity = Math.max(
                0.35,
                Math.min(1, Math.round(((pt.rmsDb - ((meanRmsDb ?? -30) - 10)) / denom) * 100) / 100)
            );
            peakAudioMoments.push({
                time: Math.min(safeEnd - 0.2, Math.max(safeStart + 0.2, pt.time)),
                rmsDb: pt.rmsDb,
                intensity,
            });
        }
    }
    peakAudioMoments.sort((a, b) => a.time - b.time);

    return {
        silencePeriods,
        peakAudioMoments,
        rmsTimeline,
        audioStats: {
            meanRmsDb,
            maxRmsDb,
            overallVolume,
            speechPresence,
            silenceCount: silencePeriods.length,
        },
    };
}

/**
 * Score a single JPEG buffer for thumbnail/visual quality using Sharp pixel metrics:
 * - Laplacian sharpness variance (catches motion blur / out-of-focus frames)
 * - Mean brightness / luma (penalizes black fades and blown-out white frames)
 * - Luma contrast (standard deviation — penalizes flat/empty frames)
 * - Colorfulness / saturation spread
 * - 32x32 grayscale fingerprint for fast visual deduplication
 */
export async function scoreImageBufferQuality(jpegBuffer) {
    const sharp = await getSharp();
    if (!sharp || !jpegBuffer || jpegBuffer.length === 0) {
        return {
            sharpness: 0.5,
            brightness: 0.5,
            contrast: 0.5,
            colorfulness: 0.5,
            qualityScore: 50,
            isUsable: true,
            fingerprint: null,
        };
    }

    try {
        // 1. Center-weighted 240x135 grayscale grid for sharpness, brightness, contrast
        const w = 240;
        const h = 135;
        const gray = await sharp(jpegBuffer)
            .resize(w, h, { fit: 'fill' })
            .grayscale()
            .raw()
            .toBuffer();

        const n = w * h;
        let sum = 0;
        let sumSq = 0;
        for (let i = 0; i < n; i++) {
            const v = gray[i];
            sum += v;
            sumSq += v * v;
        }
        const meanLuma = sum / n;
        const varianceLuma = Math.max(0, sumSq / n - meanLuma * meanLuma);
        const stdLuma = Math.sqrt(varianceLuma);

        // Laplacian variance (focus/sharpness), slightly emphasizing the center 70% where faces/subjects live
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

        // 2. Small 48x48 RGB grid for colorfulness + 32x32 grayscale fingerprint for dedup
        const rgb = await sharp(jpegBuffer)
            .resize(48, 48, { fit: 'fill' })
            .removeAlpha()
            .raw()
            .toBuffer();

        let satSum = 0;
        const rgbPixels = 48 * 48;
        for (let i = 0; i < rgbPixels * 3; i += 3) {
            const r = rgb[i];
            const g = rgb[i + 1];
            const b = rgb[i + 2];
            const maxC = Math.max(r, g, b);
            const minC = Math.min(r, g, b);
            satSum += maxC - minC;
        }
        const meanSpread = satSum / rgbPixels; // 0..255

        const fpBuf = await sharp(jpegBuffer)
            .resize(32, 32, { fit: 'fill' })
            .grayscale()
            .raw()
            .toBuffer();

        // Normalize each metric to 0..1
        // Laplacian variance on 240x135 images: blurry < 80, decent 150-500, crisp > 700
        const sharpnessNorm = Math.max(0, Math.min(1, Math.log1p(lapVar) / Math.log1p(1400)));
        // Brightness: ideal 75..185; dark < 24 or blown out > 238 penalized heavily
        let brightnessNorm = 1;
        if (meanLuma < 24) {
            brightnessNorm = (meanLuma / 24) * 0.25;
        } else if (meanLuma < 75) {
            brightnessNorm = 0.25 + ((meanLuma - 24) / 51) * 0.75;
        } else if (meanLuma > 235) {
            brightnessNorm = Math.max(0.1, ((255 - meanLuma) / 20) * 0.4);
        } else if (meanLuma > 195) {
            brightnessNorm = 1 - ((meanLuma - 195) / 40) * 0.4;
        }
        // Contrast: stdLuma ideal 40..85
        const contrastNorm = Math.max(0, Math.min(1, stdLuma / 65));
        // Colorfulness: meanSpread ideal 25..95
        const colorfulnessNorm = Math.max(0, Math.min(1, meanSpread / 75));

        const rawScore =
            sharpnessNorm * 45 +
            brightnessNorm * 25 +
            contrastNorm * 20 +
            colorfulnessNorm * 10;

        // Hard penalty for near-black or flat solid-color frames
        const isBlackOrFlat = meanLuma < 18 || stdLuma < 10;
        const qualityScore = Math.round(
            Math.max(1, Math.min(100, isBlackOrFlat ? rawScore * 0.25 : rawScore))
        );

        return {
            sharpness: Math.round(sharpnessNorm * 100) / 100,
            brightness: Math.round((meanLuma / 255) * 100) / 100,
            contrast: Math.round(contrastNorm * 100) / 100,
            colorfulness: Math.round(colorfulnessNorm * 100) / 100,
            laplacianVariance: Math.round(lapVar),
            meanLuma: Math.round(meanLuma),
            qualityScore,
            isUsable: !isBlackOrFlat && qualityScore >= 28,
            fingerprint: fpBuf,
        };
    } catch {
        return {
            sharpness: 0.5,
            brightness: 0.5,
            contrast: 0.5,
            colorfulness: 0.5,
            qualityScore: 50,
            isUsable: true,
            fingerprint: null,
        };
    }
}

/**
 * Compute visual difference between two 32x32 grayscale fingerprints (0 = identical, 1 = completely different).
 */
export function computeVisualDistance(fpA, fpB) {
    if (!fpA || !fpB || fpA.length !== fpB.length) return 1;
    let diff = 0;
    for (let i = 0; i < fpA.length; i++) {
        diff += Math.abs(fpA[i] - fpB[i]);
    }
    return diff / (fpA.length * 255);
}

/**
 * Pick signal-aware candidate timestamps covering:
 * 1. Audio excitement peaks (offset slightly +0.15s to catch the facial reaction)
 * 2. Distinct shots/scenes (midpoint of prominent shots, avoiding cut edges)
 * 3. Evenly spaced coverage anchors so no section of the video is blind
 */
export function selectCandidateTimestamps({
    start = 0,
    end = 60,
    shots = [],
    peakAudioMoments = [],
    targetCount = 16,
    mode = 'full',
}) {
    const safeStart = Math.max(0, Number(start) || 0);
    const safeEnd = Math.max(safeStart + 0.5, Number(end) || 60);
    const span = safeEnd - safeStart;
    const edgePad = Math.min(0.6, span * 0.04);
    const minT = safeStart + edgePad;
    const maxT = Math.max(minT, safeEnd - edgePad);
    const clamp = (t) => Math.round(Math.min(maxT, Math.max(minT, t)) * 100) / 100;

    const candidates = [];
    const minSpacing = Math.max(0.4, (span / Math.max(4, targetCount)) * 0.45);

    const addCandidate = (t, reason, priority) => {
        const ct = clamp(t);
        const existing = candidates.find((c) => Math.abs(c.time - ct) < minSpacing);
        if (existing) {
            if (priority > existing.priority) {
                existing.reason = reason;
                existing.priority = priority;
            }
            return;
        }
        candidates.push({ time: ct, reason, priority });
    };

    // 1. Audio peak moments (highest signal for reactions, hooks, punchlines)
    const maxPeaks = mode === 'thumbnail' ? Math.ceil(targetCount * 0.45) : Math.ceil(targetCount * 0.4);
    const topPeaks = [...peakAudioMoments]
        .sort((a, b) => (b.intensity || 0) - (a.intensity || 0))
        .slice(0, maxPeaks);
    for (const peak of topPeaks) {
        addCandidate(peak.time, 'audio_peak', 3);
    }

    // 2. Distinct shots (pick clean interior points at 35% of shot duration to dodge cut blur/fades)
    const significantShots = [...shots]
        .filter((s) => s.duration >= 1.2)
        .sort((a, b) => b.duration - a.duration)
        .slice(0, Math.ceil(targetCount * 0.6));
    for (const shot of significantShots) {
        const interiorTs = shot.start + Math.min(shot.duration * 0.4, Math.max(0.4, shot.duration * 0.28));
        addCandidate(interiorTs, 'scene_anchor', 2);
    }

    // 3. Fill remaining slots with uniform coverage anchors so the full timeline is visible
    const anchorCount = Math.max(4, targetCount);
    for (let i = 0; i < anchorCount; i++) {
        const t = minT + ((maxT - minT) * (i + 0.5)) / anchorCount;
        addCandidate(t, 'timeline_anchor', 1);
    }

    // Prioritize high-signal points while preserving full temporal spread
    candidates.sort((a, b) => b.priority - a.priority || a.time - b.time);
    const selected = candidates.slice(0, targetCount).sort((a, b) => a.time - b.time);
    return selected;
}

/**
 * Extract one JPEG frame at a timestamp (fast pre-input seek).
 */
async function extractSingleFrameBuffer(inputPath, timestamp, maxWidth = 768, tmpDir) {
    const outPath = path.join(tmpDir, `sig_f_${crypto.randomUUID()}.jpg`);
    try {
        await execFileAsync(
            'ffmpeg',
            [
                '-y',
                '-ss', Math.max(0, Number(timestamp) || 0).toFixed(3),
                '-i', inputPath,
                '-frames:v', '1',
                '-vf', `scale='min(${maxWidth},iw)':-2`,
                '-q:v', '3',
                outPath,
            ],
            { timeout: 20000, maxBuffer: 4 * 1024 * 1024 }
        );
        if (fs.existsSync(outPath)) {
            const buf = fs.readFileSync(outPath);
            if (buf.length > 400) return buf;
        }
        return null;
    } catch {
        return null;
    } finally {
        try {
            if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
        } catch {
            // ignore
        }
    }
}

/**
 * Build a labeled storyboard contact sheet (like rea-video's storyboard.jpg)
 * using Sharp so Gemini can inspect up to 16 signal-selected frames in ONE compact image.
 * Pass `fit: 'fill'` when exact horizontal 0..1 coordinates must be preserved (e.g. face tracking).
 */
export async function buildStoryboardContactSheet(
    frames,
    { cols = 4, tileW = 320, tileH = 180, fit = 'cover', labelMode = 'timestamp' } = {}
) {
    const sharp = await getSharp();
    if (!sharp || !Array.isArray(frames) || frames.length === 0) return null;

    const usable = frames.slice(0, 16);
    const actualCols = Math.min(cols, usable.length);
    const rows = Math.ceil(usable.length / actualCols);
    const sheetW = actualCols * tileW;
    const sheetH = rows * tileH;

    try {
        const composites = [];
        for (let i = 0; i < usable.length; i++) {
            const item = usable[i];
            const col = i % actualCols;
            const row = Math.floor(i / actualCols);
            const left = col * tileW;
            const top = row * tileH;

            const buf = item.buffer || Buffer.from(item.base64, 'base64');
            const resized = await sharp(buf)
                .resize(tileW, tileH, { fit, position: 'centre' })
                .jpeg({ quality: 82 })
                .toBuffer();

            composites.push({ input: resized, left, top });

            // Crisp readable badge: "#1 0:12" (or compact "#1" for face-tracking grids)
            const label =
                labelMode === 'index'
                    ? `#${i + 1}`
                    : `#${i + 1} ${formatTimestamp(item.timestamp)}${item.reason === 'audio_peak' ? ' ★' : ''}`;
            const badgeW = Math.min(tileW - 12, Math.max(labelMode === 'index' ? 46 : 88, label.length * 9 + 18));
            const svgBadge = Buffer.from(
                `<svg width="${badgeW}" height="26" xmlns="http://www.w3.org/2000/svg">` +
                    `<rect x="0" y="0" width="${badgeW}" height="26" rx="6" fill="rgba(10,10,16,0.82)"/>` +
                    `<text x="10" y="18" font-family="DejaVu Sans, Arial, sans-serif" font-size="14" font-weight="700" fill="#ffffff">${label}</text>` +
                `</svg>`
            );
            composites.push({ input: svgBadge, left: left + 6, top: top + 6 });
        }

        const outBuf = await sharp({
            create: {
                width: sheetW,
                height: sheetH,
                channels: 3,
                background: { r: 12, g: 12, b: 18 },
            },
        })
            .composite(composites)
            .jpeg({ quality: 82 })
            .toBuffer();

        const base64 = outBuf.toString('base64');
        return {
            base64,
            mimeType: 'image/jpeg',
            url: `data:image/jpeg;base64,${base64}`,
            width: sheetW,
            height: sheetH,
            cols: actualCols,
            rows,
            frameCount: usable.length,
        };
    } catch (err) {
        console.warn('[videoSignals] contact sheet build failed:', err?.message || err);
        return null;
    }
}

/**
 * Build a compact layered VIDEO.md-style text brief summarizing objective signals
 * so LLMs reason over real timestamps, cut pacing, audio peaks, and pauses.
 */
export function buildVideoSummaryMarkdown({
    duration,
    width,
    height,
    cuts,
    shots,
    silencePeriods,
    peakAudioMoments,
    audioStats,
    scoredFrames,
}) {
    const cutsPerMin = duration > 0 ? Math.round((cuts.length / (duration / 60)) * 10) / 10 : 0;
    const pacingLabel = cutsPerMin >= 18 ? 'fast-cut' : cutsPerMin >= 6 ? 'medium-paced' : 'steady / talking-head';

    const lines = [
        `# VIDEO SIGNAL BRIEF (Deterministic FFmpeg + Sharp Analysis)`,
        `- Duration: ${Math.round(duration * 10) / 10}s (${formatTimestamp(duration)}) | Resolution: ${width}x${height}`,
        `- Visual pacing: ${shots.length} shots, ${cuts.length} scene cuts (~${cutsPerMin} cuts/min, ${pacingLabel})`,
    ];

    if (audioStats?.meanRmsDb !== null && audioStats?.meanRmsDb !== undefined) {
        lines.push(
            `- Audio energy: mean ${audioStats.meanRmsDb} dB, peak ${audioStats.maxRmsDb} dB, speech presence ${Math.round((audioStats.speechPresence || 0) * 100)}%, ${silencePeriods.length} natural pause(s)`
        );
    }

    if (peakAudioMoments.length > 0) {
        const peaksStr = peakAudioMoments
            .slice(0, 10)
            .map((p) => `${formatTimestamp(p.time)} (${p.time}s, ${p.rmsDb}dB)`)
            .join(', ');
        lines.push(`- Peak audio excitement moments (laughter / emphasis / reactions / drops): ${peaksStr}`);
    }

    if (cuts.length > 0) {
        const cutsStr = cuts
            .slice(0, 20)
            .map((c) => `${c}s`)
            .join(', ');
        lines.push(`- Scene cut timestamps: ${cutsStr}${cuts.length > 20 ? ` (+${cuts.length - 20} more)` : ''}`);
    }

    if (silencePeriods.length > 0) {
        const silStr = silencePeriods
            .slice(0, 16)
            .map((s) => `${s.start}s-${s.end}s`)
            .join(', ');
        lines.push(`- Natural speech pause windows (good clip start/end boundaries): ${silStr}`);
    }

    if (scoredFrames.length > 0) {
        lines.push(`- Storyboard frames (sharpness & lighting measured):`);
        scoredFrames.forEach((f, idx) => {
            lines.push(
                `  - #${idx + 1} at ${f.timestamp}s (${formatTimestamp(f.timestamp)}) [${f.reason}] quality=${f.qualityScore}/100 sharp=${Math.round(f.sharpness * 100)}% luma=${f.meanLuma ?? Math.round(f.brightness * 255)}`
            );
        });
    }

    return lines.join('\n');
}

/**
 * Snap an AI-proposed [start, end] clip window to the nearest natural speech pause
 * or scene cut within maxSnapSec so clips never chop mid-word or mid-transition.
 */
export function snapClipBoundaries(
    start,
    end,
    {
        duration = 60,
        sceneCuts = [],
        silencePeriods = [],
        minDuration = 10,
        maxDuration = 60,
        maxSnapSec = 2.5,
    } = {}
) {
    const safeDur = Math.max(5, Number(duration) || 60);
    let snappedStart = Math.max(0, Math.min(safeDur - 3, Number(start) || 0));
    let snappedEnd = Math.max(snappedStart + 3, Math.min(safeDur, Number(end) || snappedStart + 20));
    let startSnapReason = null;
    let endSnapReason = null;

    // Candidate start points: end of a silence pause (right before someone speaks!) or a scene cut
    const startCandidates = [
        ...silencePeriods.map((s) => ({ t: Math.max(0, s.end - 0.12), kind: 'speech_pause', bonus: 0.4 })),
        ...sceneCuts.map((c) => ({ t: c, kind: 'scene_cut', bonus: 0 })),
    ];

    let bestStartScore = Infinity;
    for (const cand of startCandidates) {
        const dist = Math.abs(cand.t - snappedStart);
        if (dist <= maxSnapSec) {
            const effectiveDist = Math.max(0, dist - cand.bonus);
            if (effectiveDist < bestStartScore) {
                bestStartScore = effectiveDist;
                snappedStart = cand.t;
                startSnapReason = cand.kind;
            }
        }
    }

    // Candidate end points: start of a silence pause (right after someone finishes a thought!) or a scene cut
    const endCandidates = [
        ...silencePeriods.map((s) => ({ t: Math.min(safeDur, s.start + 0.15), kind: 'speech_pause', bonus: 0.4 })),
        ...sceneCuts.map((c) => ({ t: c, kind: 'scene_cut', bonus: 0 })),
    ];

    let bestEndScore = Infinity;
    for (const cand of endCandidates) {
        const dist = Math.abs(cand.t - snappedEnd);
        if (dist <= maxSnapSec) {
            const proposedDur = cand.t - snappedStart;
            if (proposedDur >= Math.max(5, minDuration - 2) && proposedDur <= maxDuration + 2) {
                const effectiveDist = Math.max(0, dist - cand.bonus);
                if (effectiveDist < bestEndScore) {
                    bestEndScore = effectiveDist;
                    snappedEnd = cand.t;
                    endSnapReason = cand.kind;
                }
            }
        }
    }

    snappedStart = Math.round(Math.max(0, Math.min(safeDur - 3, snappedStart)) * 100) / 100;
    snappedEnd = Math.round(Math.max(snappedStart + 3, Math.min(safeDur, snappedEnd)) * 100) / 100;

    return {
        start: snappedStart,
        end: snappedEnd,
        duration: Math.round((snappedEnd - snappedStart) * 100) / 100,
        startSnapReason,
        endSnapReason,
    };
}

/**
 * Full deterministic video signal analysis pipeline:
 * - Probes metadata
 * - Runs scene cut detection + audio timeline analysis in parallel
 * - Selects signal-aware timestamps (peaks + distinct scenes + coverage)
 * - Extracts & scores candidate frames (with local micro-burst upgrade for blurry peaks)
 * - Ranks visually distinct sharpest thumbnail hero candidates
 * - Generates a labeled storyboard contact sheet + VIDEO.md brief
 */
export async function analyzeVideoSignals(
    inputPath,
    {
        tmpDir,
        start = 0,
        end = null,
        maxFrames = 12,
        mode = 'full', // 'full' (clips + thumbnails) | 'thumbnail' (extra sharpness & micro-burst focus)
        buildContactSheet = true,
        frameMaxWidth = 768,
    } = {}
) {
    const t0 = Date.now();
    const workDir = tmpDir || path.dirname(inputPath);
    const meta = await probeVideoMeta(inputPath);

    const safeStart = Math.max(0, Math.min(meta.duration - 0.5, Number(start) || 0));
    const safeEnd =
        end && Number(end) > safeStart
            ? Math.min(meta.duration, Number(end))
            : meta.duration;

    // Run visual scene detection & audio timeline analysis in parallel
    const [sceneData, audioData] = await Promise.all([
        detectSceneCuts(inputPath, { start: safeStart, end: safeEnd, duration: meta.duration }),
        meta.hasAudio
            ? analyzeAudioTimeline(inputPath, { start: safeStart, end: safeEnd, duration: meta.duration })
            : Promise.resolve({
                  silencePeriods: [],
                  peakAudioMoments: [],
                  rmsTimeline: [],
                  audioStats: {
                      meanRmsDb: null,
                      maxRmsDb: null,
                      overallVolume: 0.5,
                      speechPresence: 0.5,
                      silenceCount: 0,
                  },
              }),
    ]);

    const clampedMaxFrames = Math.min(16, Math.max(4, Number(maxFrames) || 12));
    const candidates = selectCandidateTimestamps({
        start: safeStart,
        end: safeEnd,
        shots: sceneData.shots,
        peakAudioMoments: audioData.peakAudioMoments,
        targetCount: clampedMaxFrames,
        mode,
    });

    // Extract & score candidate frames (limited concurrency of 4 to avoid CPU thrash)
    const rawFrames = [];
    const batchSize = 4;
    for (let i = 0; i < candidates.length; i += batchSize) {
        const batch = candidates.slice(i, i + batchSize);
        const batchResults = await Promise.all(
            batch.map(async (cand) => {
                let buf = await extractSingleFrameBuffer(inputPath, cand.time, frameMaxWidth, workDir);
                if (!buf) return null;
                let metrics = await scoreImageBufferQuality(buf);
                let chosenTime = cand.time;

                // Micro-burst recovery: if a high-priority or thumbnail frame is blurry/dark,
                // probe ±0.45s nearby to grab a crisp, eyes-open frame instead!
                if ((!metrics.isUsable || (mode === 'thumbnail' && metrics.qualityScore < 62)) && safeEnd - safeStart > 2) {
                    const offsets = [-0.45, 0.45, 0.9];
                    for (const off of offsets) {
                        const probeT = Math.min(safeEnd - 0.15, Math.max(safeStart + 0.15, cand.time + off));
                        const altBuf = await extractSingleFrameBuffer(inputPath, probeT, frameMaxWidth, workDir);
                        if (!altBuf) continue;
                        const altMetrics = await scoreImageBufferQuality(altBuf);
                        if (altMetrics.qualityScore > metrics.qualityScore + 4) {
                            buf = altBuf;
                            metrics = altMetrics;
                            chosenTime = Math.round(probeT * 100) / 100;
                            if (metrics.qualityScore >= 72) break;
                        }
                    }
                }

                const faceInfo = await detectFrameFacesSummary(buf).catch(() => null);
                const faceCount = faceInfo?.boxes?.length || 0;
                const hasFace = Boolean(faceInfo?.hasFace);

                const base64 = buf.toString('base64');
                return {
                    id: `sig_frame_${Date.now()}_${Math.round(chosenTime * 100)}`,
                    timestamp: chosenTime,
                    reason: cand.reason,
                    priority: cand.priority,
                    base64,
                    mimeType: 'image/jpeg',
                    url: `data:image/jpeg;base64,${base64}`,
                    qualityScore: metrics.qualityScore,
                    sharpness: metrics.sharpness,
                    brightness: metrics.brightness,
                    contrast: metrics.contrast,
                    colorfulness: metrics.colorfulness,
                    meanLuma: metrics.meanLuma,
                    isUsable: metrics.isUsable,
                    faceCount,
                    hasFace,
                    _buffer: buf,
                    _fingerprint: metrics.fingerprint,
                };
            })
        );
        for (const r of batchResults) {
            if (r) rawFrames.push(r);
        }
    }

    rawFrames.sort((a, b) => a.timestamp - b.timestamp);

    // Select top visually distinct, sharpest USABLE thumbnail hero candidates (strongly favoring visible faces!)
    const usableForThumb = rawFrames.filter((f) => f.isUsable);
    const thumbPool = usableForThumb.length > 0 ? usableForThumb : rawFrames;
    const rankedForThumb = [...thumbPool].sort((a, b) => {
        const faceBonusA = a.hasFace ? 18 + Math.min(6, (a.faceCount || 1) * 2) : 0;
        const faceBonusB = b.hasFace ? 18 + Math.min(6, (b.faceCount || 1) * 2) : 0;
        const bonusA = (a.reason === 'audio_peak' ? 6 : a.reason === 'scene_anchor' ? 3 : 0) + faceBonusA;
        const bonusB = (b.reason === 'audio_peak' ? 6 : b.reason === 'scene_anchor' ? 3 : 0) + faceBonusB;
        return b.qualityScore + bonusB - (a.qualityScore + bonusA);
    });

    const thumbnailCandidates = [];
    for (const frame of rankedForThumb) {
        if (thumbnailCandidates.length >= 6) break;
        const isDuplicate = thumbnailCandidates.some(
            (picked) => computeVisualDistance(picked._fingerprint, frame._fingerprint) < 0.08
        );
        if (!isDuplicate) {
            thumbnailCandidates.push(frame);
        }
    }
    // Guarantee up to 3 usable candidates even on static talking-head videos
    if (thumbnailCandidates.length < Math.min(3, rankedForThumb.length)) {
        for (const frame of rankedForThumb) {
            if (thumbnailCandidates.length >= Math.min(3, rankedForThumb.length)) break;
            if (!thumbnailCandidates.includes(frame)) {
                thumbnailCandidates.push(frame);
            }
        }
    }

    // Build storyboard contact sheet if requested
    const contactSheet =
        buildContactSheet && rawFrames.length > 0
            ? await buildStoryboardContactSheet(
                  rawFrames.map((f) => ({
                      buffer: f._buffer,
                      timestamp: f.timestamp,
                      reason: f.reason,
                  }))
              )
            : null;

    const stripInternal = ({ _buffer, _fingerprint, ...pub }) => pub;
    const publicFrames = rawFrames.map(stripInternal);
    const publicThumbs = thumbnailCandidates.map(stripInternal);

    const videoSummaryMd = buildVideoSummaryMarkdown({
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        cuts: sceneData.cuts,
        shots: sceneData.shots,
        silencePeriods: audioData.silencePeriods,
        peakAudioMoments: audioData.peakAudioMoments,
        audioStats: audioData.audioStats,
        scoredFrames: publicFrames,
    });

    return {
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        fps: meta.fps,
        hasAudio: meta.hasAudio,
        sceneCuts: sceneData.cuts,
        shots: sceneData.shots,
        silencePeriods: audioData.silencePeriods,
        peakAudioMoments: audioData.peakAudioMoments,
        audioStats: audioData.audioStats,
        frames: publicFrames,
        thumbnailCandidates: publicThumbs,
        contactSheet,
        videoSummaryMd,
        processingTimeMs: Date.now() - t0,
    };
}

/**
 * Pick the sharpest, brightest, highest-contrast poster frame from a rendered clip,
 * with a bonus for visible human face/skin presence so posters show people instead of B-roll.
 */
export async function extractSmartPosterFrame(
    clipPath,
    { duration = 15, maxWidth = 540, tmpDir } = {}
) {
    const workDir = tmpDir || path.dirname(clipPath);
    const safeDur = Math.max(1.5, Number(duration) || 15);
    const pad = Math.min(0.8, safeDur * 0.1);
    const span = Math.max(0.5, safeDur - pad * 2);

    // Sample 5 interior candidate timestamps avoiding fade-in/out edges
    const ratios = [0.22, 0.36, 0.5, 0.65, 0.8];
    const probeTimes = ratios.map((r) => Math.round((pad + span * r) * 100) / 100);

    let best = null;
    const results = await Promise.all(
        probeTimes.map(async (ts) => {
            const buf = await extractSingleFrameBuffer(clipPath, ts, maxWidth, workDir);
            if (!buf) return null;
            const [metrics, neuralFace, localEst] = await Promise.all([
                scoreImageBufferQuality(buf),
                detectFrameFacesSummary(buf).catch(() => null),
                estimateLocalSubjectCenter(buf),
            ]);
            const faceBonus = neuralFace?.hasFace
                ? 20 + Math.min(6, (neuralFace.boxes?.length || 1) * 2)
                : localEst?.hasFaceSignal
                  ? 8
                  : 0;
            return { ts, buf, metrics, combinedScore: metrics.qualityScore + faceBonus };
        })
    );

    for (const r of results) {
        if (!r) continue;
        if (!best || r.combinedScore > best.combinedScore) {
            best = r;
        }
    }

    if (!best) return '';
    return `data:image/jpeg;base64,${best.buf.toString('base64')}`;
}

/**
 * Exact horizontal crop left-edge `x` that places normalized face center `centerNorm` (0..1)
 * dead-center inside a vertical window of width `outputWidth` cut from a frame of width `scaledW`.
 * (Fixes the old `v * panRange` bug that under-panned off-center faces by up to outputWidth/2!)
 */
export function computeExactCropX(centerNorm, scaledW, outputWidth) {
    const panRange = Math.max(0, scaledW - outputWidth);
    if (panRange <= 0) return 0;
    const c = Number.isFinite(Number(centerNorm)) ? Math.max(0, Math.min(1, Number(centerNorm))) : 0.5;
    const desired = c * scaledW - outputWidth / 2;
    return Math.round(Math.max(0, Math.min(panRange, desired)));
}

/**
 * Fast offline fallback subject-center estimator using Sharp (zero API cost):
 * Combines skin-tone likelihood + vertical-edge saliency in the upper 70% of the frame
 * (where human faces/heads appear) to locate the person horizontally if cloud vision is unavailable.
 */
export async function estimateLocalSubjectCenter(jpegBuffer) {
    const sharp = await getSharp();
    if (!sharp || !jpegBuffer) return { faces: [], speaker: 0.5 };
    try {
        const w = 96;
        const h = 54;
        const rgb = await sharp(jpegBuffer)
            .resize(w, h, { fit: 'fill' })
            .removeAlpha()
            .raw()
            .toBuffer();

        const colWeights = new Float64Array(w);
        const yMax = Math.floor(h * 0.72); // Faces live primarily in upper 72%
        let skinPixels = 0;
        for (let y = 2; y < yMax; y++) {
            for (let x = 2; x < w - 2; x++) {
                const idx = (y * w + x) * 3;
                const r = rgb[idx];
                const g = rgb[idx + 1];
                const b = rgb[idx + 2];

                // YCbCr skin-tone likelihood (covers broad skin tones under varied lighting)
                const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
                const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
                const yVal = 0.299 * r + 0.587 * g + 0.114 * b;
                const isSkin = yVal > 45 && yVal < 235 && cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173;
                if (isSkin) skinPixels++;

                // Horizontal edge energy
                const leftIdx = (y * w + (x - 1)) * 3;
                const rightIdx = (y * w + (x + 1)) * 3;
                const edge =
                    Math.abs(rgb[rightIdx] - rgb[leftIdx]) +
                    Math.abs(rgb[rightIdx + 1] - rgb[leftIdx + 1]) +
                    Math.abs(rgb[rightIdx + 2] - rgb[leftIdx + 2]);

                const weight = (isSkin ? 4.0 : 0) + (edge > 36 ? 0.35 : 0);
                colWeights[x] += weight;
            }
        }

        let totalW = 0;
        let weightedX = 0;
        for (let x = 0; x < w; x++) {
            totalW += colWeights[x];
            weightedX += colWeights[x] * ((x + 0.5) / w);
        }
        const skinRatio = skinPixels / Math.max(1, w * yMax);
        const hasFaceSignal = skinRatio >= 0.025 && skinRatio <= 0.65;
        if (totalW <= 1) return { faces: [], speaker: 0.5, hasFaceSignal: false };
        const center = Math.max(0.1, Math.min(0.9, Math.round((weightedX / totalW) * 1000) / 1000));
        return { faces: [center], speaker: center, hasFaceSignal };
    } catch {
        return { faces: [], speaker: 0.5, hasFaceSignal: false };
    }
}

function medianOf(values, fallback = 0.5) {
    const clean = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
    if (clean.length === 0) return fallback;
    const mid = Math.floor(clean.length / 2);
    return clean.length % 2 === 1 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

/**
 * Normalize clip-local shot list: merge tiny flash segments (< minShotSec) and cap count
 * so framing stays clean, intentional, and never creates empty trim segments.
 */
function normalizeClipShots(rawShots, duration, minShotSec = 0.65, maxShots = 10) {
    const safeDur = Math.max(1, Number(duration) || 15);
    if (!Array.isArray(rawShots) || rawShots.length === 0) {
        return [{ start: 0, end: safeDur, duration: safeDur }];
    }

    let shots = rawShots
        .map((s) => ({
            start: Math.max(0, Math.min(safeDur, Number(s.start) || 0)),
            end: Math.max(0, Math.min(safeDur, Number(s.end) || safeDur)),
        }))
        .filter((s) => s.end > s.start + 0.05)
        .sort((a, b) => a.start - b.start);

    if (shots.length === 0) {
        return [{ start: 0, end: safeDur, duration: safeDur }];
    }

    // Ensure full contiguous coverage [0, safeDur]
    shots[0].start = 0;
    shots[shots.length - 1].end = safeDur;
    for (let i = 1; i < shots.length; i++) {
        shots[i].start = shots[i - 1].end;
    }

    // Merge segments shorter than minShotSec into their longer neighbor
    while (shots.length > 1) {
        let shortestIdx = -1;
        let shortestDur = Infinity;
        for (let i = 0; i < shots.length; i++) {
            const d = shots[i].end - shots[i].start;
            if (d < shortestDur) {
                shortestDur = d;
                shortestIdx = i;
            }
        }
        if (shortestDur >= minShotSec && shots.length <= maxShots) break;
        if (shortestIdx === 0) {
            shots[1].start = shots[0].start;
            shots.splice(0, 1);
        } else if (shortestIdx === shots.length - 1) {
            shots[shortestIdx - 1].end = shots[shortestIdx].end;
            shots.splice(shortestIdx, 1);
        } else {
            const prevDur = shots[shortestIdx - 1].end - shots[shortestIdx - 1].start;
            const nextDur = shots[shortestIdx + 1].end - shots[shortestIdx + 1].start;
            if (prevDur >= nextDur) {
                shots[shortestIdx - 1].end = shots[shortestIdx].end;
            } else {
                shots[shortestIdx + 1].start = shots[shortestIdx].start;
            }
            shots.splice(shortestIdx, 1);
        }
    }

    return shots.map((s) => ({
        start: Math.round(s.start * 1000) / 1000,
        end: Math.round(s.end * 1000) / 1000,
        duration: Math.round((s.end - s.start) * 1000) / 1000,
    }));
}

/**
 * Build a smooth intra-shot horizontal pan expression (exact pixel x for crop filter).
 * Uses exact `computeExactCropX` and gentle smoothing without sluggish lag.
 */
function buildSingleShotPanExpression(samples, shotStart, scaledW, outputWidth, localRelative = false) {
    const panRange = Math.max(0, scaledW - outputWidth);
    if (panRange <= 0) return '0';
    if (!samples || samples.length === 0) return String(computeExactCropX(0.5, scaledW, outputWidth));

    // Gentle exponential smoothing within the SAME continuous shot
    const smoothed = [];
    let prev = samples[0].center;
    for (const s of samples) {
        const delta = s.center - prev;
        // Responsive tracking: follow meaningful camera/person movement cleanly
        const alpha = Math.abs(delta) > 0.14 ? 0.78 : 0.55;
        prev = prev + delta * alpha;
        smoothed.push({
            t: Math.max(0, localRelative ? s.t - shotStart : s.t),
            x: computeExactCropX(prev, scaledW, outputWidth),
        });
    }

    if (smoothed.length === 1) {
        return String(smoothed[0].x);
    }

    // Check if all x values are nearly identical (static shot -> constant integer, faster encode!)
    const minX = Math.min(...smoothed.map((p) => p.x));
    const maxX = Math.max(...smoothed.map((p) => p.x));
    if (maxX - minX <= 12) {
        return String(Math.round((minX + maxX) / 2));
    }

    let expr = String(smoothed[smoothed.length - 1].x);
    for (let i = smoothed.length - 1; i >= 1; i--) {
        const x0 = smoothed[i - 1].x;
        const x1 = smoothed[i].x;
        const t0 = smoothed[i - 1].t.toFixed(3);
        const t1 = smoothed[i].t.toFixed(3);
        const dt = Math.max(0.05, smoothed[i].t - smoothed[i - 1].t).toFixed(3);
        const seg = x0 === x1 ? String(x0) : `${x0}+(${x1 - x0})*(t-${t0})/${dt}`;
        expr = `if(lt(t,${t1}),${seg},${expr})`;
    }
    expr = `if(lt(t,${smoothed[0].t.toFixed(3)}),${smoothed[0].x},${expr})`;
    return `max(0,min(${panRange},${expr}))`;
}

/**
 * Build a shot-aware pan expression for the full clip when all shots use `face_crop`.
 * Snaps INSTANTLY at every scene cut timestamp and tracks smoothly within each shot.
 */
export function buildShotAwarePanExpression(shotPlans, scaledW, outputWidth) {
    const panRange = Math.max(0, scaledW - outputWidth);
    if (panRange <= 0) return '0';
    if (!Array.isArray(shotPlans) || shotPlans.length === 0) {
        return String(computeExactCropX(0.5, scaledW, outputWidth));
    }
    if (shotPlans.length === 1) {
        return buildSingleShotPanExpression(shotPlans[0].samples, 0, scaledW, outputWidth, false);
    }

    let expr = buildSingleShotPanExpression(
        shotPlans[shotPlans.length - 1].samples,
        0,
        scaledW,
        outputWidth,
        false
    );
    for (let i = shotPlans.length - 2; i >= 0; i--) {
        const shot = shotPlans[i];
        const shotExpr = buildSingleShotPanExpression(shot.samples, 0, scaledW, outputWidth, false);
        expr = `if(lt(t,${shot.end.toFixed(3)}),${shotExpr},${expr})`;
    }
    return `max(0,min(${panRange},${expr}))`;
}

/**
 * Plan shot-aware face-safe framing for a vertical clip cut from a wider source video.
 *
 * 1. Detects scene cuts inside the clip so framing snaps instantly on cuts.
 * 2. Samples 1-2 frames per shot (up to 16 frames) and builds ONE fill-mapped contact sheet.
 * 3. Calls `visionLocateFn` (FAL/OpenRouter Gemini Vision) to detect ALL face X-positions + active speaker.
 *    Falls back to local Sharp skin/saliency estimator if vision is unavailable.
 * 4. For each shot, picks the framing mode that guarantees NO face is cut off:
 *    - `face_crop`: 1 person or tight group fitting inside the 9:16 window (exact centered crop!)
 *    - `split_2face`: 2 people spread too wide for 9:16 -> automatic top/bottom face-centered split!
 *    - `blur_fit`: 3+ people wide group shot -> full-frame over blurred vertical backdrop!
 */
export async function planShotAwareFaceFraming({
    inputPath,
    start,
    duration,
    dims,
    outputWidth,
    outputHeight,
    tmpDir,
    visionLocateFn,
}) {
    const workDir = tmpDir || path.dirname(inputPath);
    const safeDur = Math.max(1, Number(duration) || 15);
    const scaledW = Math.max(outputWidth, Math.round((dims.width * outputHeight) / dims.height / 2) * 2);
    const panRange = Math.max(0, scaledW - outputWidth);
    const windowFrac = outputWidth / Math.max(1, scaledW); // ~0.316 for 16:9 -> 9:16

    // If source is already vertical / square enough that panRange is negligible, no horizontal panning needed
    if (panRange <= 16) {
        return {
            scaledW,
            panRange,
            windowFrac,
            shotsPlan: [{ start: 0, end: safeDur, duration: safeDur, mode: 'face_crop', samples: [{ t: safeDur / 2, center: 0.5 }] }],
            usedVision: false,
            sampleCount: 0,
        };
    }

    // 1. Detect scene cuts inside this clip window (0.18 catches subtle studio camera-angle cuts)
    const cutData = await detectSceneCuts(inputPath, {
        start,
        end: start + safeDur,
        duration: start + safeDur,
        threshold: 0.18,
    });
    const localShotsRaw = (cutData.shots || []).map((s) => ({
        start: Math.max(0, s.start - start),
        end: Math.min(safeDur, s.end - start),
    }));
    const shots = normalizeClipShots(localShotsRaw, safeDur, 0.65, 10);

    // 2. Allocate dense sample timestamps across all shots (up to 24 frames @ ~1.25s spacing!).
    // Because local UltraFace ONNX runs in ~25ms/frame offline, dense sampling is sub-second & free!
    const MAX_TRACK_SAMPLES = 24;
    const targetTotalSamples = Math.min(
        MAX_TRACK_SAMPLES,
        Math.max(shots.length * 2, Math.min(MAX_TRACK_SAMPLES, Math.max(8, Math.round(safeDur / 1.25))))
    );

    const samplePlan = [];
    const perShotCount = shots.map((s) => (s.duration >= 2.0 ? 2 : 1));
    let allocated = perShotCount.reduce((a, b) => a + b, 0);
    while (allocated < targetTotalSamples) {
        let bestIdx = 0;
        let bestDensity = -1;
        for (let si = 0; si < shots.length; si++) {
            const secPerSample = shots[si].duration / perShotCount[si];
            if (secPerSample > bestDensity) {
                bestDensity = secPerSample;
                bestIdx = si;
            }
        }
        if (bestDensity < 0.9) break;
        perShotCount[bestIdx]++;
        allocated++;
    }

    for (let si = 0; si < shots.length; si++) {
        const shot = shots[si];
        const countInShot = perShotCount[si];
        for (let k = 0; k < countInShot; k++) {
            const frac = countInShot === 1 ? 0.5 : (k + 0.5) / countInShot;
            const localT = Math.min(shot.end - 0.08, Math.max(shot.start + 0.08, shot.start + shot.duration * frac));
            samplePlan.push({ shotIndex: si, localT, absT: start + localT });
        }
    }

    let chosenSamples = samplePlan;
    if (samplePlan.length > MAX_TRACK_SAMPLES) {
        const step = samplePlan.length / MAX_TRACK_SAMPLES;
        chosenSamples = [];
        for (let j = 0; j < MAX_TRACK_SAMPLES; j++) {
            chosenSamples.push(samplePlan[Math.min(samplePlan.length - 1, Math.floor(j * step))]);
        }
    }

    // 3. Extract frames in parallel batches of 4
    const extracted = [];
    for (let i = 0; i < chosenSamples.length; i += 4) {
        const batch = chosenSamples.slice(i, i + 4);
        const resBatch = await Promise.all(
            batch.map(async (sp) => {
                const buf = await extractSingleFrameBuffer(inputPath, sp.absT, 480, workDir);
                return buf ? { ...sp, buffer: buf } : null;
            })
        );
        for (const r of resBatch) {
            if (r) extracted.push(r);
        }
    }

    if (extracted.length === 0) {
        return {
            scaledW,
            panRange,
            windowFrac,
            shotsPlan: shots.map((s) => ({ ...s, mode: 'face_crop', samples: [{ t: (s.start + s.end) / 2, center: 0.5 }] })),
            detector: 'fallback',
            usedVision: false,
            sampleCount: 0,
        };
    }

    // 4. TIER 1 (PERMANENT PRIMARY): 100% offline local neural face detection (UltraFace ONNX WASM)
    // Zero API calls, zero rate limits, zero model deprecation, exact [x1, y1, x2, y2] face boxes!
    let located = null;
    let detector = 'local_neural';
    let usedVision = false;

    const neuralResults = [];
    let neuralAvailable = true;
    let neuralFaceFrames = 0;
    for (const e of extracted) {
        const res = await detectFrameFacesSummary(e.buffer).catch(() => null);
        if (res === null) {
            neuralAvailable = false;
            break;
        }
        if (res.hasFace) neuralFaceFrames++;
        neuralResults.push(res);
    }

    if (neuralAvailable && neuralFaceFrames > 0) {
        // Fill any brief 0-face frames (e.g. a person momentarily turns away) from nearest neighbor in the same shot
        located = neuralResults.map((r, idx) => {
            if (r.hasFace) return r;
            const shotIdx = extracted[idx].shotIndex;
            for (let dist = 1; dist <= 4; dist++) {
                const prev = idx - dist >= 0 && extracted[idx - dist].shotIndex === shotIdx ? neuralResults[idx - dist] : null;
                if (prev?.hasFace) return prev;
                const next = idx + dist < neuralResults.length && extracted[idx + dist].shotIndex === shotIdx ? neuralResults[idx + dist] : null;
                if (next?.hasFace) return next;
            }
            return r;
        });
    } else if (typeof visionLocateFn === 'function') {
        // 5. TIER 2 (FALLBACK ONLY IF 0 NEURAL FACES FOUND, e.g. cartoon/avatar/stylized content):
        // Downsample to <= 9 tiles for a crisp 3x3 contact sheet vision call
        const visionSubset = [];
        const vCount = Math.min(9, extracted.length);
        for (let j = 0; j < vCount; j++) {
            visionSubset.push(extracted[Math.min(extracted.length - 1, Math.floor((j * extracted.length) / vCount))]);
        }
        const gridCols = visionSubset.length <= 4 ? 2 : 3;
        const sheet = await buildStoryboardContactSheet(
            visionSubset.map((e) => ({ buffer: e.buffer, timestamp: e.localT })),
            { cols: gridCols, tileW: 360, tileH: 202, fit: 'fill', labelMode: 'index' }
        );
        if (sheet?.base64) {
            try {
                const visionResult = await visionLocateFn(sheet, visionSubset.length);
                if (Array.isArray(visionResult) && visionResult.length > 0) {
                    // Map visionSubset detections back to every extracted frame by nearest timestamp
                    located = extracted.map((e) => {
                        let bestIdx = 0;
                        let bestDt = Infinity;
                        for (let j = 0; j < visionSubset.length; j++) {
                            const dt = Math.abs(visionSubset[j].localT - e.localT);
                            if (dt < bestDt) {
                                bestDt = dt;
                                bestIdx = j;
                            }
                        }
                        return visionResult[bestIdx] || visionResult[visionResult.length - 1];
                    });
                    detector = 'cloud_vision';
                    usedVision = true;
                }
            } catch (err) {
                console.warn('[SmartFrame] vision fallback failed:', err?.message || err);
            }
        }
    }

    // 6. TIER 3 (FINAL OFFLINE FALLBACK): Sharp skin-tone + edge saliency
    if (!located || located.length === 0) {
        located = await Promise.all(extracted.map((e) => estimateLocalSubjectCenter(e.buffer)));
        detector = 'local_saliency';
    }

    // Normalize per-sample detections (preserving exact [x1, x2] neural face bounding boxes when available!)
    const perSample = extracted.map((e, idx) => {
        const det = located[idx] || located[located.length - 1] || { faces: [], boxes: [], speaker: 0.5 };
        const boxes = Array.isArray(det.boxes) ? det.boxes : [];
        const faces =
            boxes.length > 0
                ? boxes.map((b) => b.cx).sort((a, b) => a - b)
                : Array.isArray(det.faces)
                  ? det.faces
                        .map(Number)
                        .filter((n) => Number.isFinite(n) && n >= 0 && n <= 1)
                        .sort((a, b) => a - b)
                  : [];
        const rawSpeaker = Number(det.speaker);
        const speaker = Number.isFinite(rawSpeaker)
            ? Math.max(0, Math.min(1, rawSpeaker))
            : faces.length > 0
              ? faces[Math.floor(faces.length / 2)]
              : 0.5;
        return {
            shotIndex: e.shotIndex,
            localT: e.localT,
            boxes,
            faces,
            speaker,
        };
    });

    // 7. Decide optimal face-safe layout per shot using exact face bounding-box span!
    const fitCenterThreshold = windowFrac * 0.62;
    const headEdgePad = 0.045; // Extra margin around ears/hair so heads never touch the crop edge

    const classifySampleKind = (smp) => {
        if (smp.faces.length >= 2) {
            if (smp.boxes.length >= 2) {
                const minEdge = Math.max(0, Math.min(...smp.boxes.map((b) => b.x1)) - headEdgePad);
                const maxEdge = Math.min(1, Math.max(...smp.boxes.map((b) => b.x2)) + headEdgePad);
                if (maxEdge - minEdge > windowFrac * 0.94) {
                    return smp.boxes.length === 2 ? 'split_2face' : 'blur_fit';
                }
                return 'face_crop';
            }
            const spread = smp.faces[smp.faces.length - 1] - smp.faces[0];
            if (spread > fitCenterThreshold) {
                return smp.faces.length === 2 ? 'split_2face' : 'blur_fit';
            }
        }
        return 'face_crop';
    };

    // Sub-split any continuous shot if face layout flips (1-person <-> 2-wide-people)
    // or speaker X jumps abruptly >= 0.30 across adjacent samples
    const expandedShots = [];
    for (let si = 0; si < shots.length; si++) {
        const shot = shots[si];
        const sSamples = perSample.filter((p) => p.shotIndex === si);
        if (sSamples.length <= 1) {
            expandedShots.push({ start: shot.start, end: shot.end, samples: sSamples });
            continue;
        }
        let segStart = shot.start;
        let segSamples = [sSamples[0]];
        for (let j = 1; j < sSamples.length; j++) {
            const prev = sSamples[j - 1];
            const cur = sSamples[j];
            const prevKind = classifySampleKind(prev);
            const curKind = classifySampleKind(cur);
            const bigJump =
                prevKind === 'face_crop' &&
                curKind === 'face_crop' &&
                Math.abs(cur.speaker - prev.speaker) >= 0.30;
            if (prevKind !== curKind || bigJump) {
                const splitT = Math.round(((prev.localT + cur.localT) / 2) * 1000) / 1000;
                expandedShots.push({ start: segStart, end: splitT, samples: segSamples });
                segStart = splitT;
                segSamples = [cur];
            } else {
                segSamples.push(cur);
            }
        }
        expandedShots.push({ start: segStart, end: shot.end, samples: segSamples });
    }

    const shotsPlan = expandedShots.map((shot) => {
        const sSamples = shot.samples;
        const shotDuration = Math.round((shot.end - shot.start) * 1000) / 1000;
        if (sSamples.length === 0) {
            return {
                start: shot.start,
                end: shot.end,
                duration: shotDuration,
                mode: 'face_crop',
                samples: [{ t: (shot.start + shot.end) / 2, center: 0.5 }],
            };
        }

        const wide2FaceSamples = [];
        const wide3PlusSamples = [];
        for (const smp of sSamples) {
            const kind = classifySampleKind(smp);
            if (kind === 'split_2face') wide2FaceSamples.push(smp.faces);
            else if (kind === 'blur_fit') wide3PlusSamples.push(smp.faces);
        }

        if (wide3PlusSamples.length >= Math.ceil(sSamples.length * 0.5)) {
            return {
                start: shot.start,
                end: shot.end,
                duration: shotDuration,
                mode: 'blur_fit',
                samples: sSamples.map((p) => ({ t: p.localT, center: p.speaker })),
            };
        }

        if (wide2FaceSamples.length >= Math.ceil(sSamples.length * 0.5)) {
            const leftFaceX = medianOf(wide2FaceSamples.map((f) => f[0]), 0.25);
            const rightFaceX = medianOf(wide2FaceSamples.map((f) => f[f.length - 1]), 0.75);
            return {
                start: shot.start,
                end: shot.end,
                duration: shotDuration,
                mode: 'split_2face',
                leftFaceX,
                rightFaceX,
                samples: sSamples.map((p) => ({ t: p.localT, center: p.speaker })),
            };
        }

        const cropSamples = sSamples.map((p) => {
            let targetCenter = p.speaker;
            if (p.boxes.length >= 2) {
                const minX1 = Math.min(...p.boxes.map((b) => b.x1));
                const maxX2 = Math.max(...p.boxes.map((b) => b.x2));
                if (maxX2 - minX1 + headEdgePad * 2 <= windowFrac * 0.94) {
                    targetCenter = (minX1 + maxX2) / 2;
                }
            } else if (p.faces.length >= 2) {
                const minF = p.faces[0];
                const maxF = p.faces[p.faces.length - 1];
                if (maxF - minF <= fitCenterThreshold) {
                    targetCenter = (minF + maxF) / 2;
                }
            } else if (p.faces.length === 1) {
                targetCenter = p.faces[0];
            }
            return { t: p.localT, center: targetCenter };
        });

        return {
            start: shot.start,
            end: shot.end,
            duration: shotDuration,
            mode: 'face_crop',
            samples: cropSamples,
        };
    });

    // Anti-flicker hysteresis: if a single-sample synthetic island (< 2.5s)
    // is sandwiched between two matching `split_2face` shots, absorb it cleanly.
    const stabilizedPlan = shotsPlan.map((s) => ({ ...s }));
    for (let i = 1; i < stabilizedPlan.length - 1; i++) {
        const prev = stabilizedPlan[i - 1];
        const cur = stabilizedPlan[i];
        const next = stabilizedPlan[i + 1];
        if (
            cur.mode === 'face_crop' &&
            cur.duration < 2.5 &&
            cur.samples.length <= 2 &&
            prev.mode === 'split_2face' &&
            next.mode === 'split_2face' &&
            Math.abs((prev.leftFaceX ?? 0.25) - (next.leftFaceX ?? 0.25)) < 0.14 &&
            Math.abs((prev.rightFaceX ?? 0.75) - (next.rightFaceX ?? 0.75)) < 0.14
        ) {
            cur.mode = 'split_2face';
            cur.leftFaceX = ((prev.leftFaceX ?? 0.25) + (next.leftFaceX ?? 0.25)) / 2;
            cur.rightFaceX = ((prev.rightFaceX ?? 0.75) + (next.rightFaceX ?? 0.75)) / 2;
        }
    }

    // Merge consecutive identical `split_2face` or `blur_fit` shots to keep the FFmpeg filtergraph minimal
    const mergedPlan = [];
    for (const sp of stabilizedPlan) {
        const prev = mergedPlan[mergedPlan.length - 1];
        if (
            prev &&
            prev.mode === sp.mode &&
            (sp.mode === 'blur_fit' ||
                (sp.mode === 'split_2face' &&
                    Math.abs((prev.leftFaceX ?? 0.25) - (sp.leftFaceX ?? 0.25)) < 0.08 &&
                    Math.abs((prev.rightFaceX ?? 0.75) - (sp.rightFaceX ?? 0.75)) < 0.08))
        ) {
            prev.end = sp.end;
            prev.duration = Math.round((prev.end - prev.start) * 1000) / 1000;
            prev.samples = [...prev.samples, ...sp.samples];
        } else {
            mergedPlan.push({ ...sp });
        }
    }

    return {
        scaledW,
        panRange,
        windowFrac,
        shotsPlan: mergedPlan,
        hasMultiFaceLayout: mergedPlan.some((s) => s.mode === 'split_2face' || s.mode === 'blur_fit'),
        detector,
        usedVision,
        sampleCount: extracted.length,
    };
}

/**
 * Fast local face-center finder for manual `split_podcast` mode (~90ms total, offline):
 * Samples 3 frames across the clip to find the actual left & right speaker face centers
 * instead of assuming fixed 0.25 and 0.75!
 */
export async function detectSplitPodcastCenters(inputPath, start, duration, tmpDir) {
    const workDir = tmpDir || path.dirname(inputPath);
    const safeDur = Math.max(1, Number(duration) || 15);
    const times = [start + safeDur * 0.22, start + safeDur * 0.5, start + safeDur * 0.78];
    const leftXs = [];
    const rightXs = [];

    for (const t of times) {
        const buf = await extractSingleFrameBuffer(inputPath, t, 480, workDir);
        if (!buf) continue;
        const det = await detectFrameFacesSummary(buf).catch(() => null);
        if (det?.boxes?.length >= 2) {
            leftXs.push(det.boxes[0].cx);
            rightXs.push(det.boxes[det.boxes.length - 1].cx);
        } else if (det?.boxes?.length === 1) {
            const cx = det.boxes[0].cx;
            if (cx < 0.5) leftXs.push(cx);
            else rightXs.push(cx);
        }
    }

    return {
        leftFaceX: leftXs.length > 0 ? medianOf(leftXs, 0.25) : 0.25,
        rightFaceX: rightXs.length > 0 ? medianOf(rightXs, 0.75) : 0.75,
    };
}

/**
 * Build FFmpeg filter parts for a shot-aware face-safe reframing plan.
 * - All `face_crop` -> single continuous scale + shot-snapping crop expression (zero trim/concat overhead!)
 * - Mixed layouts (`face_crop` + `split_2face` + `blur_fit`) -> clean per-shot trim + exact framing + concat!
 */
export function buildSmartReframeFilterParts({
    plan,
    dims,
    outputWidth,
    outputHeight,
    tail = '',
    finalLabel = '[v]',
}) {
    const shotsPlan = plan?.shotsPlan || [];
    const scaledW = plan?.scaledW || Math.max(outputWidth, Math.round((dims.width * outputHeight) / dims.height / 2) * 2);

    const allFaceCrop = shotsPlan.length > 0 && shotsPlan.every((s) => s.mode === 'face_crop');
    if (allFaceCrop) {
        const panExpr = buildShotAwarePanExpression(shotsPlan, scaledW, outputWidth);
        return [
            `[0:v]scale=${scaledW}:${outputHeight}:flags=lanczos,crop=${outputWidth}:${outputHeight}:x='${panExpr}':y=0${tail}${finalLabel}`,
        ];
    }

    // Mixed or multi-face split / blur_fit shots: render each shot with its exact face-safe layout & concat
    const k = shotsPlan.length;
    const halfH = Math.floor(outputHeight / 2);
    const halfScaledW = Math.max(outputWidth, Math.round((dims.width * halfH) / dims.height / 2) * 2);

    const parts = [];
    if (k > 1) {
        const splitOut = shotsPlan.map((_, i) => `[raw${i}]`).join('');
        parts.push(`[0:v]split=${k}${splitOut}`);
    }

    const segLabels = [];
    for (let i = 0; i < k; i++) {
        const shot = shotsPlan[i];
        const inLabel = k > 1 ? `[raw${i}]` : '[0:v]';
        const trimChain =
            k > 1
                ? `trim=start=${shot.start.toFixed(3)}:end=${shot.end.toFixed(3)},setpts=PTS-STARTPTS`
                : 'setpts=PTS-STARTPTS';
        const outLabel = k > 1 ? `[seg${i}]` : null;
        const suffix = outLabel ? outLabel : `${tail}${finalLabel}`;

        if (shot.mode === 'split_2face') {
            const topX = computeExactCropX(shot.leftFaceX ?? 0.25, halfScaledW, outputWidth);
            const botX = computeExactCropX(shot.rightFaceX ?? 0.75, halfScaledW, outputWidth);
            parts.push(`${inLabel}${trimChain},split=2[sp_t${i}][sp_b${i}]`);
            parts.push(`[sp_t${i}]scale=${halfScaledW}:${halfH}:flags=lanczos,crop=${outputWidth}:${halfH}:${topX}:0[top${i}]`);
            parts.push(`[sp_b${i}]scale=${halfScaledW}:${halfH}:flags=lanczos,crop=${outputWidth}:${halfH}:${botX}:0[bot${i}]`);
            parts.push(
                `[top${i}][bot${i}]vstack=inputs=2,drawbox=x=0:y=${halfH - 2}:w=${outputWidth}:h=4:color=black@0.85:t=fill,setsar=1${suffix}`
            );
        } else if (shot.mode === 'blur_fit') {
            parts.push(`${inLabel}${trimChain},split=2[bf_bg${i}][bf_fg${i}]`);
            parts.push(
                `[bf_bg${i}]scale=${outputWidth}:${outputHeight}:force_original_aspect_ratio=increase:flags=lanczos,crop=${outputWidth}:${outputHeight},boxblur=26:5,eq=brightness=-0.12[bfbg${i}]`
            );
            parts.push(
                `[bf_fg${i}]scale=${outputWidth}:${outputHeight}:force_original_aspect_ratio=decrease:flags=lanczos[bffg${i}]`
            );
            parts.push(`[bfbg${i}][bffg${i}]overlay=(W-w)/2:(H-h)/2,setsar=1${suffix}`);
        } else {
            const localPan = buildSingleShotPanExpression(shot.samples, shot.start, scaledW, outputWidth, true);
            parts.push(
                `${inLabel}${trimChain},scale=${scaledW}:${outputHeight}:flags=lanczos,crop=${outputWidth}:${outputHeight}:x='${localPan}':y=0,setsar=1${suffix}`
            );
        }

        if (outLabel) segLabels.push(outLabel);
    }

    if (k > 1) {
        parts.push(`${segLabels.join('')}concat=n=${k}:v=1:a=0${tail}${finalLabel}`);
    }

    return parts;
}

