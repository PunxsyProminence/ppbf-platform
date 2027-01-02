// The words of "Show options" (slice 15c-1): every code the route's answer can hold has a sentence, an answer with anything
// else in it is not drawn, and no sentence ranks an option or takes what was not read for none. The route's real answers
// are put through the same words in improvementOptions.pg.test.ts.

import type { Delivery, EarlierStanding, GatherNote, GatherReason, GymStanding, Mark } from '@/src/server/pilot/improvementGather';
import { GATHER_WORDS } from '@/src/server/pilot/improvementGather';
import { LIMIT_NAMES, type LimitName, type NotOrderedReason, type PastLimit, WHERE_LIMIT_IS_SET } from '@/src/server/pilot/improvementLimits';
import { AI_DRAFT_MARK, DRAFT_NOT_CHECKED } from '@/src/lib/sessionScriptWords';
import { CONTACT_STAGES } from '@/src/server/pilot/athleteContactCaps';
import { GATED_CONTACT_LEVELS } from '@/src/server/pilot/medicalRestrictions';

import { COPIED_WORDS, type DrawnAnswer, type DrawnOption, gymDrillsInWords, LADDER, lookFirstInWords, optionsInWords, pickedDrillInWords, SPARRING } from './gapOptionsWords';

// The two modules' own words are read below; their database client is not.
jest.mock('@/src/server/pilot/db', () => ({}));

type Row = Record<string, unknown>;
const READ_AT = new Date('2026-11-02T17:05:00Z');
const facts = (over: Row = {}): Row => ({
  gym: 'runs_this_version', hidden: false, gymVersion: 2, needsCue: false, assignable: true, requiresCoachAuthorization: false,
  skillCode: { primary: 'SK-1', primaryMark: 'not_draft', secondary: [] }, levelMarks: [{ level: 'B', authoringState: 'authored', mark: 'not_draft' }], ...over,
});
const option = (over: Row = {}): Row => ({
  key: 'slip-b', name: 'Slip and return', spars: false, identity: { kind: 'drill', lineage: 'slip', version: 2, demandLevel: 'B' }, currentVersion: 2, otherVersionsListed: [],
  reasons: [{ via: 'skill_code', code: 'primary', mark: 'not_draft' }], earlier: { state: 'not_tried_yet' },
  limits: { contactLevel: 'light_technical', status: 'clear', pastLimits: [], notOrdered: [], toConfirm: [] }, drill: facts(), workout: null, ...over,
});
const workout = (over: Row = {}): Row => option({
  key: 'w', name: 'Made-up workout', identity: { kind: 'workout', lineage: 'w', version: 1, demandLevel: null }, currentVersion: 1, drill: null,
  reasons: [{ via: 'workout_step', drillLineage: 'slip' }],
  workout: { requiresCoachAuthorization: false, steps: [{ ordinal: 1, typed: false, drill: { lineage: 'slip', version: 2, demandLevel: 'B', ...facts() } }, { ordinal: 2, typed: true, drill: null }] }, ...over,
});
const held = (over: Row = {}): Row => ({
  name: 'Slip and return', contactLevel: 'light_technical', atLevel: { asks: 'A partner throws one jab.', contactLevel: 'conditioned' }, stopRules: ['Stop if they turn away.'], gymStopRules: ['any'], ...over,
});
const limit = (name: LimitName, over: Row = {}): Row => ({ row: 'not_set', value: null, setOn: null, setByRole: null, whereSet: WHERE_LIMIT_IS_SET[name], ...over });
const answer = (over: Row = {}): Row => ({
  ok: true, listed: true, read_by_account_id: 'acct-1', created: true, draftId: 'd', athleteId: 'ath-1', createdAt: '2026-11-02T17:04:00.000Z', askedOn: '2026-11-02', target: { kind: 'energy' }, gapId: null, harderThan: null,
  ordering: 'unordered', athleteIsMinor: false, askFor: [], notes: [], options: [option()], pastALimit: [], limits: Object.fromEntries(LIMIT_NAMES.map((name) => [name, limit(name)])), changed: [],
  drills: [{ lineage: 'slip', version: 2, level: 'B', held: held() }], gymStopRules: [{ id: 'any', text: 'Stop on any injury.', contactLevels: null }, { id: 'other', text: 'Not for this drill.', contactLevels: ['open_sparring'] }], hold: null, restriction: null, ...over,
});
type Listed = Extract<DrawnAnswer, { kind: 'listed' }>;
function listed(over: Row = {}): Listed {
  const drawn = optionsInWords(answer(over), READ_AT);
  if (drawn?.kind !== 'listed') throw new Error('not a list');
  return drawn;
}
const first = (over: Row = {}, rest: Row = {}): DrawnOption => listed({ options: [option(over)], ...rest }).options[0];
/** Every sentence of a drawn answer. */
const all = (value: unknown): string[] => (typeof value === 'string' ? [value] : typeof value === 'object' && value !== null ? Object.values(value).flatMap(all) : []);
const limits = (over: Row) => ({ contactLevel: 'light_technical', status: 'clear', pastLimits: [], notOrdered: [], toConfirm: [], ...over });

