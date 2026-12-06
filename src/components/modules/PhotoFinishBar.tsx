import React, { FC, useState } from 'react';

export interface PhotoFinishState {
    presetId: string;
    exposure: number; // -20 to +25
    contrast: number; // -15 to +30
    warmth: number; // -20 to +30
    vibrance: number; // -20 to +35
}

export const DEFAULT_PHOTO_FINISH: PhotoFinishState = {
    presetId: 'none',
    exposure: 0,
    contrast: 0,
    warmth: 0,
    vibrance: 0,
};

interface FinishPreset {
    id: string;
    label: string;
    values: Omit<PhotoFinishState, 'presetId'>;
    grayscale?: boolean;
}

export const PHOTO_FINISH_PRESETS: FinishPreset[] = [
    { id: 'none', label: 'Original AI', values: { exposure: 0, contrast: 0, warmth: 0, vibrance: 0 } },
    { id: 'rich_glow', label: '✨ Rich Glow', values: { exposure: 5, contrast: 10, warmth: 10, vibrance: 14 } },
    { id: 'golden', label: '🌅 Golden', values: { exposure: 4, contrast: 8, warmth: 20, vibrance: 16 } },
    { id: 'crisp_pop', label: '💎 Crisp Pop', values: { exposure: 4, contrast: 16, warmth: 3, vibrance: 18 } },
    { id: 'film_moody', label: '🎞️ Moody Film', values: { exposure: -4, contrast: 18, warmth: 12, vibrance: 6 } },
    { id: 'bright_airy', label: '☀️ Bright', values: { exposure: 12, contrast: 4, warmth: 6, vibrance: 10 } },
    { id: 'bw_luxe', label: '🖤 B&W Luxe', values: { exposure: 4, contrast: 24, warmth: 0, vibrance: 0 }, grayscale: true },
];

export function isPhotoFinishModified(state: PhotoFinishState): boolean {
    return (
        state.presetId !== 'none' ||
        state.exposure !== 0 ||
        state.contrast !== 0 ||
        state.warmth !== 0 ||
        state.vibrance !== 0
    );
}

/**
 * Builds a CSS/Canvas filter string approximating Lightroom Exposure, Contrast, Warmth, and Vibrance.
 */
export function buildPhotoFinishCssFilter(state: PhotoFinishState): string {
    if (!isPhotoFinishModified(state)) return 'none';
    const preset = PHOTO_FINISH_PRESETS.find((p) => p.id === state.presetId);
    const brightness = (1 + state.exposure / 100).toFixed(3);
    const contrast = (1 + state.contrast / 100).toFixed(3);
    const saturate = preset?.grayscale ? '0' : (1 + state.vibrance / 100).toFixed(3);

    const parts = [`brightness(${brightness})`, `contrast(${contrast})`, `saturate(${saturate})`];
    if (preset?.grayscale) {
        parts.push('grayscale(1)');
    } else if (state.warmth > 0) {
        parts.push(`sepia(${(state.warmth / 120).toFixed(3)})`);
        parts.push(`hue-rotate(${(-state.warmth * 0.18).toFixed(1)}deg)`);
    } else if (state.warmth < 0) {
        parts.push(`hue-rotate(${(state.warmth * 0.45).toFixed(1)}deg)`);
    }
    return parts.join(' ');
}

/**
 * Renders the final full-resolution PNG with the live Lightroom/VSCO polish baked into pixels
 * so Download & Share save the exact finished look.
 */
export async function renderFinishedImageDataUrl(sourceUrl: string, state: PhotoFinishState): Promise<string> {
    if (!isPhotoFinishModified(state)) return sourceUrl;

    return await new Promise<string>((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            try {
                const canvas = document.createElement('canvas');
                canvas.width = img.naturalWidth || img.width;
                canvas.height = img.naturalHeight || img.height;
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    resolve(sourceUrl);
                    return;
                }
                ctx.filter = buildPhotoFinishCssFilter(state);
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

                // Subtle editorial warmth glaze / subtle studio vignette for luxury depth
                ctx.filter = 'none';
                if (state.warmth > 8 && state.presetId !== 'bw_luxe') {
                    ctx.fillStyle = `rgba(255, 190, 110, ${Math.min(0.11, state.warmth / 320).toFixed(3)})`;
                    ctx.globalCompositeOperation = 'soft-light';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                    ctx.globalCompositeOperation = 'source-over';
                }
                if (state.contrast >= 14) {
                    const cx = canvas.width / 2;
                    const cy = canvas.height / 2;
                    const maxR = Math.hypot(cx, cy);
                    const grad = ctx.createRadialGradient(cx, cy, maxR * 0.55, cx, cy, maxR);
                    grad.addColorStop(0, 'rgba(0,0,0,0)');
                    grad.addColorStop(1, 'rgba(0,0,0,0.16)');
                    ctx.fillStyle = grad;
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                }

                resolve(canvas.toDataURL('image/png'));
            } catch {
                resolve(sourceUrl);
            }
        };
        img.onerror = () => resolve(sourceUrl);
        img.src = sourceUrl;
    });
}

