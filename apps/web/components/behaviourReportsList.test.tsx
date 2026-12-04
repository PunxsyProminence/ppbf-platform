/**
 * @jest-environment jsdom
 */

/*
 * One athlete's behaviour reports on the Passbook entry, read only and staff
 * only (lane REC, REC-2; plan #2394; OD-2026-10-17-022 ruling 2). What is
 * pinned:
 * - one GET for exactly this athlete, and no write;
 * - each report in words (Shown / Not shown, never colour alone), without the
 *   observer's account id, the episode, session or task keys, or the source
 *   quality;
 * - a revision listed once, marked, and an unrevised report not marked;
 * - the 200-row cut said, never read as the whole record;
 * - a failed or refused read never read as "no reports", and an empty list
 *   "none to show", not "none recorded" (open-window taps are left out);
 * - an answer naming another athlete not shown at all.
 */

import { act, render, screen } from '@testing-library/react';

import BehaviourReportsList from './BehaviourReportsList';

type Answer = { status: number; body: unknown };
let answer: Answer;
let calls: Array<{ url: string; method: string }>;

beforeEach(() => {
  calls = [];
  answer = { status: 200, body: { ok: true, observations: [] } };
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET' });
    return { ok: answer.status < 400, status: answer.status, json: async () => answer.body } as Response;
  }) as unknown as typeof fetch;
});

function report(overrides: Record<string, unknown> = {}) {
  return {
    observation_id: 'obs-1',
    athlete_id: 'ath-1',
    behaviour_key: 'bk_0123456789abcdef',
    behaviour_label: 'Drops the right hand after the jab',
    episode_id: 'episode-secret-1',
    session_key: 'session-key-secret',
    task_context_key: 'context-key-secret',
    task_constraint: 'constrained_live',
    fatigue_context: 'unknown',
    polarity: 'occurrence',
    attribution_target: 'coach_cue',
    attribution_certainty: 'probable',
    source_quality: 'quality-secret',
    observer_account_id: 'coach.login@example.org',
    author_role: 'coach',
    supersedes_observation_id: null,
    note: 'Cue was to throw fast, not to return',
    // 02:30 UTC on the 6th is the evening of the 5th at the gym (America/New_York).
    observed_at: '2026-10-06T02:30:00.000Z',
    created_at: '2026-10-05T22:16:00.000Z',
    ...overrides,
  };
}

async function show(athleteId = 'ath-1') {
  render(<BehaviourReportsList athleteId={athleteId} />);
  await act(async () => {});
}

const pageText = () => document.body.textContent ?? '';
// Each text node as its own words: textContent runs lines together ("ShownTask"), which hides a word's edges.
function pageWords(): string {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) words.push(node.textContent ?? '');
  return words.join(' ');
}
// Text, attributes, ids and aria: everything the page carries.
const pageHtml = () => document.body.outerHTML;

test('reads this athlete\'s reports once, by GET, and writes nothing', async () => {
  await show();
  expect(calls).toEqual([{ url: expect.stringMatching(/\/api\/pilot\/coach\/behaviour-observations\?athleteId=ath-1$/), method: 'GET' }]);
});

