import { useEffect, useState } from 'react';
import { useRouter } from 'expo-router';
import { ActivityIndicator, View } from 'react-native';
import { useLive } from '../../lib/db';
import { peopleQuery } from '../../lib/queries';
import { useHousehold, useSession } from '../../lib/useSession';
import {
  addPerson,
  finishOnboarding,
  renameHousehold,
  renamePerson,
  setPersonStage,
} from '../../lib/trips';
import { StageField } from '../../components/StageField';
import type { Stage } from '../../lib/schema';
import { SignInSheet } from '../../components/SignInSheet';
import { NameSheet } from '../../components/NameSheet';
import { hideSplash } from '../../lib/splash';
import { isUnchosenName, ownName } from '../../lib/identity';
import {
  AddRow,
  BackLink,
  Button,
  Footer,
  Input,
  NavRow,
  Screen,
  SectionHeader,
  Text,
  Wordmark,
  useTheme,
} from '../../design';

/**
 * First run: who this is, who they pack for, and a way past all of it.
 *
 * THE ESCAPE HATCH IS THE POINT OF THE FIRST SCREEN. A fresh install and a fresh device look
 * identical to the app, and the person holding it is the only one who knows which it is — so the
 * one thing onboarding must never do is make a returning user introduce themselves again. Signing
 * in skips everything, because their profile arrives with `onboardedAt` already on it.
 *
 * WHO YOU PACK FOR IS NOT A NICETY. `createTrip` seeds one list per attendee, and adding someone
 * later does NOT give them lists on trips that already exist. Skip this and the first trip is a
 * single anonymous list forever — which is the one screen that would have shown what the app is
 * actually for.
 *
 * Nothing here is required. Every step can be passed over, and the trip that follows is worth
 * having either way; this is pacing, not a gate.
 */
