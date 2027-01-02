/** @jest-environment jsdom */

// The card of "Show options" (slice 15c-1): one press is one request, a lost answer is asked for again with the same key,
// and a list is only ever shown for the athlete and the question it was asked for. Its sentences: gapOptionsWords.test.ts.

import '@testing-library/jest-dom';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Activity, type ComponentProps } from 'react';

import { GapOptions as Card } from './GapOptions';
import { useOptionCards } from './optionCards';

/** The card as the page draws it, with what the cards of one page share. */
function GapOptions(props: Omit<ComponentProps<typeof Card>, 'cards'>) {
  return <Card {...props} cards={useOptionCards(props.athleteId)} />;
}

type Row = Record<string, unknown>;
const CAPS = '/coach/sparring-exposure#sparring-caps';
const LIMITS = '/coach/sparring-exposure#athlete-limits';
const option = (name: string, over: Row = {}): Row => ({
  key: name, name, spars: false, identity: { kind: 'drill', lineage: name, version: 1, demandLevel: 'B' }, currentVersion: 1, otherVersionsListed: [], reasons: [{ via: 'earlier_work' }],
  earlier: { state: 'not_tried_yet' }, limits: { contactLevel: 'none', status: 'clear', pastLimits: [], notOrdered: [], toConfirm: [] }, workout: null,
  drill: { gym: 'runs_this_version', hidden: false, gymVersion: 1, needsCue: false, assignable: true, requiresCoachAuthorization: false, levelMarks: [] }, ...over,
});
const past = (name: string) => option(name, { limits: { contactLevel: 'open_sparring', status: 'past_limit', pastLimits: [{ limit: 'max_hard_open_sessions_per_7_days', most: 1 }], notOrdered: [], toConfirm: [] } });
const list = (names: string[], over: Row = {}): Row => {
  const { pastALimit = [] } = over as { pastALimit?: Row[] };
  const options = names.map((name) => option(name));
  const notSet = (whereSet: string) => ({ row: 'not_set', value: null, setOn: null, setByRole: null, whereSet });
  return {
    ok: true, listed: true, read_by_account_id: 'acct-1', created: true, draftId: 'd', athleteId: 'ath-1', createdAt: '2026-11-02T17:04:00.000Z', askedOn: '2026-11-02', ordering: 'unordered', athleteIsMinor: false, askFor: [], notes: [],
    harderThan: null, options, pastALimit, changed: [], gymStopRules: [], hold: null, restriction: null,
    limits: { heat_exposure_minutes_per_session: notSet(LIMITS), weight_cut_max_percent_body_weight: notSet(LIMITS), supervision: notSet(LIMITS), highest_allowed_stage: notSet(CAPS), max_hard_open_sessions_per_7_days: notSet(CAPS) },
    drills: [...options, ...pastALimit].map(({ name }) => ({ lineage: name, version: 1, level: 'B', held: { name, contactLevel: 'none', atLevel: null, stopRules: [`Stop rule of ${String(name)}`], gymStopRules: [] } })), ...over,
  };
};
const STOPPED = { ok: true, listed: false, read_by_account_id: 'acct-1', reason: 'limits_not_set', missing: [{ limit: 'supervision', whereSet: LIMITS }], unreadable: [] };

interface Asked { body: Row; signal: AbortSignal; reply: (status: number, body: unknown) => Promise<void>; lose: () => Promise<void> }
let asked: Asked[];
beforeEach(() => {
  asked = [];
  global.fetch = jest.fn((input: RequestInfo | URL, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
    expect([String(input), init.method, init.headers]).toEqual([expect.stringMatching(/\/api\/pilot\/shadow\/options$/), 'POST', { 'Content-Type': 'application/json' }]);
    asked.push({
      body: JSON.parse(String(init.body)) as Row, signal: init.signal!,
      reply: (status, body) => act(async () => { resolve({ ok: status < 400, status, json: async () => body } as Response); }), lose: () => act(async () => { reject(new TypeError('gone')); }),
    });
  })) as unknown as typeof fetch;
});
afterEach(cleanup);

