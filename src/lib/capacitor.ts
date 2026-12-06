import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { toast } from 'react-toastify';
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

interface CrevoNativeInterface {
    isAvailable?: () => boolean;
    saveUrl?: (requestId: string, url: string, filename: string, mimeType: string) => void;
    saveBase64?: (requestId: string, base64Data: string, filename: string, mimeType: string) => void;
    openSavedFile?: (contentUri: string, mimeType: string) => void;
    reloadFresh?: () => void;
}

let lastSavedNativeFile: { uri: string; mime: string; folder: string } | null = null;

export function openLastSavedFile(): boolean {
    const bridge = getCrevoNativeBridge();
    if (!bridge || typeof bridge.openSavedFile !== 'function' || !lastSavedNativeFile) {
        return false;
    }
    bridge.openSavedFile(lastSavedNativeFile.uri || '', lastSavedNativeFile.mime || 'image/*');
    return true;
}

export function notifySavedOnDevice(label = 'Saved to Gallery'): void {
    const bridge = getCrevoNativeBridge();
    const canOpen = Boolean(bridge && typeof bridge.openSavedFile === 'function' && lastSavedNativeFile);
    const isDownloadFolder = Boolean(lastSavedNativeFile?.folder?.startsWith('Downloads'));
    const cta = isDownloadFolder ? 'Tap to open →' : 'Tap to open Gallery →';
    toast.success(canOpen ? `${label} — ${cta}` : `${label} (check Gallery / My Files)!`, {
        autoClose: 5500,
        onClick: canOpen ? () => openLastSavedFile() : undefined,
        style: canOpen ? { cursor: 'pointer' } : undefined,
    });
}

function getCrevoNativeBridge(): CrevoNativeInterface | null {
    if (typeof window === 'undefined') return null;
    const bridge = (window as any).CrevoNative as CrevoNativeInterface | undefined;
    if (bridge && typeof bridge.saveUrl === 'function' && typeof bridge.saveBase64 === 'function') {
        return bridge;
    }
    return null;
}

export function reloadNativeAppFresh(): void {
    const bridge = getCrevoNativeBridge();
    if (bridge && typeof bridge.reloadFresh === 'function') {
        bridge.reloadFresh();
        return;
    }
    if (typeof window !== 'undefined') {
        window.location.reload();
    }
}

