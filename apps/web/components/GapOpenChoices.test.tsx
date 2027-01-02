/** @jest-environment jsdom */

// What was chosen and not given out, and the press that gives it out (slice 15c-3b): nothing is answered for the coach, the
// limits are the ones of now, one press is one piece of work whatever becomes of its answer, and another sign-in gives nothing out.

import '@testing-library/jest-dom';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Activity, type ComponentProps } from 'react';

import { LIMIT_NAMES, type LimitName, WHERE_LIMIT_IS_SET } from '@/src/server/pilot/improvementLimits';
import type { GivenOut, NotGivenOut } from '@/src/server/pilot/improvementOpenChoices';

import { GapOpenChoices as Card } from './GapOpenChoices';
import { useOptionCards } from './optionCards';

// The limits' names are read from their module; its database client is not.
jest.mock('@/src/server/pilot/db', () => ({}));

/** The card as the page draws it, with what the cards of one page share. */
function GapOpenChoices(props: Omit<ComponentProps<typeof Card>, 'cards'>) {
  return <Card {...props} cards={useOptionCards(props.athleteId)} />;
}

type Row = Record<string, unknown>;
type Rows = Partial<Record<LimitName, string>>;
const HEAT = 'heat_exposure_minutes_per_session';
const SUPERVISION = 'supervision';
const STAGE = 'highest_allowed_stage';
const DAYS = 'max_hard_open_sessions_per_7_days';
const SET: Partial<Record<LimitName, unknown>> = { [HEAT]: 20, [SUPERVISION]: 'A parent stays', [STAGE]: 'conditioned', [DAYS]: 2, weight_cut_max_percent_body_weight: 3 };
const rowsOf = (rows: Rows = {}) => Object.fromEntries(LIMIT_NAMES.map((name) => [name, rows[name] ?? 'not_set'])) as Record<LimitName, string>;
/** The choice's own list, with the limits as they are now. */
const list = (rows: Rows = {}, over: Row = {}): Row => ({
  ok: true, listed: true, read_by_account_id: 'acct-1', draftId: 'draft-1', athleteId: 'ath-1', createdAt: '2026-11-02T17:04:00.000Z', askedOn: '2026-11-02', ordering: 'unordered',
  athleteIsMinor: false, askFor: [], notes: [], harderThan: null, options: [], pastALimit: [], changed: [], gymStopRules: [], hold: null, restriction: null, drills: [],
  limits: Object.fromEntries(LIMIT_NAMES.map((name) => {
    const isSet = rows[name] && rows[name] !== 'not_read';
    return [name, { row: rows[name] ?? 'not_set', value: isSet ? SET[name] : null, setOn: isSet ? '2026-10-30' : null, setByRole: null, whereSet: WHERE_LIMIT_IS_SET[name] }];
  })), ...over,
});
const MINE = { text: 'Work on Slips the jab with Able.', expectedOutcome: 'Better readings on Slips the jab' };
const choice = (over: Partial<NotGivenOut> = {}): NotGivenOut => ({
  acceptanceId: 'acc-1', draftId: 'draft-1', gapId: null, target: { kind: 'behaviour', behaviourKey: 'bk_slip' }, option: { kind: 'drill', lineage: 'l', version: 3, demandLevel: 'B' }, name: 'Able',
  acceptedOn: '2026-11-03', byThisAccount: true, decision: { decidedAt: '2026-11-03T22:12:00.000Z', ...MINE }, limitRows: rowsOf(), not: null, untested: [], ...over,
});
const given = ({ steps = null, ...over }: Partial<GivenOut> = {}): GivenOut => {
  const { draftId, gapId, target, option, name, acceptedOn, byThisAccount, decision } = choice();
  return { acceptanceId: 'acc-9', draftId, gapId, target, option, name, acceptedOn, byThisAccount, decision, givenOutOn: '2026-11-04', steps, ...over };
};
const open = (notGivenOut: NotGivenOut[] = [choice()], givenOut: GivenOut[] = [], over: Row = {}): Row => ({ ok: true, read_by_account_id: 'acct-1', athleteId: 'ath-1', notGivenOut, givenOut, ...over });
const GIVEN = { ok: true, created: true, acceptanceId: 'acc-1', assignmentId: 'as-1', status: 'assigned' };
const toConfirm = (over: Row = {}): Row => ({ error: 'Look.', code: 'IMPROVEMENT_ISSUE_TO_CONFIRM', limitRows: rowsOf(), changed: [], pastLimits: [], toAnswer: [], noSevenDayNumber: false, ...over });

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

const props = (over: Partial<ComponentProps<typeof GapOpenChoices>> = {}) => ({ athleteId: 'ath-1', behaviours: [{ behaviour_key: 'bk_slip', label: 'Slips the jab' }], ...over });
const last = () => asked.at(-1)!;
const sent = () => asked.map(({ path, method }) => `${method} ${path}`);
const tap = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const tick = (label: string) => act(async () => { fireEvent.click(screen.getByLabelText(label)); });
const text = () => screen.getByTestId('gap-open-choices').textContent;
/** What a screen reader was told last, wherever on the card it stands. */
const said = () => screen.getAllByRole('status').map((each) => each.textContent).filter(Boolean).at(-1) ?? '';
/** Without the plan's own (GapWritePlan.test.tsx). */
const buttons = () => screen.getAllByRole('button').map((each) => each.getAttribute('aria-label') ?? each.textContent).filter((name) => !name?.startsWith('Write the plan'));
const TITLE = 'Able, Standard (B)';
const OPEN = `Give this out: ${TITLE}`;
const PRESS = `Give it out now: ${TITLE}`;
const AGAIN = 'Send it again';
const RELOAD = 'Read this list again';
const SEEN = 'I have seen this';
const NOT_KNOWN = 'No clear answer came back, so it is not known whether this was given out. Press “Send it again” to find out. It is given out once. If that never answers, reload the page. It may have been given out.';
const LOOK_FIRST = 'Nothing was given out yet. This athlete’s limits were read again. Look at them and at anything asked here, then press again.';
const RECORD = 'When you log this work, pick the decision of Nov 3, 2026, 5:12 PM; the drill Able, version 3; the level Standard (B).';
const LOG_IT = 'Work is logged under a plan. It may be written already, so look there first. Open the plansWrite the planThen log it on the page “The Work”. There a decision shows its day and its words. Open The Work';
const NOT_LOGGED = 'No coach has logged work under this decision yet.';