const NAMES = [{ behaviour_key: 'bk_slip', label: 'Slips the jab' }, { behaviour_key: 'bk_feet', label: 'Feet under them' }];
const props = (over: Partial<ComponentProps<typeof GapOptions>> = {}) => ({ athleteId: 'ath-1', gapId: 'gap-1', gapName: 'Made-up gap', behaviours: NAMES, ...over });
const card = (over = {}) => render(<GapOptions {...props(over)} />);
const button = () => screen.getByRole('button', { name: 'Show options: Made-up gap' });
const press = () => act(async () => { fireEvent.click(button()); });
const TARGET = 'What to work on: Made-up gap';
const pick = (value: string, label = TARGET) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });
const status = () => screen.getByRole('status').textContent;
/** The option's name of each heading: every drill here is at Standard (B). */
const shown = () => screen.queryAllByRole('article').map((each) => within(each).getAllByRole('heading')[0].textContent!.replace(/, Standard \(B\)$/, ''));
const HARDER = 'Look for something harder than a drill the athlete does now: Made-up gap';
const NOW = 'The drill and level now: Made-up gap';
const LOST = 'No list came back. Press “Show options” again to ask for the same list.';

test('nothing is asked until a target is picked and the button pressed; then one request, with this athlete, gap and target', async () => {
  card();
  expect(button()).toBeDisabled();
  await pick('behaviour:bk_slip');
  expect(asked).toEqual([]);
  await press();
  expect(asked.map(({ body }) => body)).toEqual([{ athleteId: 'ath-1', gapId: 'gap-1', target: { kind: 'behaviour', behaviourKey: 'bk_slip' }, harderThan: null, requestKey: expect.stringMatching(/^options-[0-9a-f]{32}$/) }]);
  // It keeps the keyboard's place while it asks, and another press does nothing.
  button().focus();
  await press();
  expect([status(), button().getAttribute('aria-disabled'), document.activeElement === button(), asked.length]).toEqual(['Making the list...', 'true', true, 1]);
  await asked[0].reply(200, list(['Zig', 'Able']));
  expect([status(), shown(), button().getAttribute('aria-disabled')]).toEqual(['The list is below.', ['Able', 'Zig'], 'false']);
});

test('two clicks before the card has drawn again: the first request is stopped, so only one answer can ever be shown', async () => {
  card();
  await pick('energy');
  await act(async () => { button().click(); button().click(); });
  expect(asked.slice(0, -1).map(({ signal }) => signal.aborted)).toEqual(asked.slice(0, -1).map(() => true));
  expect([asked.at(-1)!.signal.aborted, new Set(asked.map(({ body }) => body.requestKey)).size]).toEqual([false, 1]);
});

test('energy is asked for as energy, and a request can be for no gap', async () => {
  card({ gapId: null });
  await pick('energy');
  await press();
  expect(asked[0].body).toEqual(expect.objectContaining({ gapId: null, target: { kind: 'energy' } }));
  await asked[0].reply(200, list(['Able']));
  expect(screen.queryByLabelText(HARDER)).toBeNull();
});

test('the list, as a coach reads it: limits with their links, no ranking, each option with its stop rules, and those past a limit under their own heading', async () => {
  card();
  await pick('energy');
  await press();
  await asked[0].reply(200, list(['Able'], { pastALimit: [past('Round')], notes: [{ note: 'uncoded_drills', count: 3 }], hold: 'unreadable' }));
  const headings = screen.getAllByRole('heading').map((each) => each.textContent);
  expect(screen.getAllByRole('heading').map((each) => each.tagName)).toEqual(['H3', 'H4', 'H4', 'H5', 'H4', 'H5', 'H4', 'H4']);
  expect(headings).toEqual(['Options to work on', 'This athlete’s limits', 'Options', 'Able, Standard (B)', 'Past a limit a coach set', 'Round, Standard (B)', 'About this list', 'Not from this list']);
  expect(screen.getByText('Listed by name. This is not a ranking.')).toBeVisible();
  expect(screen.getByText('Whether this athlete is under a training hold could not be read. Do not read this as “no hold”.')).toBeVisible();
  expect(screen.getAllByRole('link').map((each) => [each.textContent, each.getAttribute('href')])).toEqual([
    ...[LIMITS, LIMITS, LIMITS, CAPS, CAPS].map((href) => ['Where it is set', href]), ['Open the Drill Library', '/coach/drills']]);
  expect(screen.getByRole('link', { name: 'Where it is set: Supervision the coach requires: not set' })).toBeVisible();
  expect(screen.getByText(/^This list was made on November 2, 2026 at 12:04 PM\./)).toBeVisible();
  expect(screen.getByText('Each one says which limit it goes over. That does not stop a coach choosing it.')).toBeVisible();
  expect(screen.getByText('That page does not know which athlete this is. Pick the athlete again there.')).toBeVisible();
  for (const [at, name] of ['Able', 'Round'].entries()) {
    const drawn = within(screen.getAllByRole('article')[at]);
    expect(drawn.getByRole('list')).toHaveTextContent(`Stop rule of ${name}`);
    expect(drawn.getByText('Your gym runs it.')).toBeVisible();
    expect(drawn.getByText(name === 'Able' ? 'Contact: No contact.' : 'Contact: Open sparring.')).toBeVisible();
  }
  // Nothing on it is folded away.
  expect(document.querySelector('details, [hidden], [aria-hidden="true"]')).toBeNull();
});

