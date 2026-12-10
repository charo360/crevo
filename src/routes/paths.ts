/**
 * App Route Paths Configuration
 * Central location for all application routes
 */

export const AppRoutePaths = {
  // Public Routes
  home: "/",
  about: "/about",
  features: "/features",
  pricing: "/pricing",
  business: "/business",
  login: "/login",
  signup: "/signup",
  
  // Platform Routes
  platforms: {
    youtube: "/platforms/youtube",
    podcast: "/platforms/podcast",
    tiktok: "/platforms/tiktok",
    twitter: "/platforms/twitter",
    repurpose: "/platforms/repurpose",
  },
  
  // Dashboard Routes (Protected)
  dashboard: {
    root: "/dashboard",
    home: "/dashboard/home",
    improveThumbnail: "/dashboard/improve-thumbnail",
    youtubeThumbnail: "/dashboard/youtube-thumbnail",
    dailyPost: "/dashboard/daily-post",
    podcastCover: "/dashboard/podcast-cover",
    contentRepurpose: "/dashboard/content-repurpose",
    twitterCard: "/dashboard/twitter-card",
    tiktokThumbnail: "/dashboard/tiktok-thumbnail",
    resizeImage: "/dashboard/resize",
    youtubeTools: "/dashboard/youtube-tools",
  },
  
  // New App Shell (Today · Create · Library · Brand)
  app: {
    root: "/app",
    today: "/app/today",
    library: "/app/library",
    brand: "/app/brand",
  },

  // User Routes (Protected)
  profile: "/profile",
  settings: "/settings",
  creditManagement: "/dashboard/credits",
};

/**
 * Dashboard view to platform mapping
 */
export const DashboardViewToPlatform = {
  'home': 'youtube_improve',
  'improve-thumbnail': 'youtube_improve',
  'youtube-thumbnail': 'youtube',
  'daily-post': 'daily_post',
  'podcast-cover': 'podcast',
  'content-repurpose': 'repurpose',
  'twitter-card': 'twitter',
  'tiktok-thumbnail': 'tiktok',
  'resize': 'resize',
  'youtube-tools': 'youtube_tools',
} as const;

/**
 * Platform to route mapping
 */
export const PlatformToRoute = {
  'youtube_improve': '/dashboard/improve-thumbnail',
  'youtube': '/dashboard/youtube-thumbnail',
  'daily_post': '/dashboard/daily-post',
  'podcast': '/dashboard/podcast-cover',
  'repurpose': '/dashboard/content-repurpose',
  'twitter': '/dashboard/twitter-card',
  'tiktok': '/dashboard/tiktok-thumbnail',
  'resize': '/dashboard/resize',
  'youtube_tools': '/dashboard/youtube-tools',
} as const;
