/**
 * @jest-environment jsdom
 */

// THE THREE LOCKERS IN BOTH LOOKS, through the pages themselves: one server, two drawings, the same words, controls,
// notices and requests, in the same order, for the athlete, a guardian and a coach. The new one hangs what was earned
// in a changing-room stall, and says out loud which of it is out and which is in the bag.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import AthleteLocker from '@/app/athlete/locker/page';
import CoachLocker from '@/app/coach/locker/page';
import ParentLocker from '@/app/parent/locker/page';
import { LOOK_KEY } from '@/components/look/looks';

let gates: string[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { gates.push(allowedRoles.join(',')); return children; },
}));

const said = (n: number, more: object = {}) => ({ recognition_id: `r-${n}`, coach_display_name: 'Coach J.', kind: 'good_partner', note: `Note ${n}`, created_at: '2026-11-22T18:00:00.000Z', ...more });
const FULL = {
  ok: true,
  session_seals: [{ sessions: 13, earned_on: '2026-11-20', out: true }, { sessions: 5, earned_on: '2026-10-02', out: false }],
  milestones: [{ milestone_key: 'conditioning.plank_one_minute', awarded_by_role: 'coach', coach_display_name: 'Coach J.', note: 'Held it.', awarded_at: '2026-11-21T18:00:00.000Z', out: true }],
  recognitions: [said(1, { out: true }), said(2, { out: false })],
  recognitions_capped: true,
  recognitions_next: { created_at: '2026-11-22 18:00:00.000123+00', recognition_id: 'r-2' },
  goals_reached: [{ goal_id: 'g-1', title: 'Skip rope for five minutes', reached_at: '2026-11-25T18:00:00.000Z', why_it_matters: 'My legs.', out: true }],
  one_percent_club: [{ nomination_id: 'n-1', source: 'coach_nomination', milestone_key: null, decided_at: '2026-12-01T18:00:00.000Z', out: false }],
  finish: 'hide',
  finishes_unlocked: ['plank', 'canvas', 'hide'],
  finish_waiting: true,
  pinned_goal: { goal_id: 'g-2', title: 'Run a mile without stopping', reached: false },
};
const NOTHING = { ...FULL, session_seals: [], milestones: [], recognitions: [], recognitions_next: null, goals_reached: [], one_percent_club: [], finish_waiting: false, pinned_goal: null };
const PEOPLE = [{ athlete_id: 'ath-b', full_name: 'Blake Doe' }, { athlete_id: 'ath-a', full_name: 'Avery Doe' }];

type How = 'fails' | 'waiting' | 'lost' | 'odd';
interface Server { people?: How | unknown[]; earned?: How | object; goals?: How | unknown[]; older?: number; write?: 'refused' | 'saved' }
let asked: string[] = [];
let taped: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
const PAGES = { athlete: AthleteLocker, parent: ParentLocker, coach: CoachLocker };
type Who = keyof typeof PAGES;

async function open(look: 'old' | 'new', who: Who, server: Server) {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  gates = [];
  taped = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const answer = (body: unknown, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    // The one read the new look adds, for the tape in the athlete's own Locker. The old look has neither.
    if (url.endsWith('/good-nights')) { taped.push(look); return answer({ days: [] }); }
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const by = (how: How | object, body: object) => {
      if (how === 'waiting') return new Promise(() => {});
      if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (how === 'fails') return answer({}, 500);
      return answer(how === 'odd' ? { ok: true } : body);
    };
    if (url.endsWith('/auth/session')) return answer({ authenticated: true, athlete_id: 'ath-a' });
    if (url.includes('/athletes/list')) return by(server.people ?? PEOPLE, { items: server.people ?? PEOPLE });
    if (url.includes('/earned/athlete')) return by(server.earned ?? FULL, { ...FULL, ...(server.earned as object), athlete_id: url.split('=')[1] });
    if (url.includes('/goals/personal')) return by(server.goals ?? [], { items: server.goals ?? [{ goal_id: 'g-2', title: 'Run a mile without stopping', reached_at: null }] });
    if (url.includes('/achievements/recognition')) return answer({ ok: true, items: [said(3), said(4)], next: null }, server.older ?? 200);
    if (url.endsWith('/earned/choices')) return answer({}, server.write === 'refused' ? 500 : 200);
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
  const Page = PAGES[who];
  const { container } = render(<Page />);
  await settle();
  return container;
}
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const pick = async (who: Who, id = 'ath-a') => {
  if (who === 'parent') await press(id === 'ath-a' ? 'Avery Doe' : 'Blake Doe');
  if (who === 'coach') { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: id } }); await settle(); }
};
const flip = async (nth: number) => { fireEvent.click(screen.getAllByRole('switch')[nth]); await settle(); };