test('a workout: each step has its own heading and its own stop rules', async () => {
  const facts = option('Able').drill as Row;
  const workout = option('Made-up workout', { identity: { kind: 'workout', lineage: 'w', version: 1, demandLevel: null }, drill: null, workout: { requiresCoachAuthorization: false, steps: [
    { ordinal: 1, typed: false, drill: { lineage: 'Able', version: 1, demandLevel: 'B', ...facts } }, { ordinal: 2, typed: true, drill: null }] } });
  card();
  await pick('energy');
  await press();
  await asked[0].reply(200, { ...list(['Able']), options: [workout] });
  const drawn = within(screen.getByRole('article'));
  expect(drawn.getAllByRole('heading').map((each) => each.textContent)).toEqual(['Made-up workout', 'Step 1: Able, version 1, Standard (B)', 'Step 2: no library drill named']);
  expect(drawn.getAllByRole('list').map((each) => each.textContent)).toEqual(['Stop rule of Able', 'Not known: this step names no drill.']);
  expect(drawn.getByText('The app cannot check it. Open the workout to read it.')).toBeVisible();
});

test('an empty list, and one where every option passes a limit, say so', async () => {
  card();
  await pick('energy');
  await press();
  await asked[0].reply(200, list([]));
  expect(screen.getByText('Nothing was found for this.')).toBeVisible();
  await press();
  await asked[1].reply(200, list([], { pastALimit: [past('Round')] }));
  expect(screen.getByText('Every option goes over a limit. They are below.')).toBeVisible();
});

test('a stop: what is missing and where it is set, and no option', async () => {
  card();
  await pick('energy');
  await press();
  await asked[0].reply(200, STOPPED);
  expect([status(), shown()]).toEqual(['No options yet. A limit is not set for this athlete, who is under 18.', []]);
  expect(screen.getByText(/^Supervision the coach requires: not set\./)).toContainElement(screen.getByRole('link', { name: 'Where it is set: Supervision the coach requires: not set.' }));
  expect(screen.getByText('That page does not know which athlete this is. Pick the athlete again there. Then come back and press “Show options” again.')).toBeVisible();
});

test('after a lost answer, or a server that failed, the same question is asked with the same key; after an answer, with a new one', async () => {
  card();
  await pick('energy');
  await press();
  await asked[0].lose();
  expect([status(), shown()]).toEqual([LOST, []]);
  await press();
  await asked[1].reply(500, { error: 'Not ready' });
  expect(status()).toBe(LOST);
  await press();
  await asked[2].reply(200, list(['Able']));
  await press();
  expect(shown()).toEqual([]);
  await asked[3].reply(409, { error: 'That behaviour name is retired. Nothing was saved. Pick an active one.', code: 'IMPROVEMENT_DRAFT_BEHAVIOUR_RETIRED' });
  await press();
  const keys = asked.map(({ body }) => body.requestKey);
  expect([keys[1] === keys[0], keys[2] === keys[0], new Set(keys).size]).toEqual([true, true, 3]);
});

