import React, { FC, useState, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { useAuth } from '../contexts/AuthContext';
import { isNativeApp, reloadNativeAppFresh } from '../lib/capacitor';
import { apiRequest } from '../lib/api';

interface ProfilePageProps {
    backTo?: string;
    backLabel?: string;
    embedded?: boolean;
}

export const ProfilePage: FC<ProfilePageProps> = ({
    backTo = '/dashboard',
    backLabel = '← Studio',
    embedded = false,
}) => {
    const { user, signOut, updateProfile, loading: authLoading, credits, refreshCredits } = useAuth();
    const navigate = useNavigate();
    const [loading, setLoading] = useState(false);
    const [email, setEmail] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [openSection, setOpenSection] = useState<'none' | 'email' | 'password' | 'delete'>('none');
    const [deleteConfirmText, setDeleteConfirmText] = useState('');
    const [deletingAccount, setDeletingAccount] = useState(false);

    useEffect(() => {
        if (user?.email) {
            setEmail(user.email);
        }
    }, [user]);

    useEffect(() => {
        if (user) {
            refreshCredits();
        }
    }, [user, refreshCredits]);

    const handleUpdateEmail = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!email || email === user?.email) return;
        setLoading(true);
        try {
            const { error: updateError } = await updateProfile({ email });
            if (updateError) {
                toast.error(updateError.message || 'Failed to update email');
            } else {
                toast.success('Email updated successfully!');
                setOpenSection('none');
            }
        } catch (err: any) {
            toast.error(err.message || 'Failed to update email');
        } finally {
            setLoading(false);
        }
    };

    const handleUpdatePassword = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!newPassword || newPassword !== confirmPassword) {
            toast.error('Passwords do not match');
            return;
        }
        if (newPassword.length < 6) {
            toast.error('Password must be at least 6 characters');
            return;
        }
        setLoading(true);
        try {
            const { error: updateError } = await updateProfile({ password: newPassword });
            if (updateError) {
                toast.error(updateError.message || 'Failed to update password');
            } else {
                toast.success('Password updated successfully!');
                setNewPassword('');
                setConfirmPassword('');
                setOpenSection('none');
            }
        } catch (err: any) {
            toast.error(err.message || 'Failed to update password');
        } finally {
            setLoading(false);
        }
    };

    const handleSignOut = async () => {
        await signOut();
        toast.success('Signed out successfully');
        navigate('/');
    };

    const handleDeleteAccount = async (e: React.FormEvent) => {
        e.preventDefault();
        if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') {
            toast.error('Please type DELETE to confirm.');
            return;
        }
        setDeletingAccount(true);
        try {
            await apiRequest('/api/auth/account', { method: 'DELETE' });
            await signOut();
            toast.success('Your account and data have been permanently deleted.');
            navigate('/');
        } catch (err: any) {
            toast.error(err?.message || 'Could not delete account.');
        } finally {
            setDeletingAccount(false);
        }
    };

    if (authLoading) {
        return (
            <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#f8f6fc', color: '#571c86', gap: '12px' }}>
                <div className="spinner" />
                <span style={{ fontSize: '14px', fontWeight: 700 }}>Loading account...</span>
            </div>
        );
    }

    if (!user) {
        return (
            <div style={{ minHeight: '100dvh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#f8f6fc', padding: '24px', textAlign: 'center' }}>
                <p style={{ fontSize: '15px', fontWeight: 700, color: '#374151', marginBottom: '14px' }}>
                    Sign in to view your account.
                </p>
                <Link
                    to="/login"
                    style={{
                        padding: '11px 22px',
                        borderRadius: '11px',
                        background: '#571c86',
                        color: '#ffffff',
                        fontWeight: 700,
                        textDecoration: 'none',
                    }}
                >
                    Sign In
                </Link>
            </div>
        );
    }

    const joinedDate = user?.created_at
        ? new Date(user.created_at).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
        : null;

    return (
        <div
            className="profile-page"
            style={{
                minHeight: embedded ? 'auto' : '100dvh',
                background: '#f8f6fc',
                color: '#111827',
                fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
            }}
        >
            {/* Sticky Single-Row Header */}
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
                <h1 style={{ margin: 0, fontSize: '18px', fontWeight: 800, color: '#111827' }}>Account</h1>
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
            </header>

            <main
                style={{
                    maxWidth: '680px',
                    margin: '0 auto',
                    padding: embedded ? '12px 14px 20px' : '16px 14px calc(108px + env(safe-area-inset-bottom, 0px))',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '14px',
                }}
            >
                {/* Hero User + Credits Card */}
                <div
                    style={{
                        background: 'linear-gradient(135deg, #4c1d95 0%, #7e22ce 100%)',
                        borderRadius: '18px',
                        padding: '18px 16px',
                        color: '#ffffff',
                        boxShadow: '0 10px 28px rgba(87, 28, 134, 0.22)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '14px',
                    }}
                >
                    <div
                        style={{
                            width: '54px',
                            height: '54px',
                            borderRadius: '50%',
                            background: 'rgba(255, 255, 255, 0.2)',
                            border: '2px solid rgba(255, 255, 255, 0.4)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: '22px',
                            fontWeight: 900,
                            flexShrink: 0,
                        }}
                    >
                        {user.email?.charAt(0).toUpperCase() || 'U'}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                            style={{
                                fontSize: '15px',
                                fontWeight: 800,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                            }}
                        >
                            {user.email}
                        </div>
                        <div style={{ fontSize: '12px', color: '#e9d5ff', marginTop: '2px' }}>
                            {joinedDate ? `Creator since ${joinedDate}` : 'Crevo AI Creator'}
                        </div>
                        <div style={{ marginTop: '8px', display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '4px 10px', borderRadius: '999px', background: 'rgba(255, 255, 255, 0.18)', fontSize: '12px', fontWeight: 800 }}>
                            <span>⚡</span>
                            <span>{credits ? `${credits.balance} Credits` : 'Loading credits...'}</span>
                        </div>
                    </div>
                </div>

                {/* 2x2 Quick Access Grid */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px' }}>
                    {[
                        {
                            to: embedded ? '/app/credits' : '/dashboard/credits',
                            icon: '⚡',
                            title: 'Credits & Plans',
                            sub: credits ? `${credits.balance} available` : 'Top up or upgrade',
                        },
                        {
                            to: embedded ? '/app/brand' : '/dashboard/brand-kit',
                            icon: '⭐',
                            title: 'Brand Kit',
                            sub: 'Faces, logo & colors',
                        },
                        {
                            to: embedded ? '/app/library' : '/dashboard/library',
                            icon: '📁',
                            title: 'My Library',
                            sub: '7-day saved work',
                        },
                        {
                            to: embedded ? '/app/affiliates' : '/affiliates',
                            icon: '🤝',
                            title: 'Earn 30%',
                            sub: 'Affiliate program',
                        },
                    ].map((card) => (
                        <Link
                            key={card.to}
                            to={card.to}
                            style={{
                                background: '#ffffff',
                                border: '1px solid #e5e1f0',
                                borderRadius: '14px',
                                padding: '14px 13px',
                                textDecoration: 'none',
                                color: '#111827',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '4px',
                                boxShadow: '0 2px 10px rgba(87, 28, 134, 0.04)',
                            }}
                        >
                            <span style={{ fontSize: '20px', lineHeight: 1.1 }}>{card.icon}</span>
                            <span style={{ fontSize: '13.5px', fontWeight: 800, color: '#111827', marginTop: '4px' }}>
                                {card.title}
                            </span>
                            <span style={{ fontSize: '11.5px', color: '#6b7280' }}>{card.sub}</span>
                        </Link>
                    ))}
                </div>

                {/* Clean Collapsible Security & App Settings List */}
                <div
                    style={{
                        background: '#ffffff',
                        border: '1px solid #e5e1f0',
                        borderRadius: '16px',
                        overflow: 'hidden',
                        boxShadow: '0 2px 10px rgba(87, 28, 134, 0.04)',
                    }}
                >
                    <div style={{ padding: '12px 14px 6px', fontSize: '11px', fontWeight: 800, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#6b7280' }}>
                        Security &amp; Preferences
                    </div>

                    {/* Change Email Row */}
                    <div style={{ borderBottom: '1px solid #f3f0fa' }}>
                        <button
                            type="button"
                            onClick={() => setOpenSection(openSection === 'email' ? 'none' : 'email')}
                            style={{
                                width: '100%',
                                padding: '13px 14px',
                                background: 'transparent',
                                border: 'none',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                cursor: 'pointer',
                                textAlign: 'left',
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                <span style={{ fontSize: '16px' }}>✉️</span>
                                <span style={{ fontSize: '14px', fontWeight: 700, color: '#1f2937' }}>Update Email</span>
                            </div>
                            <span style={{ fontSize: '14px', color: '#9ca3af', fontWeight: 700 }}>
                                {openSection === 'email' ? '▾' : '›'}
                            </span>
                        </button>
                        {openSection === 'email' && (
                            <form onSubmit={handleUpdateEmail} style={{ padding: '0 14px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <input
                                    id="email"
                                    type="email"
                                    value={email}
                                    onChange={(e) => setEmail(e.target.value)}
                                    placeholder={user?.email || 'your@email.com'}
                                    required
                                    style={{
                                        width: '100%',
                                        boxSizing: 'border-box',
                                        padding: '10px 12px',
                                        borderRadius: '10px',
                                        border: '1.5px solid #d8ccf0',
                                        fontSize: '14px',
                                        color: '#111827',
                                    }}
                                />
                                <button
                                    type="submit"
                                    disabled={loading || email === user?.email}
                                    style={{
                                        padding: '10px 14px',
                                        borderRadius: '10px',
                                        border: 'none',
                                        background: '#571c86',
                                        color: '#ffffff',
                                        fontSize: '13.5px',
                                        fontWeight: 700,
                                        cursor: loading ? 'wait' : 'pointer',
                                        opacity: loading || email === user?.email ? 0.6 : 1,
                                    }}
                                >
                                    {loading ? 'Updating...' : 'Save New Email'}
                                </button>
                            </form>
                        )}
                    </div>

                    {/* Change Password Row */}
                    <div style={{ borderBottom: '1px solid #f3f0fa' }}>
                        <button
                            type="button"
                            onClick={() => setOpenSection(openSection === 'password' ? 'none' : 'password')}
                            style={{
                                width: '100%',
                                padding: '13px 14px',
                                background: 'transparent',
                                border: 'none',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                cursor: 'pointer',
                                textAlign: 'left',
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                <span style={{ fontSize: '16px' }}>🔑</span>
                                <span style={{ fontSize: '14px', fontWeight: 700, color: '#1f2937' }}>Change Password</span>
                            </div>
                            <span style={{ fontSize: '14px', color: '#9ca3af', fontWeight: 700 }}>
                                {openSection === 'password' ? '▾' : '›'}
                            </span>
                        </button>
                        {openSection === 'password' && (
                            <form onSubmit={handleUpdatePassword} style={{ padding: '0 14px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <input
                                    id="new-password"
                                    type="password"
                                    value={newPassword}
                                    onChange={(e) => setNewPassword(e.target.value)}
                                    placeholder="New password (min 6 chars)"
                                    minLength={6}
                                    required
                                    style={{
                                        width: '100%',
                                        boxSizing: 'border-box',
                                        padding: '10px 12px',
                                        borderRadius: '10px',
                                        border: '1.5px solid #d8ccf0',
                                        fontSize: '14px',
                                        color: '#111827',
                                    }}
                                />
                                <input
                                    id="confirm-password"
                                    type="password"
                                    value={confirmPassword}
                                    onChange={(e) => setConfirmPassword(e.target.value)}
                                    placeholder="Confirm new password"
                                    minLength={6}
                                    required
                                    style={{
                                        width: '100%',
                                        boxSizing: 'border-box',
                                        padding: '10px 12px',
                                        borderRadius: '10px',
                                        border: '1.5px solid #d8ccf0',
                                        fontSize: '14px',
                                        color: '#111827',
                                    }}
                                />
                                <button
                                    type="submit"
                                    disabled={loading || !newPassword || !confirmPassword}
                                    style={{
                                        padding: '10px 14px',
                                        borderRadius: '10px',
                                        border: 'none',
                                        background: '#571c86',
                                        color: '#ffffff',
                                        fontSize: '13.5px',
                                        fontWeight: 700,
                                        cursor: loading ? 'wait' : 'pointer',
                                        opacity: loading || !newPassword || !confirmPassword ? 0.6 : 1,
                                    }}
                                >
                                    {loading ? 'Updating...' : 'Save New Password'}
                                </button>
                            </form>
                        )}
                    </div>

                    {/* 1-Tap Refresh App (in native app) */}
                    {isNativeApp() && (
                        <button
                            type="button"
                            onClick={reloadNativeAppFresh}
                            style={{
                                width: '100%',
                                padding: '13px 14px',
                                background: 'transparent',
                                border: 'none',
                                borderBottom: '1px solid #f3f0fa',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                cursor: 'pointer',
                                textAlign: 'left',
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                <span style={{ fontSize: '16px' }}>🔄</span>
                                <span style={{ fontSize: '14px', fontWeight: 700, color: '#571c86' }}>Refresh App</span>
                            </div>
                            <span style={{ fontSize: '12px', color: '#7e22ce', fontWeight: 700 }}>Get latest</span>
                        </button>
                    )}

                    {/* Delete Account Row (Google Play policy compliant) */}
                    <div style={{ borderBottom: '1px solid #f3f0fa' }}>
                        <button
                            type="button"
                            onClick={() => setOpenSection(openSection === 'delete' ? 'none' : 'delete')}
                            style={{
                                width: '100%',
                                padding: '13px 14px',
                                background: 'transparent',
                                border: 'none',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                cursor: 'pointer',
                                textAlign: 'left',
                            }}
                        >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                <span style={{ fontSize: '16px' }}>🗑️</span>
                                <span style={{ fontSize: '14px', fontWeight: 700, color: '#b91c1c' }}>Delete Account</span>
                            </div>
                            <span style={{ fontSize: '14px', color: '#9ca3af', fontWeight: 700 }}>
                                {openSection === 'delete' ? '▾' : '›'}
                            </span>
                        </button>
                        {openSection === 'delete' && (
                            <form onSubmit={handleDeleteAccount} style={{ padding: '0 14px 14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <p style={{ margin: 0, fontSize: '12.5px', color: '#6b7280', lineHeight: 1.45 }}>
                                    This permanently deletes your Crevo AI account, credits, and saved library items. Type <strong>DELETE</strong> to confirm.
                                </p>
                                <input
                                    type="text"
                                    value={deleteConfirmText}
                                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                                    placeholder="Type DELETE"
                                    required
                                    style={{
                                        width: '100%',
                                        boxSizing: 'border-box',
                                        padding: '10px 12px',
                                        borderRadius: '10px',
                                        border: '1.5px solid #fecaca',
                                        fontSize: '14px',
                                        color: '#111827',
                                    }}
                                />
                                <button
                                    type="submit"
                                    disabled={deletingAccount || deleteConfirmText.trim().toUpperCase() !== 'DELETE'}
                                    style={{
                                        padding: '10px 14px',
                                        borderRadius: '10px',
                                        border: 'none',
                                        background: '#dc2626',
                                        color: '#ffffff',
                                        fontSize: '13.5px',
                                        fontWeight: 700,
                                        cursor: deletingAccount ? 'wait' : 'pointer',
                                        opacity: deletingAccount || deleteConfirmText.trim().toUpperCase() !== 'DELETE' ? 0.55 : 1,
                                    }}
                                >
                                    {deletingAccount ? 'Deleting...' : 'Permanently Delete Account'}
                                </button>
                            </form>
                        )}
                    </div>

                    {/* Privacy & Terms */}
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', borderTop: 'none' }}>
                        <Link
                            to="/privacy"
                            style={{
                                padding: '12px 14px',
                                textDecoration: 'none',
                                fontSize: '13px',
                                fontWeight: 600,
                                color: '#6b7280',
                                textAlign: 'center',
                                borderRight: '1px solid #f3f0fa',
                            }}
                        >
                            Privacy Policy
                        </Link>
                        <Link
                            to="/terms"
                            style={{
                                padding: '12px 14px',
                                textDecoration: 'none',
                                fontSize: '13px',
                                fontWeight: 600,
                                color: '#6b7280',
                                textAlign: 'center',
                            }}
                        >
                            Terms of Service
                        </Link>
                    </div>
                </div>

                {/* Clean Full-Width Sign Out Button */}
                <button
                    type="button"
                    onClick={handleSignOut}
                    style={{
                        width: '100%',
                        padding: '13px 16px',
                        borderRadius: '13px',
                        border: '1.5px solid #fecaca',
                        background: '#fff5f5',
                        color: '#dc2626',
                        fontSize: '14.5px',
                        fontWeight: 800,
                        cursor: 'pointer',
                    }}
                >
                    Sign Out
                </button>
            </main>
        </div>
    );
};
