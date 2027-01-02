/** @jest-environment jsdom */

// The cards of one page together (slice 15c-3c), drawn as the coach's page draws them: names read once, one reader, one end, and
// a choice made on one that the list reads again for. And "Write the plan", which has the same reader and the same end.

import '@testing-library/jest-dom';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Activity } from 'react';

import { LIMIT_NAMES, WHERE_LIMIT_IS_SET } from '@/src/server/pilot/improvementLimits';

import { GapOpenChoices } from './GapOpenChoices';
import { GapOptions } from './GapOptions';
import { ENDED_ELSEWHERE, useBehaviourNames, useOptionCards } from './optionCards';

// The limits' names are read from their module; its database client is not.
jest.mock('@/src/server/pilot/db', () => ({}));

type Row = Record<string, unknown>;
interface Asked { path: string; method: string; body: Row; signal: AbortSignal; reply: (status: number, body: unknown) => Promise<void>; lose: () => Promise<void> }
let asked: Asked[];
beforeEach(() => {
  asked = [];
  global.fetch = jest.fn((input: RequestInfo | URL, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
    asked.push({
      path: String(input).replace(/^.*\/api\/pilot\//, ''), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) as Row : {}, signal: init.signal!,
      reply: (status, body) => act(async () => { resolve({ ok: status < 400, status, json: async () => body } as Response); }), lose: () => act(async () => { reject(new TypeError('gone')); }),
    });
  })) as unknown as typeof fetch;
});
afterEach(cleanup);

function Page({ athleteId }: Readonly<{ athleteId: string }>) {
  const cards = useOptionCards(athleteId);
  const behaviours = useBehaviourNames(athleteId !== '');
  return (
    <>
      <GapOpenChoices athleteId={athleteId} behaviours={behaviours} cards={cards} />
      {['one', 'two'].map((gap) => <section key={gap} data-testid={gap}><GapOptions athleteId={athleteId} gapId={gap} gapName={gap} behaviours={behaviours} cards={cards} /></section>)}
    </>
  );
}

const NAMES = { ok: true, keys: [{ behaviour_key: 'bk_slip', label: 'Slips the jab', status: 'active' }, { behaviour_key: 'bk_old', label: 'Old name', status: 'retired' }] };
const rows = Object.fromEntries(LIMIT_NAMES.map((name) => [name, 'not_set']));
const MINE = { text: 'Work on Slips the jab with Able.', expectedOutcome: 'Better readings on Slips the jab.' };
const choice = (over: Row = {}): Row => ({
  acceptanceId: 'acc-1', draftId: 'draft-1', gapId: null, target: { kind: 'behaviour', behaviourKey: 'bk_slip' }, option: { kind: 'drill', lineage: 'l', version: 3, demandLevel: 'B' }, name: 'Able',
  acceptedOn: '2026-11-03', byThisAccount: true, decision: { decidedAt: '2026-11-03T22:12:00.000Z', ...MINE }, limitRows: rows, not: null, untested: [], givenOutOn: '2026-11-04', steps: null, ...over,
});
const open = (notGivenOut: Row[] = [], givenOut: Row[] = [], over: Row = {}): Row => ({ ok: true, read_by_account_id: 'acct-1', athleteId: 'ath-1', notGivenOut, givenOut, ...over });
const option: Row = {
  key: 'Zig', name: 'Zig', spars: false, identity: { kind: 'drill', lineage: 'Zig', version: 1, demandLevel: 'B' }, currentVersion: 1, reasons: [{ via: 'earlier_work' }], earlier: { state: 'not_tried_yet' },
  limits: { contactLevel: 'none', pastLimits: [], notOrdered: [], toConfirm: [] }, workout: null,
  drill: { gym: 'runs_this_version', hidden: false, gymVersion: 1, needsCue: false, assignable: true, requiresCoachAuthorization: false, levelMarks: [] },
};
const list = (over: Row = {}): Row => ({
  ok: true, listed: true, read_by_account_id: 'acct-1', created: true, draftId: 'draft-9', athleteId: 'ath-1', createdAt: '2026-11-02T17:04:00.000Z', askedOn: '2026-11-02', ordering: 'unordered',
  athleteIsMinor: false, askFor: [], notes: [], harderThan: null, options: [option], pastALimit: [], changed: [], gymStopRules: [], hold: null, restriction: null,
  limits: Object.fromEntries(LIMIT_NAMES.map((name) => [name, { row: 'not_set', value: null, setOn: null, setByRole: null, whereSet: WHERE_LIMIT_IS_SET[name] }])),
  drills: [{ lineage: 'Zig', version: 1, level: 'B', held: { name: 'Zig', contactLevel: 'none', atLevel: { asks: 'One jab.', contactLevel: 'none' }, stopRules: ['Stop.'], gymStopRules: [] } }], ...over,
});

