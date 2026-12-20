import { View, type ViewStyle } from 'react-native';
import {
  KEYBOARD_HAS_ROUNDED_CORNERS,
  KeyboardStickyView,
  KeyboardToolbar,
} from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../ThemeProvider';
import { screenBottomPadding } from './Screen';

/**
 * How far the Done bar reaches above the keyboard: its height plus, on a keyboard with rounded
 * corners (iOS 26), the gap it floats at. Both are the library's own numbers
 * (`KEYBOARD_TOOLBAR_HEIGHT`, `OPENED_OFFSET`), which 1.22 doesn't export.
 */
const DONE_BAR_REACH = 42 + (KEYBOARD_HAS_ROUNDED_CORNERS ? 11 : 0);

/**
 * A Done button above the keyboard, for every text field in the app.
 *
 * Tapping outside a field closes the keyboard too, but nothing says so; Safari's checkmark and
 * the Done button above the keyboard in most iOS apps do. Mounted once at the root, so no screen
 * has to remember it. Sheets are presented above the app, so a field in a sheet gets no bar: the
 * sheet's own swipe closes both.
 */
export function KeyboardDoneBar() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const colors = {
    primary: t.color.text,
    disabled: t.color.textMuted,
    background: t.color.surface,
    ripple: t.color.raised,
  };

  return (
    <KeyboardToolbar insets={insets} theme={{ light: colors, dark: colors }}>
      <KeyboardToolbar.Done />
    </KeyboardToolbar>
  );
}

/**
 * A screen's main actions, pinned to the bottom and kept above the keyboard while it's open.
 *
 * Without this, typing a trip's name hid "Next" under the keyboard, and moving on took two taps:
 * one to close the keyboard and one on the button. Here the footer rides the keyboard up and
 * stops just above the Done bar.
 *
 * The sticky view moves the footer by the keyboard's full height, but the footer already sits
 * the screen's bottom padding above the bottom edge, so it only needs to rise by the difference.
 */
export function Footer({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const above = DONE_BAR_REACH + t.space.sm - screenBottomPadding(insets, t);

  return (
    <KeyboardStickyView offset={{ opened: -above }} style={{ marginTop: 'auto' }}>
      <View style={[{ gap: t.space.xs }, style]}>{children}</View>
    </KeyboardStickyView>
  );
}
