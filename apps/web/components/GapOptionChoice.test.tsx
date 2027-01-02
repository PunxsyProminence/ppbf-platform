/** @jest-environment jsdom */

// Choosing an option, and ending the list without one (slice 15c-2a), through the card: nothing is answered for the coach,
// a limit that changed is read again and asked about again, and one save is one save, whatever becomes of its answer.

import '@testing-library/jest-dom';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Activity, type ComponentProps } from 'react';

import { LIMIT_NAMES, type LimitName, WHERE_LIMIT_IS_SET } from '@/src/server/pilot/improvementLimits';
import { ACCEPT_REASONS, CLOSE_REASONS } from '@/src/server/pilot/improvementReasons';

import { GapOptions as Card } from './GapOptions';
import { useOptionCards } from './optionCards';

// The limits' names are read from their module; its database client is not.
jest.mock('@/src/server/pilot/db', () => ({}));

/** The card as the page draws it, with what the cards of one page share. */
function GapOptions(props: Omit<ComponentProps<typeof Card>, 'cards'>) {
  return <Card {...props} cards={useOptionCards(props.athleteId)} />;
}

type Row = Record<string, unknown>;
const HEAT = 'heat_exposure_minutes_per_session';
const SUPERVISION = 'supervision';
const STAGE = 'highest_allowed_stage';
const DAYS = 'max_hard_open_sessions_per_7_days';
const SET: Partial<Record<LimitName, unknown>> = { [HEAT]: 20, [SUPERVISION]: 'A parent stays', [STAGE]: 'conditioned', [DAYS]: 2 };
/** Each limit: not set, or set in the named row with the words above. */
const limitsOf = (rows: Partial<Record<LimitName, string>> = {}, values: Partial<Record<LimitName, unknown>> = {}) => Object.fromEntries(LIMIT_NAMES.map((name) => [name, {
  row: rows[name] ?? 'not_set', value: rows[name] && rows[name] !== 'not_read' ? values[name] ?? SET[name] : null, setOn: rows[name] && rows[name] !== 'not_read' ? '2026-10-30' : null, setByRole: null, whereSet: WHERE_LIMIT_IS_SET[name],
}]));
const facts = (over: Row = {}): Row => ({ gym: 'runs_this_version', hidden: false, gymVersion: 1, needsCue: false, assignable: true, requiresCoachAuthorization: false, levelMarks: [], ...over });
const option = (name: string, over: Row = {}): Row => ({
  key: name, name, spars: false, identity: { kind: 'drill', lineage: `l-${name}`, version: 1, demandLevel: 'B' }, currentVersion: 1, otherVersionsListed: [], reasons: [{ via: 'earlier_work' }],
  earlier: { state: 'not_tried_yet' }, limits: { contactLevel: 'none', status: 'clear', pastLimits: [], notOrdered: [], toConfirm: [] }, workout: null, drill: facts(), ...over,
});
const limited = (over: Row) => ({ limits: { contactLevel: 'open_sparring', status: 'past_limit', pastLimits: [], notOrdered: [], toConfirm: [], ...over } });
const PAST_DAYS = { limit: DAYS, most: 2 };
const PAST_STAGE = { limit: STAGE, highestAllowedStage: 'conditioned', optionLevel: 'open_sparring' };
const DAYS_WORDS = 'The limit is at most 2 hard or open sessions in any 7 days. With this, there would be more.';
const list = (over: Row = {}): Row => {
  const options = (over.options ?? [option('Able'), option('Zig')]) as Row[];
  const all = [...options, ...((over.pastALimit ?? []) as Row[])];
  return {
    ok: true, listed: true, read_by_account_id: 'acct-1', created: true, draftId: 'draft-1', athleteId: 'ath-1', createdAt: '2026-11-02T17:04:00.000Z', askedOn: '2026-11-02', ordering: 'unordered',
    athleteIsMinor: false, askFor: [], notes: [], harderThan: null, pastALimit: [], changed: [], gymStopRules: [], hold: null, restriction: null, limits: limitsOf(),
    drills: all.map(({ name, identity }) => ({ lineage: (identity as Row).lineage, version: 1, level: 'B', held: { name, contactLevel: 'none', atLevel: { asks: 'Made up.', contactLevel: 'none' }, stopRules: ['Made-up stop rule'], gymStopRules: [] } })), ...over, options,
  };
};
const rowsOf = (rows: Partial<Record<LimitName, string>> = {}) => Object.fromEntries(LIMIT_NAMES.map((name) => [name, rows[name] ?? 'not_set']));
const SAVED = { ok: true, created: true, acceptanceId: 'a', draftId: 'draft-1', decisionId: 'x', reason: null, acceptedOn: '2026-11-03', option: {}, standing: [] };
const toConfirm = (over: Row = {}): Row => ({ error: 'Look.', code: 'IMPROVEMENT_OPTION_TO_CONFIRM', limitRows: rowsOf(), changed: [], pastLimits: [], toAnswer: [], noSevenDayNumber: false, ...over });

interface Asked { path: string; method: string; body: Row; signal: AbortSignal; reply: (status: number, body: unknown) => Promise<void>; lose: () => Promise<void> }
let asked: Asked[];
beforeEach(() => {
  asked = [];
  global.fetch = jest.fn((input: RequestInfo | URL, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
    asked.push({
      path: String(input).replace(/^.*\/api\/pilot\/shadow\/options/, ''), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) as Row : {}, signal: init.signal!,
      reply: (status, body) => act(async () => { resolve({ ok: status < 400, status, json: async () => body } as Response); }), lose: () => act(async () => { reject(new TypeError('gone')); }),
    });
  })) as unknown as typeof fetch;
});
afterEach(cleanup);

