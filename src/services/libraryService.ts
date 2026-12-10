import { apiRequest, getAuthToken } from '../lib/api';
import { getApiBaseUrl } from '../lib/capacitor';

const API_BASE = getApiBaseUrl();

export interface LibraryItem {
    id: string;
    type: 'thumbnail' | 'resize' | 'clip';
    title: string;
    platform: string;
    aspect_ratio: string;
    mime_type: string;
    file_size: number;
    created_at: string;
    expires_at: string;
    days_left: number;
    file_url: string;
    edit_state?: Record<string, any> | null;
}

export async function saveImageToLibrary(params: {
    dataUrl: string;
    type?: 'thumbnail' | 'resize' | 'carousel_bg';
    title?: string;
    platform?: string;
    aspectRatio?: string;
    editState?: Record<string, any>;
    replaceId?: string;
}): Promise<{ id: string; file_url: string } | null> {
    const token = getAuthToken();
    if (!token || !params.dataUrl?.startsWith('data:image/')) return null;
    try {
        const res = await apiRequest<{ id: string }>('/api/library/save-image', {
            method: 'POST',
            body: JSON.stringify(params),
        });
        if (res?.id) {
            return { id: res.id, file_url: `/api/library/file/${res.id}` };
        }
        return null;
    } catch (err) {
        console.warn('Background library image save skipped:', err);
        return null;
    }
}

export async function fetchLibraryFileAsDataUrl(fileUrl: string): Promise<string | null> {
    try {
        const res = await fetch(getAuthedLibraryFileUrl(fileUrl));
        if (!res.ok) return null;
        const blob = await res.blob();
        return await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
            reader.onerror = () => resolve('');
            reader.readAsDataURL(blob);
        }).then((dataUrl) => dataUrl || null);
    } catch (err) {
        console.warn('Could not load library file:', err);
        return null;
    }
}

export async function saveVideoClipToLibrary(
    blob: Blob,
    meta: { title?: string; platform?: string; aspectRatio?: string }
): Promise<void> {
    const token = getAuthToken();
    if (!token || !blob || blob.size === 0) return;
    try {
        const qs = new URLSearchParams({
            title: meta.title || 'Viral Short Clip',
            platform: meta.platform || '9:16',
            aspectRatio: meta.aspectRatio || '9:16',
        });
        await fetch(`${API_BASE}/api/library/save-video?${qs.toString()}`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/octet-stream',
            },
            body: blob,
        });
    } catch (err) {
        console.warn('Background library video save skipped:', err);
    }
}

export async function fetchLibrary(): Promise<{ retention_days: number; items: LibraryItem[] }> {
    return apiRequest('/api/library');
}

export async function deleteLibraryItem(id: string): Promise<void> {
    await apiRequest(`/api/library/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function getAuthedLibraryFileUrl(fileUrl: string): string {
    const token = getAuthToken();
    if (!token) return `${API_BASE}${fileUrl}`;
    const sep = fileUrl.includes('?') ? '&' : '?';
    return `${API_BASE}${fileUrl}${sep}token=${encodeURIComponent(token)}`;
}

export interface SavedLaunchPackRecord {
    id: string;
    topic: string;
    pack_data: any;
    repurpose_job_id?: string;
    created_at: string;
    expires_at: string;
}

export async function saveLaunchPack(params: {
    id?: string;
    topic: string;
    pack_data: any;
    repurpose_job_id?: string;
}): Promise<{ id: string; created_at?: string; expires_at?: string } | null> {
    const token = getAuthToken();
    if (!token) return null;
    try {
        return await apiRequest('/api/launch-packs', {
            method: 'POST',
            body: JSON.stringify(params),
        });
    } catch (err) {
        console.warn('Background launch pack save skipped:', err);
        return null;
    }
}

export async function fetchLaunchPacks(): Promise<{ packs: SavedLaunchPackRecord[] }> {
    return apiRequest('/api/launch-packs');
}

export async function deleteLaunchPack(id: string): Promise<void> {
    await apiRequest(`/api/launch-packs/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export interface SavedCarouselRecord {
    id: string;
    topic: string;
    deck_data: any;
    created_at: string;
    expires_at: string;
}

export async function saveCarouselDeck(params: {
    id?: string;
    topic: string;
    deck_data: any;
}): Promise<{ id: string; created_at?: string; expires_at?: string } | null> {
    const token = getAuthToken();
    if (!token) return null;
    try {
        return await apiRequest('/api/carousels', {
            method: 'POST',
            body: JSON.stringify(params),
        });
    } catch (err) {
        console.warn('Background carousel deck save skipped:', err);
        return null;
    }
}

export async function fetchCarouselDecks(): Promise<{ decks: SavedCarouselRecord[] }> {
    return apiRequest('/api/carousels');
}

export async function deleteCarouselDeck(id: string): Promise<void> {
    await apiRequest(`/api/carousels/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
