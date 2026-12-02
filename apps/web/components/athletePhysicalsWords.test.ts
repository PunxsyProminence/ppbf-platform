import {
  CLEARED_OUTCOMES, EKG_WORDS, KIND_WORDS, OUTCOMES_BY_KIND, OUTCOME_WORDS, SIGNERS_BY_KIND, commissionReadingWords, isPhysical,
  isReading, rowStates, through, usabReadingWords, words, type Physical,
} from './athletePhysicalsWords';
import {
  CLEARED_OUTCOMES as SERVER_CLEARED,
  EKG_RESULTS,
  OUTCOMES_BY_KIND as SERVER_OUTCOMES,
  PHYSICAL_FORM_KINDS,
  SIGNERS_BY_KIND as SERVER_SIGNERS,
  physicalReading,
} from '@/src/server/pilot/athletePhysicals';

jest.mock('@/src/server/pilot/db', () => ({}));

/*
 * The physicals panel's tables and words, alone (P12, BB2-11): the tables are
 * the server's; a commission physical is recorded, expired or none, never
 * cleared; no USA Boxing record is "No physical on file"; a physical is
 * current through the day before expires_on; a history row's state comes
 * from voided, rescinded, expired, replaced, then current, in that order; a
 * row or reading this screen cannot draw whole is refused. Every expected
 * string is written out. The drawn panel is pinned in
 * AthletePhysicalsPanel.test.tsx.
 */

const TODAY = '2026-12-02';

test("the forms, signers, outcomes and clearances are the server's", () => {
  expect(KIND_WORDS.map(([kind]) => kind)).toEqual([...PHYSICAL_FORM_KINDS]);
  expect(SIGNERS_BY_KIND).toEqual(SERVER_SIGNERS);
  expect(OUTCOMES_BY_KIND).toEqual(SERVER_OUTCOMES);
  expect([...CLEARED_OUTCOMES]).toEqual([...SERVER_CLEARED]);
  expect(OUTCOME_WORDS.map(([o]) => o)).toEqual([...SERVER_OUTCOMES.usab_athlete, ...SERVER_OUTCOMES.usab_masters]);
});

test("the EKG results are the server's, in words", () => {
  expect(EKG_WORDS).toEqual([['passed', 'Passed'], ['failed', 'Failed']]);
  expect(EKG_WORDS.map(([result]) => result)).toEqual([...EKG_RESULTS]);
});

test('a commission physical is recorded, expired or none, never cleared, in words', () => {
  expect(commissionReadingWords({ status: 'recorded', exam_date: '2026-03-10', expires_on: '2027-03-10' }))
    .toBe('Physical dated Mar 10, 2026, current through Mar 9, 2027. No outcome: a commission physical records its date and signer.');
  expect(commissionReadingWords({ status: 'expired', exam_date: '2025-03-10', expires_on: '2026-03-10' }))
    .toBe('No current commission physical: the last one, dated Mar 10, 2025, was current through Mar 9, 2026.');
  expect(commissionReadingWords({ status: 'none', exam_date: null, expires_on: null })).toBe('No commission physical on file.');
  expect(usabReadingWords({ status: 'none', exam_date: null, outcome: null, expires_on: null, rescinded_on: null })).toBe('No physical on file');
});

describe('through: the last day a physical is current, the day before expires_on', () => {
  test.each([
    ['a plain day', '2027-03-10', 'Mar 9, 2027'],
    ['across a month end', '2026-05-01', 'Apr 30, 2026'],
    ['across a year end', '2027-01-01', 'Dec 31, 2026'],
    ['1 March in a common year', '2027-03-01', 'Feb 28, 2027'],
    ['1 March in a leap year', '2028-03-01', 'Feb 29, 2028'],
  ])('%s', (_why, expiresOn, said) => {
    expect(through(expiresOn)).toBe(said);
  });

  test('a value that is not a bare day passes to the calendar-day words unchanged', () => {
    expect(through('2027-03-10T00:00:00Z')).toBe('2027-03-10T00:00:00Z');
    expect(through('not a date')).toBe('not a date');
    expect(through(null)).toBe('');
  });
});

