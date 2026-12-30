/**
 * @jest-environment jsdom
 */

// CALIBRATION IN BOTH LOOKS (issue #3131), the review, the adjudication desk and the clip picker they share: one server,
// two drawings, the same words, controls, tables and requests in the same order. The new one is the tale of the tape.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import AdjudicatePage from './adjudicate/page';
import ReviewPage from './review/page';

let mockAddress = '';
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockAddress) }));
const mockGates: string[][] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => { mockGates.push(allowedRoles); return children; },
}));

const mark = (event_id: string, more: object = {}) => ({ event_id, event_class: 'punch', actor_track: 'red', start_ms: 1000, end_ms: 1400, punch_type: 'lead_straight', defense_type: null, visibility: 'clear', certainty: 'clear', ...more });
const CLIP = { calibration_clip_id: 'clip-1', clip_code: 'C-01', start_ms: 12000, end_ms: 18000, primary_sampling_reason: 'occlusion' };
const differs = (category: string, field: string, valueA: string | null, valueB: string | null, more: object = {}) => ({ category, field, valueA, valueB, ...more });
const PAIRINGS = [
  { outcome: 'MATCHED', eventA: mark('a1'), eventB: mark('b1', { punch_type: 'rear_hook' }), candidateCount: 1, disagreements: [differs('BOUNDARY', 'start_ms', '1000', '1050', { deltaMs: 50 }), differs('PUNCH_TYPE', 'punch_type', 'lead_straight', 'rear_hook')] },
  { outcome: 'MATCHED', eventA: mark('a2'), eventB: mark('b2'), candidateCount: 1, disagreements: [] },
  { outcome: 'ONLY_IN_A', eventA: mark('a3'), eventB: null, candidateCount: 0, disagreements: [differs('EVENT_MISSED', 'event_id', 'a3', null)] },
  { outcome: 'ONLY_IN_B', eventA: null, eventB: mark('b3'), candidateCount: 0, disagreements: [differs('EVENT_MISSED', 'event_id', null, 'b3')] },
  { outcome: 'MATCH_AMBIGUOUS', eventA: mark('a4'), eventB: null, candidateCount: 3, disagreements: [] },
];
const comparison = (pairings: object[], overlapToleranceMs = 0) => ({
  ok: true, clip: CLIP, disagreement_counts: { EVENT_MISSED: 2, BOUNDARY: 1, TARGET: 0 },
  comparison: {
    calibrationClipId: 'clip-1', annotationSetIdA: 'set-a', annotationSetIdB: 'set-b', annotatorAccountIdA: 'coach-a', annotatorAccountIdB: 'coach-b', ontologyVersion: 'boxing-ontology-0.1',
    matchingPolicy: { policyVersion: 'pilot-v0', calibrationState: 'UNCALIBRATED', overlapToleranceMs }, pairings,
  },
});
const settled = (adjudication_id: string, revision: number, more: object = {}) => ({
  adjudication_id, annotation_set_id_a: 'set-a', annotation_set_id_b: 'set-b', source_event_id_a: 'a1', source_event_id_b: 'b1', revision, resolution_type: 'accept_a', missed_event_verdict: null, adjudicator_account_id: 'admin-1', adjudicated_at: '2026-08-29T00:00:00.000Z', notes: null, fields: [], ...more,
});
const FIELD = { adjudicated_field_id: 'f', field_name: 'punch_type', disagreement_category: 'PUNCH_TYPE', resolved_from: 'adjudicator', resolved_value: 'jab', unresolved: false };
const SETTLED = [settled('d1', 1), settled('d2', 2, { fields: [FIELD, { ...FIELD, adjudicated_field_id: 'g', field_name: 'target', resolved_value: null, unresolved: true }] }), settled('d3', 1, { annotation_set_id_b: 'set-c', source_event_id_b: null, resolution_type: 'unresolvable', missed_event_verdict: 'unresolvable' })];
const reading = (one: string) => ({ annotation_set_id: `set-${one}`, annotator_account_id: `coach-${one}`, ontology_version: 'boxing-ontology-0.1', status: 'submitted' });
const desk = (adjudications: object[], b: object[] = [mark('b1')]) => ({
  ok: true, clip: CLIP, sets: { a: reading('a'), b: reading('b') }, events: { a: [mark('a1'), mark('a2')], b }, adjudications,
  vocabularies: { resolution_types: ['agreement', 'accept_a'], missed_event_verdicts: ['both_distinct'], resolved_from_sources: ['annotator_a'], disagreement_categories: ['PUNCH_TYPE'] },
});
const THREE = { ok: true, pair_selection_required: true, candidate_sets: ['a', 'b', 'c'].map((one) => ({ annotation_set_id: `set-${one}`, annotator_account_id: `coach-${one}` })) };

