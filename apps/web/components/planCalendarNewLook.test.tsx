/**
 * @jest-environment jsdom
 */

// THE TRAINING PLAN IN BOTH LOOKS, through its two pages, the athlete's and the guardian's: one server, two drawings, the
// same words, controls and requests, in the same order. In the new one each block is a wall calendar.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import AthletePlanPage from '@/app/athlete/development-blocks/page';
import ParentPlanPage from '@/app/parent/development-blocks/page';
import { LOOK_KEY } from '@/components/look/looks';

const mockGate = jest.fn();
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: React.ReactNode }) => { mockGate(allowedRoles); return children; },
}));

const objective = (objective_id: string, domain: string, text: string, status = 'active') => ({ objective_id, domain, objective: text, status });
const block = (block_id: string, more: object = {}) => ({
  block_id, title: 'Winter technical block', training_emphasis: '  Guard recovery\n\noff the jab.  ', starts_on: '2026-09-01', ends_on: '2026-10-13', status: 'active', created_by_name: 'Coach J Rivera', objectives: [], ...more,
});
const PLAN = [
  block('b1', {
    target: { kind: 'competition', name: 'Regional Open', date: '2026-11-14', location: 'Harbor Hall', sanctioning_body: 'State Association', status: 'planned' },
    objectives: [objective('o1', 'technical', 'Jab off the back foot.'), objective('o2', 'nutrition_body_composition', 'Eat a real\nbreakfast.', 'completed'), objective('o3', 'a_new_one', 'Try it.', 'draft')],
  }),
  block('b2', { title: 'Spring', status: 'completed', created_by_name: undefined, starts_on: 'soon', target: { kind: 'wrestling_event', name: 'Hill Duals', date: '2027-01-09', location: '', sanctioning_body: null, status: 'cancelled' } }),
  block('b3', { title: 'Summer', status: 'cancelled', target_unreadable: true }),
];
const ROSA = { athlete_id: 'ath-1', full_name: 'Rosa Delgado' };
const MARCUS = { athlete_id: 'ath-2', full_name: 'Marcus Webb' };

type Plan = object[] | 'fails' | 'lost' | 'waiting';
interface Server { plan?: Plan | Record<string, Plan>; children?: object[] | 'fails' | 'waiting' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(Page: () => React.ReactNode, look: 'old' | 'new', server: Server) {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  mockGate.mockClear();
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    asked.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
    const plan = server.plan ?? PLAN;
    const how = url.pathname.endsWith('/athletes/list') ? server.children ?? [ROSA, MARCUS]
      : Array.isArray(plan) || typeof plan === 'string' ? plan : plan[url.searchParams.get('athlete_id') ?? ''];
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve({ ok: how !== 'fails', status: how === 'fails' ? 503 : 200, json: async () => ({ ok: true, items: how, blocks: how }) });
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  return container;
}
const pick = (name: string) => async () => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };

