import React, { FC } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';

/**
 * Native Mobile App & Installed PWA entry screen.
 * - Signed-in users go straight into the Studio workspace (/dashboard), never a marketing landing page.
 * - Signed-out users get a clean, single-screen mobile app welcome with instant Sign In / Get Started.
 */
export const NativeWelcomePage: FC = () => {
    const { user, loading } = useAuth();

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
                <Link
                    to="/signup"
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        width: '100%',
                        padding: '14px 18px',
                        borderRadius: '14px',
                        background: '#ffffff',
                        color: '#4c1d95',
                        fontSize: '15.5px',
                        fontWeight: 800,
                        textDecoration: 'none',
                        boxShadow: '0 10px 26px rgba(0, 0, 0, 0.28)',
                        boxSizing: 'border-box',
                    }}
                >
                    Get Started Free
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
