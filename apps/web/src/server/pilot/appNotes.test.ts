// sparringNotes (Backbone P14; lane BB-2, PR BB2-12): which notes show on a
// coach Sparring Exposure save, and which could not be checked. Unknown is
// never none: an input that cannot be read, or is on file as unknown where the
// answer turns on it, makes the note unchecked, never silent.

import type { PhysicalReadingRow } from './athletePhysicals';
import { ALSO_NOT_COVERED, type MembershipFacts, type SparringNoteFacts, sparringNotes } from './appNotes';

const DAY = '2026-06-15';
const plusYears = (day: string, years: number) => `${Number(day.slice(0, 4)) + years}${day.slice(4)}`;
/** A date of birth that makes the member `years` old on DAY (birthday on DAY). */
const bornYearsAgo = (years: number) => plusYears(DAY, -years);

let next = 0;
function physical(form_kind: PhysicalReadingRow['form_kind'], exam_date: string, fields: Partial<PhysicalReadingRow> = {}): PhysicalReadingRow {
  next += 1;
  return {
    physical_id: `p-${String(next).padStart(4, '0')}`, form_kind, exam_date,
    outcome: form_kind === 'usab_masters' ? 'fit_to_box' : form_kind === 'usab_athlete' ? 'cleared_without_restriction' : null,
    rescinded_on: null, recorded_at: `2026-01-01T00:00:00.${String(next).padStart(6, '0')}Z`, voided_at: null,
    expires_on: plusYears(exam_date, 1), eye_exam_on: null, eye_exam_expires_on: null, ekg_result: null, ekg_on: null,
    ...fields,
  };
}

const ACTIVE: MembershipFacts = {
  membership_type: 'athlete', also_masters: false, usab_status: 'active', usab_expires_on: '2026-12-31', competed_as_professional: 'no',
};
const CURRENT_ATHLETE = [physical('usab_athlete', '2026-01-10')];

function facts(fields: Partial<SparringNoteFacts> = {}): SparringNoteFacts {
  return {
    day: DAY, athleteId: 'ath-1', dob: bornYearsAgo(16), membership: ACTIVE, physicals: CURRENT_ATHLETE,
    partner: { athleteId: 'ath-2', membership: ACTIVE }, ...fields,
  };
}
const keys = (input: SparringNoteFacts) => sparringNotes(input).notes.map((note) => note.key);
const note = (input: SparringNoteFacts, key: string) => sparringNotes(input).notes.find((n) => n.key === key);
const unchecked = (input: SparringNoteFacts) => sparringNotes(input).unchecked.map(({ key, reason }) => `${key}:${reason}`);

test('a 16-year-old active member with a current physical, paired with an active member: no note, nothing unchecked', () => {
  expect(sparringNotes(facts())).toEqual({ notes: [], unchecked: [] });
});

describe('under_8_contact', () => {
  test('under 8 on the sparring day shows, with the reason line and its sources; the 8th birthday does not', () => {
    const shown = note(facts({ dob: bornYearsAgo(8).replace(/-15$/, '-16') }), 'under_8_contact');
    expect(shown).toMatchObject({ athlete_id: 'ath-1', text: 'Member is under 8; USA Boxing athlete membership starts at 8.' });
    expect(shown?.lines).toEqual([{
      text: 'USA Boxing minimum age 8 for membership and Prep competition.',
      sources: ['USA Boxing Rule Book, effective 1 Jan 2026, Rule 7.1(7)a', 'USA Boxing membership page, read 2026-12-02'],
    }]);
    expect(keys(facts({ dob: bornYearsAgo(8) }))).not.toContain('under_8_contact');
  });

  test('a date of birth that cannot be read: every note that needs the age is unchecked, never silent', () => {
    expect(unchecked(facts({ dob: 'unreadable' }))).toEqual(
      ['under_8_contact:could_not_read', 'no_current_physical:could_not_read', 'masters_check:could_not_read'],
    );
  });
});

