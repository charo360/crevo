import React, { FC, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { apiRequest } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext';
import { isNativeApp, openNativeGoogleSignIn } from '../../lib/capacitor';
import { getStoredReferralCode } from '../../lib/affiliate';

declare global {
    interface Window {
        google?: {
            accounts?: {
                id?: {
                    initialize: (config: {
                        client_id: string;
                        callback: (response: { credential?: string }) => void;
                        auto_select?: boolean;
                        cancel_on_tap_outside?: boolean;
                    }) => void;
                    renderButton: (
                        parent: HTMLElement,
                        options: {
                            type?: 'standard' | 'icon';
                            theme?: 'outline' | 'filled_blue' | 'filled_black';
                            size?: 'large' | 'medium' | 'small';
                            text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
                            shape?: 'rectangular' | 'pill' | 'circle' | 'square';
                            width?: number | string;
                            logo_alignment?: 'left' | 'center';
                        }
                    ) => void;
                };
            };
        };
    }
}

interface GoogleSignInButtonProps {
    mode?: 'signin' | 'signup';
}

let gsiScriptPromise: Promise<void> | null = null;

function loadGoogleIdentityScript(): Promise<void> {
    if (typeof window === 'undefined') return Promise.resolve();
    if (window.google?.accounts?.id) return Promise.resolve();
    if (gsiScriptPromise) return gsiScriptPromise;

    gsiScriptPromise = new Promise((resolve, reject) => {
        const existing = document.querySelector<HTMLScriptElement>('script[src="https://accounts.google.com/gsi/client"]');
        if (existing) {
            existing.addEventListener('load', () => resolve());
            existing.addEventListener('error', () => reject(new Error('Failed to load Google Sign-In script')));
            return;
        }
        const script = document.createElement('script');
        script.src = 'https://accounts.google.com/gsi/client';
        script.async = true;
        script.defer = true;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Failed to load Google Sign-In script'));
        document.head.appendChild(script);
    });

    return gsiScriptPromise;
}

export const GoogleSignInButton: FC<GoogleSignInButtonProps> = ({ mode = 'signin' }) => {
    const { signInWithGoogle } = useAuth();
    const navigate = useNavigate();
    const buttonContainerRef = useRef<HTMLDivElement>(null);
    const [clientId, setClientId] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    // Step 1: Fetch Google Client ID so the container div mounts first
    useEffect(() => {
        let cancelled = false;
        apiRequest<{ enabled: boolean; clientId: string | null }>('/api/auth/google/config')
            .then((cfg) => {
                if (!cancelled && cfg?.enabled && cfg.clientId) {
                    setClientId(cfg.clientId);
                }
            })
            .catch((err) => {
                console.warn('Google Sign-In config unavailable:', err);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const nativeMode = isNativeApp();

    // Step 2: Once clientId is ready and buttonContainerRef is mounted (web only — native uses Chrome Custom Tab)
    useEffect(() => {
        if (!clientId || nativeMode) return;
        let cancelled = false;

        async function renderGoogleButton() {
            try {
                await loadGoogleIdentityScript();
                if (cancelled || !window.google?.accounts?.id || !buttonContainerRef.current) return;

                window.google.accounts.id.initialize({
                    client_id: clientId,
                    callback: async (response) => {
                        if (!response?.credential) {
                            toast.error('Google sign-in did not return a credential.');
                            return;
                        }
                        setBusy(true);
                        try {
                            const { error, isNewUser } = await signInWithGoogle(response.credential);
                            if (error) {
                                toast.error(error.message || 'Google sign-in failed.');
                            } else {
                                toast.success(isNewUser ? 'Account created with Google!' : 'Signed in with Google!');
                                navigate('/dashboard');
                            }
                        } finally {
                            setBusy(false);
                        }
                    },
                });

                buttonContainerRef.current.innerHTML = '';
                const containerWidth = Math.min(360, Math.max(260, buttonContainerRef.current.offsetWidth || 340));
                window.google.accounts.id.renderButton(buttonContainerRef.current, {
                    type: 'standard',
                    theme: 'outline',
                    size: 'large',
                    text: mode === 'signup' ? 'signup_with' : 'continue_with',
                    shape: 'rectangular',
                    width: containerWidth,
                    logo_alignment: 'left',
                });
            } catch (err) {
                console.warn('Google Sign-In initialization skipped:', err);
            }
        }

        renderGoogleButton();
        return () => {
            cancelled = true;
        };
    }, [clientId, mode, navigate, signInWithGoogle]);

    if (!clientId) return null;

    const handleNativeGoogleClick = async () => {
        if (busy) return;
        setBusy(true);
        try {
            await openNativeGoogleSignIn(getStoredReferralCode());
        } catch (err: any) {
            toast.error(err?.message || 'Could not open Google Sign-In.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <div style={{ marginBottom: '12px' }}>
            {nativeMode ? (
                <button
                    type="button"
                    onClick={handleNativeGoogleClick}
                    disabled={busy}
                    style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '10px',
                        padding: '11px 16px',
                        borderRadius: '10px',
                        border: '1.5px solid #dadce0',
                        background: '#ffffff',
                        color: '#1f2937',
                        fontSize: '14.5px',
                        fontWeight: 700,
                        cursor: busy ? 'wait' : 'pointer',
                        boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
                    }}
                >
                    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
                        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                        <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                    </svg>
                    <span>
                        {busy
                            ? 'Opening Google...'
                            : mode === 'signup'
                              ? 'Sign up with Google'
                              : 'Continue with Google'}
                    </span>
                </button>
            ) : (
                <div
                    ref={buttonContainerRef}
                    style={{
                        display: 'flex',
                        justifyContent: 'center',
                        minHeight: '42px',
                        opacity: busy ? 0.65 : 1,
                        pointerEvents: busy ? 'none' : 'auto',
                    }}
                />
            )}
            {busy && (
                <p style={{ textAlign: 'center', fontSize: '12px', color: '#6b7280', marginTop: '4px' }}>
                    Signing in with Google...
                </p>
            )}
            <div
                style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    marginTop: '12px',
                    color: '#9ca3af',
                    fontSize: '12px',
                    fontWeight: 500,
                }}
            >
                <span style={{ flex: 1, height: '1px', background: '#e5e7eb' }} />
                <span>or continue with email</span>
                <span style={{ flex: 1, height: '1px', background: '#e5e7eb' }} />
            </div>
        </div>
    );
};
