import React, { FC, useState, useRef, useEffect } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { Platform } from '../../types';
import { PLATFORM_CONFIGS, PLATFORM_ORDER } from '../../constants';
import { useAuth } from '../../contexts/AuthContext';
import { isAppShellMode, isNativeApp, reloadNativeAppFresh } from '../../lib/capacitor';

interface HeaderProps {
    platform: Platform;
    onPlatformChange: (platform: Platform) => void;
    onSidebarToggle?: () => void;
    isSidebarOpen?: boolean;
    onOpenLaunchPack?: () => void;
    homePath?: string;
}

export const Header: FC<HeaderProps> = ({ platform, onPlatformChange, onSidebarToggle, isSidebarOpen, onOpenLaunchPack, homePath }) => {
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const [moreMenuOpen, setMoreMenuOpen] = useState(false);
    const [moreMenuPos, setMoreMenuPos] = useState({ top: 0, left: 0 });
    const [userMenuOpen, setUserMenuOpen] = useState(false);
    const [menuPosition, setMenuPosition] = useState({ top: 0, right: 0 });
    const userMenuRef = useRef<HTMLDivElement>(null);
    const moreMenuRef = useRef<HTMLDivElement>(null);
    const moreButtonRef = useRef<HTMLButtonElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);
    const { user, signOut } = useAuth();
    const navigate = useNavigate();
    const { pathname } = useLocation();
    const inShell = pathname.startsWith('/app');
    const currentPlatform = PLATFORM_CONFIGS[platform];

    const primaryPlatforms: Platform[] = ['youtube_improve', 'youtube', 'daily_post', 'resize', 'youtube_tools', 'repurpose'];
    const morePlatforms: Platform[] = PLATFORM_ORDER.filter((p) => !primaryPlatforms.includes(p));
    const isMoreActive = morePlatforms.includes(platform);

    const handleToggleMoreMenu = () => {
        if (!moreMenuOpen && moreButtonRef.current) {
            const rect = moreButtonRef.current.getBoundingClientRect();
            setMoreMenuPos({
                top: rect.bottom + 8,
                left: Math.min(rect.left, window.innerWidth - 220),
            });
        }
        setMoreMenuOpen((prev) => !prev);
    };

    useEffect(() => {
        if (!moreMenuOpen) return;
        const handleClickOutside = (event: MouseEvent) => {
            if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
                setMoreMenuOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, [moreMenuOpen]);

    // Close user menu when clicking outside
    useEffect(() => {
        if (!userMenuOpen) return;
        
        const handleClickOutside = (event: MouseEvent) => {
            if (userMenuRef.current && !userMenuRef.current.contains(event.target as Node)) {
                setUserMenuOpen(false);
            }
        };
        
        // Use a small delay to prevent immediate closure
        const timeoutId = setTimeout(() => {
            document.addEventListener('mousedown', handleClickOutside);
        }, 100);
        
        return () => {
            clearTimeout(timeoutId);
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, [userMenuOpen]);

    // Close mobile platform menu when clicking outside
    useEffect(() => {
        if (!mobileMenuOpen) return;
        
        const handleClickOutside = (event: MouseEvent | TouchEvent) => {
            const target = event.target as HTMLElement;
            if (!target.closest('.mobile-platform-selector')) {
                setMobileMenuOpen(false);
            }
        };
        
        const timeoutId = setTimeout(() => {
            document.addEventListener('mousedown', handleClickOutside as EventListener);
            document.addEventListener('touchstart', handleClickOutside as EventListener);
        }, 100);
        
        return () => {
            clearTimeout(timeoutId);
            document.removeEventListener('mousedown', handleClickOutside as EventListener);
            document.removeEventListener('touchstart', handleClickOutside as EventListener);
        };
    }, [mobileMenuOpen]);

    const handleSignOut = async () => {
        await signOut();
        navigate('/');
    };

    return (
        <header className="app-header">
            <div className="header-container">
                {/* Mobile Sidebar Toggle */}
                {onSidebarToggle && (
                    <button 
                        className="sidebar-toggle-btn"
                        onClick={onSidebarToggle}
                        aria-label="Toggle sidebar"
                        aria-expanded={isSidebarOpen}
                    >
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <line x1="3" y1="12" x2="21" y2="12"></line>
                            <line x1="3" y1="6" x2="21" y2="6"></line>
                            <line x1="3" y1="18" x2="21" y2="18"></line>
                        </svg>
                    </button>
                )}
                <div className="header-left">
                    {/* Home Link (stays inside Studio in native app / PWA) */}
                    <Link 
                        to={homePath || (isAppShellMode() ? '/dashboard' : '/?home=1')} 
                        className="header-home-link"
                        title={homePath ? 'Back to Today' : isAppShellMode() ? 'Studio Home' : 'Go to Home'}
                        aria-label={homePath ? 'Back to Today' : isAppShellMode() ? 'Studio Home' : 'Go to Home'}
                    >
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"></path>
                            <polyline points="9 22 9 12 15 12 15 22"></polyline>
                        </svg>
                        <span className="header-home-text">Home</span>
                    </Link>
                    
                    {/* Mobile Platform Selector */}
                    <div className={`mobile-platform-selector ${mobileMenuOpen ? 'active' : ''}`}>
                    <button
                        className="mobile-platform-btn"
                        onClick={(e) => {
                            e.stopPropagation();
                            setMobileMenuOpen(!mobileMenuOpen);
                        }}
                        aria-label="Select platform"
                        aria-expanded={mobileMenuOpen}
                        type="button"
                    >
                        {currentPlatform.icon}
                        <span>{currentPlatform.title}</span>
                        <svg className="dropdown-arrow" viewBox="0 0 20 20" fill="currentColor">
                            <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
                        </svg>
                    </button>
                    {mobileMenuOpen && (
                        <div className="mobile-platform-menu">
                            {PLATFORM_ORDER.map(key => {
                                const config = PLATFORM_CONFIGS[key];
                                return (
                                    <button
                                        key={key}
                                        className={`mobile-platform-item ${key === platform ? 'active' : ''}`}
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            onPlatformChange(key);
                                            setMobileMenuOpen(false);
                                        }}
                                        type="button"
                                    >
                                        {config.icon}
                                        <span>{config.title}</span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                    </div>

                    {/* Desktop Platform Nav */}
                    <nav className="platform-nav">
                        {primaryPlatforms.map(key => {
                            const config = PLATFORM_CONFIGS[key];
                            return (
                                <button
                                    key={key}
                                    className={`platform-nav-btn ${key === platform ? 'active' : ''}`}
                                    onClick={() => onPlatformChange(key)}
                                    title={config.title}
                                    aria-label={config.title}
                                    type="button"
                                >
                                    {config.icon}
                                    <span>{config.title}</span>
                                </button>
                            );
                        })}

                        <div ref={moreMenuRef} style={{ position: 'relative' }}>
                            <button
                                ref={moreButtonRef}
                                className={`platform-nav-btn ${isMoreActive ? 'active' : ''}`}
                                onClick={handleToggleMoreMenu}
                                type="button"
                                aria-expanded={moreMenuOpen}
                            >
                                <span>{isMoreActive ? currentPlatform.title : 'More Tools'}</span>
                                <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor" style={{ marginLeft: '2px' }}>
                                    <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
                                </svg>
                            </button>
                            {moreMenuOpen && (
                                <div
                                    style={{
                                        position: 'fixed',
                                        top: `${moreMenuPos.top}px`,
                                        left: `${moreMenuPos.left}px`,
                                        width: '250px',
                                        background: 'var(--surface-1, #ffffff)',
                                        border: '1px solid var(--border-color, #e4dcf2)',
                                        borderRadius: '14px',
                                        boxShadow: '0 14px 36px rgba(87, 28, 134, 0.16)',
                                        padding: '8px',
                                        zIndex: 99999,
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '4px',
                                    }}
                                >
                                    {morePlatforms.map((key) => {
                                        const config = PLATFORM_CONFIGS[key];
                                        const active = key === platform;
                                        const subtitle =
                                            key === 'podcast'
                                                ? 'Square 1:1 show artwork'
                                                : key === 'tiktok'
                                                  ? 'Vertical 9:16 video covers'
                                                  : key === 'twitter'
                                                    ? 'Wide 1.91:1 social cards'
                                                    : config.aspectRatio;
                                        return (
                                            <button
                                                key={key}
                                                type="button"
                                                className={`more-tools-item ${active ? 'active' : ''}`}
                                                onClick={() => {
                                                    onPlatformChange(key);
                                                    setMoreMenuOpen(false);
                                                }}
                                            >
                                                <span className="more-tools-icon">{config.icon}</span>
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '1px', minWidth: 0 }}>
                                                    <span
                                                        style={{
                                                            fontSize: '13px',
                                                            fontWeight: active ? 700 : 600,
                                                            color: active ? 'var(--primary, #571c86)' : 'var(--text-primary, #111111)',
                                                            whiteSpace: 'nowrap',
                                                        }}
                                                    >
                                                        {config.title}
                                                    </span>
                                                    <span style={{ fontSize: '11px', color: 'var(--text-secondary, #5e5a67)', whiteSpace: 'nowrap' }}>
                                                        {subtitle}
                                                    </span>
                                                </div>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </nav>
                </div>

                {/* 1-Button Full Launch Pack Trigger */}
                {onOpenLaunchPack && (
                    <button
                        type="button"
                        className="header-full-pack-btn"
                        onClick={onOpenLaunchPack}
                        title="Generate 2 Thumbnails + 3 Viral Titles + Shorts Cover + Promo Post in 1 click"
                        style={{
                            marginLeft: 'auto',
                            marginRight: user ? '6px' : '0',
                            padding: '7px 12px',
                            borderRadius: '999px',
                            border: 'none',
                            background: 'linear-gradient(135deg, #571c86 0%, #9333ea 100%)',
                            color: '#ffffff',
                            fontSize: '12px',
                            fontWeight: 800,
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                            boxShadow: '0 4px 12px rgba(87, 28, 134, 0.25)',
                            flexShrink: 0,
                        }}
                    >
                        🚀 Full Pack
                    </button>
                )}

                {/* User Menu */}
                {user && (
                    <div 
                        className="user-menu-wrapper" 
                        ref={userMenuRef} 
                        style={{ 
                            position: 'relative', 
                            marginLeft: onOpenLaunchPack ? '0' : 'auto', 
                            zIndex: 9999, 
                            flexShrink: 0 
                        }}
                    >
                        <button
                            ref={buttonRef}
                            className="user-menu-trigger"
                            onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                console.log('User menu clicked, current state:', userMenuOpen);
                                
                                // Calculate position for dropdown
                                if (buttonRef.current) {
                                    const rect = buttonRef.current.getBoundingClientRect();
                                    setMenuPosition({
                                        top: rect.bottom + 12,
                                        right: window.innerWidth - rect.right,
                                    });
                                }
                                
                                setUserMenuOpen(!userMenuOpen);
                            }}
                            aria-label="User menu"
                            aria-expanded={userMenuOpen}
                            type="button"
                            style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                background: 'transparent',
                                border: 'none',
                                borderRadius: '50%',
                                padding: '4px',
                                cursor: 'pointer',
                                transition: 'all 0.2s',
                                position: 'relative',
                                zIndex: 9999,
                            }}
                        >
                            <div 
                                className="user-avatar-button"
                                style={{
                                    width: '40px',
                                    height: '40px',
                                    borderRadius: '50%',
                                    background: 'linear-gradient(135deg, var(--primary), var(--primary-hover))',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    color: 'white',
                                    fontWeight: 600,
                                    fontSize: '16px',
                                    boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
                                }}
                            >
                                {user.email?.charAt(0).toUpperCase() || 'U'}
                            </div>
                        </button>
                        {userMenuOpen && (
                            <div 
                                className="user-menu-dropdown"
                                onClick={(e) => e.stopPropagation()}
                                style={{
                                    position: 'fixed',
                                    top: `${menuPosition.top}px`,
                                    right: `${menuPosition.right}px`,
                                    backgroundColor: 'var(--surface-1)',
                                    border: '1px solid var(--border-color)',
                                    borderRadius: 'var(--border-radius)',
                                    minWidth: '280px',
                                    boxShadow: '0 10px 40px rgba(0, 0, 0, 0.4), 0 0 0 1px rgba(255, 255, 255, 0.05) inset',
                                    overflow: 'hidden',
                                    zIndex: 99999,
                                    animation: 'fadeIn 0.15s ease-out',
                                }}
                            >
                                {/* User Info Header */}
                                <div style={{
                                    padding: '16px',
                                    backgroundColor: 'var(--surface-2)',
                                    borderBottom: '1px solid var(--border-color)',
                                }}>
                                    <div style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '12px',
                                    }}>
                                        <div style={{
                                            width: '48px',
                                            height: '48px',
                                            borderRadius: '50%',
                                            background: 'linear-gradient(135deg, var(--primary), var(--primary-hover))',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            color: 'white',
                                            fontWeight: 600,
                                            fontSize: '18px',
                                            boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
                                        }}>
                                            {user.email?.charAt(0).toUpperCase() || 'U'}
                                        </div>
                                        <div style={{ flex: 1, minWidth: 0 }}>
                                            <div style={{
                                                fontSize: '14px',
                                                fontWeight: 600,
                                                color: 'var(--text-primary)',
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                whiteSpace: 'nowrap',
                                            }}>
                                                {user.email}
                                            </div>
                                            <div style={{
                                                fontSize: '12px',
                                                color: 'var(--text-secondary)',
                                                marginTop: '2px',
                                            }}>
                                                Account
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                {/* Menu Items */}
                                <div style={{ padding: '8px 0' }}>
                                    {user.email?.toLowerCase() === 'sarcharo@gmail.com' && (
                                        <Link
                                            to="/admin"
                                            className="user-menu-item-link"
                                            onClick={() => setUserMenuOpen(false)}
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '12px',
                                                width: '100%',
                                                padding: '12px 16px',
                                                background: 'transparent',
                                                border: 'none',
                                                color: 'var(--primary)',
                                                fontSize: '14px',
                                                fontWeight: 600,
                                                cursor: 'pointer',
                                                textDecoration: 'none',
                                                transition: 'all 0.15s',
                                            }}
                                        >
                                            <svg style={{ width: '20px', height: '20px', flexShrink: 0 }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <rect x="3" y="3" width="7" height="7"></rect>
                                                <rect x="14" y="3" width="7" height="7"></rect>
                                                <rect x="14" y="14" width="7" height="7"></rect>
                                                <rect x="3" y="14" width="7" height="7"></rect>
                                            </svg>
                                            <span>Admin Dashboard</span>
                                        </Link>
                                    )}
                                    <Link
                                        to={inShell ? '/app/library' : '/dashboard/library'}
                                        className="user-menu-item-link"
                                        onClick={() => setUserMenuOpen(false)}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '12px',
                                            width: '100%',
                                            padding: '12px 16px',
                                            background: 'transparent',
                                            border: 'none',
                                            color: 'var(--text-primary)',
                                            fontSize: '14px',
                                            fontWeight: 500,
                                            cursor: 'pointer',
                                            textDecoration: 'none',
                                            transition: 'all 0.15s',
                                        }}
                                        onMouseEnter={(e) => {
                                            e.currentTarget.style.backgroundColor = 'var(--surface-2)';
                                            e.currentTarget.style.color = 'var(--primary)';
                                        }}
                                        onMouseLeave={(e) => {
                                            e.currentTarget.style.backgroundColor = 'transparent';
                                            e.currentTarget.style.color = 'var(--text-primary)';
                                        }}
                                    >
                                        <svg style={{ width: '20px', height: '20px', flexShrink: 0 }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
                                        </svg>
                                        <span>My Library (7-Day)</span>
                                    </Link>
                                    <Link
                                        to={inShell ? '/app/brand' : '/dashboard/brand-kit'}
                                        className="user-menu-item-link"
                                        onClick={() => setUserMenuOpen(false)}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '12px',
                                            width: '100%',
                                            padding: '12px 16px',
                                            background: 'transparent',
                                            border: 'none',
                                            color: 'var(--text-primary)',
                                            fontSize: '14px',
                                            fontWeight: 600,
                                            cursor: 'pointer',
                                            textDecoration: 'none',
                                            transition: 'all 0.15s',
                                        }}
                                        onMouseEnter={(e) => {
                                            e.currentTarget.style.backgroundColor = 'var(--surface-2)';
                                            e.currentTarget.style.color = 'var(--primary)';
                                        }}
                                        onMouseLeave={(e) => {
                                            e.currentTarget.style.backgroundColor = 'transparent';
                                            e.currentTarget.style.color = 'var(--text-primary)';
                                        }}
                                    >
                                        <span style={{ fontSize: '18px', width: '20px', textAlign: 'center', flexShrink: 0 }}>⭐</span>
                                        <span>My Face &amp; Brand Kit</span>
                                    </Link>
                                    <Link
                                        to={inShell ? '/app/credits' : '/dashboard/credits'}
                                        className="user-menu-item-link"
                                        onClick={() => {
                                            console.log('Credits clicked');
                                            setUserMenuOpen(false);
                                        }}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '12px',
                                            width: '100%',
                                            padding: '12px 16px',
                                            background: 'transparent',
                                            border: 'none',
                                            color: 'var(--text-primary)',
                                            fontSize: '14px',
                                            fontWeight: 500,
                                            cursor: 'pointer',
                                            textDecoration: 'none',
                                            transition: 'all 0.15s',
                                        }}
                                        onMouseEnter={(e) => {
                                            e.currentTarget.style.backgroundColor = 'var(--surface-2)';
                                            e.currentTarget.style.color = 'var(--primary)';
                                        }}
                                        onMouseLeave={(e) => {
                                            e.currentTarget.style.backgroundColor = 'transparent';
                                            e.currentTarget.style.color = 'var(--text-primary)';
                                        }}
                                    >
                                        <svg style={{ width: '20px', height: '20px', flexShrink: 0 }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <circle cx="12" cy="12" r="10"></circle>
                                            <path d="M12 6v6l4 2"></path>
                                        </svg>
                                        <span>Credits & Billing</span>
                                    </Link>

                                    <Link
                                        to={inShell ? '/app/affiliates' : '/affiliates'}
                                        className="user-menu-item-link"
                                        onClick={() => setUserMenuOpen(false)}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '12px',
                                            width: '100%',
                                            padding: '12px 16px',
                                            background: 'transparent',
                                            border: 'none',
                                            color: '#571c86',
                                            fontSize: '0.9rem',
                                            fontWeight: 700,
                                            textAlign: 'left',
                                            cursor: 'pointer',
                                            textDecoration: 'none',
                                            transition: 'all 0.15s',
                                        }}
                                        onMouseEnter={(e) => {
                                            e.currentTarget.style.backgroundColor = 'var(--surface-2)';
                                        }}
                                        onMouseLeave={(e) => {
                                            e.currentTarget.style.backgroundColor = 'transparent';
                                        }}
                                    >
                                        <span style={{ fontSize: '18px', width: '20px', textAlign: 'center', flexShrink: 0 }}>🤝</span>
                                        <span>Affiliates (Earn 30%)</span>
                                    </Link>
                                    
                                    <Link
                                        to={inShell ? '/app/account' : '/profile'}
                                        className="user-menu-item-link"
                                        onClick={() => {
                                            console.log('Profile clicked');
                                            setUserMenuOpen(false);
                                        }}
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '12px',
                                            width: '100%',
                                            padding: '12px 16px',
                                            background: 'transparent',
                                            border: 'none',
                                            color: 'var(--text-primary)',
                                            fontSize: '14px',
                                            fontWeight: 500,
                                            cursor: 'pointer',
                                            textDecoration: 'none',
                                            transition: 'all 0.15s',
                                        }}
                                        onMouseEnter={(e) => {
                                            e.currentTarget.style.backgroundColor = 'var(--surface-2)';
                                            e.currentTarget.style.color = 'var(--primary)';
                                        }}
                                        onMouseLeave={(e) => {
                                            e.currentTarget.style.backgroundColor = 'transparent';
                                            e.currentTarget.style.color = 'var(--text-primary)';
                                        }}
                                    >
                                        <svg style={{ width: '20px', height: '20px', flexShrink: 0 }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                                            <circle cx="12" cy="7" r="4"></circle>
                                        </svg>
                                        <span>Profile Settings</span>
                                    </Link>

                                    {isNativeApp() && (
                                        <button
                                            type="button"
                                            className="user-menu-item-button"
                                            onClick={() => {
                                                setUserMenuOpen(false);
                                                reloadNativeAppFresh();
                                            }}
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: '12px',
                                                width: '100%',
                                                padding: '12px 16px',
                                                background: 'transparent',
                                                border: 'none',
                                                color: '#571c86',
                                                fontSize: '14px',
                                                fontWeight: 600,
                                                cursor: 'pointer',
                                                textAlign: 'left',
                                            }}
                                        >
                                            <span style={{ fontSize: '16px', width: '20px', textAlign: 'center' }}>🔄</span>
                                            <span>Refresh App</span>
                                        </button>
                                    )}
                                    
                                    <div style={{
                                        height: '1px',
                                        backgroundColor: 'var(--border-color)',
                                        margin: '4px 16px',
                                    }}></div>
                                    
                                    <button
                                        className="user-menu-item-button"
                                        onClick={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            console.log('Sign out clicked');
                                            setUserMenuOpen(false);
                                            handleSignOut();
                                        }}
                                        type="button"
                                        style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '12px',
                                            width: '100%',
                                            padding: '12px 16px',
                                            background: 'transparent',
                                            border: 'none',
                                            color: 'var(--text-primary)',
                                            fontSize: '14px',
                                            fontWeight: 500,
                                            cursor: 'pointer',
                                            textAlign: 'left',
                                            transition: 'all 0.15s',
                                        }}
                                        onMouseEnter={(e) => {
                                            e.currentTarget.style.backgroundColor = 'var(--surface-2)';
                                            e.currentTarget.style.color = '#ef4444';
                                        }}
                                        onMouseLeave={(e) => {
                                            e.currentTarget.style.backgroundColor = 'transparent';
                                            e.currentTarget.style.color = 'var(--text-primary)';
                                        }}
                                    >
                                        <svg style={{ width: '20px', height: '20px', flexShrink: 0 }} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
                                            <polyline points="16 17 21 12 16 7"></polyline>
                                            <line x1="21" y1="12" x2="9" y2="12"></line>
                                        </svg>
                                        <span>Sign Out</span>
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </header>
    );
};