describe('no_current_physical', () => {
  test('none on file, or expired by the sparring day, shows; a physical examined after the day does not count', () => {
    expect(keys(facts({ physicals: [] }))).toEqual(['no_current_physical']);
    expect(keys(facts({ physicals: [physical('usab_athlete', '2025-06-15')] }))).toEqual(['no_current_physical']);
    expect(keys(facts({ physicals: [physical('usab_athlete', '2025-06-16')] }))).toEqual([]);
    expect(keys(facts({ physicals: [physical('usab_athlete', '2026-06-16')] }))).toEqual(['no_current_physical']);
    expect(keys(facts({ day: '2026-06-20', physicals: [physical('usab_athlete', '2026-06-16')] }))).toEqual([]);
  });

  test('a Commission physical never counts; 40 or younger, either USA Boxing form does', () => {
    expect(keys(facts({ physicals: [physical('commission_annual', '2026-01-10')] }))).toEqual(['no_current_physical']);
    expect(keys(facts({ dob: bornYearsAgo(38), physicals: [physical('usab_masters', '2026-01-10')] }))).toEqual([]);
  });

  test('41 or older needs the Masters form (Rule 5.1(1)a): a current athlete physical alone shows the note', () => {
    const shown = note(facts({ dob: bornYearsAgo(41), membership: { ...ACTIVE, membership_type: 'masters', also_masters: null } }), 'no_current_physical');
    expect(shown?.lines.map((l) => l.text)).toEqual([
      'Looked for: a USA Boxing Masters physical (members 41 or older use the Masters form).',
      '12 months from the exam date (the Medical Handbook\'s "annually according to the date" reading).',
    ]);
  });

  test('a current physical on file as not cleared, or rescinded, is still a physical on file: this note does not fire on it', () => {
    expect(keys(facts({ physicals: [physical('usab_athlete', '2026-01-10', { outcome: 'not_cleared' })] }))).toEqual([]);
    expect(keys(facts({ physicals: [physical('usab_athlete', '2026-01-10', { rescinded_on: '2026-03-01' })] }))).toEqual([]);
  });

  test('40 against 41: an athlete physical and an athlete membership are enough at 40, not at 41', () => {
    expect(keys(facts({ dob: bornYearsAgo(40) }))).toEqual([]);
    expect(keys(facts({ dob: bornYearsAgo(41) }))).toEqual(['no_current_physical', 'masters_check']);
  });

  test('physicals that cannot be read (table not applied, or a failed read): unchecked', () => {
    expect(unchecked(facts({ physicals: 'unreadable' }))).toEqual(['no_current_physical:could_not_read']);
  });
});