test('a report reads in words; the account id, keys and source quality stay off the page', async () => {
  answer = {
    status: 200,
    body: {
      ok: true,
      observations: [
        report(),
        report({ observation_id: 'obs-2', polarity: 'counterexample', task_constraint: 'live', attribution_target: 'unresolved', attribution_certainty: 'uncertain', note: '', author_role: 'organization_admin' }),
        report({ observation_id: 'obs-3', task_constraint: 'controlled', attribution_target: 'athlete', attribution_certainty: 'uncertain' }),
        report({ observation_id: 'obs-4', attribution_target: 'task_design', attribution_certainty: 'stated' }),
      ],
    },
  };
  await show();
  const items = screen.getAllByRole('listitem').map((item) => item.textContent ?? '');
  expect(items).toHaveLength(4);
  expect(items[0]).toContain('Drops the right hand after the jab');
  expect(items[0]).toContain('October 5, 2026 at 10:30 PM');
  expect(items[0]).toContain('Shown');
  expect(items[0]).not.toContain('Not shown');
  expect(items[0]).toContain('Task: Constrained live');
  expect(items[0]).toContain('Cause: The coach’s cue (probably)');
  expect(items[0]).toContain('Cue was to throw fast, not to return');
  expect(items[0]).toContain('Written by: Coach');
  expect(items[1]).toContain('Not shown');
  expect(items[1]).toContain('Task: Live');
  expect(items[1]).toContain('Cause not said');
  expect(items[1]).toContain('Written by: Gym Admin');
  // "Cause not said" is the unresolved cause, not an unsure one.
  expect(items[2]).toContain('Task: Controlled');
  expect(items[2]).toContain('Cause: The athlete (not sure)');
  expect(items[3]).toContain('Cause: How the task was set (said for sure)');
  for (const item of items) expect(item).not.toContain('Changed later');
  const html = pageHtml();
  for (const hidden of ['coach.login@example.org', 'episode-secret-1', 'session-key-secret', 'context-key-secret', 'quality-secret', 'bk_0123456789abcdef', 'constrained_live', 'coach_cue', 'obs-1', 'ath-1']) {
    expect(html).not.toContain(hidden);
  }
});

test('no tier, label or bar is drawn beside the reports', async () => {
  answer = { status: 200, body: { ok: true, observations: [report(), report({ observation_id: 'obs-2' })] } };
  await show();
  expect(document.querySelector('progress, meter, [role="progressbar"], [role="meter"]')).toBeNull();
  // The tier engine's own names (patterns/tiers.ts) and any share.
  expect(pageWords()).toContain('Shown');
  expect(pageWords()).not.toMatch(/\b(tier|emerging|pattern|established)\b|%/i);
});

test('a report its coach later changed is listed once, the newer one, marked', async () => {
  answer = {
    status: 200,
    body: {
      ok: true,
      observations: [
        report({ observation_id: 'obs-2', polarity: 'counterexample', supersedes_observation_id: 'obs-1', note: 'On second look, held it' }),
        report({ observation_id: 'obs-1', note: 'First call' }),
      ],
    },
  };
  await show();
  const items = screen.getAllByRole('listitem').map((item) => item.textContent ?? '');
  expect(items).toHaveLength(1);
  expect(items[0]).toContain('On second look, held it');
  expect(items[0]).toContain('Not shown');
  expect(items[0]).toContain('Changed later by the person who wrote it');
  expect(pageText()).not.toContain('First call');
});

const CUT = 'Only the newest 200 reports were read; older ones are not listed.';

test.each([
  [200, true],
  [199, false],
])('%i reports back: the cut is said only when the route\'s limit was reached', async (count, cut) => {
  answer = {
    status: 200,
    body: { ok: true, observations: Array.from({ length: count }, (_, index) => report({ observation_id: `obs-${index}` })) },
  };
  await show();
  expect(screen.getAllByRole('listitem')).toHaveLength(count);
  expect(pageText().includes(CUT)).toBe(cut);
});

test('200 rows back with 10 of them replaced: 190 listed, and the cut still said (it counts rows read)', async () => {
  const observations = Array.from({ length: 200 }, (_, index) => (index < 10
    ? report({ observation_id: `rev-${index}`, supersedes_observation_id: `obs-${index}` })
    : report({ observation_id: `obs-${index - 10}` })));
  answer = { status: 200, body: { ok: true, observations } };
  await show();
  expect(screen.getAllByRole('listitem')).toHaveLength(190);
  expect(pageText()).toContain(CUT);
});

test('no reports reads as none to show, not none recorded (taps of a window still open are left out by the route)', async () => {
  await show();
  expect(pageText()).toContain('No behaviour reports to show.');
  expect(pageText()).not.toMatch(/recorded/i);
});