describe('usabReadingWords: each status', () => {
  const at = { exam_date: '2026-03-10', expires_on: '2027-03-10', rescinded_on: null };

  test('none is "No physical on file", never "not cleared"', () => {
    const said = usabReadingWords({ status: 'none', exam_date: null, outcome: null, expires_on: null, rescinded_on: null });
    expect(said).toBe('No physical on file');
    expect(said.toLowerCase()).not.toContain('not cleared');
  });

  test('cleared gives the outcome as printed and "current through"', () => {
    expect(usabReadingWords({ status: 'cleared', outcome: 'cleared_with_recommendation', ...at }))
      .toBe('Cleared, with a recommendation for further evaluation or treatment (physical dated Mar 10, 2026; current through Mar 9, 2027)');
    expect(usabReadingWords({ status: 'cleared', outcome: 'fit_to_box', ...at }))
      .toBe('Fit to box (physical dated Mar 10, 2026; current through Mar 9, 2027)');
  });

  test('not cleared gives the outcome as printed and no expiry', () => {
    const said = usabReadingWords({ status: 'not_cleared', outcome: 'not_cleared_until_evaluation', ...at });
    expect(said).toBe('Not cleared until further evaluation (physical dated Mar 10, 2026)');
    expect(said).not.toMatch(/current|expire/i);
    expect(usabReadingWords({ status: 'not_cleared', outcome: 'not_fit_to_box', ...at })).toBe('Not fit to box (physical dated Mar 10, 2026)');
  });

  test('expired says the last one and the day it was current through', () => {
    expect(usabReadingWords({ status: 'expired', outcome: 'cleared_without_restriction', exam_date: '2025-10-01', expires_on: '2026-10-01', rescinded_on: null }))
      .toBe('No current physical: the last one, dated Oct 1, 2025, was current through Sep 30, 2026');
  });

  test('rescinded says when, and never the clearance', () => {
    const said = usabReadingWords({ status: 'rescinded', outcome: 'cleared_without_restriction', ...at, rescinded_on: '2026-11-20' });
    expect(said).toBe('Clearance rescinded on Nov 20, 2026 (physical dated Mar 10, 2026)');
  });
});

describe('words', () => {
  test('a known key gives its words; an unknown key gives itself; none gives "not recorded"', () => {
    expect(words(OUTCOME_WORDS, 'fit_to_box')).toBe('Fit to box');
    expect(words(KIND_WORDS, 'commission_annual')).toBe('Commission annual physical');
    expect(words(EKG_WORDS, 'passed')).toBe('Passed');
    expect(words(KIND_WORDS, 'usab_junior')).toBe('usab_junior');
    expect(words(EKG_WORDS, null)).toBe('not recorded');
  });
});

function row(overrides: Partial<Physical> = {}): Physical {
  return {
    physical_id: 'p1', form_kind: 'usab_athlete', exam_date: '2026-03-10', signer_credential: 'NP', outcome: 'cleared_without_restriction',
    eye_exam_on: null, ekg_result: null, ekg_on: null, note: '', rescinded_on: null, voided_at: null, void_reason: null,
    expires_on: '2027-03-10', eye_exam_expires_on: null, ...overrides,
  };
}
const statesOf = (rows: Physical[], today = TODAY) => Object.fromEntries(rowStates(rows, today));

