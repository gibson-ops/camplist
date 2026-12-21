import { useEffect, useState, type ReactNode } from 'react';
import { Button, Input, Sheet } from '../design';
import { ConfirmButton } from './ConfirmButton';

/**
 * One text field and a commit. Naming a trip, adding a person, renaming either.
 *
 * These are the same interaction wearing different words, so they're the same component: a
 * bespoke sheet per noun would drift in padding and button order for no gain.
 *
 * @param initialValue prefilled for a rename, empty for a create
 * @param autoCapitalize 'words' for names (trips, people); 'sentences' for things you'd write
 *                       as text (an item, a to-do)
 * @param destructive optional delete affordance, armed-then-fired (see ConfirmButton)
 * @param fields more to fill in before committing, between the field and the button
 * @param children more about the same thing, below the commit (inviting a person, say)
 */
export function NameSheet({
  visible,
  title,
  label,
  placeholder,
  initialValue = '',
  autoCapitalize = 'words',
  submitLabel = 'Save',
  onSubmit,
  onClose,
  destructive,
  fields,
  children,
}: {
  visible: boolean;
  title: string;
  label?: string;
  placeholder?: string;
  initialValue?: string;
  autoCapitalize?: 'words' | 'sentences';
  submitLabel?: string;
  onSubmit: (name: string) => void;
  onClose: () => void;
  destructive?: { label: string; confirmLabel: string; onConfirm: () => void };
  fields?: ReactNode;
  children?: ReactNode;
}) {
  const [value, setValue] = useState(initialValue);

  // Reopening must not show the last thing typed into a different trip.
  useEffect(() => {
    if (visible) setValue(initialValue);
  }, [visible, initialValue]);

  const trimmed = value.trim();

  function submit() {
    if (!trimmed) return;
    onSubmit(trimmed);
    onClose();
  }

  return (
    <Sheet visible={visible} onClose={onClose} title={title}>
      <Input
        label={label}
        placeholder={placeholder}
        value={value}
        onChangeText={setValue}
        autoFocus
        autoCapitalize={autoCapitalize}
        returnKeyType="done"
        onSubmitEditing={submit}
      />
      {fields}
      <Button label={submitLabel} onPress={submit} disabled={!trimmed} full />
      {destructive ? (
        <ConfirmButton
          label={destructive.label}
          confirmLabel={destructive.confirmLabel}
          onConfirm={() => {
            destructive.onConfirm();
            onClose();
          }}
        />
      ) : null}
      {children}
    </Sheet>
  );
}
