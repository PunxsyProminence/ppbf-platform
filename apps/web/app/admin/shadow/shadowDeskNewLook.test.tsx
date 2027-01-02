/**
 * @jest-environment jsdom
 */

// THE SHADOW ADMIN CONSOLE IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same
// words, controls, notices and requests. Where the new one differs on purpose it is held at the foot of this file: what
// went wrong with a row stands on that row, a row waits only for its own press, and the page does not jump to its log.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import AdminShadowConsolePage from './page';

const mockGate: string[][] = [];
jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => { mockGate.push(allowedRoles); return children; },
}));
let mockSession = { role: 'organization_admin', loading: false };
jest.mock('@/components/usePilotSession', () => ({ ...jest.requireActual('@/components/usePilotSession'), usePilotSession: () => mockSession }));

// IMPORT is hidden on the real page (importOffered.ts). It is on here so the handler stays proved for the day it is
// offered again; the hidden state is tested in page.test.tsx.
jest.mock('./importOffered', () => ({ INTAKE_IMPORT_OFFERED: true }));

const AT = '2026-07-30T12:00:00.000Z';
const METRICS = { metrics: { period: 'x', effectiveness: { unavailableReasons: {}, avgRecommendationScore: 72 }, growth: { unavailableReasons: {}, totalInteractions: 88, filterRate: 0.125, avgSatisfaction: null, reviewedOutcomes: 3, researchRequirementsCreated: 2, researchRequirementsClosed: 1, newLibrarySources: 0 } } };
const item = (feedback_id: number, more: object = {}) => ({ feedback_id, account_id: 'a', role: 'athlete', helpful: false, rating: 2, comment: `Words of ${feedback_id}.`, outcome_signal: 'negative', correlation_type: 'shadow_message', correlation_id: 'm', verification_state: 'durable_client', human_review_required: true, created_at: AT, ...more });
const FEEDBACK = { ok: true, summary: { total_responses: 12, helpful_count: 9, satisfaction_rate: 0.75, avg_rating: null }, items: [item(42), item(43, { helpful: true, comment: null }), item(44, { correlation_type: null, rating: null })] };
const FLAGS = { ok: true, flags: ['f1', 'f2'].map((flag_id) => ({ flag_id, topic: `Topic ${flag_id}`, latest_outcome_signal: null, outcome_signal: flag_id === 'f1' ? 'negative' : null, user_note: flag_id === 'f1' ? 'A note.' : null, flag_count: 2, last_flagged_at: AT })) };
/** On; met but only watched; asked for but not built; a mode and a counter nobody has heard of; and one the server gave no state for. */
const FEATURES = [
  ['auto_library_updates', 'enabled', { unlocked: true, satisfied: true, implemented: true }],
  ['strong_personalization', 'observation', { unlocked: false, satisfied: true, implemented: true }],
  ['fine_tuning_pipeline', 'enabled', { unlocked: false, satisfied: true, implemented: false }],
  ['unheard_of', 'unheard_of', { unlocked: false, satisfied: false, implemented: true }],
  ['no_state', 'disabled', null],
] as const;
const UNLOCKS = {
  ok: true,
  thresholds: FEATURES.map(([featureKey, activationMode]) => ({ featureKey, metricKey: featureKey === 'unheard_of' ? 'unheard_metric' : 'org_recommendation_outcomes', minValue: 50, activationMode, description: `About ${featureKey}.` })),
  state: { features: Object.fromEntries(FEATURES.map(([key, , state]) => [key, state && { ...state, activationMode: 'x', measuredPerformance: null, currentValue: 61, thresholdValue: 50 }])) },
};
const entry = (intake_case_id: string, status: string) => ({ intake_case_id, status, case_status: status, summary: `Case ${intake_case_id}`, primary_athlete_id: null, created_at: AT, updated_at: AT, document_count: 2 });
const QUEUE = { ok: true, total: 9, queue: [entry('one', 'pending_review'), entry('two', 'approved'), entry('three', 'rejected'), entry('four', 'promoted'), entry('five', 'unheard_of')] };
const DOCUMENTS = { found: true, aggregate: { documents: [
  { intake_document_id: 'd1', document_type: 'g', file_name: 'first.pdf', metadata: null },
  { intake_document_id: 'd2', document_type: 'g', file_name: 'second.pdf', metadata: { security_state: 'quarantined' } },
  { intake_document_id: 'd3', document_type: 'g', file_name: 'third.pdf', metadata: { security_state: 'clean', extraction_state: 'ready_for_review' } },
  { intake_document_id: 'd4', document_type: 'g', file_name: 'fourth.pdf', metadata: { security_state: 'unheard_of' } },
] } };
type Answer = object | 'fails' | 'lost' | 'waiting';
type Write = (sent: { url: string; body: Record<string, unknown> }) => Answer | Promise<Answer>;
interface Server { role?: string; loading?: boolean; read?: (url: string, body: Record<string, unknown>) => Answer | undefined | Promise<Answer | undefined>; write?: Write }
const LISTS: [RegExp, object, object][] = [
  [/metrics/, METRICS, { metrics: null }], [/feedback/, FEEDBACK, { ok: true, summary: null, items: [] }], [/review-flags/, FLAGS, { ok: true, flags: [] }], [/unlocks/, UNLOCKS, { ok: true, thresholds: [] }],
  [/review-projection/, QUEUE, { ok: true, total: 0, queue: [] }], [/cases\/get/, DOCUMENTS, { found: true, aggregate: { documents: [] } }],
  [/telemetry/, { ok: true, telemetry: [{ shadow_telemetry_event_id: 1, metric_name: 'x', created_at: AT }] }, { ok: true, telemetry: [] }], [/authority/, { ok: true, authority_checks: [{ authority_check_id: 1, action: 'x', allowed: false, reason: 'y', created_at: AT }] }, { ok: true, authority_checks: [] }],
];
const EMPTY = (url: string) => LISTS.find(([one]) => one.test(url))?.[2];
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server = {}) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockSession = { role: server.role ?? 'organization_admin', loading: server.loading ?? false };
  asked = [];
  global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${typeof init?.body === 'string' ? init.body : ''}`);
    const isWrite = init?.method === 'PATCH' || (init?.method === 'POST' && /unlocks|review-action|document-review|document-link/.test(url));
    const how: Answer = isWrite
      ? await (server.write ?? (() => ({ ok: true })))({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> })
      : (await server.read?.(url, typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {})) ?? LISTS.find(([one]) => one.test(url))?.[1] ?? {};
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') throw new TypeError('Failed to fetch');
    if (how === 'fails') return { ok: false, status: 500, json: async () => ({}) };
    const refused = 'error' in (how as object);
    return { ok: !refused, status: refused ? 403 : 200, json: async () => how };
  }) as unknown as typeof fetch;
  const { container } = render(<AdminShadowConsolePage />);
  await settle();
  expect(container.querySelector('main.room') !== null).toBe(look === 'new');
  return container;
}
const press = async (name: string | RegExp, inside?: HTMLElement) => { fireEvent.click((inside ? within(inside) : screen).getAllByRole('button', { name })[0]); await settle(); };
/** In the new look, the row some words are in, or the order they head. */
const row = (words: string | RegExp) => screen.getAllByText(words)[0].closest<HTMLElement>('.item, .document, .order') as HTMLElement;
const waits = (inside: HTMLElement) => within(inside).getAllByRole<HTMLButtonElement>('button').every((one) => one.disabled);

/** Every word with the kind of part it stands in, every control as it stands, every notice, and what was asked of the server. */
function told(box: HTMLElement) {
  const now = (text: string) => text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (time) => (time === AT ? time : 'now'));
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${now(walker.currentNode.textContent)}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [one.tagName, one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'), one.getAttribute('aria-expanded'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled].join('|'));
  const notices = [...box.querySelectorAll('[role="alert"], [role="status"], .badge, .gauge')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  return { words, offers, notices, asked: [...asked] };
}
/** `moved`: the same things in another place. `adds`: what the new look says on a row as well as in its log. */
async function bothWays(server: Server, then: () => Promise<void> = async () => {}, { moved = false, adds = [] }: { moved?: boolean; adds?: string[] } = {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    await then();
    const one = told(box);
    if (look === 'new') for (const text of adds) for (const list of [one.words, one.notices]) {
      const at = list.findIndex((said) => said.endsWith(text));
      expect(at).toBeGreaterThanOrEqual(0);
      list.splice(at, 1);
    }
    seen.push(moved ? { ...one, words: one.words.sort(), offers: one.offers.sort(), notices: one.notices.sort() } : one);
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

const jump = jest.fn();
beforeEach(() => { window.localStorage.clear(); window.HTMLElement.prototype.scrollIntoView = jump; jump.mockClear(); });
afterEach(cleanup);

it.each(['old', 'new'] as const)('lets in an administrator and the platform owner, and nobody else, in the %s look', async (look) => {
  mockGate.length = 0;
  await open(look);
  expect(mockGate.length).toBeGreaterThan(0);
  for (const roles of mockGate) expect(roles).toEqual(['admin', 'platform_owner']);
});

describe('says, offers and asks for what the old look does', () => {
  it('with every list full: what is on and what is off, in every state and in some nobody has heard of', async () => {
    const seen = await bothWays({});
    expect(seen.words.filter((one) => /^SPAN (un)?locked$/.test(one))).toEqual(['SPAN unlocked', 'SPAN locked', 'SPAN locked', 'SPAN locked', 'SPAN locked']);
    for (const says of ["P Cannot unlock: activation mode is 'observation'.", 'P Not built: the app has no fine-tuning code.', "P Cannot unlock: activation mode is 'unheard_of'."]) expect(seen.words.join('\n')).toContain(says.slice(2));
    expect(seen.notices.filter((one) => /Pending|Approved|Rejected|Imported/.test(one))).toEqual(['null ▲Pending', 'null ✓Approved', 'null ▲Rejected', 'null ◉Imported', 'null ▲Pending']);
    expect(seen.notices.filter((one) => one.includes('Filter Rate'))).toEqual(['null Filter Rate12.5%']);
    expect(seen.asked.length).toBeGreaterThanOrEqual(9);
  });

  it.each([
    ['nothing in any list', { read: EMPTY }, 'P No pending intake items. Use Upload File to create staging entries.'],
    ['every read failed', { read: () => 'fails' }, 'P Feedback awaiting review could not be loaded. The list is unavailable, not empty. Refresh to retry.'],
    ['every read lost', { read: () => 'lost' }, 'SPAN SHADOW Intelligence could not be reached. The other panels on this page are unaffected.'],
    ['the platform owner, who reads and does not write', { role: 'platform_owner' }, 'P Read-only in a platform-owner session: SHADOW intake and review actions belong to gym admins and coaches.'],
    ['the session not read yet', { loading: true }, 'P Loading intake queue…'],
  ] as [string, Server, string][])('with %s', async (what, server, says) => {
    const seen = await bothWays(server);
    if (what === 'the session not read yet') expect(seen.asked.some((one) => /metrics|projection|unlocks|authority/.test(one))).toBe(false);
    else expect(seen.words).toContain(says);
  });

  it('with every read on its way, but for "Metrics unavailable", which is not known yet', async () => {
    const seen = [];
    for (const look of ['old', 'new'] as const) seen.push(told(await open(look, { read: () => 'waiting' })));
    expect(seen[0].words.filter((one) => one !== 'P Metrics unavailable')).toEqual(seen[1].words);
    expect(seen[0].words).toContain('P Metrics unavailable');
    expect(seen[1].words).toEqual(expect.arrayContaining(['SPAN Loading…', 'P Loading feedback…', 'P Loading flags…', 'P Loading thresholds…', 'P Loading intake queue…']));
    expect(seen[1].offers).toEqual(seen[0].offers);
  });

  it('with a case picked, its documents out, the streams shown and a filter set', async () => {
    const seen = await bothWays({}, async () => {
      await press('VIEW');
      await press('Document Security Review');
      await press(/^Show telemetry/);
      fireEvent.change(screen.getByLabelText('Filter Status'), { target: { value: 'Approved' } });
      await settle();
      fireEvent.change(screen.getByLabelText('Filter Status'), { target: { value: 'ALL' } });
      await settle();
    }, { moved: true });
    expect(seen.words).toEqual(expect.arrayContaining(['P Selected: ', 'P Case one']));
    expect(seen.offers.some((one) => one.startsWith('TEXTAREA'))).toBe(true);
    expect(seen.asked.some((one) => one.includes('"status":"approved"') && one.includes('"limit":25'))).toBe(true);
  });

  it('with the documents of a case: clean, quarantined, unreviewed, and a state nobody has heard of', async () => {
    const seen = await bothWays({}, () => press('Document Security Review'));
    expect(seen.notices.filter((one) => /clean|quarantined|unreviewed/.test(one))).toEqual(['null ▲unreviewed', 'null ▲quarantined', 'null ✓clean', 'null ▲unreviewed']);
  });

  it.each(['merge', 'status', 'list', 'clear', 'summarize', 'approve', 'reject', 'anything else'])('with the command "%s"', async (command) => {
    const seen = await bothWays({}, async () => {
      fireEvent.change(screen.getByPlaceholderText(/^merge/), { target: { value: command } });
      await press('Submit Command');
    });
    expect(seen.words.filter((one) => one.startsWith('P MESSAGE') || one === 'P MESSAGE: ').length).toBeGreaterThan(0);
  });

  it.each([
    ['APPROVE', 'review-action', ['Backend approval recorded for intake case one.']], ['REJECT', 'review-action', ['Backend rejection recorded for intake case one.']],
    ['Approve for learning', 'feedback', []], ['Resolve', 'review-flags', []],
  ] as [string, string, string[]][])('with %s pressed and taken', async (name, url, adds) => {
    const seen = await bothWays({ write: ({ body }) => (name === 'Approve for learning' ? { ok: true, decision: 'approve', learningPromoted: true, feedback_id: body.feedbackId } : { ok: true }) }, () => press(name), { moved: true, adds });
    expect(seen.asked.filter((one) => one.includes(url) && /^(PATCH|POST)/.test(one) && !one.includes('"limit"'))).toHaveLength(1);
  });

  it.each([
    ['Approve for learning'], ['Resolve'], ['APPROVE'],
  ])('with %s refused, in the server\'s words', async (name) => {
    const seen = await bothWays({ write: () => ({ error: 'The server said no.' }) }, () => press(name), { moved: true });
    expect(seen.words.some((one) => one.includes('The server said no.'))).toBe(true);
  });
});

describe('the orders under glass', () => {
  const REFUSED = 'The server said no.';
  /** Holds each write until the test answers it, by the row it is about. */
  function held(): { write: Write; say: Record<string, (answer: Answer) => void> } {
    const say: Record<string, (answer: Answer) => void> = {};
    return { say, write: ({ body }) => new Promise<Answer>((resolve) => { say[String(body.flag_id ?? body.featureKey ?? body.feedbackId ?? body.intake_document_id)] = resolve; }) };
  }
  const number = (feature: string) => within(row(feature)).getByRole<HTMLInputElement>('spinbutton');

  it.each([
    ['a flag', () => {}, 'Resolve', ['f1', 'Topic f1'], ['f2', 'Topic f2']],
    ['a feature', () => { for (const one of ['auto_library_updates', 'strong_personalization']) fireEvent.change(number(one), { target: { value: '70' } }); }, 'Save', ['auto_library_updates', 'auto_library_updates'], ['strong_personalization', 'strong_personalization']],
    ['a review', () => {}, 'Approve for learning', ['42', 'Words of 42.'], ['43', '#43']],
    ['a document', () => press('Document Security Review'), 'Mark Clean', ['d1', 'first.pdf'], ['d2', 'second.pdf']],
  ] as [string, () => void | Promise<void>, string, [string, string], [string, string]][])('%s waits only for its own press, and keeps its own refusal', async (_what, first, button, [a, ofA], [b, ofB]) => {
    const { say, write } = held();
    await open('new', { write });
    await first();
    await settle();
    const before = screen.queryAllByRole('alert').length;
    await press(button, row(ofA));
    await press(button, row(ofB));
    expect([waits(row(ofA)), waits(row(ofB))]).toEqual([true, true]);
    say[a]({ error: 'The first no.' });
    await settle();
    expect([waits(row(ofA)), waits(row(ofB))]).toEqual([false, true]);
    say[b]({ error: 'The second no.' });
    await settle();
    expect(within(row(ofA)).getByRole('alert').textContent).toContain('The first no.');
    expect(within(row(ofB)).getByRole('alert').textContent).toContain('The second no.');
    expect(screen.getAllByRole('alert')).toHaveLength(before + 2);
  });

  it('a Save keeps what was typed on the other features, and Refresh reads everything over', async () => {
    let on = 50;
    await open('new', {
      write: ({ body }) => { on = Number(body.minValue); return { ok: true }; },
      read: (url) => (url.includes('unlocks') ? { ...UNLOCKS, thresholds: UNLOCKS.thresholds.map((one) => (one.featureKey === 'auto_library_updates' ? { ...one, minValue: on } : one)) } : undefined),
    });
    fireEvent.change(number('auto_library_updates'), { target: { value: '70' } });
    fireEvent.change(number('strong_personalization'), { target: { value: '80' } });
    await press('Save', row('auto_library_updates'));
    expect([number('auto_library_updates').value, number('strong_personalization').value]).toEqual(['70', '80']);
    expect(within(row('auto_library_updates')).getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
    await press('Refresh', row('Feature Unlock Thresholds'));
    expect(number('strong_personalization').value).toBe('50');
  });

  it('a refused verdict whose flag is no longer listed still stands on it, in its place, with nothing to press', async () => {
    const { say, write } = held();
    let flags = FLAGS.flags;
    await open('new', { write, read: (url) => (url.includes('review-flags') ? { ok: true, flags } : undefined) });
    await press('Resolve', row('Topic f1'));
    await press('Resolve', row('Topic f2'));
    say.f1({ error: REFUSED });
    await settle();
    flags = [];
    say.f2({ ok: true });
    await settle();
    expect(screen.getAllByRole('alert').map((one) => one.textContent)).toEqual([`▲${REFUSED}`]);
    expect(within(row('Topic f1')).getByRole('alert')).toBeTruthy();
    expect(within(row('Topic f1')).queryAllByRole('button')).toHaveLength(0);
    expect(within(row('Topic f2')).getByRole('status').textContent).toBe('Resolved');
  });

  it('a review that was taken is not called failed when the list cannot be read after it', async () => {
    let read = 0;
    const box = await open('new', {
      write: () => ({ ok: true, decision: 'approve', learningPromoted: true }),
      read: (url) => { if (!url.includes('feedback')) return undefined; read += 1; return read > 1 ? 'fails' : undefined; },
    });
    await press('Approve for learning');
    expect(box.textContent).toContain('Failed to load SHADOW feedback review queue');
    expect(box.textContent).toContain('STATUS: Feedback Approved');
    expect(box.textContent).not.toContain('Feedback Review Failed');
  });

  it('says on the row what the old look says only in the log, and moves the page to no log', async () => {
    await open('new');
    expect(jump).not.toHaveBeenCalled();
    fireEvent.click(within(row('Case two')).getByRole('button', { name: 'IMPORT' }));
    await settle();
    expect(within(row('Case two')).getByRole('alert').textContent).toBe('To promote, set Notes to a valid JSON promotion payload.');
    expect(jump.mock.instances).toEqual([within(row('Case two')).getByRole('alert')]);
  });

  it('brings the log\'s last line into sight for whoever sent a command, and not once they have gone on', async () => {
    await open('new');
    await press('status');
    expect(jump).not.toHaveBeenCalled();
    await press('Submit Command');
    expect(jump).toHaveBeenCalledTimes(1);
    expect(jump.mock.instances).toEqual([document.querySelector('.book > div:last-child')]);
    await press('VIEW', row('Case one'));
    expect(jump).toHaveBeenCalledTimes(1);
  });

  it('answers a key pressed while the rows are off the screen in the log, and brings that into sight', async () => {
    const box = await open('new');
    await press('VIEW', row('Case one'));
    (global.fetch as jest.Mock).mockImplementation(() => new Promise(() => {}));
    fireEvent.change(screen.getByLabelText('Filter Status'), { target: { value: 'Approved' } });
    fireEvent.keyDown(document.body, { key: 'a' });
    await settle();
    expect(box.textContent).toContain('Blocked: the list for this filter is still being read. Nothing was sent.');
    expect(jump.mock.instances).toEqual([box.querySelector('.book > div:last-child')]);
  });

  /** A queue that is what the server holds: read by status, changed by a review, each write answered when the test says so. */
  function gym(names: string[]) {
    const status: Record<string, string> = Object.fromEntries(names.map((one) => [one, 'pending_review']));
    const answers: (() => void)[] = [];
    const NEXT: Record<string, string> = { approve: 'approved', reject: 'rejected', promote: 'promoted' };
    const server: Server = {
      read: (url, body) => {
        if (!url.includes('review-projection')) return undefined;
        const rows = names.filter((one) => !body.status || status[one] === body.status).map((one) => entry(one, status[one]));
        return { ok: true, queue: rows, total: rows.length };
      },
      write: ({ body }) => new Promise<Answer>((resolve) => { answers.push(() => { status[String(body.intake_case_id)] = NEXT[String(body.action)]; resolve({ ok: true }); }); }),
    };
    const sent = () => asked.filter((one) => one.includes('review-action')).map((one) => (JSON.parse(one.slice(one.indexOf('{'))) as { intake_case_id: string }).intake_case_id);
    return { server, sent, answer: async () => { answers.shift()?.(); await settle(); } };
  }
  const cases = () => [...document.querySelectorAll<HTMLElement>('article[data-row-key]')].map((one) => /Case (one|two|three)/.exec(one.textContent ?? '')?.[0]);
  const pick = async (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); await settle(); };

  it.each([
    ['REJECT', 'r', 'Backend rejection recorded for intake case one.', 'Rejected'], ['APPROVE', 'a', 'Backend approval recorded for intake case one.', 'Approved'],
  ])('a second %s where the first was pressed never reaches the next case', async (button, key, says, status) => {
    const { server, sent, answer } = gym(['one', 'two', 'three']);
    await open('new', server);
    await pick('Filter Status', 'Pending');
    await press('VIEW', row('Case one'));
    await press(button, row('Case one'));
    // While it is out: that case takes no second press, by button or by key. The others do.
    await press(button, row('Case one'));
    fireEvent.keyDown(document.body, { key });
    await settle();
    expect(sent()).toEqual(['one']);
    expect(within(row('Case one')).getByRole('button', { name: button }).getAttribute('aria-disabled')).toBe('true');
    expect(within(row('Case two')).getByRole('button', { name: button }).getAttribute('aria-disabled')).toBe('false');
    await answer();
    // Answered: it has left the filter, and stands where it stood, with what came of it and nothing to press.
    expect(cases()).toEqual(['Case one', 'Case two', 'Case three']);
    expect(within(row('Case one')).queryAllByRole('button')).toHaveLength(0);
    expect(within(row('Case one')).getByRole('status').textContent).toBe(says);
    expect(within(row('Case one')).getByText(status, { selector: '.badge' })).toBeTruthy();
    expect(screen.getByTestId('queue-shown').textContent).toBe('Showing 2 of 2 pending review cases');
    await press(button, row('Case two'));
    await answer();
    expect(cases()).toEqual(['Case one', 'Case two', 'Case three']);
    expect(sent()).toEqual(['one', 'two']);
    // A new filter reads them away.
    await pick('Filter Status', 'ALL');
    await pick('Filter Status', 'Pending');
    expect(cases()).toEqual(['Case three']);
  });

  it('a case sorted by its status stays where it was pressed, and keeps its buttons while it is on the list', async () => {
    const { server, answer } = gym(['one', 'two', 'three']);
    await open('new', server);
    await pick('Sort', 'status');
    await press('REJECT', row('Case one'));
    await answer();
    expect(cases()).toEqual(['Case one', 'Case two', 'Case three']);
    expect(within(row('Case one')).getByText('Rejected', { selector: '.badge' })).toBeTruthy();
    expect(within(row('Case one')).getAllByRole('button').map((one) => one.textContent)).toEqual(['VIEW', 'APPROVE', 'REJECT', 'IMPORT']);
    await pick('Sort', 'newest');
    await pick('Sort', 'status');
    expect(cases()).toEqual(['Case two', 'Case three', 'Case one']);
  });

  it.each([['Approve for learning', 'approve', 'Feedback #42 approved for learning.'], ['Reject', 'reject', 'Feedback #42 rejected.']])('a second "%s" where the first was pressed never reaches the next review', async (button, decision, says) => {
    const left = new Set([42, 43]);
    const reviews = () => [...document.querySelectorAll('.pile > *')].map((one) => /#\d+/.exec(one.textContent ?? '')?.[0]);
    await open('new', {
      read: (url) => (url.includes('feedback') ? { ...FEEDBACK, items: FEEDBACK.items.filter((one) => left.has(one.feedback_id)) } : undefined),
      write: ({ body }) => { left.delete(Number(body.feedbackId)); return { ok: true, decision, learningPromoted: true }; },
    });
    await press(button, row('#42'));
    expect(reviews()).toEqual(['#42', '#43']);
    expect(screen.getByText('Awaiting review (1)')).toBeTruthy();
    expect(within(row('#42')).queryAllByRole('button')).toHaveLength(0);
    expect(within(row('#42')).getByRole('status').textContent).toBe(says);
    expect(within(row('#43')).getByRole<HTMLButtonElement>('button', { name: button }).disabled).toBe(false);
    await press('Refresh', row('SHADOW Learning Review — Human Approval Gate'));
    expect(reviews()).toEqual(['#43']);
  });

  it('a review whose learning must be promoted again keeps its place too, and is offered again once', async () => {
    const left = new Set([42, 43]);
    await open('new', {
      read: (url) => (url.includes('feedback') ? { ...FEEDBACK, items: FEEDBACK.items.filter((one) => left.has(one.feedback_id)) } : undefined),
      write: ({ body }) => { left.delete(Number(body.feedbackId)); return { again: true }; },
    });
    (global.fetch as jest.Mock).mockImplementationOnce(async () => { left.delete(42); return { ok: false, status: 503, json: async () => ({ ok: false, retryable: true }) }; });
    await press('Approve for learning', row('#42'));
    const pile = document.querySelector('.pile') as HTMLElement;
    expect([...pile.children].map((one) => /#\d+/.exec(one.textContent ?? '')?.[0])).toEqual(['#42', '#43']);
    expect(within(pile.children[0] as HTMLElement).queryAllByRole('button')).toHaveLength(0);
    expect(within(pile.children[0] as HTMLElement).getByRole('status').textContent).toBe('Feedback #42 review was recorded, but durable learning promotion must be retried.');
    expect(screen.getAllByRole('button', { name: 'Retry promotion' })).toHaveLength(1);
    expect(screen.getByText('Promotion retry required (1)')).toBeTruthy();
  });

  it('a case refused after another was pressed says so on its row, and moves the page to nobody', async () => {
    const { say, write } = (() => { const hold: Record<string, (answer: Answer) => void> = {}; return { say: hold, write: (({ body }) => new Promise<Answer>((resolve) => { hold[String(body.intake_case_id)] = resolve; })) as Write }; })();
    await open('new', { write });
    await press('REJECT', row('Case three'));
    await press('REJECT', row('Case one'));
    say.three({ error: 'The first no.' });
    await settle();
    expect(within(row('Case three')).getByRole('alert').textContent).toContain('The first no.');
    expect(jump).not.toHaveBeenCalled();
    say.one({ error: 'The second no.' });
    await settle();
    expect(jump.mock.instances).toEqual([within(row('Case one')).getByRole('alert')]);
  });

  it('a Save on one feature brings the others up to date: only what was typed is kept, box by box', async () => {
    let mode = 'enabled';
    const feature = (key: string, minValue: number, activationMode: string) => ({ ...UNLOCKS.thresholds[0], featureKey: key, minValue, activationMode });
    await open('new', { read: (url) => (url.includes('unlocks') ? { ok: true, thresholds: [feature('a', 50, 'observation'), feature('b', 50, mode)], state: { features: {} } } : undefined) });
    fireEvent.change(number('b'), { target: { value: '80' } });
    mode = 'disabled'; // by another administrator, meanwhile
    fireEvent.change(number('a'), { target: { value: '70' } });
    await press('Save', row('a'));
    expect(within(row('b')).getByRole<HTMLSelectElement>('combobox').value).toBe('disabled');
    expect(number('b').value).toBe('80');
    await press('Save', row('b'));
    expect(asked.filter((one) => one.startsWith('POST') && one.includes('unlocks')).at(-1)).toContain('"minValue":80,"activationMode":"disabled"');
  });

  it('a mode that was typed is kept, and the number nobody typed is the server\'s', async () => {
    let least = 50;
    const feature = (key: string, minValue: number) => ({ ...UNLOCKS.thresholds[0], featureKey: key, minValue, activationMode: 'observation' });
    await open('new', { read: (url) => (url.includes('unlocks') ? { ok: true, thresholds: [feature('a', 50), feature('b', least)], state: { features: {} } } : undefined) });
    fireEvent.change(within(row('b')).getByRole('combobox'), { target: { value: 'enabled' } });
    least = 90;
    fireEvent.change(number('a'), { target: { value: '70' } });
    await press('Save', row('a'));
    expect([within(row('b')).getByRole<HTMLSelectElement>('combobox').value, number('b').value]).toEqual(['enabled', '90']);
  });

  it.each([
    ['a result that is not known', 'lost', /^It is not known whether this went through\./], ['a refusal', { error: REFUSED }, new RegExp(REFUSED)],
  ] as [string, Answer, RegExp][])('key I on a pending case does not take %s off its row', async (_what, how, says) => {
    await open('new', { write: () => how });
    await press('VIEW', row('Case one'));
    await press('REJECT', row('Case one'));
    expect(within(row('Case one')).getByText(says)).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'i' });
    await settle();
    expect(within(row('Case one')).getByText(says)).toBeTruthy();
    expect(within(row('Case one')).getByText('Import blocked for Case one. Item requires Jason/Admin approval first.')).toBeTruthy();
  });

  it('the Notes of the picked case stand in its own row, and in the panel\'s place while no row is on the screen', async () => {
    const box = await open('new');
    expect(within(row('Classification Panel')).getByText('Select an intake item via VIEW to classify and route it.')).toBeTruthy();
    await press('VIEW', row('Case three'));
    expect(screen.getAllByText('Classification Panel')).toHaveLength(1);
    fireEvent.change(within(row('Case three')).getByLabelText('Notes'), { target: { value: 'Mine.' } });
    await press('VIEW', row('Case one'));
    expect(within(row('Case one')).getByLabelText<HTMLTextAreaElement>('Notes').value).toBe('');
    await press('VIEW', row('Case three'));
    expect(within(row('Case three')).getByLabelText<HTMLTextAreaElement>('Notes').value).toBe('Mine.');
    expect(box.querySelectorAll('textarea')).toHaveLength(1);
  });

  describe('letters typed in Notes stay in Notes, whatever the list does meanwhile', () => {
    const notes = () => screen.getByLabelText<HTMLTextAreaElement>('Notes');
    /** A letter goes to whatever has the keyboard, as it does in a browser: into a box, or else to the page. */
    const type = async (letters: string) => {
      for (const key of letters) {
        const on = document.activeElement ?? document.body;
        fireEvent.keyDown(on, { key });
        if (on instanceof HTMLTextAreaElement) fireEvent.change(on, { target: { value: on.value + key } });
        await settle();
      }
    };
    const sent = () => asked.filter((one) => one.includes('review-action')).map((one) => (JSON.parse(one.slice(one.indexOf('{'))) as { intake_case_id: string }).intake_case_id);
    const begin = async (letters: string) => { act(() => notes().focus()); await type(letters); };
    const held = () => { let go: () => void = () => {}; const until = new Promise<void>((resolve) => { go = resolve; }); return { until, go: async () => { go(); await settle(); } }; };
    /** The same box, with the keyboard still in it and every letter, and nothing sent for any case but those that were pressed. */
    const whole = (box: HTMLTextAreaElement, text: string, pressed: string[] = []) => {
      expect(notes()).toBe(box);
      expect(document.activeElement).toBe(box);
      expect(box.value).toBe(text);
      expect(screen.getByText(/^Selected:/).textContent).toBe('Selected: Case one');
      expect(sent()).toEqual(pressed);
    };

    it('while an upload lands: the picked case stays picked', async () => {
      const upload = held();
      let there = false;
      await open('new', { read: async (url) => {
        if (url.includes('/upload')) { await upload.until; there = true; return { ok: true, intake_id: 'i', intake_case_id: 'three', intake_document_id: 'd', document_type: 'g', classification: 'c', routed_queue: 'q', review_status: 'pending_review' }; }
        const rows = [...(there ? [entry('three', 'pending_review')] : []), entry('one', 'pending_review'), entry('two', 'pending_review')];
        return url.includes('review-projection') ? { ok: true, total: rows.length, queue: rows } : undefined;
      } });
      await press('VIEW', row('Case one'));
      fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [new File(['x'], 'roster.pdf')] } });
      await begin('b');
      const box = notes();
      await upload.go();
      await type('ar air');
      whole(box, 'bar air');
      expect(cases()).toEqual(['Case three', 'Case one', 'Case two']);
    });

    it('while a slow filter is read, and after it has landed', async () => {
      const read = held();
      await open('new', { read: async (url, body) => { if (url.includes('review-projection') && body.status === 'pending_review' && body.limit === 25) await read.until; return undefined; } });
      await press('VIEW', row('Case one'));
      fireEvent.change(screen.getByLabelText('Filter Status'), { target: { value: 'Pending' } });
      await begin('b');
      const box = notes();
      await read.go();
      expect(cases()).toContain('Case one');
      await type('ar air');
      whole(box, 'bar air');
      // Picked again, the panel goes to its row.
      await press('VIEW', row('Case one'));
      expect(within(row('Case one')).getByLabelText<HTMLTextAreaElement>('Notes').value).toBe('bar air');
    });

    it('while the queue is read again and cannot be', async () => {
      const read = held();
      let fails = false;
      await open('new', { read: async (url) => { if (!fails || !url.includes('review-projection')) return undefined; await read.until; return 'fails'; } });
      await press('VIEW', row('Case one'));
      fails = true;
      await press('APPROVE', row('Case two'));
      await begin('b');
      const box = notes();
      await read.go();
      await type('ar air');
      whole(box, 'bar air', ['two']);
      expect(screen.getByTestId('panel-not-read')).toBeTruthy();
      expect(cases()).toEqual(['Case one']);
      expect(within(row('Case one')).queryAllByRole('button')).toHaveLength(0);
      expect(within(row('Case one')).queryByText('Pending', { selector: '.badge' })).toBeNull();
    });

    it('while a slow filter is read that leaves the picked case out', async () => {
      const read = held();
      await open('new', { read: async (url, body) => {
        if (!url.includes('review-projection') || body.status !== 'approved' || body.limit !== 25) return undefined;
        await read.until;
        return { ok: true, total: 1, queue: [entry('two', 'approved')] };
      } });
      await press('VIEW', row('Case one'));
      fireEvent.change(screen.getByLabelText('Filter Status'), { target: { value: 'Approved' } });
      await begin('b');
      const box = notes();
      await read.go();
      expect(cases()).toContain('Case two');
      await type('ar air');
      whole(box, 'bar air');
    });

    it('and the box is brought back into sight when the list above it goes', async () => {
      const read = held();
      let fails = false;
      await open('new', { read: async (url) => { if (!fails || !url.includes('review-projection')) return undefined; await read.until; return 'fails'; } });
      await press('VIEW', row('Case one'));
      fails = true;
      await press('APPROVE', row('Case two'));
      await begin('b');
      const seen: string[] = [];
      notes().scrollIntoView = () => { seen.push('Notes'); };
      await read.go();
      expect(seen).toEqual(['Notes']);
    });

    it('while the picked case itself leaves the list', async () => {
      const read = held();
      let gone = false;
      await open('new', { read: async (url) => { if (!gone || !url.includes('review-projection')) return undefined; await read.until; return { ok: true, total: 1, queue: [entry('two', 'approved')] }; } });
      await press('VIEW', row('Case one'));
      gone = true;
      await press('APPROVE', row('Case two'));
      await begin('b');
      const box = notes();
      await read.go();
      await type('ar air');
      whole(box, 'bar air', ['two']);
      expect(within(row('Case one')).queryAllByRole('button')).toHaveLength(0);
      expect(within(row('Case one')).queryByText(/^Pending/, { selector: '.badge' })).toBeNull();
    });

    it('and if the box is ever taken from under the keyboard, its letters still press nothing until somebody moves', async () => {
      await open('new');
      await press('VIEW', row('Case one'));
      await begin('b');
      notes().remove();
      expect(document.activeElement).toBe(document.body);
      await type('ari');
      expect(sent()).toEqual([]);
      fireEvent.pointerDown(document.body);
      await type('r');
      expect(sent()).toEqual(['one']);
    });
  });

  it.each([['REJECT', 'r'], ['APPROVE', 'a']])('under ALL, what was done to a case is not sent for it again by a second %s', async (button, key) => {
    const { server, sent, answer } = gym(['one', 'two']);
    await open('new', server);
    await press('VIEW', row('Case one'));
    await press(button, row('Case one'));
    await answer();
    expect(within(row('Case one')).getByRole('button', { name: button }).getAttribute('aria-disabled')).toBe('true');
    await press(button, row('Case one'));
    fireEvent.keyDown(document.body, { key });
    await settle();
    expect(sent()).toEqual(['one']);
    // The other decision is still there to take.
    const other = button === 'REJECT' ? 'APPROVE' : 'REJECT';
    expect(within(row('Case one')).getByRole('button', { name: other }).getAttribute('aria-disabled')).toBe('false');
    await pick('Sort', 'oldest');
    expect(within(row('Case one')).getByRole('button', { name: button }).getAttribute('aria-disabled')).toBe('false');
  });

  it.each([['Resolve', 'Resolved'], ['Reject', 'Rejected']])('a second "%s" where the first was pressed never reaches the next flag', async (button, says) => {
    const left = new Set(['f1', 'f2']);
    const topics = () => [...row('Library Quality').querySelectorAll('.item')].map((one) => /Topic f\d/.exec(one.textContent ?? '')?.[0]);
    await open('new', {
      read: (url) => (url.includes('review-flags') ? { ok: true, flags: FLAGS.flags.filter((one) => left.has(one.flag_id)) } : undefined),
      write: ({ body }) => { left.delete(String(body.flag_id)); return { ok: true }; },
    });
    await press(button, row('Topic f1'));
    expect(topics()).toEqual(['Topic f1', 'Topic f2']);
    expect(screen.getByText('Review Flags (1)')).toBeTruthy();
    expect(within(row('Topic f1')).queryAllByRole('button')).toHaveLength(0);
    expect(within(row('Topic f1')).getByRole('status').textContent).toBe(says);
    await press(button, row('Topic f2'));
    expect(topics()).toEqual(['Topic f1', 'Topic f2']);
    expect(screen.getByText('No pending flags. The Library has no unreviewed negative-outcome reports.')).toBeTruthy();
    await press('Refresh', row('Library Quality'));
    expect(topics()).toEqual([]);
  });

  it('a verdict that was taken is not offered again while the flags cannot be read after it', async () => {
    let read = 0;
    await open('new', { write: () => ({ ok: true }), read: (url) => { if (!url.includes('review-flags')) return undefined; read += 1; return read > 1 ? 'fails' : undefined; } });
    await press('Resolve', row('Topic f1'));
    expect(within(row('Topic f1')).queryAllByRole('button')).toHaveLength(0);
    expect(within(row('Topic f1')).getByRole('status').textContent).toBe('Resolved');
    expect(within(row('Topic f2')).getAllByRole('button')).toHaveLength(2);
    expect(screen.getByRole('alert').textContent).toBe('▲Failed to load library review flags');
  });

  it('every button is a button of the house, every state has its own tag, and the picked case alone is marked', async () => {
    const box = await open('new');
    await press('Document Security Review');
    const buttons = screen.getAllByRole('button');
    expect(buttons.length).toBeGreaterThan(35);
    for (const button of buttons) expect(button.className).toMatch(/\bbtn(--lever)?\b/);
    const tags = Object.fromEntries([...box.querySelectorAll('.badge')].map((one) => [one.textContent, one.className]));
    expect(tags).toEqual({
      '▲Pending': 'badge badge--restricted', '✓Approved': 'badge badge--cleared', '▲Rejected': 'badge badge--restricted', '◉Imported': 'badge badge--monitor',
      '✓unlocked': 'badge badge--cleared', '▲locked': 'badge badge--restricted', '✓Helpful': 'badge badge--cleared', '▲Not helpful': 'badge badge--restricted',
      '▲unreviewed': 'badge badge--restricted', '▲quarantined': 'badge badge--restricted', '✓clean': 'badge badge--cleared', '▲negative': 'badge badge--restricted', '▲negative outcome': 'badge badge--restricted',
    });
    expect(box.querySelector('.rivet, .frame')).toBeNull();
    expect(box.querySelectorAll('.picked')).toHaveLength(0);
    await press('VIEW', row('Case three'));
    expect([...box.querySelectorAll('.picked')]).toEqual([row('Case three')]);
    const sheet = readFileSync(path.join(__dirname, 'HouseOrders.module.css'), 'utf8');
    expect(/\.picked\.picked \{([^}]*)\}/.exec(sheet)?.[1]).toMatch(/border-width: 5px;.*box-shadow: inset 12px 0 0 #a3211a/);
  });

  it('draws nothing with a class its sheet does not have', async () => {
    const box = await open('new', { write: () => ({ error: REFUSED }) });
    expect(box.querySelectorAll('.order')).toHaveLength(8);
    for (const name of ['VIEW', 'Document Security Review', 'Mark Clean', 'APPROVE', /^Show telemetry/]) await press(name);
    const sheet = readFileSync(path.join(__dirname, 'HouseOrders.module.css'), 'utf8');
    const page = readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
    const used = new Set([...page.matchAll(/(?<![\w.])o\.([a-z]\w*)/g)].map(([, one]) => one));
    expect(used.size).toBeGreaterThan(25);
    expect([...used].filter((one) => !new RegExp(`\\.${one}\\b`).test(sheet))).toEqual([]);
    // The picked case's panel has gone into its row.
    expect(box.querySelectorAll('.order')).toHaveLength(7);
  });
});