const NO_COUNTS = { delivered: 0, planned: 0, not_delivered: 0, unknown: 0 };
const NOT_KNOWN = 'Whether it was done before is not known. ';
// Each table is typed by the server's codes: one that is missing here does not compile.
const REASONS: Record<GatherReason['via'], Array<[Row, string]>> = {
  skill_code: [
    [{ code: 'primary', mark: 'not_draft' }, 'Its skill matches what you are working on.'],
    [{ code: 'primary', mark: 'draft' }, 'Its skill matches what you are working on. That skill: DRAFT, FOR COACH REVIEW.'],
    [{ code: 'secondary', mark: 'not_checked' }, 'One of its other skills matches what you are working on. That skill: draft status not checked.'],
  ],
  easier_link: [[{ easierFor: 'slip' }, 'Recorded as an easier option for Slip and return.'], [{ easierFor: 'not-here' }, 'Recorded as an easier option for another drill.']],
  harder_link: [[{}, 'The current drill is recorded as an easier option for this one.']],
  next_demand_level: [[{}, 'The current drill at the next level up.']],
  workout_step: [[{ drillLineage: 'slip' }, 'One of its steps is Slip and return.']],
  earlier_work: [[{}, 'It is in this athlete’s earlier work on this.']],
  newer_version: [[{}, 'The newer version of one that is in earlier work, or that is the current drill.']],
};
const EARLIER: Record<Extract<EarlierStanding, { state: 'not_known' }>['why'], string> = {
  not_read_yet: 'Earlier work was not read.',
  cannot_be_identified: 'Which work was done for this cannot be identified.',
  some_work_names_no_option: 'Some earlier work does not say what was used.',
  some_work_names_no_level: 'Some earlier work with it does not say the level.',
  done_in_a_workout: 'It was a step of a workout that is in earlier work.',
  done_at_a_level_no_longer_held: 'Earlier work with it was at a level it no longer has: 1 delivered.',
  some_work_names_a_workout_no_longer_held: 'Some earlier work was a workout your gym no longer has, and this may have been in it.',
  some_work_has_a_step_in_words: 'Some earlier work was a workout with a step that names no drill from the library, which may have been this.',
};
const DELIVERIES: Record<Delivery, string> = { delivered: '2 delivered', planned: '2 planned', not_delivered: '2 not delivered', unknown: '2 not known whether delivered' };
const GYM: Record<GymStanding, string> = {
  runs_this_version: 'Your gym runs it.', runs_another_version: 'Your gym runs version 1 of it, not this one.', retired_by_gym: 'Your gym has retired it.',
  not_in_gym_drills_yet: 'Not in the gym\'s drills yet.', cannot_be_picked: 'Your gym does not run it, and it cannot be brought in, because it is not the current version.',
};
const MARKS: Record<Mark, string | null> = { draft: 'The text of Standard (B): DRAFT, FOR COACH REVIEW.', not_checked: 'The text of Standard (B): draft status not checked.', not_draft: null };
const PAST: Record<PastLimit['limit'], [Row, string]> = {
  highest_allowed_stage: [{ highestAllowedStage: 'light_technical', optionLevel: 'open_sparring' }, 'The highest stage set is “Light technical contact”. This is “Open sparring”.'],
  max_hard_open_sessions_per_7_days: [{ most: 2 }, 'The limit is at most 2 hard or open sessions in any 7 days. With this, there would be more.'],
  heat_exposure_minutes_per_session: [{ answer: 'does_not_fit' }, 'A coach said it does not fit “Heat exposure — minutes per session”.'],
  supervision: [{ answer: 'does_not_fit' }, 'A coach said it does not fit “Supervision the coach requires”.'],
};
const NOT_CHECKED: Record<NotOrderedReason['reason'], [Row, string]> = {
  limit_not_read: [{ limit: 'supervision' }, 'Not checked against “Supervision the coach requires”: that limit could not be read.'],
  no_7_day_number: [{}, 'Not checked against hard or open sessions in any 7 days: no number is set for this athlete.'],
  hard_open_days_not_counted: [{}, 'Not checked against hard or open sessions in any 7 days: this athlete’s hard and open days could not be counted.'],
  contact_level_not_known: [{}, 'Not fully checked against the contact limits: a contact level in it is not known.'],
  free_text_item: [{}, 'Not fully checked against the contact limits: a step names no drill from the library.'],
};
const SLIP_C = { lineage: 'slip', version: 2, demandLevel: 'C' };
const NOTES: Record<GatherNote['note'], [Row, string]> = {
  energy_has_no_skill_code: [{}, 'Energy has no skill to match, so only what is in this athlete’s earlier work on it is listed.'],
  uncoded_drills: [{ count: 4 }, 'Drills in the library with no skill set, so they could not be matched: 4.'],
  linked_drill_has_no_current_version: [{ lineage: 'x' }, 'One or more drills linked as an easier or harder option have no current version, so they were not brought in.'],
  linked_drill_hidden: [{ lineage: 'x' }, 'One or more drills linked as an easier or harder option are hidden in the Drill Library, so they were not brought in.'],
  no_demand_level_above: [{ demandLevel: 'C' }, 'There is no level above Harder (C).'],
  next_demand_level_not_on_drill: [SLIP_C, 'The drill you picked, version 2, has no level Harder (C).'],
  next_demand_level_hidden: [SLIP_C, 'The next level up, Harder (C), was not added as something harder: the drill you picked is hidden in the Drill Library.'],
  earlier_work_not_read_yet: [{}, 'This athlete’s earlier work was not read.'],
  earlier_work_cannot_be_identified: [{}, 'Which work was done for this cannot be identified.'],
  earlier_work_names_no_option: [{ count: 1 }, '1 earlier record on this: what was used is not recorded.'],
  earlier_work_no_current_version: [{ count: 2 }, '2 earlier records on this: of a drill or workout with no current version, so not listed for it.'],
  earlier_work_hidden_drill: [{ count: 2 }, '2 earlier records on this: of a drill that is hidden in the Drill Library and that your gym does not run, so not listed for it.'],
  earlier_work_planned_or_not_delivered: [{ count: 2 }, '2 earlier records on this: planned, or not delivered.'],
  earlier_work_option_no_longer_held: [{ count: 2 }, '2 earlier records on this: of a version or level your gym no longer has.'],
  earlier_work_step_in_words: [{ count: 2 }, '2 earlier records on this: of a workout with a step that names no drill from the library, which may have been any drill.'],
  newer_version_level_not_on_drill: [SLIP_C, 'Version 2 of Slip and return has no level Harder (C), so nothing newer is listed for that.'],
  harder_option_not_used_for_energy: [{}, 'The drill you picked for something harder was not used: energy has none.'],
};
const entries = <K extends string, V>(table: Record<K, V>) => Object.entries(table) as Array<[K, V]>;
const why = (drawn: DrawnOption) => drawn.lines.find((line) => line.startsWith('Why it is here: '))?.slice('Why it is here: '.length);

describe('each code in plain words', () => {
  test.each(entries(REASONS).flatMap(([via, cases]) => cases.map(([row, words]): [string, Row, string] => [via, { via, ...row }, words])))('a reason: %s', (_via, reason, words) => {
    expect(why(first({ reasons: [reason] }))).toBe(words);
  });
  test('two reasons, both', () => {
    expect(why(first({ reasons: [{ via: 'earlier_work' }, { via: 'next_demand_level' }] }))).toBe('It is in this athlete’s earlier work on this. The current drill at the next level up.');
  });
  test.each(entries(EARLIER))('earlier work not known: %s', (code, words) => {
    const last = (extra: Row = {}) => first({ earlier: { state: 'not_known', why: code, ...extra } }).lines.at(-1);
    // Work at a level that is gone was done: that is never "not known".
    if (code === 'done_at_a_level_no_longer_held') expect(last({ ...NO_COUNTS, delivered: 1 })).toBe(words);
    else if (code === 'done_in_a_workout') expect(last({ ...NO_COUNTS, planned: 1 })).toBe(`${NOT_KNOWN}${words} Recorded for it by itself: 1 planned.`);
    else expect(last()).toBe(`${NOT_KNOWN}${words}`);
  });
  test('earlier work recorded, each count that is not zero, and none tried', () => {
    for (const [code, words] of entries(DELIVERIES)) expect(first({ earlier: { state: 'recorded', ...NO_COUNTS, [code]: 2 } }).lines.at(-1)).toBe(`Earlier work with it: ${words}.`);
    expect(first({ earlier: { state: 'recorded', ...NO_COUNTS, delivered: 3, unknown: 1 } }).lines.at(-1)).toBe('Earlier work with it: 3 delivered, 1 not known whether delivered.');
    expect(first().lines.at(-1)).toBe('Not tried yet.');
    expect(first({ earlier: { state: 'not_known', why: 'done_in_a_workout', ...NO_COUNTS } }).lines.at(-1)).toBe(`${NOT_KNOWN}${EARLIER.done_in_a_workout}`);
  });
  test.each(entries(GYM))('the gym and the drill: %s', (gym, words) => {
    expect(first({ drill: facts({ gym, gymVersion: 1 }) }).lines).toContain(words);
  });
  test.each(entries(MARKS))('the mark on a level\'s text: %s', (mark, words) => {
    const { lines } = first({ drill: facts({ levelMarks: [{ level: 'B', authoringState: 'authored', mark }] }) });
    expect(lines.filter((line) => line.startsWith('The text of'))).toEqual(words === null ? [] : [words]);
  });
  test('a level\'s text that is still a draft is marked, whatever the field\'s own mark says', () => {
    expect(first({ drill: facts({ levelMarks: [{ level: 'B', authoringState: 'scaffold_needs_coach_review', mark: 'not_draft' }] }) }).lines).toContain(MARKS.draft);
  });
  test.each(entries(PAST))('past a limit: %s', (code, [row, words]) => {
    const drawn = listed({ options: [], pastALimit: [option({ limits: limits({ pastLimits: [{ limit: code, ...row }] }) })] });
    expect([drawn.options, drawn.pastALimit[0].lines]).toEqual([[], expect.arrayContaining([words])]);
  });
  test.each(entries(NOT_CHECKED))('not checked: %s', (reason, [row, words]) => {
    expect(first({ limits: limits({ notOrdered: [{ reason, ...row }] }) }).lines).toContain(words);
  });
  test.each(entries(NOTES))('about the list: %s', (note, [row, words]) => {
    expect(listed({ notes: [{ note, ...row }] }).notes).toEqual([note === 'uncoded_drills' ? { text: words, href: '/coach/drills' } : { text: words }]);
  });
  test('the drill picked for something harder is named as that when the list does not hold it, and a level that is none is said', () => {
    const note = { note: 'newer_version_level_not_on_drill', lineage: 'upper', version: 2, demandLevel: 'C' };
    const said = (harderThan: Row | null, over: Row = {}) => listed({ harderThan, notes: [{ ...note, ...over }] }).notes[0].text;
    expect(said({ lineage: 'upper', version: 1, demandLevel: 'B' })).toBe('Version 2 of the drill you picked has no level Harder (C), so nothing newer is listed for that.');
    expect(said(null)).toBe('Version 2 of another drill has no level Harder (C), so nothing newer is listed for that.');
    expect(said(null, { lineage: 'slip', demandLevel: null })).toBe('Version 2 of Slip and return has no form without a level, so nothing newer is listed for that.');
  });
  test('one thing said twice is one sentence, and no drill without a skill is not said', () => {
    const hidden = { note: 'linked_drill_hidden', lineage: 'x' };
    expect(listed({ notes: [hidden, { ...hidden, lineage: 'y' }, { note: 'uncoded_drills', count: 0 }] }).notes).toEqual([{ text: NOTES.linked_drill_hidden[1] }]);
  });
  test('cue and authorization are said where they are needed, and nowhere else', () => {
    const CUE = 'It has no coaching cue. It needs one before it can be used.';
    const AUTHORIZE = 'Coach authorization required.';
    expect(first({ drill: facts({ needsCue: true, requiresCoachAuthorization: true }) }).lines).toEqual(expect.arrayContaining([CUE, AUTHORIZE]));
    expect(all(listed()).filter((line) => line === CUE || line === AUTHORIZE)).toEqual([]);
    // The cues of one the gym retired are its own, and the list does not hold them.
    expect(first({ drill: facts({ gym: 'retired_by_gym', needsCue: true }) }).lines).not.toContain(CUE);
    expect(listed({ options: [workout({ workout: { requiresCoachAuthorization: true, steps: [] } })] }).options[0].lines).toContain(AUTHORIZE);
  });
});