async function drawn(body: Row = open()) {
  const view = render(<GapOpenChoices {...props()} />);
  await last().reply(200, body);
  asked = [];
  return view;
}
/** The form open, with the limits as they are now. */
async function giving(now: Row = list(), chosen: Partial<NotGivenOut> = {}) {
  const view = await drawn(open([choice(chosen)]));
  await tap(OPEN);
  await last().reply(200, now);
  asked = [];
  return view;
}

describe('the list', () => {
  test('a choice with its words; the press only opens it, and no other is on it', async () => {
    const view = render(<GapOpenChoices {...props()} />);
    expect([sent(), said()]).toEqual([['GET ?athleteId=ath-1'], 'Loading what was chosen...']);
    await last().reply(200, open());
    const card = within(screen.getByRole('article'));
    expect(card.getByRole('heading')).toHaveTextContent(TITLE);
    expect([...view.container.querySelectorAll('article p')].map((each) => each.textContent)).toEqual([
      'For Slips the jab.', 'Drill, version 3.', 'Chosen on Nov 3, 2026, 5:12 PM by you.', 'What to work on: Work on Slips the jab with Able.', 'What is expected from it: Better readings on Slips the jab.']);
    expect([buttons(), said()]).toEqual([[OPEN, RELOAD], '']);
    expect(screen.queryByText('Given out, and still to do')).toBeNull();
  });

  test('chosen by somebody else, for energy; a workout; and one whose decision, or version, is gone', async () => {
    await drawn(open([
      choice({ byThisAccount: false, target: { kind: 'energy' } }),
      choice({ acceptanceId: 'b', name: 'Circuit', option: { kind: 'workout', lineage: 'w', version: 2, demandLevel: null }, decision: null, byThisAccount: false }),
      choice({ acceptanceId: 'c', name: null, not: { why: 'Changed.', code: 'IMPROVEMENT_ISSUE_REPLACED', over: true } }),
    ]));
    const cards = screen.getAllByRole('article').map((each) => each.textContent);
    expect(cards[0]).toContain('For energy.');
    expect(cards[0]).toContain('by someone else on the staff.');
    expect(cards[1]).toContain('CircuitFor Slips the jab.Workout, version 2.Chosen on November 3, 2026. The time and the words of that decision are not kept any more.');
    expect(cards[1]).not.toContain('What to work on');
    expect(cards[2]).toContain('A drill your gym no longer has, Standard (B)');
  });

  test.each([
    ['reading' as const, 'For a behaviour. The names are loading.'], ['failed' as const, 'For a behaviour. The names could not be loaded.'], [[], 'For a behaviour that is not on your gym’s list of names now.'],
  ])('what it is for while the names are %p', async (behaviours, words) => {
    render(<GapOpenChoices {...props({ behaviours })} />);
    await last().reply(200, open());
    expect(screen.getByText(words)).toBeVisible();
  });

  test('the same one chosen twice: each press says which', async () => {
    await drawn(open([choice(), choice({ acceptanceId: 'acc-2', draftId: 'd/2 &', decision: { decidedAt: '2026-11-04T22:12:00.000Z', ...MINE } }), choice({ acceptanceId: 'acc-3', name: 'Zig' })]));
    expect(buttons()).toEqual([`${OPEN}, chosen on Nov 3, 2026, 5:12 PM`, `${OPEN}, chosen on Nov 4, 2026, 5:12 PM`, 'Give this out: Zig, Standard (B)', RELOAD]);
    await tap(`${OPEN}, chosen on Nov 4, 2026, 5:12 PM`);
    expect(last().path).toBe('?draftId=d%2F2%20%26');
    await last().reply(200, list({}, { draftId: 'd/2 &' }));
    expect(buttons()).toContain(`${PRESS}, chosen on Nov 4, 2026, 5:12 PM`);
    // Read again, the form goes with the list it was on.
    await tap(RELOAD);
    await last().reply(200, open([choice({ acceptanceId: 'acc-2' })]));
    expect(buttons()).toEqual([OPEN, RELOAD]);
  });

  test('none is said as none; what could not be read is not', async () => {
    await drawn(open([]));
    expect([said(), buttons()]).toEqual(['Nothing is waiting to be given out.', [RELOAD]]);
    const NOT_READ = 'What was chosen for this athlete could not be read. Do not read this as “none”.';
    const bad: Array<(ask: Asked) => Promise<void>> = [
      (ask) => ask.lose(), (ask) => ask.reply(500, {}), (ask) => ask.reply(200, { ok: true }), (ask) => ask.reply(200, open([], [], { athleteId: 'ath-2' })),
      (ask) => ask.reply(200, open([choice({ not: { why: 'x' } as never })])), (ask) => ask.reply(200, open([choice({ option: { kind: 'class' } as never })])), (ask) => ask.reply(200, open([choice({ acceptedOn: 'soon', decision: null })])),
    ];
    for (const answer of bad) {
      cleanup();
      render(<GapOpenChoices {...props()} />);
      await answer(last());
      expect([said(), screen.queryAllByRole('article').length, buttons()]).toEqual([NOT_READ, 0, [RELOAD]]);
    }
    await tap(RELOAD);
    await last().reply(200, open());
    expect(buttons()).toEqual([OPEN, RELOAD]);
    // A later read that fails leaves what was read, and says so.
    await tap(RELOAD);
    expect([said(), screen.getByRole('button', { name: OPEN }).getAttribute('aria-disabled')]).toEqual(['Loading what was chosen...', 'true']);
    await last().lose();
    expect([said(), buttons()]).toEqual(['What was chosen for this athlete could not be read. This is what was read before.', [OPEN, RELOAD]]);
    await tap(RELOAD);
    await last().reply(200, open([], [given()]));
    expect([said(), screen.getByText('Given out, and still to do')]).toEqual(['Nothing is waiting to be given out.', expect.anything()]);
    await tap(RELOAD);
    await last().lose();
    expect([said(), screen.queryByText('Nothing is waiting to be given out.')]).toEqual(['What was chosen for this athlete could not be read. This is what was read before.', null]);
  });

  test.each([
    [true, 'IMPROVEMENT_ISSUE_REPLACED', 'This can no longer be given out', 'Made-up reason. For this athlete, ask for a new list.', null],
    [false, 'IMPROVEMENT_ISSUE_NOT_IN_GYM_DRILLS', 'This cannot be given out as things stand', 'Made-up reason.', ['/coach/drills', 'Open the Drill Library']],
    [false, 'DRILL_CUE_REQUIRED', 'This cannot be given out as things stand', 'Made-up reason.', ['/coach/drills', 'Open the Drill Library']],
    [false, 'IMPROVEMENT_ISSUE_GYM_RUNS_NEWER', 'This cannot be given out as things stand', 'Made-up reason.', ['/coach/workout-templates', 'Open Workout Templates']],
  ])('one that cannot be given out has no press (over: %p, %s)', async (over, code, head, why, link) => {
    await drawn(open([choice({ not: { why: 'Made-up reason.', code, over } })]));
    expect(buttons()).toEqual([RELOAD]);
    for (const words of [head, why]) expect(screen.getByText(words)).toBeVisible();
    expect(screen.queryAllByRole('link').map((each) => [each.getAttribute('href'), each.textContent])).toEqual(link ? [link] : []);
    // What is given out on that page is not tied to this choice, so coming back shows nothing new.
    expect([text()?.includes('Then come back and press “Read this list again”.'), text()?.includes('This list cannot tell what is given out there. It stays here as not given out.')]).toEqual([link?.[0] === '/coach/drills', link?.[0] === '/coach/workout-templates']);
  });

  test.each([
    [['Able'], 'This drill has not been floor-tested by a coach of this gym: Able.'], [['Able', 'Zig'], 'These drills have not been floor-tested by a coach of this gym: Able, Zig.'],
    [null, 'Whether every step can be given out, and which drills have not been floor-tested by a coach of this gym, could not be checked. Giving it out will check again and name them.'],
  ])('the drills nobody here has tested are named before the press: %p', async (untested, words) => {
    await drawn(open([choice({ untested })]));
    const line = screen.getByText(words);
    expect(line.compareDocumentPosition(screen.getByRole('button', { name: OPEN })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('what was given out keeps the words for the log, and the way to the plans', async () => {
    await drawn(open([], [
      given(), given({ acceptanceId: 'w', name: 'Circuit', option: { kind: 'workout', lineage: 'w', version: 2, demandLevel: null }, steps: 3 }), given({ acceptanceId: 'one', steps: 1 }), given({ acceptanceId: 'd', decision: null }),
      given({ acceptanceId: 'e', decision: null, name: null, option: { kind: 'workout', lineage: 'w', version: 2, demandLevel: null } }),
    ]));
    expect([said(), buttons()]).toEqual(['Nothing is waiting to be given out.', [RELOAD]]);
    const cards = screen.getAllByRole('article').map((each) => each.textContent);
    expect(cards[0]).toContain(`Given out on November 4, 2026.${NOT_LOGGED}${RECORD}${LOG_IT}`);
    expect(cards[1]).toContain(`Given out on November 4, 2026, in 3 steps.${NOT_LOGGED}When you log this work, pick the decision of Nov 3, 2026, 5:12 PM; the workout Circuit, version 2.Work is`);
    expect(cards[2]).toContain('in 1 step.');
    expect(cards[3]).toContain('Its decision is gone, so this list cannot tell whether a coach has logged the work.When you log this work, pick the drill Able, version 3; the level Standard (B). Its decision is not kept any more, so the log cannot name it.Work is');
    expect(cards[4]).toContain('When you log this work, pick what was done. Its decision is not kept any more, so the log cannot name it. This version of the workout is not in the library any more, so the log cannot name that either.');
    expect(screen.getAllByRole('link').map((each) => each.getAttribute('href'))).toEqual(Array(5).fill(['/coach/intervention-protocols', '/coach/intervention-executions']).flat());
  });
});

describe('the press', () => {
  test('nothing changed: the limits as they are now, nothing asked, one request, and then what to log', async () => {
    await drawn();
    await tap(OPEN);
    expect([sent(), said()]).toEqual([['GET ?draftId=draft-1'], 'Reading this athlete’s limits...']);
    expect(screen.queryByRole('button', { name: PRESS })).toBeNull();
    await last().reply(200, list({}, { hold: { scope: 'contact_only', athlete_explanation: 'Made-up reason', lift_condition_text: '' } }));
    expect(screen.getByText('This athlete’s limits now')).toBeVisible();
    expect(screen.getByText(/^Training hold on contact work\. Made-up reason\./)).toBeVisible();
    expect([screen.getAllByText(/: not set$/, { exact: false }).length, screen.queryAllByRole('checkbox').length, screen.queryAllByRole('radio').length]).toEqual([5, 0, 0]);
    asked = [];
    await tap(PRESS);
    expect([sent(), last().body]).toEqual([['POST /issue'], { acceptanceId: 'acc-1', made_by_account_id: 'acct-1', limitRows: rowsOf(), confirmations: [], shownAsPassed: [] }]);
    // Once sent, nothing on the card starts anything else.
    await tap(PRESS);
    await tap(OPEN);
    await tap(RELOAD);
    expect([asked.length, said()]).toEqual([1, 'Giving it out...']);
    await last().reply(201, GIVEN);
    const line = screen.getByText(`Given out: ${TITLE}.`);
    expect([document.activeElement === line, screen.queryByRole('button', { name: PRESS })]).toEqual([true, null]);
    expect(screen.getByText(RECORD)).toBeVisible();
    expect(screen.getByRole('link', { name: `Open the plans: ${TITLE}` })).toHaveAttribute('href', '/coach/intervention-protocols');
    expect(asked).toHaveLength(1);
  });

  test('a limit that was set again since: shown, asked about, and answered by the row it has now', async () => {
    await giving(list({ [STAGE]: 'row-2' }), { limitRows: rowsOf({ [STAGE]: 'row-1' }) });
    expect(screen.getByText('Not as it was when this was chosen')).toBeVisible();
    await tap(PRESS);
    expect([asked, said()]).toEqual([[], 'Answer each limit above first. Nothing was sent.']);
    await tick(SEEN);
    await tap(PRESS);
    expect(last().body).toEqual(expect.objectContaining({ limitRows: rowsOf({ [STAGE]: 'row-2' }), confirmations: [{ limit: STAGE, answer: 'confirmed' }], shownAsPassed: [] }));
  });

  test('heat or supervision for a minor: whether it fits, and not only that it was seen; an adult’s is seen', async () => {
    await giving(list({ [HEAT]: 'h2', [SUPERVISION]: 's1' }, { athleteIsMinor: true }), { limitRows: rowsOf({ [HEAT]: 'h1', [SUPERVISION]: 's1' }) });
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    expect(screen.getByText('Your answer is kept. It does not stop this from being given out.')).toBeVisible();
    await tick('It does not fit');
    await tap(PRESS);
    expect(last().body).toEqual(expect.objectContaining({ confirmations: [{ limit: HEAT, answer: 'does_not_fit' }], shownAsPassed: [] }));
    cleanup();
    await giving(list({ [HEAT]: 'h2' }), { limitRows: rowsOf({ [HEAT]: 'h1' }) });
    expect([screen.queryAllByRole('radio').length, screen.getAllByRole('checkbox').length]).toEqual([0, 1]);
    cleanup();
    // Two of them are two questions.
    await giving(list({ [HEAT]: 'h2', [SUPERVISION]: 's2' }, { athleteIsMinor: true }), { limitRows: rowsOf({ [HEAT]: 'h1', [SUPERVISION]: 's1' }) });
    await act(async () => { fireEvent.click(screen.getAllByLabelText('It fits')[0]); });
    await act(async () => { fireEvent.click(screen.getAllByLabelText('It does not fit')[1]); });
    expect(screen.getAllByRole('radio').map((each) => (each as HTMLInputElement).checked)).toEqual([true, false, false, true]);
    expect(new Set(screen.getAllByRole('radio').map((each) => (each as HTMLInputElement).name)).size).toBe(2);
    cleanup();
    // One that ended is not there to fit.
    await giving(list({}, { athleteIsMinor: true }), { limitRows: rowsOf({ [HEAT]: 'h1' }) });
    expect([screen.queryAllByRole('radio').length, screen.getAllByRole('checkbox').length]).toEqual([0, 1]);
  });

  test('the 7-day number of a minor that ended since: go on without it', async () => {
    await giving(list({}, { athleteIsMinor: true }), { limitRows: rowsOf({ [DAYS]: 'd1' }) });
    expect(screen.getByText('No number of hard or open sessions in any 7 days is set for this athlete, who is under 18.')).toBeVisible();
    await tick('Go on without that number');
    await tap(PRESS);
    expect(last().body).toEqual(expect.objectContaining({ confirmations: [{ limit: DAYS, answer: 'confirmed' }] }));
    // Of an adult the app asks for no such number.
    cleanup();
    await giving(list(), { limitRows: rowsOf({ [DAYS]: 'd1' }) });
    expect([screen.queryByLabelText('Go on without that number'), screen.getByText('Not as it was when this was chosen')]).toEqual([null, expect.anything()]);
  });

  test('a limit set again between the refusal and the read after it: what the refusal said is not about that one', async () => {
    const was = { [STAGE]: 'row-1' };
    await giving(list(was), { limitRows: rowsOf(was) });
    await tap(PRESS);
    await last().reply(409, toConfirm({ limitRows: rowsOf(was), pastLimits: [{ limit: STAGE, highestAllowedStage: 'conditioned', optionLevel: 'open_sparring' }] }));
    await last().reply(200, list({ [STAGE]: 'row-2' }));
    expect([screen.queryByText('It goes over a limit a coach set'), screen.getByText('Not as it was when this was chosen')]).toEqual([null, expect.anything()]);
  });

  test('the route says look first: the limits are read again, each thing is asked, and an earlier answer stays while its limit does', async () => {
    const rows = { [STAGE]: 'row-1', [HEAT]: 'h1' };
    await giving(list(rows, { athleteIsMinor: true }), { limitRows: rowsOf(rows) });
    await tap(PRESS);
    await last().reply(409, toConfirm({ limitRows: rowsOf(rows), pastLimits: [{ limit: STAGE, highestAllowedStage: 'conditioned', optionLevel: 'open_sparring' }], toAnswer: [HEAT], noSevenDayNumber: true }));
    expect([sent(), said()]).toEqual([['POST /issue', 'GET ?draftId=draft-1'], 'Nothing was given out yet. Reading this athlete’s limits again...']);
    await last().reply(200, list(rows, { athleteIsMinor: true }));
    expect(said()).toBe(LOOK_FIRST);
    expect(screen.getByText('It goes over a limit a coach set')).toBeVisible();
    expect(screen.getByText('The highest stage set is “Conditioned contact”. This is “Open sparring”.')).toBeVisible();
    await tick(SEEN);
    await tick('It fits');
    await tick('Go on without that number');
    await tap(PRESS);
    expect(last().body).toEqual(expect.objectContaining({
      limitRows: rowsOf(rows), shownAsPassed: [STAGE], confirmations: expect.arrayContaining([{ limit: STAGE, answer: 'confirmed' }, { limit: HEAT, answer: 'fits' }, { limit: DAYS, answer: 'confirmed' }]) }));
    // Heat was set again meanwhile: only that one is asked about again, and the others go with their answers.
    const now = { ...rows, [HEAT]: 'h2' };
    await last().reply(409, toConfirm({ limitRows: rowsOf(now), changed: [HEAT], toAnswer: [HEAT] }));
    await last().reply(200, list(now, { athleteIsMinor: true }));
    await tap(PRESS);
    expect(said()).toBe('Answer each limit above first. Nothing was sent.');
    expect((screen.getByLabelText(SEEN) as HTMLInputElement).checked).toBe(true);
    await tick('It fits');
    await tap(PRESS);
    expect(last().body).toEqual(expect.objectContaining({
      limitRows: rowsOf(now), shownAsPassed: [STAGE], confirmations: expect.arrayContaining([{ limit: STAGE, answer: 'confirmed' }, { limit: HEAT, answer: 'fits' }, { limit: DAYS, answer: 'confirmed' }]) }));
    expect((last().body.confirmations as unknown[]).length).toBe(3);
    // And when it is another one that was set again, heat keeps its answer.
    const later = { ...now, [STAGE]: 'row-3' };
    await last().reply(409, toConfirm({ limitRows: rowsOf(later), changed: [STAGE] }));
    await last().reply(200, list(later, { athleteIsMinor: true }));
    await tick(SEEN);
    await tap(PRESS);
    expect(last().body).toEqual(expect.objectContaining({
      limitRows: rowsOf(later), shownAsPassed: [], confirmations: expect.arrayContaining([{ limit: STAGE, answer: 'confirmed' }, { limit: HEAT, answer: 'fits' }, { limit: DAYS, answer: 'confirmed' }]) }));
  });

  test('what the route asked about one limit is still asked, and answered, when another one is set', async () => {
    const rows = { [HEAT]: 'h1' };
    await giving(list(rows, { athleteIsMinor: true }), { limitRows: rowsOf(rows) });
    await tap(PRESS);
    await last().reply(409, toConfirm({ limitRows: rowsOf(rows), toAnswer: [HEAT] }));
    await last().reply(200, list(rows, { athleteIsMinor: true }));
    await tick('It fits');
    await tap(PRESS);
    const now = { ...rows, [STAGE]: 'row-1' };
    await last().reply(409, toConfirm({ limitRows: rowsOf(now), changed: [STAGE] }));
    await last().reply(200, list(now, { athleteIsMinor: true }));
    expect((screen.getByLabelText('It fits') as HTMLInputElement).checked).toBe(true);
    await tick(SEEN);
    await tap(PRESS);
    expect(last().body.confirmations).toEqual([{ limit: HEAT, answer: 'fits' }, { limit: STAGE, answer: 'confirmed' }]);
  });

  test('what was asked about a limit is not asked of the next one that is set', async () => {
    const rows = { [STAGE]: 'row-1' };
    await giving(list(rows, { athleteIsMinor: true }), { limitRows: rowsOf(rows) });
    await tap(PRESS);
    await last().reply(409, toConfirm({ limitRows: rowsOf(rows), pastLimits: [{ limit: STAGE, highestAllowedStage: 'conditioned', optionLevel: 'open_sparring' }], noSevenDayNumber: true }));
    await last().reply(200, list(rows, { athleteIsMinor: true }));
    await tick(SEEN);
    await tick('Go on without that number');
    await tap(PRESS);
    // Both were set again meanwhile, and this goes over neither.
    const now = { [STAGE]: 'row-2', [DAYS]: 'row-2' };
    await last().reply(409, toConfirm({ limitRows: rowsOf(now), changed: [STAGE, DAYS] }));
    await last().reply(200, list(now, { athleteIsMinor: true }));
    expect([screen.queryByText('It goes over a limit a coach set'), screen.queryByLabelText('Go on without that number'), screen.getAllByText('Not as it was when this was chosen').length]).toEqual([null, null, 2]);
    const boxes = screen.getAllByLabelText(SEEN);
    expect(boxes.map((box) => document.getElementById(box.getAttribute('aria-describedby')!)?.textContent)).toEqual([expect.stringMatching(/^Highest stage: /), expect.stringMatching(/^Hard or open sessions/)]);
  });

  test('the keyboard keeps its place when what was pressed goes', async () => {
    await drawn();
    await tap(OPEN);
    expect(screen.getByRole('button', { name: OPEN })).toHaveAttribute('aria-expanded', 'true');
    await last().lose();
    const again = () => screen.getByRole('button', { name: `Read the limits again: ${TITLE}` });
    again().focus();
    await tap(`Read the limits again: ${TITLE}`);
    await last().lose();
    expect(document.activeElement?.textContent).toBe('Nothing was given out. This athlete’s limits could not be read.');
    again().focus();
    await tap(`Read the limits again: ${TITLE}`);
    await last().reply(200, list());
    expect(document.activeElement?.textContent).toBe('This athlete’s limits now');
    screen.getByRole('button', { name: PRESS }).focus();
    await tap(PRESS);
    await last().reply(409, { error: 'No.', code: 'IMPROVEMENT_LIMITS_STOP', reason: 'limits_not_set', missing: [], unreadable: [] });
    await last().reply(200, { ok: true, listed: false, read_by_account_id: 'acct-1', reason: 'limits_not_set', missing: [{ limit: HEAT, whereSet: '/coach/athlete-limits' }], unreadable: [] });
    expect(document.activeElement?.textContent).toBe('Nothing was given out. A limit is not set for this athlete, who is under 18.');
    // Where the coach went on to something else meanwhile, it stays there.
    again().focus();
    await tap(`Read the limits again: ${TITLE}`);
    screen.getByRole('button', { name: OPEN }).focus();
    await last().reply(200, list());
    expect(screen.getByRole('button', { name: OPEN })).toHaveFocus();
  });

  test('a limit that was set and ended again is asked about again', async () => {
    await giving(list({}, { athleteIsMinor: true }), { limitRows: rowsOf({ [DAYS]: 'd1' }) });
    await tick('Go on without that number');
    await tap(PRESS);
    await last().reply(409, toConfirm({ changed: [DAYS], noSevenDayNumber: true }));
    await last().reply(200, list({}, { athleteIsMinor: true }));
    expect((screen.getByLabelText('Go on without that number') as HTMLInputElement).checked).toBe(false);
    cleanup();
    await giving(list(), { limitRows: rowsOf({ [STAGE]: 'row-1' }) });
    await tick(SEEN);
    await tap(PRESS);
    await last().reply(409, toConfirm({ changed: [STAGE] }));
    await last().reply(200, list());
    expect((screen.getByLabelText(SEEN) as HTMLInputElement).checked).toBe(false);
  });

  test('having ticked that a limit changed is not having seen that this goes over it: that is asked with an empty box', async () => {
    const now = { [STAGE]: 'row-2', [DAYS]: 'row-2' };
    await giving(list(now), { limitRows: rowsOf({ [STAGE]: 'row-1', [DAYS]: 'row-1' }) });
    for (const box of screen.getAllByLabelText(SEEN)) await act(async () => { fireEvent.click(box); });
    await tap(PRESS);
    expect(last().body).toEqual(expect.objectContaining({ confirmations: [{ limit: STAGE, answer: 'confirmed' }, { limit: DAYS, answer: 'confirmed' }], shownAsPassed: [] }));
    await last().reply(409, toConfirm({ limitRows: rowsOf(now), pastLimits: [{ limit: STAGE, highestAllowedStage: 'conditioned', optionLevel: 'open_sparring' }] }));
    await last().reply(200, list(now));
    const ticked = () => screen.getAllByLabelText(SEEN).map((box) => (box as HTMLInputElement).checked);
    expect([ticked(), screen.getAllByText('It goes over a limit a coach set').length]).toEqual([[false, true], 1]);
    asked = [];
    await tap(PRESS);
    expect([asked, said()]).toEqual([[], 'Answer each limit above first. Nothing was sent.']);
  });

  test('a limit that could not be read, for an adult, is not one that changed: no press until it is read', async () => {
    await giving(list({ [STAGE]: 'not_read' }), { limitRows: rowsOf({ [STAGE]: 'row-1' }) });
    expect([said(), buttons()]).toEqual(['Nothing was given out. A limit could not be read.', [OPEN, `Read the limits again: ${TITLE}`, RELOAD]]);
    expect([screen.getByText(/Highest stage: could not be read/), screen.queryByText('Not as it was when this was chosen')]).toEqual([expect.anything(), null]);
    await tap(`Read the limits again: ${TITLE}`);
    await last().lose();
    expect(said()).toBe('Nothing was given out. This athlete’s limits could not be read again. This is what was read before.');
    await tap(`Read the limits again: ${TITLE}`);
    await last().reply(200, list({ [STAGE]: 'row-1' }));
    asked = [];
    await tap(PRESS);
    expect(last().body).toEqual(expect.objectContaining({ limitRows: rowsOf({ [STAGE]: 'row-1' }), confirmations: [] }));
  });

  test('the limits could not be read again: the old ones stay, and the next press asks again', async () => {
    await giving();
    await tap(PRESS);
    await last().reply(409, toConfirm());
    await last().lose();
    expect(said()).toBe('Nothing was given out yet. This athlete’s limits have to be looked at again, and they could not be read. Press again.');
    await tap(PRESS);
    expect(last().path).toBe('/issue');
  });

  test.each([
    ['limits_not_set', 'Nothing was given out. A limit is not set for this athlete, who is under 18.', { missing: [{ limit: HEAT, whereSet: '/coach/athlete-limits' }], unreadable: [] }],
    ['limits_unavailable', 'Nothing was given out. A limit could not be read.', { missing: [], unreadable: [{ limit: STAGE, whereSet: '/coach/sparring-caps' }] }],
  ])('a minor’s limits stop it (%s): before the press, and after it', async (reason, words, which) => {
    const stop = { ok: true, listed: false, read_by_account_id: 'acct-1', reason, ...which };
    await giving(stop);
    const at = (which.missing[0] ?? which.unreadable[0])!;
    expect([said(), screen.queryByRole('button', { name: PRESS }), screen.getByRole('link').getAttribute('href')]).toEqual([words, null, at.whereSet]);
    await tap(`Read the limits again: ${TITLE}`);
    await last().reply(200, list());
    await tap(PRESS);
    await last().reply(409, { error: 'No.', code: 'IMPROVEMENT_LIMITS_STOP', reason, ...which });
    await last().reply(200, stop);
    expect([said(), screen.queryByRole('button', { name: PRESS })]).toEqual([words, null]);
  });

  test('the limits cannot be read: no press, and it can be asked again', async () => {
    await drawn();
    await tap(OPEN);
    for (const answer of [() => last().lose(), () => last().reply(200, { ok: true }), () => last().reply(200, list({}, { athleteId: 'ath-2' }))]) {
      await answer();
      expect([said(), screen.queryByRole('button', { name: PRESS })]).toEqual(['Nothing was given out. This athlete’s limits could not be read.', null]);
      await tap(`Read the limits again: ${TITLE}`);
    }
    await last().reply(200, list());
    expect(screen.getByRole('button', { name: PRESS })).toBeVisible();
  });
});

describe('what becomes of it', () => {
  test('a lost answer: the very same request goes again, and the first work comes back', async () => {
    await giving(list({ [STAGE]: 'row-2' }), { limitRows: rowsOf({ [STAGE]: 'row-1' }) });
    await tick(SEEN);
    for (const lose of [() => last().lose(), () => last().reply(500, {}), () => last().reply(200, {}), () => last().reply(429, {}), () => last().reply(409, { code: 'IMPROVEMENT_DRAFT_TRY_AGAIN' })]) {
      await tap(asked.length === 0 ? PRESS : AGAIN);
      await lose();
      expect([said(), buttons()]).toEqual([NOT_KNOWN, [OPEN, AGAIN, RELOAD]]);
      expect(screen.getByText('Press “Send it again” above first. Until it is known what became of that one, nothing else on this list can be pressed.')).toBeVisible();
      // Its form is the only way to find out, so it cannot be put away.
      await tap(OPEN);
      await tap(RELOAD);
      expect(screen.getByLabelText(SEEN)).toBeDisabled();
    }
    await tap(AGAIN);
    expect(new Set(asked.map(({ body }) => JSON.stringify(body))).size).toBe(1);
    await last().reply(200, { ...GIVEN, created: false, medical_restriction_note: { message: 'Made-up restriction.' }, app_notes: null });
    expect(screen.getByText(`This was given out already: ${TITLE}. This press gave out nothing more.`)).toBeVisible();
    for (const words of [RECORD, 'Made-up restriction.', 'The notes could not be checked for this save. That does not mean there are none.']) expect(screen.getByText(words)).toBeVisible();
  });

  test('the next one can be given out after it, and the first keeps its words until the list is read again', async () => {
    await drawn(open([choice(), choice({ acceptanceId: 'acc-2', draftId: 'draft-2', name: 'Zig' })]));
    const ZIG = 'Zig, Standard (B)';
    await tap(OPEN);
    await last().reply(200, list());
    await tap(PRESS);
    await last().reply(201, GIVEN);
    // What was given out here has no press of its own any more.
    expect([buttons(), screen.getByRole('button', { name: RELOAD }).getAttribute('aria-disabled')]).toEqual([[`Give this out: ${ZIG}`, RELOAD], 'false']);
    await tap(`Give this out: ${ZIG}`);
    expect(last().path).toBe('?draftId=draft-2');
    await last().reply(200, list({}, { draftId: 'draft-2' }));
    await tap(`Give it out now: ${ZIG}`);
    expect(last().body.acceptanceId).toBe('acc-2');
    await last().reply(201, { ...GIVEN, acceptanceId: 'acc-2' });
    for (const name of [TITLE, ZIG]) expect(screen.getByText(`Given out: ${name}.`)).toBeVisible();
    expect(screen.getByText(`Given out: ${ZIG}.`)).toHaveFocus();
    // A read that fails takes none of it away, and one that is answered has both on the other list.
    await tap(RELOAD);
    await last().lose();
    for (const name of [TITLE, ZIG]) expect(screen.getByText(`Given out: ${name}.`)).toBeVisible();
    await tap(RELOAD);
    await last().reply(200, open([], [given({ acceptanceId: 'acc-1' }), given({ acceptanceId: 'acc-2', name: 'Zig' })]));
    expect([said(), screen.queryByText(/^Given out: /), screen.getAllByRole('article').length]).toEqual(['Nothing is waiting to be given out.', null, 2]);
  });

  test('work that was cancelled since is not given out again', async () => {
    await giving();
    await tap(PRESS);
    await last().reply(409, { error: 'No.', code: 'IMPROVEMENT_ISSUE_WORK_CANCELLED', acceptanceId: 'acc-1', status: 'cancelled' });
    expect(screen.getByText('This was given out before, and cancelled since. Nothing was given out now. To give work out again, ask for a new list.')).toHaveFocus();
    expect([screen.queryByText(RECORD), screen.queryByRole('button', { name: PRESS })]).toEqual([null, null]);
  });

  test('a refusal about the work is said, the form stays, and a medical restriction is no lost access', async () => {
    await giving();
    for (const [status, body, words] of [
      [409, { error: 'The gym has retired this drill. Nothing was given out.', code: 'IMPROVEMENT_ISSUE_NOT_IN_GYM_DRILLS' }, 'The gym has retired this drill. Nothing was given out.'],
      [403, { error: 'Not saved: this athlete has a medical restriction.', code: 'MEDICAL_RESTRICTION' }, 'Not saved: this athlete has a medical restriction.'],
      [409, { error: 'Something else was being saved at the same moment. Nothing was saved. Try again.', code: 'IMPROVEMENT_DRAFT_TRY_AGAIN' }, 'Something else was being saved at the same moment. Nothing was saved. Try again.'],
    ] as const) {
      await tap(PRESS);
      await last().reply(status, body);
      expect([said(), buttons()]).toEqual([words, [OPEN, PRESS, RELOAD]]);
    }
  });

  test('coach A answers, coach B signs in and A’s card is pressed: nothing is given out as B, and everything A read goes', async () => {
    await giving(list({ [STAGE]: 'row-2' }), { limitRows: rowsOf({ [STAGE]: 'row-1' }) });
    await tick(SEEN);
    await tap(PRESS);
    expect(last().body.made_by_account_id).toBe('acct-1');
    await last().reply(403, { error: 'No.', code: 'SAVE_MADE_BY_ANOTHER_ACCOUNT' });
    expect(text()).toBe('The signed-in account changed. Reload.');
  });

  test.each<[string, () => Promise<void>]>([
    ['the list, read again', async () => { await drawn(); await tap(RELOAD); await last().reply(200, open([], [], { read_by_account_id: 'acct-2' })); }],
    ['the limits', async () => { await drawn(); await tap(OPEN); await last().reply(200, list({}, { read_by_account_id: 'acct-2' })); }],
    ['the limits, after the press', async () => { await giving(); await tap(PRESS); await last().reply(409, toConfirm()); await last().reply(200, list({}, { read_by_account_id: 'acct-2' })); }],
  ])('another account answers %s: all of it goes', async (_name, run) => {
    await run();
    expect(text()).toBe('The signed-in account changed. Reload.');
  });

  test.each([
    [401, {}, 'Your sign-in has ended. Sign in again, then reload.'], [404, { error: 'Not found' }, 'This athlete could not be found, or your access to their work has ended. Reload to check.'],
    [403, { error: 'No.', code: 'IMPROVEMENT_DRAFT_NOT_PERMITTED' }, 'This athlete could not be found, or your access to their work has ended. Reload to check.'],
  ])('access that ended (%i) takes everything away, on each of the three requests', async (status, body, words) => {
    render(<GapOpenChoices {...props()} />);
    await last().reply(status, body);
    expect(text()).toBe(words);
    cleanup();
    await drawn();
    await tap(OPEN);
    await last().reply(status, body);
    expect(text()).toBe(words);
    cleanup();
    await giving();
    await tap(PRESS);
    await last().lose();
    await tap(AGAIN);
    await last().reply(status, body);
    expect(text()).toBe(`${words} It is not known whether this was given out.`);
  });

  test('what a workout brought in, a hold, and the notes are said; what cannot be read is not said as none', async () => {
    const workout = { name: 'Circuit', option: { kind: 'workout' as const, lineage: 'w', version: 2, demandLevel: null } };
    const give = async (over: Row) => {
      cleanup();
      await drawn(open([choice(workout)]));
      await tap('Give this out: Circuit');
      await last().reply(200, list());
      await tap('Give it out now: Circuit');
      await last().reply(201, { ok: true, created: true, acceptanceId: 'acc-1', workoutIssueId: 'i', steps: 2, status: 'given_out', adopted_drills: [], updated_drills: [], untested_drills: [], ...over });
      return [...screen.getByRole('article').querySelectorAll('[tabindex="-1"] ~ p, [tabindex="-1"] ~ div > p:first-child')].map((each) => each.textContent);
    };
    const log = ['When you log this work, pick the decision of Nov 3, 2026, 5:12 PM; the workout Circuit, version 2.', expect.stringMatching(/^Work is logged under a plan/), expect.stringMatching(/^Then log it on the page “The Work”/)];
    expect(await give({})).toEqual(log);
    expect(await give({ adopted_drills: [{ name: 'Able' }], updated_drills: [{ name: 'Zig' }, { name: 'Zag' }], untested_drills: [{ name: 'Able' }], hold_warning: { scope: 'all_training' } })).toEqual([
      'New in your gym’s drills: Able.', 'Brought up to the version in this workout: Zig, Zag.', 'This drill has not been floor-tested by a coach of this gym: Able.',
      'This athlete has a training hold on all training. That did not stop this. Check that the hold allows it.', ...log]);
    for (const hold of ['unreadable', { scope: 'new_scope' }, 7]) expect((await give({ hold_warning: hold }))[0]).toBe('Whether this athlete is under a training hold could not be read. Check the training holds.');
    expect((await give({ medical_restriction_note: {} }))[0]).toBe('This athlete has a medical restriction on file, and its words could not be read. Check the medical restrictions.');
    await give({ app_notes: { notes: [{ key: 'no_current_physical', text: 'Made-up note.', sources: ['S'] }], unchecked: [] } });
    expect(screen.getByText('Made-up note.')).toBeVisible();
  });
});

test('the page hidden and shown again: a read that was stopped is made again, and a press that was stopped is a lost answer', async () => {
  const at = (mode: 'visible' | 'hidden') => <Activity mode={mode}><GapOpenChoices {...props()} /></Activity>;
  const view = render(at('visible'));
  await act(async () => { view.rerender(at('hidden')); });
  expect(last().signal.aborted).toBe(true);
  await act(async () => { view.rerender(at('visible')); });
  expect(sent()).toEqual(['GET ?athleteId=ath-1', 'GET ?athleteId=ath-1']);
  await last().reply(200, open());
  await tap(OPEN);
  await act(async () => { view.rerender(at('hidden')); });
  await act(async () => { view.rerender(at('visible')); });
  expect(sent().slice(2)).toEqual(['GET ?draftId=draft-1', 'GET ?draftId=draft-1']);
  await last().reply(200, list());
  await tap(PRESS);
  await act(async () => { view.rerender(at('hidden')); });
  await act(async () => { view.rerender(at('visible')); });
  expect([said(), buttons()]).toEqual([NOT_KNOWN, [OPEN, AGAIN, RELOAD]]);
  // And nothing that is read already is read again.
  expect(asked).toHaveLength(5);
});

test('a second read that hiding the page stopped is made again too, of the list and of the limits', async () => {
  const at = (mode: 'visible' | 'hidden') => <Activity mode={mode}><GapOpenChoices {...props()} /></Activity>;
  const view = render(at('visible'));
  const away = async () => { await act(async () => { view.rerender(at('hidden')); }); await act(async () => { view.rerender(at('visible')); }); };
  await last().reply(200, open());
  await tap(RELOAD);
  await away();
  expect(sent()).toEqual(Array(3).fill('GET ?athleteId=ath-1'));
  await last().reply(200, open());
  expect(screen.getByRole('button', { name: OPEN })).toHaveAttribute('aria-disabled', 'false');
  asked = [];
  await tap(OPEN);
  await last().lose();
  await tap(`Read the limits again: ${TITLE}`);
  await away();
  expect(sent()).toEqual(Array(3).fill('GET ?draftId=draft-1'));
  await last().reply(200, list());
  await tap(PRESS);
  await last().reply(201, GIVEN);
  // Looked at again later, the line does not take the keyboard a second time.
  screen.getByRole('button', { name: RELOAD }).focus();
  await away();
  expect(screen.getByRole('button', { name: RELOAD })).toHaveFocus();
});

test('another athlete is another card, and none is no card', async () => {
  render(<GapOpenChoices {...props({ athleteId: 'a/1 &' })} />);
  expect(last().path).toBe('?athleteId=a%2F1%20%26');
  cleanup();
  const view = await drawn();
  view.rerender(<GapOpenChoices {...props({ athleteId: 'ath-2' })} />);
  expect([sent(), said()]).toEqual([['GET ?athleteId=ath-2'], 'Loading what was chosen...']);
  expect(screen.queryByText(TITLE)).toBeNull();
  view.rerender(<GapOpenChoices {...props({ athleteId: '' })} />);
  expect(screen.queryByTestId('gap-open-choices')).toBeNull();
});

test('every code the card knows by name is one the server sends', () => {
  const at = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');
  const server = ['src/server/pilot/improvementIssue.ts', 'src/server/pilot/medicalRestrictions.ts', 'src/server/pilot/queuedSaveAccount.ts', 'src/server/pilot/improvementOutcomes.ts', 'app/api/pilot/shadow/options/issue/route.ts'].map(at).join('\n');
  for (const code of ['IMPROVEMENT_ISSUE_TO_CONFIRM', 'IMPROVEMENT_LIMITS_STOP', 'IMPROVEMENT_ISSUE_WORK_CANCELLED', 'IMPROVEMENT_ISSUE_GYM_RUNS_NEWER', 'IMPROVEMENT_DRAFT_TRY_AGAIN', 'MEDICAL_RESTRICTION', 'SAVE_MADE_BY_ANOTHER_ACCOUNT']) expect([code, server.includes(`'${code}'`)]).toEqual([code, true]);
});
