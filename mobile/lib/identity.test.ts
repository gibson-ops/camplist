import { accountInitials, accountLabel, initialsOf, listTitle, ownName } from './identity';

describe('initialsOf', () => {
  it('takes the first letter of the first and last words', () => {
    expect(initialsOf('Jared Gibson')).toBe('JG');
  });

  /** A four-letter monogram stops being readable well before it stops being accurate. */
  it('never returns more than two letters, however many names there are', () => {
    expect(initialsOf('Mary Anne van der Berg')).toBe('MB');
  });

  it('handles a single name', () => {
    expect(initialsOf('Walker')).toBe('W');
  });

  it('is not confused by extra whitespace', () => {
    expect(initialsOf('  Jared   Gibson  ')).toBe('JG');
  });

  it('uppercases whatever it finds', () => {
    expect(initialsOf('jared gibson')).toBe('JG');
  });

  /**
   * The generic glyph is the honest answer for anything that would produce a meaningless mark —
   * and it's also the one that keeps saying the account isn't finished.
   */
  it('gives up rather than showing a meaningless mark', () => {
    expect(initialsOf('')).toBeUndefined();
    expect(initialsOf('   ')).toBeUndefined();
    expect(initialsOf(undefined)).toBeUndefined();
    expect(initialsOf(null)).toBeUndefined();
    expect(initialsOf('🏕️')).toBeUndefined();
  });

  it('skips punctuation to find a real letter', () => {
    expect(initialsOf('"Bear" Gibson')).toBe('BG');
    expect(initialsOf('🏕️ Camp Crew')).toBe('CC');
  });

  it('reads names that are not written in Latin script', () => {
    expect(initialsOf('Ана Петрова')).toBe('АП');
  });
});

describe('accountInitials', () => {
  /**
   * "Me" is the self label on a PERSON row — the "mine" in "my list" — and is bootstrapped onto
   * every profile. Deriving an avatar from it stamps a confident "M" on every account in
   * existence, which looks like an identity and carries none.
   */
  it('ignores the placeholder name and uses the email instead', () => {
    expect(accountInitials({ name: 'Me', email: 'jared@gibson.run', isGuest: false })).toBe('J');
  });

  it('uses a real name once there is one', () => {
    expect(accountInitials({ name: 'Jared Gibson', email: 'j@x.com', isGuest: false })).toBe('JG');
  });

  /** The letter after the @ belongs to the mail provider, not the person. */
  it('reads the local part only', () => {
    expect(accountInitials({ email: 'walker@example.com', isGuest: false })).toBe('W');
  });

  it('treats dots and underscores in an address as name separators', () => {
    expect(accountInitials({ email: 'jared.gibson@x.com', isGuest: false })).toBe('JG');
    expect(accountInitials({ email: 'jared_gibson@x.com', isGuest: false })).toBe('JG');
    // The server's stand-in name is the email itself; it reads like one.
    expect(
      accountInitials({ name: 'jared.gibson@x.com', email: 'jared.gibson@x.com', isGuest: false }),
    ).toBe('JG');
  });

  /** No account yet, so no mark — the empty outline is what says so. */
  it('gives a guest nothing, however much it knows about them', () => {
    expect(
      accountInitials({ name: 'Jared Gibson', email: 'j@x.com', isGuest: true }),
    ).toBeUndefined();
  });

  it('gives up when there is neither a real name nor an email', () => {
    expect(accountInitials({ name: 'Me', isGuest: false })).toBeUndefined();
    expect(accountInitials({ isGuest: false })).toBeUndefined();
  });
});

describe('accountLabel', () => {
  /**
   * The profile name is "Me" until somebody changes it, and "Me" doesn't say WHICH account you
   * are signed into — the only question this line exists to answer.
   */
  it('prefers the email, because the name is usually still Me', () => {
    expect(accountLabel({ email: 'a@b.com', name: 'Me', isGuest: false })).toBe('a@b.com');
  });

  it('says plainly when there is no account yet', () => {
    expect(accountLabel({ name: 'Me', isGuest: true })).toBe('Not signed in');
  });

  it('falls back to the name for a signed-in account with no email on the profile', () => {
    expect(accountLabel({ name: 'Jared', isGuest: false })).toBe('Jared');
  });

  it('never renders an empty line', () => {
    expect(accountLabel({ name: '   ', isGuest: false })).toBe('Signed in');
  });
});

describe('ownName', () => {
  /** Your email on your own screen reads like an email field; others need it to tell you apart. */
  it('shows your own stand-in name as "Me" and leaves everyone else alone', () => {
    expect(ownName('sam@example.com', true)).toBe('Me');
    expect(ownName('Me', true)).toBe('Me');
    expect(ownName('Sam', true)).toBe('Sam');
    expect(ownName('alex@example.com', false)).toBe('alex@example.com');
  });
});

describe('listTitle', () => {
  const sam = { id: 'p-sam', name: 'Sam' };

  it('reads a stand-in title as the owner’s current name', () => {
    expect(listTitle({ name: 'sam@example.com', owner: sam }, 'p-other')).toBe('Sam');
    expect(listTitle({ name: 'sam@example.com', owner: sam }, 'p-sam')).toBe('Sam');
  });

  it('keeps a title someone chose, and a shared list’s name', () => {
    expect(listTitle({ name: 'Camera bag', owner: sam }, 'p-sam')).toBe('Camera bag');
    expect(listTitle({ name: 'Shared', owner: null }, 'p-sam')).toBe('Shared');
  });

  it('shows your own list as "Me" until you pick a name', () => {
    const unnamed = { id: 'p-sam', name: 'sam@example.com' };
    expect(listTitle({ name: 'sam@example.com', owner: unnamed }, 'p-sam')).toBe('Me');
  });
});
