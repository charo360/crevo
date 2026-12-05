import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { createZipBlob, imageUrlToUint8Array, ZipEntryInput } from '../shared/utils/zip-utils';

const DEFAULT_NATIVE_API_URL = 'https://crevo.app';
const SHARED_TEXT_STORAGE_KEY = 'crevo.sharedText';
const NATIVE_AUTH_TOKEN_STORAGE_KEY = 'crevo.pendingNativeAuthToken';

export async function openNativeGoogleSignIn(referralCode?: string | null): Promise<void> {
    const baseUrl = getApiBaseUrl() || DEFAULT_NATIVE_API_URL;
    const qs = referralCode ? `?ref=${encodeURIComponent(referralCode)}` : '';
    await Browser.open({
        url: `${baseUrl}/api/auth/google/mobile-start${qs}`,
        presentationStyle: 'popover',
    });
}

export function consumePendingNativeAuthToken(): { token: string; isNewUser: boolean } | null {
    if (typeof window === 'undefined') return null;
    try {
        const raw = window.localStorage.getItem(NATIVE_AUTH_TOKEN_STORAGE_KEY);
        if (!raw) return null;
        window.localStorage.removeItem(NATIVE_AUTH_TOKEN_STORAGE_KEY);
        const parsed = JSON.parse(raw);
        if (parsed?.token) {
            return { token: String(parsed.token), isNewUser: Boolean(parsed.isNewUser) };
        }
    } catch {
        // Ignore storage errors
    }
    return null;
}

export function isNativeApp(): boolean {
    return Capacitor.isNativePlatform();
}

/**
 * True when running inside the Capacitor native Android/iOS app OR an installed standalone PWA
 * (where users expect a real mobile app experience rather than a marketing website landing page).
 */
export function isAppShellMode(): boolean {
    if (Capacitor.isNativePlatform()) return true;
    if (typeof window === 'undefined') return false;
    try {
        return (
            window.matchMedia?.('(display-mode: standalone)')?.matches === true ||
            (window.navigator as any)?.standalone === true
        );
    } catch {
        return false;
    }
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

/**
 * Exports multiple images together cleanly:
 * - On Android native: writes all files to Cache and opens the native Share Sheet ONCE with all files
 *   (so users can save all slides to Photos or post an Instagram/TikTok carousel in one tap).
 * - On Web: bundles all slides (+ optional caption.txt) into a single .zip download so browsers
 *   never block or drop files after the 1st download.
 */
export async function exportOrShareImages(params: {
    images: { imageUrl: string; filename: string }[];
    zipFilename: string;
    shareText?: string;
    captionText?: string;
}): Promise<'shared' | 'downloaded'> {
    const { images, zipFilename, shareText, captionText } = params;
    if (images.length === 0) return 'downloaded';

    if (images.length === 1) {
        return exportOrShareImage({
            imageUrl: images[0].imageUrl,
            filename: images[0].filename,
            shareText,
        });
    }

    if (Capacitor.isNativePlatform()) {
        const uris: string[] = [];
        for (let i = 0; i < images.length; i++) {
            const safeName = images[i].filename.replace(/[^a-zA-Z0-9._-]/g, '_');
            const base64Data = await urlToBase64Data(images[i].imageUrl);
            const written = await Filesystem.writeFile({
                path: `${Date.now()}_${i}_${safeName}`,
                data: base64Data,
                directory: Directory.Cache,
            });
            uris.push(written.uri);
        }

        await Share.share({
            title: 'Crevo AI Carousel',
            text: shareText?.trim() || undefined,
            files: uris,
            dialogTitle: `Share or Save All ${uris.length} Slides`,
        });
        return 'shared';
    }

    const entries: ZipEntryInput[] = [];
    for (const img of images) {
        const bytes = await imageUrlToUint8Array(img.imageUrl);
        entries.push({
            name: img.filename.replace(/[^a-zA-Z0-9._-]/g, '_'),
            data: bytes,
        });
    }

    if (captionText?.trim()) {
        entries.push({
            name: 'caption.txt',
            data: new TextEncoder().encode(captionText.trim() + '\n'),
        });
    }

    const zipBlob = createZipBlob(entries);
    const objectUrl = URL.createObjectURL(zipBlob);
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = zipFilename.endsWith('.zip') ? zipFilename : `${zipFilename}.zip`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
    return 'downloaded';
}

let initialized = false;

export function initNativeApp(): void {
    if (initialized || !Capacitor.isNativePlatform()) return;
    initialized = true;

    // Keep WebView below status bar with crisp dark status bar icons over the light app header
    StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
    StatusBar.setStyle({ style: Style.Light }).catch(() => {});
    StatusBar.setBackgroundColor({ color: '#ffffff' }).catch(() => {});

    // Handle deep-link callback from Chrome Custom Tab Google Sign-In (crevo://auth?token=...)
    CapApp.addListener('appUrlOpen', ({ url }) => {
        if (!url || !url.startsWith('crevo://auth')) return;
        try {
            const parsed = new URL(url);
            const token = parsed.searchParams.get('token') || '';
            const isNewUser = parsed.searchParams.get('new') === '1';
            if (token) {
                Browser.close().catch(() => {});
                try {
                    window.localStorage.setItem(
                        NATIVE_AUTH_TOKEN_STORAGE_KEY,
                        JSON.stringify({ token, isNewUser })
                    );
                } catch {
                    // ignore
                }
                window.dispatchEvent(
                    new CustomEvent('crevo:native-auth', {
                        detail: { token, isNewUser },
                    })
                );
            }
        } catch (err) {
            console.warn('Could not parse native auth deep link:', err);
        }
    }).catch(() => {});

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