/** Every line of words, to the letter and in order, with the kind of part it stands in; every control; every tag; every live line. */
function told(box: HTMLElement) {
  const room = box.querySelector('main') as HTMLElement;
  const lines = [...room.querySelectorAll('h1, h2, h3, p, a, button, li > div > span')].map((one) => `${one.tagName} ${one.textContent}`);
  const offers = [...room.querySelectorAll('a, button, input, select, textarea, form')].map((one) => [one.tagName, one.textContent, one.getAttribute('href'), one.getAttribute('aria-pressed')].join('|'));
  const tags = [...room.querySelectorAll('.badge')].map((one) => `${one.className} ${one.textContent}`);
  const live = [...room.querySelectorAll('[role], [aria-labelledby]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  return { all: room.textContent, lines, offers, tags, live, asked: asked.filter((one) => !one.endsWith('/auth/session')), sent: [...asked], gate: mockGate.mock.calls[0][0] };
}
async function bothWays(Page: () => React.ReactNode, server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(Page, look, server);
    expect(box.querySelector('.room > .top') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}

afterEach(cleanup);

describe('the athlete\'s own plan says, offers and asks for what the old look does', () => {
  it('with three blocks, an event, a cancelled event and one that could not be read', async () => {
    const seen = await bothWays(AthletePlanPage, {});
    expect(seen.gate).toEqual(['athlete']);
    expect(seen.asked).toEqual(['GET /api/pilot/athlete/development-blocks']);
    expect(seen.tags).toHaveLength(6);
    expect(seen.offers).toContain('A|Back to your workspace|/athlete/dashboard|');
    for (const line of [
      'P September 1, 2026 to October 13, 2026', 'P soon to October 13, 2026', 'P Written by Coach J Rivera', 'P   Guard recovery\n\noff the jab.  ', 'P Eat a real\nbreakfast.',
      'SPAN Nutrition & body composition', 'SPAN a_new_one', 'H2 Preparing for', 'P Competition · November 14, 2026 · Harbor Hall · State Association · for Winter technical block', 'P This event was cancelled.',
      'P The event this plan is working toward could not be read right now. Reload to try again.', 'P No per-area objectives written for this block.',
    ]) expect(seen.lines).toContain(line);
  });

  it.each([
    ['on its way', 'waiting', 'P Loading your plan...'],
    ['none written', [], 'P Your coach has not written a development plan for you yet. That is normal — plans are written when a coach is planning a stretch of weeks, not for every session.'],
    ['refused', 'fails', 'P This could not be loaded just now. That is not the same as there being no plan — please reload before concluding anything from an empty screen.'],
    ['lost', 'lost', 'P This could not be loaded just now. That is not the same as there being no plan — please reload before concluding anything from an empty screen.'],
  ] as [string, Plan, string][])('with the plan %s, and says only that', async (_what, plan, says) => {
    const seen = await bothWays(AthletePlanPage, { plan });
    expect(seen.lines.filter((line) => /^P (Loading|Your coach has not|This could not)/.test(line))).toEqual([says]);
    expect(document.querySelectorAll('.sheet, .ticket')).toHaveLength(0);
  });
});

describe('the family\'s copy says, offers and asks for what the old look does', () => {
  it('with two children: it asks which, and reads for that one', async () => {
    const seen = await bothWays(ParentPlanPage, {});
    expect(seen.gate).toEqual(['parent']);
    expect(seen.asked).toEqual(['GET /api/pilot/athletes/list']);
    expect(seen.lines).toContain('P Choose a child');
    const after = await bothWays(ParentPlanPage, {}, pick('Marcus Webb'));
    expect(after.asked).toEqual(['GET /api/pilot/athletes/list', 'GET /api/pilot/athlete/development-blocks?athlete_id=ath-2']);
    expect(after.lines).toContain('H2 Blocks for Marcus Webb');
    expect(after.offers).toContain('BUTTON|Marcus Webb||true');
    expect(after.offers).toContain('A|Back to your home page|/dashboard|');
  });

  it.each([
    ['the children on their way', { children: 'waiting' }, 'P Loading...'],
    ['the children not read', { children: 'fails' }, 'P Your linked children could not be loaded. This is not a statement that you have none — reload and try again.'],
    ['no child linked', { children: [] }, 'P No child is linked to this account yet. The gym\'s administrator sets that link up.'],
    ['one child, whose plan is on its way', { children: [ROSA], plan: 'waiting' }, 'P Loading their plan...'],
    ['one child, whose plan failed', { children: [ROSA], plan: 'fails' }, 'P This could not be loaded just now. That is not the same as there being no plan — please reload before concluding anything from an empty screen.'],
    ['one child, with no plan', { children: [ROSA], plan: [] }, 'P No development plan has been written yet. That is normal — a coach writes one when they are planning a stretch of weeks, not for every session.'],
    ['one child with no name on file', { children: [{ athlete_id: 'ath-9' }] }, 'H2 Blocks'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(ParentPlanPage, server);
    expect(seen.lines).toContain(says);
    expect(seen.all).not.toContain('ath-9');
  });
});

describe('whose calendar it is', () => {
  const names = () => [...document.querySelectorAll('.sheet')].map((one) => one.getAttribute('data-for'));

  it('is on every one of a child\'s, and on none of an athlete\'s own', async () => {
    await open(ParentPlanPage, 'new', { children: [ROSA] });
    expect(names()).toEqual(['Rosa Delgado', 'Rosa Delgado', 'Rosa Delgado']);
    await open(AthletePlanPage, 'new', {});
    expect(names()).toEqual([null, null, null]);
  });

  it('tells two children of one name apart, as the buttons that pick them do', async () => {
    await open(ParentPlanPage, 'new', { children: [ROSA, { ...ROSA, athlete_id: 'ath-7788' }] });
    await pick('Rosa Delgado (7788)')();
    expect(names()).toEqual(['Rosa Delgado (7788)', 'Rosa Delgado (7788)', 'Rosa Delgado (7788)']);
    await open(ParentPlanPage, 'new', { children: [{ athlete_id: 'ath-9' }] });
    expect(names()).toEqual(['Your child', 'Your child', 'Your child']);
  });

  it('is the next child\'s at once, with nothing of the last one left up while theirs is on its way', async () => {
    await open(ParentPlanPage, 'new', { plan: { 'ath-1': PLAN, 'ath-2': 'waiting' } });
    await pick('Rosa Delgado')();
    expect(names()).toHaveLength(3);
    await pick('Marcus Webb')();
    expect(names()).toEqual([]);
    expect(screen.getByRole('heading', { name: 'Blocks for Marcus Webb' })).toBeTruthy();
    expect(screen.getByText('Loading their plan...')).toBeTruthy();
    expect(screen.queryByText(/Rosa Delgado/, { selector: ':not(button)' })).toBeNull();
  });
});