describe('a hidden drill (H2 and H3)', () => {
  const lines = (over: Row, currentVersion: number | null = null) => first({ currentVersion, drill: facts(over) }).lines;
  const HIDDEN = 'It is hidden in the Drill Library.';
  const NONE = 'It has no current version.';
  test('is said as hidden and never as no current version; one that is not hidden, the other way round', () => {
    expect(lines({ hidden: true })).toContain(HIDDEN);
    expect(lines({ hidden: true })).not.toContain(NONE);
    expect(lines({ hidden: false })).toContain(NONE);
    expect(lines({ hidden: false })).not.toContain(HIDDEN);
    expect(lines({ hidden: false }, 3)).toContain('The current version is 3.');
  });
  test('in a list that does not say, is not known, with no word on a current version', () => {
    const old = facts({ gym: 'cannot_be_picked' });
    delete old.hidden;
    const drawn = first({ currentVersion: null, drill: old }).lines;
    expect(drawn).toEqual(expect.arrayContaining(['This list does not say whether it is hidden in the Drill Library.', 'Your gym does not run it, and it cannot be brought in.']));
    expect(drawn.filter((line) => line === HIDDEN || line === NONE)).toEqual([]);
  });
  test('earlier work on one is never called delivered: work that is not known counts too', () => {
    expect(NOTES.earlier_work_hidden_drill[1]).not.toMatch(/deliver/);
  });
});

describe('what stands above the list', () => {
  test('each limit in the coach\'s number or words with its day, not set, and not read', () => {
    const set = (name: LimitName, value: unknown) => limit(name, { row: 'id', value, setOn: '2026-10-30', setByRole: 'coach' });
    const drawn = listed({ limits: {
      heat_exposure_minutes_per_session: set('heat_exposure_minutes_per_session', 20), weight_cut_max_percent_body_weight: limit('weight_cut_max_percent_body_weight'),
      supervision: set('supervision', 'Two coaches on the floor'), highest_allowed_stage: set('highest_allowed_stage', 'conditioned'),
      max_hard_open_sessions_per_7_days: limit('max_hard_open_sessions_per_7_days', { row: 'not_read' }),
    }, changed: ['supervision', 'highest_allowed_stage'] });
    expect(drawn.limits).toEqual([
      { text: 'Heat exposure — minutes per session: 20 (set October 30, 2026)', href: '/coach/sparring-exposure#athlete-limits' },
      { text: 'Weight cut — most percent of body weight: not set', href: '/coach/sparring-exposure#athlete-limits' },
      { text: 'Supervision the coach requires: Two coaches on the floor (set October 30, 2026)', href: '/coach/sparring-exposure#athlete-limits' },
      { text: 'Highest stage: Conditioned contact (set October 30, 2026)', href: '/coach/sparring-exposure#sparring-caps' },
      { text: 'Hard or open sessions in any 7 days: could not be read', href: '/coach/sparring-exposure#sparring-caps' },
      { text: 'Set or ended since this list was made: Supervision the coach requires; Highest stage. The options were checked against the contact limits as they were then. Press “Show options” for a new list.' },
      { text: 'The app cannot check an option against heat or supervision. The limit is here, above the list.' },
    ]);
    expect(listed().limits).toHaveLength(5);
    // Nothing was checked against heat, supervision or weight cut: a new list would say the same.
    expect(listed({ changed: ['max_hard_open_sessions_per_7_days'] }).limits.at(-1)).toEqual({ text: expect.stringContaining('The options were checked against the contact limits as they were then.') });
    expect(listed({ changed: ['supervision'] }).limits.at(-1)).toEqual({ text: 'Set or ended since this list was made: Supervision the coach requires.' });
  });
  test('a limit of 0 is 0, and heat alone brings the line that the app cannot check it', () => {
    const zero = (name: LimitName) => limit(name, { row: 'id', value: 0, setOn: '2026-10-30' });
    const over = (...names: LimitName[]) => listed({ limits: { ...(answer().limits as Row), ...Object.fromEntries(names.map((name) => [name, zero(name)])) } }).limits.map((line) => line.text);
    const CANNOT = 'The app cannot check an option against heat or supervision. The limit is here, above the list.';
    expect(over('heat_exposure_minutes_per_session')).toEqual(expect.arrayContaining(['Heat exposure — minutes per session: 0 (set October 30, 2026)', CANNOT]));
    expect(over('max_hard_open_sessions_per_7_days')).toContain('Hard or open sessions in any 7 days: at most 0 (set October 30, 2026)');
    expect(over('max_hard_open_sessions_per_7_days')).not.toContain(CANNOT);
  });
  test('a minor\'s 7-day number is asked for first, with its link', () => {
    expect(listed({ askFor: ['max_hard_open_sessions_per_7_days'] }).limits[0]).toEqual({
      text: 'Hard or open sessions in any 7 days is not set for this athlete, who is under 18, and something here spars or may. Please set it.', href: '/coach/sparring-exposure#sparring-caps' });
  });
  const HOLD = { hold_id: 'h', scope: 'contact_only', reason_category: 'other', athlete_explanation: 'Made-up reason.', lift_condition_text: 'Talk to the coach.', expires_at: null };
  test('a hold, one with nothing written on lifting it, and one that could not be read', () => {
    expect(listed({ hold: HOLD }).warnings).toEqual(['Training hold on contact work. Made-up reason. To lift it: Talk to the coach.']);
    expect(listed({ hold: { ...HOLD, scope: 'all_training', lift_condition_text: '' } }).warnings).toEqual(['Training hold on all training. Made-up reason. What lifts it is not written down. Ask whoever placed the hold.']);
    expect(listed({ hold: { ...HOLD, scope: 'conditioning_only', athlete_explanation: 'Sore wrist', lift_condition_text: 'See the coach' } }).warnings).toEqual(['Training hold on conditioning. Sore wrist. To lift it: See the coach.']);
    expect(listed({ hold: 'unreadable' }).warnings).toEqual(['Whether this athlete is under a training hold could not be read. Do not read this as “no hold”.']);
    expect(listed().warnings).toEqual([]);
  });
  const NOTE = { on_file: true, minimum_end_date: '2026-12-01', release_needed: false, message: 'Made-up words of the restriction.' };
  test.each<[string, unknown, unknown, string | null]>([
    ['in force, spars', NOTE, true, 'It spars, so it will not be given out while the medical restriction is in force.'],
    ['in force, not known', NOTE, null, 'Whether it spars is not known. If it does, it will not be given out while the medical restriction is in force.'],
    ['in force, does not spar', NOTE, false, null],
    ['unreadable, spars', 'unreadable', true, 'It spars, so it will not be given out until the medical restrictions can be read.'],
    ['unreadable, not known', 'unreadable', null, 'Whether it spars is not known. If it does, it will not be given out until the medical restrictions can be read.'],
    ['unreadable, does not spar', 'unreadable', false, null], ['none, spars', null, true, null], ['none, not known', null, null, null],
  ])('a restriction on the option: %s', (_name, restriction, spars, words) => {
    const limits = option().limits as Row;
    expect(first({ spars, limits: { ...limits, contactLevel: spars === null ? 'not_known' : limits.contactLevel } }, { restriction }).lines.filter((line) => line.includes('given out'))).toEqual(words === null ? [] : [words]);
    const above = restriction === null ? [] : [restriction === 'unreadable' ? 'Whether this athlete has a medical restriction could not be read. Do not read this as “none”.' : NOTE.message];
    expect(listed({ restriction }).warnings).toEqual(above);
  });
  test('a workout whose only sparring is at a level it does not set: that, and never that it will not be given out', () => {
    const limits = { contactLevel: 'open_sparring', status: 'within_limits', pastLimits: [], notOrdered: [], toConfirm: [] };
    const lines = (restriction: unknown) => listed({ restriction, options: [workout({ spars: null, limits })] }).options[0].lines.filter((line) => /spar\b|given out/.test(line));
    const MAY = 'It may spar: a drill in it has a level that spars, and this workout sets no level for it.';
    expect([lines(NOTE), lines('unreadable'), lines(null)]).toEqual([[MAY], [MAY], []]);
  });
  test('when the list was made, and when the limits were read', () => {
    expect(listed().made).toBe('This list was made on November 2, 2026 at 12:04 PM. Limits, holds and restrictions are as read on November 2, 2026 at 12:05 PM.');
  });
});