const at = (path: string) => asked.filter((each) => each.path.startsWith(path)).at(-1)!;
const CHOICES = 'shadow/options?athleteId=';
const PLAN = 'coach/intervention-protocols';
const sent = () => asked.map(({ path, method }) => `${method} ${path}`);
const tap = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const write = (label: string, value: string) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });
const RELOAD = 'Read this list again';
const TITLE = 'Able, Standard (B)';
const WRITE = `Write the plan: ${TITLE}`;
const SAVE = `Save this plan: ${TITLE}`;

async function page(choices: Row = open()) {
  const view = render(<Page athleteId="ath-1" />);
  await at('coach/behaviour-keys').reply(200, NAMES);
  await at(CHOICES).reply(200, choices);
  asked = [];
  return view;
}
/** The list of one gap, asked for and on the page. */
async function listed(gap: string) {
  await act(async () => { fireEvent.change(screen.getByLabelText(`What to work on: ${gap}`), { target: { value: 'behaviour:bk_slip' } }); });
  await tap(`Show options: ${gap}`);
}
async function choose(gap: string) {
  await listed(gap);
  await at('shadow/options').reply(200, list());
  await tap('Choose this: Zig, Standard (B)');
  await tap('Save this choice: Zig, Standard (B)');
  await at('shadow/options/accept').reply(200, { ok: true, created: true, acceptanceId: 'acc-2', decisionId: 'd', acceptedOn: '2026-11-05' });
}

describe('the names', () => {
  test('are read once for every card, the active ones only', async () => {
    await page(open([choice()]));
    expect(screen.getByText('For Slips the jab.')).toBeVisible();
    for (const gap of ['one', 'two']) expect(within(screen.getByLabelText(`What to work on: ${gap}`)).getAllByRole('option').map((each) => each.textContent)).toEqual(['Pick one', 'Energy', 'Slips the jab']);
    expect(asked).toEqual([]);
  });

  test.each<[string, (ask: Asked) => Promise<void>]>([
    ['no answer', (ask) => ask.lose()], ['a refusal', (ask) => ask.reply(403, { error: 'No.' })], ['no list', (ask) => ask.reply(200, { ok: true })], ['a name with no status', (ask) => ask.reply(200, { ok: true, keys: [{ behaviour_key: 'a', label: 'A' }] })],
  ])('%s: they could not be loaded, and never that there are none', async (_name, answer) => {
    render(<Page athleteId="ath-1" />);
    await answer(at('coach/behaviour-keys'));
    expect(screen.getAllByText('The behaviour names could not be loaded. Reload to try again.')).toHaveLength(2);
  });

  test('not before an athlete is picked, not again for the next one, and again when the page was hidden', async () => {
    const shown = (mode: 'visible' | 'hidden', athleteId: string) => <Activity mode={mode}><Page athleteId={athleteId} /></Activity>;
    const view = render(shown('visible', ''));
    expect(asked).toEqual([]);
    view.rerender(shown('visible', 'ath-1'));
    await act(async () => { view.rerender(shown('hidden', 'ath-1')); });
    expect(at('coach/behaviour-keys').signal.aborted).toBe(true);
    await act(async () => { view.rerender(shown('visible', 'ath-1')); });
    expect(sent().filter((each) => each.includes('behaviour-keys'))).toHaveLength(2);
    await at('coach/behaviour-keys').reply(200, NAMES);
    asked = [];
    view.rerender(shown('visible', 'ath-2'));
    expect(sent()).toEqual([`GET ${CHOICES}ath-2`]);
    expect(screen.getByLabelText('What to work on: one')).toHaveTextContent('Slips the jab');
  });
});

