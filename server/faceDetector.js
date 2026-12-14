/**
 * Permanent Local Neural Face Detector (UltraFace RFB-320 ONNX via onnxruntime-web WASM)
 *
 * - 100% offline, zero API calls, zero API keys, zero rate limits, zero model deprecation.
 * - Pure WebAssembly runtime: runs identically on Windows, macOS, Linux, and Alpine Docker.
 * - Detects exact normalized [x1, y1, x2, y2] face bounding boxes in ~15-30ms per frame.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MODEL_PATH = path.join(__dirname, 'models', 'ultraface-rfb-320.onnx');
const INPUT_W = 320;
const INPUT_H = 240;

let ortMod = null;
let sharpMod = null;
let sessionPromise = null;
let unavailableReason = null;

async function getSharp() {
    if (!sharpMod) {
        sharpMod = (await import('sharp')).default;
    }
    return sharpMod;
}

async function getSession() {
    if (unavailableReason) return null;
    if (sessionPromise) return sessionPromise;

    sessionPromise = (async () => {
        try {
            if (!fs.existsSync(MODEL_PATH)) {
                unavailableReason = `Missing ONNX model at ${MODEL_PATH}`;
                console.warn('[FaceDetector]', unavailableReason);
                return null;
            }
            ortMod = await import('onnxruntime-web');
            // Single-threaded WASM avoids SharedArrayBuffer / worker issues across Windows & Alpine containers
            if (ortMod?.env?.wasm) {
                ortMod.env.wasm.numThreads = 1;
                ortMod.env.wasm.proxy = false;
            }
            const modelBytes = fs.readFileSync(MODEL_PATH);
            const session = await ortMod.InferenceSession.create(modelBytes, {
                executionProviders: ['wasm'],
                logSeverityLevel: 3,
            });
            return session;
        } catch (err) {
            unavailableReason = err?.message || String(err);
            console.warn('[FaceDetector] Local ONNX face detector unavailable:', unavailableReason);
            return null;
        }
    })();

    return sessionPromise;
}

function computeIoU(a, b) {
    const x1 = Math.max(a.x1, b.x1);
    const y1 = Math.max(a.y1, b.y1);
    const x2 = Math.min(a.x2, b.x2);
    const y2 = Math.min(a.y2, b.y2);
    const interW = Math.max(0, x2 - x1);
    const interH = Math.max(0, y2 - y1);
    const inter = interW * interH;
    if (inter <= 0) return 0;
    const union = a.area + b.area - inter;
    return union > 0 ? inter / union : 0;
}

function nonMaxSuppression(candidates, iouThreshold = 0.35, maxFaces = 8) {
    const sorted = [...candidates].sort((a, b) => b.score - a.score);
    const kept = [];
    for (const cand of sorted) {
        if (kept.length >= maxFaces) break;
        const overlaps = kept.some((k) => computeIoU(k, cand) > iouThreshold);
        if (!overlaps) kept.push(cand);
    }
    return kept;
}

export async function isLocalFaceDetectorReady() {
    const s = await getSession();
    return Boolean(s);
}

/**
 * Detect all human faces in a JPEG/PNG image buffer.
 * Returns normalized bounding boxes sorted left-to-right (`cx` ascending).
 */
export async function detectFacesInBuffer(
    imageBuffer,
    { scoreThreshold = 0.62, iouThreshold = 0.35, minFaceWidth = 0.025, minFaceHeight = 0.035, maxFaces = 8 } = {}
) {
    if (!imageBuffer || imageBuffer.length === 0) return [];
    const session = await getSession();
    if (!session || !ortMod) return null; // null signals detector unavailable (distinct from 0 faces found)

    try {
        const sharp = await getSharp();
        // Resize with fit:'fill' so normalized [0..1] box coordinates map directly to original aspect ratio
        const rgb = await sharp(imageBuffer)
            .resize(INPUT_W, INPUT_H, { fit: 'fill' })
            .removeAlpha()
            .raw()
            .toBuffer();

        const planeSize = INPUT_W * INPUT_H;
        const inputData = new Float32Array(3 * planeSize);
        for (let i = 0; i < planeSize; i++) {
            const p = i * 3;
            inputData[i] = (rgb[p] - 127.0) / 128.0;
            inputData[planeSize + i] = (rgb[p + 1] - 127.0) / 128.0;
            inputData[2 * planeSize + i] = (rgb[p + 2] - 127.0) / 128.0;
        }

        const inputName = session.inputNames[0] || 'input';
        const tensor = new ortMod.Tensor('float32', inputData, [1, 3, INPUT_H, INPUT_W]);
        const outputs = await session.run({ [inputName]: tensor });

        const scoresTensor = outputs.scores || outputs[session.outputNames[0]];
        const boxesTensor = outputs.boxes || outputs[session.outputNames[1]];
        if (!scoresTensor?.data || !boxesTensor?.data) return [];

        const scores = scoresTensor.data;
        const boxes = boxesTensor.data;
        const numPriors = Math.floor(scores.length / 2);

        const rawCandidates = [];
        for (let i = 0; i < numPriors; i++) {
            const faceScore = scores[i * 2 + 1];
            if (faceScore < scoreThreshold) continue;

            const x1 = Math.max(0, Math.min(1, boxes[i * 4]));
            const y1 = Math.max(0, Math.min(1, boxes[i * 4 + 1]));
            const x2 = Math.max(0, Math.min(1, boxes[i * 4 + 2]));
            const y2 = Math.max(0, Math.min(1, boxes[i * 4 + 3]));
            const width = x2 - x1;
            const height = y2 - y1;
            if (width < minFaceWidth || height < minFaceHeight) continue;

            rawCandidates.push({
                x1: Math.round(x1 * 1000) / 1000,
                y1: Math.round(y1 * 1000) / 1000,
                x2: Math.round(x2 * 1000) / 1000,
                y2: Math.round(y2 * 1000) / 1000,
                cx: Math.round(((x1 + x2) / 2) * 1000) / 1000,
                cy: Math.round(((y1 + y2) / 2) * 1000) / 1000,
                width: Math.round(width * 1000) / 1000,
                height: Math.round(height * 1000) / 1000,
                area: Math.round(width * height * 10000) / 10000,
                score: Math.round(faceScore * 1000) / 1000,
            });
        }

        if (rawCandidates.length === 0) return [];

        const nms = nonMaxSuppression(rawCandidates, iouThreshold, maxFaces);

        // Filter out tiny distant background faces when large foreground speakers exist
        const maxArea = Math.max(...nms.map((f) => f.area));
        const foreground = nms.filter((f) => f.area >= maxArea * 0.16);
        foreground.sort((a, b) => a.cx - b.cx);
        return foreground;
    } catch (err) {
        console.warn('[FaceDetector] Inference error:', err?.message || err);
        return [];
    }
}

/**
 * Convenience wrapper returning both normalized face centers, bounding boxes, and primary speaker estimate.
 */
export async function detectFrameFacesSummary(imageBuffer, options = {}) {
    const boxes = await detectFacesInBuffer(imageBuffer, options);
    if (boxes === null) return null; // Detector unavailable
    if (boxes.length === 0) {
        return {
            boxes: [],
            faces: [],
            speaker: 0.5,
            hasFace: false,
            maxFaceArea: 0,
        };
    }
    // Primary foreground face = largest area weighted by confidence
    const primary = [...boxes].sort((a, b) => b.area * b.score - a.area * a.score)[0];
    return {
        boxes,
        faces: boxes.map((b) => b.cx),
        speaker: primary.cx,
        hasFace: true,
        maxFaceArea: primary.area,
    };
}