/** Every word with the kind of part it stands in, every control with its name and state, every notice, every request. */
function told(box: HTMLElement) {
  const ids = new Map<string, number>();
  const plain = (id: string | null) => id?.split(' ').map((one) => { if (!ids.has(one)) ids.set(one, ids.size); return box.ownerDocument.getElementById(one)?.textContent ?? `none ${ids.get(one)}`; }).join(' ');
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.getAttribute('type'), one.getAttribute('role'), plain(one.getAttribute('aria-labelledby')), plain(one.getAttribute('aria-describedby')), (one as HTMLInputElement).labels?.[0]?.textContent ?? one.textContent,
    one.getAttribute('href'), one.getAttribute('aria-pressed'), (one as HTMLInputElement).value, (one as HTMLInputElement).checked, (one as HTMLInputElement).disabled,
  ].join('|'));
  const notices = [...box.querySelectorAll('[role="alert"], [role="status"], [aria-live]')].map((one) => `${one.getAttribute('role')} ${one.getAttribute('aria-live')} ${one.textContent}`);
  const parts = [...box.querySelectorAll('section, header, fieldset, ul, [role="group"]')].map((one) => `${one.tagName} ${one.getAttribute('role')} ${plain(one.getAttribute('aria-labelledby'))} ${plain(one.getAttribute('aria-describedby'))}`);
  return { words, offers, notices, parts, gates: [...new Set(gates)], asked: [...asked] };
}
async function bothWays(who: Who, server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, who, server);
    expect(box.querySelector('.page') !== null).toBe(look === 'new');
    await then();
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  expect(taped).toEqual(who === 'athlete' ? ['new'] : []);
  return seen[1];
}
const EVERYBODY: Who[] = ['athlete', 'parent', 'coach'];

