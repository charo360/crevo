import React, { FC, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { apiRequest } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import './new-shell.css';

const NICHES: Array<{ id: string; emoji: string; label: string; bio: string }> = [
    { id: 'modeling', emoji: '📸', label: 'Modeling', bio: 'Fashion & commercial model' },
    { id: 'fitness', emoji: '💪', label: 'Fitness', bio: 'Fitness & training content' },
    { id: 'food', emoji: '🍳', label: 'Food', bio: 'Food, cooking & recipes' },
    { id: 'fashion', emoji: '👗', label: 'Fashion', bio: 'Fashion & personal style' },
    { id: 'beauty', emoji: '💅', label: 'Beauty', bio: 'Beauty & skincare' },
    { id: 'tech', emoji: '💻', label: 'Tech', bio: 'Tech, apps & gadgets' },
    { id: 'travel', emoji: '✈️', label: 'Travel', bio: 'Travel & places' },
    { id: 'business', emoji: '📈', label: 'Business', bio: 'Business & marketing' },
    { id: 'gaming', emoji: '🎮', label: 'Gaming', bio: 'Gaming & streaming' },
    { id: 'music', emoji: '🎵', label: 'Music', bio: 'Music & performance' },
    { id: 'other', emoji: '✨', label: 'Something else', bio: '' },
];

function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read that photo.'));
        reader.readAsDataURL(file);
    });
}

function shrinkPhoto(dataUrl: string, max = 900): Promise<string> {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            const scale = Math.min(1, max / Math.max(img.width, img.height));
            if (scale >= 1 && dataUrl.length < 700_000) return resolve(dataUrl);
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            const ctx = canvas.getContext('2d');
            if (!ctx) return resolve(dataUrl);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL('image/jpeg', 0.86));
        };
        img.onerror = () => resolve(dataUrl);
        img.src = dataUrl;
    });
}

function shrinkLogo(dataUrl: string, max = 512): Promise<string> {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            const scale = Math.min(1, max / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            const ctx = canvas.getContext('2d');
            if (!ctx) return resolve(dataUrl);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const png = canvas.toDataURL('image/png');
            resolve(png.length <= 500_000 ? png : canvas.toDataURL('image/jpeg', 0.9));
        };
        img.onerror = () => resolve(dataUrl);
        img.src = dataUrl;
    });
}

