let sharpMod = null;
let sharpChecked = false;

async function getSharp() {
    if (!sharpChecked) {
        sharpChecked = true;
        try {
            sharpMod = (await import('sharp')).default;
        } catch (err) {
            console.warn('sharp unavailable for retouch metrics:', err?.message || err);
            sharpMod = null;
        }
    }
    return sharpMod;
}

function decodeDataUrlBuffer(dataUrl) {
    if (!dataUrl || typeof dataUrl !== 'string') return null;
    const match = dataUrl.match(/^data:[^;]+;base64,(.+)$/s);
    if (!match) return null;
    try {
        return Buffer.from(match[1], 'base64');
    } catch {
        return null;
    }
}

function computeZncc(a, b) {
    const n = Math.min(a.length, b.length);
    if (n === 0) return 0;

    let sumA = 0;
    let sumB = 0;
    for (let i = 0; i < n; i++) {
        sumA += a[i];
        sumB += b[i];
    }
    const meanA = sumA / n;
    const meanB = sumB / n;

    let num = 0;
    let varA = 0;
    let varB = 0;
    for (let i = 0; i < n; i++) {
        const da = a[i] - meanA;
        const db = b[i] - meanB;
        num += da * db;
        varA += da * da;
        varB += db * db;
    }
    const denom = Math.sqrt(varA * varB);
    if (denom <= 1e-6) return 0;
    return Math.max(-1, Math.min(1, num / denom));
}

function extractCenterCrop(grid, size, cropSize) {
    const start = Math.floor((size - cropSize) / 2);
    const out = new Float64Array(cropSize * cropSize);
    let idx = 0;
    for (let y = start; y < start + cropSize; y++) {
        const rowOffset = y * size;
        for (let x = start; x < start + cropSize; x++) {
            out[idx++] = grid[rowOffset + x];
        }
    }
    return out;
}

function computeGradientMap(gray, size) {
    const grad = new Float64Array(size * size);
    for (let y = 1; y < size - 1; y++) {
        const row = y * size;
        for (let x = 1; x < size - 1; x++) {
            const gx =
                -gray[(y - 1) * size + (x - 1)] +
                gray[(y - 1) * size + (x + 1)] -
                2 * gray[row + (x - 1)] +
                2 * gray[row + (x + 1)] -
                gray[(y + 1) * size + (x - 1)] +
                gray[(y + 1) * size + (x + 1)];
            const gy =
                -gray[(y - 1) * size + (x - 1)] -
                2 * gray[(y - 1) * size + x] -
                gray[(y - 1) * size + (x + 1)] +
                gray[(y + 1) * size + (x - 1)] +
                2 * gray[(y + 1) * size + x] +
                gray[(y + 1) * size + (x + 1)];
            grad[row + x] = Math.hypot(gx, gy);
        }
    }
    return grad;
}

