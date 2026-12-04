import React from 'react';
import { createRoot } from 'react-dom/client';
import { AppRouter } from './AppRouter';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PWAInstallPrompt } from './components/PWAInstallPrompt';
import { initNativeApp, isNativeApp } from './lib/capacitor';
import { errorTracker } from './core/infrastructure/error-tracking';
import { performanceMonitor } from './core/infrastructure/performance-monitoring';
import { ToastContainer, toast } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import './styles/landing.css';

declare global {
    interface AIStudio {
        hasSelectedApiKey: () => Promise<boolean>;
        openSelectKey: () => Promise<void>;
    }
    interface Window {
        readonly aistudio: AIStudio;
    }
}

// Initialize error tracking and performance monitoring
if (typeof window !== 'undefined') {
    // Auto-recover seamlessly if a stale lazy-loaded JS chunk is requested right after a deploy
    window.addEventListener('vite:preloadError', (event) => {
        event.preventDefault();
        try {
            const lastReload = Number(sessionStorage.getItem('crevo_chunk_reload_at') || '0');
            if (Date.now() - lastReload > 15000) {
                sessionStorage.setItem('crevo_chunk_reload_at', String(Date.now()));
                window.location.reload();
            }
        } catch {
            window.location.reload();
        }
    });

    // Global error handler
    window.addEventListener('error', (event) => {
        const error = event.error || new Error(event.message);
        errorTracker.trackError(error, {
            filename: event.filename,
            lineno: event.lineno,
            colno: event.colno,
        });
        // Show toast for user-facing errors (skip ResizeObserver and similar)
        if (event.message && 
            !event.message.includes('ResizeObserver') && 
            !event.message.includes('Non-Error promise rejection') &&
            !event.message.includes('Script error')) {
            toast.error(`An error occurred: ${event.message}`);
        }
    });

    // Unhandled promise rejection handler
    window.addEventListener('unhandledrejection', (event) => {
        const error = event.reason instanceof Error 
            ? event.reason 
            : new Error(String(event.reason));
        errorTracker.trackError(error, {
            unhandledRejection: true,
        });
        // Show toast for user-facing errors (skip ResizeObserver and similar)
        const message = error instanceof Error ? error.message : String(event.reason);
        if (message && 
            !message.includes('ResizeObserver') && 
            !message.includes('Non-Error promise rejection') &&
            !message.includes('Script error')) {
            toast.error(`An error occurred: ${message}`);
        }
    });

    // Track page load performance
    performanceMonitor.mark('app-start');

    // Initialize Capacitor native integrations (status bar, splash screen, hardware back button)
    initNativeApp();

    // Register lightweight PWA Service Worker on web only (not inside native Capacitor shell)
    if (!isNativeApp() && 'serviceWorker' in navigator && window.location.protocol === 'https:') {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
                // Non-fatal if browser blocks service workers
            });
        });
    }
}

const root = createRoot(document.getElementById('root')!);
root.render(
    <ErrorBoundary>
        <AppRouter />
        {!isNativeApp() && <PWAInstallPrompt />}
        <ToastContainer
            aria-label="Notifications"
            position="top-right"
            autoClose={5000}
            hideProgressBar={false}
            newestOnTop={false}
            closeOnClick
            rtl={false}
            pauseOnFocusLoss
            draggable
            pauseOnHover
            theme="dark"
        />
    </ErrorBoundary>
);
