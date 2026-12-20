/**
 * Sign-in and the sync connection.
 *
 * - Auth: Better Auth on the API. A guest (anonymous) account on first launch, upgraded by an
 *   emailed code later. The session token lives on the device; PowerSync gets short-lived JWTs.
 * - Sync: PowerSync downloads what this user may see into SQLite, and the connector uploads
 *   local writes to the API, which checks permissions and writes Postgres. Offline writes wait
 *   in PowerSync's queue.
 */
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import * as SecureStore from 'expo-secure-store';
import {
  SyncStreamConnectionMethod,
  type AbstractPowerSyncDatabase,
  type PowerSyncBackendConnector,
  type SyncStatus,
} from '@powersync/react-native';

export type User = { id: string; email?: string; isGuest: boolean };
type AuthState = { isLoading: boolean; user?: User; error?: Error };
type Session = { token: string; user: User };

/**
 * `authenticated` only once connected AND the first full sync has landed, because that's when
 * an empty answer really means "nothing there". The household bootstrap gates on it.
 */
export type ConnectionStatus = 'connecting' | 'authenticated' | 'closed';

const SESSION_KEY = 'camplist.session';
const REQUEST_TIMEOUT_MS = 15_000;

/** SecureStore on the phone; the browser has no keychain, so web keeps it in local storage. */
const storage =
  Platform.OS === 'web'
    ? { get: AsyncStorage.getItem, set: AsyncStorage.setItem, remove: AsyncStorage.removeItem }
    : {
        get: SecureStore.getItemAsync,
        set: SecureStore.setItemAsync,
        remove: SecureStore.deleteItemAsync,
      };

/**
 * Builds the session for one PowerSync database, and restores a stored session at once.
 *
 * @param powersync an un-connected PowerSync database
 * @param urls the API (auth + uploads) and the PowerSync service
 */
