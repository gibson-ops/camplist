import { useState } from 'react';
import { View } from 'react-native';
import { Button, Input, Text, useTheme } from '../design';
import { invitePerson } from '../lib/useSession';

/**
 * Inviting one person to pack from their own phone.
 *
 * Lives in that person's sheet because an invitation is FOR a person ("Brooke"), not for an email
 * address: when she signs in with the address, she becomes this person, and the lists already
 * made for her are hers. See api/src/invite.ts.
 *
 * Needs the network, unlike everything else in the app; the notice under the button says when it
 * didn't go.
 *
 * @param invitedEmail the address of the open invitation, when there is one
 * @param canInvite false for a guest, whose household lives on this device until they sign in
 */
export function InviteField({
  person,
  invitedEmail,
  canInvite,
}: {
  person: { id: string; name: string };
  invitedEmail?: string;
  canInvite: boolean;
}) {
  const t = useTheme();
  const [email, setEmail] = useState(invitedEmail ?? '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed?: boolean }>();

  if (!canInvite) {
    return (
      <Text variant="caption" tone="muted">
        Sign in, and you can invite {person.name} to pack their own list from their phone.
      </Text>
    );
  }

  async function send() {
    const address = email.trim();
    if (!address || busy) return;
    setBusy(true);
    setNotice(undefined);
    try {
      await invitePerson(person.id, address);
      setNotice({ text: `Sent to ${address}.` });
    } catch (err) {
      setNotice({ text: (err as Error).message || 'That did not send. Try again.', failed: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: t.space.sm, marginTop: t.space.md }}>
      <Text variant="body" tone="muted">
        {invitedEmail
          ? `Invited as ${invitedEmail}. ${person.name} joins when they sign in to Camplist with that address.`
          : `Invite ${person.name} by email. Signing in to Camplist with that address brings them into this household to pack their own list.`}
      </Text>
      <Input
        value={email}
        onChangeText={setEmail}
        placeholder="name@example.com"
        keyboardType="email-address"
        autoComplete="email"
        textContentType="emailAddress"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="send"
        onSubmitEditing={send}
      />
      {notice ? (
        <Text variant="caption" tone={notice.failed ? 'danger' : 'muted'}>
          {notice.text}
        </Text>
      ) : null}
      <Button
        label={invitedEmail ? 'Send again' : 'Send invite'}
        variant="secondary"
        onPress={send}
        disabled={!email.trim()}
        loading={busy}
        full
      />
    </View>
  );
}