describe('an option', () => {
  test('a drill, whole', () => {
    expect(first()).toEqual({
      key: 'slip-b', title: 'Slip and return, Standard (B)', steps: [], stopRules: ['Stop if they turn away.', 'Stop on any injury.'],
      lines: ['Drill, version 2.', 'Contact: Light technical contact.', 'At this level: A partner throws one jab.', 'Your gym runs it.',
        'Why it is here: Its skill matches what you are working on.', 'Not tried yet.'],
      choosing: { option: { kind: 'drill', lineage: 'slip', version: 2, demandLevel: 'B' }, past: [], noSevenDayNumber: false, stops: [] },
    });
  });
  test('a drill at three levels, in two versions: easier, standard, harder, the older version first', () => {
    const at = (version: number, demandLevel: string) => option({ key: `${version}${demandLevel}`, identity: { kind: 'drill', lineage: 'slip', version, demandLevel } });
    const drills = [1, 2].flatMap((version) => ['A', 'B', 'C'].map((level) => ({ lineage: 'slip', version, level, held: held() })));
    const drawn = listed({ drills, options: [at(2, 'C'), at(2, 'B'), at(1, 'C'), at(2, 'A')] });
    expect(drawn.options.map((each) => each.key)).toEqual(['1C', '2A', '2B', '2C']);
    expect(drawn.drillsAtALevel.map((each) => each.words)).toEqual(['1, Harder (C)', '2, Easier (A)', '2, Standard (B)', '2, Harder (C)'].map((words) => `Slip and return, version ${words}`));
  });
  test('one name and one level in two versions: each title says its version; at another level it does not', () => {
    const at = (version: number, demandLevel: string) => option({ key: `${version}${demandLevel}`, identity: { kind: 'drill', lineage: 'slip', version, demandLevel } });
    const drills = [1, 2].flatMap((version) => ['A', 'B'].map((level) => ({ lineage: 'slip', version, level, held: held() })));
    expect(listed({ drills, options: [at(1, 'B'), at(2, 'B'), at(2, 'A')] }).options.map((each) => each.title).sort())
      .toEqual(['Slip and return, Easier (A)', 'Slip and return, Standard (B), version 1', 'Slip and return, Standard (B), version 2']);
  });
  test('a workout, each step with its own stop rules, and a step typed in words', () => {
    expect(listed({ options: [workout()] }).options[0]).toEqual({
      key: 'w', title: 'Made-up workout', stopRules: null, choosing: { option: { kind: 'workout', lineage: 'w', version: 1, demandLevel: null }, past: [], noSevenDayNumber: false, stops: [] },
      lines: ['Workout, version 1.', 'Contact, the most in any step: Light technical contact.', 'Why it is here: One of its steps is Slip and return.', 'Not tried yet.'],
      steps: [
        { title: 'Step 1: Slip and return, version 2, Standard (B)', stopRules: ['Stop if they turn away.', 'Stop on any injury.'],
          lines: ['Contact: Light technical contact; at this level, Conditioned contact.', 'At this level: A partner throws one jab.', 'Your gym runs it.'] },
        { title: 'Step 2: no library drill named', lines: ['The app cannot check it. Open the workout to read it.'], stopRules: ['Not known: this step names no drill.'] },
      ],
    });
  });
  const at = (version: number, level: string | null, over: Row = {}) => ({ lineage: 'slip', version, level, held: held(over) });
  const step = (over: Row = {}, demandLevel: string | null = 'B', version = 2) => ({ requiresCoachAuthorization: false, steps: [{ ordinal: 1, typed: false, drill: { lineage: 'slip', version, demandLevel, ...facts(over) } }] });
  const stepOf = (over: Row, demandLevel: string | null = 'B', drills: Row[] = [at(2, demandLevel)]) => listed({ options: [workout({ workout: step(over, demandLevel) })], drills }).options[0].steps[0];
  test('the stop rules of its own version and level, not of another one on the list', () => {
    const drills = [at(1, 'B', { stopRules: ['Of version 1'] }), at(2, 'A', { stopRules: ['Of level A'] }), at(2, 'B', { stopRules: ['Of 2 B'] })];
    expect(first({}, { drills }).stopRules?.[0]).toBe('Of 2 B');
    expect(stepOf({}, 'B', drills).stopRules[0]).toBe('Of 2 B');
  });
  test('a step says it is hidden, has no cue, needs authorization, as a drill does', () => {
    expect(stepOf({ hidden: true, needsCue: true, requiresCoachAuthorization: true }).lines).toEqual(expect.arrayContaining([
      'It is hidden in the Drill Library.', 'It has no coaching cue. It needs one before it can be used.', 'Coach authorization required.']));
  });
  test('a hidden drill in a step is not said to be out of reach: giving the workout out brings it in; an old version is', () => {
    const gym = (over: Row) => stepOf({ gym: 'cannot_be_picked', ...over }).lines.filter((line) => line.startsWith('Your gym'));
    expect([gym({ hidden: true }), gym({ hidden: undefined }), gym({ hidden: false })]).toEqual([['Your gym does not run it.'], ['Your gym does not run it.'], ['Your gym does not run it, and it cannot be brought in, because it is not the current version.']]);
  });
  test('a step whose workout sets no level says that, and that a level can have more contact', () => {
    const marks = { levelMarks: ['A', 'B', 'C'].map((level) => ({ level, authoringState: 'authored', mark: 'not_draft' })) };
    const drills = [at(2, null, { atLevel: null })];
    expect(stepOf(marks, null, drills)).toEqual(expect.objectContaining({
      title: 'Step 1: Slip and return, version 2, level not set in this workout',
      lines: ['Contact of the drill itself: Light technical contact. A level can have more contact, and more stop rules.', 'Your gym runs it.'] }));
    expect(stepOf({ levelMarks: [] }, null, drills)).toEqual(expect.objectContaining({ title: 'Step 1: Slip and return, version 2, no level', lines: ['Contact: Light technical contact.', 'Your gym runs it.'] }));
  });
  test('a contact level off the scale is not known', () => {
    expect(stepOf({}, 'B', [at(2, 'B', { atLevel: { asks: '', contactLevel: 'new' } })]).lines[0]).toBe('Contact: Light technical contact; at this level, not known.');
  });
  test('past a limit, with a part not known: at least that level, what was not checked, and the restriction', () => {
    const drawn = listed({ options: [], restriction: 'unreadable', pastALimit: [option({ spars: true, limits: limits({
      contactLevel: 'not_known', notOrdered: [{ reason: 'free_text_item' }], pastLimits: [{ limit: 'highest_allowed_stage', highestAllowedStage: 'none', optionLevel: 'controlled_sparring' }] }) })] });
    expect(drawn.pastALimit[0].lines).toEqual(expect.arrayContaining(['The highest stage set is “No contact”. This is at least “Controlled sparring”.', NOT_CHECKED.free_text_item[1],
      'It spars, so it will not be given out until the medical restrictions can be read.']));
  });
  test('a drill renamed between two versions: the newest name, and in a workout the step\'s own', () => {
    const drills = [at(1, 'B', { name: 'Old name' }), at(2, 'B', { name: 'New name' })];
    expect(why(first({ reasons: [{ via: 'easier_link', easierFor: 'slip' }] }, { drills }))).toBe('Recorded as an easier option for New name.');
    expect(why(listed({ drills, options: [workout({ workout: step({}, 'B', 1) })] }).options[0])).toBe('One of its steps is Old name.');
  });
  test('a version the gym no longer has: its name, contact and stop rules are not known, never none', () => {
    const gone = [{ lineage: 'slip', version: 2, level: 'B', held: null }];
    const NOT = ['Not known: your gym no longer has this version.'];
    expect(first({ name: null }, { drills: gone })).toEqual(expect.objectContaining({ title: 'A drill your gym no longer has, Standard (B)', stopRules: NOT }));
    expect(listed({ options: [workout()], drills: gone }).options[0].steps[0]).toEqual(expect.objectContaining({
      title: 'Step 1: a drill your gym no longer has, version 2, Standard (B)', stopRules: NOT, lines: ['Contact: not known.', 'Your gym runs it.'] }));
  });
  test('a drill with no stop rule written, or a blank one, says so beside the gym\'s', () => {
    for (const stopRules of [[], ['  ']]) expect(first({}, { drills: [{ lineage: 'slip', version: 2, level: 'B', held: held({ stopRules }) }] }).stopRules).toEqual(['None written for this drill.', 'Stop on any injury.']);
  });
  test('a contact level that is not known is said', () => {
    expect(first({ limits: limits({ contactLevel: 'not_known' }) }).lines).toContain('Contact: not known.');
  });
  test('by name in each list, whatever order the answer has, and something harder can be asked for a drill with a level', () => {
    const named = (name: string, over: Row = {}) => option({ key: name, name, ...over });
    const at = (demandLevel: string | null) => ({ identity: { kind: 'drill', lineage: 'slip', version: 2, demandLevel } });
    const drills = ['A', 'B', null].map((level) => ({ lineage: 'slip', version: 2, level, held: held() }));
    const past = { limits: limits({ pastLimits: [{ limit: 'max_hard_open_sessions_per_7_days', most: 1 }] }) };
    const drawn = listed({ drills, options: [named('Zig'), named('able', at('A')), workout({ name: 'Mid' }), named('None', at(null))], pastALimit: [named('Yaw', past), named('Box', past)] });
    expect([drawn.options.map((each) => each.title), drawn.pastALimit.map((each) => each.title)]).toEqual([['able, Easier (A)', 'Mid', 'None, no level', 'Zig, Standard (B)'], ['Box, Standard (B)', 'Yaw, Standard (B)']]);
    expect(drawn.drillsAtALevel).toEqual(['able, version 2, Easier (A)', 'Box, version 2, Standard (B)', 'Yaw, version 2, Standard (B)', 'Zig, version 2, Standard (B)']
      .map((words) => ({ words, sent: JSON.stringify({ lineage: 'slip', version: 2, demandLevel: words.startsWith('able') ? 'A' : 'B' }) })));
  });
});

