/**
 * @jest-environment jsdom
 */

// MENTAL SKILLS IN BOTH LOOKS, through the three pages: one server, two drawings, the same words, controls, notices and
// requests, in the same order, for the athlete, a guardian and a coach. What an athlete wrote is shown as they typed it,
// and the line about who can read it is there in every state.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import AthletePage from '@/app/athlete/mental-skills/page';
import CoachPage from '@/app/coach/mental-skills/page';
import ParentPage from '@/app/parent/mental-skills/page';
import { LOOK_KEY } from '@/components/look/looks';
import { VISIBILITY_LINES } from '@/src/lib/mentalSkills/content';

let gates: string[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ allowedRoles, children }: { allowedRoles: string[]; children: ReactNode }) => { gates.push(allowedRoles.join(',')); return children; },
}));

const SAVED = {
  current_cue: { entry_id: 'e-cue', cue_text: 'hands Home, chin down', cue_kind: 'instructional', logged_on: '2026-10-03' },
  imagery_sessions: [{ entry_id: 'e-1', minutes: 7, logged_on: '2026-10-03' }, { entry_id: 'e-2', minutes: 4, logged_on: '2026-10-01' }],
};
const NOTHING = { current_cue: null, imagery_sessions: [] };
const GOALS = [{ objective_id: 'o-1', domain: 'mental', objective: 'Breathe out on every exit.', status: 'active' }, { objective_id: 'o-2', domain: 'technical', objective: 'Jab first.', status: 'active' }];
const PEOPLE = [{ athlete_id: 'ath-0001', full_name: 'Avery Doe' }, { athlete_id: 'ath-0002', full_name: 'Blake Doe' }];

type How = 'fails' | 'waiting' | 'lost' | 'odd';
interface Server { people?: How | object[]; saved?: How | object; goals?: How | object[]; write?: 'saved' | 'gone' | 'refused' | 'fails' | 'lost' | 'waiting' }
let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });
const PAGES = { athlete: AthletePage, parent: ParentPage, coach: CoachPage };
type Who = keyof typeof PAGES;
const LINE: Record<Who, string> = { athlete: VISIBILITY_LINES.athlete, parent: VISIBILITY_LINES.guardian, coach: VISIBILITY_LINES.coach };