export const OnboardingScreen: FC = () => {
    const { user } = useAuth();
    const navigate = useNavigate();
    const fileRef = useRef<HTMLInputElement>(null);
    const [step, setStep] = useState<1 | 2>(1);
    const [contentMode, setContentMode] = useState<'creator' | 'business'>('creator');
    const [nicheId, setNicheId] = useState('');
    const [customNiche, setCustomNiche] = useState('');
    const [name, setName] = useState('');
    const [location, setLocation] = useState('');
    const [photo, setPhoto] = useState('');
    const [logo, setLogo] = useState('');
    const [saving, setSaving] = useState(false);

    const skipKey = user?.id ? `crevo.onboarded.${user.id}` : '';
    const chosenNiche = NICHES.find((n) => n.id === nicheId);
    const nicheBio = nicheId === 'other' ? customNiche.trim() : chosenNiche?.bio || '';
    const canContinue = nicheId === 'other' ? customNiche.trim().length > 1 : !!chosenNiche;

    const skip = () => {
        if (skipKey) {
            try {
                localStorage.setItem(skipKey, '1');
            } catch {
                // ignore storage errors
            }
        }
        navigate('/app/today', { replace: true });
    };

    const pickPhoto = async (file: File | undefined) => {
        if (!file) return;
        if (!file.type.startsWith('image/')) {
            toast.error('Please choose a photo (JPG, PNG or HEIC).');
            return;
        }
        try {
            const raw = await readFileAsDataUrl(file);
            const shrunk = await shrinkPhoto(raw);
            setPhoto(shrunk);
        } catch {
            toast.error('Could not read that photo.');
        }
    };

    const pickLogo = async (file: File | undefined) => {
        if (!file) return;
        if (!file.type.startsWith('image/')) {
            toast.error('Please choose an image (PNG or JPG).');
            return;
        }
        try {
            const raw = await readFileAsDataUrl(file);
            setLogo(await shrinkLogo(raw));
        } catch {
            toast.error('Could not read that image.');
        }
    };

    const finish = async () => {
        if (!nicheBio) return;
        setSaving(true);
        try {
            const existing = await apiRequest<{ brandKit: any }>('/api/user/brand-kit').catch(() => ({ brandKit: null }));
            const bk = existing?.brandKit || {};
            const characters = Array.isArray(bk?.characters) ? bk.characters : [];
            const nextCharacters =
                contentMode === 'business'
                    ? characters
                    : photo
                      ? [
                            {
                                id: 'onb_me',
                                name: name.trim() || 'Me',
                                niche: nicheBio,
                                photos: [{ id: 'onb_me_p1', data_url: photo, mime_type: 'image/jpeg' }],
                            },
                        ]
                      : characters;
            const nextLogo = contentMode === 'business' ? logo || bk?.logo_data_url || '' : bk?.logo_data_url || '';

            await apiRequest('/api/user/brand-kit', {
                method: 'PUT',
                body: JSON.stringify({
                    channel_name: name.trim() || bk?.channel_name || '',
                    niche_bio: nicheBio,
                    location: location.trim() || bk?.location || '',
                    characters: nextCharacters,
                    face_images: Array.isArray(bk?.face_images) ? bk.face_images : [],
                    logo_data_url: nextLogo,
                    logo_position: bk?.logo_position || 'top-right',
                    colors: bk?.colors || {},
                    preferred_style: bk?.preferred_style || '',
                    content_mode: contentMode,
                }),
            });

            if (user?.id) {
                try {
                    localStorage.removeItem(`crevo.onboarded.${user.id}`);
                    Object.keys(localStorage)
                        .filter((k) => k.startsWith('crevo.todayIdea.') || k.startsWith('crevo.todayFeed.'))
                        .forEach((k) => localStorage.removeItem(k));
                } catch {
                    // ignore storage errors
                }
            }
            toast.success('You’re set up! Today’s idea is ready.');
            navigate('/app/today', { replace: true });
        } catch (err: any) {
            toast.error(err?.message || 'Could not save your setup. Try again.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="onb-root">
            <div className="onb-frame">
                <header className="onb-topbar">
                    <div className="onb-brand">crevo<span>.</span></div>
                    <button type="button" className="onb-skip" onClick={skip}>
                        Skip for now
                    </button>
                </header>

                <div className="onb-card">
                    <div className="onb-progress" aria-label={`Step ${step} of 2`}>
                        <span className={`onb-dot ${step >= 1 ? 'done' : ''}`} />
                        <span className={`onb-dot ${step >= 2 ? 'done' : ''}`} />
                        <span className="onb-step-label">Step {step} of 2</span>
                    </div>

                    {step === 1 ? (
                        <>
                            <h1 className="onb-title">What do you create?</h1>
                            <p className="onb-sub">
                                One tap later, every post is tailored to you — topics, captions and visuals.
                            </p>
                            <p className="onb-mode-label">Who are these posts for?</p>
                            <div className="onb-modes" role="group" aria-label="Who are these posts for?">
                                <button
                                    type="button"
                                    className={`onb-mode ${contentMode === 'creator' ? 'selected' : ''}`}
                                    onClick={() => setContentMode('creator')}
                                >
                                    <span className="onb-mode-emoji" aria-hidden="true">🙋</span>
                                    <span className="onb-mode-copy">
                                        <strong>I’m the creator</strong>
                                        <span>posts about your life, work and story</span>
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    className={`onb-mode ${contentMode === 'business' ? 'selected' : ''}`}
                                    onClick={() => setContentMode('business')}
                                >
                                    <span className="onb-mode-emoji" aria-hidden="true">🏪</span>
                                    <span className="onb-mode-copy">
                                        <strong>My business</strong>
                                        <span>posts that promote a product, service or shop</span>
                                    </span>
                                </button>
                            </div>
                            <div className="onb-niches">
                                {NICHES.map((n) => (
                                    <button
                                        key={n.id}
                                        type="button"
                                        className={`onb-niche ${nicheId === n.id ? 'selected' : ''}`}
                                        onClick={() => setNicheId(n.id)}
                                    >
                                        <span aria-hidden="true">{n.emoji}</span>
                                        {n.label}
                                    </button>
                                ))}
                            </div>
                            {nicheId === 'other' && (
                                <input
                                    className="onb-input"
                                    placeholder="Type your niche, e.g. home workouts for busy moms"
                                    value={customNiche}
                                    onChange={(e) => setCustomNiche(e.target.value)}
                                    maxLength={160}
                                />
                            )}
                            <input
                                className="onb-input"
                                placeholder={contentMode === 'business' ? 'Your business name (optional)' : 'Your name (optional)'}
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                maxLength={60}
                            />
                            <input
                                className="onb-input"
                                placeholder="Your city / area, e.g. Miami, FL or Lagos (optional)"
                                value={location}
                                onChange={(e) => setLocation(e.target.value)}
                                maxLength={80}
                            />
                            <button
                                type="button"
                                className="onb-primary"
                                disabled={!canContinue}
                                onClick={() => setStep(2)}
                            >
                                Continue →
                            </button>
                        </>
                    ) : contentMode === 'business' ? (
                        <>
                            <h1 className="onb-title">Add your logo</h1>
                            <p className="onb-sub">
                                Optional — put it on every post so your business looks consistent. Product and team photos can
                                be added anytime in the Brand tab.
                            </p>
                            <input
                                ref={fileRef}
                                type="file"
                                accept="image/*"
                                hidden
                                onChange={(e) => {
                                    void pickLogo(e.target.files?.[0]);
                                    e.target.value = '';
                                }}
                            />
                            {logo ? (
                                <div className="onb-photo-wrap">
                                    <img src={logo} alt="Your logo" className="onb-photo onb-logo" />
                                    <button type="button" className="onb-photo-remove" onClick={() => setLogo('')}>
                                        Remove
                                    </button>
                                </div>
                            ) : (
                                <button type="button" className="onb-drop" onClick={() => fileRef.current?.click()}>
                                    <span className="onb-drop-emoji" aria-hidden="true">🏷️</span>
                                    <span className="onb-drop-title">Upload your business logo</span>
                                    <span className="onb-drop-hint">PNG or JPG · square works best · stays private</span>
                                </button>
                            )}
                            <div className="onb-actions">
                                <button type="button" className="onb-ghost" onClick={() => setStep(1)} disabled={saving}>
                                    Back
                                </button>
                                <button type="button" className="onb-primary" onClick={finish} disabled={saving}>
                                    {saving ? 'Setting up…' : 'Start creating →'}
                                </button>
                            </div>
                        </>
                    ) : (
                        <>
                            <h1 className="onb-title">Add your face</h1>
                            <p className="onb-sub">
                                Optional, but this keeps you consistent in every post — retouches, carousels and covers.
                            </p>
                            <input
                                ref={fileRef}
                                type="file"
                                accept="image/*"
                                hidden
                                onChange={(e) => {
                                    void pickPhoto(e.target.files?.[0]);
                                    e.target.value = '';
                                }}
                            />
                            {photo ? (
                                <div className="onb-photo-wrap">
                                    <img src={photo} alt="Your photo" className="onb-photo" />
                                    <button type="button" className="onb-photo-remove" onClick={() => setPhoto('')}>
                                        Remove
                                    </button>
                                </div>
                            ) : (
                                <button type="button" className="onb-drop" onClick={() => fileRef.current?.click()}>
                                    <span className="onb-drop-emoji" aria-hidden="true">📸</span>
                                    <span className="onb-drop-title">Upload a clear photo of your face</span>
                                    <span className="onb-drop-hint">JPG or PNG · stays private to your account</span>
                                </button>
                            )}
                            <div className="onb-actions">
                                <button type="button" className="onb-ghost" onClick={() => setStep(1)} disabled={saving}>
                                    Back
                                </button>
                                <button type="button" className="onb-primary" onClick={finish} disabled={saving}>
                                    {saving ? 'Setting up…' : 'Start creating →'}
                                </button>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};