describe('a stop', () => {
  const stop = (over: Row = {}) => ({ ok: true, listed: false, read_by_account_id: 'acct-1', reason: 'limits_not_set', missing: LIMIT_NAMES.map((name) => ({ limit: name, whereSet: WHERE_LIMIT_IS_SET[name] })), unreadable: [], ...over });
  test('says each limit that is missing, with where it is set', () => {
    const drawn = optionsInWords(stop(), READ_AT);
    expect(drawn).toEqual({ kind: 'stopped', readBy: 'acct-1', line: 'No options yet. A limit is not set for this athlete, who is under 18.', notRead: false, limits: expect.any(Array) });
    expect((drawn as { limits: unknown[] }).limits).toEqual(LIMIT_NAMES.map((name) => ({ text: expect.stringMatching(/: not set\.$/), href: WHERE_LIMIT_IS_SET[name] })));
  });
  test('and each that could not be read, as that', () => {
    const unreadable = [{ limit: 'supervision', whereSet: WHERE_LIMIT_IS_SET.supervision }];
    const both = optionsInWords(stop({ missing: [{ limit: 'highest_allowed_stage', whereSet: WHERE_LIMIT_IS_SET.highest_allowed_stage }], unreadable }), READ_AT) as { limits: Array<{ text: string }> };
    expect(both.limits.map((line) => line.text)).toEqual(['Highest stage: not set.', 'Supervision the coach requires: could not be read.']);
    expect(optionsInWords(stop({ reason: 'limits_unavailable', missing: [], unreadable }), READ_AT)).toEqual({
      kind: 'stopped', readBy: 'acct-1', line: 'No options now. A limit could not be read.', notRead: true, limits: [{ text: 'Supervision the coach requires: could not be read.', href: WHERE_LIMIT_IS_SET.supervision }] });
  });
  test.each<[string, Row]>([['a new reason', { reason: 'new' }], ['no limit', { missing: [] }], ['a new limit', { missing: [{ limit: 'new', whereSet: '/coach/x' }] }], ['another site', { missing: [{ limit: 'supervision', whereSet: 'https://example.com' }] }], ['another site, short', { missing: [{ limit: 'supervision', whereSet: '//example.com' }] }]])(
    '%s: not drawn', (_name, over) => { expect(optionsInWords(stop(over), READ_AT)).toBeNull(); });
});

