import React, { FC, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { BENCHMARK_LOOKS, BenchmarkLook, pickBenchmarks } from './marketBenchmarks';

const pad = (n: number) => String(n).padStart(2, '0');
const todayKey = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const LookCard: FC<{ look: BenchmarkLook; today?: boolean }> = ({ look, today }) => (
    <div
        style={{
            background: '#ffffff',
            borderRadius: '14px',
            border: today ? '2px solid #9333ea' : '1px solid #e4dcf2',
            padding: '14px 16px',
        }}
    >
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'baseline' }}>
            <strong style={{ fontSize: '14.5px', color: '#111827' }}>{look.title}</strong>
            <span
                style={{
                    padding: '2px 8px',
                    borderRadius: '999px',
                    background: '#f3e8ff',
                    color: '#571c86',
                    fontSize: '10.5px',
                    fontWeight: 800,
                    whiteSpace: 'nowrap',
                }}
            >
                {look.category}
            </span>
        </div>
        <p style={{ margin: '6px 0 4px', fontSize: '13px', color: '#374151', lineHeight: 1.45 }}>{look.topic}</p>
        <p style={{ margin: 0, fontSize: '12.5px', color: '#6b7280', lineHeight: 1.45 }}>
            {look.headline ? `On-image text: “${look.headline}” · ` : 'No text on image · '}Why it works: {look.why}
        </p>
    </div>
);

export const BenchmarkLooksScreen: FC = () => {
    const [mode, setMode] = useState<'creator' | 'business'>('creator');
    const dayKey = useMemo(todayKey, []);
    const todayPicks = useMemo(() => pickBenchmarks(mode, dayKey, 3), [mode, dayKey]);
    const rest = useMemo(
        () => BENCHMARK_LOOKS.filter((b) => b.mode === mode && !todayPicks.some((p) => p.id === b.id)),
        [mode, todayPicks]
    );

    return (
        <div style={{ maxWidth: '860px', margin: '0 auto', padding: '18px 16px 96px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '6px' }}>
                <div>
                    <span
                        style={{
                            padding: '3px 10px',
                            borderRadius: '999px',
                            background: '#f3e8ff',
                            color: '#571c86',
                            fontSize: '11.5px',
                            fontWeight: 800,
                        }}
                    >
                        INTERNAL · NOT SHOWN TO USERS
                    </span>
                    <h1 style={{ margin: '8px 0 2px', fontSize: 'clamp(1.35rem, 3vw, 1.75rem)', fontWeight: 800, color: '#111827' }}>
                        Market Quality Bar
                    </h1>
                    <p style={{ margin: 0, fontSize: '13.5px', color: '#4b5563' }}>
                        Reference looks that set the bar for Today’s ideas. The engine sees three of these each day as examples — never as templates.
                    </p>
                </div>
                <Link
                    to="/app/today"
                    style={{
                        padding: '8px 14px',
                        borderRadius: '10px',
                        border: '1px solid #d8ccf0',
                        background: '#ffffff',
                        color: '#4c1d95',
                        fontWeight: 700,
                        fontSize: '13px',
                        textDecoration: 'none',
                        whiteSpace: 'nowrap',
                    }}
                >
                    ← Today
                </Link>
            </div>

            <div style={{ display: 'flex', gap: '8px', margin: '14px 0' }}>
                {(['creator', 'business'] as const).map((m) => (
                    <button
                        key={m}
                        type="button"
                        onClick={() => setMode(m)}
                        style={{
                            padding: '8px 14px',
                            borderRadius: '999px',
                            border: mode === m ? '1.5px solid #571c86' : '1.5px solid #d8ccf0',
                            background: mode === m ? '#571c86' : '#ffffff',
                            color: mode === m ? '#ffffff' : '#4c1d95',
                            fontWeight: 700,
                            fontSize: '13px',
                            cursor: 'pointer',
                        }}
                    >
                        {m === 'creator' ? '🙋 Creator' : '🏪 Business'}
                    </button>
                ))}
            </div>

            <h2 style={{ margin: '18px 0 8px', fontSize: '15px', fontWeight: 800, color: '#111827' }}>
                In today’s engine prompt
            </h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {todayPicks.map((look) => (
                    <LookCard key={look.id} look={look} today />
                ))}
            </div>

            <h2 style={{ margin: '22px 0 8px', fontSize: '15px', fontWeight: 800, color: '#111827' }}>
                Full library ({rest.length + todayPicks.length})
            </h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {rest.map((look) => (
                    <LookCard key={look.id} look={look} />
                ))}
            </div>
        </div>
    );
};