describe('not_covered_usab', () => {
  test('no membership record reads "no active USA Boxing membership on file", professional "not recorded", with the four standing lines', () => {
    const shown = note(facts({ membership: null, partner: null }), 'not_covered_usab');
    expect(shown?.lines.map((l) => l.text)).toEqual([
      'No active USA Boxing membership on file.',
      'Competed as a professional in any combat sport: not recorded.',
    ]);
    expect(shown?.also_not_covered).toBe(ALSO_NOT_COVERED);
    expect(ALSO_NOT_COVERED.map((l) => l.text)).toEqual([
      'A State or Tribal Commission event.',
      'Anything outside a sanctioned event or organised practice under the direct supervision of a coach.',
      'Dental injury to a boxer with braces: the boxer waives dental cover.',
      'Eye damage after LASIK.',
    ]);
    for (const standing of ALSO_NOT_COVERED) expect(standing.sources.length).toBeGreaterThan(0);
    expect(shown?.text).not.toMatch(/competed as a professional/i);
  });

  test('a status on file that is not active, or an active membership expired before the day, shows; active does not', () => {
    for (const membership of [{ ...ACTIVE, usab_status: null }, { ...ACTIVE, usab_status: 'suspended' as const },
      { ...ACTIVE, usab_expires_on: '2025-12-31' }]) {
      expect(note(facts({ membership, partner: null }), 'not_covered_usab')?.lines[0].text).toBe('No active USA Boxing membership on file.');
    }
    expect(keys(facts({ membership: { ...ACTIVE, usab_expires_on: DAY } }))).toEqual([]);
  });

  test('active with no expiry, or for a later calendar year than the day: the day\'s standing is not recorded, so unchecked', () => {
    expect(sparringNotes(facts({ membership: { ...ACTIVE, usab_expires_on: null }, partner: null })).unchecked).toEqual([
      { key: 'not_covered_usab', athlete_id: 'ath-1', reason: 'not_recorded',
        detail: 'USA Boxing membership on file as active with no expiry date: its standing on the sparring day is not recorded.' },
      { key: 'usab_pairing', athlete_id: 'ath-1', reason: 'not_recorded', detail: 'No partner is named on this entry.' },
    ]);
    const later = facts({ membership: { ...ACTIVE, usab_expires_on: '2027-12-31' } });
    expect(keys(later)).toEqual([]);
    expect(sparringNotes(later).unchecked).toEqual([
      { key: 'not_covered_usab', athlete_id: 'ath-1', reason: 'not_recorded',
        detail: 'USA Boxing membership on file is for a later calendar year than the sparring day: its standing that day is not recorded.' },
      { key: 'usab_pairing', athlete_id: 'ath-1', reason: 'not_recorded', detail: 'USA Boxing membership not recorded for this member.' },
    ]);
    expect(keys(facts({ membership: { ...ACTIVE, usab_expires_on: '2026-12-31' }, day: '2026-01-01',
      physicals: [physical('usab_athlete', '2025-12-01')] }))).toEqual([]);
  });

  test('a day the membership cannot cover, with a reason that holds anyway (professional, fitness): the note shows that reason and the unrecorded standing', () => {
    const NO_EXPIRY = 'USA Boxing membership on file as active with no expiry date: its standing on the sparring day is not recorded.';
    const LATER = 'USA Boxing membership on file is for a later calendar year than the sparring day: its standing that day is not recorded.';
    const pro = facts({ membership: { ...ACTIVE, usab_expires_on: '2027-12-31', competed_as_professional: 'yes' }, partner: null });
    expect(note(pro, 'not_covered_usab')?.lines.map((l) => l.text)).toEqual([
      expect.stringMatching(/^Has competed as a professional/), LATER,
    ]);
    expect(unchecked(pro)).not.toContain('not_covered_usab:not_recorded');
    const fitness = facts({ membership: { ...ACTIVE, membership_type: 'adult_fitness_non_contact', also_masters: null, usab_expires_on: null }, partner: null });
    expect(note(fitness, 'not_covered_usab')?.lines.map((l) => l.text)).toEqual([
      expect.stringMatching(/^Fitness membership logged for sparring/), NO_EXPIRY,
    ]);
    expect(unchecked(fitness)).not.toContain('not_covered_usab:not_recorded');
  });

  test('a record with no status: the note shows, saying the status is not recorded', () => {
    expect(note(facts({ membership: { ...ACTIVE, usab_status: null }, partner: null }), 'not_covered_usab')?.lines.map((l) => l.text))
      .toEqual(['No active USA Boxing membership on file.', 'USA Boxing status: not recorded.']);
  });

  test('an existing record with professional unknown reads "not recorded" when the note shows', () => {
    const membership = { ...ACTIVE, usab_status: 'suspended' as const, competed_as_professional: 'unknown' as const };
    expect(note(facts({ membership, partner: null }), 'not_covered_usab')?.lines.map((l) => l.text)).toEqual([
      'No active USA Boxing membership on file.', 'Competed as a professional in any combat sport: not recorded.',
    ]);
  });

  test('an active non-athlete membership logged for sparring shows its line and two sources; an athlete one does not', () => {
    const nonAthlete = { ...ACTIVE, membership_type: 'non_athlete' as const, also_masters: null };
    expect(note(facts({ membership: nonAthlete, partner: null }), 'not_covered_usab')?.lines).toEqual([{
      text: 'Non-athlete membership logged for sparring: whether it covers sparring is not stated.',
      sources: ['USA Boxing Informational Guide, 28 Jul 2025, p.5', 'USA Boxing membership page, read 2026-12-02'],
    }]);
    expect(keys(facts({ partner: null }))).toEqual([]);
    expect(keys(facts({ membership: { ...nonAthlete, usab_expires_on: null }, partner: null }))).toEqual([]);
    expect(note(facts({ membership: { ...nonAthlete, usab_status: 'suspended' }, partner: null }), 'not_covered_usab')?.lines.map((l) => l.text))
      .toEqual(['No active USA Boxing membership on file.']);
  });

  test('competed as a professional shows the reworded reason (RF 7b); unknown fires nothing', () => {
    const shown = note(facts({ membership: { ...ACTIVE, competed_as_professional: 'yes' }, partner: null }), 'not_covered_usab');
    expect(shown?.lines).toHaveLength(1);
    expect(shown?.lines[0].text).toMatch(/^Has competed as a professional in any combat sport .*is not stated\.$/);
    expect(shown?.lines[0].sources).toContain('USA Boxing Rule Book, effective 1 Jan 2026, Rule 1.6(2)');
    expect(keys(facts({ membership: { ...ACTIVE, competed_as_professional: 'unknown' } }))).toEqual([]);
  });

  test('a fitness membership logged for sparring shows, even when active', () => {
    for (const membership_type of ['junior_fitness_non_contact', 'adult_fitness_non_contact'] as const) {
      const shown = note(facts({ membership: { ...ACTIVE, membership_type }, partner: null }), 'not_covered_usab');
      expect(shown?.lines.map((l) => l.text)).toEqual([
        'Fitness membership logged for sparring: USA Boxing covers a fitness member injured while working out, not sparring.',
      ]);
    }
  });

  test('a membership that cannot be read: unchecked, as is the pairing', () => {
    expect(unchecked(facts({ membership: 'unreadable' }))).toEqual(['not_covered_usab:could_not_read', 'usab_pairing:could_not_read']);
  });
});