const INCOMPLETE = 'is refused if that drill is not complete, for example with no stop rules or without all three levels.';
const TRIES = 'Your gym does not run Slip and return. Giving this out tries to bring it in. It is refused if this is not the current version, or is not complete, for example with no stop rules or without all three levels.';
describe('before an option is chosen', () => {
  const choosing = (drawn: DrawnOption) => { if (typeof drawn.choosing === 'string') throw new Error(drawn.choosing); return drawn.choosing; };
  const stops = (over: Row, rest: Row = {}) => choosing(first(over, rest)).stops;
  const workoutOf = (over: Row, version = 2, named = true) => ({ workout: { requiresCoachAuthorization: false, steps: [{ ordinal: 1, typed: false, drill: { lineage: 'slip', version, demandLevel: 'B', ...facts(over) } }] },
    drills: [{ lineage: 'slip', version, level: 'B', held: named ? held() : null }] });
  const workoutStops = (over: Row, version = 2, rest: Row = {}) => { const { workout: steps, drills } = workoutOf(over, version); return choosing(listed({ options: [workout({ workout: steps, ...rest })], drills }).options[0]).stops; };

  // Each where acceptImprovementOption refuses it, so no button is drawn for it.
  test('what cannot be chosen says why', () => {
    const drillAt = (level: string | null, over: Row | null = {}) => ({ drills: [{ lineage: 'slip', version: 2, level, held: over && held(over) }] });
    expect(first({ name: null }, drillAt('B', null)).choosing).toBe('Your gym no longer has it, so it cannot be chosen.');
    expect(first({ identity: { kind: 'drill', lineage: 'slip', version: 2, demandLevel: null } }, drillAt(null, { atLevel: null })).choosing).toBe('It has no level, so it cannot be chosen from this list.');
    expect(first({}, drillAt('B', { atLevel: null })).choosing).toBe('It no longer has this level, so it cannot be chosen.');
    expect(first({ limits: limits({ contactLevel: 'not_known' }) }).choosing).toBe('The contact level of some of it is not known, so it cannot be chosen from this list.');
    expect(listed({ options: [workout({ limits: limits({ contactLevel: 'not_known' }) })] }).options[0].choosing).toBe('The contact level of some of it is not known, so it cannot be chosen from this list.');
  });
  test.each<[GymStanding, Row, string[]]>([
    ['runs_this_version', {}, []],
    ['not_in_gym_drills_yet', {}, ['Your gym does not run it yet. Adopt it in the Drill Library before you give it out.']],
    ['runs_another_version', { gymVersion: 1 }, ['Your gym does not run this version of it, and only a version it runs can be given out.']],
    ['retired_by_gym', {}, ['Your gym has retired it. It has to be brought back in the Drill Library before you give this out.']],
    ['cannot_be_picked', { hidden: true }, ['Your gym does not run it and cannot bring it in, so this cannot be given out.']],
    ['cannot_be_picked', { hidden: false }, ['Your gym does not run it and cannot bring it in, so this cannot be given out.']],
  ])('a drill, %s %j: what stops it from being given out', (gym, over, said) => { expect(stops({ drill: facts({ gym, ...over }) })).toEqual(said); });
  test.each<[GymStanding, Row, string[]]>([
    ['runs_this_version', {}, []],
    ['not_in_gym_drills_yet', {}, [`Your gym does not run Slip and return yet. Giving this out brings it in, and ${INCOMPLETE}`]],
    ['runs_another_version', { gymVersion: 1 }, [`Your gym runs an older version of Slip and return. Giving this out brings in the version in this workout, and ${INCOMPLETE}`]],
    ['cannot_be_picked', { hidden: true }, [TRIES]], ['cannot_be_picked', { hidden: undefined }, [TRIES]],
    ['runs_another_version', { gymVersion: 3 }, ['Your gym runs a newer version of Slip and return than this workout has, so this cannot be given out from here.']],
    ['retired_by_gym', {}, ['Your gym has retired Slip and return. It has to be brought back in the Drill Library before you give this out.']],
    ['cannot_be_picked', { hidden: false }, ['Your gym does not run Slip and return and cannot bring it in, so this cannot be given out.']],
  ])('a step of a workout, %s %j: what stops the workout', (gym, over, said) => { expect(workoutStops({ gym, ...over })).toEqual(said); });
  test('of every step, and one thing said once', () => {
    const step = (ordinal: number, lineage: string, over: Row) => ({ ordinal, typed: false, drill: { lineage, version: 1, demandLevel: 'B', ...facts(over) } });
    const on = (lineage: string) => ({ lineage, version: 1, level: 'B', held: held({ name: `Name ${lineage}` }) });
    const steps = [step(1, 'one', {}), step(2, 'two', { needsCue: true }), step(3, 'two', { needsCue: true }), step(4, 'three', { gym: 'retired_by_gym', needsCue: true })];
    const { choosing } = listed({ options: [workout({ workout: { requiresCoachAuthorization: false, steps } })], drills: ['one', 'two', 'three'].map(on) }).options[0];
    expect((choosing as { stops: string[] }).stops).toEqual(['Name two has no coaching cue. It needs one before you give this out.', 'Your gym has retired Name three. It has to be brought back in the Drill Library before you give this out.']);
  });
  test('a missing cue, an older workout, and a medical restriction on what spars, or may', () => {
    expect(stops({ drill: facts({ needsCue: true }) })).toEqual(['It has no coaching cue. It needs one before you give this out.']);
    expect(workoutStops({ needsCue: true })).toEqual(['Slip and return has no coaching cue. It needs one before you give this out.']);
    for (const currentVersion of [2, null]) expect(workoutStops({}, 2, { currentVersion })).toEqual(['This is not the version in use, and only that one can be given out.']);
    const restriction = { message: 'Made-up words.' };
    expect(stops({ spars: true }, { restriction })).toEqual(['It spars, so it will not be given out while the medical restriction is in force.']);
    // Only a level the workout does not set can spar: giving it out does not ask about that one.
    expect(stops({ spars: null }, { restriction: 'unreadable' })).toEqual([]);
    expect(stops({ spars: false }, { restriction })).toEqual([]);
  });
  test('the limits it goes over, in the words of its own lines, and a minor without a 7-day number', () => {
    const drawn = listed({ options: [], pastALimit: [option({ limits: limits({ contactLevel: 'open_sparring', pastLimits: [{ limit: 'highest_allowed_stage', highestAllowedStage: 'conditioned', optionLevel: 'open_sparring' }], notOrdered: [{ reason: 'no_7_day_number' }] }) })] }).pastALimit[0];
    const words = 'The highest stage set is “Conditioned contact”. This is “Open sparring”.';
    expect([choosing(drawn).past, choosing(drawn).noSevenDayNumber, drawn.lines.includes(words)]).toEqual([[{ limit: 'highest_allowed_stage', words }], true, true]);
  });
  test('the limits as they are now, by name, with the row that is sent back, and what was set again', () => {
    const now = listed({ athleteIsMinor: true, changed: ['supervision'], limits: { ...(answer().limits as Row), supervision: limit('supervision', { row: 'row-9', value: 'A parent stays', setOn: '2026-10-30' }) } });
    expect([now.athleteIsMinor, now.changed, now.draftId, now.readBy]).toEqual([true, ['supervision'], 'd', 'acct-1']);
    expect(now.limitsNow.supervision).toEqual({ row: 'row-9', text: 'Supervision the coach requires: A parent stays (set October 30, 2026)', href: WHERE_LIMIT_IS_SET.supervision });
    expect(Object.entries(now.limitsNow).map(([name, { row }]) => [name, row]).sort()).toEqual(LIMIT_NAMES.map((name) => [name, name === 'supervision' ? 'row-9' : 'not_set']).sort());
  });
  test('a refusal to look first, in words; one this screen does not know is null', () => {
    const body = { limitRows: { supervision: 'row-9' }, changed: ['supervision'], toAnswer: ['supervision'], noSevenDayNumber: false, pastLimits: [{ limit: 'max_hard_open_sessions_per_7_days', most: 2 }] };
    expect(lookFirstInWords(body)).toEqual({ limitRows: { supervision: 'row-9' }, changed: ['supervision'], toAnswer: ['supervision'], noSevenDayNumber: false,
      past: [{ limit: 'max_hard_open_sessions_per_7_days', words: 'The limit is at most 2 hard or open sessions in any 7 days. With this, there would be more.' }] });
    for (const over of [{ changed: ['new'] }, { pastLimits: [{ limit: 'new' }] }, { limitRows: null }, { noSevenDayNumber: undefined }, { toAnswer: ['new'] }, { toAnswer: undefined }]) expect(lookFirstInWords({ ...body, ...over })).toBeNull();
  });
});

