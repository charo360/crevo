import React, { FC, useEffect, useState, useCallback } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import {
    fetchLibrary,
    deleteLibraryItem,
    getAuthedLibraryFileUrl,
    LibraryItem,
} from '../services/libraryService';
import { exportOrShareFile, notifySavedOnDevice } from '../lib/capacitor';

function formatBytes(bytes: number): string {
    if (!bytes) return '';
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const LibraryPage: FC<{ backTo?: string; backLabel?: string; backCta?: string }> = ({
    backTo = '/dashboard',
    backLabel = '← Studio',
    backCta = 'Open Crevo Studio →',
}) => {
    const [items, setItems] = useState<LibraryItem[]>([]);
    const [retentionDays, setRetentionDays] = useState(7);
    const [loading, setLoading] = useState(true);
    const [filter, setFilter] = useState<'all' | 'thumbnail' | 'resize' | 'clip'>('all');
    const [downloadingId, setDownloadingId] = useState<string | null>(null);
    const [sharingId, setSharingId] = useState<string | null>(null);
    const [viewingId, setViewingId] = useState<string | null>(null);
    const [zoomed, setZoomed] = useState(false);
    const [touchStartX, setTouchStartX] = useState<number | null>(null);
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();

    const isEditablePost = (item: LibraryItem) =>
        item.type === 'thumbnail' &&
        item.edit_state?.kind === 'daily_post' &&
        typeof item.edit_state?.backgroundId === 'string';

    const handleEditItem = (item: LibraryItem) => {
        try {
            sessionStorage.setItem(
                'crevo.dailyPost.edit',
                JSON.stringify({ libraryId: item.id, recipe: item.edit_state })
            );
            navigate('/app/create/daily-post');
        } catch (err: any) {
            toast.error('Could not open this post for editing.');
        }
    };

    const load = useCallback(async () => {
        setLoading(true);
        try {
            const res = await fetchLibrary();
            setItems(res.items || []);
            if (res.retention_days) setRetentionDays(res.retention_days);
        } catch (err: any) {
            toast.error(err?.message || 'Failed to load your library');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    useEffect(() => {
        const viewParam = searchParams.get('view');
        if (!viewParam || items.length === 0) return;
        const match = items.find(
            (i) => i.id === viewParam && !(i.type === 'clip' || i.mime_type.startsWith('video/'))
        );
        if (match) {
            setViewingId(match.id);
            setZoomed(false);
        }
        const next = new URLSearchParams(searchParams);
        next.delete('view');
        setSearchParams(next, { replace: true });
    }, [items, searchParams, setSearchParams]);

    const handleDelete = async (id: string) => {
        try {
            await deleteLibraryItem(id);
            setItems((prev) => prev.filter((item) => item.id !== id));
            if (viewingId === id) {
                setViewingId(null);
                setZoomed(false);
            }
            toast.success('Deleted from library');
        } catch (err: any) {
            toast.error(err?.message || 'Failed to delete item');
        }
    };

    const getLibraryFilename = (item: LibraryItem, isVideo: boolean) => {
        const base = (item.title || 'crevo-item').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'crevo-item';
        const ext = isVideo ? 'mp4' : item.mime_type === 'image/jpeg' ? 'jpg' : 'png';
        return `${base}.${ext}`;
    };

    const handleDownloadItem = async (item: LibraryItem, mediaUrl: string, isVideo: boolean) => {
        if (downloadingId === item.id) return;
        setDownloadingId(item.id);
        try {
            const mode = await exportOrShareFile({
                fileUrl: mediaUrl,
                filename: getLibraryFilename(item, isVideo),
                mimeType: item.mime_type || (isVideo ? 'video/mp4' : 'image/png'),
                dialogTitle: isVideo ? 'Save or Share Clip' : 'Save or Share Image',
            });
            if (mode === 'saved') {
                notifySavedOnDevice(isVideo ? 'Clip saved to Gallery' : 'Saved to Gallery');
            } else if (mode === 'downloaded') {
                toast.success('Download started!');
            }
        } catch (err: any) {
            toast.error(err?.message || 'Download failed. Please try again.');
        } finally {
            setDownloadingId(null);
        }
    };

    const handleShareItem = async (item: LibraryItem, mediaUrl: string, isVideo: boolean) => {
        if (sharingId === item.id) return;
        setSharingId(item.id);
        try {
            await exportOrShareFile({
                fileUrl: mediaUrl,
                filename: getLibraryFilename(item, isVideo),
                mimeType: item.mime_type || (isVideo ? 'video/mp4' : 'image/png'),
                shareText: item.title,
                preferNativeShare: true,
                dialogTitle: isVideo ? 'Share Clip' : 'Share Image',
            });
        } catch (err: any) {
            toast.error(err?.message || 'Could not open share sheet.');
        } finally {
            setSharingId(null);
        }
    };

    const filtered = items.filter((item) => (filter === 'all' ? true : item.type === filter));
    const imageItems = filtered.filter((item) => !(item.type === 'clip' || item.mime_type.startsWith('video/')));
    const viewingIndex = viewingId ? imageItems.findIndex((item) => item.id === viewingId) : -1;
    const viewingItem = viewingIndex >= 0 ? imageItems[viewingIndex] : null;

    const closeViewer = useCallback(() => {
        setViewingId(null);
        setZoomed(false);
    }, []);

    const showPrevImage = useCallback(() => {
        if (imageItems.length <= 1 || viewingIndex < 0) return;
        const prevIdx = (viewingIndex - 1 + imageItems.length) % imageItems.length;
        setViewingId(imageItems[prevIdx].id);
        setZoomed(false);
    }, [imageItems, viewingIndex]);

    const showNextImage = useCallback(() => {
        if (imageItems.length <= 1 || viewingIndex < 0) return;
        const nextIdx = (viewingIndex + 1) % imageItems.length;
        setViewingId(imageItems[nextIdx].id);
        setZoomed(false);
    }, [imageItems, viewingIndex]);

    useEffect(() => {
        if (!viewingItem) return;
        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') closeViewer();
            else if (e.key === 'ArrowLeft') showPrevImage();
            else if (e.key === 'ArrowRight') showNextImage();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => {
            document.body.style.overflow = prevOverflow;
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [viewingItem, closeViewer, showPrevImage, showNextImage]);

    return (
        <div style={{ minHeight: '100dvh', background: '#f8f6fc', color: '#111827', fontFamily: 'Inter, sans-serif' }}>
            <header
                style={{
                    background: '#ffffff',
                    borderBottom: '1px solid #e5e7eb',
                    padding: '12px 16px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    position: 'sticky',
                    top: 0,
                    zIndex: 40,
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                    <h1 style={{ fontSize: '18px', fontWeight: 800, margin: 0, whiteSpace: 'nowrap', color: '#111827' }}>
                        My Library
                    </h1>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                    <button
                        type="button"
                        onClick={load}
                        disabled={loading}
                        aria-label="Refresh library"
                        style={{
                            padding: '7px 11px',
                            borderRadius: '9px',
                            border: '1px solid #d8ccf0',
                            background: '#ffffff',
                            color: '#571c86',
                            fontWeight: 700,
                            fontSize: '12.5px',
                            cursor: loading ? 'wait' : 'pointer',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {loading ? '…' : '↻ Refresh'}
                    </button>
                    <Link
                        to={backTo}
                        style={{
                            padding: '7px 12px',
                            borderRadius: '9px',
                            background: '#571c86',
                            color: '#ffffff',
                            fontWeight: 700,
                            fontSize: '12.5px',
                            textDecoration: 'none',
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {backLabel}
                    </Link>
                </div>
            </header>

            <main
                style={{
                    maxWidth: '1220px',
                    margin: '0 auto',
                    padding: '14px 14px calc(104px + env(safe-area-inset-bottom, 0px))',
                }}
            >
                {/* Compact Auto-expiry notice */}
                <div
                    style={{
                        background: '#f5eeff',
                        border: '1px solid #e2d4f8',
                        borderRadius: '11px',
                        padding: '9px 12px',
                        marginBottom: '12px',
                        fontSize: '12px',
                        lineHeight: 1.4,
                        color: '#4c1d95',
                    }}
                >
                    ⏳ <strong>Auto-saved for {retentionDays} days</strong> — download anything you want to keep permanently.
                </div>

                {/* Single-Row Segmented Filter Control */}
                <div
                    style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                        gap: '4px',
                        background: '#ece6f7',
                        padding: '4px',
                        borderRadius: '12px',
                        marginBottom: '14px',
                    }}
                >
                    {[
                        { id: 'all', label: 'All', count: items.length },
                        { id: 'thumbnail', label: 'Thumbs', count: items.filter((i) => i.type === 'thumbnail').length },
                        { id: 'resize', label: 'Resized', count: items.filter((i) => i.type === 'resize').length },
                        { id: 'clip', label: 'Clips', count: items.filter((i) => i.type === 'clip').length },
                    ].map((t) => {
                        const active = filter === t.id;
                        return (
                            <button
                                key={t.id}
                                type="button"
                                onClick={() => setFilter(t.id as any)}
                                style={{
                                    padding: '8px 4px',
                                    borderRadius: '9px',
                                    border: 'none',
                                    background: active ? '#571c86' : 'transparent',
                                    color: active ? '#ffffff' : '#4b5563',
                                    fontWeight: 700,
                                    fontSize: '12px',
                                    cursor: 'pointer',
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    boxShadow: active ? '0 2px 6px rgba(87, 28, 134, 0.25)' : 'none',
                                    transition: 'all 0.15s ease',
                                }}
                            >
                                {t.label} ({t.count})
                            </button>
                        );
                    })}
                </div>

                {loading && items.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '3rem 1rem', color: '#6b7280', fontSize: '14px' }}>
                        Loading your saved work...
                    </div>
                ) : filtered.length === 0 ? (
                    <div
                        style={{
                            background: '#ffffff',
                            border: '1px solid #e5e7eb',
                            borderRadius: '16px',
                            padding: '28px 18px',
                            textAlign: 'center',
                            boxShadow: '0 4px 16px rgba(87, 28, 134, 0.04)',
                        }}
                    >
                        <div style={{ fontSize: '36px', marginBottom: '8px' }}>🗂️</div>
                        <h2 style={{ margin: '0 0 6px', fontSize: '18px', fontWeight: 800, color: '#111827' }}>
                            No saved items yet
                        </h2>
                        <p style={{ margin: '0 auto 18px', maxWidth: '340px', color: '#6b7280', fontSize: '13.5px', lineHeight: 1.5 }}>
                            Your thumbnails, carousels, resized images, and viral clips appear here automatically for {retentionDays} days.
                        </p>
                        <Link
                            to={backTo}
                            style={{
                                display: 'inline-block',
                                padding: '11px 20px',
                                borderRadius: '11px',
                                background: 'linear-gradient(135deg, #571c86 0%, #9333ea 100%)',
                                color: '#ffffff',
                                fontWeight: 800,
                                fontSize: '14px',
                                textDecoration: 'none',
                                boxShadow: '0 6px 16px rgba(87, 28, 134, 0.25)',
                            }}
                        >
                            {backCta}
                        </Link>
                    </div>
                ) : (
                    <div
                        style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
                            gap: '14px',
                        }}
                    >
                        {filtered.map((item) => {
                            const mediaUrl = getAuthedLibraryFileUrl(item.file_url);
                            const isVideo = item.type === 'clip' || item.mime_type.startsWith('video/');
                            return (
                                <div
                                    key={item.id}
                                    style={{
                                        background: '#ffffff',
                                        border: '1px solid #e5e7eb',
                                        borderRadius: '14px',
                                        overflow: 'hidden',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        boxShadow: '0 4px 14px rgba(87, 28, 134, 0.05)',
                                    }}
                                >
                                    <div
                                        role={!isVideo ? 'button' : undefined}
                                        tabIndex={!isVideo ? 0 : undefined}
                                        aria-label={!isVideo ? `View ${item.title}` : undefined}
                                        onClick={
                                            !isVideo
                                                ? () => {
                                                      setViewingId(item.id);
                                                      setZoomed(false);
                                                  }
                                                : undefined
                                        }
                                        onKeyDown={
                                            !isVideo
                                                ? (e) => {
                                                      if (e.key === 'Enter' || e.key === ' ') {
                                                          e.preventDefault();
                                                          setViewingId(item.id);
                                                          setZoomed(false);
                                                      }
                                                  }
                                                : undefined
                                        }
                                        style={{
                                            position: 'relative',
                                            background: '#0f0f17',
                                            height: isVideo ? '320px' : '185px',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            overflow: 'hidden',
                                            cursor: !isVideo ? 'zoom-in' : 'default',
                                        }}
                                    >
                                        {isVideo ? (
                                            <video
                                                src={mediaUrl}
                                                controls
                                                preload="metadata"
                                                style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                                            />
                                        ) : (
                                            <img
                                                src={mediaUrl}
                                                alt={item.title}
                                                style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                                            />
                                        )}
                                        {!isVideo && (
                                            <span
                                                aria-hidden="true"
                                                style={{
                                                    position: 'absolute',
                                                    bottom: '8px',
                                                    right: '8px',
                                                    padding: '3px 8px',
                                                    borderRadius: '999px',
                                                    background: 'rgba(17, 17, 27, 0.72)',
                                                    color: '#ffffff',
                                                    fontSize: '10.5px',
                                                    fontWeight: 700,
                                                    pointerEvents: 'none',
                                                }}
                                            >
                                                🔍 Tap to view
                                            </span>
                                        )}
                                        <span
                                            style={{
                                                position: 'absolute',
                                                top: '8px',
                                                right: '8px',
                                                padding: '3px 9px',
                                                borderRadius: '999px',
                                                background: item.days_left <= 2 ? 'rgba(220, 38, 38, 0.9)' : 'rgba(17, 17, 27, 0.78)',
                                                color: '#ffffff',
                                                fontSize: '11px',
                                                fontWeight: 700,
                                            }}
                                        >
                                            {item.days_left}d left
                                        </span>
                                    </div>
                                    <div style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '8px', flex: 1 }}>
                                        <div style={{ fontSize: '14px', fontWeight: 700, color: '#111827', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                            {item.title}
                                        </div>
                                        <div style={{ fontSize: '12px', color: '#6b7280' }}>
                                            {item.type.toUpperCase()}
                                            {item.aspect_ratio ? ` • ${item.aspect_ratio}` : ''}
                                            {item.file_size ? ` • ${formatBytes(item.file_size)}` : ''}
                                        </div>
                                        {isEditablePost(item) && (
                                            <button
                                                type="button"
                                                onClick={() => handleEditItem(item)}
                                                style={{
                                                    padding: '9px 12px',
                                                    borderRadius: '9px',
                                                    border: '1.5px solid #571c86',
                                                    background: '#f5eeff',
                                                    color: '#571c86',
                                                    fontWeight: 800,
                                                    fontSize: '13px',
                                                    cursor: 'pointer',
                                                }}
                                            >
                                                ✏️ Edit Text & Re-save
                                            </button>
                                        )}
                                        <div style={{ display: 'flex', gap: '8px', marginTop: 'auto', paddingTop: '6px' }}>
                                            <button
                                                type="button"
                                                disabled={downloadingId === item.id}
                                                onClick={() => handleDownloadItem(item, mediaUrl, isVideo)}
                                                style={{
                                                    flex: 1,
                                                    textAlign: 'center',
                                                    padding: '9px 12px',
                                                    borderRadius: '9px',
                                                    border: 'none',
                                                    background: '#571c86',
                                                    color: '#ffffff',
                                                    fontWeight: 700,
                                                    fontSize: '13px',
                                                    cursor: downloadingId === item.id ? 'wait' : 'pointer',
                                                    opacity: downloadingId === item.id ? 0.72 : 1,
                                                }}
                                            >
                                                {downloadingId === item.id ? 'Saving…' : '⬇️ Download'}
                                            </button>
                                            <button
                                                type="button"
                                                disabled={sharingId === item.id}
                                                onClick={() => handleShareItem(item, mediaUrl, isVideo)}
                                                style={{
                                                    padding: '9px 12px',
                                                    borderRadius: '9px',
                                                    border: '1px solid #d8ccf0',
                                                    background: '#f5eeff',
                                                    color: '#571c86',
                                                    fontWeight: 700,
                                                    fontSize: '13px',
                                                    cursor: sharingId === item.id ? 'wait' : 'pointer',
                                                    opacity: sharingId === item.id ? 0.72 : 1,
                                                }}
                                            >
                                                {sharingId === item.id ? '…' : 'Share'}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleDelete(item.id)}
                                                style={{
                                                    padding: '9px 12px',
                                                    borderRadius: '9px',
                                                    border: '1px solid #fecaca',
                                                    background: '#fef2f2',
                                                    color: '#dc2626',
                                                    fontWeight: 700,
                                                    fontSize: '13px',
                                                    cursor: 'pointer',
                                                }}
                                            >
                                                Delete
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </main>

            {viewingItem && (() => {
                const viewerUrl = getAuthedLibraryFileUrl(viewingItem.file_url);
                return (
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-label={viewingItem.title || 'Image preview'}
                        onClick={closeViewer}
                        onTouchStart={(e) => {
                            if (!zoomed && e.touches.length === 1) {
                                setTouchStartX(e.touches[0].clientX);
                            }
                        }}
                        onTouchEnd={(e) => {
                            if (!zoomed && touchStartX !== null && e.changedTouches.length === 1) {
                                const deltaX = e.changedTouches[0].clientX - touchStartX;
                                if (Math.abs(deltaX) > 55) {
                                    if (deltaX > 0) showPrevImage();
                                    else showNextImage();
                                }
                            }
                            setTouchStartX(null);
                        }}
                        style={{
                            position: 'fixed',
                            inset: 0,
                            zIndex: 1300,
                            background: 'rgba(10, 8, 18, 0.94)',
                            backdropFilter: 'blur(10px)',
                            WebkitBackdropFilter: 'blur(10px)',
                            display: 'flex',
                            flexDirection: 'column',
                            paddingTop: 'env(safe-area-inset-top, 0px)',
                            paddingBottom: 'env(safe-area-inset-bottom, 0px)',
                        }}
                    >
                        {/* Top Bar */}
                        <div
                            onClick={(e) => e.stopPropagation()}
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: '12px',
                                padding: '12px 14px',
                                color: '#ffffff',
                                flexShrink: 0,
                            }}
                        >
                            <div style={{ minWidth: 0, flex: 1 }}>
                                <div
                                    style={{
                                        fontSize: '14.5px',
                                        fontWeight: 800,
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        whiteSpace: 'nowrap',
                                    }}
                                >
                                    {viewingItem.title}
                                </div>
                                <div style={{ fontSize: '11.5px', color: 'rgba(255, 255, 255, 0.68)', marginTop: '2px' }}>
                                    {viewingItem.type.toUpperCase()}
                                    {viewingItem.aspect_ratio ? ` • ${viewingItem.aspect_ratio}` : ''}
                                    {viewingItem.file_size ? ` • ${formatBytes(viewingItem.file_size)}` : ''}
                                    {imageItems.length > 1 ? ` • ${viewingIndex + 1} / ${imageItems.length}` : ''}
                                </div>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                                <button
                                    type="button"
                                    onClick={() => setZoomed((z) => !z)}
                                    aria-label={zoomed ? 'Fit to screen' : 'Zoom in'}
                                    style={{
                                        height: '38px',
                                        padding: '0 12px',
                                        borderRadius: '999px',
                                        border: '1px solid rgba(255, 255, 255, 0.22)',
                                        background: 'rgba(255, 255, 255, 0.12)',
                                        color: '#ffffff',
                                        fontSize: '12.5px',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                    }}
                                >
                                    {zoomed ? '1× Fit' : '2× Zoom'}
                                </button>
                                <button
                                    type="button"
                                    onClick={closeViewer}
                                    aria-label="Close image viewer"
                                    style={{
                                        width: '38px',
                                        height: '38px',
                                        borderRadius: '50%',
                                        border: '1px solid rgba(255, 255, 255, 0.22)',
                                        background: 'rgba(255, 255, 255, 0.14)',
                                        color: '#ffffff',
                                        fontSize: '17px',
                                        fontWeight: 800,
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                    }}
                                >
                                    ✕
                                </button>
                            </div>
                        </div>

                        {/* Center Image Stage */}
                        <div
                            style={{
                                position: 'relative',
                                flex: 1,
                                minHeight: 0,
                                display: 'flex',
                                alignItems: zoomed ? 'flex-start' : 'center',
                                justifyContent: zoomed ? 'flex-start' : 'center',
                                overflow: zoomed ? 'auto' : 'hidden',
                                padding: zoomed ? '8px' : '8px 12px',
                            }}
                        >
                            {imageItems.length > 1 && !zoomed && (
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        showPrevImage();
                                    }}
                                    aria-label="Previous image"
                                    style={{
                                        position: 'absolute',
                                        left: '10px',
                                        top: '50%',
                                        transform: 'translateY(-50%)',
                                        zIndex: 2,
                                        width: '40px',
                                        height: '40px',
                                        borderRadius: '50%',
                                        border: '1px solid rgba(255, 255, 255, 0.24)',
                                        background: 'rgba(17, 14, 28, 0.72)',
                                        color: '#ffffff',
                                        fontSize: '22px',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                    }}
                                >
                                    ‹
                                </button>
                            )}

                            <img
                                src={viewerUrl}
                                alt={viewingItem.title}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    setZoomed((z) => !z);
                                }}
                                style={
                                    zoomed
                                        ? {
                                              width: '180%',
                                              maxWidth: 'none',
                                              height: 'auto',
                                              margin: '0 auto',
                                              borderRadius: '10px',
                                              cursor: 'zoom-out',
                                              display: 'block',
                                          }
                                        : {
                                              maxWidth: '100%',
                                              maxHeight: '100%',
                                              objectFit: 'contain',
                                              borderRadius: '10px',
                                              boxShadow: '0 16px 48px rgba(0, 0, 0, 0.5)',
                                              cursor: 'zoom-in',
                                              display: 'block',
                                          }
                                }
                            />

                            {imageItems.length > 1 && !zoomed && (
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        showNextImage();
                                    }}
                                    aria-label="Next image"
                                    style={{
                                        position: 'absolute',
                                        right: '10px',
                                        top: '50%',
                                        transform: 'translateY(-50%)',
                                        zIndex: 2,
                                        width: '40px',
                                        height: '40px',
                                        borderRadius: '50%',
                                        border: '1px solid rgba(255, 255, 255, 0.24)',
                                        background: 'rgba(17, 14, 28, 0.72)',
                                        color: '#ffffff',
                                        fontSize: '22px',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                    }}
                                >
                                    ›
                                </button>
                            )}
                        </div>

                        {/* Bottom Action Bar */}
                        <div
                            onClick={(e) => e.stopPropagation()}
                            style={{
                                display: 'flex',
                                flexWrap: 'wrap',
                                gap: '8px',
                                justifyContent: 'center',
                                padding: '12px 14px 16px',
                                flexShrink: 0,
                            }}
                        >
                            <button
                                type="button"
                                disabled={downloadingId === viewingItem.id}
                                onClick={() => handleDownloadItem(viewingItem, viewerUrl, false)}
                                style={{
                                    flex: '1 1 130px',
                                    maxWidth: '220px',
                                    padding: '11px 16px',
                                    borderRadius: '11px',
                                    border: 'none',
                                    background: 'linear-gradient(135deg, #571c86 0%, #9333ea 100%)',
                                    color: '#ffffff',
                                    fontWeight: 800,
                                    fontSize: '13.5px',
                                    cursor: downloadingId === viewingItem.id ? 'wait' : 'pointer',
                                    opacity: downloadingId === viewingItem.id ? 0.72 : 1,
                                }}
                            >
                                {downloadingId === viewingItem.id ? 'Saving…' : '⬇️ Download'}
                            </button>
                            <button
                                type="button"
                                disabled={sharingId === viewingItem.id}
                                onClick={() => handleShareItem(viewingItem, viewerUrl, false)}
                                style={{
                                    padding: '11px 16px',
                                    borderRadius: '11px',
                                    border: '1px solid rgba(255, 255, 255, 0.24)',
                                    background: 'rgba(255, 255, 255, 0.12)',
                                    color: '#ffffff',
                                    fontWeight: 700,
                                    fontSize: '13.5px',
                                    cursor: sharingId === viewingItem.id ? 'wait' : 'pointer',
                                    opacity: sharingId === viewingItem.id ? 0.72 : 1,
                                }}
                            >
                                {sharingId === viewingItem.id ? '…' : 'Share'}
                            </button>
                            {isEditablePost(viewingItem) && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        closeViewer();
                                        handleEditItem(viewingItem);
                                    }}
                                    style={{
                                        padding: '11px 16px',
                                        borderRadius: '11px',
                                        border: '1px solid rgba(196, 181, 253, 0.45)',
                                        background: 'rgba(147, 51, 234, 0.22)',
                                        color: '#f3e8ff',
                                        fontWeight: 700,
                                        fontSize: '13.5px',
                                        cursor: 'pointer',
                                    }}
                                >
                                    ✏️ Edit
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => handleDelete(viewingItem.id)}
                                style={{
                                    padding: '11px 14px',
                                    borderRadius: '11px',
                                    border: '1px solid rgba(248, 113, 113, 0.4)',
                                    background: 'rgba(220, 38, 38, 0.18)',
                                    color: '#fca5a5',
                                    fontWeight: 700,
                                    fontSize: '13.5px',
                                    cursor: 'pointer',
                                }}
                            >
                                Delete
                            </button>
                        </div>
                    </div>
                );
            })()}
        </div>
    );
};
