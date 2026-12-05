import React, { FC } from 'react';
import { PreferencesState } from '../../types';
import { Module } from './Module';
import { ICONS, VIBE_STYLES } from '../../constants';

interface DesignPreferencesModuleProps {
    preferences: PreferencesState;
    onPreferencesChange: (p: PreferencesState) => void;
}

const VIRAL_STYLE_CARDS = [
    {
        id: 'mrbeast',
        label: 'MrBeast Pop',
        emoji: '🔥',
        bg: 'linear-gradient(135deg, #2563eb 0%, #f97316 100%)',
        accent: '#fef08a',
        style: 'MrBeast High-Contrast Viral Pop — punchy studio lighting, vibrant saturated color pop, bold impact typography',
        drama: 5,
    },
    {
        id: 'ali_abdaal',
        label: 'Clean Studio',
        emoji: '✨',
        bg: 'linear-gradient(135deg, #1e293b 0%, #0f766e 100%)',
        accent: '#99f6e4',
        style: 'Ali Abdaal Clean Studio — soft warm key light, crisp minimal composition, airy modern creator desk feel',
        drama: 2,
    },
    {
        id: 'documentary',
        label: 'Documentary',
        emoji: '🎬',
        bg: 'linear-gradient(135deg, #09090b 0%, #991b1b 100%)',
        accent: '#fca5a5',
        style: 'Netflix Documentary Dark — dramatic moody cinematic shadows, high-contrast rim light, tense editorial storytelling',
        drama: 5,
    },
    {
        id: 'podcast',
        label: 'Podcast Glow',
        emoji: '🎙️',
        bg: 'linear-gradient(135deg, #3b0764 0%, #c2410c 100%)',
        accent: '#fdba74',
        style: 'Warm Podcast Studio — rich amber & deep purple studio backlighting, intimate authentic conversation energy',
        drama: 3,
    },
    {
        id: 'luxury',
        label: 'Dark Luxury',
        emoji: '🖤',
        bg: 'linear-gradient(135deg, #18181b 0%, #3f3f46 100%)',
        accent: '#fde68a',
        style: 'Luxury Editorial Minimal — sleek obsidian tones, subtle warm gold highlights, refined magazine typography',
        drama: 3,
    },
    {
        id: 'tech',
        label: 'Tech Crisp',
        emoji: '💻',
        bg: 'linear-gradient(135deg, #111827 0%, #dc2626 100%)',
        accent: '#ffffff',
        style: 'MKBHD Tech Minimal — razor-sharp matte dark aesthetic, crisp rim light, ultra-clean geometric composition',
        drama: 4,
    },
];

export const DesignPreferencesModule: FC<DesignPreferencesModuleProps> = ({ preferences, onPreferencesChange }) => {
    const styleOptions = VIBE_STYLES.includes(preferences.style)
        ? VIBE_STYLES
        : [preferences.style, ...VIBE_STYLES];

    return (
        <Module icon={ICONS.PREFERENCES} title="Design Preferences">
            <div className="form-group">
                <label>1-Click Proven Viral Styles</label>
                <div
                    style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                        gap: '7px',
                        marginTop: '4px',
                    }}
                >
                    {VIRAL_STYLE_CARDS.map((card) => {
                        const active = preferences.style === card.style;
                        return (
                            <button
                                key={card.id}
                                type="button"
                                onClick={() =>
                                    onPreferencesChange({
                                        ...preferences,
                                        style: card.style,
                                        drama: card.drama,
                                    })
                                }
                                style={{
                                    padding: '7px 8px',
                                    borderRadius: '10px',
                                    border: active ? '2px solid #571c86' : '1px solid #e5e7eb',
                                    background: active ? '#faf5ff' : '#ffffff',
                                    cursor: 'pointer',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    alignItems: 'flex-start',
                                    gap: '5px',
                                    textAlign: 'left',
                                }}
                            >
                                <div
                                    style={{
                                        width: '100%',
                                        height: '20px',
                                        borderRadius: '6px',
                                        background: card.bg,
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        padding: '0 6px',
                                        boxSizing: 'border-box',
                                    }}
                                >
                                    <span style={{ fontSize: '11px' }}>{card.emoji}</span>
                                    <span
                                        style={{
                                            width: '16px',
                                            height: '4px',
                                            borderRadius: '999px',
                                            background: card.accent,
                                        }}
                                    />
                                </div>
                                <span
                                    style={{
                                        fontSize: '11.5px',
                                        fontWeight: 800,
                                        color: active ? '#571c86' : '#1f2937',
                                        whiteSpace: 'nowrap',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        width: '100%',
                                    }}
                                >
                                    {card.label}
                                </span>
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className="form-group">
                <label>Style</label>
                <select
                    value={preferences.style}
                    onChange={(e) => onPreferencesChange({ ...preferences, style: e.target.value })}
                >
                    {styleOptions.map((style) => (
                        <option key={style} value={style}>
                            {style.length > 42 ? `${style.slice(0, 40)}…` : style}
                        </option>
                    ))}
                </select>
            </div>

            <div className="form-group">
                <label>Visual Drama ({preferences.drama}/5)</label>
                <input
                    type="range"
                    min={1}
                    max={5}
                    step={1}
                    value={preferences.drama}
                    onChange={(e) => onPreferencesChange({ ...preferences, drama: Number(e.target.value) })}
                />
            </div>

            <div className="form-group">
                <label>Variations</label>
                <select
                    value={preferences.variations}
                    onChange={(e) => onPreferencesChange({ ...preferences, variations: Number(e.target.value) })}
                >
                    <option value={1}>1 Variation (Fastest / Lowest Cost)</option>
                    <option value={2}>2 Variations</option>
                    <option value={3}>3 Variations</option>
                    <option value={4}>4 Variations</option>
                    <option value={5}>5 Variations</option>
                </select>
            </div>
        </Module>
    );
};
