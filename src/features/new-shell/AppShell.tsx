import React, { FC, useEffect, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { CreateSheet } from './CreateSheet';
import { PrePostCheckSheet } from './PrePostCheckSheet';
import './new-shell.css';

const IconToday: FC = () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2.5M12 19.5V22M4.2 4.2l1.8 1.8M18 18l1.8 1.8M2 12h2.5M19.5 12H22M4.2 19.8L6 18M18 6l1.8-1.8" />
    </svg>
);

const IconLibrary: FC = () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2.4h8.8A1.5 1.5 0 0 1 21 9.9v8.6a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-11Z" />
    </svg>
);

const IconBrand: FC = () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3Z" />
        <path d="M18.5 15.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9.9-2.1Z" />
    </svg>
);

const IconAccount: FC = () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="8" r="3.6" />
        <path d="M4.8 20.4c.9-3.5 3.8-5.4 7.2-5.4s6.3 1.9 7.2 5.4" />
    </svg>
);

const IconPlus: FC = () => (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
        <path d="M12 5v14M5 12h14" />
    </svg>
);

export const AppShell: FC = () => {
    const location = useLocation();
    const [createOpen, setCreateOpen] = useState(false);
    const [checkOpen, setCheckOpen] = useState(false);

    useEffect(() => {
        setCreateOpen(false);
        setCheckOpen(false);
        window.scrollTo({ top: 0 });
    }, [location.pathname]);

    // Screens ask for the one shared check sheet instead of mounting their own copy.
    useEffect(() => {
        const openCheck = () => setCheckOpen(true);
        window.addEventListener('crevo:open-check', openCheck);
        return () => window.removeEventListener('crevo:open-check', openCheck);
    }, []);

    const path = location.pathname;
    const isToolRoute = path.startsWith('/app/create/');
    const tabs: Array<{ id: string; label: string; to: string; active: boolean; icon: React.ReactNode }> = [
        { id: 'today', label: 'Today', to: '/app/today', active: path.startsWith('/app/today'), icon: <IconToday /> },
        { id: 'library', label: 'Library', to: '/app/library', active: path.startsWith('/app/library'), icon: <IconLibrary /> },
        { id: 'brand', label: 'Brand', to: '/app/brand', active: path.startsWith('/app/brand'), icon: <IconBrand /> },
        { id: 'account', label: 'You', to: '/app/account', active: path.startsWith('/app/account') || path.startsWith('/app/credits') || path.startsWith('/app/affiliates') || path.startsWith('/profile'), icon: <IconAccount /> },
    ];

    return (
        <div className="ns-root">
            {isToolRoute ? (
                <div className="ns-tool-body">
                    <Outlet />
                </div>
            ) : (
                <div className="ns-frame">
                    <Outlet />
                </div>
            )}

            <nav className="ns-nav" aria-label="App navigation">
                {tabs.slice(0, 2).map((tab) => (
                    <Link key={tab.id} to={tab.to} className={`ns-nav-item ${tab.active ? 'active' : ''}`}>
                        {tab.icon}
                        <span>{tab.label}</span>
                    </Link>
                ))}
                <div className="ns-create-slot">
                    <button
                        type="button"
                        className="ns-create-btn"
                        onClick={() => setCreateOpen(true)}
                        aria-label="Create something"
                    >
                        <IconPlus />
                    </button>
                </div>
                {tabs.slice(2).map((tab) => (
                    <Link key={tab.id} to={tab.to} className={`ns-nav-item ${tab.active ? 'active' : ''}`}>
                        {tab.icon}
                        <span>{tab.label}</span>
                    </Link>
                ))}
            </nav>

            <CreateSheet
                open={createOpen}
                onClose={() => setCreateOpen(false)}
                onCheck={() => setCheckOpen(true)}
            />
            <PrePostCheckSheet open={checkOpen} onClose={() => setCheckOpen(false)} />
        </div>
    );
};