interface PhotoFinishBarProps {
    value: PhotoFinishState;
    onChange: (next: PhotoFinishState) => void;
}

export const PhotoFinishBar: FC<PhotoFinishBarProps> = ({ value, onChange }) => {
    const [showSliders, setShowSliders] = useState(false);

    const applyPreset = (preset: FinishPreset) => {
        onChange({
            presetId: preset.id,
            ...preset.values,
        });
    };

    const updateSlider = (key: keyof Omit<PhotoFinishState, 'presetId'>, num: number) => {
        onChange({
            ...value,
            presetId: value.presetId === 'bw_luxe' ? 'bw_luxe' : 'custom',
            [key]: num,
        });
    };

    return (
        <div
            style={{
                background: '#faf7ff',
                border: '1px solid #e4dcf2',
                borderRadius: '12px',
                padding: '10px 11px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
            }}
        >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#4c1d95' }}>
                    🎛️ Live Photo Finish <span style={{ fontWeight: 600, color: '#7e22ce' }}>(Free · Instant)</span>
                </div>
                <div style={{ display: 'flex', gap: '6px' }}>
                    {isPhotoFinishModified(value) && (
                        <button
                            type="button"
                            onClick={() => onChange(DEFAULT_PHOTO_FINISH)}
                            style={{
                                padding: '3px 8px',
                                borderRadius: '999px',
                                border: '1px solid #d8ccf0',
                                background: '#ffffff',
                                color: '#6b7280',
                                fontSize: '10.5px',
                                fontWeight: 700,
                                cursor: 'pointer',
                            }}
                        >
                            Reset
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => setShowSliders((s) => !s)}
                        style={{
                            padding: '3px 9px',
                            borderRadius: '999px',
                            border: '1px solid #d8ccf0',
                            background: showSliders ? '#571c86' : '#ffffff',
                            color: showSliders ? '#ffffff' : '#571c86',
                            fontSize: '10.5px',
                            fontWeight: 700,
                            cursor: 'pointer',
                        }}
                    >
                        {showSliders ? 'Hide Sliders' : 'Sliders'}
                    </button>
                </div>
            </div>

            {/* 1-Tap Pro Color Grades */}
            <div
                style={{
                    display: 'flex',
                    gap: '6px',
                    overflowX: 'auto',
                    paddingBottom: '2px',
                    WebkitOverflowScrolling: 'touch',
                }}
            >
                {PHOTO_FINISH_PRESETS.map((preset) => {
                    const active = value.presetId === preset.id;
                    return (
                        <button
                            key={preset.id}
                            type="button"
                            onClick={() => applyPreset(preset)}
                            style={{
                                flexShrink: 0,
                                padding: '6px 10px',
                                borderRadius: '999px',
                                border: active ? '1.5px solid #571c86' : '1px solid #e4dcf2',
                                background: active ? '#571c86' : '#ffffff',
                                color: active ? '#ffffff' : '#374151',
                                fontSize: '11.5px',
                                fontWeight: 700,
                                cursor: 'pointer',
                                whiteSpace: 'nowrap',
                            }}
                        >
                            {preset.label}
                        </button>
                    );
                })}
            </div>

            {/* Optional Fine-Tune Lightroom Sliders */}
            {showSliders && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 12px', paddingTop: '4px' }}>
                    {[
                        { key: 'exposure' as const, label: '☀️ Exposure', min: -20, max: 25 },
                        { key: 'contrast' as const, label: '⚡ Contrast', min: -15, max: 30 },
                        { key: 'warmth' as const, label: '🌅 Warmth', min: -20, max: 30 },
                        { key: 'vibrance' as const, label: '🎨 Vibrance', min: -20, max: 35 },
                    ].map((s) => (
                        <label key={s.key} style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', fontWeight: 700, color: '#4b5563' }}>
                                <span>{s.label}</span>
                                <span style={{ color: '#571c86' }}>{value[s.key] > 0 ? `+${value[s.key]}` : value[s.key]}</span>
                            </div>
                            <input
                                type="range"
                                min={s.min}
                                max={s.max}
                                value={value[s.key]}
                                onChange={(e) => updateSlider(s.key, Number(e.target.value))}
                                style={{ width: '100%', accentColor: '#571c86', margin: 0 }}
                            />
                        </label>
                    ))}
                </div>
            )}
        </div>
    );
};
