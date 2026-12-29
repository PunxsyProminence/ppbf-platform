/**
 * @jest-environment jsdom
 */

// TODAY'S FLOOR IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices and requests, in the same order. The new one is a magnet board; who stands in which group is read off it here.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import FloorGroupsPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const PLANS = [
  { plan_id: 'p-1', plan_on: '2026-08-16', title: 'Tuesday night', rotation_minutes: 6, notes: '' },
  { plan_id: 'p-2', plan_on: '2026-08-18', title: '', rotation_minutes: null, notes: '' },
];
const person = (n: number, athlete_name: string) => ({ athlete_id: `ath-${n}`, athlete_name });
const CIRCUIT = [
  { group_id: 'g-bags', group_name: 'Group A', station_name: 'Bags', focus: 'Jab, then step', rotation_order: 1, members: [person(1, 'Jordan P.'), person(3, 'Robin T.')] },
  { group_id: 'g-pads', group_name: 'Group B', station_name: 'Pads', focus: '', rotation_order: 2, members: [] },
];
const SMALL = [{ group_id: 'g-1', group_name: 'Beginners', station_name: null, focus: '', rotation_order: null, members: [person(2, 'Casey S.')] }];
const MOVED = [{ ...CIRCUIT[0], members: [person(1, 'Jordan P.')] }, { ...CIRCUIT[1], members: [person(3, 'Robin T.')] }];
const PEOPLE = [{ athlete_id: 'ath-1', full_name: 'Jordan P.' }, { athlete_id: 'ath-2', full_name: 'Casey S.' }, { athlete_id: 'ath-3', full_name: 'Robin T.' }];