describe('an answer this screen does not know is never drawn', () => {
  const inOption = (over: Row): Row => ({ options: [option(over)] });
  test.each<[string, Row]>([
    ['no listed', { listed: undefined }], ['a figure for an order', { ordering: 'ranked' }], ['a new reason', inOption({ reasons: [{ via: 'new' }] })], ['no reason', inOption({ reasons: [] })],
    ['a new mark', inOption({ reasons: [{ via: 'skill_code', code: 'primary', mark: 'new' }] })], ['a word every object has', inOption({ reasons: [{ via: 'constructor' }] })],
    ['a new state of earlier work', inOption({ earlier: { state: 'new' } })], ['a new why', inOption({ earlier: { state: 'not_known', why: 'new' } })], ['recorded with no count', inOption({ earlier: { state: 'recorded', ...NO_COUNTS } })],
    ['a count that is not one', inOption({ earlier: { state: 'recorded', ...NO_COUNTS, delivered: '3' } })], ['a new standing', inOption({ drill: facts({ gym: 'new' }) })], ['hidden that is not yes or no', inOption({ drill: facts({ hidden: null }) })],
    ['no cue field', inOption({ drill: facts({ needsCue: undefined }) })], ['a new level', inOption({ identity: { kind: 'drill', lineage: 'slip', version: 2, demandLevel: 'D' } })], ['a new kind', inOption({ identity: { kind: 'food' } })],
    ['a new contact level', inOption({ limits: limits({ contactLevel: 'new' }) })], ['a new thing not checked', inOption({ limits: limits({ notOrdered: [{ reason: 'new' }] }) })],
    ['spars missing under a restriction', { ...inOption({ spars: undefined }), restriction: 'unreadable' }], ['past a limit, in the other list', inOption({ limits: limits({ pastLimits: [{ limit: 'supervision' }] }) })],
    ['not past one, under that heading', { pastALimit: [option()] }], ['a drill it gives no facts for', { drills: [] }], ['a stop rule it does not give', { gymStopRules: [] }], ['stop rules missing', { drills: [{ lineage: 'slip', version: 2, level: 'B', held: held({ stopRules: undefined }) }] }],
    ['a new note', { notes: [{ note: 'new' }] }], ['a limit missing', { limits: {} }], ['a limit too many', { limits: { ...(answer().limits as Row), new: limit('supervision') } }], ['a new limit changed', { changed: ['new'] }], ['no list of changes', { changed: undefined }], ['no askFor', { askFor: undefined }],
    ['a new hold', { hold: { scope: 'new', athlete_explanation: 'x', lift_condition_text: '' } }], ['no word on a hold', { hold: undefined }], ['no word on a restriction', { restriction: undefined }], ['no athlete', { athleteId: undefined }], ['no word on who read it', { read_by_account_id: undefined }], ['no list named', { draftId: '' }], ['no word on who is under 18', { athleteIsMinor: undefined }], ['no time', { createdAt: 'soon' }],
  ])('%s', (_name, over) => {
    expect(optionsInWords(answer(over), READ_AT)).toBeNull();
  });
  test('a stored limit with no value', () => {
    expect(optionsInWords(answer({ limits: { ...(answer().limits as Row), supervision: limit('supervision', { row: 'id' }) } }), READ_AT)).toBeNull();
  });
});

test('the words copied from the gather module are its own', () => {
  expect(COPIED_WORDS).toEqual(GATHER_WORDS);
});

test('no sentence ranks an option or says that work changed anything', () => {
  const RULED_OUT = /\b(best|better|worse|first choice|recommend\w*|rank\w*|improv\w*|helped|works?ed|proven?|safer?|average|rate)\b|%|[↑↓]/i;
  const drawn = [
    ...entries(REASONS).flatMap(([via, cases]) => cases.map(([row]) => first({ reasons: [{ via, ...row }] }))),
    ...entries(NOTES).map(([note, [row]]) => listed({ notes: [{ note, ...row }] })), ...entries(GYM).map(([gym]) => first({ drill: facts({ gym }) })),
    ...entries(EARLIER).map(([code]) => first({ earlier: { state: 'not_known', why: code, ...NO_COUNTS, unknown: 1 } })), ...entries(NOT_CHECKED).map(([reason, [row]]) => first({ limits: limits({ notOrdered: [{ reason, ...row }] }) })),
    ...entries(PAST).map(([code, [row]]) => listed({ options: [], pastALimit: [option({ limits: limits({ pastLimits: [{ limit: code, ...row }] }) })] })),
  ];
  expect(all(drawn).filter((line) => RULED_OUT.test(line))).toEqual([]);
  expect(all(drawn).length).toBeGreaterThan(400);
});

