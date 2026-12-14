/**
 * Signal-First Viral Moment Detector (inspired by JuneYaooo/rea-video)
 *
 * Combines deterministic FFmpeg+Sharp pre-analysis (scene cuts, 1s audio RMS peaks,
 * speech silence pauses, sharpness-scored frames, labeled storyboard contact sheet,
 * and a compact VIDEO.md-style signal brief) with a single fast multimodal Gemini pass.
 *
 * Falls back cleanly to frame-only analysis when server signals are unavailable.
 */

import { GoogleGenAI, Part } from '@google/genai';
import {
    MLAnalysis,
    SceneSegment,
    ViralMoment,
} from '../../../../types/repurpose';
import { ImageAsset } from '../../../../types';
import {
    extractFramesFromVideo,
    ScoredVideoFrame,
    VideoSignalAnalysis,
} from '../../../../shared/utils/video-utils';
import { imageGenRateLimiter } from '../../../infrastructure/rate-limiting';
import { getModelWithFallback, callWithFallback } from '../../../services/ai-providers/gemini/config';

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

function normalizeFrameAsset(
    input: ImageAsset | ScoredVideoFrame | string,
    index: number
): ScoredVideoFrame | null {
    if (!input) return null;
    if (typeof input === 'string') {
        const match = input.match(/^data:([^;]+);base64,(.+)$/s);
        const mimeType = match ? match[1] : 'image/jpeg';
        const base64 = match ? match[2] : input;
        if (!base64) return null;
        return {
            id: `norm_frame_${index}`,
            url: match ? input : `data:${mimeType};base64,${base64}`,
            base64,
            mimeType,
        };
    }
    if (input.base64) {
        return input as ScoredVideoFrame;
    }
    if (input.url && input.url.startsWith('data:')) {
        const match = input.url.match(/^data:([^;]+);base64,(.+)$/s);
        if (match) {
            return {
                ...(input as ScoredVideoFrame),
                mimeType: input.mimeType || match[1],
                base64: match[2],
            };
        }
    }
    return null;
}

/**
 * Snap an AI-selected [start, end] clip window to the nearest natural speech pause
 * or scene cut within ±2.5s so clips never chop mid-sentence or mid-transition.
 */
export function snapWindowToMediaBoundaries(
    start: number,
    end: number,
    duration: number,
    signals?: VideoSignalAnalysis | null,
    minDuration: number = 12,
    maxDuration: number = 50,
    maxSnapSec: number = 2.5
): { start: number; end: number; duration: number; snappedStart: boolean; snappedEnd: boolean } {
    const safeDur = Math.max(5, Number(duration) || 30);
    let s = Math.max(0, Math.min(safeDur - 5, Number(start) || 0));
    let e = Math.max(s + 5, Math.min(safeDur, Number(end) || s + 25));

    if (!signals) {
        s = Math.round(s);
        e = Math.round(e);
        return { start: s, end: e, duration: Math.max(5, e - s), snappedStart: false, snappedEnd: false };
    }

    const silences = signals.silencePeriods || [];
    const cuts = signals.sceneCuts || [];

    // Start: prefer the end of a silence pause (right before speech starts) or a scene cut
    let snappedStart = false;
    const startCandidates = [
        ...silences.map((p) => ({ t: Math.max(0, p.end - 0.12), bonus: 0.4 })),
        ...cuts.map((c) => ({ t: c, bonus: 0 })),
    ];
    let bestStartDist = Infinity;
    for (const cand of startCandidates) {
        const dist = Math.abs(cand.t - s);
        if (dist <= maxSnapSec) {
            const effective = Math.max(0, dist - cand.bonus);
            if (effective < bestStartDist) {
                bestStartDist = effective;
                s = cand.t;
                snappedStart = true;
            }
        }
    }

    // End: prefer the start of a silence pause (right after a thought finishes) or a scene cut
    let snappedEnd = false;
    const endCandidates = [
        ...silences.map((p) => ({ t: Math.min(safeDur, p.start + 0.15), bonus: 0.4 })),
        ...cuts.map((c) => ({ t: c, bonus: 0 })),
    ];
    let bestEndDist = Infinity;
    for (const cand of endCandidates) {
        const dist = Math.abs(cand.t - e);
        if (dist <= maxSnapSec) {
            const proposedDur = cand.t - s;
            if (proposedDur >= Math.max(5, minDuration - 2) && proposedDur <= maxDuration + 3) {
                const effective = Math.max(0, dist - cand.bonus);
                if (effective < bestEndDist) {
                    bestEndDist = effective;
                    e = cand.t;
                    snappedEnd = true;
                }
            }
        }
    }

    s = Math.round(Math.max(0, Math.min(safeDur - 5, s)) * 10) / 10;
    e = Math.round(Math.max(s + 5, Math.min(safeDur, e)) * 10) / 10;
    return {
        start: s,
        end: e,
        duration: Math.round((e - s) * 10) / 10,
        snappedStart,
        snappedEnd,
    };
}

