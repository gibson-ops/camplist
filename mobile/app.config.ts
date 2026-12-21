import type { ExpoConfig } from 'expo/config';

// The app reads its server URLs at RUNTIME, so build-time env vars alone aren't enough —
// they have to be re-declared under `extra` (same gotcha Legacy Made hit).
const IS_PROD = process.env.APP_VARIANT === 'production';

const config: ExpoConfig = {
  name: IS_PROD ? 'Camplist' : 'Camplist (Dev)',
  slug: 'camplist',
  scheme: 'camplist',
  version: '0.1.0',
  orientation: 'portrait',
  icon: './assets/icon.png',
  // Dark mode from day one — the app is used at dusk around a campfire.
  userInterfaceStyle: 'automatic',
  ios: {
    supportsTablet: true,
    bundleIdentifier: IS_PROD ? 'com.gibsonops.camplist' : 'com.gibsonops.camplist.dev',
    // Only the system's HTTPS, which Apple exempts. Declared here so TestFlight uploads don't
    // wait at "Missing Compliance" for someone to answer the export question by hand.
    config: { usesNonExemptEncryption: false },
    // iOS 18 renders three appearances. Light and dark are separate drawings, not
    // recolors: Survey Amber measures 1.53:1 on paper, so the light icon drops the
    // amber contour and spends its amber only on the packed control, which is a
    // fill and therefore legal. `tinted` must be grayscale on transparent — the
    // system supplies its own background behind it.
    icon: {
      light: './assets/icon-light.png',
      dark: './assets/icon.png',
      tinted: './assets/icon-tinted.png',
    },
  },
  android: {
    package: IS_PROD ? 'com.gibsonops.camplist' : 'com.gibsonops.camplist.dev',
    adaptiveIcon: {
      // Charcoal, matching the icon tile. The original value was a dark green that
      // predated the current palette and appeared nowhere else in it.
      backgroundColor: '#191b1e',
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
  },
  web: {
    favicon: './assets/favicon.png',
    // A single-page app whose template is public/index.html, as on SDK 57. Spelled out because
    // SDK 58 templates default to 'server', and 'static' serves public/index.html as a plain file
    // at `/`, with no bundle in it.
    output: 'single',
  },
  // Native modules change the binary: a plugin added here reaches devices with the next dev
  // build, and an OTA update alone will NOT (see docs/setup.md).
  plugins: [
    'expo-router',
    // SDK 58 asks for these four as config plugins; `expo install --fix` can't edit a .ts config.
    'expo-font',
    'expo-secure-store',
    'expo-status-bar',
    'expo-web-browser',
    /**
     * The native launch screen, which did not exist until iOS was first run on a device.
     *
     * Web had a splash from the start — markup in `public/index.html` — and native had nothing, so
     * a cold start showed the system's blank window and then a couple of empty screens while the
     * router worked out where it was going. That gap is real: signing in a guest, reading a
     * profile and counting trips all happen before the destination is known, and the root layout
     * renders `null` until Inter resolves.
     *
     * `lib/splash.ts` holds this open past its natural life and the destination screen takes it
     * down, so the same call works on both platforms.
     *
     * ONE IMAGE FOR BOTH SCHEMES. `splash-icon.png` is the rounded tile carrying its own charcoal
     * fill (see brand/generator/build.py), so it reads as the app icon against basalt or paper
     * without needing a second drawing. Only the surround changes.
     */
    [
      'expo-splash-screen',
      {
        image: './assets/splash-icon.png',
        imageWidth: 180,
        resizeMode: 'contain',
        backgroundColor: '#f3f5f7', // paper
        dark: { backgroundColor: '#0a0b0c' }, // basalt
      },
    ],
    // Android drops a dead connection in seconds rather than minutes; see the file.
    './plugins/withHttpKeepalive',
  ],
  experiments: {
    typedRoutes: true,
  },
  extra: {
    // The API (auth + uploads) and the PowerSync service. Both default to the dev stack on finn;
    // a release build and an over-the-air update both take them from the EAS `production`
    // environment (eas.json `environment`), so an update can't ship pointing at the dev stack.
    // Public by design: neither is a secret.
    apiUrl: process.env.EXPO_PUBLIC_API_URL ?? 'https://cl-api-powersync.argo.gibsonops.com',
    syncUrl: process.env.EXPO_PUBLIC_SYNC_URL ?? 'https://cl-sync-powersync.argo.gibsonops.com',
    // The Expo project (@gibson-ops/camplist). Not secrets; every build needs them.
    eas: { projectId: 'b92e432e-40ca-4a7a-939e-a4c6950c924b' },
  },
  owner: 'gibson-ops',
  // Over-the-air updates (EAS Update). A build takes updates published to its eas.json `channel`.
  updates: { url: 'https://u.expo.dev/b92e432e-40ca-4a7a-939e-a4c6950c924b' },
  // A hash of everything native (dependencies, plugins, this config). An update only reaches
  // builds with the same hash, so one that needs a native change can't land on a build without it.
  runtimeVersion: { policy: 'fingerprint' },
};

export default config;