describe('a drill that is not on the list', () => {
  const libraryDrill = (id: string, state = 'operational', gymDrill: string | null = `gym-${id}`, over: Row = {}): { drill: Row; now: Row } => ({ drill: { drill_id: id, name: `Name ${id}`, ...over }, now: { state, operational_drill_id: gymDrill } });
  const library = (...all: Array<{ drill: Row; now: Row }>): Row => ({ drills: all.map(({ drill }) => drill), lifecycle: Object.fromEntries(all.map(({ drill, now }) => [drill.drill_id as string, now])) });
  const own = (id: string, over: Row = {}): Row => ({ drill_id: `gym-${id}`, reference_drill_id: id, name: 'The gym’s name', active: true, ...over });

  test('the gym\'s drills in the library\'s current version, by the library\'s name, with the gym\'s own where it is another; an older one beside them; the rest not at all', () => {
    const body = library(
      libraryDrill('zig'), libraryDrill('able'), libraryDrill('old', 'newer_version_available', 'gym-old-v1'), libraryDrill('same', 'newer_version_available', 'gym-same-v1'), libraryDrill('retired', 'retired'), libraryDrill('new', 'available', null),
      libraryDrill('resting', 'newer_version_available', 'gym-resting-v1'),
    );
    const gym = { items: [own('zig'), own('able', { needs_cue: true, name: 'Name able' }), own('old-v1'), own('same-v1', { name: 'Name same' }), own('retired', { active: false }), own('resting-v1', { active: false }), own('hidden'), { drill_id: 'typed', reference_drill_id: null, name: 'Typed', active: true }] };
    expect(gymDrillsInWords(body, gym)).toEqual({ drills: [{ id: 'able', name: 'Name able', here: '', needsCue: true }, { id: 'zig', name: 'Name zig', here: 'The gym’s name', needsCue: false }], older: ['Name old (your gym calls it The gym’s name)', 'Name same'] });
    expect(gymDrillsInWords({ drills: [], lifecycle: {} }, { items: [] })).toEqual({ drills: [], older: [] });
  });

  test('two of the gym\'s drills from one library drill: it has a cue when one of them has', () => {
    const gym = { items: [own('zig', { needs_cue: true }), own('zig', { drill_id: 'second', name: 'Another' }), own('zig', { drill_id: 'third', name: 'Name zig' })] };
    expect(gymDrillsInWords(library(libraryDrill('zig')), gym)?.drills).toEqual([{ id: 'zig', name: 'Name zig', here: 'The gym’s name; Another', needsCue: false }]);
  });

  test.each<[string, Row, Row]>([['no lifecycle', { drills: [] }, { items: [] }], ['a drill with no standing', { drills: [{ drill_id: 'x', name: 'X' }], lifecycle: {} }, { items: [] }],
    ['a drill with no name', library(libraryDrill('x', 'operational', null, { name: ' ' })), { items: [] }], ['no items', library(), {}], ['a gym drill that does not say if it runs', library(), { items: [{ drill_id: 'x' }] }]])('%s: not read', (_, body, gym) => {
    expect(gymDrillsInWords(body, gym)).toBeNull();
  });

  const at = (scale_level: string, contact_level: string, over: Row = {}): Row => ({ scale_level, contact_level, demand_description: `Asks ${scale_level}.`, authoring_state: 'authored', ...over });
  const detail = (over: Row = {}): Row => ({ drill: {
    drill_id: 'zig-3', lineage_id: 'zig', version: 3, superseded_at: null, name: 'Zig', contact_level: 'light_technical', requires_coach_authorization: false, stop_rules: [{ condition_text: 'Stop if they turn away.' }],
    scale_levels: [at('C', 'open_sparring'), at('A', 'light_technical')], field_drafts: { scale_levels: { A: false, C: true } }, ...over,
  } });
  const words = (over: Row = {}, needsCue = false, rest: Row = {}) => (pickedDrillInWords(detail(over), needsCue, listed(rest)) as Array<{ option: DrawnOption }>).map((each) => each.option);

  test('each level, easier first: its contact, what it asks, its stop rules with the gym\'s for that contact, and what is sent', () => {
    const lines = (contact: string, asks: string, mark: string[]) => ['Drill, version 3.', `Contact: ${contact}.`, `At this level: ${asks}`, 'Your gym runs it.', ...mark];
    expect(pickedDrillInWords(detail(), false, listed())).toEqual([
      { level: 'Easier (A)', option: {
        key: '["zig",3,"A"]', title: 'Zig, Easier (A)', steps: [], lines: lines('Light technical contact', 'Asks A.', []), stopRules: ['Stop if they turn away.', 'Stop on any injury.'],
        choosing: { option: { kind: 'drill', lineage: 'zig', version: 3, demandLevel: 'A' }, notCompared: true, past: [], noSevenDayNumber: false, stops: [] },
      } },
      { level: 'Harder (C)', option: {
        key: '["zig",3,"C"]', title: 'Zig, Harder (C)', steps: [], lines: lines('Open sparring', 'Asks C.', [`The text of Harder (C): ${AI_DRAFT_MARK}.`]),
        stopRules: ['Stop if they turn away.', 'Stop on any injury.', 'Not for this drill.'],
        choosing: { option: { kind: 'drill', lineage: 'zig', version: 3, demandLevel: 'C' }, notCompared: true, past: [], noSevenDayNumber: false, stops: [] },
      } },
    ]);
  });

  test('a gym rule for the drill\'s own contact holds at a level that asks for less', () => {
    const rest = { gymStopRules: [{ id: 'light', text: 'Stop if it gets hard.', contactLevels: ['light_technical'] }, { id: 'open', text: 'Not here.', contactLevels: ['open_sparring'] }] };
    expect(words({ scale_levels: [at('A', 'none')] }, false, { ...rest, drills: [{ lineage: 'slip', version: 2, level: 'B', held: held({ gymStopRules: [] }) }] })[0].stopRules).toEqual(['Stop if they turn away.', 'Stop if it gets hard.']);
  });

  test('one that is not the current version by now, which still answers by its id: said so', () => {
    expect(pickedDrillInWords(detail({ superseded_at: '2026-11-02T10:00:00.000Z' }), false, listed())).toBe('moved_on');
  });

  test('a level below the drill\'s own contact: the contact is the drill\'s, as on the list and as a limit is compared', () => {
    expect(words({ contact_level: 'open_sparring', scale_levels: [at('A', 'light_technical')] })[0].lines).toContain('Contact: Open sparring.');
  });

  test('a medical restriction that could not be read is said too', () => {
    const line = 'It spars, so it will not be given out until the medical restrictions can be read.';
    const [, harder] = words({}, false, { restriction: 'unreadable' });
    expect([harder.lines.includes(line), (harder.choosing as { stops: string[] }).stops]).toEqual([true, [line]]);
  });

  test.each<[string, Row, Row, string]>([
    ['a text nobody wrote yet', { authoring_state: 'scaffold_needs_coach_review' }, { A: false }, AI_DRAFT_MARK],
    ['a mark that says it was not checked', {}, { A: null }, DRAFT_NOT_CHECKED],
  ])('%s: said', (_, level, marks, mark) => {
    expect(words({ scale_levels: [at('A', 'none', level)], field_drafts: { scale_levels: marks } })[0].lines).toContain(`The text of Easier (A): ${mark}.`);
  });

  test('no cue, authorization, a text nobody checked, no stop rule written', () => {
    const [option] = words({ requires_coach_authorization: true, stop_rules: [{ condition_text: ' ' }], scale_levels: [at('A', 'none')], field_drafts: undefined }, true);
    expect(option.lines).toEqual(expect.arrayContaining(['It has no coaching cue. It needs one before it can be used.', 'Coach authorization required.', `The text of Easier (A): ${DRAFT_NOT_CHECKED}.`]));
    expect([option.stopRules, (option.choosing as { stops: string[] }).stops]).toEqual([['None written for this drill.', 'Stop on any injury.'], ['It has no coaching cue. It needs one before you give this out.']]);
  });

  test('a medical restriction: said at the level that spars, and at each when the drill itself does', () => {
    const line = 'It spars, so it will not be given out while the medical restriction is in force.';
    const said = (over: Row, rest: Row) => words(over, false, rest).map((option) => [option.lines.includes(line), (option.choosing as { stops: string[] }).stops]);
    expect(said({}, { restriction: { message: 'Made-up words.' } })).toEqual([[false, []], [true, [line]]]);
    expect(said({ contact_level: 'controlled_sparring' }, { restriction: { message: 'Made-up words.' } })).toEqual([[true, [line]], [true, [line]]]);
    expect(said({}, {})).toEqual([[false, []], [false, []]]);
    expect([SPARRING, LADDER]).toEqual([GATED_CONTACT_LEVELS, CONTACT_STAGES]);
  });

  test('a level that is on the list is chosen there; the same drill at another level, here', () => {
    const on = [option({ identity: { kind: 'drill', lineage: 'zig', version: 3, demandLevel: 'A' } })];
    const rest = { options: on, drills: [{ lineage: 'zig', version: 3, level: 'A', held: held() }] };
    expect(words({}, false, rest).map(({ choosing }) => typeof choosing === 'string' ? choosing : 'here')).toEqual(['This is on the list above. Choose it there.', 'here']);
  });

  test.each<[string, Row]>([['no drill', { drill: null }], ['a new contact level', detail({ contact_level: 'new' })], ['a new one at a level', detail({ scale_levels: [at('A', 'new')] })], ['a new level', detail({ scale_levels: [at('D', 'none')] })],
    ['no word on whether it is current', detail({ superseded_at: undefined })], ['no stop rules', detail({ stop_rules: null })], ['no levels', detail({ scale_levels: undefined })], ['no word on authorization', detail({ requires_coach_authorization: null })]])('%s: not read', (_, body) => {
    expect(pickedDrillInWords(body, false, listed())).toBeNull();
  });
});