test.each([
  ['a refusal', { status: 403, body: { error: 'Forbidden' } }, 'Behaviour reports could not be shown for this athlete.'],
  ['not found (how the route answers an athlete out of reach)', { status: 404, body: { error: 'Not found' } }, 'Behaviour reports could not be shown for this athlete.'],
  ['a failed read', { status: 500, body: { error: 'Internal server error' } }, 'Behaviour reports could not be loaded. Try again.'],
  ['a failed read that still carries a list', { status: 502, body: { ok: false, observations: [] } }, 'Behaviour reports could not be loaded. Try again.'],
  ['a row with no report id', { status: 200, body: { ok: true, observations: [report({ observation_id: 7 })] } }, 'Behaviour reports could not be loaded. Try again.'],
  ['an answer with no list', { status: 200, body: { ok: true } }, 'Behaviour reports could not be loaded. Try again.'],
  ['a report naming another athlete', { status: 200, body: { ok: true, observations: [report(), report({ observation_id: 'obs-9', athlete_id: 'ath-2', note: 'Someone else' })] } }, 'Behaviour reports could not be loaded. Try again.'],
  ['a row that is not a report', { status: 200, body: { ok: true, observations: [report(), null] } }, 'Behaviour reports could not be loaded. Try again.'],
])('%s reads as what it is, never as "no reports" and never as part of a list', async (_label, given, words) => {
  answer = given;
  await show();
  expect(pageText()).toContain(words);
  expect(pageText()).not.toContain('No behaviour reports to show.');
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  expect(pageText()).not.toContain('Someone else');
  expect(pageText()).not.toContain('Internal server error');
});

// Every word on the section sits under a class the kiosk surface floors at 19.1px.
function expectFloorClasses() {
  const section = document.querySelector('section');
  expect(section).not.toBeNull();
  const walker = document.createTreeWalker(section!, NodeFilter.SHOW_TEXT);
  let checked = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue;
    checked += 1;
    expect(node.parentElement?.closest('.t-body, .t-eyebrow')).not.toBeNull();
  }
  expect(checked).toBeGreaterThan(1);
}

test.each([
  ['loading', null],
  ['a list at the cut', { status: 200, body: { ok: true, observations: Array.from({ length: 200 }, (_, index) => report({ observation_id: `obs-${index}` })) } }],
  ['none to show', { status: 200, body: { ok: true, observations: [] } }],
  ['refused', { status: 403, body: {} }],
  ['failed', { status: 500, body: {} }],
])('words sit at the floor\'s text classes: %s', async (_label, given) => {
  if (given === null) {
    global.fetch = jest.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
  } else {
    answer = given;
  }
  await show();
  expectFloorClasses();
  expect(screen.getByRole('heading', { name: 'Behaviour reports' }).className).toContain('t-eyebrow');
});

test('asked about another athlete, the first athlete\'s reports are not drawn while the next loads, nor when they land late', async () => {
  const gates: Record<string, () => void> = {};
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const id = decodeURIComponent(String(input).split('athleteId=')[1]);
    await new Promise<void>((resolve) => { gates[id] = resolve; });
    const observations = [report({ observation_id: `obs-${id}`, athlete_id: id, note: `Report about ${id}` })];
    return { ok: true, status: 200, json: async () => ({ ok: true, observations }) } as Response;
  }) as unknown as typeof fetch;
  const view = render(<BehaviourReportsList athleteId="ath-1" />);
  await act(async () => { gates['ath-1'](); });
  expect(pageText()).toContain('Report about ath-1');
  await act(async () => { view.rerender(<BehaviourReportsList athleteId="ath-2" />); });
  expect(pageText()).toContain('Loading behaviour reports…');
  expect(pageText()).not.toContain('Report about ath-1');
  await act(async () => { view.rerender(<BehaviourReportsList athleteId="ath-3" />); });
  await act(async () => { gates['ath-3'](); });
  await act(async () => { gates['ath-2'](); });
  expect(pageText()).toContain('Report about ath-3');
  expect(pageText()).not.toContain('Report about ath-2');
});