async function open(look: 'old' | 'new', who: Who, server: Server) {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  gates = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${String(init?.body ?? '')}`);
    const answer = (body: unknown, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    const by = (how: unknown, body: object, odd: object = { ok: true }) => {
      if (how === 'waiting') return new Promise(() => {});
      if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
      if (how === 'fails') return answer({}, 500);
      return answer(how === 'odd' ? odd : body);
    };
    if (url.endsWith('/auth/session')) return answer({ authenticated: false });
    if (init?.method === 'POST') {
      if (server.write === 'gone') return answer({}, 404);
      if (server.write === 'refused') return answer({ error: 'That cue is too long.' }, 400);
      return by(server.write ?? 'saved', {});
    }
    if (/athletes\/list|coach\/athletes/.test(url)) return by(server.people ?? PEOPLE, { items: server.people ?? PEOPLE }, { items: [] });
    if (url.includes('/mental-skills')) return by(server.saved ?? SAVED, (server.saved as object) ?? SAVED);
    if (url.includes('/coach/development-block-objectives')) return answer({ objectives: server.goals ?? GOALS });
    if (url.includes('/development-blocks')) return by(server.goals ?? GOALS, { blocks: [{ block_id: 'b-1', status: 'active', objectives: server.goals ?? GOALS }] });
    throw new Error(`unexpected ${url}`);
  }) as unknown as typeof fetch;
  const Page = PAGES[who];
  const { container } = render(<Page />);
  await settle();
  return container;
}
const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const pick = async (who: Who, nth = 0) => {
  if (who === 'parent') await press(PEOPLE[nth].full_name);
  if (who === 'coach') { fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: PEOPLE[nth].athlete_id } }); await settle(); }
};

/** Every word with the kind of part it stands in, every control with its name and state, every notice, part and request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [
    one.tagName, one.id, one.getAttribute('type'), one.getAttribute('aria-label') ?? (one as HTMLInputElement).labels?.[0]?.textContent ?? one.textContent, one.getAttribute('href'), one.getAttribute('aria-pressed'),
    one.getAttribute('maxlength'), one.getAttribute('min'), one.getAttribute('max'), (one as HTMLInputElement).value, (one as HTMLInputElement).checked, (one as HTMLInputElement).disabled,
  ].join('|'));
  const notices = [...box.querySelectorAll('[role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const parts = [...box.querySelectorAll('section, header, fieldset, ul, ol, [role="group"]')].map((one) => `${one.tagName} ${one.getAttribute('aria-label')} ${box.ownerDocument.getElementById(one.getAttribute('aria-labelledby') ?? '')?.textContent}`);
  return { words, offers, notices, parts, gates: [...new Set(gates)], asked: [...asked] };
}
async function bothWays(who: Who, server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, who, server);
    expect(box.querySelector('.top') !== null).toBe(look === 'new');
    await then();
    // Who can read it, word for word and in plain sight, whatever else happened.
    expect(box.querySelector('header')?.textContent).toContain(LINE[who]);
    seen.push(told(box));
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}
const EVERYBODY: Who[] = ['athlete', 'parent', 'coach'];

beforeEach(() => { window.confirm = jest.fn(() => true); });
afterEach(() => { cleanup(); window.localStorage.clear(); window.sessionStorage.clear(); });

describe('says, offers and asks for what the old look does', () => {
  it.each(EVERYBODY)('for the %s: saved, nothing yet, on its way, failed, lost and not a list', async (who) => {
    const go = () => pick(who);
    const full = await bothWays(who, {}, go);
    expect(full.words).toEqual(expect.arrayContaining(['P hands Home, chin down', 'LI Breathe out on every exit.']));
    expect(full.words).not.toContain('LI Jab first.');
    expect((await bothWays(who, { saved: NOTHING, goals: [] }, go)).words).toEqual(expect.arrayContaining(['P No cue chosen yet.', 'P No imagery sessions logged yet.']));
    expect((await bothWays(who, { saved: 'waiting', goals: 'waiting' }, go)).words.filter((one) => one === 'P Loading…')).toHaveLength(2);
    for (const how of ['fails', 'lost', 'odd'] as const) {
      const seen = await bothWays(who, { saved: how, goals: how === 'odd' ? 'fails' : how }, go);
      expect(seen.notices).toEqual(expect.arrayContaining(['alert The goals could not be read right now. Ask your coach.', 'alert This could not be read right now. Ask your coach.']));
      expect(seen.words.filter((one) => /No cue chosen|No imagery sessions|No mental goals/.test(one))).toEqual([]);
    }
  });

  it('for a guardian and a coach: nobody picked, no list yet, no list and an empty one', async () => {
    for (const people of [PEOPLE, 'waiting', 'fails', 'lost', []] as const) {
      for (const who of ['parent', 'coach'] as const) {
        const seen = await bothWays(who, { people: people as How | object[] });
        expect(seen.asked.filter((one) => /mental-skills|development/.test(one))).toEqual([]);
        expect(seen.words.some((one) => /No child is linked|No athletes to show/.test(one))).toBe(Array.isArray(people) && people.length === 0);
      }
    }
  });

  it('for a guardian and a coach: one after another, each asked for by name, and nothing to change', async () => {
    for (const who of ['parent', 'coach'] as const) {
      const seen = await bothWays(who, {}, async () => { await pick(who); await pick(who, 1); });
      expect(seen.parts).toContain('SECTION Mental skills for Blake Doe undefined');
      expect(seen.asked.filter((one) => one.includes('/mental-skills'))).toHaveLength(2);
      expect(seen.asked.every((one) => one.startsWith('GET') || one.includes('/auth/session'))).toBe(true);
      expect(seen.offers.filter((one) => /Remove|Save|Log session/.test(one))).toEqual([]);
    }
  });

  it.each([
    ['saved', 'status Cue saved.'],
    ['refused', 'status That cue is too long.'],
    ['fails', 'status That did not save. Try again.'],
    ['lost', 'status That did not save. Try again.'],
    ['waiting', 'status '],
  ] as const)('for the athlete: a cue that is %s', async (write, says) => {
    const seen = await bothWays('athlete', { write }, async () => {
      fireEvent.change(screen.getByLabelText('Your cue, in your own words'), { target: { value: 'hands home' } });
      fireEvent.click(screen.getByLabelText('Technique (instructional)'));
      await press('Save cue');
      await press('Save cue');
    });
    expect(seen.asked.filter((one) => one.startsWith('POST /api/pilot/athlete')).at(0)).toBe('POST /api/pilot/athlete/mental-skills {"kind":"self_talk_cue","cue_text":"hands home","cue_kind":"instructional"}');
    if (write === 'saved') expect(seen.notices).toEqual(['status Write a cue and pick which kind it is.']);
    else expect(seen.notices).toEqual([says]);
  });

  it.each([['5', 'status Session logged.'], ['0', 'status Minutes must be a whole number from 1 to 60.'], ['', 'status Minutes must be a whole number from 1 to 60.']])('for the athlete: a session of "%s" minutes', async (value, says) => {
    const seen = await bothWays('athlete', {}, async () => { fireEvent.change(screen.getByLabelText('Minutes'), { target: { value } }); await press('Log session'); });
    expect(seen.notices).toEqual([says]);
  });

  it('for the athlete: a cue and a session taken off, asked first, and one that is already gone', async () => {
    const seen = await bothWays('athlete', {}, async () => { await press('Remove this cue'); await press('Remove the 4 min session from Oct 1'); });
    expect(seen.asked.filter((one) => one.includes('"remove"'))).toEqual(['e-cue', 'e-2'].map((id) => `POST /api/pilot/athlete/mental-skills {"action":"remove","entry_id":"${id}"}`));
    expect(seen.notices).toEqual(['status Entry removed.']);
    expect(window.confirm).toHaveBeenCalledTimes(4);
    expect((await bothWays('athlete', { write: 'gone' }, () => press('Remove this cue'))).notices).toEqual(['status That entry is already gone.']);
    window.confirm = jest.fn(() => false);
    expect((await bothWays('athlete', {}, () => press('Remove this cue'))).asked.filter((one) => one.includes('"remove"'))).toEqual([]);
  });

  it('stands behind the same doors', async () => {
    for (const [who, roles] of [['athlete', 'athlete'], ['parent', 'parent'], ['coach', 'coach,admin']] as const) expect((await bothWays(who, {})).gates).toEqual([roles]);
  });
});

it('writes over the glass whose it is, and only once somebody is picked', async () => {
  for (const who of ['parent', 'coach'] as const) {
    const box = await open('new', who, {});
    expect(box.querySelector('.mirror')).toBeNull();
    await pick(who, 1);
    expect(box.querySelector('.mirror.named')?.getAttribute('aria-label')).toBe('Mental skills for Blake Doe');
    await pick(who, 0);
    expect(box.querySelector('.mirror.named')?.getAttribute('aria-label')).toBe('Mental skills for Avery Doe');
  }
});