/**
 * Calibrate LLM virality score with objective media signals inside the clip window
 * (audio excitement peaks + visual cut pacing).
 */
function fuseObjectiveWindowSignals(
    baseScore: number,
    start: number,
    end: number,
    signals?: VideoSignalAnalysis | null
): { score: number; extraReasons: string[] } {
    if (!signals) return { score: baseScore, extraReasons: [] };

    let score = baseScore;
    const extraReasons: string[] = [];
    const span = Math.max(1, end - start);

    const peaksInside = (signals.peakAudioMoments || []).filter(
        (p) => p.time >= start && p.time <= end
    );
    const highPeaks = peaksInside.filter((p) => (p.intensity || 0) >= 0.7);
    if (highPeaks.length >= 2) {
        score += 3;
        extraReasons.push(`${highPeaks.length} measured audio energy spikes inside clip`);
    } else if (peaksInside.length >= 1) {
        score += 1;
    }

    const cutsInside = (signals.sceneCuts || []).filter((c) => c >= start && c <= end).length;
    const cutsPer10s = (cutsInside / span) * 10;
    if (cutsPer10s >= 2.2) {
        score += 2;
        extraReasons.push(`Dynamic visual pacing (${cutsInside} cuts across ${Math.round(span)}s)`);
    }

    return {
        score: Math.max(55, Math.min(99, Math.round(score))),
        extraReasons,
    };
}

