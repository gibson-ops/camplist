# Camplist — setup

The backend is Postgres + PowerSync + a small API, all runnable on finn. Backend details
(endpoints, env vars, Railway + Neon) are in [api/README.md](../api/README.md).

## Running it

```bash
export PATH="$HOME/.nvm/versions/node/v22.22.2/bin:$PATH"   # only this node has working npm
npm install
docker compose up -d                                       # Postgres + PowerSync
(cd api && npm install && npm run migrate)
(cd api && argo run cl-api-powersync -- ./node_modules/.bin/tsx watch src/index.ts)
npm run mobile
```

Unset, `EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_SYNC_URL` point the app at that local stack
(`cl-api-powersync` and `cl-sync-powersync` on argo). Copy `mobile/.env.example` to
`mobile/.env` to point a build elsewhere.

No sign-in is required. On first launch the app signs in as a guest and creates a household,
so it's usable immediately and still syncs.

## Auth model

Camplist is login-free to start:

1. First launch signs in anonymously (Better Auth's anonymous plugin). The guest is a real
   user, so the API's upload checks and PowerSync's sync streams apply normally.
2. The guest creates its own profile and household. Creating a household gives its creator
   access to it, which is exactly that first launch.
3. Conversion happens **at the sharing moment**, not on a wall. Signing in with a new email
   moves the guest's profile to the new account, and everything carries over.
4. If that email already belongs to an account, the account gains access to the guest's
   household and the app offers to merge it (`mobile/lib/merge.ts`).

**Caveat worth knowing:** a guest's session token lives on the device. If the device is lost
or app data is cleared before they sign up, that data is gone. That's the argument for
prompting at the sharing moment rather than never.

## Changing the schema

See "Schema and migrations" in [api/README.md](../api/README.md): edit `api/src/schema.ts`
and `mobile/lib/schema.ts`, generate a migration with drizzle-kit, commit it.

## Operator scripts

```bash
npm run loop -- --list [--json]                  # households with trips
npm run loop -- --household <id> [--json]        # replay the learning loop
npm run prune -- --keep <id>,<id> [--apply]      # delete every other household (dry run by default)
```

Both read `DATABASE_URL` (default: the local stack).

## iOS: why Expo Go does NOT work, and the development-build path

**Expo Go cannot run this project on iOS.** The App Store build of Expo Go is pinned to
**SDK 54** (the SDK 55 build has been stuck in Apple review since May 2026), and this project
is on SDK 57. Expo Go only loads projects matching its own SDK, so it fails no matter how many
times it's reinstalled. Android's Play Store build is current, which is why the emulator loads
it fine. This is an Apple-approval bottleneck, not a project misconfiguration.

The fix is a **development build**: a real app binary containing this project's native
modules, installed on the device, which then loads JS from the dev server exactly like Expo Go
did. It's also what Expo recommends for anything beyond learning, and it sidesteps the Expo Go
crash on the Android emulator too.

### One-time setup (needs Jared)

1. **Apple Developer Program** — <https://developer.apple.com/programs/> ($99/yr). Required to
   install a build on a physical iPhone. Enrollment can take 24-48h. This is needed for App
   Store release regardless, so it isn't extra spend.
2. **Expo account** — free, at <https://expo.dev>. Then `npx eas-cli login`.
3. `npx eas-cli init` in `mobile/` to create the EAS project and write its id.

### Building

```bash
cd mobile
npx eas-cli build --profile development --platform ios      # TestFlight / direct install
npx eas-cli build --profile development --platform android  # APK, sideload or emulator
```

`eas.json` already defines the profiles. The `development` profile sets
`developmentClient: true` and `distribution: internal`, which is what allows installing
outside the App Store. EAS will prompt for Apple credentials on the first iOS build and
manage signing itself.

Once installed, run `npx expo start --dev-client` and the build connects to the dev server the
same way Expo Go did (over tailnet, see below).

### Interim: reviewing on the phone without a build

The web build renders the same design system and is reachable over tailnet, which is enough
for design review though not for native behavior:

```bash
cd mobile && npx expo start --web --port 8093
# then on the iPhone: http://100.79.10.40:8093  (add /design for the component gallery)
```

## Testing on a real iPhone (over tailnet)

iOS is first class, but finn can't run an iOS simulator, so iOS verification happens on
Jared's actual phone. Both finn and `iphone-12-pro` are on the tailnet, so this needs no
public tunnel and no shared wifi.

```bash
cd mobile
REACT_NATIVE_PACKAGER_HOSTNAME=100.79.10.40 npx expo start --port 8081
```

Then on the iPhone, in **Expo Go → Enter URL manually**:

```
exp://100.79.10.40:8081
```

`REACT_NATIVE_PACKAGER_HOSTNAME` is the important part: without it Metro advertises a LAN
address the phone can't reach, and the app fails with
`java.io.IOException: Failed to download remote update` (or the iOS equivalent). Confirm the
server is advertising the right host with:

```bash
curl -s -H "Expo-Platform: ios" -H "Accept: application/expo+json,application/json" \
  http://100.79.10.40:8081 | python3 -c "import json,sys; print(json.load(sys.stdin)['extra']['expoClient']['hostUri'])"
# -> 100.79.10.40:8081
```

Treat "verified on Android/web" as PARTIAL. Platform divergence to re-check on iOS: safe-area
insets (use `<Screen>`, never hardcode top padding), `KeyboardAvoidingView` behavior, fonts,
shadows vs elevation, and haptics.

## Android emulator (for UI screenshots)

```bash
export ANDROID_HOME="$HOME/Android/Sdk"
export PATH="$ANDROID_HOME/emulator:$ANDROID_HOME/platform-tools:$PATH"

# Use the `camplist` AVD. The pre-existing `test-device` AVD has 96MB RAM and won't run an app.
setsid sg kvm -c "$ANDROID_HOME/emulator/emulator -avd camplist -no-window -no-audio \
  -no-boot-anim -gpu swangle_indirect -no-snapshot -no-metrics > /tmp/emulator.log 2>&1" &

# then, once sys.boot_completed == 1:
adb reverse tcp:8081 tcp:8081        # REQUIRED, and lost on every emulator restart
adb shell input keyevent KEYCODE_WAKEUP   # else screencap returns pure black
adb exec-out screencap -p > shot.png
```

Gotchas that each cost real time:

- `jared` must be in the `kvm` group (`sudo gpasswd -a jared kvm`). Already done, but a
  process started before that change won't have it, hence the `sg kvm -c` wrapper.
- **`-gpu swiftshader_indirect` segfaults** React Native's Fabric renderer (SIGSEGV with no
  redbox, app silently returns to the Expo Go home screen). Use `swangle_indirect`.