describe('a choice made on one card', () => {
  test('is on the list above, which says nothing while it reads', async () => {
    await page();
    await choose('one');
    expect([sent().at(-1), screen.queryByText('Loading what was chosen...')]).toEqual([`GET ${CHOICES}ath-1`, null]);
    await at(CHOICES).reply(200, open([choice({ acceptanceId: 'acc-2', name: 'Zig' })]));
    expect(screen.getByRole('button', { name: 'Give this out: Zig, Standard (B)' })).toBeVisible();
    expect(screen.getByText('Chosen on November 5, 2026: Zig, Standard (B). Nothing has been given out yet. It is under “Chosen, not given out yet”, above the gaps.')).toHaveFocus();
    // Once: the list is not read for the same choice again when a form on it comes and goes.
    await tap('Give this out: Zig, Standard (B)');
    await at('shadow/options?draftId').reply(200, list());
    await tap('Give this out: Zig, Standard (B)');
    expect(asked.filter((each) => each.path.startsWith(CHOICES))).toHaveLength(1);
  });

  test('the page hidden while the list reads for it: it reads again once the page is back', async () => {
    const shown = (mode: 'visible' | 'hidden') => <Activity mode={mode}><Page athleteId="ath-1" /></Activity>;
    const view = render(shown('visible'));
    await at('coach/behaviour-keys').reply(200, NAMES);
    await at(CHOICES).reply(200, open());
    await choose('one');
    asked = asked.slice(-1);
    await act(async () => { view.rerender(shown('hidden')); });
    await act(async () => { view.rerender(shown('visible')); });
    expect(sent()).toEqual([`GET ${CHOICES}ath-1`, `GET ${CHOICES}ath-1`]);
  });

  test('a list that was closed is no choice: nothing is read', async () => {
    await page();
    await listed('one');
    await at('shadow/options').reply(200, list());
    await tap('Close this list: one');
    await tap('Close this list: none of these');
    await at('shadow/options/close').reply(200, { ok: true, created: true, closedAs: 'none', closedOn: '2026-11-05' });
    expect(sent().filter((each) => each.includes(CHOICES))).toEqual([]);
  });

  test('the list could not be read: that is said, with what was there before', async () => {
    await page(open([choice()]));
    await choose('one');
    await at(CHOICES).lose();
    expect(screen.getByText('What was chosen for this athlete could not be read. This is what was read before.')).toBeVisible();
    expect(screen.getByRole('button', { name: `Give this out: ${TITLE}` })).toBeVisible();
  });

  test('waits while a plan is being written, so that nothing typed is lost', async () => {
    await page(open([], [choice()]));
    await tap(WRITE);
    await write('Why you think this will help', 'Made-up reason');
    await choose('two');
    expect(sent().filter((each) => each.includes(CHOICES))).toEqual([]);
    await tap(RELOAD);
    expect(sent().filter((each) => each.includes(CHOICES))).toEqual([]);
    expect(screen.getByText('Save the plan, or press “Write the plan” again to put it away, before you read this list again.')).toBeVisible();
    await tap(WRITE);
    expect(sent().filter((each) => each.includes(CHOICES))).toHaveLength(1);
    await at(CHOICES).reply(200, open([choice({ acceptanceId: 'acc-2', name: 'Zig' })], [choice()]));
    // Put away, not thrown away.
    await tap(WRITE);
    expect(screen.getByLabelText('Why you think this will help')).toHaveValue('Made-up reason');
  });
});

