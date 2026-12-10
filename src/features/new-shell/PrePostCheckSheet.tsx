import React, { FC, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fileToBase64 } from '../../shared/utils/image-utils';
import { optimizeImageForAI } from '../../core/processors/image';
import {
    PHOTO_CHECK_PASS_MARK,
    PHOTO_CHECK_SOLID_MARK,
    getPhotoCheckTone,
    runPhotoCheck,
} from '../../lib/photoCheck';
import type { PhotoCheckResult } from '../../lib/photoCheck';
import { setCheckHandoff } from './checkHandoff';

interface PrePostCheckSheetProps {
    open: boolean;
    onClose: () => void;
}

interface PreparedImage {
    base64: string;
    mimeType: string;
}

export const PrePostCheckSheet: FC<PrePostCheckSheetProps> = ({ open, onClose }) => {
    const navigate = useNavigate();
    const fileRef = useRef<HTMLInputElement>(null);
    const previewUrlRef = useRef<string>('');
    const [previewUrl, setPreviewUrl] = useState('');
    const [image, setImage] = useState<PreparedImage | null>(null);
    const [context, setContext] = useState('');
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<PhotoCheckResult | null>(null);
    const [error, setError] = useState('');

    useEffect(() => {
        return () => {
            if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
        };
    }, []);

    const reset = () => {
        if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = '';
        setPreviewUrl('');
        setImage(null);
        setContext('');
        setResult(null);
        setError('');
        setBusy(false);
    };

    const handlePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        setError('');
        setResult(null);
        try {
            const { base64, mimeType } = await fileToBase64(file);
            const optimized = await optimizeImageForAI(base64, mimeType);
            // Preview the converted bytes, not the original file: a HEIC object URL
            // renders as a broken image in browsers that cannot decode HEIC.
            if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
            previewUrlRef.current = '';
            setPreviewUrl(`data:${optimized.mimeType};base64,${optimized.base64}`);
            setImage({ base64: optimized.base64, mimeType: optimized.mimeType });
        } catch (err: any) {
            setError(err?.message || 'Could not read that photo. Try a JPG or PNG.');
        }
    };

    const runCheck = async () => {
        if (!image || busy) return;
        setBusy(true);
        setError('');
        try {
            setResult(await runPhotoCheck(image, context.trim()));
            // Only a completed check counts as the plan's "Check" step.
            window.dispatchEvent(new CustomEvent('crevo:check-complete'));
        } catch (err: any) {
            setError(err?.message || 'The check did not go through. Try again in a moment.');
        } finally {
            setBusy(false);
        }
    };

    const upsell = (seed: Record<string, unknown>) => {
        if (!image || !result) return;
        const checkedImage = {
            id: `check_src_${Date.now()}`,
            url: `data:${image.mimeType};base64,${image.base64}`,
            base64: image.base64,
            mimeType: image.mimeType,
        };
        const brief = { ...result, context: context.trim() };
        // Navigating to the route we are already on does nothing, so hand the
        // seed over in place and let Daily Post apply it live.
        if (window.location.pathname === '/app/create/daily-post') {
            onClose();
            reset();
            window.dispatchEvent(
                new CustomEvent('crevo:dailypost-apply', {
                    detail: { seed, image: checkedImage, brief },
                })
            );
            return;
        }
        setCheckHandoff(checkedImage, brief);
        try {
            sessionStorage.setItem('crevo.dailyPost.seed', JSON.stringify(seed));
        } catch {
            // ignore storage errors
        }
        onClose();
        reset();
        navigate('/app/create/daily-post');
    };

    const tone = result ? getPhotoCheckTone(result.score) : 'ok';

    return (
        <>
            <div
                className={`ns-sheet-backdrop ${open ? 'open' : ''}`}
                onClick={onClose}
                aria-hidden="true"
            />
            <div
                className={`ns-sheet ns-check ${open ? 'open' : ''}`}
                role="dialog"
                aria-modal="true"
                aria-label="Pre-Post Check"
            >
                <div className="ns-sheet-handle" />
                <button type="button" className="ns-sheet-close" onClick={onClose} aria-label="Close">
                    ✕
                </button>
                <h2 className="ns-sheet-title">Pre-Post Check</h2>
                <p className="ns-sheet-sub">Free · see if your post will stop the scroll before you publish it.</p>

                <input ref={fileRef} type="file" accept="image/*" hidden onChange={handlePick} />

                {!previewUrl ? (
                    <button type="button" className="ns-check-drop" onClick={() => fileRef.current?.click()}>
                        <span className="ns-check-drop-emoji" aria-hidden="true">🖼️</span>
                        <strong>Add the photo you want to post</strong>
                        <span>JPG, PNG, WebP or HEIC — a photo from your camera roll or another app</span>
                    </button>
                ) : (
                    <div className="ns-check-preview">
                        <img src={previewUrl} alt="The post being checked" />
                        <button type="button" className="ns-check-change" onClick={() => fileRef.current?.click()}>
                            Change photo
                        </button>
                    </div>
                )}

                {image && !result && (
                    <>
                        <label className="ns-check-label" htmlFor="ns-check-context">
                            Caption or context <span>optional</span>
                        </label>
                        <input
                            id="ns-check-context"
                            className="ns-check-input"
                            value={context}
                            onChange={(e) => setContext(e.target.value)}
                            placeholder="e.g. Leg day done — what I eat after"
                            maxLength={140}
                            disabled={busy}
                        />
                        <button
                            type="button"
                            className="ns-primary-btn ns-check-btn"
                            onClick={runCheck}
                            disabled={busy}
                        >
                            {busy ? 'Checking…' : 'Check my post — free'}
                        </button>
                        {busy && <p className="ns-check-busy">Scoring the hook, text and photo quality…</p>}
                    </>
                )}

                {error && <p className="ns-check-error">{error}</p>}

                {result && (
                    <div className="ns-check-result">
                        <div className={`ns-check-score tone-${tone}`}>
                            <strong>{result.score}</strong>
                            <span>/100</span>
                        </div>
                        <p className="ns-check-legend">
                            {`${PHOTO_CHECK_PASS_MARK}+ turns green and passes · ${PHOTO_CHECK_SOLID_MARK}–${PHOTO_CHECK_PASS_MARK - 1} is close · under ${PHOTO_CHECK_SOLID_MARK} needs work`}
                        </p>
                        {result.verdict && <p className="ns-check-verdict">{result.verdict}</p>}

                        {result.strengths.length > 0 && (
                            <ul className="ns-check-list ns-check-good">
                                {result.strengths.map((s, i) => (
                                    <li key={`s-${i}`}>
                                        <span aria-hidden="true">✓</span>
                                        {s}
                                    </li>
                                ))}
                            </ul>
                        )}

                        {result.fixes.length > 0 && (
                            <>
                                <p className="ns-check-list-title">Fix before posting</p>
                                <ul className="ns-check-list ns-check-fix">
                                    {result.fixes.map((s, i) => (
                                        <li key={`f-${i}`}>
                                            <span aria-hidden="true">→</span>
                                            {s}
                                        </li>
                                    ))}
                                </ul>
                            </>
                        )}

                        {result.captionTip && (
                            <div className="ns-check-caption">
                                <span>First-line caption</span>
                                <p>“{result.captionTip}”</p>
                            </div>
                        )}

                        {result.score < PHOTO_CHECK_PASS_MARK && (
                            <div className="ns-check-upsell">
                                <p>
                                    <strong>Want the stronger version?</strong> Crevo rebuilds the photo using
                                    this exact check — no extra steps.
                                </p>
                                <div className="ns-check-upsell-actions">
                                    <button
                                        type="button"
                                        className="ns-primary-btn"
                                        onClick={() =>
                                            upsell({
                                                dailyMode: 'create',
                                                autoGenerate: true,
                                                ...(context.trim() ? { topic: context.trim() } : {}),
                                            })
                                        }
                                    >
                                        Rebuild this photo →
                                    </button>
                                    <button
                                        type="button"
                                        className="ns-ghost-btn"
                                        onClick={() => upsell({ dailyMode: 'retouch', autoGenerate: true })}
                                    >
                                        Retouch this photo
                                    </button>
                                </div>
                                <p className="ns-check-upsell-sub">
                                    Rebuild makes a fresh, stronger shot. Retouch polishes your original.
                                </p>
                            </div>
                        )}

                        <div className="ns-check-actions">
                            <button type="button" className="ns-ghost-btn" onClick={reset}>
                                Check another photo
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </>
    );
};