- Restarting the emulator drops `adb reverse`, and the app then fails with
  `java.io.IOException: Failed to download remote update`. Re-run the reverse command.

## iOS builds need Xcode 26.4 or newer

`expo-modules-jsi` (SDK 57) uses `weak let`, which arrived in **Swift 6.3** — the compiler that
ships with **Xcode 26.4**. Anything older fails the build with fifteen copies of:

```
'weak' must be a mutable variable, because it may change at runtime
```

It reads like a bug in Expo and isn't. The pod's own `swift_version = '6.0'` is inaccurate
upstream, which is what makes the error misleading. Expo SDK 56+ requires Xcode 26.4+.

**Do not patch `weak let` → `weak var` in node_modules.** It compiles, the change is semantically
almost nothing, and the Expo maintainers still advise against it: it hides the real cause and has
to be re-applied on every upgrade forever. Update Xcode instead.

On Xcode 26.4+ and still failing? A stale cached xcframework:

```bash
rm -rf node_modules/expo-modules-jsi/apple/Products
```

See https://github.com/expo/expo/issues/46242

## Shipping a release: update or build

Production builds take over-the-air updates (EAS Update) on the `production` channel. Most fixes
ship that way, with no build and no TestFlight review:

```bash
cd mobile
npx eas-cli update --channel production --environment production --platform ios --message "…"
```

- **What an update can carry:** JavaScript, styles, images, and the phone's database schema
  (`lib/schema.ts` is JavaScript). A new synced table still needs the API and PowerSync deployed
  first, as for a build.
- **What needs a build:** a new or upgraded native library, an Expo SDK upgrade, or an app config
  change (icon, permissions, plugins). The runtime version is a fingerprint of all of that, so an
  update published after such a change reaches no existing build instead of crashing one.
- **When it arrives:** the app checks on launch and downloads in the background; the update runs
  from the next launch.
- **Server URLs** come from the EAS `production` environment (`eas env:list production`), for
  builds and updates alike. `eas.json`'s `production` profile names that environment rather than
  setting them itself, so an update can't be bundled pointing at the dev stack.