describe('usab_pairing', () => {
  test('a member paired with a non-member, or with a professional, shows each side and the rule with its source', () => {
    const shown = note(facts({ partner: { athleteId: 'ath-2', membership: { ...ACTIVE, usab_status: 'in_progress' } } }), 'usab_pairing');
    expect(shown?.lines).toEqual([
      { text: 'This member: USA Boxing member (active membership on file).', sources: [] },
      { text: 'Partner: no active USA Boxing membership on file.', sources: [] },
      { text: 'USA Boxing members spar only with USA Boxing members.',
        sources: ['PPBF owner rule (RULES section 9, 2026-10-24)', 'USA Boxing Rule 1.2 (2026)'] },
    ]);
    const pro = note(facts({ membership: { ...ACTIVE, competed_as_professional: 'yes' } }), 'usab_pairing');
    expect(pro?.lines[0].text).toBe('This member: competed as a professional in any combat sport (boxing, MMA, kickboxing...).');
    expect(pro?.lines[1].text).toBe('Partner: USA Boxing member (active membership on file).');
    // With a professional on either side, only the owner rule, and no USA Boxing rule found (RF item 1).
    const proRules = [
      { text: 'USA Boxing members spar only with USA Boxing members.', sources: ['PPBF owner rule (RULES section 9, 2026-10-24)'] },
      { text: 'No USA Boxing rule on an amateur sparring a professional was found.',
        sources: ['docs/research/claude-science/2026-12-02-usab-design-items-validation.md, item 1'] },
    ];
    expect(pro?.lines.slice(2)).toEqual(proRules);
    const proPartner = facts({ partner: { athleteId: 'ath-2', membership: { ...ACTIVE, competed_as_professional: 'yes' } } });
    expect(note(proPartner, 'usab_pairing')?.lines.slice(2)).toEqual(proRules);
  });

  test('neither side a USA Boxing member (not active, professional, or both not active): no pairing note', () => {
    const lapsed: MembershipFacts = { ...ACTIVE, usab_status: 'suspended' };
    const pro: MembershipFacts = { ...ACTIVE, competed_as_professional: 'yes' };
    expect(keys(facts({ membership: lapsed, partner: { athleteId: 'ath-2', membership: pro } }))).not.toContain('usab_pairing');
    expect(keys(facts({ membership: pro, partner: { athleteId: 'ath-2', membership: lapsed } }))).not.toContain('usab_pairing');
    expect(keys(facts({ membership: lapsed, partner: { athleteId: 'ath-2', membership: lapsed } }))).not.toContain('usab_pairing');
  });

  test('an unrecorded membership on either side reads "not recorded", never member or non-member: unchecked, no note', () => {
    expect(sparringNotes(facts({ partner: { athleteId: 'ath-2', membership: null } })).unchecked).toEqual([
      { key: 'usab_pairing', athlete_id: 'ath-1', reason: 'not_recorded', detail: 'USA Boxing membership not recorded for the partner.' },
    ]);
    const both = facts({ membership: { ...ACTIVE, usab_status: null }, partner: { athleteId: 'ath-2', membership: null } });
    expect(sparringNotes(both).unchecked.find((u) => u.key === 'usab_pairing')?.detail)
      .toBe('USA Boxing membership not recorded for this member and the partner.');
    expect(keys(both)).not.toContain('usab_pairing');
    const noExpiry = facts({ partner: { athleteId: 'ath-2', membership: { ...ACTIVE, usab_expires_on: null } } });
    expect(sparringNotes(noExpiry).unchecked.find((u) => u.key === 'usab_pairing')?.detail)
      .toBe('USA Boxing membership not recorded for the partner.');
  });

  test('no partner named: unchecked, not silent; two members, or two non-members, show nothing', () => {
    expect(unchecked(facts({ partner: null }))).toEqual(['usab_pairing:not_recorded']);
    const notActive = { ...ACTIVE, usab_status: 'suspended' as const };
    expect(keys(facts({ membership: notActive, partner: { athleteId: 'ath-2', membership: notActive } }))).toEqual(['not_covered_usab']);
  });
});

