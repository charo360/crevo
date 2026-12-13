import React, { FC, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'react-toastify';
import { apiRequest } from '../lib/api';
import { VIBE_STYLES } from '../constants';
import { ColorsState, LogoState } from '../types';
import {
    SERIES_TEMPLATES,
    SavedSignatureSeries,
    SeriesTemplateId,
    getSeriesTemplate,
} from '../features/signatureSeries';

type LogoPosition = LogoState['position'];

interface SavedFaceItem {
    id: string;
    label: string;
    data_url: string;
    mime_type: string;
}

interface SavedPhotoItem {
    id: string;
    data_url: string;
    mime_type: string;
}

interface SavedCharacterRecord {
    id: string;
    name: string;
    niche?: string;
    photos: SavedPhotoItem[];
}

interface SavedProduct {
    id: string;
    name: string;
    price: string;
    description: string;
    photo_data_url: string;
}

interface SavedBrandKit {
    channel_name: string;
    niche_bio?: string;
    location?: string;
    vibe_tags?: string[];
    characters?: SavedCharacterRecord[];
    face_images?: SavedFaceItem[];
    products?: SavedProduct[];
    logo_data_url: string;
    logo_position: LogoPosition;
    colors: ColorsState;
    preferred_style: string;
    content_mode?: 'creator' | 'business';
    series?: SavedSignatureSeries | null;
    retouch_defaults?: {
        preset_id?: string;
        intensity?: string;
        touches?: string[];
        updated_at?: string | null;
    } | null;
    updated_at?: string | null;
}

const MAX_CHARACTERS = 6;
const PERSONAL_VIBE_OPTIONS = [
    'Editorial Luxury',
    'Off-Duty Street Style',
    'Clean Minimal',
    'Direct Flash / Film',
    'High-Fashion Runway',
    'Commercial & Relatable',
    'Bold & Confident',
    'Warm & Natural',
    'Sporty / Athletic',
    'Cozy & Candid',
];
const MAX_PHOTOS_PER_CHARACTER = 3;
const PHOTO_SLOT_HINTS = ['1. Front face', '2. Angle / smile', '3. Upper body / build'];

function migrateLegacyFacesToCharacters(faces: SavedFaceItem[]): SavedCharacterRecord[] {
    const map = new Map<string, SavedCharacterRecord>();
    faces.forEach((f, idx) => {
        if (!f?.data_url?.startsWith('data:image/')) return;
        const name = (f.label || '').trim() || `Character ${idx + 1}`;
        const key = name.toLowerCase();
        const existing = map.get(key);
        const photo: SavedPhotoItem = {
            id: f.id || `photo_${idx}_${Date.now()}`,
            data_url: f.data_url,
            mime_type: f.mime_type || 'image/jpeg',
        };
        if (existing) {
            if (existing.photos.length < MAX_PHOTOS_PER_CHARACTER) {
                existing.photos.push(photo);
            }
        } else if (map.size < MAX_CHARACTERS) {
            map.set(key, {
                id: `char_${idx}_${Date.now()}`,
                name,
                photos: [photo],
            });
        }
    });
    return Array.from(map.values());
}

const DEFAULT_COLORS: ColorsState = {
    primary: '#571c86',
    secondary: '#9333ea',
    accent: '#facc15',
    background: '#140b24',
};

const LOGO_POSITIONS: Array<{ value: LogoPosition; label: string }> = [
    { value: 'top-left', label: 'Top Left' },
    { value: 'top-right', label: 'Top Right' },
    { value: 'bottom-left', label: 'Bottom Left' },
    { value: 'bottom-right', label: 'Bottom Right' },
];

function fileToCompressedDataUrl(
    file: File,
    maxDim: number,
    preservePng = false
): Promise<{ dataUrl: string; mimeType: string }> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Could not read selected file.'));
        reader.onload = () => {
            const rawUrl = String(reader.result || '');
            const img = new Image();
            img.onerror = () => reject(new Error('Unsupported image format. Please use JPG, PNG, or WebP.'));
            img.onload = () => {
                let w = img.naturalWidth || img.width;
                let h = img.naturalHeight || img.height;
                if (w > maxDim || h > maxDim) {
                    const ratio = Math.min(maxDim / w, maxDim / h);
                    w = Math.max(1, Math.round(w * ratio));
                    h = Math.max(1, Math.round(h * ratio));
                }
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                if (!ctx) {
                    resolve({ dataUrl: rawUrl, mimeType: preservePng ? 'image/png' : 'image/jpeg' });
                    return;
                }
                ctx.drawImage(img, 0, 0, w, h);
                const mimeType = preservePng ? 'image/png' : 'image/jpeg';
                const dataUrl = preservePng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.92);
                resolve({ dataUrl, mimeType });
            };
            img.src = rawUrl;
        };
        reader.readAsDataURL(file);
    });
}