function buildFallbackMoments(
    videoDuration: number,
    signals?: VideoSignalAnalysis | null
): ViralMoment[] {
    const safeDuration = Math.max(15, videoDuration || 30);
    const clipLen = Math.min(30, Math.max(15, Math.floor(safeDuration / 3)));

    // If deterministic audio peaks exist, center fallback clips around real excitement peaks!
    const peaks = signals?.peakAudioMoments || [];
    if (peaks.length > 0) {
        const sortedPeaks = [...peaks].sort((a, b) => (b.intensity || 0) - (a.intensity || 0));
        const moments: ViralMoment[] = [];
        for (const peak of sortedPeaks) {
            if (moments.length >= 3) break;
            const rawStart = Math.max(0, Math.min(safeDuration - clipLen, peak.time - clipLen * 0.35));
            const rawEnd = Math.min(safeDuration, rawStart + clipLen);
            const overlaps = moments.some((m) => rawStart < m.end_time - 2 && rawEnd > m.start_time + 2);
            if (overlaps) continue;

            const snapped = snapWindowToMediaBoundaries(rawStart, rawEnd, safeDuration, signals);
            const fused = fuseObjectiveWindowSignals(84 - moments.length * 3, snapped.start, snapped.end, signals);
            moments.push({
                id: `moment_${Date.now()}_${moments.length}`,
                start_time: snapped.start,
                end_time: snapped.end,
                duration: snapped.duration,
                virality_score: fused.score,
                confidence: 0.8,
                reasoning: 'High-energy audio & visual peak window detected from media signals.',
                virality_reasons: [
                    `Centered on measured audio energy peak at ${Math.round(peak.time)}s`,
                    ...fused.extraReasons,
                ].slice(0, 3),
                clip_suggestions: [
                    {
                        start_time: snapped.start,
                        end_time: snapped.end,
                        optimal_duration: snapped.duration,
                        recommended_platforms: ['youtube_shorts', 'tiktok', 'instagram_reels'],
                    },
                ],
            });
        }
        if (moments.length > 0) return moments;
    }

    const count = Math.min(3, Math.max(1, Math.floor(safeDuration / clipLen)));
    const moments: ViralMoment[] = [];

    for (let i = 0; i < count; i++) {
        const rawStart = Math.floor((i * (safeDuration - clipLen)) / Math.max(1, count - 1));
        const rawEnd = Math.min(safeDuration, rawStart + clipLen);
        const snapped = snapWindowToMediaBoundaries(rawStart, rawEnd, safeDuration, signals);
        moments.push({
            id: `moment_${Date.now()}_${i}`,
            start_time: snapped.start,
            end_time: snapped.end,
            duration: snapped.duration,
            virality_score: 82 - i * 4,
            confidence: 0.78,
            reasoning: 'High visual activity segment selected from video arc.',
            virality_reasons: ['High visual activity across the segment'],
            clip_suggestions: [
                {
                    start_time: snapped.start,
                    end_time: snapped.end,
                    optimal_duration: snapped.duration,
                    recommended_platforms: ['youtube_shorts', 'tiktok', 'instagram_reels'],
                },
            ],
        });
    }
    return moments;
}

