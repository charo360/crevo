import React, { FC, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
    readonly platforms: string[];
    readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
    prompt(): Promise<void>;
}

const DISMISS_KEY = 'crevo_pwa_install_dismissed_at';
const DISMISS_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

function isStandaloneMode(): boolean {
    if (typeof window === 'undefined') return true;
    return (
        window.matchMedia('(display-mode: standalone)').matches ||
        (window.navigator as any).standalone === true
    );
}

function isIosSafari(): boolean {
    if (typeof window === 'undefined') return false;
    const ua = window.navigator.userAgent || '';
    const isIos = /iPhone|iPad|iPod/i.test(ua);
    const isOtherBrowser = /CriOS|FxiOS|OPiOS|EdgiOS/i.test(ua);
    return isIos && !isOtherBrowser;
}

function wasRecentlyDismissed(): boolean {
    try {
        const raw = localStorage.getItem(DISMISS_KEY);
        if (!raw) return false;
        return Date.now() - Number(raw) < DISMISS_TTL_MS;
    } catch {
        return false;
    }
}

export const PWAInstallPrompt: FC = () => {
    const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
    const [showIosTip, setShowIosTip] = useState(false);
    const [installing, setInstalling] = useState(false);

    useEffect(() => {
        if (isStandaloneMode() || wasRecentlyDismissed()) return;

        // Android / Chrome / Edge native install prompt
        const handleBeforeInstall = (e: Event) => {
            e.preventDefault();
            setDeferredPrompt(e as BeforeInstallPromptEvent);
        };

        const handleInstalled = () => {
            setDeferredPrompt(null);
            setShowIosTip(false);
        };

        window.addEventListener('beforeinstallprompt', handleBeforeInstall);
        window.addEventListener('appinstalled', handleInstalled);

        // iOS Safari fallback (show gentle tip after 4 seconds on mobile Safari)
        let iosTimer: number | undefined;
        if (isIosSafari()) {
            iosTimer = window.setTimeout(() => {
                if (!isStandaloneMode() && !wasRecentlyDismissed()) {
                    setShowIosTip(true);
                }
            }, 4000);
        }

        return () => {
            window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
            window.removeEventListener('appinstalled', handleInstalled);
            if (iosTimer) window.clearTimeout(iosTimer);
        };
    }, []);

    const dismiss = () => {
        try {
            localStorage.setItem(DISMISS_KEY, String(Date.now()));
        } catch {
            // ignore storage errors
        }
        setDeferredPrompt(null);
        setShowIosTip(false);
    };

    const handleInstall = async () => {
        if (!deferredPrompt) return;
        setInstalling(true);
        try {
            await deferredPrompt.prompt();
            const choice = await deferredPrompt.userChoice;
            if (choice.outcome === 'accepted') {
                setDeferredPrompt(null);
            } else {
                dismiss();
            }
        } catch {
            dismiss();
        } finally {
            setInstalling(false);
        }
    };

    if (!deferredPrompt && !showIosTip) return null;

    return (
        <div
            role="dialog"
            aria-label="Install Crevo AI App"
            style={{
                position: 'fixed',
                left: '16px',
                right: '16px',
                bottom: '84px', // Clears mobile bottom nav bar cleanly
                maxWidth: '400px',
                margin: '0 auto',
                zIndex: 9500,
                background: '#ffffff',
                border: '1px solid #e4dcf2',
                borderRadius: '16px',
                padding: '12px 14px',
                boxShadow: '0 14px 36px rgba(87, 28, 134, 0.18)',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
            }}
        >
            <img
                src="/icon-192.png"
                alt="Crevo AI"
                width={44}
                height={44}
                style={{ borderRadius: '11px', flexShrink: 0, display: 'block' }}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: '14px', fontWeight: 800, color: '#111827', lineHeight: 1.25 }}>
                    Install Crevo AI App
                </div>
                {deferredPrompt ? (
                    <div style={{ fontSize: '12px', color: '#4b5563', marginTop: '2px', lineHeight: 1.35 }}>
                        Add to your home screen for 1-tap studio access.
                    </div>
                ) : (
                    <div style={{ fontSize: '12px', color: '#4b5563', marginTop: '2px', lineHeight: 1.35 }}>
                        Tap <strong>Share</strong> (↑) then <strong>Add to Home Screen</strong>.
                    </div>
                )}
            </div>
            {deferredPrompt && (
                <button
                    type="button"
                    onClick={handleInstall}
                    disabled={installing}
                    style={{
                        background: 'linear-gradient(135deg, #571c86, #7e22ce)',
                        color: '#ffffff',
                        border: 'none',
                        borderRadius: '10px',
                        padding: '8px 14px',
                        fontSize: '13px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        flexShrink: 0,
                    }}
                >
                    {installing ? '...' : 'Install'}
                </button>
            )}
            <button
                type="button"
                onClick={dismiss}
                aria-label="Dismiss install banner"
                style={{
                    background: 'transparent',
                    border: 'none',
                    color: '#9ca3af',
                    fontSize: '18px',
                    lineHeight: 1,
                    padding: '4px',
                    cursor: 'pointer',
                    flexShrink: 0,
                }}
            >
                ×
            </button>
        </div>
    );
};
