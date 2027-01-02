/**
 * @jest-environment jsdom
 */

// LEARNING BARS IN BOTH LOOKS (issue #3131): one server, two drawings, the same words, numbers, controls and requests in
// the same order. And in the new one, a switch that is closed only where the page itself says a bar is in force.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { APPROVED_LESSON_POLICY_V2 } from '@/src/server/pilot/lessonPolicyApprovedV2';

import LearningBarsPage from './page';

const mockGates: string[][] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => { mockGates.push(allowedRoles); return children; },
}));
let mockSession: object = {};
jest.mock('@/components/usePilotSession', () => ({ usePilotSession: () => mockSession }));

const TITLES = ['Pattern labels', 'Coach calibration', 'Lesson results', 'Gap readings before and after'];
const kept = (policy_kind: string, more: object = {}) => ({ policy_kind, version: 2, status: 'active', ratified_at: '2026-11-20T15:00:00.000Z', parameters: {}, ...more });
const ADMIN = { loading: false, role: 'organization_admin', authProvider: 'microsoft' };
type Answer = object[] | 'fails' | 'lost' | 'waiting';
interface Server { who?: object; lists?: Answer[]; write?: 'saved' | 'refused' | 'lost' | 'waiting' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  mockSession = server.who ?? ADMIN;
  mockGates.length = 0;
  asked = [];
  const lists = [...(server.lists ?? [[]])];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${String(input).replace(/^https?:\/\/[^/]+/, '')} ${init?.credentials} ${JSON.stringify(init?.headers ?? null)} ${String(init?.body ?? '')}`);
    const answer = (what: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => what });
    const how = init?.method === 'POST' ? server.write ?? 'saved' : lists.length > 1 ? lists.shift() : lists[0];
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({ error: 'Forbidden: role not allowed' }, 403);
    if (how === 'refused') return answer({ error: 'Only an admin of this gym can ratify a bar.' }, 403);
    if (how === 'saved') return answer({ ok: true, policy: kept((JSON.parse(String(init?.body)) as { kind: string }).kind, { version: 1 }) });
    return answer({ ok: true, policies: how });
  }) as unknown as typeof fetch;
  const { container } = render(<LearningBarsPage />);
  await settle();
  expect(mockGates.length).toBeGreaterThan(0);
  for (const roles of mockGates) expect(roles).toEqual(['admin', 'coach']);
  return container;
}
const slab = (title: string) => screen.getByRole('region', { name: title });
const press = async (title: string, button: string) => { fireEvent.click(within(slab(title)).getByRole('button', { name: button })); await settle(); };

function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  return {
    words,
    offers: [...box.querySelectorAll('a, button, summary')].map((one) => `${one.tagName}|${one.textContent}|${one.getAttribute('href')}|${(one as HTMLButtonElement).disabled}|${one.closest('section')?.querySelector('h2')?.textContent}`),
    alerts: [...box.querySelectorAll('[role="alert"]')].map((one) => `${one.closest('section')?.querySelector('h2')?.textContent} ${one.textContent}`),
    slabs: screen.getAllByRole('region').map((one) => one.getAttribute('aria-labelledby')),
    asked: [...asked],
  };
}
/** The same visit in both looks, compared after every step of it. */
async function bothWays(server: Server, steps: (() => Promise<void>)[] = []) {
  const visits: ReturnType<typeof told>[][] = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    expect(box.querySelector('main > .room') !== null).toBe(look === 'new');
    const seen = [told(box)];
    for (const step of steps) { await step(); seen.push(told(box)); }
    visits.push(seen);
  }
  expect(visits[1]).toEqual(visits[0]);
  const last = visits[1][visits[1].length - 1];
  expect(last.slabs).toHaveLength(4);
  expect(last.words.length).toBeGreaterThan(100);
  return last;
}
/** How each switch stands, in the order of the panel. */
const switches = () => TITLES.map((title) => slab(title).className.split(' ').find((one) => ['closed', 'open', 'unknown'].includes(one)));

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const SAVED_LESSON = kept('athlete_lesson', { parameters: APPROVED_LESSON_POLICY_V2 });
describe('says, offers and asks for what the old look does, and closes a switch only on a bar that is in force', () => {
  it.each([
    ['nothing in force', {}, 'P Not in force', ['open', 'open', 'open', 'open']],
    ['two in force, the lesson bar one of them', { lists: [[kept('pattern_formation'), SAVED_LESSON]] }, /^P In force: version 2, since /, ['closed', 'open', 'closed', 'open']],
    ['an old lesson bar saved, and one that was superseded', { lists: [[kept('athlete_lesson'), kept('gap_outcome_verdict', { status: 'superseded' })]] }, 'P Not in force', ['open', 'open', 'open', 'open']],
    ['the list on its way', { lists: ['waiting'] }, 'P Reading the bars…', ['unknown', 'unknown', 'unknown', 'unknown']],
    ['a list that failed', { lists: ['fails'] }, 'SPAN Forbidden: role not allowed', ['unknown', 'unknown', 'unknown', 'unknown']],
    ['a list that never came', { lists: ['lost'] }, 'SPAN Failed to fetch', ['unknown', 'unknown', 'unknown', 'unknown']],
    ['a coach reading', { who: { ...ADMIN, role: 'coach' } }, /^P Only the gym's organization admin/, ['open', 'open', 'open', 'open']],
    ['an admin on a PIN', { who: { ...ADMIN, authProvider: 'ppbf_local' } }, /^P Only the gym's organization admin/, ['open', 'open', 'open', 'open']],
    ['who is reading not known yet', { who: { loading: true, role: null } }, 'P Not in force', ['open', 'open', 'open', 'open']],
  ] as [string, Server, string | RegExp, string[]][])('with %s', async (_what, server, says, stand) => {
    const seen = await bothWays(server);
    expect(seen.words.some((one) => (typeof says === 'string' ? one === says : says.test(one)))).toBe(true);
    expect(seen.asked).toEqual(['GET /api/pilot/admin/learning-policies include null ']);
    expect(switches()).toEqual(stand);
    const closed = TITLES.filter((title) => within(slab(title)).queryByText(/^In force:/));
    expect(closed).toEqual(TITLES.filter((_, i) => stand[i] === 'closed'));
  });

  it('asks before it puts a bar in force, and sends nothing when it is called off', async () => {
    const seen = await bothWays({}, [() => press('Pattern labels', 'Put in force'), () => press('Pattern labels', 'Cancel')]);
    expect(seen.asked).toHaveLength(1);
    expect(switches()[0]).toBe('open');
  });

  it.each([
    ['saved', 'closed', 3, 0], ['refused', 'open', 2, 1], ['lost', 'open', 2, 1], ['waiting', 'open', 2, 0],
  ] as const)('with a bar put in force that is %s', async (write, stands, requests, alerts) => {
    const seen = await bothWays({ write, lists: [[], 'waiting'] }, [
      () => press('Coach calibration', 'Put in force'), () => press('Coach calibration', 'Yes, put Coach calibration in force'),
    ]);
    expect(seen.asked).toHaveLength(requests);
    expect(seen.asked[1]).toContain('POST /api/pilot/admin/learning-policies include {"content-type":"application/json"} {"kind":"observer_calibration","parameters":{');
    expect(seen.alerts).toHaveLength(alerts);
    for (const one of seen.alerts) expect(one).toMatch(/^Coach calibration /);
    expect(switches()).toEqual(['open', stands, 'open', 'open']);
  });

  it('puts the lesson bar in force as it does the others', async () => {
    const seen = await bothWays({ lists: [[], 'waiting'] }, [
      () => press('Lesson results', 'Put in force'), () => press('Lesson results', 'Yes, put Lesson results in force'),
    ]);
    expect(seen.asked[1]).toContain('{"kind":"athlete_lesson","parameters":{');
    expect(switches()).toEqual(['open', 'open', 'closed', 'open']);
  });

  it('keeps a saved bar in force when the list cannot be read again, and says nothing of the others', async () => {
    const seen = await bothWays({ lists: [[], 'fails'] }, [
      () => press('Coach calibration', 'Put in force'), () => press('Coach calibration', 'Yes, put Coach calibration in force'),
    ]);
    expect(seen.words.filter((one) => one === 'P Not in force')).toEqual([]);
    expect(switches()).toEqual(['unknown', 'closed', 'unknown', 'unknown']);
  });
});

it('brings what came of a save into sight, once', async () => {
  const into = jest.fn();
  Element.prototype.scrollIntoView = into;
  try {
    await open('new', { write: 'refused' });
    expect(into).not.toHaveBeenCalled();
    await press('Pattern labels', 'Put in force');
    await press('Pattern labels', 'Yes, put Pattern labels in force');
    expect(into.mock.contexts.map((one) => (one as HTMLElement).getAttribute('role'))).toEqual(['alert']);
    await open('new', { lists: [[], [kept('pattern_formation', { version: 1 })]] });
    into.mockClear();
    await press('Pattern labels', 'Put in force');
    await press('Pattern labels', 'Yes, put Pattern labels in force');
    expect(into.mock.contexts.map((one) => (one as HTMLElement).textContent?.slice(0, 9))).toEqual(['In force:']);
  } finally {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  }
});