export function createSession(
  powersync: AbstractPowerSyncDatabase,
  urls: { api: string; sync: string },
) {
  // Auth state, as a tiny external store so `useAuth` re-renders every subscriber.
  let auth: AuthState = { isLoading: true };
  let session: Session | undefined;
  const authListeners = new Set<() => void>();
  const setAuth = (next: AuthState) => {
    auth = next;
    authListeners.forEach((l) => l());
  };

  /**
   * Calls the API, giving up after `REQUEST_TIMEOUT_MS`.
   *
   * The timeout matters for sync: Android's HTTP client has none by default, so a request sent
   * just as the network comes back can wait forever. An upload waiting forever holds PowerSync's
   * upload lock, and every later reconnect then stalls behind it with offline edits unsent.
   */
  async function api<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
    const { token, ...rest } = init;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(`${urls.api}${path}`, {
        ...rest,
        signal: abort.signal,
        // Bearer tokens only. The phone keeps a cookie jar, and Better Auth refuses (403) a request
        // that carries a leftover session cookie but no Origin, as a guest sign-in after sign-out did.
        credentials: 'omit',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...rest.headers,
        },
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        // The API words its `error` for people, so that's the message when there is one.
        let message = `${path} failed (${res.status}) ${body}`;
        try {
          message = (JSON.parse(body) as { error?: string }).error ?? message;
        } catch {}
        throw Object.assign(new Error(message), { status: res.status });
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  const connector: PowerSyncBackendConnector = {
    async fetchCredentials() {
      if (!session) return null;
      // Throwing (rather than returning null) makes the SDK retry: we're probably offline.
      const { token } = await api<{ token: string }>('/auth/token', { token: session.token });
      return { endpoint: urls.sync, token };
    },
    /**
     * Sends the oldest queued transaction to the API, then marks it done.
     * A throw leaves it queued and the SDK retries — that's how offline writes land later.
     */
    async uploadData(database) {
      const transaction = await database.getNextCrudTransaction();
      if (!transaction || !session) return;
      const ops = transaction.crud.map((entry) => ({
        op: entry.op,
        type: entry.table,
        id: entry.id,
        data: entry.opData,
      }));
      const { rejected } = await api<{ rejected?: { id: string; reason: string }[] }>('/upload', {
        method: 'POST',
        token: session.token,
        body: JSON.stringify({ ops }),
      });
      if (rejected?.length) console.warn('[sync] the server rejected some writes', rejected);
      await transaction.complete();
    },
  };

  /**
   * Keeps the sync connection in step with the phone's network.
   *
   * A WebSocket on a vanished network stays "connected" until a keepalive times out, and the
   * SDK then waits that dead socket out before reconnecting. Following the OS's network state
   * makes both transitions immediate. Queued writes survive a disconnect.
   */
  let online = true;
  NetInfo.addEventListener((state) => {
    const next = state.isConnected !== false && state.isInternetReachable !== false;
    if (next === online) return;
    online = next;
    if (!session) return;
    if (online) void connect();
    else void powersync.disconnect();
  });

  const connect = () =>
    powersync.connect(connector, { connectionMethod: SyncStreamConnectionMethod.WEB_SOCKET });

  async function startSession(next: Session) {
    session = next;
    await storage.set(SESSION_KEY, JSON.stringify(next));
    setAuth({ isLoading: false, user: next.user });
    if (online) await connect();
  }

  /** Waits briefly for queued writes to reach the server, so nothing is stranded by a sign-in. */
  async function flushUploads(timeoutMs = 5000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if ((await powersync.getUploadQueueStats()).count === 0) return;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  /** Restores the stored session on launch. Works offline: the token and user are on the phone. */
  void (async () => {
    try {
      const stored = await storage.get(SESSION_KEY);
      if (!stored) return setAuth({ isLoading: false });
      session = JSON.parse(stored) as Session;
      setAuth({ isLoading: false, user: session.user });
      if (online) await connect();
      // A session the server no longer knows (expired, or the database was reset) starts over.
      api('/me', { token: session.token }).catch(async (err: { status?: number }) => {
        if (err.status === 401) await authApi.signOut();
      });
    } catch (error) {
      setAuth({ isLoading: false, error: error as Error });
    }
  })();

  const authApi = {
    /** A guest account: no email, a real user id, data syncing from the first tap. */
    async signInAsGuest() {
      const res = await fetch(`${urls.api}/api/auth/sign-in/anonymous`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        credentials: 'omit', // see api()
      });
      // The bearer plugin hands the session token back in this header.
      const token = res.headers.get('set-auth-token');
      if (!res.ok || !token) throw new Error(`Guest sign-in failed (${res.status})`);
      const me = await api<{ id: string }>('/me', { token });
      await startSession({ token, user: { id: me.id, isGuest: true } });
    },

    sendMagicCode({ email }: { email: string }) {
      return api<{ ok: boolean }>('/auth/send-code', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
    },

    /**
     * Signs in with an emailed code.
     *
     * Steps: let the guest's queued writes reach the server; exchange the code (the server
     * carries the guest's profile over when the email is new); clear the local database, since
     * what this device may see is about to change; then sync as the new identity.
     *
     * @returns `created`: true when the guest's data came along whole (nothing left to merge)
     */
    async signInWithMagicCode({ email, code }: { email: string; code: string }) {
      await flushUploads();
      const result = await api<{
        token: string;
        user: { id: string; email: string };
        created: boolean;
      }>('/auth/verify-code', {
        method: 'POST',
        token: session?.token,
        body: JSON.stringify({ email, code }),
      });
      await powersync.disconnectAndClear();
      await startSession({ token: result.token, user: { ...result.user, isGuest: false } });
      return { created: result.created };
    },

    async signOut() {
      session = undefined;
      await powersync.disconnectAndClear();
      await storage.remove(SESSION_KEY);
      setAuth({ isLoading: false });
    },
  };

  // Sync status, for `useConnectionStatus` and for holding queries until the first sync lands.
  const statusListeners = new Set<() => void>();
  powersync.registerListener({ statusChanged: () => statusListeners.forEach((l) => l()) });
  const subscribeStatus = (l: () => void) => {
    statusListeners.add(l);
    return () => statusListeners.delete(l);
  };
  const hasSynced = () => powersync.currentStatus.hasSynced === true;
  const connectionStatus = () => statusOf(powersync.currentStatus);

  return {
    auth: authApi,

    useAuth(): AuthState {
      return useSyncExternalStore(
        (l) => {
          authListeners.add(l);
          return () => authListeners.delete(l);
        },
        () => auth,
        () => auth,
      );
    },

    /** Whether this device has completed a first full sync. */
    useSynced(): boolean {
      return useSyncExternalStore(subscribeStatus, hasSynced, hasSynced);
    },

    useConnectionStatus(): ConnectionStatus {
      return useSyncExternalStore(subscribeStatus, connectionStatus, connectionStatus);
    },

    /**
     * Invites someone to be one of the household's people. The API emails them; they join by
     * signing in with that address. Needs the network, unlike every write that goes through `db`.
     */
    invite(personId: string, email: string) {
      if (!session) return Promise.reject(new Error('Not signed in'));
      return api<{ ok: true }>('/invitations', {
        method: 'POST',
        token: session.token,
        body: JSON.stringify({ personId, email: email.trim().toLowerCase() }),
      });
    },
  };
}

function statusOf(status: SyncStatus): ConnectionStatus {
  if (status.connected && status.hasSynced) return 'authenticated';
  return status.connecting ? 'connecting' : 'closed';
}
