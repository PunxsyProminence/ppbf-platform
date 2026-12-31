/**
 * @jest-environment jsdom
 */

// PROGRESSION INTELLIGENCE IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same
// words, controls, tags, notices and requests with the same bodies, in the same order, for the same people. What the app
// only suggests is on typed paper and what a coach put there is on leather, so neither is taken for the other.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CoachProgressionIntelligencePage from './page';

let letIn: string[][] = [];
jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { letIn.push(allowedRoles); return <main>{children}</main>; },
}));

const gap = (gap_id: string, gap_description: string, more: object = {}) => ({ gap_id, athlete_id: 'ath-1', gap_type: 'technique', gap_description, severity: 'high', status: 'identified', created_at: '2026-07-30T12:00:00.000Z', ...more });
const GAPS = [gap('g-rule', 'Rear foot stays flat.'), gap('g-hand', 'Filed by hand.', { gap_type: 'life_skill', status: 'in_progress', severity: 'low' }), gap('g-off', 'Put off.', { status: 'deferred' }), gap('g-done', 'Finished.', { status: 'completed' })];
const work = (assignment_id: string, drill_display_name: string, more: object = {}) => ({
  assignment_id, gap_id: 'g-rule', athlete_id: 'ath-1', drill_id: 'd-1', drill_name: 'x', drill_description: 'x', drill_display_name, drill_display_description: `How to: ${drill_display_name}`, drill_difficulty: 'beginner', due_date: '2026-12-20', status: 'in_progress', completion_percentage: 40, frequency_per_week: 2, ...more,
});
const WORK = [work('w-1', 'Pivot drill'), work('w-2', 'Breathing walk', { is_recovery: true, status: 'assigned', completion_percentage: 0, due_date: null }), work('w-3', 'A'.repeat(75), { status: 'cancelled', is_life_skill: true, drill_id: null }), work('w-4', 'Skip rope'), work('w-5', 'Jab ladder')];
const step = (ordinal: number, assignment_id: string, block: string) => ({ ordinal, block, scale_level: null, contact_level: 'none', coach_note: 'Easy pace.', assignment_id });
const WORKOUTS = [{ issue_id: 'i-1', template_name: 'Tuesday bag night', steps: [step(1, 'w-4', 'warm_up'), step(2, 'w-5', 'main_work')] }];
const LOGS = ['pending', 'verified', 'disputed'].map((verification_status, i) => ({ completion_id: `c-${i}`, assignment_id: 'w-1', completed_at: '2026-08-11T09:00:00.000Z', reps_completed: i ? 20 : null, notes: i ? '' : 'Felt slow.', verification_status, verified_at: null }));
const idea = (athlete_id: string, full_name: string, more: object = {}) => ({ athlete_id, full_name, rule: 'load_jumped', gap_type: 'recovery', suggested_description: `About ${full_name}`, evidence: {}, ...more });
const IDEAS = [idea('ath-1', 'Jordan P.', { warnings: ['An active training hold covers contact work.'] }), idea('ath-2', 'Sam R.', { rule: 'readiness_falling' }), idea('ath-3', 'Rosa D.', { blocked: ['2 more weeks of session records'] })];
const REASONS = [{ gap_id: 'g-rule', rule: 'readiness_falling', fields: { readiness_early_avg: 7.5, readiness_late_avg: null }, filed: { readiness_early_avg: 7.1 }, filed_at: '2026-08-02T12:00:00Z' }];
const RESULT = { gap_id: 'g-rule', outcome: 'unassessed', reasons: ['NOT_DELIVERED'], measure: 'energy', baseline: [], after: [], evaluation_day: '2026-12-01', start_day: null, start_day_version: 0, start_day_changed: false, can_record_start_day: true, change_pending: false, checks: null };
const HOLD = { scope: 'contact_only', reason_category: 'coach_judgment', athlete_explanation: 'No contact this week.' };

