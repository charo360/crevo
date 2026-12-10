/**
 * App Routes Configuration
 * Professional routing setup with lazy loading and code splitting
 */

import React, { FC, Suspense, lazy } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { ProtectedRoute } from '../components/ProtectedRoute';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { RouteSEO } from '../components/SEO';
import { AppRoutePaths } from './paths';
import { isAppShellMode } from '../lib/capacitor';
import { NativeWelcomePage } from '../pages/NativeWelcomePage';

function isChunkError(err: unknown): boolean {
  const msg = `${(err as any)?.name || ''} ${(err as any)?.message || err || ''}`.toLowerCase();
  return (
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('error loading dynamically imported module') ||
    msg.includes('dynamically imported module') ||
    msg.includes('importing a module script failed') ||
    msg.includes('failed to load module script') ||
    msg.includes('unable to preload css') ||
    msg.includes('chunkloaderror') ||
    msg.includes('loading chunk') ||
    msg.includes('loading css chunk')
  );
}

function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>
) {
  return lazy(() =>
    factory().catch((err) => {
      if (typeof window !== 'undefined' && isChunkError(err)) {
        try {
          const lastReload = Number(sessionStorage.getItem('crevo_chunk_reload_at') || '0');
          if (Date.now() - lastReload > 10000) {
            sessionStorage.setItem('crevo_chunk_reload_at', String(Date.now()));
            window.location.reload();
            return new Promise<{ default: T }>(() => {});
          }
        } catch {
          window.location.reload();
          return new Promise<{ default: T }>(() => {});
        }
      }
      throw err;
    })
  );
}

// ==================== Lazy Loading Components ====================
// Public Pages
const LandingPage = lazyWithRetry(() => 
  import('../pages/LandingPage').then(m => ({ default: m.LandingPage }))
);
const LoginPage = lazyWithRetry(() => 
  import('../pages/LoginPage').then(m => ({ default: m.LoginPage }))
);
const SignupPage = lazyWithRetry(() => 
  import('../pages/SignupPage').then(m => ({ default: m.SignupPage }))
);
const ForgotPasswordPage = lazyWithRetry(() =>
  import('../pages/ForgotPasswordPage').then(m => ({ default: m.ForgotPasswordPage }))
);
const ResetPasswordPage = lazyWithRetry(() =>
  import('../pages/ResetPasswordPage').then(m => ({ default: m.ResetPasswordPage }))
);
const FeaturesPage = lazyWithRetry(() => 
  import('../pages/FeaturesPage').then(m => ({ default: m.FeaturesPage }))
);
const PricingPage = lazyWithRetry(() => 
  import('../pages/PricingPage').then(m => ({ default: m.PricingPage }))
);
const BusinessPage = lazyWithRetry(() => 
  import('../pages/BusinessPage').then(m => ({ default: m.BusinessPage }))
);
const PrivacyPolicyPage = lazyWithRetry(() =>
  import('../pages/PrivacyPolicyPage').then(m => ({ default: m.PrivacyPolicyPage }))
);
const TermsPage = lazyWithRetry(() =>
  import('../pages/TermsPage').then(m => ({ default: m.TermsPage }))
);
const ContactPage = lazyWithRetry(() =>
  import('../pages/ContactPage').then(m => ({ default: m.ContactPage }))
);
const AffiliatesPage = lazyWithRetry(() =>
  import('../pages/AffiliatesPage').then(m => ({ default: m.AffiliatesPage }))
);
const DailyPostLandingPage = lazyWithRetry(() =>
  import('../pages/DailyPostLandingPage').then(m => ({ default: m.DailyPostLandingPage }))
);
const PhotoRetouchLandingPage = lazyWithRetry(() =>
  import('../pages/PhotoRetouchLandingPage').then(m => ({ default: m.PhotoRetouchLandingPage }))
);

// Platform Pages
const YouTubePage = lazyWithRetry(() => 
  import('../pages/platforms/YouTubePage').then(m => ({ default: m.YouTubePage }))
);
const PodcastPage = lazyWithRetry(() => 
  import('../pages/platforms/PodcastPage').then(m => ({ default: m.PodcastPage }))
);
const TikTokPage = lazyWithRetry(() => 
  import('../pages/platforms/TikTokPage').then(m => ({ default: m.TikTokPage }))
);
const TwitterPage = lazyWithRetry(() => 
  import('../pages/platforms/TwitterPage').then(m => ({ default: m.TwitterPage }))
);
const RepurposePage = lazyWithRetry(() => 
  import('../pages/platforms/RepurposePage').then(m => ({ default: m.RepurposePage }))
);
const YouTubeTranscriptToolPage = lazyWithRetry(() =>
  import('../pages/tools/YouTubeTranscriptToolPage').then(m => ({ default: m.YouTubeTranscriptToolPage }))
);
const ImageResizerToolPage = lazyWithRetry(() =>
  import('../pages/tools/ImageResizerToolPage').then(m => ({ default: m.ImageResizerToolPage }))
);

