/**
 * @jest-environment jsdom
 */

// COACH CARDS IN BOTH LOOKS (issue #3131): the clipboard and the card box are the same page in other clothes. What the
// page does is page.test.tsx's, which runs in the look everybody sees.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CoachCardsPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));

type Look = 'old' | 'new';
const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const DRILL = { organization_id: 'o', drill_id: 'd1', name: 'Jump rope', category: 'c', focus: 'No misses', cues: [], difficulty: 'beginner', active: true, reference_drill_id: 'ref' };
const log = (id: string, verification_status: string) => ({ completion_id: id, completed_at: '2026-12-21T09:00:00Z', reps_completed: null, notes: 'Before school', verification_status, verified_at: null });
const card = (id: string, name: string, over: object = {}) => ({
  assignment_id: id, athlete_id: 'a1', athlete_name: name, issuance_id: null, drill_id: 'd1', drill_name: 'Jump rope', drill_description: 'No misses', drill_display_name: 'Jump rope',
  drill_display_description: 'No misses', drill_difficulty: 'beginner', rep_count: null, duration_minutes: null, frequency_per_week: 3, due_date: '2027-01-04', status: 'in_progress',
  completion_percentage: 33, assigned_at: '2026-12-20T10:00:00Z', completions: [], ...over,
});
const OUT = {
  items: [
    { issuance_id: 'i1', assigned_at: '2026-12-22T10:00:00Z', cards: [card('c1', 'Ace Example', { completions: [log('k1', 'pending'), log('k2', 'verified'), log('k3', 'disputed')] }), card('c2', LONG)] },
    { issuance_id: null, assigned_at: '2026-12-21T10:00:00Z', cards: [card('c3', LONG, { drill_id: null })] },
    { issuance_id: null, assigned_at: '2026-12-20T10:00:00Z', cards: [card('s1', 'Cora Example')] },
  ],
  workouts: [{ issue_id: 'w1', template_name: 'First ninety days', steps: [{ ordinal: 1, block: 'warm_up', scale_level: null, contact_level: 'none', coach_note: 'On the toes', assignment_id: 's1' }] }],
};
const REPORT = {
  program_id: 'p1', program_name: 'Junior Boxing', issuance_id: 'i2', issued: [{ athlete_id: 'a1', athlete_name: 'Ace Example', assignment_id: 'n1' }],
  skipped: [{ athlete_id: 'a2', athlete_name: LONG }], skipped_medical_restriction: [{ athlete_id: 'a3', athlete_name: 'Ben Example' }], app_notes: null,
};
type Server = { cards?: 'fail' | 'none' | 'waiting'; drills?: 'fail' | 'none'; pickers?: 'fail'; issue?: 'refused' };
let asked: string[] = [];

const settle = () => act(async () => { for (let i = 0; i < 14; i += 1) await Promise.resolve(); });
async function open(look: Look, server: Server = {}) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look);
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input);
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, ok = true) => Promise.resolve({ ok, status: ok ? 200 : 409, json: async () => body });
    if (init?.method === 'POST') return url.includes('/coach/cards') ? answer(server.issue ? { error: 'That drill is retired.' } : REPORT, !server.issue) : answer({ ok: true });
    if (url.includes('/athletes/list')) return answer({ items: [{ athlete_id: 'a1', full_name: 'Ace Example' }, { athlete_id: 'a2', full_name: LONG }] }, !server.pickers);
    if (url.includes('/admin/programs')) return answer({ items: [{ program_id: 'p1', program_name: 'Junior Boxing', status: 'active', active_member_count: 3 }] }, !server.pickers);
    if (url.includes('/coach/cards')) return server.cards === 'waiting' ? new Promise(() => {}) : answer(server.cards === 'none' ? { items: [] } : OUT, server.cards !== 'fail');
    if (url.endsWith('/api/pilot/drills')) return answer({ items: server.drills === 'none' ? [] : [DRILL] }, server.drills !== 'fail');
    return answer({}, false);
  }) as unknown as typeof fetch;
  render(<CoachCardsPage />);
  await settle();
  return screen.getByRole('main');
}
const press = async (name: string | RegExp, nth = 0) => {
  fireEvent.click(screen.getAllByRole('button', { name })[nth]);
  await settle();
};
const issue = async () => {
  await press('Whole program');
  fireEvent.change(screen.getByLabelText('Program'), { target: { value: 'p1' } });
  fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'd1' } });
  await press('Issue to program');
};
/** Every word, what is announced, and every control with whether it can be pressed, in order. */
const page = (main: HTMLElement) => ({
  words: main.textContent,
  announced: [...main.querySelectorAll('[role="alert"], [role="status"]')].map((one) => one.textContent),
  controls: [...main.querySelectorAll('a, button, input, select')].map((one) => `${one.tagName} ${one.id} ${one.getAttribute('aria-label') ?? one.textContent} ${(one as HTMLButtonElement).disabled ?? ''} ${one.getAttribute('aria-pressed') ?? ''}`),
});

const realFetch = global.fetch;
afterEach(() => { window.localStorage.clear(); global.fetch = realFetch; });

it.each<[string, Server, () => Promise<void>, string]>([
  ['cards out', {}, async () => {}, 'First ninety days'],
  ['a drill picked, its instructions unreadable', {}, async () => { fireEvent.change(screen.getByLabelText('Drill'), { target: { value: 'd1' } }); await press('View instructions: Jump rope'); }, 'What the athlete will see'],
  ['a card given to a program', {}, issue, 'Skipped — USA Boxing medical restriction on file'],
  ['a card that was refused', { issue: 'refused' }, issue, 'That drill is retired.'],
  ['a log verified, and one disputed', {}, async () => { await press('Verify'); await press('Dispute'); }, 'disputed'],
  ['nobody picked', {}, () => press('Issue card'), 'Pick an athlete.'],
  ['pickers that could not be read', { pickers: 'fail' }, () => press('Issue card'), 'The athlete list could not be read, so'],
  ['cards that could not be read', { cards: 'fail' }, async () => {}, 'not a statement that none were issued'],
  ['drills that could not be read', { drills: 'fail' }, async () => {}, 'not an empty library'],
  ['nothing yet', { cards: 'none', drills: 'none' }, async () => {}, 'No cards issued yet'],
  ['a read still out', { cards: 'waiting' }, async () => {}, 'Loading cards…'],
])('%s: the same words, controls and requests in both looks', async (_what, server, doing, words) => {
  const old = await open('old', server);
  expect(old.innerHTML).toContain('mat-leather');
  await doing();
  const before = { ...page(old), asked };
  expect(before.words).toContain(words);
  const drawn = await open('new', server);
  expect(drawn.innerHTML).not.toContain('mat-leather');
  await doing();
  expect({ ...page(drawn), asked }).toEqual(before);
});

it('is written large in the new look alone', async () => {
  expect((await open('new')).firstElementChild?.getAttribute('data-surface')).toBe('kiosk');
  expect((await open('old')).firstElementChild?.hasAttribute('data-surface')).toBe(false);
});
