/**
 * @jest-environment jsdom
 */

// A CHILD'S PROGRESSION IN BOTH LOOKS, through the page itself: one server, two drawings, the same words, controls,
// notices and requests, in the same order. The new one hangs each gap on a tag, each drill from a bar and each workout as a
// rope ladder, and every one of them bears the child's name.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import ParentProgressionVisibilityPage from './page';

const mockGate = jest.fn();
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { mockGate(allowedRoles); return children; },
}));

const JORDAN = { athlete_id: 'athlete-001', full_name: 'Jordan Doe' };
const RILEY = { athlete_id: 'athlete-002', full_name: 'Riley Doe' };
const gap = (gap_id: string, more: object = {}) => ({
  gap_id, athlete_id: 'athlete-001', gap_type: 'technique', gap_description: 'Rear foot stays flat.', severity: 'high', status: 'identified', created_at: '2026-07-30T12:00:00.000Z', ...more,
});
const drill = (assignment_id: string, name: string, more: object = {}) => ({
  assignment_id, gap_id: 'g1', drill_name: name, drill_description: `How ${name} is done.`, drill_difficulty: 'beginner', completion_percentage: 0, status: 'assigned', created_at: '2026-07-31T12:00:00.000Z', ...more,
});
const GAPS = [
  gap('g1'), gap('g2', { gap_type: 'ring_generalship', severity: 'low', status: 'completed' }), gap('g3', { severity: 'critical', status: 'deferred' }),
  gap('g4', { severity: 'medium', status: 'in_progress' }), gap('g5', { severity: 'unheard_of', status: 'assigned' }),
];
const WORK = [
  drill('a1', 'Pivot', { status: 'in_progress', completion_percentage: 40, rep_count: 0, duration_minutes: 5, frequency_per_week: 3, due_date: '2026-08-09', assigned_by_name: 'Coach J Rivera', drill_display_name: 'Rear-Foot Pivot' }),
  drill('w2', 'Body Sparring'), drill('w1', 'Skip Rope', { status: 'completed', completion_percentage: 130 }),
  drill('a2', 'Heavy Bag', { status: 'incomplete' }), drill('a3', 'Slip Line', { status: 'cancelled' }),
];
const WORKOUTS = [{
  issue_id: 'i1', athlete_id: 'athlete-001', template_name: 'Technical Tuesday', template_version: 2, issued_at: '2026-10-11T15:00:00.000Z', issued_by_name: 'Coach J Rivera',
  steps: [
    { ordinal: 7, block: 'main_work', scale_level: 'C', contact_level: 'controlled_sparring', coach_note: 'Two rounds.\nCoach watching.', assignment_id: 'w2' },
    { ordinal: 2, block: 'warmup', scale_level: null, contact_level: 'none', coach_note: null, assignment_id: 'w1' },
  ],
}];
const logged = (completion_id: string, verification_status: string, reps_completed: number | null) => ({ completion_id, assignment_id: 'a1', reps_completed, verification_status, completed_at: '2026-08-01T12:00:00.000Z' });
const DONE = [logged('c1', 'verified', 20), logged('c2', 'pending', 0), logged('c3', 'disputed', null)];
const LESSON = { rabbit_hole_id: 'r1', title: 'Why the back foot turns', concept: 'The hip follows the heel.', homework: 'Ten slow pivots.', author_display_name: 'Coach J Rivera', citation: { document_id: 'd1', document_name: 'The Pivot' } };