// Protected Pages
const StudioPage = lazyWithRetry(() => 
  import('../pages/StudioPage').then(m => ({ default: m.StudioPage }))
);
const ProfilePage = lazyWithRetry(() => 
  import('../pages/ProfilePage').then(m => ({ default: m.ProfilePage }))
);
const CreditManagementPage = lazyWithRetry(() => 
  import('../pages/CreditManagementPage').then(m => ({ default: m.CreditManagementPage }))
);
const AdminPage = lazyWithRetry(() =>
  import('../pages/AdminPage').then(m => ({ default: m.AdminPage }))
);
const LibraryPage = lazyWithRetry(() =>
  import('../pages/LibraryPage').then(m => ({ default: m.LibraryPage }))
);
const BrandKitPage = lazyWithRetry(() =>
  import('../pages/BrandKitPage').then(m => ({ default: m.BrandKitPage }))
);

// New App Shell (Today · Create · Library · Brand)
const AppShell = lazyWithRetry(() =>
  import('../features/new-shell/AppShell').then(m => ({ default: m.AppShell }))
);
const TodayScreen = lazyWithRetry(() =>
  import('../features/new-shell/TodayScreen').then(m => ({ default: m.TodayScreen }))
);
const ShellStudioHost = lazyWithRetry(() =>
  import('../features/new-shell/ShellStudioHost').then(m => ({ default: m.ShellStudioHost }))
);
const ShellCreditsHost = lazyWithRetry(() =>
  import('../features/new-shell/ShellCreditsHost').then(m => ({ default: m.ShellCreditsHost }))
);
const OnboardingScreen = lazyWithRetry(() =>
  import('../features/new-shell/OnboardingScreen').then(m => ({ default: m.OnboardingScreen }))
);
const BenchmarkLooksScreen = lazyWithRetry(() =>
  import('../features/new-shell/BenchmarkLooksScreen').then(m => ({ default: m.BenchmarkLooksScreen }))
);
const ModelLabScreen = lazyWithRetry(() =>
  import('../features/new-shell/ModelLabScreen').then(m => ({ default: m.ModelLabScreen }))
);

// ==================== Loading Fallback ====================
const LoadingFallback: FC = () => (
  <div style={{ 
    display: 'flex', 
    justifyContent: 'center', 
    alignItems: 'center', 
    height: '100vh',
    fontSize: '1.2rem',
    color: '#666'
  }}>
    <div style={{ textAlign: 'center' }}>
      <div className="spinner" style={{ 
        width: '40px', 
        height: '40px', 
        borderWidth: '4px',
        margin: '0 auto 1rem'
      }}></div>
      <p>Loading...</p>
    </div>
  </div>
);

