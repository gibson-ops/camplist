import { View } from 'react-native';
import { Chip, Text, useTheme } from '../design';
import type { Stage } from '../lib/schema';

const STAGES: { value: Stage; label: string }[] = [
  { value: 'adult', label: 'Adult' },
  { value: 'teen', label: 'Teen' },
  { value: 'kid', label: 'Kid' },
];

/**
 * Adult, teen or kid: which per-person suggestions reach this person's list (see
 * `ItemSeed.for`). Unset reads as Adult, which is what most people added are.
 */
export function StageField({
  value,
  onChange,
}: {
  value?: Stage | null;
  onChange: (stage: Stage) => void;
}) {
  const t = useTheme();

  return (
    <View style={{ gap: t.space.xs }}>
      <Text variant="label" tone="muted">
        Age
      </Text>
      <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: t.space.sm }}>
        {STAGES.map((stage) => (
          <Chip
            key={stage.value}
            label={stage.label}
            selected={(value ?? 'adult') === stage.value}
            single
            onPress={() => onChange(stage.value)}
          />
        ))}
      </View>
    </View>
  );
}