export const BrandKitPage: FC<{ backTo?: string; backLabel?: string }> = ({
    backTo = '/dashboard',
    backLabel = '← Back to Studio',
}) => {
    const charPhotoInputRef = useRef<HTMLInputElement>(null);
    const activeCharIdForUploadRef = useRef<string | null>(null);
    const logoInputRef = useRef<HTMLInputElement>(null);

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [channelName, setChannelName] = useState('');
    const [nicheBio, setNicheBio] = useState('');
    const [location, setLocation] = useState('');
    const [vibeTags, setVibeTags] = useState<string[]>([]);
    const [characters, setCharacters] = useState<SavedCharacterRecord[]>([]);
    const [products, setProducts] = useState<SavedProduct[]>([]);
    const productPhotoRef = useRef<HTMLInputElement>(null);
    const activeProductRef = useRef<number | null>(null);
    const [logoDataUrl, setLogoDataUrl] = useState('');
    const [logoPosition, setLogoPosition] = useState<LogoPosition>('top-right');
    const [colors, setColors] = useState<ColorsState>(DEFAULT_COLORS);
    const [preferredStyle, setPreferredStyle] = useState<string>(VIBE_STYLES[0] || '');
    const [contentMode, setContentMode] = useState<'creator' | 'business'>('creator');
    const [series, setSeries] = useState<SavedSignatureSeries | null>(null);
    const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
    const isBusiness = contentMode === 'business';

    useEffect(() => {
        let cancelled = false;
        apiRequest<{ brandKit: Partial<SavedBrandKit> | null }>('/api/user/brand-kit')
            .then((res) => {
                if (cancelled) return;
                const bk = res?.brandKit;
                if (bk) {
                    setChannelName(bk.channel_name || '');
                    setNicheBio(bk.niche_bio || '');
                    setLocation(bk.location || '');
                    setVibeTags(Array.isArray(bk.vibe_tags) ? bk.vibe_tags.filter((t) => typeof t === 'string').slice(0, 4) : []);
                    if (Array.isArray(bk.characters) && bk.characters.length > 0) {
                        setCharacters(bk.characters);
                    } else if (Array.isArray(bk.face_images) && bk.face_images.length > 0) {
                        setCharacters(migrateLegacyFacesToCharacters(bk.face_images));
                    } else {
                        setCharacters([]);
                    }
                    if (Array.isArray(bk.products)) {
                        setProducts(
                            bk.products
                                .filter((p) => p && typeof p.name === 'string')
                                .slice(0, 6)
                                .map((p, idx) => ({
                                    id: p.id || `product_${idx}`,
                                    name: p.name || '',
                                    price: typeof p.price === 'string' ? p.price : '',
                                    description: typeof p.description === 'string' ? p.description : '',
                                    photo_data_url: typeof p.photo_data_url === 'string' ? p.photo_data_url : '',
                                }))
                        );
                    }
                    setLogoDataUrl(bk.logo_data_url || '');
                    setLogoPosition((bk.logo_position as LogoPosition) || 'top-right');
                    if (bk.colors?.primary) {
                        setColors({
                            primary: bk.colors.primary || DEFAULT_COLORS.primary,
                            secondary: bk.colors.secondary || DEFAULT_COLORS.secondary,
                            accent: bk.colors.accent || DEFAULT_COLORS.accent,
                            background: bk.colors.background || DEFAULT_COLORS.background,
                        });
                    }
                    if (bk.preferred_style) {
                        setPreferredStyle(bk.preferred_style);
                    }
                    setContentMode(bk.content_mode === 'business' ? 'business' : 'creator');
                    const savedSeries = bk.series;
                    if (savedSeries && typeof savedSeries === 'object' && SERIES_TEMPLATES.some((t) => t.id === savedSeries.template)) {
                        setSeries({
                            enabled: savedSeries.enabled === true,
                            name: typeof savedSeries.name === 'string' ? savedSeries.name : '',
                            template: savedSeries.template as SeriesTemplateId,
                            started_at: savedSeries.started_at || null,
                        });
                    } else {
                        setSeries(null);
                    }
                    setLastSavedAt(bk.updated_at || null);
                }
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const handleAddCharacter = () => {
        if (characters.length >= MAX_CHARACTERS) {
            toast.info(`You can save up to ${MAX_CHARACTERS} characters. Remove one first to add another.`);
            return;
        }
        const newChar: SavedCharacterRecord = {
            id: `char_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: '',
            niche: '',
            photos: [],
        };
        setCharacters((prev) => [...prev, newChar]);
    };

    const triggerCharacterPhotoUpload = (charId: string) => {
        activeCharIdForUploadRef.current = charId;
        charPhotoInputRef.current?.click();
    };

    const handleCharacterPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files: File[] = Array.from(e.target.files || []);
        e.target.value = '';
        const targetCharId = activeCharIdForUploadRef.current;
        if (!targetCharId || files.length === 0) return;

        const targetChar = characters.find((c) => c.id === targetCharId);
        if (!targetChar) return;

        const remainingSlots = Math.max(0, MAX_PHOTOS_PER_CHARACTER - targetChar.photos.length);
        if (remainingSlots === 0) {
            toast.info(`Each character can have up to ${MAX_PHOTOS_PER_CHARACTER} reference photos. Remove one first to replace it.`);
            return;
        }

        const addedPhotos: SavedPhotoItem[] = [];
        for (const file of files.slice(0, remainingSlots)) {
            try {
                const compressed = await fileToCompressedDataUrl(file, 1024, false);
                addedPhotos.push({
                    id: `photo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    data_url: compressed.dataUrl,
                    mime_type: compressed.mimeType,
                });
            } catch (err: any) {
                toast.error(err?.message || 'Could not process selected photo.');
            }
        }
        if (addedPhotos.length > 0) {
            setCharacters((prev) =>
                prev.map((c) =>
                    c.id === targetCharId
                        ? { ...c, photos: [...c.photos, ...addedPhotos].slice(0, MAX_PHOTOS_PER_CHARACTER) }
                        : c
                )
            );
        }
    };

    const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        try {
            const compressed = await fileToCompressedDataUrl(file, 400, true);
            setLogoDataUrl(compressed.dataUrl);
        } catch (err: any) {
            toast.error(err?.message || 'Could not process logo file.');
        }
    };

    const updateProduct = (idx: number, patch: Partial<SavedProduct>) => {
        setProducts((prev) => prev.map((p, i) => (i === idx ? { ...p, ...patch } : p)));
    };

    const addProduct = () => {
        setProducts((prev) =>
            prev.length >= 6
                ? prev
                : [...prev, { id: `product_${Date.now()}`, name: '', price: '', description: '', photo_data_url: '' }]
        );
    };

    const handleProductPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        const idx = activeProductRef.current;
        activeProductRef.current = null;
        if (!file || idx === null) return;
        try {
            const compressed = await fileToCompressedDataUrl(file, 900);
            updateProduct(idx, { photo_data_url: compressed.dataUrl });
        } catch (err: any) {
            toast.error(err?.message || 'Could not process that photo.');
        }
    };

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        const incompleteChars = characters.filter((c) => c.photos.length === 0);
        if (incompleteChars.length > 0 && characters.some((c) => c.photos.length > 0)) {
            toast.info('Characters without photos were skipped — add at least 1 photo to save a character.');
        } else if (characters.length > 0 && incompleteChars.length === characters.length) {
            toast.error('Please add at least 1 reference photo to your character before saving.');
            return;
        }
        setSaving(true);
        try {
            const normalizedCharacters = characters
                .filter((c) => c.photos.length > 0)
                .map((c, idx) => ({
                    ...c,
                    name: (c.name || '').trim() || `Character ${idx + 1}`,
                    niche: (c.niche || '').trim().slice(0, 220),
                    photos: c.photos.slice(0, MAX_PHOTOS_PER_CHARACTER),
                }));
            setCharacters(normalizedCharacters);
            const normalizedProducts = products
                .filter((p) => p.name.trim())
                .slice(0, 6)
                .map((p) => ({
                    id: p.id,
                    name: p.name.trim().slice(0, 80),
                    price: p.price.trim().slice(0, 40),
                    description: p.description.trim().slice(0, 200),
                    photo_data_url: p.photo_data_url.startsWith('data:image/') ? p.photo_data_url : '',
                }));
            const res = await apiRequest<{ brandKit: SavedBrandKit }>('/api/user/brand-kit', {
                method: 'PUT',
                body: JSON.stringify({
                    channel_name: channelName.trim(),
                    niche_bio: nicheBio.trim(),
                    location: location.trim(),
                    vibe_tags: vibeTags,
                    characters: normalizedCharacters,
                    face_images: [],
                    products: normalizedProducts,
                    logo_data_url: logoDataUrl,
                    logo_position: logoPosition,
                    colors,
                    preferred_style: preferredStyle,
                    series:
                        series && series.template
                            ? {
                                  enabled: series.enabled === true,
                                  name: series.name.trim(),
                                  template: series.template,
                              }
                            : null,
                }),
            });
            setLastSavedAt(res?.brandKit?.updated_at || new Date().toISOString());
            try {
                Object.keys(localStorage)
                    .filter(
                        (k) =>
                            k.startsWith('crevo.todayIdea.') ||
                            k.startsWith('crevo.todayFeed.') ||
                            k.startsWith('crevo.dailyIdeas.')
                    )
                    .forEach((k) => localStorage.removeItem(k));
            } catch {
                // ignore storage errors
            }
            toast.success('Brand Kit saved! Your named characters, logo & colors are ready in Studio.');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to save Brand Kit.');
        } finally {
            setSaving(false);
        }
    };

    const handleClear = async () => {
        try {
            await apiRequest('/api/user/brand-kit', { method: 'DELETE' });
            setChannelName('');
            setNicheBio('');
            setLocation('');
            setVibeTags([]);
            setCharacters([]);
            setLogoDataUrl('');
            setLogoPosition('top-right');
            setColors(DEFAULT_COLORS);
            setPreferredStyle(VIBE_STYLES[0] || '');
            setSeries(null);
            setLastSavedAt(null);
            toast.info('Brand Kit cleared.');
        } catch {
            toast.error('Failed to clear Brand Kit.');
        }
    };

    const defaultSeriesName = (): string => `${(channelName || '').trim() || 'My'} Series`;

    const toggleSeries = (enabled: boolean) => {
        setSeries((prev) => {
            if (prev?.template) return { ...prev, enabled };
            if (!enabled) return prev;
            return { enabled: true, name: defaultSeriesName(), template: SERIES_TEMPLATES[0].id, started_at: null };
        });
    };

    const pickSeriesTemplate = (templateId: SeriesTemplateId) => {
        setSeries((prev) => ({
            enabled: true,
            name: (prev?.name || '').trim() || defaultSeriesName(),
            template: templateId,
            started_at: prev?.template === templateId ? prev.started_at || null : null,
        }));
    };

    const activeTemplate = getSeriesTemplate(series?.template || '');

    return (
        <div
            style={{
                minHeight: '100vh',
                background: 'linear-gradient(180deg, #faf7ff 0%, #f5f3fa 100%)',
                padding: '24px 16px 96px',
            }}
        >
            <div style={{ maxWidth: '860px', margin: '0 auto' }}>
                {/* Header */}
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: '12px',
                        marginBottom: '22px',
                    }}
                >
                    <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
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
                                SAVE ONCE · AUTO-APPLIES IN STUDIO
                            </span>
                        </div>
                        <h1 style={{ margin: 0, fontSize: 'clamp(1.5rem, 3vw, 2rem)', fontWeight: 800, color: '#111827' }}>
                            {isBusiness ? '🏪 My Business Kit' : '⭐ My Face & Brand Kit'}
                        </h1>
                        <p style={{ margin: '4px 0 0', fontSize: '14px', color: '#4b5563' }}>
                            {isBusiness
                                ? 'Your logo, people and brand colors — Studio applies them to every post automatically.'
                                : 'Upload your face photo(s), channel logo, and brand colors once — Studio loads them automatically on every device.'}
                        </p>
                    </div>
                    <Link
                        to={backTo}
                        style={{
                            padding: '9px 16px',
                            borderRadius: '10px',
                            border: '1px solid #d8ccf0',
                            background: '#ffffff',
                            color: '#4c1d95',
                            fontWeight: 700,
                            fontSize: '13.5px',
                            textDecoration: 'none',
                        }}
                    >
                        {backLabel}
                    </Link>
                </div>

                {loading ? (
                    <div
                        style={{
                            background: '#ffffff',
                            borderRadius: '16px',
                            border: '1px solid #e4dcf2',
                            padding: '48px',
                            textAlign: 'center',
                            color: '#6b7280',
                        }}
                    >
                        Loading your Brand Kit...
                    </div>
                ) : (
                    <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                        {/* Card 1: Named Characters (3 reference photos each) */}
                        <section
                            style={{
                                background: '#ffffff',
                                borderRadius: '16px',
                                border: '1px solid #e4dcf2',
                                padding: '20px',
                                boxShadow: '0 4px 16px rgba(87, 28, 134, 0.04)',
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '14px' }}>
                                <div>
                                    <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#111827' }}>
                                        {isBusiness
                                            ? `1. People in Posts (Optional · Up to ${MAX_CHARACTERS})`
                                            : `1. Named Characters (Up to ${MAX_CHARACTERS} · 3 Photos Each)`}
                                    </h2>
                                    <p style={{ margin: '3px 0 0', fontSize: '13px', color: '#6b7280' }}>
                                        {isBusiness
                                            ? 'Add yourself, your team or guests with up to 3 clear photos each — used when a post should feature a real person.'
                                            : 'Add yourself, co-hosts, or guests with up to 3 clear photos each (front, smile, side angle) so the AI never misses how someone looks.'}
                                    </p>
                                </div>
                                <input
                                    ref={charPhotoInputRef}
                                    type="file"
                                    accept="image/*"
                                    multiple
                                    onChange={handleCharacterPhotoUpload}
                                    style={{ display: 'none' }}
                                />
                                <button
                                    type="button"
                                    onClick={handleAddCharacter}
                                    disabled={characters.length >= MAX_CHARACTERS}
                                    style={{
                                        padding: '9px 15px',
                                        borderRadius: '10px',
                                        border: 'none',
                                        background: characters.length >= MAX_CHARACTERS ? '#d1d5db' : '#571c86',
                                        color: '#ffffff',
                                        fontSize: '13px',
                                        fontWeight: 700,
                                        cursor: characters.length >= MAX_CHARACTERS ? 'not-allowed' : 'pointer',
                                    }}
                                >
                                    + Add Character ({characters.length}/{MAX_CHARACTERS})
                                </button>
                            </div>

                            {characters.length === 0 ? (
                                <div
                                    onClick={handleAddCharacter}
                                    style={{
                                        border: '2px dashed #d8ccf0',
                                        borderRadius: '12px',
                                        padding: '28px 16px',
                                        textAlign: 'center',
                                        background: '#faf7ff',
                                        cursor: 'pointer',
                                        color: '#5b5368',
                                        fontSize: '13.5px',
                                    }}
                                >
                                    <div style={{ fontSize: '28px', marginBottom: '6px' }}>👤</div>
                                    <strong>+ Add Your First Character</strong>
                                    <div style={{ fontSize: '12.5px', color: '#6b7280', marginTop: '4px' }}>
                                        Give them a name (e.g. Sam) and drop in up to 3 reference photos so AI locks onto their exact face
                                    </div>
                                </div>
                            ) : (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                                    {characters.map((char, charIdx) => {
                                        const photoCount = char.photos.length;
                                        return (
                                            <div
                                                key={char.id}
                                                style={{
                                                    borderRadius: '14px',
                                                    border: '1.5px solid #e4dcf2',
                                                    background: '#faf8fd',
                                                    padding: '14px',
                                                }}
                                            >
                                                {/* Character header: Name input + Remove */}
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '12px' }}>
                                                    <div style={{ flex: '1 1 200px' }}>
                                                        <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#571c86', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '4px' }}>
                                                            Character Name
                                                        </label>
                                                        <input
                                                            type="text"
                                                            value={char.name}
                                                            maxLength={32}
                                                            autoFocus={!char.name && char.photos.length === 0}
                                                            onChange={(e) => {
                                                                const nextName = e.target.value;
                                                                setCharacters((prev) =>
                                                                    prev.map((c) => (c.id === char.id ? { ...c, name: nextName } : c))
                                                                );
                                                            }}
                                                            placeholder={`e.g. ${charIdx === 0 ? 'Sam' : charIdx === 1 ? 'Sarah' : `Character ${charIdx + 1}`}`}
                                                            style={{
                                                                width: '100%',
                                                                padding: '8px 12px',
                                                                borderRadius: '10px',
                                                                border: '1.5px solid #d8ccf0',
                                                                fontSize: '14px',
                                                                fontWeight: 700,
                                                                color: '#1f1b24',
                                                                background: '#ffffff',
                                                            }}
                                                        />
                                                    </div>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', alignSelf: 'flex-end' }}>
                                                        {photoCount < MAX_PHOTOS_PER_CHARACTER && (
                                                            <button
                                                                type="button"
                                                                onClick={() => triggerCharacterPhotoUpload(char.id)}
                                                                style={{
                                                                    padding: '8px 12px',
                                                                    borderRadius: '9px',
                                                                    border: '1px solid #d8ccf0',
                                                                    background: '#ffffff',
                                                                    color: '#571c86',
                                                                    fontSize: '12.5px',
                                                                    fontWeight: 700,
                                                                    cursor: 'pointer',
                                                                }}
                                                            >
                                                                + Upload Photos ({photoCount}/3)
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            onClick={() => setCharacters((prev) => prev.filter((c) => c.id !== char.id))}
                                                            style={{
                                                                padding: '8px 10px',
                                                                borderRadius: '9px',
                                                                border: '1px solid #fecaca',
                                                                background: '#fff5f5',
                                                                color: '#b91c1c',
                                                                fontSize: '12px',
                                                                fontWeight: 700,
                                                                cursor: 'pointer',
                                                            }}
                                                        >
                                                            Remove
                                                        </button>
                                                    </div>
                                                </div>

                                                {/* Per-profile Niche / Role for tailored AI topic suggestions */}
                                                <div style={{ marginBottom: '12px' }}>
                                                    <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#571c86', marginBottom: '4px' }}>
                                                        Profile Niche / Role <span style={{ fontWeight: 500, color: '#6b7280' }}>(optional — tailors AI topic ideas for {char.name.trim() || 'this profile'})</span>
                                                    </label>
                                                    <input
                                                        type="text"
                                                        value={char.niche || ''}
                                                        maxLength={220}
                                                        onChange={(e) => {
                                                            const nextNiche = e.target.value;
                                                            setCharacters((prev) =>
                                                                prev.map((c) => (c.id === char.id ? { ...c, niche: nextNiche } : c))
                                                            );
                                                        }}
                                                        placeholder="e.g., Fitness coach for busy moms, Tech & AI reviewer, Real estate agent..."
                                                        style={{
                                                            width: '100%',
                                                            boxSizing: 'border-box',
                                                            padding: '7px 11px',
                                                            borderRadius: '9px',
                                                            border: '1px solid #d8ccf0',
                                                            fontSize: '12.5px',
                                                            color: '#1f1b24',
                                                            background: '#ffffff',
                                                        }}
                                                    />
                                                </div>

                                                {/* 3 Simple Reference Photo Slots */}
                                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '10px' }}>
                                                    {[0, 1, 2].map((slotIdx) => {
                                                        const photo = char.photos[slotIdx];
                                                        return photo ? (
                                                            <div
                                                                key={photo.id}
                                                                style={{
                                                                    position: 'relative',
                                                                    aspectRatio: '1 / 1',
                                                                    borderRadius: '10px',
                                                                    overflow: 'hidden',
                                                                    border: '1.5px solid #c4b5fd',
                                                                    background: '#111827',
                                                                }}
                                                            >
                                                                <img
                                                                    src={photo.data_url}
                                                                    alt={`${char.name || 'Character'} photo ${slotIdx + 1}`}
                                                                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                                                />
                                                                <button
                                                                    type="button"
                                                                    onClick={() =>
                                                                        setCharacters((prev) =>
                                                                            prev.map((c) =>
                                                                                c.id === char.id
                                                                                    ? { ...c, photos: c.photos.filter((p) => p.id !== photo.id) }
                                                                                    : c
                                                                            )
                                                                        )
                                                                    }
                                                                    aria-label="Remove photo"
                                                                    style={{
                                                                        position: 'absolute',
                                                                        top: '5px',
                                                                        right: '5px',
                                                                        width: '24px',
                                                                        height: '24px',
                                                                        borderRadius: '50%',
                                                                        border: 'none',
                                                                        background: 'rgba(0,0,0,0.75)',
                                                                        color: '#ffffff',
                                                                        fontSize: '15px',
                                                                        cursor: 'pointer',
                                                                        display: 'flex',
                                                                        alignItems: 'center',
                                                                        justifyContent: 'center',
                                                                    }}
                                                                >
                                                                    ×
                                                                </button>
                                                            </div>
                                                        ) : (
                                                            <button
                                                                key={`empty_${slotIdx}`}
                                                                type="button"
                                                                onClick={() => triggerCharacterPhotoUpload(char.id)}
                                                                style={{
                                                                    aspectRatio: '1 / 1',
                                                                    borderRadius: '10px',
                                                                    border: '2px dashed #d8ccf0',
                                                                    background: '#ffffff',
                                                                    color: '#6b7280',
                                                                    cursor: 'pointer',
                                                                    display: 'flex',
                                                                    flexDirection: 'column',
                                                                    alignItems: 'center',
                                                                    justifyContent: 'center',
                                                                    gap: '4px',
                                                                    padding: '8px',
                                                                    textAlign: 'center',
                                                                }}
                                                            >
                                                                <span style={{ fontSize: '20px', color: '#7e22ce', lineHeight: 1 }}>+</span>
                                                                <span style={{ fontSize: '11px', fontWeight: 700, color: '#4b5563' }}>
                                                                    {PHOTO_SLOT_HINTS[slotIdx]}
                                                                </span>
                                                            </button>
                                                        );
                                                    })}
                                                </div>

                                                {/* Simple accuracy status hint */}
                                                <div
                                                    style={{
                                                        marginTop: '10px',
                                                        fontSize: '12px',
                                                        fontWeight: 600,
                                                        color: photoCount === 3 ? '#15803d' : photoCount > 0 ? '#6d28d9' : '#9ca3af',
                                                    }}
                                                >
                                                    {photoCount === 3
                                                        ? '✅ 3/3 reference photos — Best AI face accuracy'
                                                        : photoCount === 2
                                                        ? '👍 2/3 photos — Add 1 more angle for maximum accuracy'
                                                        : photoCount === 1
                                                        ? '💡 1/3 photos — Add 2 more angles (smile, side) so AI never misses how they look'
                                                        : 'Click any slot above to pick 1–3 photos at once'}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </section>

                        {/* Card 2: Channel Name & Logo */}
                        <section
                            style={{
                                background: '#ffffff',
                                borderRadius: '16px',
                                border: '1px solid #e4dcf2',
                                padding: '20px',
                                boxShadow: '0 4px 16px rgba(87, 28, 134, 0.04)',
                            }}
                        >
                            <h2 style={{ margin: '0 0 12px', fontSize: '16px', fontWeight: 800, color: '#111827' }}>
                                {isBusiness ? '2. Business Name & Logo' : '2. Channel Name & Logo'}
                            </h2>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px', alignItems: 'start' }}>
                                <div>
                                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, color: '#374151', marginBottom: '6px' }}>
                                        {isBusiness ? 'Business Name' : 'Channel / Brand Name'}
                                    </label>
                                    <input
                                        type="text"
                                        value={channelName}
                                        onChange={(e) => setChannelName(e.target.value)}
                                        placeholder="e.g., Crevo AI"
                                        style={{
                                            width: '100%',
                                            padding: '10px 12px',
                                            borderRadius: '10px',
                                            border: '1px solid #d8ccf0',
                                            fontSize: '14px',
                                        }}
                                    />
                                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, color: '#374151', marginTop: '12px', marginBottom: '6px' }}>
                                        {isBusiness ? 'About Your Business / Niche' : 'About You / Your Niche'}{' '}
                                        <span style={{ fontWeight: 500, color: '#6b7280' }}>(helps AI suggest daily post ideas)</span>
                                    </label>
                                    <textarea
                                        value={nicheBio}
                                        onChange={(e) => setNicheBio(e.target.value)}
                                        maxLength={300}
                                        rows={3}
                                        placeholder="e.g., I'm a fitness coach helping busy parents lose weight at home, or I run a tech & AI YouTube channel for creators..."
                                        style={{
                                            width: '100%',
                                            padding: '10px 12px',
                                            borderRadius: '10px',
                                            border: '1px solid #d8ccf0',
                                            fontSize: '13.5px',
                                            fontFamily: 'inherit',
                                            resize: 'vertical',
                                        }}
                                    />
                                    <p style={{ margin: '6px 0 0', fontSize: '12px', color: '#6b7280' }}>
                                        Also pre-fills your channel name inside the YouTube Feed Preview.
                                    </p>

                                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, color: '#374151', marginTop: '14px', marginBottom: '6px' }}>
                                        Your City / Area{' '}
                                        <span style={{ fontWeight: 500, color: '#6b7280' }}>(optional — grounds ideas in your local vibe &amp; season)</span>
                                    </label>
                                    <input
                                        type="text"
                                        value={location}
                                        onChange={(e) => setLocation(e.target.value)}
                                        maxLength={80}
                                        placeholder="e.g., Miami, FL or Lagos, Nigeria or London, UK"
                                        style={{
                                            width: '100%',
                                            padding: '10px 12px',
                                            borderRadius: '10px',
                                            border: '1px solid #d8ccf0',
                                            fontSize: '14px',
                                        }}
                                    />

                                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, color: '#374151', marginTop: '14px', marginBottom: '6px' }}>
                                        Your Personal Aesthetic / Vibe{' '}
                                        <span style={{ fontWeight: 500, color: '#6b7280' }}>(pick up to 4 — keeps ideas &amp; photos close to your look)</span>
                                    </label>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '7px' }}>
                                        {PERSONAL_VIBE_OPTIONS.map((tag) => {
                                            const selected = vibeTags.includes(tag);
                                            const toggle = () => {
                                                setVibeTags((prev) =>
                                                    prev.includes(tag)
                                                        ? prev.filter((x) => x !== tag)
                                                        : prev.length < 4
                                                          ? [...prev, tag]
                                                          : prev
                                                );
                                            };
                                            return (
                                                <button
                                                    key={tag}
                                                    type="button"
                                                    onClick={toggle}
                                                    style={{
                                                        padding: '6px 11px',
                                                        borderRadius: '999px',
                                                        border: selected ? '1.5px solid #571c86' : '1px solid #d8ccf0',
                                                        background: selected ? '#571c86' : '#ffffff',
                                                        color: selected ? '#ffffff' : '#374151',
                                                        fontSize: '12px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    {tag} {selected ? '✓' : ''}
                                                </button>
                                            );
                                        })}
                                    </div>

                                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, color: '#374151', margin: '14px 0 6px' }}>
                                        Default Vibe &amp; Style
                                    </label>
                                    <select
                                        value={preferredStyle}
                                        onChange={(e) => setPreferredStyle(e.target.value)}
                                        style={{
                                            width: '100%',
                                            padding: '10px 12px',
                                            borderRadius: '10px',
                                            border: '1px solid #d8ccf0',
                                            fontSize: '14px',
                                            background: '#ffffff',
                                        }}
                                    >
                                        {VIBE_STYLES.map((style) => (
                                            <option key={style} value={style}>
                                                {style}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <div>
                                    <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, color: '#374151', marginBottom: '6px' }}>
                                        {isBusiness ? 'Business Logo (Optional PNG)' : 'Channel Logo (Optional PNG)'}
                                    </label>
                                    <input
                                        ref={logoInputRef}
                                        type="file"
                                        accept="image/*"
                                        onChange={handleLogoUpload}
                                        style={{ display: 'none' }}
                                    />
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                        <div
                                            onClick={() => logoInputRef.current?.click()}
                                            style={{
                                                width: '74px',
                                                height: '74px',
                                                borderRadius: '12px',
                                                border: '1.5px dashed #d8ccf0',
                                                background: '#faf7ff',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                overflow: 'hidden',
                                                cursor: 'pointer',
                                                flexShrink: 0,
                                            }}
                                        >
                                            {logoDataUrl ? (
                                                <img
                                                    src={logoDataUrl}
                                                    alt="Channel logo"
                                                    style={{ width: '100%', height: '100%', objectFit: 'contain', padding: '6px' }}
                                                />
                                            ) : (
                                                <span style={{ fontSize: '12px', color: '#6b7280', fontWeight: 700 }}>+ Logo</span>
                                            )}
                                        </div>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', flex: 1 }}>
                                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                                <button
                                                    type="button"
                                                    onClick={() => logoInputRef.current?.click()}
                                                    style={{
                                                        padding: '6px 12px',
                                                        borderRadius: '8px',
                                                        border: '1px solid #d8ccf0',
                                                        background: '#ffffff',
                                                        color: '#4c1d95',
                                                        fontSize: '12.5px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    {logoDataUrl ? 'Change Logo' : 'Upload Logo'}
                                                </button>
                                                {logoDataUrl && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setLogoDataUrl('')}
                                                        style={{
                                                            padding: '6px 10px',
                                                            borderRadius: '8px',
                                                            border: '1px solid #fecaca',
                                                            background: '#fff5f5',
                                                            color: '#dc2626',
                                                            fontSize: '12px',
                                                            fontWeight: 700,
                                                            cursor: 'pointer',
                                                        }}
                                                    >
                                                        Remove
                                                    </button>
                                                )}
                                            </div>
                                            <select
                                                value={logoPosition}
                                                onChange={(e) => setLogoPosition(e.target.value as LogoPosition)}
                                                style={{
                                                    padding: '7px 10px',
                                                    borderRadius: '8px',
                                                    border: '1px solid #d8ccf0',
                                                    fontSize: '12.5px',
                                                    background: '#ffffff',
                                                }}
                                            >
                                                {LOGO_POSITIONS.map((pos) => (
                                                    <option key={pos.value} value={pos.value}>
                                                        Position: {pos.label}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </section>

                        {/* Products (business mode) */}
                        {isBusiness && (
                            <section
                                style={{
                                    background: '#ffffff',
                                    borderRadius: '16px',
                                    border: '1px solid #e4dcf2',
                                    padding: '20px',
                                    boxShadow: '0 4px 16px rgba(87, 28, 134, 0.04)',
                                }}
                            >
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' }}>
                                    <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#111827' }}>
                                        3. Products to Feature
                                    </h2>
                                    <button
                                        type="button"
                                        onClick={addProduct}
                                        disabled={products.length >= 6}
                                        style={{
                                            padding: '8px 14px',
                                            borderRadius: '10px',
                                            border: 'none',
                                            background: products.length >= 6 ? '#d1d5db' : '#571c86',
                                            color: '#ffffff',
                                            fontSize: '13px',
                                            fontWeight: 700,
                                            cursor: products.length >= 6 ? 'not-allowed' : 'pointer',
                                        }}
                                    >
                                        + Add Product ({products.length}/6)
                                    </button>
                                </div>
                                <p style={{ margin: '0 0 14px', fontSize: '13px', color: '#6b7280' }}>
                                    Optional — add what you sell. Daily ideas will feature these products by name, and product photos
                                    help Studio design posts around the real item.
                                </p>
                                <input
                                    ref={productPhotoRef}
                                    type="file"
                                    accept="image/*"
                                    onChange={handleProductPhoto}
                                    style={{ display: 'none' }}
                                />
                                {products.length === 0 ? (
                                    <div
                                        onClick={addProduct}
                                        style={{
                                            border: '2px dashed #d8ccf0',
                                            borderRadius: '12px',
                                            padding: '24px 16px',
                                            textAlign: 'center',
                                            background: '#faf7ff',
                                            cursor: 'pointer',
                                            color: '#5b5368',
                                            fontSize: '13.5px',
                                        }}
                                    >
                                        <div style={{ fontSize: '26px', marginBottom: '4px' }}>🛍️</div>
                                        <strong>+ Add your first product</strong>
                                        <div style={{ fontSize: '12.5px', color: '#6b7280', marginTop: '4px' }}>
                                            Name, price and a photo of the actual item
                                        </div>
                                    </div>
                                ) : (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                                        {products.map((product, idx) => (
                                            <div
                                                key={product.id}
                                                style={{
                                                    display: 'flex',
                                                    gap: '12px',
                                                    alignItems: 'flex-start',
                                                    borderRadius: '12px',
                                                    border: '1px solid #e4dcf2',
                                                    background: '#faf8fd',
                                                    padding: '12px',
                                                }}
                                            >
                                                <div
                                                    onClick={() => {
                                                        activeProductRef.current = idx;
                                                        productPhotoRef.current?.click();
                                                    }}
                                                    style={{
                                                        width: '64px',
                                                        height: '64px',
                                                        borderRadius: '10px',
                                                        border: '1.5px dashed #d8ccf0',
                                                        background: '#ffffff',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'center',
                                                        overflow: 'hidden',
                                                        cursor: 'pointer',
                                                        flexShrink: 0,
                                                    }}
                                                >
                                                    {product.photo_data_url ? (
                                                        <img
                                                            src={product.photo_data_url}
                                                            alt={product.name || 'Product'}
                                                            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                                                        />
                                                    ) : (
                                                        <span style={{ fontSize: '11px', color: '#6b7280', fontWeight: 700 }}>+ Photo</span>
                                                    )}
                                                </div>
                                                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                                    <div style={{ display: 'flex', gap: '6px' }}>
                                                        <input
                                                            type="text"
                                                            value={product.name}
                                                            onChange={(e) => updateProduct(idx, { name: e.target.value })}
                                                            placeholder="Product name"
                                                            maxLength={80}
                                                            style={{
                                                                flex: 2,
                                                                padding: '8px 10px',
                                                                borderRadius: '8px',
                                                                border: '1px solid #d8ccf0',
                                                                fontSize: '13px',
                                                            }}
                                                        />
                                                        <input
                                                            type="text"
                                                            value={product.price}
                                                            onChange={(e) => updateProduct(idx, { price: e.target.value })}
                                                            placeholder="Price"
                                                            maxLength={40}
                                                            style={{
                                                                flex: 1,
                                                                minWidth: '70px',
                                                                padding: '8px 10px',
                                                                borderRadius: '8px',
                                                                border: '1px solid #d8ccf0',
                                                                fontSize: '13px',
                                                            }}
                                                        />
                                                    </div>
                                                    <input
                                                        type="text"
                                                        value={product.description}
                                                        onChange={(e) => updateProduct(idx, { description: e.target.value })}
                                                        placeholder="One-line description (optional)"
                                                        maxLength={200}
                                                        style={{
                                                            padding: '8px 10px',
                                                            borderRadius: '8px',
                                                            border: '1px solid #d8ccf0',
                                                            fontSize: '13px',
                                                        }}
                                                    />
                                                </div>
                                                <button
                                                    type="button"
                                                    onClick={() => setProducts((prev) => prev.filter((_, i) => i !== idx))}
                                                    style={{
                                                        padding: '6px 10px',
                                                        borderRadius: '8px',
                                                        border: '1px solid #fecaca',
                                                        background: '#fff5f5',
                                                        color: '#dc2626',
                                                        fontSize: '12px',
                                                        fontWeight: 700,
                                                        cursor: 'pointer',
                                                    }}
                                                >
                                                    Remove
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </section>
                        )}

                        {/* Card 3: Brand Colors */}
                        <section
                            style={{
                                background: '#ffffff',
                                borderRadius: '16px',
                                border: '1px solid #e4dcf2',
                                padding: '20px',
                                boxShadow: '0 4px 16px rgba(87, 28, 134, 0.04)',
                            }}
                        >
                            <h2 style={{ margin: '0 0 12px', fontSize: '16px', fontWeight: 800, color: '#111827' }}>
                                {isBusiness ? '4. Brand Color Palette' : '3. Brand Color Palette'}
                            </h2>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px' }}>
                                {(
                                    [
                                        { key: 'primary', label: 'Primary' },
                                        { key: 'secondary', label: 'Secondary' },
                                        { key: 'accent', label: 'Accent' },
                                        { key: 'background', label: 'Background' },
                                    ] as Array<{ key: keyof ColorsState; label: string }>
                                ).map(({ key, label }) => (
                                    <label
                                        key={key}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '10px',
                                            padding: '10px 12px',
                                            borderRadius: '10px',
                                            border: '1px solid #e4dcf2',
                                            background: '#faf8fd',
                                            cursor: 'pointer',
                                        }}
                                    >
                                        <input
                                            type="color"
                                            value={colors[key]}
                                            onChange={(e) => setColors((prev) => ({ ...prev, [key]: e.target.value }))}
                                            style={{ width: '34px', height: '34px', border: 'none', background: 'transparent', cursor: 'pointer' }}
                                        />
                                        <div>
                                            <div style={{ fontSize: '12.5px', fontWeight: 700, color: '#111827' }}>{label}</div>
                                            <div style={{ fontSize: '11.5px', color: '#6b7280', fontFamily: 'monospace' }}>
                                                {colors[key].toUpperCase()}
                                            </div>
                                        </div>
                                    </label>
                                ))}
                            </div>
                        </section>

                        {/* Signature Series */}
                        <section
                            style={{
                                background: '#ffffff',
                                borderRadius: '16px',
                                border: '1px solid #e4dcf2',
                                padding: '20px',
                                boxShadow: '0 4px 16px rgba(87, 28, 134, 0.04)',
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', marginBottom: '6px' }}>
                                <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#111827' }}>
                                    Signature Series <span style={{ fontWeight: 500, color: '#6b7280', fontSize: '13px' }}>(optional)</span>
                                </h2>
                                <span
                                    style={{
                                        padding: '3px 10px',
                                        borderRadius: '999px',
                                        background: series?.enabled ? '#ecfdf5' : '#f3f4f6',
                                        color: series?.enabled ? '#059669' : '#6b7280',
                                        fontSize: '11px',
                                        fontWeight: 800,
                                    }}
                                >
                                    {series?.enabled ? 'ON · APPLIES TO EVERY POST' : 'OFF'}
                                </span>
                            </div>
                            <p style={{ margin: '0 0 14px', fontSize: '13px', color: '#6b7280', lineHeight: 1.55 }}>
                                One recognizable look across Daily Posts and Retouch: the color grade, light and framing stay
                                the same while topics, poses and scenes stay new.
                                {isBusiness
                                    ? ' In Business mode your series also repeats a scene signature, so every post reads as the same brand.'
                                    : ' Creator mode keeps it light — grade, typography and framing only, so your feed never feels cloned.'}
                            </p>

                            <label
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: '10px',
                                    padding: '10px 12px',
                                    borderRadius: '11px',
                                    border: '1px solid #e4dcf2',
                                    background: series?.enabled ? '#faf7ff' : '#ffffff',
                                    cursor: 'pointer',
                                    marginBottom: '14px',
                                }}
                            >
                                <input
                                    type="checkbox"
                                    checked={series?.enabled === true}
                                    onChange={(e) => toggleSeries(e.target.checked)}
                                    style={{ width: '17px', height: '17px', accentColor: '#571c86' }}
                                />
                                <div>
                                    <div style={{ fontSize: '13px', fontWeight: 800, color: '#111827' }}>
                                        Apply my signature series
                                    </div>
                                    <div style={{ fontSize: '11.5px', color: '#6b7280' }}>
                                        Added to every Daily Post &amp; Retouch prompt — no extra credits, no extra wait.
                                    </div>
                                </div>
                            </label>

                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '10px' }}>
                                {SERIES_TEMPLATES.map((template) => {
                                    const active = series?.template === template.id;
                                    const preview =
                                        template.id === 'clean_studio'
                                            ? {
                                                  background: 'linear-gradient(135deg, #fbfaf7 0%, #e5e7eb 100%)',
                                                  color: '#111827',
                                                  shadow: 'none',
                                              }
                                            : template.id === 'bold_street'
                                              ? {
                                                    background: `linear-gradient(135deg, ${colors.primary || '#1f2937'} 0%, ${
                                                        colors.accent || '#facc15'
                                                    } 100%)`,
                                                    color: '#ffffff',
                                                    shadow: '0 2px 10px rgba(0,0,0,0.45)',
                                                }
                                              : {
                                                    background: `linear-gradient(135deg, ${colors.background || '#2b1a10'} 0%, ${
                                                        colors.primary || '#b45309'
                                                    } 75%)`,
                                                    color: '#ffffff',
                                                    shadow: '0 2px 10px rgba(0,0,0,0.35)',
                                                };
                                    return (
                                        <button
                                            key={template.id}
                                            type="button"
                                            onClick={() => pickSeriesTemplate(template.id)}
                                            style={{
                                                padding: '0',
                                                borderRadius: '12px',
                                                border: active ? '2px solid #571c86' : '1px solid #e4dcf2',
                                                background: active ? '#faf7ff' : '#ffffff',
                                                textAlign: 'left',
                                                cursor: 'pointer',
                                                overflow: 'hidden',
                                            }}
                                        >
                                            <div
                                                style={{
                                                    height: '74px',
                                                    background: preview.background,
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    fontFamily: `"${template.headlineFont}", Georgia, sans-serif`,
                                                    fontWeight: 800,
                                                    fontSize: '26px',
                                                    letterSpacing: '0.02em',
                                                    color: preview.color,
                                                    textShadow: preview.shadow,
                                                }}
                                            >
                                                Aa
                                            </div>
                                            <div style={{ padding: '9px 11px' }}>
                                                <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#111827' }}>
                                                    {template.label} {active ? '✓' : ''}
                                                </div>
                                                <div style={{ fontSize: '11px', color: '#6b7280', marginTop: '2px' }}>
                                                    {template.subtitle}
                                                </div>
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>

                            {series?.template && activeTemplate && (
                                <div style={{ marginTop: '14px', display: 'grid', gap: '10px' }}>
                                    <div>
                                        <label style={{ display: 'block', fontSize: '12.5px', fontWeight: 700, color: '#374151', marginBottom: '6px' }}>
                                            Series name
                                        </label>
                                        <input
                                            type="text"
                                            value={series.name}
                                            onChange={(e) => setSeries((prev) => (prev ? { ...prev, name: e.target.value } : prev))}
                                            maxLength={40}
                                            placeholder={activeTemplate.label}
                                            style={{
                                                width: '100%',
                                                padding: '10px 12px',
                                                borderRadius: '10px',
                                                border: '1px solid #d8ccf0',
                                                fontSize: '14px',
                                            }}
                                        />
                                    </div>
                                    <div
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            gap: '10px',
                                            flexWrap: 'wrap',
                                            padding: '10px 12px',
                                            borderRadius: '11px',
                                            background: '#faf8fd',
                                            border: '1px solid #efe9fa',
                                        }}
                                    >
                                        <div style={{ fontSize: '12px', color: '#4b5563', lineHeight: 1.5 }}>
                                            <strong style={{ color: '#111827' }}>{activeTemplate.label}:</strong> {activeTemplate.look}
                                        </div>
                                        <div style={{ display: 'flex', gap: '4px', flexShrink: 0 }}>
                                            {[colors.primary, colors.secondary, colors.accent].filter(Boolean).map((c, i) => (
                                                <span
                                                    key={`${c}_${i}`}
                                                    style={{
                                                        width: '16px',
                                                        height: '16px',
                                                        borderRadius: '999px',
                                                        background: c,
                                                        border: '1px solid rgba(0,0,0,0.08)',
                                                    }}
                                                />
                                            ))}
                                        </div>
                                    </div>
                                    <p style={{ margin: 0, fontSize: '11.5px', color: '#6b7280' }}>
                                        Switch templates anytime for a new season — your Library keeps every past post.
                                    </p>
                                </div>
                            )}
                        </section>

                        {/* Save Footer */}
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                flexWrap: 'wrap',
                                gap: '12px',
                                padding: '16px 20px',
                                borderRadius: '16px',
                                background: '#ffffff',
                                border: '1px solid #e4dcf2',
                            }}
                        >
                            <div style={{ fontSize: '13px', color: '#6b7280' }}>
                                {lastSavedAt ? (
                                    <span style={{ color: '#059669', fontWeight: 700 }}>
                                        ✓ Saved {new Date(lastSavedAt).toLocaleString()}
                                    </span>
                                ) : (
                                    'Not saved yet — upload your face/logo and click Save.'
                                )}
                            </div>
                            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                                {lastSavedAt && (
                                    <button
                                        type="button"
                                        onClick={handleClear}
                                        style={{
                                            padding: '10px 16px',
                                            borderRadius: '10px',
                                            border: '1px solid #fecaca',
                                            background: '#fff5f5',
                                            color: '#dc2626',
                                            fontSize: '13.5px',
                                            fontWeight: 700,
                                            cursor: 'pointer',
                                        }}
                                    >
                                        Reset Kit
                                    </button>
                                )}
                                <button
                                    type="submit"
                                    disabled={saving}
                                    style={{
                                        padding: '10px 24px',
                                        borderRadius: '10px',
                                        border: 'none',
                                        background: 'linear-gradient(135deg, #571c86, #7e22ce)',
                                        color: '#ffffff',
                                        fontSize: '14px',
                                        fontWeight: 800,
                                        cursor: saving ? 'wait' : 'pointer',
                                        boxShadow: '0 6px 18px rgba(87, 28, 134, 0.25)',
                                    }}
                                >
                                    {saving ? 'Saving Brand Kit...' : '💾 Save Brand Kit'}
                                </button>
                            </div>
                        </div>
                    </form>
                )}
            </div>
        </div>
    );
};