type How = 'fails' | 'lost' | 'waiting';
interface Server { plans?: unknown[] | How; groups?: unknown[] | How; people?: unknown[] | How; write?: unknown[] | 'refused' | How }
let server: Server = {};
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', first: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  server = { ...first };
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const [how, name] = init?.method === 'POST' ? [server.write ?? MOVED, 'groups'] as const
      : url.includes('/athletes/list') ? [server.people ?? PEOPLE, 'items'] as const
        : url.includes('plan_id=') ? [server.groups ?? CIRCUIT, 'groups'] as const : [server.plans ?? PLANS, 'plans'] as const;
    if (how === 'waiting') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    if (how === 'fails') return answer({}, 500);
    if (how === 'refused') return answer({ error: 'That athlete is on a hold.' }, 403);
    return answer({ [name]: how, item: { plan_id: 'p-2' } });
  }) as unknown as typeof fetch;
  const { container } = render(<FloorGroupsPage />);
  await settle();
  return container;
}
const type = async (label: string, value: string) => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); await settle(); };
const press = async (name: string, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const pick = () => type('Floor plan', 'p-1');

/** Every word with the kind of part it stands in, every control as it stands, every notice, and every group with who is in it. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select')].map((one) => [
    one.tagName, one.id, one.textContent, one.getAttribute('href'), one.getAttribute('type'), one.getAttribute('inputmode'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const notices = [...box.querySelectorAll('.alert, .badge, .working, [role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const groups = [...box.querySelectorAll('li ul')].map((list) => `${list.previousElementSibling?.textContent}: ${[...list.children].map((one) => one.textContent).join(', ')}`);
  return { words, offers, notices, groups, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked] };
}
async function bothWays(first: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, first);
    expect(box.querySelectorAll('.steel')).toHaveLength(look === 'new' ? 1 : 0);
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gate).toBe('coach,admin');
  return seen[1];
}
const sent = (seen: { asked: string[] }) => seen.asked.filter((one) => one.startsWith('POST')).map((one) => JSON.parse(one.slice(one.indexOf('{'))) as object);

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['before a day is picked', {}, () => {}, 'OPTION Select a day…'],
    ['the plans on their way', { plans: 'waiting' }, () => {}, 'SPAN Loading floor plans...'],
    ['plans that failed', { plans: 'fails' }, () => {}, 'P Unable to load floor plans.'],
    ['plans that never came', { plans: 'lost' }, () => {}, 'P Failed to fetch'],
    ['a circuit day', {}, pick, 'P Circuit day (stations set)'],
    ['a small-group day', { groups: SMALL }, pick, 'SPAN small group'],
    ['a day with no groups', { groups: [] }, pick, 'P No groups yet — add one with a station for a circuit, or without for small groups.'],
    ['groups that failed', { groups: 'fails' }, pick, 'P The groups for this day could not be read, so this page cannot show who is where. Pick the day again to retry.'],
    ['groups that never came', { groups: 'lost' }, pick, 'P The groups for this day could not be read, so this page cannot show who is where. Pick the day again to retry.'],
    ['an athlete list that failed', { people: 'fails' }, pick, 'P The athlete list could not be read.'],
  ] as [string, Server, () => Promise<void>, string][])('with %s', async (_what, first, then, says) => {
    expect((await bothWays(first, then)).words).toContain(says);
  });

  it('with groups that could not be read: no "No groups yet", nowhere to add one, nobody shown as placed', async () => {
    const seen = await bothWays({ groups: 'fails' }, pick);
    expect(seen.words.filter((one) => /^(P No groups yet|LI Nobody placed|SPAN small group)/.test(one))).toEqual([]);
    expect(seen.offers.join()).not.toMatch(/Add group|Place here|remove/);
    expect(seen.notices.some((one) => one.startsWith('alert The groups for this day could not be read'))).toBe(true);
  });

  it('with the groups still on their way', async () => {
    const seen = await bothWays({ groups: 'waiting' }, pick);
    expect(seen.groups).toEqual([]);
  });

  it('with the athlete list read again', async () => {
    const seen = await bothWays({ people: 'fails' }, async () => { await pick(); server.people = PEOPLE; await press('Try again'); });
    expect(seen.asked.filter((one) => one.includes('/athletes/list'))).toHaveLength(2);
    expect(seen.words.join()).not.toContain('could not be read');
  });

  it('with an athlete who is moved to another group, by the list and a button alone', async () => {
    const seen = await bothWays({}, async () => { await pick(); await type('Athlete to place', 'ath-3'); await press('Place here', 1); });
    expect(sent(seen)).toEqual([{ action: 'place', plan_id: 'p-1', group_id: 'g-pads', athlete_id: 'ath-3' }]);
    expect(seen.groups).toEqual(['Group A◉1. BagsJab, then stepPlace here: Jordan P.remove', 'Group B◉2. PadsPlace here: Robin T.remove']);
  });

  it('with an athlete taken off', async () => {
    const seen = await bothWays({ write: [{ ...CIRCUIT[0], members: [person(1, 'Jordan P.')] }, CIRCUIT[1]] }, async () => { await pick(); await press('remove', 1); });
    expect(sent(seen)).toEqual([{ action: 'remove', plan_id: 'p-1', group_id: 'g-bags', athlete_id: 'ath-3' }]);
    expect(seen.groups[1]).toContain('Nobody placed yet.');
  });

  it.each([
    ['refused', 'alert ▲AttentionThat athlete is on a hold.'],
    ['fails', 'alert ▲AttentionUnable to remove the athlete. (500)'],
    ['lost', 'alert ▲AttentionFailed to fetch'],
  ] as const)('with an athlete who could not be taken off (%s): the reason, and the groups read again', async (write, says) => {
    const seen = await bothWays({ write }, async () => { await pick(); await press('remove'); });
    expect(seen.notices).toContain(says);
    expect(seen.asked.filter((one) => one.includes('plan_id='))).toHaveLength(2);
    expect(seen.groups[0]).toContain('Jordan P.');
  });

  it('with a placement on its way: everything that writes is held', async () => {
    const seen = await bothWays({ write: 'waiting' }, async () => { await pick(); await type('Athlete to place', 'ath-2'); await press('Place here'); await press('Place here', 1); });
    expect(sent(seen)).toHaveLength(1);
    expect(seen.offers.filter((one) => /\|(Place here|remove|Add group|Starting…)\|/.test(one)).every((one) => one.endsWith('|true'))).toBe(true);
  });

  it('with a group added, and one with no name', async () => {
    const seen = await bothWays({}, async () => {
      await pick();
      await press('Add group');
      expect(screen.getByRole('alert').textContent).toContain('A group needs a name.');
      await type('Group name', 'Group C');
      await type('Station (leave blank for a small group)', 'Rope');
      await type('Focus (optional)', 'light feet');
      await press('Add group');
    });
    expect(sent(seen)).toEqual([{ action: 'add_group', plan_id: 'p-1', group_name: 'Group C', station_name: 'Rope', focus: 'light feet', rotation_order: 3 }]);
  });

  it('with a day started, and minutes that are not a number', async () => {
    const seen = await bothWays({}, async () => {
      await type('Day', '2026-08-18');
      await type('Rotation minutes (circuits only)', 'six');
      await press('Start plan');
      expect(screen.getByRole('alert').textContent).toContain('Rotation minutes must be a whole number, or left blank.');
      await type('Rotation minutes (circuits only)', '6');
      await press('Start plan');
    });
    expect(sent(seen)).toEqual([{ action: 'create_plan', plan_on: '2026-08-18', title: '', rotation_minutes: 6 }]);
    expect(seen.offers.find((one) => one.startsWith('SELECT|plan-picker'))).toContain('|p-2|');
  });
});

describe('the board', () => {
  it('has a lane for each group and a tag for each athlete in it, and says so where nobody stands', async () => {
    const box = await open('new', {});
    await pick();
    const lanes = [...box.querySelectorAll<HTMLElement>('.lane')];
    expect(lanes.map((lane) => [lane.querySelector('.strip')?.textContent, [...lane.querySelectorAll('.nameplate')].map((plate) => plate.firstChild?.textContent)])).toEqual([
      ['Group A', ['Jordan P.', 'Robin T.']], ['Group B', []],
    ]);
    expect(within(lanes[1]).getByText('Nobody placed yet.')).toBeTruthy();
    expect(box.querySelectorAll('[draggable]')).toHaveLength(0);
  });
});