const NAMES = [{ behaviour_key: 'bk_slip', label: 'Slips the jab' }];
const props = (over: Partial<ComponentProps<typeof GapOptions>> = {}) => ({ athleteId: 'ath-1', gapId: 'gap-1', gapName: 'Made-up gap', behaviours: NAMES, ...over });
const last = () => asked.at(-1)!;
const tap = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const SHOW = 'Show options: Made-up gap';
const CHOOSE = 'Choose this: Able, Standard (B)';
const SAVE = 'Save this choice: Able, Standard (B)';
const AGAIN = 'Send it again';
const CLOSE = 'Close this list: Made-up gap';
const OTHER = 'Pick another drill: Made-up gap';
const pick = (value: string) => act(async () => { fireEvent.change(screen.getByLabelText('What to work on: Made-up gap'), { target: { value } }); });
/** The card, with a list on it. */
async function withList(over: Row = {}, target = 'behaviour:bk_slip') {
  const drawn = render(<GapOptions {...props()} />);
  await pick(target);
  await tap(SHOW);
  await last().reply(200, list(over));
  asked = [];
  return drawn;
}
async function choosing(over: Row = {}) { const drawn = await withList(over); await tap(CHOOSE); return drawn; }
const type = (label: string, value: string) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });
const WORK = 'What you will work on';
const EXPECT = 'What you expect from it';
const tick = (label: string) => act(async () => { fireEvent.click(screen.getByLabelText(label)); });
const SEEN = 'I have seen this';
const said = () => screen.getAllByRole('status').map((each) => each.textContent).at(-1);
const buttons = () => screen.getAllByRole('button').map((each) => each.getAttribute('aria-label') ?? each.textContent);
const NOT_KNOWN = 'No clear answer came back, so it is not known whether this was saved. Press “Send it again” to find out. It is saved once. If that never answers, reload the page. It may have been saved.';
const LOOK_FIRST = 'Nothing was saved yet. This athlete’s limits were read again. Look at what is asked here, then press again.';

