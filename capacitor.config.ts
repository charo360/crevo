import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.crevo.android',
  appName: 'Crevo AI',
  webDir: 'dist',
  server: {
    url: 'https://crevo.app',
    cleartext: false,
    errorPath: 'offline.html',
    androidScheme: 'https',
    allowNavigation: ['crevo.app', '*.crevo.app'],
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      launchAutoHide: true,
      backgroundColor: '#571c86',
      androidScaleType: 'CENTER_CROP',
      showSpinner: false,
    },
    StatusBar: {
      style: 'LIGHT',
      backgroundColor: '#ffffff',
    },
  },
  android: {
    allowMixedContent: false,
    backgroundColor: '#571c86',
  },
};

export default config;
