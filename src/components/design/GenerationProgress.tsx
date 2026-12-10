import React, { FC } from 'react';

export interface GenerationProgressProps {
    title: string;
    stages: string[];
    currentStep: number;
    elapsedSec?: number;
    footnote?: string;
    compact?: boolean;
    style?: React.CSSProperties;
}

export const GenerationProgress: FC<GenerationProgressProps> = ({
    title,
    stages,
    currentStep,
    elapsedSec = 0,
    footnote = 'this includes a quality check',
    compact = false,
    style,
}) => (
    <div
        style={{
            minHeight: compact ? undefined : '340px',
            width: '100%',
            maxWidth: compact ? undefined : '420px',
            borderRadius: '12px',
            background: 'linear-gradient(135deg, #faf7ff 0%, #f3e8ff 100%)',
            border: '1px dashed #c4b5fd',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: compact ? '18px' : '24px',
            textAlign: 'center',
            color: '#571c86',
            ...style,
        }}
    >
        <div className="spinner" style={{ marginBottom: '12px' }} />
        <strong style={{ fontSize: '15px' }}>{title}</strong>
        <div
            style={{
                marginTop: '16px',
                width: '100%',
                maxWidth: '270px',
                display: 'grid',
                gap: '9px',
                textAlign: 'left',
            }}
        >
            {stages.map((label, idx) => {
                const done = currentStep > idx;
                const active = currentStep === idx;
                return (
                    <div
                        key={label}
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '9px',
                            fontSize: '12.5px',
                            fontWeight: active ? 700 : 500,
                            color: done ? '#15803d' : active ? '#571c86' : '#a1a1aa',
                        }}
                    >
                        <span
                            style={{
                                width: '18px',
                                height: '18px',
                                borderRadius: '50%',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: '11px',
                                background: done ? '#dcfce7' : active ? '#f3e8ff' : '#f4f4f5',
                                color: done ? '#15803d' : '#7e22ce',
                                flexShrink: 0,
                            }}
                        >
                            {done ? '✓' : active ? '●' : ''}
                        </span>
                        {label}
                    </div>
                );
            })}
        </div>
        <span style={{ fontSize: '12px', color: '#6b7280', marginTop: '14px' }}>
            {elapsedSec > 0 ? `${elapsedSec}s — ${footnote}` : `Hang tight — ${footnote}`}
        </span>
    </div>
);