function meanValue(arr) {
    if (!arr.length) return 0;
    let s = 0;
    for (let i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
}

async function analyzeBuffer(sharp, buf) {
    const meta = await sharp(buf).rotate().metadata();
    const width = meta.width || 0;
    const height = meta.height || 0;
    const raw = await sharp(buf)
        .rotate()
        .resize(64, 64, { fit: 'fill' })
        .grayscale()
        .raw()
        .toBuffer();
    const lum64 = new Float64Array(raw.length);
    for (let i = 0; i < raw.length; i++) lum64[i] = raw[i];
    const grad64 = computeGradientMap(lum64, 64);
    const centerLum40 = extractCenterCrop(lum64, 64, 40);
    const centerGrad40 = extractCenterCrop(grad64, 64, 40);
    const centerLum32 = extractCenterCrop(lum64, 64, 32);
    return { width, height, lum64, grad64, centerLum40, centerGrad40, centerLum32 };
}

export async function scoreRetouchCandidates(originalDataUrl, candidateDataUrls, { allowBgChange = false } = {}) {
    const sharp = await getSharp();
    if (!sharp) {
        return { available: false, results: [] };
    }

    const origBuf = decodeDataUrlBuffer(originalDataUrl);
    if (!origBuf) {
        return { available: false, results: [] };
    }

    try {
        const orig = await analyzeBuffer(sharp, origBuf);
        if (!orig.width || !orig.height) {
            return { available: false, results: [] };
        }
        const origAspect = orig.width / orig.height;
        const origCenterMean = meanValue(orig.centerLum32);

        const list = Array.isArray(candidateDataUrls) ? candidateDataUrls : [];
        const results = [];

        for (let index = 0; index < list.length; index++) {
            const candBuf = decodeDataUrlBuffer(list[index]);
            if (!candBuf) {
                results.push({
                    index,
                    objectiveScore: 0,
                    alignmentScore: 0,
                    aspectDelta: 1,
                    toneShift: 0,
                    passedGate: false,
                    width: 0,
                    height: 0,
                });
                continue;
            }

            try {
                const cand = await analyzeBuffer(sharp, candBuf);
                const candAspect = cand.width && cand.height ? cand.width / cand.height : origAspect;
                const aspectDelta = Math.abs(candAspect - origAspect) / origAspect;
                const aspectScore = Math.max(0, Math.min(100, 100 - aspectDelta * 450));

                const fullGradCorr = computeZncc(orig.grad64, cand.grad64);
                const fullLumCorr = computeZncc(orig.lum64, cand.lum64);
                const centerGradCorr = computeZncc(orig.centerGrad40, cand.centerGrad40);
                const centerLumCorr = computeZncc(orig.centerLum40, cand.centerLum40);

                const fullCorr = fullGradCorr * 0.55 + fullLumCorr * 0.45;
                const centerCorr = centerGradCorr * 0.55 + centerLumCorr * 0.45;

                const structureCorr = allowBgChange
                    ? centerCorr * 0.7 + fullCorr * 0.3
                    : centerCorr * 0.5 + fullCorr * 0.5;

                // Map [-0.1..0.85] cosine/ZNCC correlation cleanly onto [0..100]
                const alignmentScore = Math.max(
                    0,
                    Math.min(100, Math.round(((Math.max(-0.1, structureCorr) + 0.1) / 0.95) * 100))
                );

                const candCenterMean = meanValue(cand.centerLum32);
                const toneShift = Math.round(candCenterMean - origCenterMean);
                const absShift = Math.abs(toneShift);
                // Mild exposure polish (<= 14) is great; extreme lightening/darkening (> 28) is penalized
                const toneScore =
                    absShift <= 14
                        ? 100
                        : absShift <= 28
                          ? Math.round(100 - ((absShift - 14) / 14) * 35)
                          : Math.max(0, Math.round(65 - (absShift - 28) * 1.8));

                const objectiveScore = Math.round(
                    allowBgChange
                        ? alignmentScore * 0.55 + aspectScore * 0.1 + toneScore * 0.35
                        : alignmentScore * 0.55 + aspectScore * 0.25 + toneScore * 0.2
                );

                const passedGate = allowBgChange ? objectiveScore >= 45 : objectiveScore >= 58;

                results.push({
                    index,
                    objectiveScore,
                    alignmentScore,
                    aspectDelta: Number(aspectDelta.toFixed(4)),
                    toneShift,
                    passedGate,
                    width: cand.width,
                    height: cand.height,
                });
            } catch (candErr) {
                console.warn(`retouchMetrics candidate ${index} failed:`, candErr?.message || candErr);
                results.push({
                    index,
                    objectiveScore: 50,
                    alignmentScore: 50,
                    aspectDelta: 0,
                    toneShift: 0,
                    passedGate: true,
                    width: 0,
                    height: 0,
                });
            }
        }

        return { available: true, results };
    } catch (err) {
        console.warn('retouchMetrics failed:', err?.message || err);
        return { available: false, results: [] };
    }
}
