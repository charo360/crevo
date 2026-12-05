import React, { FC, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { useAuth } from '../contexts/AuthContext';
import { isNativeApp, openNativeGoogleSignIn } from '../lib/capacitor';
import { getStoredReferralCode } from '../lib/affiliate';

/**
 * Native Mobile App & Installed PWA entry screen.
 * - Signed-in users go straight into the Studio workspace (/dashboard), never a marketing landing page.
 * - Signed-out users get a clean, single-screen mobile app welcome with instant Sign In / Get Started.
 */
export const NativeWelcomePage: FC = () => {
    const { user, loading } = useAuth();
    const [googleBusy, setGoogleBusy] = useState(false);

    const handleQuickGoogle = async () => {
        if (googleBusy) return;
        setGoogleBusy(true);
        try {
            await openNativeGoogleSignIn(getStoredReferralCode());
        } catch (err: any) {
            toast.error(err?.message || 'Could not open Google Sign-In.');
        } finally {
            setGoogleBusy(false);
        }
    };

    if (loading) {
        return (
            <div
                style={{
                    minHeight: '100dvh',
                    background: 'linear-gradient(160deg, #3b0f63 0%, #571c86 55%, #7e22ce 100%)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '16px',
                    color: '#ffffff',
                }}
            >
                <img
                    src="/icon-192.png"
                    alt="Crevo AI"
                    style={{
                        width: '76px',
                        height: '76px',
                        borderRadius: '20px',
                        boxShadow: '0 14px 36px rgba(0, 0, 0, 0.35)',
                    }}
                />
                <div className="spinner" style={{ width: '26px', height: '26px', borderWidth: '3px' }} />
            </div>
        );
    }

    if (user) {
        return <Navigate to="/dashboard" replace />;
    }

    return (
        <div
            style={{
                minHeight: '100dvh',
                boxSizing: 'border-box',
                background: 'linear-gradient(165deg, #1b092e 0%, #42126b 48%, #6d28d9 100%)',
                color: '#ffffff',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                padding: 'max(28px, env(safe-area-inset-top)) 22px max(22px, env(safe-area-inset-bottom))',
                fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
            }}
        >
            {/* Top Brand Hero */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', marginTop: '14px' }}>
                <img
                    src="/icon-192.png"
                    alt="Crevo AI"
                    style={{
                        width: '76px',
                        height: '76px',
                        borderRadius: '20px',
                        boxShadow: '0 16px 40px rgba(0, 0, 0, 0.38)',
                        marginBottom: '16px',
                    }}
                />
                <span
                    style={{
                        fontSize: '11.5px',
                        fontWeight: 800,
                        letterSpacing: '0.12em',
                        textTransform: 'uppercase',
                        color: '#fde047',
                        marginBottom: '6px',
                    }}
                >
                    Crevo AI Studio
                </span>
                <h1
                    style={{
                        margin: '0 0 8px',
                        fontSize: '28px',
                        fontWeight: 900,
                        lineHeight: 1.15,
                        letterSpacing: '-0.02em',
                        color: '#ffffff',
                    }}
                >
                    Create Viral Content in Seconds
                </h1>
                <p
                    style={{
                        margin: 0,
                        fontSize: '14px',
                        lineHeight: 1.5,
                        color: 'rgba(243, 232, 255, 0.86)',
                        maxWidth: '320px',
                    }}
                >
                    Face-locked thumbnails, story carousels, photo retouching &amp; 1080p viral clips — all in one studio.
                </p>
            </div>

            {/* Compact App Highlights */}
            <div
                style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                    margin: '20px auto',
                    width: '100%',
                    maxWidth: '380px',
                }}
            >
                {[
                    {
                        icon: '🚀',
                        title: '1-Click Full Launch Pack',
                        desc: 'Drop 1 video link → thumbnails, carousel, Shorts cover & posts',
                    },
                    {
                        icon: '✨',
                        title: 'Face-Locked Posts & Carousels',
                        desc: 'Lock your real face & physique across every slide and shot',
                    },
                    {
                        icon: '🎬',
                        title: 'Viral Clips with Animated Captions',
                        desc: 'Auto-cut 1080p vertical clips with Hormozi-style pop captions',
                    },
                ].map((item) => (
                    <div
                        key={item.title}
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '12px',
                            padding: '12px 14px',
                            borderRadius: '14px',
                            background: 'rgba(255, 255, 255, 0.09)',
                            border: '1px solid rgba(255, 255, 255, 0.14)',
                            backdropFilter: 'blur(8px)',
                        }}
                    >
                        <div
                            style={{
                                width: '38px',
                                height: '38px',
                                borderRadius: '11px',
                                background: 'rgba(255, 255, 255, 0.14)',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: '19px',
                                flexShrink: 0,
                            }}
                        >
                            {item.icon}
                        </div>
                        <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#ffffff', lineHeight: 1.25 }}>
                                {item.title}
                            </div>
                            <div style={{ fontSize: '12px', color: 'rgba(243, 232, 255, 0.8)', marginTop: '2px', lineHeight: 1.35 }}>
                                {item.desc}
                            </div>
                        </div>
                    </div>
                ))}
            </div>

            {/* Bottom Native App Action Buttons */}
            <div style={{ width: '100%', maxWidth: '380px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {isNativeApp() && (
                    <button
                        type="button"
                        onClick={handleQuickGoogle}
                        disabled={googleBusy}
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '10px',
                            width: '100%',
                            padding: '14px 18px',
                            borderRadius: '14px',
                            border: 'none',
                            background: '#ffffff',
                            color: '#1f2937',
                            fontSize: '15.5px',
                            fontWeight: 800,
                            cursor: googleBusy ? 'wait' : 'pointer',
                            boxShadow: '0 10px 26px rgba(0, 0, 0, 0.28)',
                            boxSizing: 'border-box',
                        }}
                    >
                        <svg width="19" height="19" viewBox="0 0 48 48" aria-hidden="true">
                            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                        </svg>
                        <span>{googleBusy ? 'Opening Google...' : 'Continue with Google'}</span>
                    </button>
                )}
                <Link
                    to="/signup"
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: '100%',
                        padding: '14px 18px',
                        borderRadius: '14px',
                        background: isNativeApp() ? 'rgba(255, 255, 255, 0.16)' : '#ffffff',
                        border: isNativeApp() ? '1.5px solid rgba(255, 255, 255, 0.3)' : 'none',
                        color: isNativeApp() ? '#ffffff' : '#4c1d95',
                        fontSize: '15px',
                        fontWeight: 800,
                        textDecoration: 'none',
                        boxShadow: isNativeApp() ? 'none' : '0 10px 26px rgba(0, 0, 0, 0.28)',
                        boxSizing: 'border-box',
                    }}
                >
                    Sign Up with Email
                </Link>
                <Link
                    to="/login"
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: '100%',
                        padding: '13px 18px',
                        borderRadius: '14px',
                        background: 'rgba(255, 255, 255, 0.12)',
                        border: '1.5px solid rgba(255, 255, 255, 0.28)',
                        color: '#ffffff',
                        fontSize: '15px',
                        fontWeight: 700,
                        textDecoration: 'none',
                        boxSizing: 'border-box',
                    }}
                >
                    I Already Have an Account — Sign In
                </Link>
                <div style={{ textAlign: 'center', fontSize: '11.5px', color: 'rgba(233, 213, 255, 0.72)', marginTop: '6px' }}>
                    <Link to="/privacy" style={{ color: 'inherit', textDecoration: 'none' }}>Privacy</Link>
                    {' · '}
                    <Link to="/terms" style={{ color: 'inherit', textDecoration: 'none' }}>Terms</Link>
                </div>
            </div>
        </div>
    );
};
