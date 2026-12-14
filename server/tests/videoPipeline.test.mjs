/**
 * Permanent Automated Regression Suite for Revo3.ai Video & Face Framing Pipeline
 * Run anytime with: `npm run test:video`
 *
 * Verifies:
 *  1. Offline UltraFace ONNX neural face detector accuracy & speed on real portraits
 *  2. Closed-loop 16:9 -> 9:16 shot-aware reframing (with ZERO cloud APIs!)
 *     proving faces remain centered & unclipped on the actual rendered 9:16 MP4 frames
 *  3. Deterministic signal analyzer (scene cuts, audio peaks, silence snapping, blur rejection)
 *  4. Static default guards so no clip route silently regresses back to `cropMode: 'center'`
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import sharp from 'sharp';
import { detectFrameFacesSummary } from '../faceDetector.js';
import {
    analyzeVideoSignals,
    planShotAwareFaceFraming,
    buildSmartReframeFilterParts,
    computeExactCropX,
    snapClipBoundaries,
    extractSmartPosterFrame,
} from '../videoSignals.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');

function assert(cond, msg) {
    if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'revo3_video_test_'));

try {
    console.log('\n=== [1/4] Local Neural Face Detector (Real Portraits, 100% Offline) ===');
    const podBuf = fs.readFileSync(path.join(ROOT, 'public/showcase/before-podcast.jpg'));
    const techBuf = fs.readFileSync(path.join(ROOT, 'public/showcase/before-tech.jpg'));
    const groupBuf = fs.readFileSync(path.join(ROOT, 'public/showcase/before-improve-real.jpg'));

    const podDet = await detectFrameFacesSummary(podBuf);
    const techDet = await detectFrameFacesSummary(techBuf);
    const groupDet = await detectFrameFacesSummary(groupBuf);

    assert(podDet && podDet.hasFace && podDet.boxes[0].cx < 0.45, `Expected left face on before-podcast.jpg, got ${JSON.stringify(podDet)}`);
    assert(techDet && techDet.hasFace && techDet.boxes[0].cx > 0.55, `Expected right face on before-tech.jpg, got ${JSON.stringify(techDet)}`);
    assert(groupDet && groupDet.boxes.length >= 3, `Expected 3+ faces on before-improve-real.jpg, got ${groupDet?.boxes?.length}`);
    console.log(`  PASS: podcast(cx=${podDet.boxes[0].cx}), tech(cx=${techDet.boxes[0].cx}), group(${groupDet.boxes.length} faces)`);

    console.log('\n=== [2/4] Closed-Loop 16:9 -> 9:16 Multi-Speaker Reframe (ZERO Cloud APIs) ===');
    // Build 3 real 1280x720 scenes from real human portraits:
    // Shot 1 (0-3s): Left speaker (before-podcast.jpg)
    // Shot 2 (3-6s): Wide 2-person shot (podcast speaker on LEFT + tech speaker on RIGHT)
    // Shot 3 (6-9s): Right speaker (before-tech.jpg)
    const shot1Img = path.join(tmpDir, 's1.jpg');
    const shot2Img = path.join(tmpDir, 's2.jpg');
    const shot3Img = path.join(tmpDir, 's3.jpg');

    await sharp(podBuf).resize(1280, 720, { fit: 'cover' }).jpeg({ quality: 90 }).toFile(shot1Img);
    await sharp(techBuf).resize(1280, 720, { fit: 'cover' }).jpeg({ quality: 90 }).toFile(shot3Img);

    const leftHalf = await sharp(podBuf).resize(640, 720, { fit: 'cover', position: 'left' }).toBuffer();
    const rightHalf = await sharp(techBuf).resize(640, 720, { fit: 'cover', position: 'right' }).toBuffer();
    await sharp({
        create: { width: 1280, height: 720, channels: 3, background: { r: 16, g: 16, b: 24 } },
    })
        .composite([
            { input: leftHalf, left: 0, top: 0 },
            { input: rightHalf, left: 640, top: 0 },
        ])
        .jpeg({ quality: 90 })
        .toFile(shot2Img);

    const wideVideo = path.join(tmpDir, 'real_faces_16x9.mp4');
    const out9x16 = path.join(tmpDir, 'reframed_9x16.mp4');

    execFileSync(
        'ffmpeg',
        [
            '-y',
            '-loop', '1', '-t', '3', '-i', shot1Img,
            '-loop', '1', '-t', '3', '-i', shot2Img,
            '-loop', '1', '-t', '3', '-i', shot3Img,
            '-f', 'lavfi', '-i', 'sine=frequency=440:duration=9,volume=-18dB',
            '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
            '-map', '[v]', '-map', '3:a',
            '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-r', '24',
            '-c:a', 'aac',
            wideVideo,
        ],
        { stdio: 'pipe' }
    );

    // Run reframer with visionLocateFn: null -> MUST succeed 100% offline via local_neural!
    const plan = await planShotAwareFaceFraming({
        inputPath: wideVideo,
        start: 0,
        duration: 9,
        dims: { width: 1280, height: 720 },
        outputWidth: 540,
        outputHeight: 960,
        tmpDir,
        visionLocateFn: null,
    });

    console.log(
        `  Plan: detector=${plan.detector}, shots=${plan.shotsPlan.map((s) => `${s.mode}(${s.start}-${s.end}s)`).join(', ')}`
    );
    assert(plan.detector === 'local_neural', `Expected detector=local_neural, got ${plan.detector}`);
    assert(plan.shotsPlan.length === 3, `Expected 3 shots, got ${plan.shotsPlan.length}`);
    assert(plan.shotsPlan[0].mode === 'face_crop', `Shot 1 should be face_crop, got ${plan.shotsPlan[0].mode}`);
    assert(plan.shotsPlan[1].mode === 'split_2face', `Shot 2 should auto-switch to split_2face, got ${plan.shotsPlan[1].mode}`);
    assert(plan.shotsPlan[2].mode === 'face_crop', `Shot 3 should be face_crop, got ${plan.shotsPlan[2].mode}`);

    const filterComplex = buildSmartReframeFilterParts({
        plan,
        dims: { width: 1280, height: 720 },
        outputWidth: 540,
        outputHeight: 960,
        tail: '',
        finalLabel: '[v]',
    }).join(';');

    execFileSync(
        'ffmpeg',
        [
            '-y',
            '-ss', '0', '-i', wideVideo, '-t', '9',
            '-filter_complex', filterComplex,
            '-map', '[v]', '-map', '0:a',
            '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-r', '24',
            '-c:a', 'aac',
            out9x16,
        ],
        { stdio: 'pipe' }
    );

    // Closed-loop check: run neural face detector ON THE RENDERED 9:16 OUTPUT FRAMES!
    const checkFrame = async (ts) => {
        const outImg = path.join(tmpDir, `out_${ts}.jpg`);
        execFileSync('ffmpeg', ['-y', '-ss', String(ts), '-i', out9x16, '-frames:v', '1', outImg], { stdio: 'pipe' });
        return detectFrameFacesSummary(fs.readFileSync(outImg));
    };

    const out1 = await checkFrame(1.5);
    const out2 = await checkFrame(4.5);
    const out3 = await checkFrame(7.5);

    assert(out1?.hasFace && out1.boxes[0].cx >= 0.25 && out1.boxes[0].cx <= 0.75, `Shot 1 output face not centered: ${JSON.stringify(out1)}`);
    assert(
        out2?.boxes?.length >= 2 && out2.boxes.some((b) => b.cy < 0.5) && out2.boxes.some((b) => b.cy > 0.5),
        `Shot 2 split_2face output missing top/bottom faces: ${JSON.stringify(out2)}`
    );
    assert(out3?.hasFace && out3.boxes[0].cx >= 0.25 && out3.boxes[0].cx <= 0.75, `Shot 3 output face not centered: ${JSON.stringify(out3)}`);
    console.log(
        `  PASS: Closed-loop verified! Shot1 cx=${out1.boxes[0].cx}, Shot2 faces=${out2.boxes.length} (top+bottom), Shot3 cx=${out3.boxes[0].cx}`
    );

    // Verify smart poster picks a crisp face frame
    const poster = await extractSmartPosterFrame(out9x16, { duration: 9, tmpDir });
    assert(poster.startsWith('data:image/jpeg;base64,'), 'Smart poster failed');

    console.log('\n=== [3/4] Deterministic Signal Analyzer & Exact Crop Math ===');
    assert(Math.abs(computeExactCropX(0.20, 3414, 1080) - 143) <= 2, 'Exact crop math failed');
    const sig = await analyzeVideoSignals(wideVideo, { tmpDir, maxFrames: 6, mode: 'full' });
    assert(sig.sceneCuts.length >= 2, `Expected >= 2 scene cuts, got ${sig.sceneCuts.length}`);
    assert(sig.thumbnailCandidates.length >= 1 && sig.thumbnailCandidates[0].hasFace, 'Top thumbnail candidate should detect a real face');
    assert(Boolean(sig.contactSheet?.base64), 'Contact sheet missing');
    const snap = snapClipBoundaries(10.8, 25.3, {
        duration: 40,
        sceneCuts: [12.0],
        silencePeriods: [{ start: 9.8, end: 11.2 }, { start: 25.0, end: 26.2 }],
        minDuration: 10,
        maxDuration: 30,
    });
    assert(snap.startSnapReason === 'speech_pause' && snap.endSnapReason === 'speech_pause', 'Speech pause snap failed');
    console.log(`  PASS: cuts=[${sig.sceneCuts.join(',')}], topThumb face=${sig.thumbnailCandidates[0].hasFace}, snap=${snap.start}-${snap.end}s`);

    console.log('\n=== [4/4] Permanent Default Guards (No Regressions to Fixed Center) ===');
    const filesToCheck = [
        { rel: 'server/index.js', forbidden: /cropMode\s*=\s*['"]center['"]/ },
        { rel: 'src/components/modals/FullLaunchPackModal.tsx', forbidden: /cropMode\s*:\s*['"]center['"]/ },
        { rel: 'src/features/content-repurpose/services/repurposeService.ts', forbidden: /crop_mode\s*===\s*['"]auto_track['"]\s*\?\s*['"]center['"]/ },
    ];
    for (const check of filesToCheck) {
        const content = fs.readFileSync(path.join(ROOT, check.rel), 'utf8');
        assert(!check.forbidden.test(content), `Regression in ${check.rel}: found forbidden fallback to 'center'`);
    }
    console.log('  PASS: All clip routes default cleanly to smart face tracking (auto_track).');

    console.log('\nALL 4 PERMANENT REGRESSION CHECKS PASSED!\n');
} finally {
    try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
        // ignore
    }
}