type Answer = unknown[] | 'fails' | 'waiting';
interface Server { children?: Answer; gaps?: Answer | Record<string, Answer>; work?: Answer; workouts?: unknown; done?: Answer }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 80; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  mockGate.mockClear();
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    if (!url.pathname.endsWith('/auth/session')) asked.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}${String(init?.body ?? '')}`);
    const has = (end: string) => url.pathname.endsWith(end);
    const gaps = server.gaps ?? GAPS;
    const how: Answer = has('/athletes/list') ? server.children ?? [JORDAN]
      : has('/progression/gaps') ? (Array.isArray(gaps) || typeof gaps === 'string' ? gaps : gaps[url.searchParams.get('athlete_id') ?? ''])
        : has('/progression/assignments') ? server.work ?? WORK
          : has('/progression/completions') ? server.done ?? DONE.filter((one) => one.assignment_id === url.searchParams.get('assignment_id')) : [];
    if (how === 'waiting') return new Promise(() => {});
    const lessons = String(init?.body).includes('"technique"') ? [LESSON] : [];
    return Promise.resolve({ ok: how !== 'fails', status: how === 'fails' ? 500 : 200, json: async () => ({ ok: true, items: how, workouts: 'workouts' in server ? server.workouts : WORKOUTS, rabbit_holes: lessons }) });
  }) as unknown as typeof fetch;
  const { container } = render(<ParentProgressionVisibilityPage />);
  await settle();
  return container;
}
const press = (name: string | RegExp) => async () => { fireEvent.click(screen.getAllByRole('button', { name })[0]); await settle(); };

/** Every word with the kind of part it stands in, every control, every tag with its colour, every live line, and what was asked for. */
function told(box: HTMLElement) {
  const room = box.querySelector('main') as HTMLElement;
  const words: string[] = [];
  const walker = document.createTreeWalker(room, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...room.querySelectorAll('a, button, input, select, textarea, form')].map((one) => [one.tagName, one.textContent, one.getAttribute('href'), one.getAttribute('aria-pressed'), one.getAttribute('aria-expanded')].join('|'));
  const tags = [...room.querySelectorAll('.badge')].map((one) => `${one.className}: ${one.textContent}`);
  const live = [...room.querySelectorAll('[role], .empty, .working, [data-testid]')].map((one) => `${one.getAttribute('role')} ${one.getAttribute('data-testid')} ${one.textContent}`);
  return { all: room.textContent, words, offers, tags, live, asked: [...asked], gate: mockGate.mock.calls[0][0] };
}
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('.room > .top') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it('with gaps, loose drills, a workout and logged work', async () => {
    const seen = await bothWays({});
    expect(seen.gate).toEqual(['parent']);
    const child = '?athlete_id=athlete-001';
    expect(seen.asked.filter((one) => one.startsWith('GET'))).toEqual([
      'GET /api/pilot/athletes/list', `GET /api/pilot/progression/gaps${child}`, `GET /api/pilot/progression/assignments${child}`,
      ...WORK.map((one) => `GET /api/pilot/progression/completions?assignment_id=${one.assignment_id}`),
    ]);
    // Five severities, five states of a gap, four of a drill (a cancelled one has none) and three of logged work.
    expect(seen.tags).toHaveLength(17);
    expect(seen.tags).toContain('badge badge--filed: ◌Put off for now');
    expect(seen.live.filter((one) => one.includes('issued-workout-step'))).toHaveLength(2);
    for (const word of ['H1 Jordan Doe\'s Progression', 'H3 Rear-Foot Pivot', 'DD Aug 9, 2026', 'DD Coach J Rivera', 'H3 Technical Tuesday', 'H4 main work', 'H5 Skip Rope', 'P Logged work']) expect(seen.words).toContain(word);
    expect(seen.offers.filter((one) => one.startsWith('A|Back to'))).toHaveLength(1);
  });

  it('with the gym\'s lesson opened', async () => {
    const seen = await bothWays({}, press(/GO DEEPER/));
    expect(seen.offers).toContain('BUTTON|GO DEEPER (1 LESSON)−|||true');
    expect(seen.all).toContain('Gym coaching · Written by Coach J RiveraWhy the back foot turnsConcept: The hip follows the heel.Homework: Ten slow pivots.Library source: The Pivot');
  });

  it.each([
    ['the children on their way', { children: 'waiting' }, 'SPAN Loading progression data...'],
    ['the children not read', { children: 'fails' }, 'DIV Could not load your linked athletes'],
    ['no child linked', { children: [] }, 'DIV No linked athletes'],
    ['two children and none chosen', { children: [JORDAN, RILEY] }, 'P Choose a child'],
    ['a child with no name on file', { children: [{ athlete_id: 'athlete-009' }] }, 'H1 Your Athlete\'s Progression'],
    ['the record on its way', { gaps: 'waiting' }, 'SPAN Loading progression data...'],
    ['the gaps not read', { gaps: 'fails' }, 'DIV Could not load progression'],
    ['the drills not read', { work: 'fails' }, 'P Failed to fetch assignments: 500'],
    ['workouts that cannot be read', { workouts: 'nonsense' }, 'P Failed to load progression data.'],
    ['nothing on record', { gaps: [], work: [], workouts: [] }, 'DIV No progression gaps on record'],
    ['gaps and no drill', { work: [], workouts: [] }, 'P No drills assigned yet'],
    ['drills and no gap', { gaps: [] }, 'H2 Drill Assignments'],
    ['logged work that could not be read', { done: 'fails' }, 'H2 Drill Assignments'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.words).toContain(says);
    expect(seen.all).not.toContain('athlete-009');
  });
});

describe('whose it is', () => {
  const names = () => [...new Set([...document.querySelectorAll('.tag, .card, .ladder, .step')].map((one) => one.getAttribute('data-for')))];

  it('is on every tag, bar, ladder and rung', async () => {
    const box = await open('new', {});
    expect([box.querySelectorAll('.tag').length, box.querySelectorAll('.card').length, box.querySelectorAll('.ladder').length, box.querySelectorAll('.step').length]).toEqual([5, 3, 1, 2]);
    expect(names()).toEqual(['Jordan Doe']);
    await open('new', { children: [{ athlete_id: 'athlete-009' }] });
    expect(names()).toEqual(['Your child']);
    await open('new', { children: [JORDAN, { ...RILEY, full_name: 'Jordan Doe' }] });
    await press('Jordan Doe (-002)')();
    expect(names()).toEqual(['Jordan Doe (-002)']);
  });

  it('is the next child\'s at once, with nothing of the last one left up while theirs is on its way', async () => {
    await bothWays({ children: [JORDAN, RILEY], gaps: { 'athlete-001': GAPS, 'athlete-002': 'waiting' } }, async () => {
      await press('Jordan Doe')();
      expect(document.querySelectorAll('article').length).toBeGreaterThan(5);
      await press('Riley Doe')();
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Riley Doe\'s Progression');
      expect(document.querySelectorAll('article')).toHaveLength(0);
      expect(screen.getByText('Loading progression data...')).toBeTruthy();
      expect(screen.queryByText('No progression gaps on record')).toBeNull();
    });
  });
});

it('draws a drill that is not finished as it draws one that is: only the word beside it differs', async () => {
  const drawn = async (status: string) => {
    const box = await open('new', { work: [drill('a9', 'Pivot', { status })], workouts: [] });
    const card = box.querySelector('.card') as HTMLElement;
    card.querySelectorAll('.badge').forEach((one) => one.remove());
    return card.outerHTML;
  };
  const finished = await drawn('completed');
  for (const status of ['assigned', 'in_progress', 'incomplete', 'cancelled']) expect(await drawn(status)).toBe(finished);
});