test.each<[string, number, Row, string]>([
  ['an ended sign-in', 401, { error: 'Unauthorized' }, 'Your sign-in has ended. Sign in again, then reload.'],
  ['a role that may not', 403, { error: 'Forbidden' }, 'This athlete could not be found, or your access to their work has ended. Reload to check.'],
  ['an athlete not theirs', 404, { error: 'Not found' }, 'This athlete could not be found, or your access to their work has ended. Reload to check.'],
  ['a gap that is gone', 404, { error: 'That gap was not found.', code: 'GAP_NOT_FOUND' }, 'That gap was not found.'],
  ['a request it refuses', 409, { error: 'That behaviour name is retired. Nothing was saved. Pick an active one.', code: 'X' }, 'That behaviour name is retired. Nothing was saved. Pick an active one.'],
  ['an answer it does not know', 200, { ok: true, listed: true }, 'The list could not be read, so it is not shown. Reload the page.'],
  ['a list for another athlete', 200, list(['Able'], { athleteId: 'ath-2' }), 'The list could not be read, so it is not shown. Reload the page.'],
])('%s takes the old list away and is said', async (_name, code, body, words) => {
  card();
  await pick('energy');
  await press();
  await asked[0].reply(200, list(['Able']));
  expect(shown()).toEqual(['Able']);
  await press();
  await asked[1].reply(code, body);
  expect([status(), shown()]).toEqual([words, []]);
});

describe('one list, one athlete, one question', () => {
  test('an answer that comes late for the first athlete is not shown for the second', async () => {
    const view = card();
    await pick('energy');
    await press();
    view.rerender(<GapOptions {...props({ athleteId: 'ath-2' })} />);
    expect(asked[0].signal.aborted).toBe(true);
    await asked[0].reply(200, list(['Able']));
    expect([status(), shown(), screen.getByLabelText<HTMLSelectElement>(TARGET).value]).toEqual(['', [], '']);
  });
  test('a list that is shown goes with its athlete, and with its gap', async () => {
    for (const next of [{ athleteId: 'ath-2' }, { gapId: 'gap-2' }]) {
      const view = card();
      await pick('energy');
      await press();
      await asked.at(-1)!.reply(200, list(['Able']));
      expect(shown()).toEqual(['Able']);
      view.rerender(<GapOptions {...props(next)} />);
      expect(shown()).toEqual([]);
      view.unmount();
    }
  });
  test('another target takes the list away, asks with a new key, also after a lost answer, and a late answer is dropped', async () => {
    card();
    await pick('energy');
    await press();
    await asked[0].lose();
    await pick('behaviour:bk_slip');
    expect(status()).toBe('');
    await press();
    expect(asked[1].body.requestKey).not.toBe(asked[0].body.requestKey);
    await pick('behaviour:bk_feet');
    expect(asked[1].signal.aborted).toBe(true);
    await asked[1].reply(200, list(['Able']));
    expect([status(), shown()]).toEqual(['', []]);
    await press();
    await asked[2].reply(200, list(['Able']));
    await pick('energy');
    expect(shown()).toEqual([]);
  });
});

