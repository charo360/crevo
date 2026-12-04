import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

const DEFAULT_NATIVE_API_URL = 'https://crevo.app';
const SHARED_TEXT_STORAGE_KEY = 'crevo.sharedText';

export function isNativeApp(): boolean {
    return Capacitor.isNativePlatform();
}

export function getApiBaseUrl(): string {
    const envUrl = (import.meta.env.VITE_API_URL || '').trim();
    if (envUrl) return envUrl.replace(/\/$/, '');
    if (Capacitor.isNativePlatform()) return DEFAULT_NATIVE_API_URL;
    return '';
}

export function consumeSharedText(): string | null {
    if (typeof window === 'undefined') return null;
    try {
        const val = window.localStorage.getItem(SHARED_TEXT_STORAGE_KEY);
        if (val && val.trim()) {
            window.localStorage.removeItem(SHARED_TEXT_STORAGE_KEY);
            return val.trim();
        }
    } catch {
        // Ignore storage errors
    }
    return null;
}

async function urlToBase64Data(imageUrl: string): Promise<string> {
    if (imageUrl.startsWith('data:')) {
        const commaIdx = imageUrl.indexOf(',');
        return commaIdx >= 0 ? imageUrl.slice(commaIdx + 1) : imageUrl;
    }
    const resp = await fetch(imageUrl);
    const blob = await resp.blob();
    return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
            const result = typeof reader.result === 'string' ? reader.result : '';
            const commaIdx = result.indexOf(',');
            resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
        };
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
}

/**
 * Exports a generated image cleanly on both Android native (writes to cache & opens native Share Sheet
 * so users can post directly to Instagram/TikTok/YouTube or save to Photos) and web (<a download>).
 */
export async function exportOrShareImage(params: {
    imageUrl: string;
    filename: string;
    shareText?: string;
    preferNativeShare?: boolean;
}): Promise<'shared' | 'downloaded'> {
    const { imageUrl, filename, shareText, preferNativeShare = false } = params;

    if (Capacitor.isNativePlatform()) {
        const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, '_');
        const base64Data = await urlToBase64Data(imageUrl);
        const written = await Filesystem.writeFile({
            path: safeName,
            data: base64Data,
            directory: Directory.Cache,
        });

        await Share.share({
            title: 'Crevo AI',
            text: shareText?.trim() || undefined,
            files: [written.uri],
            dialogTitle: 'Share or Save Crevo AI Design',
        });
        return 'shared';
    }

    // Web Share API when explicitly tapping "Share" on supported mobile browsers
    if (preferNativeShare && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
            const resp = await fetch(imageUrl);
            const blob = await resp.blob();
            const file = new File([blob], filename, { type: blob.type || 'image/png' });
            const sharePayload: ShareData = {
                title: 'Crevo AI',
                text: shareText?.trim() || undefined,
                files: [file],
            };
            if (!navigator.canShare || navigator.canShare(sharePayload)) {
                await navigator.share(sharePayload);
                return 'shared';
            }
        } catch (err: any) {
            if (err?.name === 'AbortError') return 'shared';
            // Fall through to standard download
        }
    }

    const link = document.createElement('a');
    link.href = imageUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return 'downloaded';
}

let initialized = false;

export function initNativeApp(): void {
    if (initialized || !Capacitor.isNativePlatform()) return;
    initialized = true;

    // Use dark status bar icons over the light app header for crisp contrast on Android 15/16 edge-to-edge
    StatusBar.setStyle({ style: Style.Light }).catch(() => {});
    StatusBar.setBackgroundColor({ color: '#ffffff' }).catch(() => {});

    // Handle Android hardware back button cleanly
    CapApp.addListener('backButton', ({ canGoBack }) => {
        if (canGoBack && window.history.length > 1) {
            window.history.back();
        } else {
            CapApp.exitApp();
        }
    }).catch(() => {});

    // Hide splash screen smoothly once initial render paints
    requestAnimationFrame(() => {
        SplashScreen.hide({ fadeOutDuration: 250 }).catch(() => {});
    });
}