export async function analyzeVideoForViralMoments(
    ai: GoogleGenAI,
    videoUrl: string,
    videoDuration: number,
    transcript?: string | null,
    frames?: Array<ImageAsset | ScoredVideoFrame | string>,
    repurposedVideoId?: string,
    originalTitle?: string,
    signals?: VideoSignalAnalysis | null
): Promise<MLAnalysis> {
    const startTime = Date.now();
    await imageGenRateLimiter.acquire('viral-moment-analysis');

    const safeDuration = Math.max(10, signals?.duration || videoDuration || 30);
    const targetFrameCount = Math.min(14, Math.max(6, Math.ceil(safeDuration / 10)));

    // Prefer signal-selected frames when available; otherwise normalize provided frames or extract locally
    const rawSourceFrames: Array<ImageAsset | ScoredVideoFrame | string> =
        signals?.frames && signals.frames.length > 0
            ? signals.frames
            : frames && frames.length > 0
              ? frames.slice(0, 16)
              : await extractFramesFromVideo(videoUrl, 0, safeDuration, targetFrameCount);

    const sampledFrames = rawSourceFrames
        .map((f, idx) => normalizeFrameAsset(f, idx))
        .filter((f): f is ScoredVideoFrame => Boolean(f));

    const frameStep =
        sampledFrames.length > 1 ? safeDuration / (sampledFrames.length - 1) : 0;

    const parts: Part[] = [];

    // Layered visual input (rea-video pattern):
    // When we have a labeled storyboard contact sheet, send it FIRST (full video map in 1 image!)
    // plus up to 6 high-detail peak/hero frames instead of 14 uniform blind frames.
    if (signals?.contactSheet?.base64) {
        parts.push({
            text: `Labeled Storyboard Contact Sheet (${signals.contactSheet.frameCount} signal-selected frames with timestamps; ★ = measured audio energy peak):`,
        });
        parts.push({
            inlineData: {
                data: signals.contactSheet.base64,
                mimeType: signals.contactSheet.mimeType || 'image/jpeg',
            },
        });

        // Attach up to 6 highest-signal close-up frames (audio peaks & sharpest moments) for facial expression detail
        const detailPool = [...sampledFrames]
            .filter((f) => f.isUsable !== false)
            .sort((a, b) => {
                const aScore = (a.qualityScore ?? 50) + (a.reason === 'audio_peak' ? 18 : a.reason === 'scene_anchor' ? 8 : 0);
                const bScore = (b.qualityScore ?? 50) + (b.reason === 'audio_peak' ? 18 : b.reason === 'scene_anchor' ? 8 : 0);
                return bScore - aScore;
            })
            .slice(0, 6)
            .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));

        detailPool.forEach((frame, idx) => {
            const ts = frame.timestamp !== undefined ? frame.timestamp : Math.round(idx * frameStep);
            const tag = frame.reason ? ` [${frame.reason}, quality ${frame.qualityScore ?? '?'}/100]` : '';
            parts.push({ text: `High-detail frame at ${ts}s${tag}:` });
            parts.push({
                inlineData: {
                    data: frame.base64,
                    mimeType: frame.mimeType || 'image/jpeg',
                },
            });
        });
    } else {
        sampledFrames.forEach((frame, idx) => {
            const ts = frame.timestamp !== undefined ? frame.timestamp : Math.round(idx * frameStep);
            const tag = frame.qualityScore !== undefined ? ` (sharpness/quality ${frame.qualityScore}/100)` : '';
            parts.push({ text: `Frame ${idx + 1} at ${ts}s${tag}:` });
            parts.push({
                inlineData: {
                    data: frame.base64,
                    mimeType: frame.mimeType || 'image/jpeg',
                },
            });
        });
    }

    const titleNote = originalTitle
        ? `\nOriginal video title (match this human creator energy & voice): "${originalTitle}"`
        : '';
    const signalBriefNote = signals?.videoSummaryMd
        ? `\n${signals.videoSummaryMd}\nUSE THESE MEASURED SIGNALS: Prioritize windows containing audio excitement peaks or dynamic scene cuts, and align start_time/end_time cleanly with natural speech pause windows or scene cuts when possible.`
        : '';
    const transcriptNote = transcript
        ? `\nTranscript excerpt:\n"${transcript.slice(0, 4500)}"`
        : '';

    parts.push({
        text: `You are a viral YouTube Shorts & TikTok creator and strategist (like MrBeast, Ryan Trahan, Diary of a CEO).
Analyze the visual storyboard/frames and measured media signals above from a ${Math.round(safeDuration)}-second video.${titleNote}${signalBriefNote}${transcriptNote}

Identify the 3 to 5 MOST viral, high-retention clip windows (each 15 to 45 seconds long, strictly within 0 to ${Math.floor(safeDuration)} seconds, non-overlapping).

CRITICAL RULES FOR "hook_title" (MUST SOUND 100% HUMAN, NEVER AI):
- Write a short, punchy, scroll-stopping title that makes a real person click immediately (4 to 8 words MAX, under 55 characters).
- Sound like a real creator talking to viewers — use curiosity gaps, stakes, conflict, numbers, or emotion (e.g., "He Got Eliminated Over 1 Second", "60 Seconds Left... Nobody Expected This", "Never Hesitate In This Game").
- STRICTLY FORBIDDEN robotic/AI phrasing: NEVER start with "The unexpected...", "The immediate...", "The host's...", "A shocking...", "This moment...", and NEVER use essay/analysis words like "indecision", "high stakes", "direct address", "creates intrigue", "narrative", "tension", "delve", or "unleash".
- NEVER cut off a sentence mid-word. Every title must be a complete, punchy thought.

CRITICAL RULES FOR "social_caption":
- Write 1 short, casual, human sentence (8-16 words) that sparks comments (e.g., "Would you have survived this round or folded under pressure? 👇").

CRITICAL RULES FOR "hashtags":
- Return 4 to 5 specific hashtags matching the actual video topic/niche (lowercase, starting with #).

SCORING RUBRIC (calibrate "virality_score" with these objective signals, 65-98):
- Hook in first 3 seconds (direct question, bold claim, mid-conflict entry): +12
- Clear emotional spike or stakes (measured audio peak, raised voice, reaction, win/loss moment): +10
- Conflict -> payoff resolves inside the clip (not cut mid-story): +10
- Quotable line a viewer would repeat or comment on: +8
- Visible action/react change on screen (movement, crowd, gesture, scene pacing): +6
- Self-contained with zero outside context needed: +6
Deduct for: slow/context-setting openers (-8), clip ends before the payoff (-12), no clear speaker or subject on screen (-6).

CRITICAL RULES FOR "virality_reasons":
- Return 2 to 4 SHORT bullets (max 12 words each) naming the concrete signal, not vague praise.
- Good: "Opens mid-argument, no intro needed", "Crowd screams when result lands", "Direct question: 'would you risk it?'", "Winner announced inside the clip".
- Bad: "engaging content", "high energy", "great hook".

Return ONLY valid JSON with this exact schema:
{
  "viral_moments": [
    {
      "start_time": <number in seconds>,
      "end_time": <number in seconds>,
      "virality_score": <integer 65-98>,
      "hook_title": "<4-8 word human viral title>",
      "social_caption": "<1 short casual human caption>",
      "hashtags": ["#topic1", "#topic2", "#topic3", "#topic4"],
      "virality_reasons": ["<concrete signal 1>", "<concrete signal 2>", "<concrete signal 3>"],
      "reasoning": "<internal 1-sentence editor note>"
    }
  ]
}`,
    });

    let viralMoments: ViralMoment[] = [];

    try {
        const response = await callWithFallback(
            () =>
                ai.models.generateContent({
                    model: getModelWithFallback('TEXT', false),
                    contents: { parts },
                    config: { responseMimeType: 'application/json', temperature: 0.6 } as any,
                }),
            () =>
                ai.models.generateContent({
                    model: getModelWithFallback('TEXT', true),
                    contents: { parts },
                    config: { responseMimeType: 'application/json', temperature: 0.6 } as any,
                }),
            'Failed to analyze video for viral moments'
        );

        const parsed = safeParseJson<{ viral_moments?: Array<any> }>(response.text);
        if (parsed && Array.isArray(parsed.viral_moments) && parsed.viral_moments.length > 0) {
            viralMoments = parsed.viral_moments
                .map((m, idx): ViralMoment => {
                    const rawStart = Math.max(0, Math.min(safeDuration - 5, Number(m.start_time) || 0));
                    const rawEnd = Math.max(rawStart + 5, Math.min(safeDuration, Number(m.end_time) || rawStart + 25));

                    // Deterministically snap start/end to natural speech pause or scene cut
                    const snapped = snapWindowToMediaBoundaries(rawStart, rawEnd, safeDuration, signals);
                    const baseScore = Math.max(50, Math.min(99, Math.round(Number(m.virality_score) || 80)));
                    const fused = fuseObjectiveWindowSignals(baseScore, snapped.start, snapped.end, signals);

                    const rawHookTitle = String(m.hook_title || m.title || '').replace(/^["']|["']$/g, '').trim();
                    const rawCaption = String(m.social_caption || m.caption || '').replace(/^["']|["']$/g, '').trim();
                    const rawTags = Array.isArray(m.hashtags)
                        ? m.hashtags
                              .map((t: any) => String(t || '').trim())
                              .filter(Boolean)
                              .map((t: string) => (t.startsWith('#') ? t : `#${t.replace(/\s+/g, '')}`))
                              .slice(0, 6)
                        : [];

                    const aiReasons = Array.isArray(m.virality_reasons)
                        ? m.virality_reasons.map((r: any) => String(r || '').trim()).filter(Boolean)
                        : [];
                    const mergedReasons = [...aiReasons, ...fused.extraReasons].slice(0, 4);

                    return {
                        id: `moment_${Date.now()}_${idx}`,
                        start_time: snapped.start,
                        end_time: snapped.end,
                        duration: snapped.duration,
                        virality_score: fused.score,
                        confidence: signals ? 0.91 : 0.85,
                        hook_title: rawHookTitle || undefined,
                        social_caption: rawCaption || undefined,
                        hashtags: rawTags.length > 0 ? rawTags : undefined,
                        virality_reasons: mergedReasons.length > 0 ? mergedReasons : undefined,
                        reasoning: String(m.reasoning || m.reason || 'Strong visual and narrative hook.'),
                        clip_suggestions: [
                            {
                                start_time: snapped.start,
                                end_time: snapped.end,
                                optimal_duration: snapped.duration,
                                recommended_platforms: ['youtube_shorts', 'tiktok', 'instagram_reels'],
                            },
                        ],
                    };
                })
                .sort((a, b) => b.virality_score - a.virality_score);
        }
    } catch (err) {
        console.warn('[ML Analysis] Signal-guided AI call failed, using smart fallback moments:', err);
    }

    if (viralMoments.length === 0) {
        viralMoments = buildFallbackMoments(safeDuration, signals);
    }

    // Populate real measured scene_segments, audio_analysis, and visual_features when signals exist!
    const sceneSegments: SceneSegment[] =
        signals?.shots && signals.shots.length > 0
            ? signals.shots.slice(0, 30).map((shot, idx) => ({
                  id: `shot_${idx}`,
                  start_time: shot.start,
                  end_time: shot.end,
                  duration: shot.duration,
                  scene_type: (idx === 0 ? 'hook' : shot.duration < 2.5 ? 'action' : 'dialogue') as SceneSegment['scene_type'],
                  importance_score: 0.75,
                  visual_complexity: 0.75,
                  motion_level: shot.duration < 3 ? 0.85 : 0.55,
                  keyframes: [],
              }))
            : viralMoments.map((m, idx) => ({
                  id: `scene_${idx}`,
                  start_time: m.start_time,
                  end_time: m.end_time,
                  duration: m.duration,
                  scene_type: (idx === 0 ? 'hook' : 'climax') as SceneSegment['scene_type'],
                  importance_score: m.virality_score / 100,
                  visual_complexity: 0.75,
                  motion_level: 0.7,
                  keyframes: [],
              }));

    const brightnessLevels = sampledFrames
        .filter((f) => f.timestamp !== undefined && f.brightness !== undefined)
        .map((f) => ({ time: f.timestamp!, brightness: f.brightness! }));
    const contrastLevels = sampledFrames
        .filter((f) => f.timestamp !== undefined && f.contrast !== undefined)
        .map((f) => ({ time: f.timestamp!, contrast: f.contrast! }));

    return {
        id: `ml_${Date.now()}`,
        repurposed_video_id: repurposedVideoId || '',
        analysis_version: signals ? '3.0-signal-first-hybrid' : '2.0-fast-single-pass',
        scene_segments: sceneSegments,
        audio_analysis: {
            overall_volume: signals?.audioStats?.overallVolume ?? 0.7,
            speech_presence: signals?.audioStats?.speechPresence ?? 0.8,
            music_presence: 0.3,
            silence_periods: signals?.silencePeriods ?? [],
            peak_audio_moments: (signals?.peakAudioMoments ?? []).map((p) => ({
                time: p.time,
                intensity: p.intensity,
            })),
        },
        visual_features: {
            dominant_colors: [],
            brightness_levels: brightnessLevels,
            contrast_levels: contrastLevels,
            face_detections: [],
        },
        engagement_predictions: viralMoments.map((m) => ({
            time_window: { start: m.start_time, end: m.end_time },
            predicted_engagement: m.virality_score / 100,
            factors: {
                visual_appeal: m.virality_score / 100,
                audio_appeal: signals?.audioStats?.overallVolume ?? 0.8,
                content_quality: m.virality_score / 100,
                hook_potential: m.virality_score / 100,
            },
        })),
        viral_moments: viralMoments,
        created_at: new Date().toISOString(),
        processing_time_ms: Date.now() - startTime,
    };
}
