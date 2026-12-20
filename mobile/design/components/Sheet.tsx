import { StyleSheet, View, type ViewStyle } from 'react-native';
import { BottomSheet, RNHostView } from '@expo/ui';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../ThemeProvider';
import { Text } from './Text';

/**
 * The platform's own bottom sheet: a SwiftUI sheet on iOS, a Compose ModalBottomSheet on
 * Android, and vaul on web. We supply the contents and nothing else.
 *
 * THIS USED TO BE HAND-ROLLED, and the deletion is the point. Four rounds of bug reports went
 * into a PanResponder that never fired on web, a scrim that only covered the screen above the
 * sheet, a spring whose damping ratio was 0.68 while its comment claimed 1.0, an exit that
 * traveled a whole window height for a sheet a third that size, and a dismiss threshold in the
 * wrong units by a factor of a thousand. Every one of those is a behavior the operating system
 * already had. What finally forced the issue was the next item on the list — dragging the sheet
 * from anywhere rather than from a 34px strip — which needs the drag to hand off to and from
 * scrolling content at exactly the right moment. That is not a thing to reimplement.
 *
 * SO THE EXITS ARE THE PLATFORM'S: the grabber, the swipe, the tap outside, the Android back
 * button. No ✕ of our own. The ✕ was earned honestly — a handle reads as a sheet affordance and
 * an ✕ reads as an exit — but it existed because our sheet could only be dismissed by gestures
 * we had built badly. A system sheet is the gesture people already know.
 *
 * AND THE SURFACE IS THE PLATFORM'S. Nothing here paints a background. That means sheets follow
 * the OS rather than DESIGN.md's `raised`, and look slightly different on each platform, which
 * is the trade being made deliberately: system material, system dark mode, system accessibility,
 * and whatever the OS does next, for free.
 *
 * WEB IS FORKED — see Sheet.web.tsx, which Metro swaps in. Not because web wanted different
 * behavior, but because it was the one platform that got the surface WRONG: `@expo/ui` hardcodes
 * a #000 sheet in dark mode, which against this app's #0a0b0c background is 1.05:1 and inverted
 * besides, since a sheet should be lighter than the field it floats over. iOS and Android arrive
 * at properly elevated material on their own, so they use this file unchanged.
 *
 * ANDROID HOSTS ITS CONTENT BY HAND, the same lesson as Sheet.ios.tsx. The universal sheet drops
 * React Native children straight into a Compose `Column`, and React Native content only joins a
 * Compose tree through `RNHostView`. Without it the content laid out at a third of the sheet's
 * width. `matchContents={{ vertical: true }}` takes the width from the sheet and the height from
 * the content. `contentPadding={0}` because the sheet's own 16dp inset doubled ours.
 *
 * No `snapPoints`, so the sheet sizes itself to its content. A fixed detent would make a
 * two-field sheet half a screen tall.
 *
 * AND NOTHING HERE SCROLLS, on purpose. There was a ScrollView in this spot, added to stop a
 * tall sheet running off the bottom of the screen — but the platform sheet already caps itself
 * and already scrolls its own contents, so ours was a second scroller nested inside a working
 * one. Measured: shrink the viewport until an "Add item" sheet cannot fit and the platform's
 * container takes 217pt of 249pt of content and scrolls the rest, with the sheet still ending
 * exactly at the bottom of the screen.
 *
 * That matters beyond tidiness. Our ScrollView needed a ceiling to be able to scroll at all, the
 * ceiling came from `useWindowDimensions`, and a second opinion about how tall the sheet may be
 * is exactly the thing that gets stuck at the wrong value when a keyboard opens and closes.
 *
 * @param title optional heading; omit for sheets whose content is self-evident
 * @param contentStyle overrides for the content container, e.g. a tighter gap for chip grids
 */
export function Sheet({
  visible,
  onClose,
  title,
  children,
  contentStyle,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  contentStyle?: ViewStyle;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <BottomSheet isPresented={visible} onDismiss={onClose} showDragIndicator contentPadding={0}>
      <RNHostView matchContents={{ vertical: true }}>
        <View testID="sheet-surface" style={styles.surface}>
          {/* Above the content rather than inside it, so it stays put when the platform's own
            scroller takes over on a sheet too tall to fit. A title that scrolls away takes with
            it the only thing saying what the sheet is for. */}
          {title ? (
            <Text
              variant="headline"
              style={{ paddingHorizontal: t.space.lg, paddingTop: t.space.lg }}
            >
              {title}
            </Text>
          ) : null}

          <View
            style={[
              {
                paddingHorizontal: t.space.lg,
                /**
                 * SAFE AREA PLUS A REAL FLOOR, not the safe area alone.
                 *
                 * `insets.bottom` is 0 on plenty of devices, and where it is 0 the last control ended
                 * up flush against the bottom edge of the sheet — a button with nothing under it reads
                 * as cut off, and it is the hardest thing on the sheet to hit accurately.
                 *
                 * `xl` rather than the `lg` used on the sides, because a bottom edge needs more
                 * optical weight than a side to look equal, and this one is also the edge a thumb
                 * arrives at.
                 */
                paddingBottom: insets.bottom + t.space.xl,
                gap: t.space.md,
              },
              contentStyle,
            ]}
          >
            {children}
          </View>
        </View>
      </RNHostView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  surface: { width: '100%' },
});