type Answer = object | 'refused' | 'lost' | 'waiting';
interface Server { at?: string; answers?: Answer[]; studies?: Answer; clips?: Answer; post?: 'saved' | 'refused' | 'broken' | 'answered' | 'lost' | 'waiting' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', Page: () => ReactNode, server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockAddress = server.at ?? 'calibration_clip_id=clip-1';
  mockGates.length = 0;
  asked = [];
  jest.spyOn(Date, 'now').mockReturnValue(7);
  const answers = [...(server.answers ?? [])];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${init?.credentials} ${String(init?.body ?? '')}`);
    const answer = (what: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => what });
    const how = init?.method === 'POST' ? server.post ?? 'saved'
      : url.endsWith('/projects') ? server.studies ?? { projects: [{ calibration_project_id: 'p1', name: 'Jab study' }] }
        : url.includes('/clips?') ? server.clips ?? { clips: [{ calibration_clip_id: 'clip-1', clip_code: 'C-01', start_ms: 0, end_ms: 6000 }] }
          : answers.length > 1 ? answers.shift() : answers[0];
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'refused') return answer({ error: 'This clip is not ready for adjudication.' }, 409);
    if (how === 'broken') return answer({ error: 'Internal error.' }, 500);
    if (how === 'answered') return answer({ error: 'Somebody answered this first.', code: 'CALIBRATION_ADJUDICATION_SUPERSEDED' }, 409);
    if (how === 'saved') return answer({ ok: true, adjudication: { adjudication_id: 'adj-9' } });
    return answer(how as object);
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  expect(mockGates.length).toBeGreaterThan(0);
  for (const roles of mockGates) expect(roles).toEqual(['admin']);
  return container;
}

/** What a screen reader has in a row. One role at a time: a pattern for a role finds nothing, and says nothing. */
const cellsOf = (row: HTMLElement) => ['columnheader', 'cell'].flatMap((role) => within(row).queryAllByRole(role)).map((one) => one.textContent);

/** Every word with the kind of part it stands in, every control with what is in it, every notice, and every table as a screen reader has it. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  return {
    words,
    offers: [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
      one.tagName, one.id, one.id && box.querySelector(`label[for="${one.id}"]`)?.textContent, one.textContent, one.getAttribute('href'), (one as HTMLInputElement).value, (one as HTMLInputElement).checked, (one as HTMLInputElement).disabled,
    ].join('|')),
    notices: [...box.querySelectorAll('.alert, [role="alert"], [role="status"], .working')].map((one) => `${one.getAttribute('role')} ${one.textContent}`),
    tables: screen.queryAllByRole('table').map((table) => [table.querySelector('caption')?.textContent, ...within(table).getAllByRole('row').map((row) => cellsOf(row).join('|'))]),
    asked: [...asked],
  };
}
/** The same visit in both looks, compared after every step of it. */
async function bothWays(Page: () => ReactNode, server: Server, steps: (() => Promise<void> | void)[] = []) {
  const visits: ReturnType<typeof told>[][] = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, Page, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    const seen = [told(box)];
    for (const step of steps) { await step(); await settle(); seen.push(told(box)); }
    visits.push(seen);
  }
  expect(visits[1]).toEqual(visits[0]);
  const last = visits[1][visits[1].length - 1];
  expect(last.words.length).toBeGreaterThan(4);
  expect(last.offers.length).toBeGreaterThan(0);
  for (const table of last.tables) expect(table.length > 1 && table.slice(1).every((row) => row)).toBe(true);
  return { all: visits[1], last };
}
const press = (name: string) => () => { fireEvent.click(screen.getByRole('button', { name })); };
const pick = (label: string, value: string) => () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); };

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); jest.restoreAllMocks(); });

describe('the review says, offers and asks for what the old look does', () => {
  it.each([
    ['every kind of pairing', { answers: [comparison(PAIRINGS)] }, 'TD Recorded by A only', 2],
    ['a rule with a tolerance', { answers: [comparison(PAIRINGS, 250)] }, /^P Marks whose spans overlap pair first/, 2],
    ['nothing marked by either', { answers: [comparison([])] }, 'P Both coaches submitted and neither marked anything on this clip.', 2],
    ['the readings on their way', { answers: ['waiting'] }, 'SPAN Loading both readings…', 0],
    ['a clip that is not ready', { answers: ['refused'] }, 'P This clip is not ready for adjudication.', 0],
    ['readings that never came', { answers: ['lost'] }, 'P Failed to fetch', 0],
    ['three readings', { answers: [THREE] }, 'P  submitted readings. A comparison reads exactly two, and which two is yours to choose — nothing here picks for you.', 0],
  ] as [string, Server, string | RegExp, number][])('with %s', async (_what, server, says, tables) => {
    const { last } = await bothWays(ReviewPage, server);
    expect(last.words.some((one) => (typeof says === 'string' ? one === says : says.test(one)))).toBe(true);
    expect(last.tables).toHaveLength(tables);
    expect(last.asked).toEqual(['GET /api/pilot/calibration/comparison?calibration_clip_id=clip-1 include ']);
  });

  it('for the pair that was chosen', async () => {
    const { last } = await bothWays(ReviewPage, { at: 'calibration_clip_id=clip-1&set_a=set-a&set_b=set-b', answers: [comparison(PAIRINGS)] });
    expect(last.asked[0]).toContain('&set_a=set-a&set_b=set-b');
  });
});

describe('the adjudication desk says, offers and asks for what the old look does', () => {
  it.each([
    ['decisions that stand and one that was superseded', { answers: [desk(SETTLED)] }, 'TD superseded', 3],
    ['nothing settled, and a coach who marked nothing', { answers: [desk([], [])] }, 'P This coach submitted and marked nothing on this clip.', 3],
    ['the readings on their way', { answers: ['waiting'] }, 'SPAN Loading both readings…', 0],
    ['a clip that is not ready', { answers: ['refused'] }, 'P This clip is not ready for adjudication.', 0],
    ['readings that never came', { answers: ['lost'] }, 'P Failed to fetch', 0],
    ['three readings', { answers: [THREE] }, 'P Which two readings?', 0],
  ] as [string, Server, string, number][])('with %s', async (_what, server, says, tables) => {
    const { last } = await bothWays(AdjudicatePage, server);
    expect(last.words).toContain(says);
    expect(last.tables).toHaveLength(tables);
    expect(last.asked).toEqual(['GET /api/pilot/calibration/adjudication?calibration_clip_id=clip-1 include ']);
  });

  const written = [
    pick("Coach A's mark", 'a1'), pick("Coach B's mark", 'b1'), pick('What was concluded', 'accept_a'), pick('Did it happen at all', 'both_distinct'),
    press('Add a field decision'), pick('Field', 'punch_type'), pick('Kind of disagreement', 'PUNCH_TYPE'), pick('Where the accepted value came from', 'annotator_a'), pick('Accepted value', 'jab'), pick('Notes', 'Looked twice.'),
  ];
  it.each([
    ['saved', 3, 'P is on the record.', ''],
    ['refused', 2, 'P This clip is not ready for adjudication.', 'Looked twice.'],
    ['answered', 3, 'P Somebody answered this first.', 'Looked twice.'],
    ['broken', 2, 'P It is not known whether this decision was recorded. Reload this clip and look at what is settled before you send it again.', 'Looked twice.'],
    ['lost', 2, 'P It is not known whether this decision was recorded. Reload this clip and look at what is settled before you send it again.', 'Looked twice.'],
    ['waiting', 2, 'BUTTON Recording…', 'Looked twice.'],
  ] as const)('with a decision that is %s', async (post, requests, says, notes) => {
    const { last } = await bothWays(AdjudicatePage, { post, answers: [desk(SETTLED)] }, [...written, press('Record this decision')]);
    expect(last.words.join('\n')).toContain(says.replace(/^P is/, 'P  is'));
    expect(last.asked).toHaveLength(requests);
    expect(last.asked[1]).toBe('POST /api/pilot/calibration/adjudication include {"calibration_clip_id":"clip-1","source_event_id_a":"a1","source_event_id_b":"b1","expected_current_revision":2,"resolution_type":"accept_a","missed_event_verdict":"both_distinct","notes":"Looked twice.","fields":[{"field_name":"punch_type","disagreement_category":"PUNCH_TYPE","resolved_from":"annotator_a","resolved_value":"jab","unresolved":false}]}');
    expect(last.offers).toContain(`TEXTAREA|notes|Notes|${notes}||${notes}||false`);
  });

  it('with a field that cannot be settled, and one taken off again', async () => {
    const { all } = await bothWays(AdjudicatePage, { answers: [desk([])] }, [
      ...written.slice(4, 9), () => { fireEvent.click(screen.getByRole('checkbox')); }, press('Remove this field'),
    ]);
    const value = (step: number) => all[step].offers.find((one) => one.includes('|Accepted value|'));
    expect([value(5), value(6), value(7)]).toEqual([expect.stringMatching(/\|jab\|false\|false$/), expect.stringMatching(/\|\|false\|true$/), undefined]);
  });
});

describe.each([['review', ReviewPage], ['desk', AdjudicatePage]] as const)('the clip picker on the %s', (where, Page) => {
  it.each([
    ['studies to pick from', {}, 'OPTION Jab study'],
    ['studies on their way', { studies: 'waiting' }, 'P Reading studies'],
    ['studies that failed', { studies: 'lost' }, 'P Studies could not be read. Reload to try again.'],
    ['no studies', { studies: { projects: [] } }, 'P No studies yet. Studies are made on the Teach SHADOW annotation page.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const { last } = await bothWays(Page, { at: '', ...server });
    expect(last.words).toContain(says);
    expect(last.asked).toHaveLength(1);
  });

  it.each([
    ['clips', undefined, 'OPTION C-01 · 0:00.000 to 0:06.000'],
    ['clips on their way', 'waiting', 'P Reading clips'],
    ['clips that failed', 'refused', 'P Clips could not be read. Reload to try again.'],
    ['no clips', { clips: [] }, 'P This study has no clips yet.'],
  ] as [string, Answer | undefined, string][])('then with %s', async (_what, clips, says) => {
    const { last } = await bothWays(Page, { at: '', clips }, [pick('Study', 'p1')]);
    expect(last.words).toContain(says);
    expect(last.asked).toHaveLength(2);
  });

  it('opens the page it stands on with the clip that was picked', async () => {
    const { last } = await bothWays(Page, { at: '' }, [pick('Study', 'p1'), pick('Clip', 'clip-1')]);
    expect(last.offers).toContain(`A|||Open clip|/admin/calibration/${where === 'review' ? 'review' : 'adjudicate'}?calibration_clip_id=clip-1|||`);
  });
});

describe('the tape', () => {
  const names = (row: HTMLElement) => within(row).getAllByRole('cell').map((one) => one.getAttribute('data-label'));

  it('has every reading on its own side, a blank where a coach marked nothing, and each column\'s name beside it', async () => {
    await open('new', ReviewPage, { answers: [comparison(PAIRINGS)] });
    const [head, ...rows] = within(screen.getByRole('table', { name: 'Every action either coach marked' })).getAllByRole('row');
    expect(rows).toHaveLength(5);
    for (const row of rows) expect(names(row)).toEqual(within(head).getAllByRole('columnheader').map((one) => one.textContent));
    expect(rows.map((row) => within(row).getAllByRole('cell').slice(1, 3).map((one) => one.className))).toEqual([['read', 'read'], ['read', 'read'], ['read', 'blank'], ['blank', 'read'], ['read', 'blank']]);
    // Whatever came of a pairing is drawn alike: nobody was right.
    expect(new Set(rows.map((row) => `${row.className} ${within(row).getAllByRole('cell')[0].className}`)).size).toBe(1);
  });

  it('fades a decision that was superseded, and no other', async () => {
    await open('new', AdjudicatePage, { answers: [desk(SETTLED)] });
    const [head, ...rows] = within(screen.getByRole('table', { name: 'Already settled on this clip' })).getAllByRole('row');
    for (const row of rows) expect(names(row)).toEqual(within(head).getAllByRole('columnheader').map((one) => one.textContent));
    expect(rows.map((row) => [row.className.includes('before'), within(row).getAllByRole('cell')[1].textContent])).toEqual([[true, '1 · superseded'], [false, '2 · current'], [false, '1 · current']]);
  });

  it('keeps the word of a decision when the clip can no longer be shown', async () => {
    const box = await open('new', AdjudicatePage, { answers: [desk([]), 'refused'] });
    press('Record this decision')();
    await settle();
    expect(screen.queryByText('Record a decision')).toBeNull();
    expect([...box.querySelectorAll('.alert')].map((one) => one.textContent)).toEqual(['▲Not shownThis clip is not ready for adjudication.', 'RecordedDecision adj-9 is on the record.']);
  });

  it('keeps what was written as it was sent while it is on its way', async () => {
    await open('new', AdjudicatePage, { post: 'waiting', answers: [desk([])] });
    press('Add a field decision')();
    const boxes = () => ['Field', 'Accepted value', 'Notes'].map((label) => (screen.getByLabelText(label) as HTMLInputElement).readOnly);
    expect(boxes()).toEqual([false, false, false]);
    press('Record this decision')();
    await settle();
    expect(boxes()).toEqual([true, true, true]);
  });

  it('carries no number and no verdict: ticks only, and no green, red or tick mark on a reading', () => {
    const css = readFileSync(path.join(__dirname, '../../../components/TaleOfTheTape.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const shown = [...css.matchAll(/content:\s*([^;}]+)/g)].map(([, one]) => one.trim());
    expect(shown.length).toBeGreaterThan(5);
    expect(new Set(shown)).toEqual(new Set(["''", 'none', 'attr(data-label)', "attr(data-label) / ''"]));
    for (const [, says] of css.matchAll(/\.(?:round|read|blank|outcome|differs)\b[^{]*\{([^}]*)\}/g)) expect(says).not.toMatch(/#(?:1c5230|dcefd9|a3211a|7a1510|ffe2bf)/);
  });
});
