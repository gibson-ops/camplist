import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { KeyboardDoneBar, ThemeProvider, useFonts } from '../design';
import { tuneWebViewport } from '../lib/webChrome';
// Imported for its side effect: holds the native launch screen open at module load, before the
// first frame. A destination screen calls hideSplash() once it knows where you are going.
import '../lib/splash';

/**
 * No auth provider wraps the app. Camplist signs in as an InstantDB guest on first launch
 * (see lib/useSession.ts), so there is nothing to configure before the app is usable.
 */
export default function RootLayout() {
  // Mobile browsers measure 100vh against a viewport taller than you can see, and treat an
  // unclaimed downward swipe as a page reload. Neither is right for an app. See lib/webChrome.
  useEffect(tuneWebViewport, []);

  // Hold first paint until Inter resolves, otherwise text flashes in the system face and reflows.
  const fontsReady = useFonts();
  if (!fontsReady) return null;

  return (
    // Gesture recognizers are rooted here rather than negotiated through the touch responder
    // system, which is what makes the sheet's swipe-to-dismiss work the same on web as on a
    // phone. Anything inside a Modal needs its own root — see design/components/Sheet.tsx.
    <GestureHandlerRootView style={StyleSheet.absoluteFill}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <ThemeProvider>
            <StatusBar style="auto" />
            <Stack screenOptions={{ headerShown: false }} />
            <KeyboardDoneBar />
          </ThemeProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
