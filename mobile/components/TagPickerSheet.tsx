import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Button, Input, Chip, Sheet, Text, useTheme } from '../design';
import { canonicalTag, dedupeTags, slugify } from '../lib/tripMeta';

/**
 * The long tail behind a `+`.
 *
 * Search first, then everything this household has used before, then everything the app ships,
 * then create. That order is the whole point: free text is what makes the tag set flexible and
 * also what would wreck matching, so the existing spelling has to be easier to reach than
 * typing a new one. "cold" surfaces "Cold nights" before it offers to invent anything.
 *
 * @param used every spelling already in play in this household, most-used first
 * @param pool what the app ships for this kind of tag
 * @param selected what's on the trip now, so a tag can be turned off from in here too
 */
export function TagPickerSheet({
  visible,
  title,
  placeholder,
  used,
  pool,
  selected,
  onToggle,
  onClose,
}: {
  visible: boolean;
  title: string;
  placeholder: string;
  used: string[];
  pool: string[];
  selected: string[];
  onToggle: (tag: string) => void;
  onClose: () => void;
}) {
  const t = useTheme();
  const [query, setQuery] = useState('');

  /**
   * THE ORDER IS SET WHEN THE SHEET OPENS AND HELD UNTIL IT CLOSES.
   *
   * What's picked leads, then this household's tags, then the app's. Recomputing that on every
   * tap made a chip jump to the top the moment it was picked (picking it makes it "used"), so
   * the list shifted under the finger and you had to find your place again. Held, a tap only
   * highlights in place; the next opening sorts again.
   *
   * Set during render rather than in an effect, so the first frame of an open sheet already
   * has it. Deduped by slug, so a tag this household uses is never shown twice next to the
   * app's own spelling.
   */
  const [order, setOrder] = useState<string[] | null>(null);
  if (visible && !order) {
    setOrder(dedupeTags([...selected, ...used, ...pool]));
    setQuery('');
  }
  if (!visible && order) setOrder(null);

  const chosen = useMemo(() => new Set(selected.map(slugify)), [selected]);

  const options = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (order ?? []).filter((tag) => !q || tag.toLowerCase().includes(q));
  }, [order, query]);

  /**
   * IF THE SEARCH SHOWS YOU ANYTHING, PICK ONE. IF IT SHOWS NOTHING, CREATE IT.
   *
   * Offering "Add 'fish'" while "Fishing" is sitting right above it is the duplicate trap the
   * whole canonicalization scheme exists to avoid — and slug-matching can't catch it, because
   * "fish" and "Fishing" genuinely are different strings. Since the list is filtered to options
   * containing the query, anything still on screen means the user is mid-search rather than
   * inventing something. Finish typing "Golf lessons" and the matches fall away on their own.
   */
  const typed = canonicalTag(query, options);
  const canCreate = Boolean(typed) && options.length === 0;

  /**
   * Creating is a decision, so it ends the visit. Left open, the sheet kept the same "Add"
   * button under the same text, and a second tap took the new tag straight back off.
   */
  const create = () => {
    onToggle(typed!);
    onClose();
  };

  return (
    <Sheet visible={visible} onClose={onClose} title={title}>
      {/* Deliberately NOT autofocused. The primary action here is finding a tag that already
          exists, and a keyboard opening on its own covers most of the list you came to read —
          on mobile web it swallowed the sheet whole. Typing is the escape hatch, not the
          default, so the field waits to be tapped. */}
      <Input
        placeholder={placeholder}
        value={query}
        onChangeText={setQuery}
        autoCapitalize="sentences"
        returnKeyType="done"
        onSubmitEditing={canCreate ? create : undefined}
      />

      {options.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space.sm }}>
          {options.map((tag) => (
            <Chip
              key={slugify(tag)}
              label={tag}
              selected={chosen.has(slugify(tag))}
              onPress={() => onToggle(tag)}
            />
          ))}
        </View>
      ) : null}

      {canCreate ? <Button label={`Add "${typed}"`} onPress={create} full /> : null}

      {options.length === 0 && !canCreate ? (
        <Text variant="caption" tone="muted">
          Nothing matches. Type something to add it.
        </Text>
      ) : null}
    </Sheet>
  );
}