test('one option: the words filled in, no reason picked, and everything the list showed goes with it', async () => {
  await withList();
  expect(buttons()).toEqual([SHOW, CHOOSE, 'Choose this: Zig, Standard (B)', OTHER, CLOSE]);
  expect(screen.getAllByRole('button').map((each) => each.textContent)).toEqual(['Show options', 'Choose this', 'Choose this', 'Pick another drill', 'Close this list']);
  expect(screen.queryByLabelText(WORK)).toBeNull();
  await tap(CHOOSE);
  expect([screen.getByLabelText(WORK), screen.getByLabelText(EXPECT)].map((each) => (each as HTMLTextAreaElement).value)).toEqual(['Work on Slips the jab with Able, Standard (B).', 'Better readings on Slips the jab.']);
  expect(Object.values(ACCEPT_REASONS).map((name) => screen.getByRole('button', { name }).getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false']);
  expect(screen.getByText('Choosing ends this list. For another option you ask for a new list.')).toBeVisible();
  const form = within(screen.getAllByRole('article')[0]);
  expect([asked, form.queryAllByRole('checkbox').length, form.queryAllByRole('radio').length]).toEqual([[], 0, 0]);
  await tap(SAVE);
  expect(asked.map(({ path, method, body }) => [path, method, body])).toEqual([['/accept', 'POST', {
    made_by_account_id: 'acct-1', draftId: 'draft-1', requestKey: expect.stringMatching(/^answer-[0-9a-f]{32}$/), option: { kind: 'drill', lineage: 'l-Able', version: 1, demandLevel: 'B' }, limitRows: rowsOf(), confirmations: [],
    withoutSevenDayNumber: false, recommendationText: 'Work on Slips the jab with Able, Standard (B).', expectedOutcome: 'Better readings on Slips the jab.', reason: null,
  }]]);
  await last().reply(200, SAVED);
  // The list stays, with no other button on it; what was saved is said where the form was, and has the keyboard.
  const line = screen.getByText('Chosen on November 3, 2026: Able, Standard (B). Nothing has been given out yet. It is under “Chosen, not given out yet”, above the gaps.');
  expect([document.activeElement === line, buttons(), screen.getAllByRole('article').length]).toEqual([true, [SHOW], 2]);
  expect(within(screen.getAllByRole('article')[0]).getByText(line.textContent!)).toBeVisible();
});

test('the words and the reason the coach put in are what is sent; a second tap takes a reason off', async () => {
  await choosing();
  await type(WORK, 'Slip, then hands up.');
  await type(EXPECT, 'Hands stay up after the slip.');
  await tap(ACCEPT_REASONS.done_it_before);
  await tap(ACCEPT_REASONS.right_level_now);
  expect(screen.getByRole('button', { name: ACCEPT_REASONS.done_it_before })).toHaveAttribute('aria-pressed', 'false');
  await tap(SAVE);
  expect(last().body).toEqual(expect.objectContaining({ recommendationText: 'Slip, then hands up.', expectedOutcome: 'Hands stay up after the slip.', reason: 'right_level_now' }));
  cleanup();
  await choosing();
  await tap(ACCEPT_REASONS.done_it_before);
  await tap(ACCEPT_REASONS.done_it_before);
  await tap(SAVE);
  expect(last().body.reason).toBeNull();
});

test('energy is worked on as energy, and an empty text is asked for before anything is sent', async () => {
  await withList({}, 'energy');
  await tap(CHOOSE);
  expect(screen.getByLabelText(WORK)).toHaveValue('Work on energy with Able, Standard (B).');
  for (const label of [WORK, EXPECT]) {
    await type(label, '  ');
    await tap(SAVE);
    expect([said(), asked]).toEqual(['Write what you will work on and what you expect from it first.', []]);
    await type(label, 'Something');
  }
  await tap(SAVE);
  expect(asked.length).toBe(1);
});

test('one form at a time, and the same button puts it away', async () => {
  await choosing();
  await tap('Choose this: Zig, Standard (B)');
  expect(screen.getAllByLabelText(WORK).map((each) => (each as HTMLTextAreaElement).value)).toEqual(['Work on Slips the jab with Zig, Standard (B).']);
  expect(screen.getByRole('button', { name: CHOOSE })).toHaveAttribute('aria-expanded', 'false');
  await tap('Choose this: Zig, Standard (B)');
  expect(screen.queryByLabelText(WORK)).toBeNull();
});

test('what accepting refuses has no button, and says why', async () => {
  const noLevel = option('Able', { identity: { kind: 'drill', lineage: 'l-Able', version: 1, demandLevel: null } });
  const notKnown = option('Words', { identity: { kind: 'workout', lineage: 'w', version: 1, demandLevel: null }, drill: null, ...limited({ contactLevel: 'not_known', status: 'not_ordered' }), workout: { requiresCoachAuthorization: false, steps: [{ ordinal: 1, typed: true, drill: null }] } });
  await withList({ options: [noLevel, notKnown], drills: [{ lineage: 'l-Able', version: 1, level: null, held: { name: 'Able', contactLevel: 'none', atLevel: null, stopRules: [], gymStopRules: [] } }] });
  expect(buttons()).toEqual([SHOW, OTHER, CLOSE]);
  expect(screen.getByText('It has no level, so it cannot be chosen from this list.')).toBeVisible();
  expect(screen.getByText('The contact level of some of it is not known, so it cannot be chosen from this list.')).toBeVisible();
});

test('before the press the form says what stops it from being given out, and refuses nothing for it', async () => {
  await choosing({ options: [option('Able', { spars: true, drill: facts({ gym: 'not_in_gym_drills_yet', needsCue: true }) })], restriction: { message: 'Made-up restriction.' } });
  const form = within(screen.getByRole('article'));
  expect(form.getByText('Before it can be given out')).toBeVisible();
  for (const words of ['Your gym does not run it yet. Adopt it in the Drill Library before you give it out.', 'It has no coaching cue. It needs one before you give this out.']) expect(form.getByText(words)).toBeVisible();
  expect(form.getAllByText('It spars, so it will not be given out while the medical restriction is in force.')).toHaveLength(2);
  await tap(SAVE);
  expect(asked.length).toBe(1);
  // Still there after a refusal and another look.
  const rows = { [STAGE]: 'cap-2' };
  await last().reply(409, toConfirm({ limitRows: rowsOf(rows), pastLimits: [PAST_STAGE] }));
  await last().reply(200, list({ limits: limitsOf(rows), options: [option('Able', { spars: true, drill: facts({ gym: 'not_in_gym_drills_yet', needsCue: true }) })], restriction: { message: 'Made-up restriction.' } }));
  expect(within(screen.getByRole('article')).getByText('Before it can be given out')).toBeVisible();
  expect(within(screen.getByRole('article')).getByText('It has no coaching cue. It needs one before you give this out.')).toBeVisible();
});

describe('what only the coach can answer', () => {
  const SETS = { [HEAT]: 'heat-1', [SUPERVISION]: 'sup-1' };
  const fits = (limit: string, answer: string) => act(async () => { fireEvent.click(within(screen.getByRole('group', { name: new RegExp(`^${limit}`) })).getByLabelText(answer)); });

  test('heat and supervision, for a minor: each asked with the limit beside it, nothing picked, and nothing sent until both are answered', async () => {
    await choosing({ athleteIsMinor: true, limits: limitsOf(SETS) });
    expect(screen.getByRole('group', { name: 'Supervision the coach requires: A parent stays (set October 30, 2026). Does this option fit it?' })).toBeVisible();
    expect(screen.getAllByRole('radio').map((each) => (each as HTMLInputElement).checked)).toEqual([false, false, false, false]);
    expect(screen.queryByText(/The app cannot check this option against it/)).toBeNull();
    await fits('Heat', 'It fits');
    await tap(SAVE);
    expect([said(), asked]).toEqual(['Answer each limit above first. Nothing was sent.', []]);
    await fits('Supervision', 'It does not fit');
    expect(screen.getAllByRole('radio').map((each) => (each as HTMLInputElement).checked)).toEqual([true, false, false, true]);
    await tap(SAVE);
    expect(last().body).toEqual(expect.objectContaining({ limitRows: rowsOf(SETS), confirmations: [{ limit: HEAT, answer: 'fits' }, { limit: SUPERVISION, answer: 'does_not_fit' }] }));
  });
  test('for an adult the same limits are shown, and nothing is asked', async () => {
    await choosing({ limits: limitsOf(SETS) });
    expect(screen.queryAllByRole('radio')).toEqual([]);
    const form = within(screen.getAllByRole('article')[0]);
    expect(form.getByText('Supervision the coach requires: A parent stays (set October 30, 2026). The app cannot check this option against it.')).toBeVisible();
    expect(form.getByText(/^Heat exposure — minutes per session: 20 /)).toBeVisible();
    await tap(SAVE);
    expect(last().body).toEqual(expect.objectContaining({ limitRows: rowsOf(SETS), confirmations: [] }));
  });
  test('a heat limit that could not be read is not shown as one to fit', async () => {
    await choosing({ limits: limitsOf({ [HEAT]: 'not_read' }) });
    expect(within(screen.getAllByRole('article')[0]).queryByText(/Heat exposure/)).toBeNull();
  });
  test('a limit the option goes over, the 7-day count too: seen first, for an adult as well', async () => {
    const rows = { [STAGE]: 'cap-1', [DAYS]: 'cap-1' };
    await choosing({ options: [], pastALimit: [option('Able', limited({ pastLimits: [PAST_STAGE, PAST_DAYS] }))], limits: limitsOf(rows) });
    expect(screen.getAllByLabelText(SEEN)).toHaveLength(2);
    await act(async () => { fireEvent.click(screen.getAllByLabelText(SEEN)[0]); });
    await tap(SAVE);
    expect(asked).toEqual([]);
    await act(async () => { fireEvent.click(screen.getAllByLabelText(SEEN)[1]); });
    await tap(SAVE);
    expect(last().body).toEqual(expect.objectContaining({ limitRows: rowsOf(rows), confirmations: [{ limit: STAGE, answer: 'confirmed' }, { limit: DAYS, answer: 'confirmed' }] }));
  });
  test('a tick taken off again is no answer', async () => {
    await choosing({ options: [], pastALimit: [option('Able', limited({ pastLimits: [PAST_DAYS] }))], limits: limitsOf({ [DAYS]: 'cap-1' }) });
    await tick(SEEN);
    await tick(SEEN);
    await tap(SAVE);
    expect(asked).toEqual([]);
  });
  const noNumber = { options: [option('Able', limited({ status: 'not_ordered', notOrdered: [{ reason: 'no_7_day_number' }] }))] };
  test('a minor, sparring and no 7-day number: where it is set, and a tick to go on without it', async () => {
    await choosing({ ...noNumber, athleteIsMinor: true });
    expect(within(screen.getByRole('article')).getByRole('link', { name: 'Where it is set' })).toHaveAttribute('href', WHERE_LIMIT_IS_SET[DAYS]);
    await tap(SAVE);
    expect(asked).toEqual([]);
    await tick('Go on without that number');
    await tap(SAVE);
    expect(last().body).toEqual(expect.objectContaining({ withoutSevenDayNumber: true, confirmations: [] }));
  });
  test('not asked of anyone else: the number is set by now, or the athlete is not under 18', async () => {
    for (const over of [{ athleteIsMinor: true, limits: limitsOf({ [DAYS]: 'cap-2' }), changed: [DAYS] }, { athleteIsMinor: false }]) {
      await choosing({ ...noNumber, ...over });
      expect(screen.queryByLabelText('Go on without that number')).toBeNull();
      await tap(SAVE);
      expect(last().body.withoutSevenDayNumber).toBe(false);
      cleanup();
    }
  });
});

describe('look first', () => {
  test('a limit changed: the list is read again, what changed is shown as it is now, and the rows that were shown are sent, never the refusal\'s', async () => {
    await choosing();
    await type(WORK, 'My own words.');
    await tap(SAVE);
    const first = last().body;
    await last().reply(409, toConfirm({ limitRows: rowsOf({ [STAGE]: 'cap-2', [DAYS]: 'cap-2' }), changed: [STAGE, DAYS], pastLimits: [PAST_DAYS] }));
    expect([last().path, last().method, said(), screen.getByRole('button', { name: SAVE }).getAttribute('aria-disabled')]).toEqual(['?draftId=draft-1', 'GET', 'Nothing was saved yet. Reading this athlete’s limits again...', 'true']);
    await last().reply(200, list({ limits: limitsOf({ [STAGE]: 'cap-2', [DAYS]: 'cap-2' }), changed: [STAGE, DAYS] }));
    const form = within(screen.getAllByRole('article')[0]);
    expect([said(), (screen.getByLabelText(WORK) as HTMLTextAreaElement).value]).toEqual([LOOK_FIRST, 'My own words.']);
    for (const words of ['Changed since you looked', 'Highest stage: Conditioned contact (set October 30, 2026)', 'It goes over a limit a coach set', DAYS_WORDS]) expect(form.getByText(words)).toBeVisible();
    await tap(SAVE);
    expect(said()).toBe('Answer each limit above first. Nothing was sent.');
    await tick(SEEN);
    await tap(SAVE);
    expect(last().body).toEqual({ ...first, requestKey: expect.stringMatching(/^answer-/), limitRows: rowsOf({ [STAGE]: 'cap-2', [DAYS]: 'cap-2' }), confirmations: [{ limit: DAYS, answer: 'confirmed' }] });
    await last().reply(200, SAVED);
    expect(screen.getByText(/^Chosen on November 3, 2026/)).toBeVisible();
  });

  test('a limit the form asks nothing about changed: it is still named', async () => {
    const CUT = 'weight_cut_max_percent_body_weight';
    await choosing();
    await tap(SAVE);
    await last().reply(409, toConfirm({ limitRows: rowsOf({ [CUT]: 'w-1' }), changed: [CUT] }));
    await last().reply(200, list({ limits: limitsOf({ [CUT]: 'w-1' }, { [CUT]: 2 }), changed: [CUT] }));
    const form = within(screen.getAllByRole('article')[0]);
    expect([form.getByText('Changed since you looked'), form.getByText(/: 2 \(set October 30, 2026\)$/)]).toHaveLength(2);
  });

  test('it changes once more: the answer about the first change is gone, and it is asked again', async () => {
    await choosing();
    for (const row of ['cap-2', 'cap-3']) {
      await tap(SAVE);
      await last().reply(409, toConfirm({ limitRows: rowsOf({ [DAYS]: row }), changed: [DAYS], pastLimits: [PAST_DAYS] }));
      await last().reply(200, list({ limits: limitsOf({ [DAYS]: row }), changed: [DAYS] }));
      expect(screen.getByLabelText(SEEN)).not.toBeChecked();
      await tick(SEEN);
    }
    await tap(SAVE);
    expect(last().body).toEqual(expect.objectContaining({ limitRows: rowsOf({ [DAYS]: 'cap-3' }), confirmations: [{ limit: DAYS, answer: 'confirmed' }] }));
  });

  test('a limit set again between the refusal and the read: what the refusal said is not put to the coach, and the next press asks', async () => {
    await choosing();
    await tap(SAVE);
    await last().reply(409, toConfirm({ limitRows: rowsOf({ [DAYS]: 'cap-2' }), changed: [DAYS], pastLimits: [PAST_DAYS] }));
    await last().reply(200, list({ limits: limitsOf({ [DAYS]: 'cap-3' }, { [DAYS]: 5 }), changed: [DAYS] }));
    expect([screen.queryByLabelText(SEEN), screen.queryByText(DAYS_WORDS)]).toEqual([null, null]);
    await tap(SAVE);
    expect(last().body).toEqual(expect.objectContaining({ limitRows: rowsOf({ [DAYS]: 'cap-3' }), confirmations: [] }));
  });

  test('a limit the list said it goes over, set again since: what the list said is about the old one, and is not asked', async () => {
    await choosing({ options: [], pastALimit: [option('Able', limited({ pastLimits: [PAST_DAYS] }))], limits: limitsOf({ [DAYS]: 'cap-2' }, { [DAYS]: 5 }), changed: [DAYS] });
    expect(screen.queryByLabelText(SEEN)).toBeNull();
    await tap(SAVE);
    expect(last().body).toEqual(expect.objectContaining({ limitRows: rowsOf({ [DAYS]: 'cap-2' }), confirmations: [] }));
  });

  test('a limit the list said it goes over that cannot be read now: not asked, since nobody can say what it is', async () => {
    await choosing({ options: [], pastALimit: [option('Able', limited({ pastLimits: [PAST_DAYS] }))], limits: limitsOf({ [DAYS]: 'not_read' }) });
    expect(screen.queryByLabelText(SEEN)).toBeNull();
  });

  test('one limit named by the list and by the refusal, not changed: asked once', async () => {
    const rows = { [STAGE]: 'cap-1', [DAYS]: 'cap-1', [SUPERVISION]: 's-1' };
    await choosing({ options: [], pastALimit: [option('Able', limited({ pastLimits: [PAST_DAYS] }))], limits: limitsOf(rows) });
    await tick(SEEN);
    await tap(SAVE);
    await last().reply(409, toConfirm({ limitRows: rowsOf({ ...rows, [SUPERVISION]: 's-2' }), changed: [SUPERVISION], pastLimits: [PAST_DAYS] }));
    await last().reply(200, list({ options: [], pastALimit: [option('Able', limited({ pastLimits: [PAST_DAYS] }))], limits: limitsOf({ ...rows, [SUPERVISION]: 's-2' }), changed: [SUPERVISION] }));
    expect(screen.getAllByLabelText(SEEN)).toHaveLength(1);
    expect(screen.getByLabelText(SEEN)).toBeChecked();
  });

  test('a minor\'s heat limit changed: the answer about the old one is gone, and the one about supervision stays', async () => {
    const before = { [HEAT]: 'heat-1', [SUPERVISION]: 'sup-1' };
    const now = { ...before, [HEAT]: 'heat-2' };
    await choosing({ athleteIsMinor: true, limits: limitsOf(before) });
    for (const at of [0, 2]) await act(async () => { fireEvent.click(screen.getAllByRole('radio')[at]); });
    await tap(SAVE);
    await last().reply(409, toConfirm({ limitRows: rowsOf(now), changed: [HEAT], toAnswer: [HEAT] }));
    await last().reply(200, list({ athleteIsMinor: true, limits: limitsOf(now, { [HEAT]: 5 }), changed: [HEAT] }));
    expect(screen.getAllByRole('radio').map((each) => (each as HTMLInputElement).checked)).toEqual([false, false, true, false]);
    expect(screen.getByRole('group', { name: /^Heat exposure — minutes per session: 5 / })).toBeVisible();
  });

  test('two limits, one after the other: both stay asked, with the answer each has, and both go', async () => {
    const rows = { [STAGE]: 'cap-2', [DAYS]: 'cap-2' };
    await choosing();
    await tap(SAVE);
    await last().reply(409, toConfirm({ limitRows: rowsOf(rows), changed: [STAGE, DAYS], pastLimits: [PAST_STAGE] }));
    await last().reply(200, list({ limits: limitsOf(rows), changed: [STAGE, DAYS] }));
    await tick(SEEN);
    await tap(SAVE);
    // Sessions were logged meanwhile. The refusal names only what was not answered.
    await last().reply(409, toConfirm({ limitRows: rowsOf(rows), pastLimits: [PAST_DAYS] }));
    await last().reply(200, list({ limits: limitsOf(rows), changed: [STAGE, DAYS] }));
    expect(screen.getAllByLabelText(SEEN).map((each) => [(each as HTMLInputElement).checked, document.getElementById(each.getAttribute('aria-describedby')!)?.textContent])).toEqual([
      [true, 'The highest stage set is “Conditioned contact”. This is “Open sparring”.'], [false, DAYS_WORDS]]);
    await act(async () => { fireEvent.click(screen.getAllByLabelText(SEEN)[1]); });
    await tap(SAVE);
    expect(last().body.confirmations).toEqual([{ limit: STAGE, answer: 'confirmed' }, { limit: DAYS, answer: 'confirmed' }]);
    // And when that limit is another one by now, what was said of the old one is gone.
    await last().reply(409, toConfirm({ limitRows: rowsOf({ ...rows, [STAGE]: 'cap-3' }), changed: [STAGE], pastLimits: [] }));
    await last().reply(200, list({ limits: limitsOf({ ...rows, [STAGE]: 'cap-3' }), changed: [STAGE, DAYS] }));
    expect(screen.getAllByLabelText(SEEN)).toHaveLength(1);
  });

  test('a second refusal that names the same limit again: it is asked once', async () => {
    const rows = { [STAGE]: 'cap-2', [DAYS]: 'cap-2' };
    await choosing();
    await tap(SAVE);
    for (const pastLimits of [[PAST_STAGE], [PAST_STAGE, PAST_DAYS]]) {
      await last().reply(409, toConfirm({ limitRows: rowsOf(rows), pastLimits }));
      await last().reply(200, list({ limits: limitsOf(rows) }));
      if (pastLimits.length === 1) { await tick(SEEN); await tap(SAVE); }
    }
    expect(screen.getAllByLabelText(SEEN)).toHaveLength(2);
  });

  test('a 7-day number set and ended again: going on without one is asked again, not remembered', async () => {
    const WITHOUT = 'Go on without that number';
    const option1 = option('Able', { spars: true, ...limited({ notOrdered: [{ reason: 'no_7_day_number' }] }) });
    const minor = (rows: Partial<Record<LimitName, string>> = {}, over: Row = {}) => ({ options: [option1], athleteIsMinor: true, limits: limitsOf(rows), ...over });
    await choosing(minor());
    await tick(WITHOUT);
    await tap(SAVE);
    await last().reply(409, toConfirm({ limitRows: rowsOf({ [DAYS]: 'cap-9' }), changed: [DAYS] }));
    await last().reply(200, list(minor({ [DAYS]: 'cap-9' }, { changed: [DAYS] })));
    expect(screen.queryByLabelText(WITHOUT)).toBeNull();
    await tap(SAVE);
    await last().reply(409, toConfirm({ changed: [DAYS], noSevenDayNumber: true }));
    await last().reply(200, list(minor()));
    expect(screen.getByLabelText(WITHOUT)).not.toBeChecked();
    const before = asked.length;
    await tap(SAVE);
    expect(asked).toHaveLength(before);
  });

  test('a minor whose 7-day number ended since: asked then', async () => {
    await choosing({ athleteIsMinor: true, limits: limitsOf({ [DAYS]: 'cap-1' }) });
    await tap(SAVE);
    await last().reply(409, toConfirm({ changed: [DAYS], noSevenDayNumber: true }));
    await last().reply(200, list({ athleteIsMinor: true, changed: [DAYS] }));
    await tick('Go on without that number');
    await tap(SAVE);
    expect(last().body.withoutSevenDayNumber).toBe(true);
  });

  test('the limits would stop the list now: nothing was saved, what is missing, and no option is left', async () => {
    await choosing({ athleteIsMinor: true });
    await tap(SAVE);
    await last().reply(409, { error: 'Nothing was saved.', code: 'IMPROVEMENT_LIMITS_STOP', reason: 'limits_not_set', missing: [SUPERVISION], unreadable: [] });
    await last().reply(200, { ok: true, listed: false, read_by_account_id: 'acct-1', reason: 'limits_not_set', missing: [{ limit: SUPERVISION, whereSet: WHERE_LIMIT_IS_SET[SUPERVISION] }], unreadable: [] });
    expect(said()).toBe('Nothing was saved. No options yet. A limit is not set for this athlete, who is under 18.');
    expect([screen.queryAllByRole('article'), buttons()]).toEqual([[], [SHOW]]);
  });

  test('the limits stopped the save, and the one that was missing is set by the time the list is read: look first, and nothing is said to be saved', async () => {
    await choosing({ athleteIsMinor: true });
    await tap(SAVE);
    await last().reply(409, { error: 'Nothing was saved.', code: 'IMPROVEMENT_LIMITS_STOP', reason: 'limits_not_set', missing: [SUPERVISION], unreadable: [] });
    await last().reply(200, list({ athleteIsMinor: true, limits: limitsOf({ [SUPERVISION]: 's-1' }) }));
    expect([said(), screen.getAllByRole('radio').length]).toEqual([LOOK_FIRST, 2]);
  });

  test('a limit that was seen, and then a stop: it is still asked, with its answer', async () => {
    const rows = { [STAGE]: 'cap-2' };
    await choosing();
    await tap(SAVE);
    await last().reply(409, toConfirm({ limitRows: rowsOf(rows), pastLimits: [PAST_STAGE] }));
    await last().reply(200, list({ limits: limitsOf(rows) }));
    await tick(SEEN);
    await tap(SAVE);
    await last().reply(409, { error: 'Nothing was saved.', code: 'IMPROVEMENT_LIMITS_STOP', reason: 'limits_unreadable', missing: [], unreadable: [SUPERVISION] });
    await last().reply(200, list({ limits: limitsOf(rows) }));
    expect([said(), screen.getByLabelText(SEEN)]).toEqual([LOOK_FIRST, expect.objectContaining({ checked: true })]);
    await tap(SAVE);
    expect(last().body.confirmations).toEqual([{ limit: STAGE, answer: 'confirmed' }]);
  });

  test.each<[string, (read: Asked) => Promise<void>]>([['no answer', (read) => read.lose()], ['the server failed', (read) => read.reply(500, {})], ['an answer the card cannot read', (read) => read.reply(200, list({ ordering: 'ranked' }))], ['too many requests', (read) => read.reply(429, { error: 'Too many.' })]])(
    'the limits could not be read again (%s): nothing was saved, and the next press starts over with the old rows', async (_name, answer) => {
      await choosing();
      await tap(SAVE);
      await last().reply(409, toConfirm({ limitRows: rowsOf({ [DAYS]: 'cap-2' }), changed: [DAYS], pastLimits: [PAST_DAYS] }));
      await answer(last());
      expect(said()).toBe('Nothing was saved yet. This athlete’s limits have to be looked at again, and they could not be read. Press again.');
      expect([screen.queryByText(DAYS_WORDS), screen.queryByText('Changed since you looked')]).toEqual([null, null]);
      await tap(SAVE);
      expect([last().path, last().body.limitRows]).toEqual(['/accept', rowsOf()]);
    });
});

describe('one save', () => {
  test.each<[string, (sent: Asked) => Promise<void>]>([
    ['no answer', (sent) => sent.lose()], ['the server failed', (sent) => sent.reply(500, {})], ['another failure', (sent) => sent.reply(503, {})], ['an answer that does not say it was saved', (sent) => sent.reply(200, {})],
  ])(
    '%s: nobody knows, the words are locked, and the very same request goes again until there is an answer', async (_name, lost) => {
      await choosing();
      screen.getByRole('button', { name: SAVE }).focus();
      await tap(SAVE);
      const sent = last().body;
      await lost(last());
      // The button that was pressed is the one that sends it again, so the keyboard is still on it.
      expect(document.activeElement).toBe(screen.getByRole('button', { name: AGAIN }));
      expect([said(), buttons()]).toEqual([NOT_KNOWN, [SHOW, CHOOSE, ...Object.values(ACCEPT_REASONS), AGAIN, 'Choose this: Zig, Standard (B)', OTHER, CLOSE]]);
      expect([WORK, EXPECT].map((label) => screen.getByLabelText(label).matches(':disabled'))).toEqual([true, true]);
      // Nor is it put away, or another opened or asked for, while nobody knows: its request would be gone, and a second choice could be saved beside it.
      const before = asked.length;
      for (const name of [CHOOSE, 'Choose this: Zig, Standard (B)', OTHER, CLOSE, SHOW]) await tap(name);
      expect([asked.length, screen.getByLabelText('What to work on: Made-up gap').matches(':disabled')]).toEqual([before, true]);
      expect(screen.getByLabelText(WORK)).toHaveValue(String(sent.recommendationText));
      // The first one may be at work still: a refusal for that, or for too many requests, is no answer about it.
      for (const [status, body] of [[409, { error: 'Try again.', code: 'IMPROVEMENT_DRAFT_TRY_AGAIN' }], [429, { error: 'Too many.' }], [409, {}]] as const) {
        await tap(AGAIN);
        expect(last().body).toEqual(sent);
        await last().reply(status, body);
        expect(said()).toBe(NOT_KNOWN);
      }
      await tap(AGAIN);
      expect(last().body).toEqual(sent);
      await last().reply(200, { ...SAVED, created: false });
      expect(screen.getByText('This was saved already. Chosen on November 3, 2026: Able, Standard (B). Nothing has been given out yet. It is under “Chosen, not given out yet”, above the gaps.')).toBeVisible();
    });

  test('asked for the first time, the same two refusals are answers: nothing was saved, and the words can be changed', async () => {
    await choosing();
    await tap(SAVE);
    const { requestKey } = last().body;
    await last().reply(409, { error: 'Something else was being saved at the same moment. Nothing was saved. Try again.', code: 'IMPROVEMENT_DRAFT_TRY_AGAIN' });
    expect([said(), screen.getByLabelText(WORK).matches(':disabled')]).toEqual(['Something else was being saved at the same moment. Nothing was saved. Try again.', false]);
    await type(WORK, 'Changed.');
    await tap(SAVE);
    expect([last().body.recommendationText, last().body.requestKey === requestKey]).toEqual(['Changed.', false]);
    for (const [status, error] of [[429, 'Too many.'], [400, 'Made-up refusal.']] as const) {
      await last().reply(status, { error });
      expect([said(), screen.queryByText(/^Chosen|^Saved/), screen.getByLabelText(WORK).matches(':disabled')]).toEqual([expect.not.stringMatching(/saved\.$|^Saving|not known/i), null, false]);
      await tap(SAVE);
    }
  });

  test('a lost answer, and then a refusal to look first: the next request is a new one', async () => {
    await choosing();
    await tap(SAVE);
    const { requestKey } = last().body;
    await last().lose();
    await tap(AGAIN);
    await last().reply(409, toConfirm({ limitRows: rowsOf({ [DAYS]: 'cap-2' }), changed: [DAYS] }));
    await last().reply(200, list({ limits: limitsOf({ [DAYS]: 'cap-2' }), changed: [DAYS] }));
    await tap(SAVE);
    expect([last().body.limitRows, last().body.requestKey === requestKey]).toEqual([rowsOf({ [DAYS]: 'cap-2' }), false]);
  });

  test('while it is being saved: one request, no other question, and the keyboard keeps its place', async () => {
    await choosing();
    screen.getByRole('button', { name: SAVE }).focus();
    await act(async () => { screen.getByRole('button', { name: SAVE }).click(); screen.getByRole('button', { name: SAVE }).click(); });
    expect([new Set(asked.map(({ body }) => body.requestKey)).size, asked.filter(({ signal }) => !signal.aborted).length]).toEqual([1, 1]);
    const sent = asked.length;
    for (const name of [SAVE, SHOW, CLOSE]) await tap(name);
    expect([WORK, EXPECT].map((label) => screen.getByLabelText(label).matches(':disabled'))).toEqual([true, true]);
    expect(screen.getByLabelText('Look for something harder than a drill the athlete does now: Made-up gap')).toBeDisabled();
    expect([asked.length, screen.getByLabelText('What to work on: Made-up gap').matches(':disabled'), document.activeElement === screen.getByRole('button', { name: SAVE }), said()]).toEqual([sent, true, true, 'Saving...']);
    await last().reply(200, SAVED);
    expect(screen.getByLabelText('What to work on: Made-up gap')).toBeEnabled();
  });

  test('while a choice from a harder list is saved, the drill and level it is harder than cannot be changed', async () => {
    await withList();
    await tick('Look for something harder than a drill the athlete does now: Made-up gap');
    await type('The drill and level now: Made-up gap', JSON.stringify({ lineage: 'l-Able', version: 1, demandLevel: 'B' }));
    await tap(SHOW);
    await last().reply(200, list({ harderThan: { lineage: 'l-Able', version: 1, demandLevel: 'B' } }));
    await tap(CHOOSE);
    await tap(SAVE);
    expect(screen.getByLabelText('The drill and level now: Made-up gap')).toBeDisabled();
  });

  test('a page hidden meanwhile: nobody knows, and the same request goes again', async () => {
    const page = (mode: 'visible' | 'hidden') => <Activity mode={mode}><GapOptions {...props()} /></Activity>;
    const { rerender } = render(page('visible'));
    await pick('energy');
    await tap(SHOW);
    await last().reply(200, list());
    await tap(CHOOSE);
    await tap(SAVE);
    const sent = last();
    await act(async () => { rerender(page('hidden')); });
    expect(sent.signal.aborted).toBe(true);
    await act(async () => { rerender(page('visible')); });
    expect([said(), screen.getByLabelText(WORK).matches(':disabled')]).toEqual([NOT_KNOWN, true]);
    // Hidden and shown while nobody knows, it is as it was.
    await act(async () => { rerender(page('hidden')); });
    await act(async () => { rerender(page('visible')); });
    expect([said(), screen.getByLabelText(WORK).matches(':disabled')]).toEqual([NOT_KNOWN, true]);
    await tap(AGAIN);
    expect(last().body).toEqual(sent.body);
    // Saved, and shown again later: the keyboard is not taken a second time.
    await last().reply(200, SAVED);
    expect(document.activeElement?.textContent).toMatch(/^Chosen on/);
    screen.getByRole('button', { name: SHOW }).focus();
    await act(async () => { rerender(page('hidden')); });
    await act(async () => { rerender(page('visible')); });
    expect(document.activeElement?.textContent).not.toMatch(/^Chosen on/);
  });

  test('a page hidden while the limits are read again: nothing was saved, and the form can be used', async () => {
    const page = (mode: 'visible' | 'hidden') => <Activity mode={mode}><GapOptions {...props()} /></Activity>;
    const { rerender } = render(page('visible'));
    await pick('energy');
    await tap(SHOW);
    await last().reply(200, list());
    await tap(CHOOSE);
    await tap(SAVE);
    await last().reply(409, toConfirm());
    await act(async () => { rerender(page('hidden')); });
    await act(async () => { rerender(page('visible')); });
    expect([said(), screen.getByLabelText(WORK).matches(':disabled')]).toEqual(['Nothing was saved yet. This athlete’s limits have to be looked at again, and they could not be read. Press again.', false]);
  });

  test('the list was answered before: said, and no button is left', async () => {
    await choosing();
    await tap(SAVE);
    await last().reply(409, { error: 'An option on this list was already accepted (00000000-0000-0000-0000-000000000000).', code: 'IMPROVEMENT_DRAFT_ALREADY_ANSWERED' });
    expect([screen.getByText('This list has its answer already, so this press saved nothing. For another choice, ask for a new list.') === document.activeElement, buttons()]).toEqual([true, [SHOW]]);
    expect(document.body.textContent).not.toContain('00000000');
    // A new list is a new one to answer.
    await tap(SHOW);
    await last().reply(200, list({ draftId: 'draft-2' }));
    expect(buttons()).toEqual([SHOW, CHOOSE, 'Choose this: Zig, Standard (B)', OTHER, CLOSE]);
  });

  test('any other refusal is said in the server\'s words, and the form stays', async () => {
    await choosing();
    await tap(SAVE);
    await last().reply(409, { error: 'This option has changed since the list was made. Nothing was saved. Ask for a new list.', code: 'IMPROVEMENT_OPTION_REPLACED' });
    expect([said(), screen.getByLabelText(WORK).matches(':disabled')]).toEqual(['This option has changed since the list was made. Nothing was saved. Ask for a new list.', false]);
    await tap(SAVE);
    await last().reply(404, { error: 'This option was not found.', code: 'IMPROVEMENT_OPTION_NOT_FOUND' });
    expect([said(), screen.getAllByRole('article').length]).toEqual(['This option was not found.', 2]);
  });
});

describe('who is signed in', () => {
  const GONE = 'The signed-in account changed. Reload.';
  const nothingLeft = () => [screen.queryAllByRole('article'), screen.queryByLabelText(WORK), screen.queryAllByRole('button')];
  test('another account by the time it is saved: refused by the route, and everything on the card goes', async () => {
    await choosing();
    await type(WORK, 'Private words.');
    await tap(SAVE);
    await last().reply(409, { error: 'This save was made by a different account.', code: 'SAVE_MADE_BY_ANOTHER_ACCOUNT' });
    expect([said(), ...nothingLeft()]).toEqual([GONE, [], null, []]);
  });
  test('the same after a lost answer: it is not said that nothing was saved', async () => {
    await choosing();
    await tap(SAVE);
    await last().lose();
    await tap(AGAIN);
    await last().reply(409, { error: 'x', code: 'SAVE_MADE_BY_ANOTHER_ACCOUNT' });
    expect([said(), ...nothingLeft()]).toEqual([`${GONE} It is not known whether your answer to the list was saved.`, [], null, []]);
  });
  test('the sign-in ended after a lost answer: nor is it said then', async () => {
    await choosing();
    await tap(SAVE);
    await last().lose();
    await tap(AGAIN);
    await last().reply(401, {});
    expect([said(), screen.queryAllByRole('article')]).toEqual(['Your sign-in has ended. Sign in again, then reload. It is not known whether your answer to the list was saved.', []]);
  });
  test('another account between the refusal and the second press: the list read again names it, and everything goes', async () => {
    await choosing();
    await tap(SAVE);
    await last().reply(409, toConfirm({ limitRows: rowsOf({ [DAYS]: 'cap-2' }), changed: [DAYS] }));
    await last().reply(200, list({ read_by_account_id: 'acct-2' }));
    expect([said(), ...nothingLeft()]).toEqual([GONE, [], null, []]);
  });
  test('another account asks for the next list: nothing of the first one\'s is left either, and a stop counts as a read', async () => {
    for (const body of [list({ read_by_account_id: 'acct-2' }), { ok: true, listed: false, read_by_account_id: 'acct-2', reason: 'limits_not_set', missing: [{ limit: SUPERVISION, whereSet: WHERE_LIMIT_IS_SET[SUPERVISION] }], unreadable: [] }]) {
      await withList();
      await tap(SHOW);
      await last().reply(200, body);
      expect([said(), ...nothingLeft()]).toEqual([GONE, [], null, []]);
      cleanup();
    }
  });
  test.each<[number, Row, string]>([
    [401, {}, 'Your sign-in has ended. Sign in again, then reload.'], [403, { error: 'x', code: 'X' }, 'This athlete could not be found, or your access to their work has ended. Reload to check.'],
    [404, { error: 'Not found' }, 'This athlete could not be found, or your access to their work has ended. Reload to check.'],
  ])('%s: the list and the form go, at the save and at the read after it', async (status, body, words) => {
    await choosing();
    await tap(SAVE);
    await last().reply(status, body);
    expect([said(), screen.queryAllByRole('article'), screen.queryByLabelText(WORK)]).toEqual([words, [], null]);
    cleanup();
    await choosing();
    await tap(SAVE);
    await last().reply(409, toConfirm());
    await last().reply(status, body);
    expect([said(), screen.queryAllByRole('article'), screen.queryByLabelText(WORK)]).toEqual([`Nothing was saved. ${words}`, [], null]);
  });
});

describe('closing the list', () => {
  test('a refused close is not a closed list: what was refused is said, and both ways to close stay', async () => {
    await withList();
    await tap(CLOSE);
    await tap('Close this list: something else');
    await last().reply(400, { error: 'Made-up refusal.', code: 'IMPROVEMENT_DRAFT_REASON_INVALID' });
    expect([said(), screen.queryByText(/This list was closed/)]).toEqual([expect.any(String), null]);
    expect(buttons()).toEqual(expect.arrayContaining(['Close this list: none of these', 'Close this list: something else']));
    const pressed = screen.getByRole('button', { name: 'Close this list: something else' });
    await tap('Close this list: something else');
    await last().lose();
    expect(buttons().filter((name) => /^Close this list: /.test(name!) || name === AGAIN)).toEqual([CLOSE, AGAIN]);
    expect(screen.getByRole('button', { name: AGAIN })).toBe(pressed);
    // Nobody knows yet whether the list is closed: nothing else of the card can be used.
    const sent = asked.length;
    for (const name of [SHOW, 'Choose this: Able, Standard (B)']) await tap(name);
    expect([asked.length, screen.queryByLabelText(WORK), screen.getByLabelText('What to work on: Made-up gap').matches(':disabled')]).toEqual([sent, null, true]);
    await tap(AGAIN);
    expect(last().body).toEqual(expect.objectContaining({ closedAs: 'something_else' }));
  });
  test.each<[string, string, string]>([['none', 'none of these', 'None of these'], ['something_else', 'something else', 'Something else']])('%s: one press, a key of its own, and a reason only if one is tapped', async (closedAs, words, button) => {
    await withList();
    await tap(CLOSE);
    expect(Object.values(CLOSE_REASONS).map((name) => screen.getByRole('button', { name }).getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false']);
    expect(screen.getByText('If “Pick another drill” has the drill you want, use that. “Something else” is for other work. Closing ends this list.')).toBeVisible();
    await tap(CLOSE_REASONS.not_right_now);
    await tap(`Close this list: ${words}`);
    expect(screen.getByText(button)).toBeVisible();
    expect(asked.map(({ path, body }) => [path, body])).toEqual([['/close', { made_by_account_id: 'acct-1', draftId: 'draft-1', requestKey: expect.stringMatching(/^answer-[0-9a-f]{32}$/), closedAs, reason: 'not_right_now' }]]);
    await last().reply(200, { ok: true, created: true, outcomeId: 'o', draftId: 'draft-1', closedAs, reason: 'not_right_now', closedOn: '2026-11-03' });
    expect([document.activeElement!.textContent, buttons()]).toEqual([`This list was closed on November 3, 2026: ${words}. Nothing was given out.`, [SHOW]]);
  });
  test('no reason, and a lost answer: the same request again', async () => {
    await withList();
    await tap(CLOSE);
    await tap('Close this list: none of these');
    const sent = last().body;
    expect(sent.reason).toBeNull();
    await last().lose();
    expect([said(), screen.queryByRole('button', { name: 'Close this list: something else' })]).toEqual([NOT_KNOWN, null]);
    await tap(AGAIN);
    expect(last().body).toEqual(sent);
    await last().reply(200, { ok: true, created: false, outcomeId: 'o', draftId: 'draft-1', closedAs: 'none', reason: null, closedOn: '2026-11-03' });
    expect(screen.getByText('This was saved already. This list was closed on November 3, 2026: none of these. Nothing was given out.')).toBeVisible();
  });
});

test('another athlete, or another target: the form and its words go with the list', async () => {
  const { rerender } = await choosing();
  await type(WORK, 'Private words.');
  await pick('energy');
  expect([screen.queryByLabelText(WORK), screen.queryAllByRole('article')]).toEqual([null, []]);
  await tap(SHOW);
  await last().reply(200, list());
  await tap(CHOOSE);
  expect(screen.getByLabelText(WORK)).toHaveValue('Work on energy with Able, Standard (B).');
  rerender(<GapOptions {...props({ athleteId: 'ath-2' })} />);
  expect([screen.queryByLabelText(WORK), screen.queryAllByRole('article')]).toEqual([null, []]);
});