// ==================== App Routes Component ====================
export const AppRoutes: FC = () => {
  const isAppMode = isAppShellMode();
  const location = useLocation();

  return (
    <ErrorBoundary resetKey={location.pathname}>
      <RouteSEO />
      <Suspense fallback={<LoadingFallback />}>
        <Routes>
          {/* Root Entry: Native Android / Installed PWA opens straight into App Welcome / Studio, Web opens Landing Page */}
          <Route path={AppRoutePaths.home} element={isAppMode ? <NativeWelcomePage /> : <LandingPage />} />
          <Route path="/privacy" element={<PrivacyPolicyPage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="/contact" element={<ContactPage />} />
          <Route path="/tools/youtube-transcript" element={<YouTubeTranscriptToolPage />} />
          <Route path="/tools/image-resizer" element={<ImageResizerToolPage />} />
          <Route
            path="/tools/youtube-thumbnail-resizer"
            element={
              <ImageResizerToolPage
                defaultPresetId="yt_thumb"
                heading="AI YouTube Thumbnail Resizer (1280×720 Without Cropping)"
                subheading="Convert any vertical or square photo into a sharp 16:9 YouTube thumbnail — Crevo AI extends the background naturally with zero black bars."
              />
            }
          />
          <Route
            path="/tools/tiktok-image-resizer"
            element={
              <ImageResizerToolPage
                defaultPresetId="vertical"
                heading="AI TikTok & YouTube Shorts 9:16 Image Resizer"
                subheading="Turn wide horizontal thumbnails and photos into full-screen 1080×1920 vertical covers for TikTok, YouTube Shorts, and Instagram Reels."
              />
            }
          />
          <Route
            path="/tools/instagram-image-resizer"
            element={
              <ImageResizerToolPage
                defaultPresetId="ig_portrait"
                heading="AI Instagram 4:5 & 1:1 Image Resizer Without Cropping"
                subheading="Resize any photo to Instagram Portrait (1080×1350) or Square (1080×1080) — Crevo AI fills the edges seamlessly so subjects stay centered."
              />
            }
          />
          <Route path={AppRoutePaths.login} element={<LoginPage />} />
          <Route path={AppRoutePaths.signup} element={<SignupPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/reset-password" element={<ResetPasswordPage />} />
          <Route path={AppRoutePaths.features} element={<FeaturesPage />} />
          <Route path={AppRoutePaths.pricing} element={<PricingPage />} />
          <Route path={AppRoutePaths.business} element={<BusinessPage />} />
          <Route path="/affiliates" element={<AffiliatesPage />} />
          <Route path="/daily-post" element={<DailyPostLandingPage />} />
          <Route path="/photo-retouch" element={<PhotoRetouchLandingPage />} />

          {/* Platform Information Pages */}
          <Route path={AppRoutePaths.platforms.youtube} element={<YouTubePage />} />
          <Route path={AppRoutePaths.platforms.podcast} element={<PodcastPage />} />
          <Route path={AppRoutePaths.platforms.tiktok} element={<TikTokPage />} />
          <Route path={AppRoutePaths.platforms.twitter} element={<TwitterPage />} />
          <Route path={AppRoutePaths.platforms.repurpose} element={<RepurposePage />} />

          {/* Protected Dashboard Routes */}
          <Route
            path={AppRoutePaths.dashboard.root}
            element={
              <ProtectedRoute>
                <Navigate to={AppRoutePaths.app.today} replace />
              </ProtectedRoute>
            }
          />
          <Route
            path={AppRoutePaths.dashboard.home}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <StudioPage view="home" />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />
          <Route
            path={AppRoutePaths.dashboard.dailyPost}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <StudioPage view="daily-post" />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />
          <Route
            path={AppRoutePaths.dashboard.improveThumbnail}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <StudioPage view="improve-thumbnail" />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />
          <Route
            path={AppRoutePaths.dashboard.youtubeThumbnail}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <StudioPage view="youtube-thumbnail" />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />
          <Route
            path={AppRoutePaths.dashboard.podcastCover}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <StudioPage view="podcast-cover" />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />
          <Route
            path={AppRoutePaths.dashboard.contentRepurpose}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <StudioPage view="content-repurpose" />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />
          <Route
            path={AppRoutePaths.dashboard.twitterCard}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <StudioPage view="twitter-card" />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />
          <Route
            path={AppRoutePaths.dashboard.tiktokThumbnail}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <StudioPage view="tiktok-thumbnail" />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />
          <Route
            path={AppRoutePaths.dashboard.resizeImage}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <StudioPage view="resize" />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />
          <Route
            path={AppRoutePaths.dashboard.youtubeTools}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <StudioPage view="youtube-tools" />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />

          {/* First-run onboarding */}
          <Route
            path="/app/start"
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <OnboardingScreen />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />

          {/* New App Shell — Today · Create · Library · Brand */}
          <Route
            path={AppRoutePaths.app.root}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <AppShell />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          >
            <Route index element={<Navigate to={AppRoutePaths.app.today} replace />} />
            <Route path="today" element={<TodayScreen />} />
            {/* Internal QA screens: local builds only, never exposed in the shipped app. */}
            {import.meta.env.DEV && (
              <>
                <Route path="benchmarks" element={<BenchmarkLooksScreen />} />
                <Route path="model-lab" element={<ModelLabScreen />} />
              </>
            )}
            <Route path="create/:view" element={<ShellStudioHost />} />
            <Route path="account" element={<ProfilePage backTo={AppRoutePaths.app.today} backLabel="← Today" embedded />} />
            <Route path="credits" element={<ShellCreditsHost />} />
            <Route path="affiliates" element={<AffiliatesPage embedded backTo={AppRoutePaths.app.today} backLabel="← Today" />} />
            <Route
              path="library"
              element={
                <LibraryPage backTo={AppRoutePaths.app.today} backLabel="← Today" backCta="Go make something →" />
              }
            />
            <Route
              path="brand"
              element={<BrandKitPage backTo={AppRoutePaths.app.today} backLabel="← Today" />}
            />
          </Route>

          {/* Profile & Admin Routes */}
          <Route
            path="/dashboard/library"
            element={
              <ProtectedRoute>
                <LibraryPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/brand-kit"
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <BrandKitPage />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin"
            element={
              <ProtectedRoute>
                <AdminPage />
              </ProtectedRoute>
            }
          />
          <Route
            path={AppRoutePaths.profile}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <ProfilePage />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />

          {/* Credit Management Route */}
          <Route
            path={AppRoutePaths.creditManagement}
            element={
              <ProtectedRoute>
                <ErrorBoundary>
                  <CreditManagementPage />
                </ErrorBoundary>
              </ProtectedRoute>
            }
          />

          {/* Catch-all redirect to home */}
          <Route path="*" element={<Navigate to={AppRoutePaths.home} replace />} />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  );
};