type Answer = object | 'fails' | 'lost' | 'waiting';
/** Answers by the end of an address; a write is `POST ` and the address. The first that fits wins. */
type Server = Record<string, Answer>;
const USUAL: Server = {
  '/athletes/list': { items: [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }] },
  '/progression/suggestions': { items: IDEAS },
  '/progression/gaps': { items: GAPS },
  '/progression/assignments': { items: WORK, workouts: WORKOUTS },
  '/progression/completions?assignment_id=w-1': { items: LOGS },
  '/progression/completions': { items: [] },
  '/progression/gap-justification': { items: REASONS },
  '/progression/gap-outcomes': { items: [RESULT], read_by_account_id: 'acct-made-up' },
  '/training-holds': { ok: true, holds: [HOLD] },
  '/drills': { items: [{ drill_id: 'd-1', name: 'Pivot drill', focus: 'Turn the foot.', category: null, difficulty: 'beginner', active: true }, { drill_id: 'd-2', name: 'No cue', focus: '', category: null, difficulty: 'beginner', active: true, needs_cue: true }] },
  '/rabbit-holes/get': { ok: true, rabbit_holes: [] },
};
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  letIn = [];
  const all = Object.entries({ ...server, ...Object.fromEntries(Object.entries(USUAL).filter(([key]) => !(key in server))) });
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '').replace('/api/pilot', '');
    const method = init?.method ?? 'GET';
    asked.push(`${method} ${url} ${String(init?.body ?? '')}`);
    const how = all.find(([key]) => (key.startsWith('POST ') ? method === 'POST' && url.startsWith(key.slice(5)) : url.startsWith(key)))?.[1] ?? { items: [] };
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
    return Promise.resolve({ ok: true, status: 200, json: async () => how });
  }) as unknown as typeof fetch;
  const { container } = render(<CoachProgressionIntelligencePage />);
  await settle();
  return container;
}
const pick = async () => { fireEvent.change(screen.getByLabelText('Select Athlete'), { target: { value: 'ath-1' } }); await settle(); };
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Every word with the kind of part it stands in, every control and how it stands, every tag, notice and bar. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled, one.getAttribute('aria-expanded'),
  ].join('|'));
  const notices = [...box.querySelectorAll('[role="alert"], [role="status"], [role="group"], [aria-live]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const tags = [...box.querySelectorAll('.badge')].map((one) => `${[...one.classList].find((name) => name.startsWith('badge--'))} ${one.textContent}`);
  const bars = [...box.querySelectorAll<HTMLElement>('div[style*="width"]')].map((one) => one.style.width);
  // A key made fresh for each save is the one thing two saves never share.
  return { words, offers, notices, tags, bars, asked: asked.map((one) => one.replace(/"[0-9a-f]{8}-[0-9a-f-]{27}"/g, '"a fresh key"')), letIn: letIn[0] };
}
async function bothWays(server: Server, then: (box: HTMLElement) => Promise<void> | void = pick) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    await then(box);
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].words.length).toBeGreaterThan(8);
  expect(seen[1].letIn).toEqual(['coach', 'admin']);
  return seen[1];
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it('with suggestions, gaps in every state, drills, a workout, logs and a hold', async () => {
    const seen = await bothWays({});
    expect(seen.tags).toEqual(['badge--monitor ◉suggested', 'badge--monitor ◉suggested', 'badge--monitor ◉waiting on data']);
    expect(seen.bars).toEqual(['40%', '0%', '40%', '40%', '40%']);
    const page = seen.words.join('\n');
    for (const words of ['Waiting on data — these cannot be confirmed yet.', 'Warning: ', 'Missing: ', 'Training Hold on ', 'Noted', 'Put off for now', 'Tuesday bag night', 'Recovery homework', 'Life-skill homework', 'Waiting for a coach', 'Verified', 'Disputed', 'Reps not given', 'Not assessed.']) expect(page).toContain(words);
    expect(seen.asked.some((one) => one.startsWith('POST /progression'))).toBe(false);
  });

  it.each([
    ['nobody chosen', {}, () => {}, 'H2 Suggested Gaps'],
    ['a roster that failed', { '/athletes/list': 'fails' }, () => {}, 'P Your roster could not be loaded.'],
    ['a roster on its way', { '/athletes/list': 'waiting' }, () => {}, 'P Loading your roster…'],
    ['gaps on their way', { '/progression/gaps': 'waiting' }, pick, 'P Loading…'],
    ['gaps that could not be read', { '/progression/gaps': 'fails', '/training-holds': 'fails' }, pick, 'P Training hold: could not be read'],
    ['nothing yet', { '/progression/gaps': { items: [] }, '/progression/assignments': { items: [] }, '/progression/suggestions': { items: [] }, '/training-holds': { ok: true, holds: [] } }, pick, 'P No gaps identified yet.'],
    ['logs that could not be read', { '/progression/completions': 'fails', '/progression/completions?assignment_id=w-1': 'fails' }, pick, 'BUTTON Log what I watched'],
  ] as [string, Server, () => Promise<void> | void, string][])('with %s', async (_what, server, then, says) => {
    expect((await bothWays(server, then)).words).toContain(says);
  });

  it.each([
    ['confirmed', {}, 1],
    ['refused', { 'POST /progression/gaps': 'fails' }, 1],
  ] as [string, Server, number][])('with a suggestion %s, and one dismissed', async (_what, server, sent) => {
    const seen = await bothWays(server, async () => { await press('Confirm as gap'); await press('Dismiss', 1); });
    expect(seen.asked.filter((one) => one.startsWith('POST /progression/gaps '))).toHaveLength(sent);
  });

  it.each([
    ['the rule\'s own numbers', {}, 0, 'P Readiness falling'],
    ['none, because a coach filed it', {}, 1, 'P A coach filed this gap by observation; there are no rule numbers behind it.'],
    ['reasons that could not be read', { '/progression/gap-justification': 'fails' }, 0, 'P The reasons behind this gap could not be read.'],
    ['reasons on their way', { '/progression/gap-justification': 'waiting' }, 0, 'P Reading…'],
  ] as [string, Server, number, string][])('with "Why?" and %s', async (_what, server, nth, says) => {
    expect((await bothWays(server, async () => { await pick(); await press('Why?', nth); })).words).toContain(says);
  });

  it.each([['saved', {}], ['refused', { 'POST /progression/gaps': 'fails' }]] as [string, Server][])('with a new gap %s', async (_what, server) => {
    const seen = await bothWays(server, async () => { await pick(); await press('+ Add Gap'); type(/^Description/, 'Drops the left.'); type('Severity', 'low'); await press('Create Gap'); });
    expect(seen.asked.filter((one) => one.startsWith('POST /progression/gaps ') && one.includes('Drops the left.'))).toHaveLength(1);
  });

  it.each([
    ['saved', {}],
    ['refused', { 'POST /progression/assignments': 'fails' }],
    ['with no gap named', {}],
  ] as [string, Server][])('with a drill assigned: %s', async (what, server) => {
    const seen = await bothWays(server, async () => {
      await pick();
      await press('Assign drill');
      if (what !== 'with no gap named') type('Gap', 'g-rule');
      type('Drill', 'd-1');
      type('Frequency / week', '3');
      await press('Assign drill', screen.getAllByRole('button', { name: 'Assign drill' }).length - 1);
    });
    expect(seen.asked.filter((one) => one.startsWith('POST /progression/assignments '))).toHaveLength(what === 'with no gap named' ? 0 : 1);
  });

  it.each([['a library that failed', 'fails', 'Try again'], ['an empty library', { items: [] }, 'Open the Drill Library'], ['a library on its way', 'waiting', 'Cancel assign']] as [string, Answer, string][])('with %s', async (_what, drills, offer) => {
    const seen = await bothWays({ '/drills': drills }, async () => { await pick(); await press('Assign drill'); });
    expect(seen.offers.some((one) => one.includes(offer))).toBe(true);
  });

  it.each([
    ['Mark done', 'POST /progression/gaps/status'], ['Defer', 'POST /progression/gaps/status'], ['Reopen', 'POST /progression/gaps/status'],
    ['Verify', 'POST /progression/completions'], ['Dispute', 'POST /progression/completions'],
  ])('with %s pressed: taken, and refused', async (button, route) => {
    for (const server of [{}, { [route]: 'fails' }] as Server[]) {
      const seen = await bothWays(server, async () => { await pick(); await press(button); });
      expect(seen.asked.filter((one) => one.startsWith(route))).toHaveLength(1);
    }
  });

  it.each([['asked', {}], ['done', {}], ['refused', { 'POST /progression/assignments/cancel': 'fails' }]] as [string, Server][])('with work to cancel: %s', async (what, server) => {
    const seen = await bothWays(server, async () => {
      await pick();
      await press('Cancel assignment: Pivot drill');
      if (what !== 'asked') await press('Yes, cancel assignment');
    });
    expect(seen.asked.filter((one) => one.startsWith('POST /progression/assignments/cancel'))).toHaveLength(what === 'asked' ? 0 : 1);
    if (what !== 'done') expect(seen.notices.some((one) => one.startsWith('group Cancel Pivot drill?'))).toBe(true);
  });

  it.each([['saved', {}], ['refused', { 'POST /progression/completions': 'fails' }]] as [string, Server][])('with what a coach watched %s', async (_what, server) => {
    const seen = await bothWays(server, async () => { await pick(); await press('Log what I watched: Pivot drill'); type('Reps (optional)', '12'); type('Note (optional)', 'Clean.'); await press('Save as verified'); });
    expect(seen.asked.filter((one) => one.startsWith('POST /progression/completions') && one.includes('Clean.'))).toHaveLength(1);
  });
});

