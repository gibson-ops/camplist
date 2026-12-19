import type { AbstractPowerSyncDatabase, PowerSyncBackendConnector } from '@powersync/react-native';
import { createSession } from './session';

// The phone's storage, network and sync modules are native; only the session logic runs here.
jest.mock('@react-native-async-storage/async-storage', () => ({}));
jest.mock('@powersync/react-native', () => ({ SyncStreamConnectionMethod: {} }));
jest.mock('@react-native-community/netinfo', () => ({ addEventListener: jest.fn() }));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () =>
    JSON.stringify({ token: 't', user: { id: 'u1', isGuest: true } }),
  ),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

/** A PowerSync stand-in that hands back the connector the session connects with. */
function fakePowerSync() {
  let connector: PowerSyncBackendConnector | undefined;
  const powersync = {
    connect: jest.fn(async (c: PowerSyncBackendConnector) => {
      connector = c;
    }),
    registerListener: jest.fn(),
    currentStatus: {},
    getNextCrudTransaction: async () => ({
      crud: [{ op: 'PATCH', table: 'items', id: 'i1', opData: { state: 'packed' } }],
      complete: jest.fn(),
    }),
  };
  return { powersync, connector: () => connector! };
}

describe('uploading queued writes', () => {
  afterEach(() => jest.useRealTimers());

  // A request that never answers once held PowerSync's upload lock for good, and every
  // reconnect after it stalled with offline edits unsent. A failed upload is retried; a hung
  // one is not, so it has to fail.
  it('gives up on a request that never answers, so the SDK retries it', async () => {
    jest.useFakeTimers();
    const { powersync, connector } = fakePowerSync();
    global.fetch = jest.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    ) as typeof fetch;
    createSession(powersync as unknown as AbstractPowerSyncDatabase, { api: 'a', sync: 's' });
    await jest.advanceTimersByTimeAsync(0); // let the stored session restore and connect

    const upload = connector().uploadData(powersync as unknown as AbstractPowerSyncDatabase);
    const outcome = expect(upload).rejects.toThrow('aborted');
    await jest.advanceTimersByTimeAsync(15_000);
    await outcome;
  });
});
