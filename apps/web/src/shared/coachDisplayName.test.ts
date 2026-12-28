import { bareTypedStaffName, coachDisplayNameFor, deriveCoachDisplayName, numberSameNames, staffDisplayNameFor } from './coachDisplayName';

describe('a stored value that is an identifier is not a name (OD-2026-10-06-025)', () => {
  test('an email address falls back to the login, then to the floor', () => {
    expect(coachDisplayNameFor('jo@ppbf.org', 'dave.r@ppbf.org')).toBe('Coach Dave R');
    expect(coachDisplayNameFor('Coach jo@ppbf.org', null)).toBe('Your coach');
    expect(staffDisplayNameFor('jo@ppbf.org', 'ppbf@ppbf.org')).toBeNull();
  });

  test("the person's own account id falls back too, in any case", () => {
    expect(coachDisplayNameFor('Acct-7f3', 'dave.r@ppbf.org', 'acct-7f3')).toBe('Coach Dave R');
    expect(coachDisplayNameFor('Jordan', null, 'acct-7f3')).toBe('Coach Jordan');
  });
});

describe('numberSameNames: no two labels read the same', () => {
  test('only shared names are numbered, with the date when there is one', () => {
    expect(numberSameNames([{ name: 'Sam', added: 'Jan 1' }, { name: 'Jo', added: 'Jan 2' }, { name: 'Sam', added: null }]))
      .toEqual(['Sam (1 of 2, added Jan 1)', 'Jo', 'Sam (2 of 2)']);
  });

  test('a typed name that reads like a numbered label is told apart from it', () => {
    const labels = numberSameNames([
      { name: 'Sam', added: 'Jan 1' },
      { name: 'Sam', added: 'Jan 2' },
      { name: 'Sam (1 of 2, added Jan 1)', added: 'Jan 3' },
    ]);
    expect(new Set(labels).size).toBe(3);
  });
});

describe('a "+tag" in the login is not part of the name (UI walk U-06)', () => {
  test('it is dropped, with everything after it', () => {
    expect(deriveCoachDisplayName('dave.r+testing@ppbf.org')).toBe('Coach Dave R');
    expect(staffDisplayNameFor(null, 'pat+a+b.c@ppbf.org')).toBe('Pat');
  });

  test('a role word with a tag still names nobody', () => {
    expect(deriveCoachDisplayName('admin+coachtest@ppbf.org')).toBe('Your coach');
    expect(staffDisplayNameFor(null, 'coach+jordan@ppbf.org')).toBeNull();
  });
});

describe('coachDisplayNameFor: the name the gym typed comes first (Q1 part B)', () => {
  test('a typed name is titled once', () => {
    expect(coachDisplayNameFor('Jordan Smith', 'coach@ppbf.org')).toBe('Coach Jordan Smith');
  });

  test('a typed name that already carries the title is not titled twice', () => {
    expect(coachDisplayNameFor('Coach Jordan', 'coach@ppbf.org')).toBe('Coach Jordan');
    expect(coachDisplayNameFor('coach  coach Jordan', null)).toBe('Coach Jordan');
  });

  test('a typed name that is only the title, or blank, falls back to the login', () => {
    expect(coachDisplayNameFor('Coach', 'dave.r@ppbf.org')).toBe('Coach Dave R');
    expect(coachDisplayNameFor('   ', 'dave.r@ppbf.org')).toBe('Coach Dave R');
    expect(coachDisplayNameFor(null, 'coach@ppbf.org')).toBe('Your coach');
  });

  test('a name starting with "Coach" as part of a word is kept whole', () => {
    expect(coachDisplayNameFor('Coachman Lee', null)).toBe('Coach Coachman Lee');
  });
});

describe('staffDisplayNameFor', () => {
  test('a typed name is used as typed, with no title', () => {
    expect(staffDisplayNameFor('Jordan Smith', 'ppbf@ppbf.org')).toBe('Jordan Smith');
  });

  test('no typed name falls back to the login, and to null when neither names them', () => {
    expect(staffDisplayNameFor(null, 'pat.office@ppbf.org')).toBe('Pat Office');
    expect(staffDisplayNameFor('', 'ppbf@ppbf.org')).toBeNull();
  });
});

describe('bareTypedStaffName: a title typed into the name comes off once, so no screen says it twice', () => {
  test.each([
    ['Admin Pat', 'Pat'],
    ['Admin: Pat Office', 'Pat Office'],
    ['Coach-Jordan', 'Jordan'],
    ['coach  admin Jordan', 'Jordan'],
    ['Coachman Lee', 'Coachman Lee'],
    ["Coach's Corner Kim", "Coach's Corner Kim"],
  ])('%s -> %s', (typed, bare) => {
    expect(bareTypedStaffName(typed)).toBe(bare);
  });

  test('a name of only titles and role words names nobody, as with a login', () => {
    for (const typed of ['Coach', 'Admin', 'Staff', 'Coach Admin', 'Ppbf', '  ', null, undefined]) {
      expect(bareTypedStaffName(typed)).toBeNull();
    }
    expect(coachDisplayNameFor('Admin', 'ppbf@ppbf.org')).toBe('Your coach');
    expect(staffDisplayNameFor('Staff', 'pat.office@ppbf.org')).toBe('Pat Office');
  });

  test('a coach typed as "Admin Pat" is Coach Pat, never Coach Admin Pat', () => {
    expect(coachDisplayNameFor('Admin Pat', null)).toBe('Coach Pat');
    expect(staffDisplayNameFor('Coach Jordan', null)).toBe('Jordan');
  });
});