describe('what the app worked out is never drawn as what a coach put there', () => {
  it('suggestions, rule numbers and readings are on typed paper; gaps and work are leather; a coach\'s own filing has no typed paper', async () => {
    const box = await open('new', {});
    await pick();
    await press('Why?', 0);
    await press('Why?', 1);
    const strips = [...box.querySelectorAll('.printed')];
    expect(strips.map((one) => one.querySelector('.badge')?.textContent)).toEqual(['◉suggested', '◉suggested', '◉waiting on data']);
    expect(strips.map((one) => one.classList.contains('held'))).toEqual([false, false, true]);
    const patches = [...box.querySelectorAll<HTMLElement>('.patch')];
    expect(patches).toHaveLength(GAPS.length);
    expect(box.querySelectorAll('.patch .printed, .bag .printed, .bag .figures')).toHaveLength(0);
    expect([...patches[0].querySelectorAll('.figures')].map((one) => one.getAttribute('data-testid'))).toEqual(['gap-why-g-rule', 'gap-results-g-rule']);
    expect(patches[1].querySelectorAll('.figures')).toHaveLength(0);
    expect(within(patches[1]).getByText(/A coach filed this gap by observation/)).toBeTruthy();
    expect(box.querySelectorAll('.bag')).toHaveLength(WORK.length);
    // Only a log a coach has verified has the double rule, and it has the word too.
    expect([...box.querySelectorAll('.entry')].map((one) => [one.classList.contains('verified'), /Verified/.test(one.textContent ?? '')])).toEqual([[false, false], [true, true], [false, false]]);
  });
});