afterEach(() => { cleanup(); window.localStorage.clear(); window.sessionStorage.clear(); });

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['athlete', 'P Working toward: Run a mile without stopping', 'P This page could not be read right now. Nothing you earned has gone anywhere.', 'P Reading what you have earned…', 'P Nothing here yet. What you earn in this gym shows up here.'],
    ['parent', 'H2 What the coaches have said', 'P This could not be read right now. This is not a statement that nothing has been earned.', 'P Reading what they have earned…', 'P Nothing here yet.'],
    ['coach', 'H2 What the coaches have said', 'P This could not be read right now. This is not a statement that nothing has been earned.', 'P Reading what they have earned…', 'P Nothing here yet.'],
  ] as const)('for the %s: earned, nothing yet, on its way, failed and lost', async (who, full, failed, waiting, nothing) => {
    const go = () => pick(who);
    expect((await bothWays(who, {}, go)).words).toContain(full);
    expect((await bothWays(who, { earned: NOTHING }, go)).words).toContain(nothing);
    for (const [earned, says] of [['waiting', waiting], ['fails', failed], ['lost', failed], ['odd', failed]] as const) {
      const seen = await bothWays(who, { earned }, go);
      expect(seen.words).toContain(says);
      expect(seen.words).not.toContain(nothing);
    }
  });

  it.each(EVERYBODY)('for the %s: a read that failed is tried again', async (who) => {
    const seen = await bothWays(who, { earned: 'fails' }, async () => { await pick(who); await press('Try again'); });
    expect(seen.asked.filter((one) => one.includes('/earned/athlete'))).toEqual(Array(2).fill('GET /api/pilot/earned/athlete?athlete_id=ath-a '));
  });

  it.each(EVERYBODY)('for the %s: older words from the coaches, read and refused', async (who) => {
    const more = async () => { await pick(who); await press('Show older'); };
    expect((await bothWays(who, {}, more)).notices).toContain('status null Older ones are shown.');
    expect((await bothWays(who, { older: 500 }, more)).words).toContain('P Older ones could not be read just now.');
    expect((await bothWays(who, { older: 403 }, more)).words).not.toContain('H2 1% Club');
  });

  it('for a guardian and a coach: nobody picked, no list yet, no list, an empty one, and one that is not a list', async () => {
    for (const people of [PEOPLE, 'waiting', 'fails', 'lost', 'odd', []] as const) {
      for (const who of ['parent', 'coach'] as const) {
        const seen = await bothWays(who, { people: people as How | unknown[] });
        expect(seen.asked.filter((one) => /athletes|earned/.test(one))).toEqual(['GET /api/pilot/athletes/list ']);
        const none = who === 'parent' ? /^P No child is linked/ : /^P No athletes on your roster/;
        expect(seen.words.some((one) => none.test(one))).toBe(Array.isArray(people) && people.length === 0);
      }
    }
  });

  it('for a guardian: an only child opens by itself, and one picked after another is named', async () => {
    expect((await bothWays('parent', { people: [PEOPLE[0]] })).words).toEqual(expect.arrayContaining(['H2 For ', 'H2 Blake Doe']));
    const seen = await bothWays('parent', {}, async () => { await pick('parent'); await pick('parent', 'ath-b'); });
    expect(seen.words).toContain('H2 Blake Doe');
    expect(seen.words).not.toContain('H2 Avery Doe');
  });

  it.each([['saved', 'status null Saved'], ['refused', 'alert null Could not save what is out on your Locker, so it is back to what was saved.']] as const)('for the athlete: a switch that is %s', async (write, says) => {
    const seen = await bothWays('athlete', { write }, () => flip(1));
    expect(seen.notices).toContain(says);
    expect(seen.asked.at(-1)).toBe('PATCH /api/pilot/earned/choices {"item":{"kind":"recognition","key":"r-2","out":true}}');
  });

  it('for the athlete: the finish, the pin, and goals that are not there or not read', async () => {
    const seen = await bothWays('athlete', {}, async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Canvas' })); await settle();
      fireEvent.change(screen.getByLabelText('Pinned goal'), { target: { value: '' } }); await settle();
    });
    expect(seen.asked.slice(-2)).toEqual(['PATCH /api/pilot/earned/choices {"finish":"canvas"}', 'PATCH /api/pilot/earned/choices {"pinned_goal_id":null}']);
    expect(seen.words).toContain('P Locker finish: Canvas');
    expect((await bothWays('athlete', { earned: NOTHING, goals: [] })).words).toContain('P No goal in your own words to pin yet.');
    expect((await bothWays('athlete', { earned: NOTHING, goals: 'fails' })).words).not.toContain('P No goal in your own words to pin yet.');
  });

  it('stands behind the same door, one for each', async () => {
    for (const [who, role] of [['athlete', 'athlete'], ['parent', 'parent'], ['coach', 'coach']] as const) expect((await bothWays(who, {})).gates).toEqual([role]);
  });
});

describe('the stall', () => {
  const things = () => within(document.querySelector('.stall') as HTMLElement).getAllByRole('listitem');

  it.each(EVERYBODY)('hangs what is out on its tag and the rest in a kit bag, and says which, for the %s', async (who) => {
    await open('new', who, {});
    await pick(who);
    expect(things()).toHaveLength(7);
    for (const thing of things()) {
      const bagged = thing.className.includes('bagged');
      expect(thing.className.includes('out')).toBe(!bagged);
      expect(within(thing).getByText(bagged ? 'In the bag' : 'Out')).toBeTruthy();
    }
    // An older one takes no choice, so it is drawn as neither.
    await press('Show older');
    const older = things().filter((one) => one.className.includes('older'));
    expect(older).toHaveLength(2);
    for (const one of older) expect(one.textContent).not.toMatch(/Out|In the bag/);
  });

  it('is lined with the finish the athlete has, and again when they change it', async () => {
    await open('new', 'athlete', {});
    expect(document.querySelector('.stall')?.className).toBe('stall hide');
    fireEvent.click(screen.getByRole('radio', { name: 'Plank' }));
    expect(document.querySelector('.stall')?.className).toBe('stall plank');
    await flip(0);
    expect(things()[0].className).toContain('bagged');
  });

  it('gives only the athlete anything to change', async () => {
    for (const who of ['parent', 'coach'] as const) {
      await open('new', who, {});
      await pick(who);
      for (const role of ['switch', 'radio']) expect(screen.queryAllByRole(role)).toEqual([]);
    }
  });
});
