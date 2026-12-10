import React, { FC } from 'react';
import { DesignResult, Platform, ImageAsset, ResizeOption } from '../../types';
import { ICONS } from '../../constants';
import { DesignResults } from '../design/DesignResults';
import { GenerationProgress } from '../design/GenerationProgress';

interface CanvasProps {
    results: DesignResult[];
    isGenerating: boolean;
    platform: Platform;
    generationTitle?: string;
    generationStages?: string[];
    generationStep?: number;
    generationElapsedSec?: number;
    onEdit: (result: DesignResult) => void;
    onAiEdit: (image: ImageAsset) => void;
    onUpscale: (image: ImageAsset) => void;
    onDownload: (image: ImageAsset) => void;
    onPreview: (image: ImageAsset) => void;
    onAdapt: (image: ImageAsset, option: ResizeOption) => void;
    onClearCanvas?: () => void;
    onOpenLaunchPack?: () => void;
}

export const Canvas: FC<CanvasProps> = ({ 
    results, 
    isGenerating, 
    platform, 
    generationTitle,
    generationStages,
    generationStep,
    generationElapsedSec,
    onEdit, 
    onAiEdit, 
    onUpscale, 
    onDownload, 
    onPreview, 
    onAdapt, 
    onClearCanvas,
    onOpenLaunchPack
}) => (
    <main className="canvas-area">
        {isGenerating ? (
            <div className="canvas-placeholder">
                <GenerationProgress
                    title={generationTitle || 'Designing your visuals...'}
                    stages={generationStages || ['Creating your design', 'Quality & text audit', 'Scoring clickability']}
                    currentStep={generationStep ?? 0}
                    elapsedSec={generationElapsedSec ?? 0}
                />
            </div>
        ) : results.length > 0 ? (
            <div style={{ width: '100%' }}>
                {onClearCanvas && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                        <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-secondary, #5e5a67)' }}>
                            {results.length} {results.length === 1 ? 'Design' : 'Designs'} on Canvas
                        </span>
                        <button
                            type="button"
                            onClick={onClearCanvas}
                            style={{
                                padding: '6px 13px',
                                borderRadius: '8px',
                                border: '1px solid var(--border-color, #e4dcf2)',
                                background: 'var(--surface-1, #ffffff)',
                                color: 'var(--text-secondary, #5e5a67)',
                                fontSize: '12.5px',
                                fontWeight: 600,
                                cursor: 'pointer',
                            }}
                        >
                            Clear Canvas
                        </button>
                    </div>
                )}
                <DesignResults 
                    results={results} 
                    platform={platform} 
                    onEdit={onEdit} 
                    onAiEdit={onAiEdit} 
                    onUpscale={onUpscale} 
                    onDownload={onDownload} 
                    onPreview={onPreview} 
                    onAdapt={onAdapt} 
                />
            </div>
        ) : (
            <div className="canvas-placeholder">
                {ICONS.GENERATE}
                <h2>AI Design Studio</h2>
                <p>Your generated designs will appear here. Configure your options in the sidebar and click "Generate".</p>
                {onOpenLaunchPack && (
                    <button
                        type="button"
                        onClick={onOpenLaunchPack}
                        style={{
                            marginTop: '14px',
                            padding: '10px 18px',
                            borderRadius: '10px',
                            border: 'none',
                            background: 'linear-gradient(135deg, #571c86 0%, #9333ea 100%)',
                            color: '#ffffff',
                            fontSize: '13.5px',
                            fontWeight: 800,
                            cursor: 'pointer',
                            boxShadow: '0 6px 18px rgba(87, 28, 134, 0.25)',
                        }}
                    >
                        🚀 Get Full Launch Pack (1 Video → Everything)
                    </button>
                )}
            </div>
        )}
    </main>
);
