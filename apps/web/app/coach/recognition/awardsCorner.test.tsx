/**
 * @jest-environment jsdom
 */

// GOOD WORK IN BOTH LOOKS (issue #3131): the awards corner is the same page, with the real panels on it, in other
// clothes. What each panel does is its own suite's.

import fs from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CoachRecognitionPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => <>{children}</> }));
jest.mock('@/components/useGymSound', () => ({
  __esModule: true,
  default: () => ({ enabled: false, ready: false, status: 'off', play: () => false, setEnabled: async () => false }),
}));

type Look = 'old' | 'new';
const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const KIDS = [{ athlete_id: 'a1', full_name: 'Ace Example' }, { athlete_id: 'a2', full_name: LONG }];
const said = (id: string, kind: string, created_at: string) => ({ recognition_id: id, athlete_id: 'a2', coach_display_name: 'Coach Example', kind, note: 'Swept the ring', created_at });
type Server = { roster?: 'fails' | 'none'; reads?: 'fail'; sends?: 'fail' };
let sent: string[] = [];

const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); });
async function open(look: Look, server: Server = {}) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look);
  sent = [];
  global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const answer = (body: object, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
    if (init?.method && init.method !== 'GET') {
      sent.push(`${init.method} ${url} ${String(init.body ?? '').replace(/"recognition_id":"[^"]+"/, 'its own id')}`);
      return answer({ ok: true, recognition: {} }, server.sends !== 'fail');
    }
    if (url.includes('/athletes/list')) return answer({ items: server.roster === 'none' ? [] : KIDS }, server.roster !== 'fails');
    if (server.reads === 'fail') return answer({}, false);
    if (url.includes('/achievements/recognition')) return answer({ ok: true, items: [said('r2', 'helped_someone', '2026-12-28T16:00:00Z'), said('r1', 'helped_someone', '2026-12-21T16:00:00Z')], next: null });
    if (url.includes('/achievements/mentorships')) return answer({ ok: true, items: [{ mentorship_id: 'm1', mentor_athlete_id: 'a2', mentee_athlete_id: 'a1', mentor_name: LONG, mentee_name: 'Ace Example', started_on: '2026-12-01', ended_on: null }] });
    return answer({ ok: true, items: [] });
  }) as unknown as typeof fetch;
  render(<CoachRecognitionPage />);
  await settle();
  return screen.getByRole('main');
}
const pick = async (id: string, value: string) => {
  fireEvent.change(document.getElementById(id) as HTMLElement, { target: { value } });
  await settle();
};
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
};
/** Every word, and every control with whether it can be pressed, in order. */
const page = (main: HTMLElement) => ({
  words: main.textContent,
  controls: [...main.querySelectorAll('a, button, input, select, textarea')].map((one) => `${one.tagName} ${one.id} ${one.textContent} ${(one as HTMLButtonElement).disabled ?? ''} ${one.getAttribute('aria-pressed') ?? ''}`),
});
const everythingOpen = async () => {
  await press(LONG);
  for (const id of ['sent-recognition-athlete', 'milestone-athlete', 'independent-athlete', 'mentor-select']) await pick(id, 'a2');
};

const realFetch = global.fetch;
afterEach(() => { window.localStorage.clear(); global.fetch = realFetch; });

it.each<[string, Server, () => Promise<void>, string]>([
  ['as it opens', {}, async () => {}, 'Caught someone being good'],
  ['with an athlete picked in every panel', {}, everythingOpen, 'Already paired'],
  ['a good word sent', {}, async () => { await press(LONG); await press('Helped someone'); }, `Sent to ${LONG}`],
  ['a good word that did not go', { sends: 'fail' }, async () => { await press(LONG); await press('Helped someone'); }, LONG],
  ['no roster', { roster: 'fails' }, async () => {}, 'The athlete list could not be read'],
  ['nobody on the roster', { roster: 'none' }, async () => {}, 'No athletes on your roster.'],
  ['reads that fail', { reads: 'fail' }, everythingOpen, 'This is not a statement that nothing was sent.'],
])('%s: the same words, controls and requests in both looks', async (_what, server, doing, words) => {
  const old = await open('old', server);
  expect(old.querySelector('.max-w-5xl')).not.toBeNull();
  await doing();
  const before = { ...page(old), sent };
  expect(before.words).toContain(words);
  const drawn = await open('new', server);
  expect(drawn.querySelector('.max-w-5xl')).toBeNull();
  await doing();
  expect({ ...page(drawn), sent }).toEqual(before);
  expect(drawn.getAttribute('data-surface')).toBe('kiosk');
  // Without it the sheet loses to the house look's paper, and the frame and the ribbons are gone.
  expect(drawn.firstElementChild?.id).toBeTruthy();
});

// The sheet finds each panel by the name it carries, so a renamed panel would lose its card and say nothing.
it('every panel the sheet dresses is on the page', async () => {
  const main = await open('new');
  const sheet = fs.readFileSync(path.join(__dirname, 'AwardsCorner.module.css'), 'utf8');
  const dressed = [...new Set([...sheet.matchAll(/\[aria-label(?:ledby)?='[^']+'\]/g)].map(([one]) => one))];
  expect(dressed).toHaveLength(5);
  for (const panel of dressed) expect(main.querySelectorAll(`section${panel}`)).toHaveLength(1);
  expect(main.querySelectorAll('section')).toHaveLength(5);
});