describe('rowStates', () => {
  test('current: before expires_on, not rescinded, voided or replaced', () => {
    expect(statesOf([row()])).toEqual({ p1: { state: 'Current through Mar 9, 2027', current: true } });
    expect(statesOf([row({ exam_date: '2025-12-03', expires_on: '2026-12-03' })]))
      .toEqual({ p1: { state: 'Current through Dec 2, 2026', current: true } });
  });

  test('expired on the anniversary itself, and after it', () => {
    expect(statesOf([row({ exam_date: '2025-12-02', expires_on: '2026-12-02' })]))
      .toEqual({ p1: { state: 'Expired: current through Dec 1, 2026', current: false } });
    expect(statesOf([row({ exam_date: '2025-10-01', expires_on: '2026-10-01' })]))
      .toEqual({ p1: { state: 'Expired: current through Sep 30, 2026', current: false } });
  });

  test('rescinded, ahead of expired', () => {
    expect(statesOf([row({ rescinded_on: '2026-11-20' })])).toEqual({ p1: { state: 'Rescinded on Nov 20, 2026', current: false } });
    expect(statesOf([row({ exam_date: '2025-10-01', expires_on: '2026-10-01', rescinded_on: '2026-01-05' })]))
      .toEqual({ p1: { state: 'Rescinded on Jan 5, 2026', current: false } });
  });

  test('voided, with and without a reason, ahead of every other state', () => {
    const voided = { voided_at: '2026-04-01T10:00:00.000000Z', rescinded_on: '2026-03-20', exam_date: '2025-10-01', expires_on: '2026-10-01' };
    expect(statesOf([row({ ...voided, void_reason: 'Typo' })]))
      .toEqual({ p1: { state: 'Entered in error: Typo. What was entered is kept below', current: false } });
    expect(statesOf([row({ ...voided, void_reason: null })]))
      .toEqual({ p1: { state: 'Entered in error. What was entered is kept below', current: false } });
    expect(statesOf([row({ ...voided, void_reason: '' })]))
      .toEqual({ p1: { state: 'Entered in error. What was entered is kept below', current: false } });
  });

  test('an older live row of the same kind is replaced by the newest, in either list order', () => {
    const newer = row({ physical_id: 'p2', exam_date: '2026-11-01', expires_on: '2027-11-01' });
    const older = row({ physical_id: 'p1' });
    const want = {
      p2: { state: 'Current through Oct 31, 2027', current: true },
      p1: { state: 'Replaced by the physical dated Nov 1, 2026', current: false },
    };
    expect(statesOf([newer, older])).toEqual(want);
    expect(statesOf([older, newer])).toEqual(want);
    expect([...rowStates([older, newer], TODAY).keys()]).toEqual(['p1', 'p2']);
  });

  test('on the same exam date, the first listed (the route lists the latest recorded first) replaces the other', () => {
    expect(statesOf([row({ physical_id: 'p1' }), row({ physical_id: 'p2' })])).toEqual({
      p1: { state: 'Current through Mar 9, 2027', current: true },
      p2: { state: 'Replaced by the physical dated Mar 10, 2026', current: false },
    });
  });

  test('a rescinded newest row still replaces an older live one', () => {
    expect(statesOf([row({ physical_id: 'p2', exam_date: '2026-11-01', expires_on: '2027-11-01', rescinded_on: '2026-11-20' }), row()]))
      .toEqual({
        p2: { state: 'Rescinded on Nov 20, 2026', current: false },
        p1: { state: 'Replaced by the physical dated Nov 1, 2026', current: false },
      });
  });

  test('a voided newer row does not replace an older live one', () => {
    expect(statesOf([row({ physical_id: 'p2', exam_date: '2026-11-01', expires_on: '2027-11-01', voided_at: '2026-11-02T10:00:00.000000Z' }), row()]))
      .toEqual({
        p2: { state: 'Entered in error. What was entered is kept below', current: false },
        p1: { state: 'Current through Mar 9, 2027', current: true },
      });
  });

  test("another kind's newer row does not replace", () => {
    expect(statesOf([
      row({ physical_id: 'p2', form_kind: 'usab_masters', signer_credential: 'MD', outcome: 'fit_to_box', exam_date: '2026-11-01', expires_on: '2027-11-01' }),
      row({ physical_id: 'p3', form_kind: 'commission_annual', outcome: null, exam_date: '2026-10-01', expires_on: '2027-10-01' }),
      row(),
    ])).toEqual({
      p2: { state: 'Current through Oct 31, 2027', current: true },
      p3: { state: 'Current through Sep 30, 2027', current: true },
      p1: { state: 'Current through Mar 9, 2027', current: true },
    });
  });

  test('current is true only on "Current through"', () => {
    const states = [...rowStates([
      row({ physical_id: 'a', exam_date: '2026-11-01', expires_on: '2027-11-01' }),
      row({ physical_id: 'b' }),
      row({ physical_id: 'c', exam_date: '2025-10-01', expires_on: '2026-10-01' }),
      row({ physical_id: 'd', form_kind: 'commission_annual', outcome: null, rescinded_on: '2026-11-20' }),
      row({ physical_id: 'e', form_kind: 'usab_masters', voided_at: '2026-04-01T10:00:00.000000Z' }),
    ], TODAY).values()];
    expect(states.map((s) => s.current)).toEqual([true, false, false, false, false]);
    states.forEach((s) => expect(s.current).toBe(s.state.startsWith('Current through')));
  });
});

describe('isPhysical: a row this screen cannot draw whole is refused', () => {
  const STRINGS = ['physical_id', 'exam_date', 'signer_credential', 'note', 'expires_on'] as const;
  const NULLABLE = ['outcome', 'eye_exam_on', 'ekg_result', 'ekg_on', 'rescinded_on', 'voided_at', 'void_reason', 'eye_exam_expires_on'] as const;
  const without = (key: string) => Object.fromEntries(Object.entries(row()).filter(([k]) => k !== key));

  test('a whole row is accepted, with its nullable fields null or text, and extra fields allowed', () => {
    expect(isPhysical(row())).toBe(true);
    expect(isPhysical({ ...row(), ...Object.fromEntries(NULLABLE.map((k) => [k, '2026-01-01'])) })).toBe(true);
    expect(isPhysical({ ...row(), recorded_at: '2026-03-10T15:00:00.000000Z' })).toBe(true);
    for (const kind of PHYSICAL_FORM_KINDS) expect(isPhysical(row({ form_kind: kind }))).toBe(true);
  });

  test('not an object is refused', () => {
    for (const value of [null, undefined, 'p1', 1, true]) expect(isPhysical(value)).toBe(false);
  });

  test.each(STRINGS)('%s wrong-typed or missing is refused', (key) => {
    expect(isPhysical({ ...row(), [key]: 1 })).toBe(false);
    expect(isPhysical({ ...row(), [key]: null })).toBe(false);
    expect(isPhysical(without(key))).toBe(false);
  });

  test.each(NULLABLE)('%s wrong-typed or missing is refused', (key) => {
    expect(isPhysical({ ...row(), [key]: 1 })).toBe(false);
    expect(isPhysical({ ...row(), [key]: false })).toBe(false);
    expect(isPhysical(without(key))).toBe(false);
  });

  test('an unknown, wrong-typed or missing form_kind is refused', () => {
    expect(isPhysical({ ...row(), form_kind: 'usab_junior' })).toBe(false);
    expect(isPhysical({ ...row(), form_kind: 1 })).toBe(false);
    expect(isPhysical(without('form_kind'))).toBe(false);
  });
});

