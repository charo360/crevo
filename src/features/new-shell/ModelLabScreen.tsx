import React, { FC, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'react-toastify';
import { apiRequest } from '../../lib/api';
import { optimizeImage } from '../../core/processors/image/imageProcessor';

interface LabModel {
    id: string;
    model: string;
    label: string;
    note: string;
}

const LAB_MODELS: LabModel[] = [
    {
        id: 'control',
        model: 'fal:microsoft/mai-image-2.7/auto',
        label: 'Current engine',
        note: 'MAI Image 2.7 — what users get today (baseline).',
    },
    {
        id: 'flux3',
        model: 'fal:blackforestlabs/flux-3/edit-image',
        label: 'FLUX 3',
        note: 'BFL FLUX 3 edit — ~$0.05/MP.',
    },
    {
        id: 'sunburst',
        model: 'fal:openai/gpt-image-2.5/sunburst/edit',
        label: 'GPT Image 2.5 Sunburst',
        note: 'OpenAI quality tier — ~$0.13/image at high.',
    },
    {
        id: 'nb3',
        model: 'fal:google/nano-banana-3/edit',
        label: 'Nano Banana 3',
        note: 'Google image edit — ~$0.04/image, ~3x faster.',
    },
    {
        id: 'gpt2',
        model: 'fal:openai/gpt-image-2/edit',
        label: 'GPT Image 2',
        note: 'OpenAI previous-gen edit — ~$0.03–0.13/image.',
    },
    {
        id: 'seedream',
        model: 'fal:fal-ai/bytedance/seedream/v4/edit',
        label: 'Seedream 4',
        note: 'ByteDance image edit — ~$0.04/image.',
    },
];

const DEFAULT_PROMPT = `Create a scroll-stopping 4:5 Instagram post (mobile-first, looks native in the feed).

SCENE: A warm, sunlit artisan bakery counter in the early morning. A woman in her early 30s with natural curly hair and a linen apron stands behind the counter holding the product from the reference, smiling gently at the camera. Croissants and sourdough loaves in soft-focus behind her. Steam rising from a coffee cup.

PRODUCT: The product in the reference photo must appear physically in her hand, packaging and label exactly as shown — same typography, same colors, same proportions. Never a lookalike.

ON-IMAGE TEXT: "REAL INGREDIENTS. REAL MORNING." — bold condensed serif, cream white, placed top-left with a soft warm shadow. Legible at phone size. No other text.

STYLE: Photorealistic editorial photography, shallow depth of field, warm golden light, 35mm lens, natural skin texture, no plastic AI sheen. Feels like a real small-business brand post, not a stock ad.`;

interface RefImage {
    base64: string;
    mimeType: string;
    label: string;
}

type LabStatus = 'idle' | 'running' | 'done' | 'error';

interface LabResult {
    status: LabStatus;
    imageUrl?: string;
    error?: string;
    ms?: number;
    modelReturned?: string;
}

const errText = (err: any): string => String(err?.message || err || 'Generation failed');

export const ModelLabScreen: FC = () => {
    const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
    const [scene, setScene] = useState<RefImage | null>(null);
    const [product, setProduct] = useState<RefImage | null>(null);
    const [selected, setSelected] = useState<string[]>(['control', 'flux3', 'sunburst', 'gpt2', 'seedream']);
    const [results, setResults] = useState<Record<string, LabResult>>({});
    const [busy, setBusy] = useState(false);
    const sceneInputRef = useRef<HTMLInputElement>(null);
    const productInputRef = useRef<HTMLInputElement>(null);

    const handleUpload = async (
        file: File | undefined,
        setter: (img: RefImage | null) => void,
        label: string
    ) => {
        if (!file) return;
        try {
            const dataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(String(reader.result || ''));
                reader.onerror = reject;
                reader.readAsDataURL(file);
            });
            const [head, body] = dataUrl.split(',');
            const mimeType = head.replace(/^data:/, '').replace(/;base64$/, '') || 'image/jpeg';
            const optimized = await optimizeImage(body, mimeType, {
                maxWidth: 1280,
                maxHeight: 1280,
                maxSizeKB: 450,
            });
            setter({ base64: optimized.base64, mimeType: optimized.mimeType, label });
        } catch {
            toast.error('Could not read that image.');
        }
    };

    const toggleModel = (id: string) => {
        setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    };

    const runLab = async () => {
        if (busy) return;
        if (!scene && !product) {
            toast.error('Add at least one reference image first.');
            return;
        }
        if (!prompt.trim()) {
            toast.error('The prompt is empty.');
            return;
        }
        if (selected.length === 0) {
            toast.error('Pick at least one model.');
            return;
        }

        setBusy(true);
        setResults(
            Object.fromEntries(selected.map((id) => [id, { status: 'running' as LabStatus }]))
        );

        const parts: any[] = [];
        if (scene) {
            parts.push({ text: 'REFERENCE IMAGE A — PERSON / SCENE (preserve identity, face, hair and setting):' });
            parts.push({ inlineData: { data: scene.base64, mimeType: scene.mimeType } });
        }
        if (product) {
            parts.push({ text: 'REFERENCE IMAGE B — PRODUCT (reproduce packaging, label and colors exactly):' });
            parts.push({ inlineData: { data: product.base64, mimeType: product.mimeType } });
        }
        parts.push({ text: prompt.trim() });

        await Promise.all(
            selected.map(async (id) => {
                const lap = LAB_MODELS.find((m) => m.id === id)!;
                const started = Date.now();
                try {
                    const res = await apiRequest<any>('/api/ai/generate', {
                        method: 'POST',
                        body: JSON.stringify({
                            model: lap.model,
                            contents: { parts },
                            config: { responseModalities: ['IMAGE'], aspectRatio: '4:5' },
                        }),
                    });
                    const inline = res?.candidates?.[0]?.content?.parts?.find((p: any) => p?.inlineData)?.inlineData;
                    if (!inline?.data) throw new Error(res?.text || 'No image returned');
                    setResults((prev) => ({
                        ...prev,
                        [id]: {
                            status: 'done',
                            imageUrl: `data:${inline.mimeType || 'image/png'};base64,${inline.data}`,
                            ms: Date.now() - started,
                            modelReturned: String(res?.model || lap.model),
                        },
                    }));
                } catch (err: any) {
                    setResults((prev) => ({
                        ...prev,
                        [id]: { status: 'error', error: errText(err), ms: Date.now() - started },
                    }));
                }
            })
        );
        setBusy(false);
    };

    return (
        <div style={{ maxWidth: '960px', margin: '0 auto', padding: '18px 16px 96px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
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
                        Model Quality Lab
                    </h1>
                    <p style={{ margin: 0, fontSize: '13.5px', color: '#4b5563' }}>
                        Run one prompt + the same reference photos through every engine and compare side by side.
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

            <div
                style={{
                    marginTop: '16px',
                    background: '#ffffff',
                    borderRadius: '14px',
                    border: '1px solid #e4dcf2',
                    padding: '14px 16px',
                }}
            >
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                    <button
                        type="button"
                        onClick={() => sceneInputRef.current?.click()}
                        style={{
                            padding: '8px 14px',
                            borderRadius: '10px',
                            border: '1.5px dashed #c4b5fd',
                            background: scene ? '#f5f0ff' : '#ffffff',
                            color: '#4c1d95',
                            fontWeight: 700,
                            fontSize: '13px',
                            cursor: 'pointer',
                        }}
                    >
                        {scene ? '✓ Scene / person photo' : '+ Scene / person photo'}
                    </button>
                    <button
                        type="button"
                        onClick={() => productInputRef.current?.click()}
                        style={{
                            padding: '8px 14px',
                            borderRadius: '10px',
                            border: '1.5px dashed #c4b5fd',
                            background: product ? '#f5f0ff' : '#ffffff',
                            color: '#4c1d95',
                            fontWeight: 700,
                            fontSize: '13px',
                            cursor: 'pointer',
                        }}
                    >
                        {product ? '✓ Product photo' : '+ Product photo'}
                    </button>
                    <input
                        ref={sceneInputRef}
                        type="file"
                        accept="image/*"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                            void handleUpload(e.target.files?.[0], setScene, 'scene');
                            e.target.value = '';
                        }}
                    />
                    <input
                        ref={productInputRef}
                        type="file"
                        accept="image/*"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                            void handleUpload(e.target.files?.[0], setProduct, 'product');
                            e.target.value = '';
                        }}
                    />
                </div>

                {(scene || product) && (
                    <div style={{ display: 'flex', gap: '8px', marginTop: '10px' }}>
                        {[scene, product].filter(Boolean).map((img, i) => (
                            <img
                                key={i}
                                src={`data:${img!.mimeType};base64,${img!.base64}`}
                                alt={img!.label}
                                style={{ width: '64px', height: '64px', objectFit: 'cover', borderRadius: '10px', border: '1px solid #e4dcf2' }}
                            />
                        ))}
                    </div>
                )}

                <textarea
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    rows={8}
                    style={{
                        width: '100%',
                        marginTop: '12px',
                        padding: '10px 12px',
                        borderRadius: '10px',
                        border: '1px solid #d8ccf0',
                        fontSize: '13px',
                        lineHeight: 1.5,
                        fontFamily: 'inherit',
                        resize: 'vertical',
                        boxSizing: 'border-box',
                    }}
                />

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '12px' }}>
                    {LAB_MODELS.map((m) => {
                        const on = selected.includes(m.id);
                        return (
                            <button
                                key={m.id}
                                type="button"
                                onClick={() => toggleModel(m.id)}
                                title={m.note}
                                style={{
                                    padding: '8px 12px',
                                    borderRadius: '999px',
                                    border: on ? '1.5px solid #571c86' : '1.5px solid #d8ccf0',
                                    background: on ? '#571c86' : '#ffffff',
                                    color: on ? '#ffffff' : '#4c1d95',
                                    fontWeight: 700,
                                    fontSize: '12.5px',
                                    cursor: 'pointer',
                                }}
                            >
                                {on ? '✓ ' : ''}{m.label}
                            </button>
                        );
                    })}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginTop: '14px' }}>
                    <button
                        type="button"
                        onClick={runLab}
                        disabled={busy}
                        style={{
                            padding: '11px 18px',
                            borderRadius: '12px',
                            border: 'none',
                            background: busy ? '#c4b5fd' : '#571c86',
                            color: '#ffffff',
                            fontWeight: 800,
                            fontSize: '14px',
                            cursor: busy ? 'default' : 'pointer',
                        }}
                    >
                        {busy ? 'Running engines…' : `Run ${selected.length} model${selected.length === 1 ? '' : 's'}`}
                    </button>
                    <span style={{ fontSize: '12px', color: '#6b7280' }}>
                        Each selected model is one paid fal call. Start with 2–3.
                    </span>
                </div>
            </div>

            <div
                style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                    gap: '12px',
                    marginTop: '16px',
                }}
            >
                {LAB_MODELS.filter((m) => results[m.id]).map((m) => {
                    const r = results[m.id];
                    return (
                        <div
                            key={m.id}
                            style={{
                                background: '#ffffff',
                                borderRadius: '14px',
                                border: '1px solid #e4dcf2',
                                padding: '12px 14px',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '8px',
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
                                <strong style={{ fontSize: '13.5px', color: '#111827' }}>{m.label}</strong>
                                <span style={{ fontSize: '11.5px', color: '#6b7280', whiteSpace: 'nowrap' }}>
                                    {r.status === 'running' ? 'generating…' : r.ms ? `${(r.ms / 1000).toFixed(1)}s` : ''}
                                </span>
                            </div>
                            {r.status === 'done' && r.imageUrl && (
                                <>
                                    <img
                                        src={r.imageUrl}
                                        alt={m.label}
                                        style={{ width: '100%', borderRadius: '10px', display: 'block' }}
                                    />
                                    <a
                                        href={r.imageUrl}
                                        download={`model-lab-${m.id}.png`}
                                        style={{ fontSize: '12.5px', color: '#571c86', fontWeight: 700 }}
                                    >
                                        Download →
                                    </a>
                                </>
                            )}
                            {r.status === 'running' && (
                                <div
                                    style={{
                                        aspectRatio: '4 / 5',
                                        borderRadius: '10px',
                                        background: 'linear-gradient(135deg, #f5f0ff, #ede9fe)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        color: '#7c3aed',
                                        fontSize: '12.5px',
                                        fontWeight: 700,
                                    }}
                                >
                                    Working…
                                </div>
                            )}
                            {r.status === 'error' && (
                                <div style={{ fontSize: '12.5px', color: '#b91c1c', lineHeight: 1.45 }}>{r.error}</div>
                            )}
                            <div style={{ fontSize: '11px', color: '#9ca3af' }}>{m.note}</div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};