function utf8ToBase64(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

function inferMimeFromFilename(filename: string, provided?: string): string {
    if (provided && provided.trim() && provided !== 'application/octet-stream') {
        return provided.split(';')[0].trim();
    }
    const lower = (filename || '').toLowerCase();
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.mp4')) return 'video/mp4';
    if (lower.endsWith('.txt')) return 'text/plain';
    if (lower.endsWith('.zip')) return 'application/zip';
    return 'image/png';
}

async function saveViaCrevoNativeBridge(params: {
    fileUrl?: string;
    textContent?: string;
    filename: string;
    mimeType?: string;
}): Promise<string> {
    const bridge = getCrevoNativeBridge();
    if (!bridge) {
        throw new Error('Native downloader bridge unavailable');
    }
    const requestId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const safeName = makeUniqueFilename(params.filename);
    const mime = inferMimeFromFilename(safeName, params.mimeType);

    const waitForResult = new Promise<string>((resolve, reject) => {
        const timer = window.setTimeout(() => {
            window.removeEventListener('crevo:native-download', handler as EventListener);
            reject(new Error('Download timed out. Please try again.'));
        }, 90000);

        const handler = (event: CustomEvent) => {
            const detail = event?.detail;
            if (!detail || detail.requestId !== requestId) return;
            window.clearTimeout(timer);
            window.removeEventListener('crevo:native-download', handler as EventListener);
            if (detail.ok) {
                const folder = detail.folder || 'Gallery / Downloads';
                lastSavedNativeFile = {
                    uri: typeof detail.uri === 'string' ? detail.uri : '',
                    mime: typeof detail.mime === 'string' ? detail.mime : mime,
                    folder,
                };
                resolve(folder);
            } else {
                reject(new Error(detail.error || 'Could not save file'));
            }
        };

        window.addEventListener('crevo:native-download', handler as EventListener);
    });

    if (typeof params.textContent === 'string') {
        bridge.saveBase64!(requestId, utf8ToBase64(params.textContent), safeName, mime);
        return waitForResult;
    }

    if (!params.fileUrl) {
        throw new Error('No file data provided to save.');
    }

    if (isRemoteHttpUrl(params.fileUrl)) {
        bridge.saveUrl!(requestId, resolveAbsoluteUrl(params.fileUrl), safeName, mime);
        return waitForResult;
    }

    const base64Data = await urlToBase64Data(params.fileUrl);
    bridge.saveBase64!(requestId, base64Data, safeName, mime);
    return waitForResult;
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

function sanitizeFilename(filename: string): string {
    const cleaned = (filename || 'crevo-file.png').replace(/[^a-zA-Z0-9._-]/g, '_');
    return cleaned.length > 0 ? cleaned : `crevo-file-${Date.now()}.png`;
}

function makeUniqueFilename(filename: string): string {
    const safe = sanitizeFilename(filename);
    const dotIdx = safe.lastIndexOf('.');
    const stamp = Date.now().toString(36);
    if (dotIdx > 0 && dotIdx < safe.length - 1) {
        const base = safe.slice(0, dotIdx).slice(0, 48);
        const ext = safe.slice(dotIdx);
        return `${base}-${stamp}${ext}`;
    }
    return `${safe.slice(0, 48)}-${stamp}`;
}

function resolveAbsoluteUrl(url: string): string {
    if (!url) return url;
    if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:') || url.startsWith('blob:')) {
        return url;
    }
    if (url.startsWith('/')) {
        const origin =
            typeof window !== 'undefined' && window.location?.origin?.startsWith('http')
                ? window.location.origin
                : DEFAULT_NATIVE_API_URL;
        return `${origin}${url}`;
    }
    return url;
}

function isRemoteHttpUrl(url: string): boolean {
    const abs = resolveAbsoluteUrl(url);
    return abs.startsWith('http://') || abs.startsWith('https://');
}

function isShareCanceledError(err: any): boolean {
    if (!err) return false;
    if (err.name === 'AbortError') return true;
    const msg = String(err.message || err).toLowerCase();
    return msg.includes('cancel') || msg.includes('dismiss');
}

async function urlToBase64Data(fileUrl: string): Promise<string> {
    if (fileUrl.startsWith('data:')) {
        const commaIdx = fileUrl.indexOf(',');
        return commaIdx >= 0 ? fileUrl.slice(commaIdx + 1) : fileUrl;
    }
    const resp = await fetch(resolveAbsoluteUrl(fileUrl));
    if (!resp.ok) {
        throw new Error(`Could not fetch file (HTTP ${resp.status})`);
    }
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

async function writeNativeFile(params: {
    fileUrl?: string;
    textContent?: string;
    path: string;
    directory: Directory;
}): Promise<string> {
    const { fileUrl, textContent, path, directory } = params;

    if (typeof textContent === 'string') {
        const written = await Filesystem.writeFile({
            path,
            data: textContent,
            directory,
            encoding: Encoding.UTF8,
            recursive: true,
        });
        return written.uri;
    }

    if (!fileUrl) {
        throw new Error('No file data provided to save.');
    }

    const base64Data = await urlToBase64Data(fileUrl);
    const written = await Filesystem.writeFile({
        path,
        data: base64Data,
        directory,
        recursive: true,
    });
    return written.uri;
}

export type ExportResultMode = 'saved' | 'shared' | 'downloaded';

/**
 * Universal download / share helper for images, MP4 videos, and text files across Web and Android Native:
 * - Android Native (Download): Uses CrevoNative MediaStore bridge (v1.1.6+) to save images straight to
 *   Gallery (Pictures/Crevo AI), videos straight to Gallery (Movies/Crevo AI), and text/ZIPs to
 *   Downloads/Crevo AI with zero permissions. Falls back cleanly to Filesystem / Share Sheet on older APKs.
 * - Android Native (Share): Writes to Cache and opens Android Share Sheet.
 * - Web: Triggers a reliable browser file download (or Web Share API when preferNativeShare=true).
 */
export async function exportOrShareFile(params: {
    fileUrl?: string;
    textContent?: string;
    mimeType?: string;
    filename: string;
    shareText?: string;
    dialogTitle?: string;
    preferNativeShare?: boolean;
}): Promise<ExportResultMode> {
    const {
        fileUrl,
        textContent,
        mimeType,
        filename,
        shareText,
        dialogTitle,
        preferNativeShare = false,
    } = params;

    const safeName = sanitizeFilename(filename);

    if (Capacitor.isNativePlatform()) {
        if (preferNativeShare) {
            const cachePath = `${Date.now()}_${safeName}`;
            const uri = await writeNativeFile({
                fileUrl,
                textContent,
                path: cachePath,
                directory: Directory.Cache,
            });
            try {
                await Share.share({
                    title: 'Crevo AI',
                    text: shareText?.trim() || undefined,
                    files: [uri],
                    dialogTitle: dialogTitle || 'Share or Save Crevo AI File',
                });
            } catch (err) {
                if (!isShareCanceledError(err)) throw err;
            }
            return 'shared';
        }

        // Primary path (v1.1.6+): Native Android MediaStore saver -> Pictures/Crevo AI, Movies/Crevo AI, or Downloads/Crevo AI
        if (getCrevoNativeBridge()) {
            await saveViaCrevoNativeBridge({
                fileUrl,
                textContent,
                filename: safeName,
                mimeType,
            });
            return 'saved';
        }

        // Fallback for older v1.1.5 APK: Direct save into Documents/Crevo AI or Cache + Share Sheet
        const uniqueName = makeUniqueFilename(safeName);
        try {
            await writeNativeFile({
                fileUrl,
                textContent,
                path: `Crevo AI/${uniqueName}`,
                directory: Directory.Documents,
            });
            return 'saved';
        } catch (docErr) {
            console.warn('Direct save to Documents/Crevo AI failed, opening Share Sheet instead:', docErr);
            const cachePath = `${Date.now()}_${safeName}`;
            const uri = await writeNativeFile({
                fileUrl,
                textContent,
                path: cachePath,
                directory: Directory.Cache,
            });
            try {
                await Share.share({
                    title: 'Crevo AI',
                    text: shareText?.trim() || undefined,
                    files: [uri],
                    dialogTitle: dialogTitle || 'Save or Share Crevo AI File',
                });
            } catch (err) {
                if (!isShareCanceledError(err)) throw err;
            }
            return 'shared';
        }
    }

    // Web Share API when explicitly tapping "Share" on supported mobile browsers
    if (preferNativeShare && fileUrl && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
            const resp = await fetch(resolveAbsoluteUrl(fileUrl));
            if (resp.ok) {
                const blob = await resp.blob();
                const file = new File([blob], safeName, { type: mimeType || blob.type || 'application/octet-stream' });
                const sharePayload: ShareData = {
                    title: 'Crevo AI',
                    text: shareText?.trim() || undefined,
                    files: [file],
                };
                if (!navigator.canShare || navigator.canShare(sharePayload)) {
                    await navigator.share(sharePayload);
                    return 'shared';
                }
            }
        } catch (err: any) {
            if (isShareCanceledError(err)) return 'shared';
            // Fall through to standard browser download
        }
    }

    // Web download: plain text
    if (typeof textContent === 'string') {
        const blob = new Blob([textContent], { type: mimeType || 'text/plain;charset=utf-8' });
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = safeName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
        return 'downloaded';
    }

    if (!fileUrl) {
        throw new Error('No file URL provided for download.');
    }

    // Web download: fetch remote/API URLs into a Blob so browser always downloads with the requested filename
    if (isRemoteHttpUrl(fileUrl)) {
        try {
            const resp = await fetch(resolveAbsoluteUrl(fileUrl));
            if (resp.ok) {
                const blob = await resp.blob();
                const objectUrl = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = objectUrl;
                link.download = safeName;
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
                setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
                return 'downloaded';
            }
        } catch {
            // Fall through to direct link download
        }
    }

    const link = document.createElement('a');
    link.href = fileUrl;
    link.download = safeName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return 'downloaded';
}

/**
 * Exports a generated image cleanly on both Android native and web.
 */
export async function exportOrShareImage(params: {
    imageUrl: string;
    filename: string;
    shareText?: string;
    preferNativeShare?: boolean;
}): Promise<ExportResultMode> {
    return exportOrShareFile({
        fileUrl: params.imageUrl,
        filename: params.filename,
        shareText: params.shareText,
        preferNativeShare: params.preferNativeShare,
        dialogTitle: 'Share or Save Crevo AI Design',
    });
}

/**
 * Exports multiple images together cleanly:
 * - On Android native: saves all files directly to Documents/Crevo AI (so they immediately appear in Gallery
 *   & My Files), and opens the native Share Sheet with all files attached so users can post to IG/TikTok in 1 tap.
 * - On Web: bundles all slides (+ optional caption.txt) into a single .zip download so browsers
 *   never block or drop files after the 1st download.
 */
export async function exportOrShareImages(params: {
    images: { imageUrl: string; filename: string }[];
    zipFilename: string;
    shareText?: string;
    captionText?: string;
}): Promise<ExportResultMode> {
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
        if (getCrevoNativeBridge()) {
            for (const img of images) {
                await saveViaCrevoNativeBridge({
                    fileUrl: img.imageUrl,
                    filename: img.filename,
                });
            }
            return 'saved';
        }

        const savedUris: string[] = [];
        let savedToDocuments = true;

        for (let i = 0; i < images.length; i++) {
            const uniqueName = makeUniqueFilename(images[i].filename);
            try {
                const uri = await writeNativeFile({
                    fileUrl: images[i].imageUrl,
                    path: `Crevo AI/${uniqueName}`,
                    directory: Directory.Documents,
                });
                savedUris.push(uri);
            } catch {
                savedToDocuments = false;
                const uri = await writeNativeFile({
                    fileUrl: images[i].imageUrl,
                    path: `${Date.now()}_${i}_${sanitizeFilename(images[i].filename)}`,
                    directory: Directory.Cache,
                });
                savedUris.push(uri);
            }
        }

        try {
            await Share.share({
                title: 'Crevo AI',
                text: shareText?.trim() || undefined,
                files: savedUris,
                dialogTitle: `Share or Save All ${savedUris.length} Files`,
            });
            return savedToDocuments ? 'saved' : 'shared';
        } catch (err) {
            if (isShareCanceledError(err)) {
                return savedToDocuments ? 'saved' : 'shared';
            }
            if (savedToDocuments) return 'saved';
            throw err;
        }
    }

    const entries: ZipEntryInput[] = [];
    for (const img of images) {
        const bytes = await imageUrlToUint8Array(img.imageUrl);
        entries.push({
            name: sanitizeFilename(img.filename),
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