describe('something harder', () => {
  async function withAList() {
    card();
    await pick('behaviour:bk_slip');
    expect(screen.queryByLabelText(HARDER)).toBeNull();
    await press();
    await asked[0].reply(200, list(['Zig', 'Able']));
  }
  const tick = () => act(async () => { fireEvent.click(screen.getByLabelText(HARDER)); });
  test('starts off; ticked, a drill and level of the list is picked first, and that is what is asked', async () => {
    await withAList();
    expect(screen.getByLabelText(HARDER)).not.toBeChecked();
    await tick();
    expect([shown(), (button() as HTMLButtonElement).disabled]).toEqual([[], true]);
    expect([...screen.getByLabelText<HTMLSelectElement>(NOW).options].map((each) => each.textContent)).toEqual(['Pick one', 'Able, version 1, Standard (B)', 'Zig, version 1, Standard (B)']);
    await pick(JSON.stringify({ lineage: 'Zig', version: 1, demandLevel: 'B' }), NOW);
    await press();
    expect(asked[1].body).toEqual(expect.objectContaining({ harderThan: { lineage: 'Zig', version: 1, demandLevel: 'B' } }));
    expect(asked[1].body.requestKey).not.toBe(asked[0].body.requestKey);
    await asked[1].reply(200, list(['Hard']));
    // The pick stays on offer with the list it led to; another pick takes that list away.
    expect([shown(), screen.getByLabelText<HTMLSelectElement>(NOW).selectedOptions[0].textContent]).toEqual([['Hard'], 'Zig, version 1, Standard (B)']);
    await pick(JSON.stringify({ lineage: 'Able', version: 1, demandLevel: 'B' }), NOW);
    expect(shown()).toEqual([]);
  });
  test('taken off again, the next list is the usual one; and another target starts over', async () => {
    await withAList();
    await tick();
    await pick(JSON.stringify({ lineage: 'Zig', version: 1, demandLevel: 'B' }), NOW);
    await tick();
    await press();
    expect(asked[1].body.harderThan).toBeNull();
    await asked[1].reply(200, list(['Zig', 'Able']));
    await tick();
    expect(screen.getByLabelText<HTMLSelectElement>(NOW).value).toBe('');
    await pick('behaviour:bk_feet');
    expect(screen.queryByLabelText(HARDER)).toBeNull();
  });
  test('an ended sign-in takes the card away, with the drills of the last list', async () => {
    await withAList();
    await tick();
    await pick(JSON.stringify({ lineage: 'Zig', version: 1, demandLevel: 'B' }), NOW);
    await press();
    await asked[1].reply(401, { error: 'Unauthorized' });
    expect(screen.getByTestId('gap-options')).toHaveTextContent(/^Your sign-in has ended\. Sign in again, then reload\.$/);
  });
  test('another target starts with the box off, and the drill picked for the first one is not sent', async () => {
    await withAList();
    await tick();
    await pick(JSON.stringify({ lineage: 'Zig', version: 1, demandLevel: 'B' }), NOW);
    await pick('behaviour:bk_feet');
    await press();
    expect(asked[1].body.harderThan).toBeNull();
    await asked[1].reply(200, list(['Able']));
    expect(screen.getByLabelText(HARDER)).not.toBeChecked();
  });
});

test('names and words from the gym are text, never markup', async () => {
  card({ behaviours: [{ behaviour_key: 'bk_x', label: '<b>Bold</b>' }] });
  await pick('behaviour:bk_x');
  await press();
  await asked[0].reply(200, list(['<img src=x onerror=alert(1)>']));
  expect(shown()).toEqual(['<img src=x onerror=alert(1)>']);
  expect([document.querySelector('img'), document.querySelector('option b')]).toEqual([null, null]);
});

test('a page hidden while the list is being made says no list came back, and the same key is used', async () => {
  const view = render(<Activity mode="visible"><GapOptions {...props()} /></Activity>);
  await pick('energy');
  await press();
  view.rerender(<Activity mode="hidden"><GapOptions {...props()} /></Activity>);
  view.rerender(<Activity mode="visible"><GapOptions {...props()} /></Activity>);
  expect(status()).toBe(LOST);
  await press();
  expect(asked[1].body.requestKey).toBe(asked[0].body.requestKey);
});

test.each<[string, ComponentProps<typeof GapOptions>['behaviours'], string]>([
  ['being read', 'reading', 'Loading the behaviour names...'], ['not read', 'failed', 'The behaviour names could not be loaded. Reload to try again.'],
  ['none', [], 'This gym has no behaviour names yet.'], ['there', NAMES, 'The names coaches use when they report what they saw.'],
])('the behaviour names, %s: said beside the picker, which still offers energy', (_name, behaviours, words) => {
  card({ behaviours });
  expect(screen.getByLabelText(TARGET)).toHaveAccessibleDescription(words);
  expect([...screen.getByLabelText<HTMLSelectElement>(TARGET).options].map((each) => each.textContent)).toEqual(['Pick one', 'Energy', ...(Array.isArray(behaviours) ? behaviours.map((each) => each.label) : [])]);
});

test('no athlete, no card', () => {
  expect(card({ athleteId: '' }).container).toBeEmptyDOMElement();
});
