import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Calendar, { type DateType } from 'react-native-ui-datepicker';
import { X } from 'lucide-react-native';
import { Button, Text, font, icon, useTheme } from '../design';
import { formatDateRange, toCalendarDate } from '../lib/tripMeta';
import { nextRange } from '../lib/tripDates';

/**
 * When you leave and when you're back.
 *
 * - One calendar for both ends: tap the day you leave, then the day you're back, and the days
 *   between fill in. Two separate pickers made a range into two unrelated questions.
 * - The calendar keeps the range in order: a second tap before the first one moves the start.
 *   Tapping the start again clears it; once both ends are set, the next tap starts over.
 * - The boxes above it say what's set and clear one end. Clearing depart clears return too
 *   (see `nextRange`): a return with nothing to return from is nothing.
 * - Dates are stored at local noon (`toCalendarDate`): a trip date is a calendar day, and
 *   midnight is the one time of day that can fail to exist.
 *
 * @param layout `stack` (a stepper screen) keeps the calendar open; `row` (the edit form) opens
 *               it from either box and closes it with Done.
 */
export function DateRangeField({
  departAt,
  returnAt,
  layout = 'stack',
  onChange,
}: {
  departAt?: Date;
  returnAt?: Date;
  layout?: 'row' | 'stack';
  onChange: (next: { departAt: Date | null; returnAt: Date | null }) => void;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(layout === 'stack');
  const range = { departAt: departAt ?? null, returnAt: returnAt ?? null };

  const styles = {
    day_label: { fontFamily: font.medium, color: t.color.text },
    weekday_label: { fontFamily: font.medium, color: t.color.textMuted },
    month_selector_label: { fontFamily: font.semibold, color: t.color.text, fontSize: 17 },
    year_selector_label: { fontFamily: font.semibold, color: t.color.text, fontSize: 17 },
    button_prev_image: { tintColor: t.color.text },
    button_next_image: { tintColor: t.color.text },
    outside_label: { color: t.color.textMuted },
    today: { borderWidth: 1, borderColor: t.color.border, borderRadius: t.radius.md },
    range_start: { backgroundColor: t.color.signal, borderRadius: t.radius.md },
    range_end: { backgroundColor: t.color.signal, borderRadius: t.radius.md },
    selected: { backgroundColor: t.color.signal, borderRadius: t.radius.md },
    range_start_label: { color: t.color.onSignal, fontFamily: font.bold },
    range_end_label: { color: t.color.onSignal, fontFamily: font.bold },
    selected_label: { color: t.color.onSignal, fontFamily: font.bold },
    range_fill: { backgroundColor: t.color.raised },
    range_middle_label: { color: t.color.text },
  };

  return (
    <View style={{ gap: t.space.sm }}>
      <View style={{ flexDirection: layout === 'row' ? 'row' : 'column', gap: t.space.sm }}>
        <DateBox
          caption="Depart"
          value={departAt ? formatDateRange(departAt) : undefined}
          onPress={() => setOpen(true)}
          onClear={departAt ? () => onChange(nextRange(range, 'depart', null)) : undefined}
        />
        <DateBox
          caption="Return"
          value={returnAt ? formatDateRange(returnAt) : undefined}
          disabled={!departAt}
          onPress={() => setOpen(true)}
          onClear={returnAt ? () => onChange(nextRange(range, 'return', null)) : undefined}
        />
      </View>

      {open ? (
        <View style={{ gap: t.space.sm }}>
          <Calendar
            mode="range"
            startDate={departAt}
            endDate={returnAt}
            allowRangeReset
            showOutsideDays
            styles={styles}
            onChange={({ startDate, endDate }) =>
              onChange({ departAt: calendarDay(startDate), returnAt: calendarDay(endDate) })
            }
          />
          {/* The second tap is the one people don't know to make. */}
          <Text variant="body" tone="muted" style={{ textAlign: 'center' }}>
            {departAt && !returnAt ? 'Now tap the day you’re back.' : ' '}
          </Text>
          {layout === 'row' ? <Button label="Done" onPress={() => setOpen(false)} full /> : null}
        </View>
      ) : null}
    </View>
  );
}

/** The calendar's pick as a stored trip date, or null when that end is unset. */
function calendarDay(value: DateType): Date | null {
  return value ? toCalendarDate(new Date(value as Date)) : null;
}

/** One date, styled as an Input so a tappable value doesn't read as a different kind of field. */
function DateBox({
  caption,
  value,
  disabled = false,
  onPress,
  onClear,
}: {
  caption: string;
  value?: string;
  disabled?: boolean;
  onPress: () => void;
  onClear?: () => void;
}) {
  const t = useTheme();

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={`${caption}: ${value ?? 'not set'}`}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.box,
        {
          minHeight: t.touch.primary,
          paddingLeft: t.space.md,
          paddingRight: onClear ? t.space.xs : t.space.md,
          borderRadius: t.radius.md,
          borderWidth: 1,
          borderColor: t.color.border,
          backgroundColor: pressed ? t.color.raised : t.color.surface,
          opacity: disabled ? 0.5 : 1,
        },
      ]}
    >
      <View style={styles.boxBody}>
        <Text variant="label" tone="muted" numberOfLines={1}>
          {caption}
        </Text>
        <Text variant="title" tone={value ? 'default' : 'muted'} numberOfLines={1}>
          {value ?? 'Pick a day'}
        </Text>
      </View>

      {onClear ? (
        <Pressable
          onPress={onClear}
          accessibilityRole="button"
          accessibilityLabel={`Clear ${caption.toLowerCase()} date`}
          hitSlop={10}
          style={({ pressed }) => ({ padding: t.space.sm, opacity: pressed ? 0.5 : 1 })}
        >
          <X size={16} color={t.color.textMuted} strokeWidth={icon.stroke} />
        </Pressable>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingVertical: 6 },
  boxBody: { flex: 1, gap: 1, minWidth: 0 },
});
