// lib/db opens a database and a sync connection at import. Nothing here touches it — these are
// pure predicates from the same module.
jest.mock('./db', () => ({
  db: {},
  id: () => 'id',
  session: { auth: {}, useAuth: () => ({ isLoading: false }) },
  useLive: () => ({ isLoading: false }),
}));

import { isGuestUser } from './useSession';

describe('isGuestUser', () => {
  it('is true for a guest and false for a real account', () => {
    expect(isGuestUser({ isGuest: true })).toBe(true);
    expect(isGuestUser({ isGuest: false })).toBe(false);
  });

  it('is false when there is no session at all', () => {
    expect(isGuestUser(undefined)).toBe(false);
    expect(isGuestUser(null)).toBe(false);
  });

  // A user object carrying neither field is not evidence of a guest. Guessing the other way
  // would offer "sign in to keep your trips" to someone who already had.
  it('does not assume guest from an unfamiliar shape', () => {
    expect(isGuestUser({})).toBe(false);
  });
});