export default function WelcomeScreen() {
  const t = useTheme();
  const router = useRouter();

  // A destination, so the launch splash has done its job. See lib/splash.ts.
  useEffect(() => hideSplash(), []);
  const { user, isGuest } = useSession();
  const { householdId, profileId, personId, pendingMerge, needsOnboarding } = useHousehold(
    user?.id,
  );

  /**
   * An already-onboarded account never sits here, however it arrived.
   *
   * The two conditions are mutually exclusive — the home screen only sends people here when
   * onboarding is genuinely needed — so this cannot form the loop it's guarding against. It
   * exists so a stale URL, or a session that signs in from this screen, corrects itself instead
   * of stranding somebody on a welcome mat they've already wiped their feet on.
   */
  useEffect(() => {
    if (needsOnboarding === false) router.replace('/(app)');
  }, [needsOnboarding, router]);

  const [step, setStep] = useState(0);
  const [signingIn, setSigningIn] = useState(false);
  const [name, setName] = useState('');
  const [addingPerson, setAddingPerson] = useState(false);
  const [newStage, setNewStage] = useState<Stage>('adult');
  const [editing, setEditing] = useState<{ id: string; name: string; stage?: Stage | null } | null>(
    null,
  );

  const people = useLive(householdId ? peopleQuery(householdId) : null).data ?? [];

  /** Onboarding ends by handing straight off to the first trip, never to an empty home screen. */
  function done() {
    if (profileId) finishOnboarding(profileId);
    router.replace('/(app)/trip/new');
  }

  /**
   * Out of setup without a trip. For someone who has nothing to set up — a person invited into
   * a household they haven't signed in to yet — and for anyone who'd rather look around first.
   */
  function skip() {
    if (profileId) finishOnboarding(profileId);
    router.replace('/(app)');
  }

  if (!householdId) {
    return (
      <View style={{ flex: 1, backgroundColor: t.color.bg, justifyContent: 'center' }}>
        <ActivityIndicator color={t.color.signal} />
      </View>
    );
  }

  return (
    <Screen contentStyle={{ flexGrow: 1, gap: t.space.lg }}>
      {step === 0 ? (
        <View style={{ paddingHorizontal: t.space.lg, gap: t.space.lg, flex: 1 }}>
          <View style={{ gap: t.space.sm, marginTop: t.space.xl }}>
            <Wordmark />
            <Text variant="body" tone="muted">
              Packing lists that get better every trip. Tell it about a trip and it works out what
              you&rsquo;ll need — from what you packed last time, not from a template.
            </Text>
          </View>

          <Footer>
            <Button label="Get started" onPress={() => setStep(1)} full />
            {/* The one thing a brand new user can't be asked to know is whether they're brand
                new. So this is offered rather than detected — and once they sign in, their
                profile arrives already onboarded and the rest of this never appears. An invite
                is accepted the same way, by signing in with the address it went to, so it's
                named here: someone invited has no account and wouldn't think this was theirs. */}
            <Button
              label="I have an account or an invite"
              variant="ghost"
              onPress={() => setSigningIn(true)}
              full
            />
          </Footer>
        </View>
      ) : step === 1 ? (
        <View style={{ paddingHorizontal: t.space.lg, gap: t.space.lg, flex: 1 }}>
          {/* Tapping "Get started" used to be one-way, which made an accidental tap a trap — and
              step 0 is where "I already have an account" lives, so being stuck here is exactly
              where a returning user does not want to be. */}
          <BackLink label="Back" onPress={() => setStep(0)} />
          <Text variant="display">What should we call your household?</Text>
          <Text variant="body" tone="muted">
            It shows up when you invite someone later. &ldquo;My household&rdquo; works fine.
          </Text>
          <Input
            value={name}
            onChangeText={setName}
            placeholder="The Riveras"
            autoFocus
            autoCapitalize="words"
            returnKeyType="next"
            onSubmitEditing={() => setStep(2)}
          />
          <Footer>
            <Button
              label="Next"
              onPress={() => {
                if (name.trim()) renameHousehold(householdId, name.trim());
                setStep(2);
              }}
              full
            />
            <Button label="Skip setup" variant="ghost" onPress={skip} full />
          </Footer>
        </View>
      ) : (
        <View style={{ gap: t.space.lg, flex: 1 }}>
          <View style={{ paddingHorizontal: t.space.lg, gap: t.space.sm }}>
            <BackLink label="Back" onPress={() => setStep(1)} />
            <Text variant="display">Who do you pack for?</Text>
            <Text variant="body" tone="muted">
              Everyone here gets their own list on a trip, so nobody&rsquo;s sleeping bag ends up
              being somebody else&rsquo;s problem. You can add more later.
            </Text>
          </View>

          <View>
            <SectionHeader title="Household" />
            <View style={{ backgroundColor: t.color.surface }}>
              {people.map((person) => (
                <NavRow
                  key={person.id}
                  title={ownName(person.name, person.id === personId)}
                  // The bootstrap calls the first person "Me". Renaming it here is the natural
                  // moment: it's the only screen where the word sits next to real names.
                  meta={person.id === personId ? 'You' : undefined}
                  onPress={() => setEditing(person)}
                />
              ))}
              <AddRow
                label="Add someone"
                onPress={() => {
                  setNewStage('adult');
                  setAddingPerson(true);
                }}
                isLast
              />
            </View>
          </View>

          <Footer style={{ paddingHorizontal: t.space.lg }}>
            <Button label="Start my first trip" onPress={done} full />
            <Button label="Skip for now" variant="ghost" onPress={skip} full />
          </Footer>
        </View>
      )}

      <SignInSheet
        visible={signingIn}
        guest={isGuest && householdId ? { household: householdId, person: personId } : undefined}
        onClose={() => setSigningIn(false)}
        onSignedIn={() => {
          setSigningIn(false);
          // Straight to the app: a returning user has trips already, and the last thing they
          // want is to be walked through setting up a household they set up years ago.
          router.replace('/(app)');
        }}
      />

      <NameSheet
        visible={addingPerson}
        title="Add someone"
        placeholder="Sam"
        submitLabel="Add"
        fields={<StageField value={newStage} onChange={setNewStage} />}
        onSubmit={(personName) => addPerson({ householdId, name: personName, stage: newStage })}
        onClose={() => setAddingPerson(false)}
      />

      <NameSheet
        visible={Boolean(editing)}
        title="Name"
        label="Name"
        placeholder={editing?.id === personId ? 'Your name' : 'Jordan'}
        // A name the app wrote ("Me", an email) starts blank, or the field reads as an email field.
        initialValue={editing && !isUnchosenName(editing.name) ? editing.name : ''}
        fields={
          editing ? (
            <StageField
              value={editing.stage}
              onChange={(stage) => {
                setPersonStage(editing.id, stage);
                setEditing({ ...editing, stage });
              }}
            />
          ) : null
        }
        onSubmit={(next) => editing && renamePerson(editing.id, next)}
        onClose={() => setEditing(null)}
      />
    </Screen>
  );
}