describe('masters_check', () => {
  const MASTERS: MembershipFacts = { ...ACTIVE, membership_type: 'masters', also_masters: null };
  const CURRENT_MASTERS = (fields: Partial<PhysicalReadingRow> = {}) => [physical('usab_masters', '2026-01-10', fields)];

  test('over 40 with no Masters membership on file and no Masters physical; the text names MD or DO only', () => {
    const shown = note(facts({ dob: bornYearsAgo(42), physicals: CURRENT_ATHLETE }), 'masters_check');
    expect(shown?.text).toMatch(/accepts only MD or DO signatures on the Masters physical\.$/);
    expect(shown?.text).not.toMatch(/NP|PA/);
    expect(shown?.lines.map((l) => l.text)).toEqual([
      'No USA Boxing Masters membership on file (members over 40 register as Masters).',
      'No USA Boxing Masters physical within 12 months on file.',
    ]);
    expect(keys(facts({ dob: bornYearsAgo(42), membership: MASTERS, physicals: CURRENT_MASTERS() }))).toEqual([]);
  });

  test('45 or over: an exercise EKG within 5 years of the day, or the note', () => {
    const at45 = (ekg_on: string | null) => facts({ dob: bornYearsAgo(45), membership: MASTERS,
      physicals: CURRENT_MASTERS({ ekg_on, ekg_result: ekg_on ? 'passed' : null }) });
    expect(keys(at45('2021-06-16'))).toEqual([]);
    expect(note(at45('2021-06-15'), 'masters_check')?.lines.map((l) => l.text))
      .toEqual(['Age 45 or over with no graded exercise EKG within 5 years on file.']);
    expect(keys(at45(null))).toEqual(['masters_check']);
    expect(keys(facts({ dob: bornYearsAgo(44), membership: MASTERS, physicals: CURRENT_MASTERS() }))).toEqual([]);
    // A failed EKG within 5 years is an EKG on file: no EKG line (the note says "no EKG").
    expect(keys(facts({ dob: bornYearsAgo(45), membership: MASTERS,
      physicals: CURRENT_MASTERS({ ekg_on: '2021-06-16', ekg_result: 'failed' }) }))).toEqual([]);
  });

  test('the EKG is the latest on or before the day: one dated after it neither counts nor hides an older one', () => {
    const older = physical('usab_masters', '2025-01-10', { ekg_on: '2024-01-10', ekg_result: 'passed' });
    const after = physical('usab_masters', '2026-01-10', { ekg_on: '2026-07-01', ekg_result: 'passed' });
    expect(keys(facts({ dob: bornYearsAgo(50), membership: MASTERS, physicals: [older, after] }))).toEqual([]);
    expect(note(facts({ dob: bornYearsAgo(50), membership: MASTERS, physicals: [after] }), 'masters_check')?.lines.map((l) => l.text))
      .toEqual(['Age 45 or over with no graded exercise EKG within 5 years on file.']);
  });

  test('5 years after 29 February is 28 February', () => {
    const leap = (day: string) => facts({ day, dob: '1970-01-01', membership: { ...MASTERS, usab_expires_on: '2025-12-31' },
      physicals: [physical('usab_masters', '2024-12-01', { ekg_on: '2020-02-29', ekg_result: 'passed' })] });
    expect(keys(leap('2025-02-27'))).toEqual([]);
    expect(keys(leap('2025-02-28'))).toEqual(['masters_check']);
  });

  test('35-40 declared Masters (a Masters membership, or also_masters) needs the Masters physical; undeclared is not checked', () => {
    for (const membership of [MASTERS, { ...ACTIVE, also_masters: true }]) {
      expect(keys(facts({ dob: bornYearsAgo(35), membership }))).toEqual(['masters_check']);
    }
    expect(keys(facts({ dob: bornYearsAgo(36) }))).toEqual([]);
    expect(keys(facts({ dob: bornYearsAgo(34), membership: MASTERS }))).toEqual([]);
  });

  test('also_masters not recorded: unchecked at 35-40; over 40 the shown note says "not recorded"', () => {
    const unrecorded = { ...ACTIVE, also_masters: null };
    expect(sparringNotes(facts({ dob: bornYearsAgo(36), membership: unrecorded })).unchecked).toEqual([{
      key: 'masters_check', athlete_id: 'ath-1', reason: 'not_recorded',
      detail: 'Whether this athlete member also holds a Masters membership is not recorded.',
    }]);
    expect(note(facts({ dob: bornYearsAgo(42), membership: unrecorded }), 'masters_check')?.lines.map((l) => l.text)).toEqual([
      'No USA Boxing Masters physical within 12 months on file.', 'Masters membership: not recorded.',
    ]);
    expect(unchecked(facts({ dob: bornYearsAgo(42), membership: unrecorded, physicals: CURRENT_MASTERS() })))
      .toEqual(['masters_check:not_recorded']);
  });

  test('a membership or physicals that cannot be read: unchecked over 35', () => {
    expect(unchecked(facts({ dob: bornYearsAgo(42), membership: 'unreadable' }))).toContain('masters_check:could_not_read');
    expect(unchecked(facts({ dob: bornYearsAgo(42), membership: MASTERS, physicals: 'unreadable' })))
      .toEqual(['no_current_physical:could_not_read', 'masters_check:could_not_read']);
  });
});
