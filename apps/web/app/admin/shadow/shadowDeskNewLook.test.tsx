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
interface Server { role?: string; loading?: boolean; read?: (url: string) => Answer | undefined; write?: Write }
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
      : server.read?.(url) ?? LISTS.find(([one]) => one.test(url))?.[1] ?? {};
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
async function bothWays(server: Server, then: () => Promise<void> = async () => {}, moved = false) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    await then();
    const one = told(box);
    seen.push(moved ? { ...one, words: one.words.sort(), notices: one.notices.sort() } : one);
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
    });
    expect(seen.words.join('')).toContain('P Selected: P Case one');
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
    ['APPROVE', 'review-action'], ['REJECT', 'review-action'], ['Approve for learning', 'feedback'], ['Resolve', 'review-flags'],
  ] as const)('with %s pressed and taken', async (name, url) => {
    const seen = await bothWays({ write: ({ body }) => (name === 'Approve for learning' ? { ok: true, decision: 'approve', learningPromoted: true, feedback_id: body.feedbackId } : { ok: true }) }, () => press(name), true);
    expect(seen.asked.filter((one) => one.includes(url) && /^(PATCH|POST)/.test(one) && !one.includes('"limit"'))).toHaveLength(1);
  });

  it.each([
    ['Approve for learning'], ['Resolve'], ['APPROVE'],
  ])('with %s refused, in the server\'s words', async (name) => {
    const seen = await bothWays({ write: () => ({ error: 'The server said no.' }) }, () => press(name), true);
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

  it('a refused verdict whose flag is no longer listed is said over the list, with its topic', async () => {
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
    expect(screen.queryByText('Topic f1')).toBeNull();
    expect(screen.getAllByRole('alert').map((one) => one.textContent)).toEqual([`▲Topic f1: ${REFUSED}`]);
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
    fireEvent.wheel(document.body);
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

  it('draws nothing with a class its sheet does not have', async () => {
    const box = await open('new', { write: () => ({ error: REFUSED }) });
    for (const name of ['VIEW', 'Document Security Review', 'Mark Clean', 'APPROVE', /^Show telemetry/]) await press(name);
    const sheet = readFileSync(path.join(__dirname, 'HouseOrders.module.css'), 'utf8');
    const page = readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
    const used = new Set([...page.matchAll(/(?<![\w.])o\.([a-z]\w*)/g)].map(([, one]) => one));
    expect(used.size).toBeGreaterThan(25);
    expect([...used].filter((one) => !new RegExp(`\\.${one}\\b`).test(sheet))).toEqual([]);
    expect(box.querySelectorAll('.order')).toHaveLength(8);
  });
});