describe('one end for all', () => {
  const all = () => ['gap-open-choices', 'one', 'two'].map((id) => screen.getByTestId(id).textContent);
  const SIGN_IN = 'Your sign-in has ended. Sign in again, then reload.';
  const CHANGED = 'The signed-in account changed. Reload.';

  test('a gap’s card learns that the sign-in ended', async () => {
    await page(open([choice()]));
    await listed('one');
    await at('shadow/options').reply(401, {});
    expect(all()).toEqual([ENDED_ELSEWHERE, SIGN_IN, ENDED_ELSEWHERE]);
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  test('the list above learns it', async () => {
    await page(open([choice()]));
    await tap(RELOAD);
    await at(CHOICES).reply(404, { error: 'Not found' });
    expect(all()).toEqual(['This athlete could not be found, or your access to their work has ended. Reload to check.', ENDED_ELSEWHERE, ENDED_ELSEWHERE]);
  });

  test('another account answers a card that had asked nothing before: what the others show was the first one’s', async () => {
    await page(open([choice()]));
    await listed('two');
    await at('shadow/options').reply(200, list({ read_by_account_id: 'acct-2' }));
    expect(all()).toEqual([ENDED_ELSEWHERE, ENDED_ELSEWHERE, CHANGED]);
  });

  test('another athlete’s very first answer, to another account: the page was the first one’s', async () => {
    const view = await page();
    view.rerender(<Page athleteId="ath-2" />);
    await at(CHOICES).reply(200, open([], [], { athleteId: 'ath-2', read_by_account_id: 'acct-2' }));
    expect(all()).toEqual([CHANGED, ENDED_ELSEWHERE, ENDED_ELSEWHERE]);
  });

  test('another athlete starts again, and is still read by the first account only', async () => {
    const view = await page();
    await listed('one');
    await at('shadow/options').reply(404, { error: 'Not found' });
    view.rerender(<Page athleteId="ath-2" />);
    await at(CHOICES).reply(200, open([], [], { athleteId: 'ath-2' }));
    expect(screen.getByText('Nothing is waiting to be given out.')).toBeVisible();
    await tap(RELOAD);
    await at(CHOICES).reply(200, open([], [], { athleteId: 'ath-2', read_by_account_id: 'acct-2' }));
    expect(all()).toEqual([CHANGED, ENDED_ELSEWHERE, ENDED_ELSEWHERE]);
  });
});

describe('the plan', () => {
  const BOXES = ['Title', 'The problem you saw', 'Why you think this will help', 'What you will do', 'What should change, and by about when'];
  const values = () => BOXES.map((label) => (screen.getByLabelText(label) as HTMLTextAreaElement).value);
  const LOOK = 'No clear answer came back, so it is not known whether the plan was written. Open the plans and look before you write it again.';
  const posted = () => asked.filter((each) => each.method === 'POST');
  async function writing(given: Row = choice(), title = TITLE) {
    const view = await page(open([], [given]));
    await tap(`Write the plan: ${title}`);
    return view;
  }
  async function sending() {
    await write('Why you think this will help', 'Made-up reason');
    await tap(SAVE);
    await at(CHOICES).reply(200, open());
  }

  test('has the coach’s own words in it, asks who is signed in, and names the athlete and the behaviour', async () => {
    await writing();
    expect(values()).toEqual(['Able, Standard (B), for Slips the jab', 'Slips the jab', '', MINE.text, MINE.expectedOutcome]);
    expect(screen.getByText('This plan is about this athlete and “Slips the jab”.')).toBeVisible();
    await tap(SAVE);
    expect([asked, screen.getByText('Fill in every box first. Nothing was sent.')]).toEqual([[], expect.anything()]);
    await write('Why you think this will help', 'Made-up reason');
    await write('What you will do', 'Slow rounds first');
    await tap(SAVE);
    expect(sent()).toEqual([`GET ${CHOICES}ath-1`]);
    // Neither button does anything now.
    await tap(SAVE);
    await tap(WRITE);
    expect(asked).toHaveLength(1);
    expect(screen.getByLabelText('Title')).toBeDisabled();
    await at(CHOICES).reply(200, open());
    expect([posted().length, at(PLAN).body]).toEqual([1, {
      title: 'Able, Standard (B), for Slips the jab', target_problem: 'Slips the jab', hypothesis: 'Made-up reason', intervention_description: 'Slow rounds first', expected_outcome: MINE.expectedOutcome,
      athlete_id: 'ath-1', behaviour_key: 'bk_slip',
    }]);
    await at(PLAN).reply(200, { item: {} });
    expect(screen.getByText('The plan is written: Able, Standard (B), for Slips the jab.')).toBeVisible();
    expect([screen.queryByRole('button', { name: WRITE }), screen.queryByRole('button', { name: SAVE }), screen.getByRole('button', { name: RELOAD }).getAttribute('aria-disabled')]).toEqual([null, null, 'false']);
  });

  test('energy: no plan can name it, and that is said before the press', async () => {
    await writing(choice({ target: { kind: 'energy' } }));
    expect(values().slice(0, 2)).toEqual(['Able, Standard (B), for energy', 'Energy']);
    expect(screen.getByText('This plan is about this athlete. A plan cannot name energy, so this work will not be counted on energy.')).toBeVisible();
    await sending();
    expect(at(PLAN).body).toEqual(expect.objectContaining({ athlete_id: 'ath-1' }));
    expect(at(PLAN).body).not.toHaveProperty('behaviour_key');
  });

  test('an athlete whose id has signs in it: the same one is asked about and named', async () => {
    render(<Page athleteId="a&b=c" />);
    await at('coach/behaviour-keys').reply(200, NAMES);
    await at(CHOICES).reply(200, open([], [choice()], { athleteId: 'a&b=c' }));
    asked = [];
    await tap(WRITE);
    await sending();
    expect([sent()[0], at(PLAN).body.athlete_id]).toEqual([`GET ${CHOICES}a%26b%3Dc`, 'a&b=c']);
  });

  test('a name that is retired: refused, said, and nothing typed is lost', async () => {
    await writing(choice({ target: { kind: 'behaviour', behaviourKey: 'bk_old' }, decision: null }));
    expect(values()).toEqual([TITLE, '', '', '', '']);
    expect(screen.getByText('This plan is about this athlete and the behaviour this was chosen for.')).toBeVisible();
    for (const label of BOXES) await write(label, `Made-up ${label}`);
    await tap(SAVE);
    await at(CHOICES).reply(200, open());
    expect(at(PLAN).body.behaviour_key).toBe('bk_old');
    await at(PLAN).reply(400, { error: 'That behaviour name is retired. Pick an active one.' });
    expect(screen.getByText('The plan was not written. That behaviour name is retired. Pick an active one.')).toBeVisible();
    expect([values()[0], screen.getByRole('button', { name: SAVE }).getAttribute('aria-disabled')]).toEqual(['Made-up Title', 'false']);
  });

  test.each<[string, (ask: Asked) => Promise<void>]>([['no answer', (ask) => ask.lose()], ['the server failed', (ask) => ask.reply(500, {})]])('%s: nobody knows, and it is never sent again', async (_name, answer) => {
    await writing();
    await sending();
    await answer(at(PLAN));
    expect(screen.getByText(LOOK)).toBeVisible();
    expect([posted().length, screen.queryByRole('button', { name: WRITE }), screen.queryByRole('button', { name: SAVE })]).toEqual([1, null, null]);
    expect(screen.getByRole('link', { name: `Open the plans: ${TITLE}` })).toHaveAttribute('href', '/coach/intervention-protocols');
  });

  test.each<[string, (ask: Asked) => Promise<void>, string]>([
    ['one nobody knows of', (ask) => ask.lose(), LOOK], ['one that is written', (ask) => ask.reply(200, { item: {} }), 'The plan is written: Able, Standard (B), for Slips the jab.'],
  ])('%s: reading the list again does not offer a second', async (_name, answer, words) => {
    await writing();
    await sending();
    await answer(at(PLAN));
    await tap(RELOAD);
    await at(CHOICES).reply(200, open([], [choice(), choice({ acceptanceId: 'acc-2', name: 'Zig' })]));
    expect([screen.getByText(words), screen.queryByRole('button', { name: WRITE }), screen.getByRole('button', { name: 'Write the plan: Zig, Standard (B)' })]).toEqual([expect.anything(), null, expect.anything()]);
  });

  test('two being written: putting one away leaves the list waiting for the other', async () => {
    await page(open([], [choice(), choice({ acceptanceId: 'acc-2', name: 'Zig' })]));
    await tap(WRITE);
    await tap('Write the plan: Zig, Standard (B)');
    await tap(WRITE);
    await tap(RELOAD);
    expect(asked).toEqual([]);
    await tap('Write the plan: Zig, Standard (B)');
    await tap(RELOAD);
    expect(sent()).toEqual([`GET ${CHOICES}ath-1`]);
  });

  test('another coach signed in meanwhile: no plan is written as them, and everything goes', async () => {
    await writing();
    await write('Why you think this will help', 'Made-up reason');
    await tap(SAVE);
    await at(CHOICES).reply(200, open([], [], { read_by_account_id: 'acct-2' }));
    expect([posted(), screen.getByTestId('gap-open-choices').textContent]).toEqual([[], 'The plan was not written. The signed-in account changed. Reload.']);
  });

  test.each([
    ['before it', 401, 'The plan was not written. Your sign-in has ended. Sign in again, then reload.'], ['at it', 404, 'The plan was not written. This athlete could not be found, or your access to their work has ended. Reload to check.'],
  ])('access that ended %s', async (when, status, words) => {
    await writing();
    await write('Why you think this will help', 'Made-up reason');
    await tap(SAVE);
    if (when === 'at it') await at(CHOICES).reply(200, open());
    await asked.at(-1)!.reply(status, { error: 'Not found' });
    expect(screen.getByTestId('gap-open-choices').textContent).toBe(words);
  });

  test('who is signed in cannot be told: nothing is sent, and it can be pressed again', async () => {
    await writing();
    await write('Why you think this will help', 'Made-up reason');
    for (const answer of [(ask: Asked) => ask.lose(), (ask: Asked) => ask.reply(200, { ok: true })]) {
      await tap(SAVE);
      await answer(at(CHOICES));
      expect([posted(), screen.getByText('The plan was not written. The app could not check who is signed in. Press again.')]).toEqual([[], expect.anything()]);
    }
  });

  test('the page hidden: before it was sent nothing was, and after it nobody knows', async () => {
    const shown = (mode: 'visible' | 'hidden') => <Activity mode={mode}><Page athleteId="ath-1" /></Activity>;
    const view = render(shown('visible'));
    const away = async () => { await act(async () => { view.rerender(shown('hidden')); }); await act(async () => { view.rerender(shown('visible')); }); };
    await at('coach/behaviour-keys').reply(200, NAMES);
    await at(CHOICES).reply(200, open([], [choice()]));
    await tap(WRITE);
    await write('Why you think this will help', 'Made-up reason');
    await tap(SAVE);
    await away();
    await at(CHOICES).reply(200, open());
    expect([posted(), at(CHOICES).signal.aborted, screen.getByText('Nothing was sent. Press again.')]).toEqual([[], true, expect.anything()]);
    await tap(SAVE);
    await at(CHOICES).reply(200, open());
    await away();
    expect([posted().length, screen.getByText(LOOK)]).toEqual([1, expect.anything()]);
  });
});