describe('isReading: a reading this screen cannot draw whole is refused', () => {
  type Part = Record<string, unknown>;
  const reading = (): Record<string, Part> => ({
    usab_athlete: { status: 'cleared', exam_date: '2026-03-10', outcome: 'cleared_without_restriction', expires_on: '2027-03-10', rescinded_on: null },
    usab_masters: { status: 'none', exam_date: null, outcome: null, expires_on: null, rescinded_on: null, eye_exam_on: null,
      eye_exam_expires_on: null, eye_exam_current: false, ekg_result: null, ekg_on: null },
    commission_annual: { status: 'recorded', exam_date: '2026-03-10', expires_on: '2027-03-10' },
  });
  const changed = (part: string, key: string, value: unknown) => {
    const r = reading();
    r[part] = { ...r[part], [key]: value };
    return r;
  };
  const dropped = (part: string, key: string) => {
    const r = reading();
    r[part] = Object.fromEntries(Object.entries(r[part]).filter(([k]) => k !== key));
    return r;
  };

  test("a whole reading is accepted, the server's own included", () => {
    expect(isReading(reading())).toBe(true);
    expect(isReading(changed('usab_masters', 'eye_exam_current', true))).toBe(true);
    expect(isReading(physicalReading([], TODAY))).toBe(true);
    for (const status of ['none', 'expired', 'rescinded', 'cleared', 'not_cleared']) {
      expect(isReading(changed('usab_athlete', 'status', status))).toBe(true);
      expect(isReading(changed('usab_masters', 'status', status))).toBe(true);
    }
    for (const status of ['recorded', 'expired', 'none']) expect(isReading(changed('commission_annual', 'status', status))).toBe(true);
  });

  test('not an object, or a missing part, is refused', () => {
    for (const value of [null, undefined, 'reading', 1]) expect(isReading(value)).toBe(false);
    for (const part of ['usab_athlete', 'usab_masters', 'commission_annual']) {
      const r: Record<string, unknown> = reading();
      delete r[part];
      expect(isReading(r)).toBe(false);
      expect(isReading({ ...reading(), [part]: null })).toBe(false);
    }
  });

  test.each(['usab_athlete', 'usab_masters'])('%s: a bad status, or a wrong-typed or missing field, is refused', (part) => {
    expect(isReading(changed(part, 'status', 'recorded'))).toBe(false);
    expect(isReading(changed(part, 'status', 'fit'))).toBe(false);
    expect(isReading(dropped(part, 'status'))).toBe(false);
    for (const key of ['exam_date', 'outcome', 'expires_on', 'rescinded_on']) {
      expect(isReading(changed(part, key, 1))).toBe(false);
      expect(isReading(dropped(part, key))).toBe(false);
    }
  });

  test('usab_masters: a wrong-typed or missing eye exam or EKG field, or a non-boolean eye_exam_current, is refused', () => {
    for (const key of ['eye_exam_on', 'eye_exam_expires_on', 'ekg_result', 'ekg_on']) {
      expect(isReading(changed('usab_masters', key, 1))).toBe(false);
      expect(isReading(dropped('usab_masters', key))).toBe(false);
    }
    for (const value of ['true', 1, null]) expect(isReading(changed('usab_masters', 'eye_exam_current', value))).toBe(false);
    expect(isReading(dropped('usab_masters', 'eye_exam_current'))).toBe(false);
  });

  test('commission_annual: a bad status (never cleared), or a wrong-typed or missing date, is refused', () => {
    for (const status of ['cleared', 'not_cleared', 'rescinded']) expect(isReading(changed('commission_annual', 'status', status))).toBe(false);
    expect(isReading(dropped('commission_annual', 'status'))).toBe(false);
    for (const key of ['exam_date', 'expires_on']) {
      expect(isReading(changed('commission_annual', key, 1))).toBe(false);
      expect(isReading(dropped('commission_annual', key))).toBe(false);
    }
  });
});
