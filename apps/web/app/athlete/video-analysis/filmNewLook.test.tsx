/**
 * @jest-environment jsdom
 */

// MY FILM IN BOTH LOOKS, through the page itself (issue #3131). The new look is a drawing: the same reads, words,
// refusals and presses. So the page is taken through the same steps in both, from one server, and compared after each.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import AthleteVideoAnalysisPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, roleLabel, routeLabel, allowedRoles }: { children: ReactNode; roleLabel: string; routeLabel: string; allowedRoles: string[] }) => (
    <main data-gate={[roleLabel, routeLabel, ...allowedRoles].join()}>{children}</main>
  ),
}));

const LONG = 'Wilhelmina_Josephine_Featherstonehaugh-Nakamura-Vanderwoude.mp4';
const round = (id: string, day: string, over: object = {}) => ({
  video_session_id: id, title: `Round ${id}`, file_name: `${id}.mp4`, file_size_bytes: 24_000_000, status: 'ready', created_at: `2026-12-${day}T15:00:00.000Z`, ...over,
});
const FIRST = [round('noted', '22'), round('bare', '21', { file_name: LONG }), round('refused', '20'), round('gone', '19')];
const SEEN = Array.from({ length: 7 }, (_, i) => ({
  id: `o${i}`, source: 'film_study', label: `Seen ${i}.`, entity_type: null, entity_id: null, review_state: 'approved', created_at: '2026-12-20T00:00:00Z', video_session_id: i === 0 ? 'noted' : null,
}));
const NOTES = [{ text: 'Step with the jab.\nHands home.', coach_name: 'Coach Dee', noted_at: '2026-12-22T15:00:00Z' }];
const REFUSED = "Blocked: 1 of this athlete's guardians has withdrawn media consent.";

type Server = 'full' | 'empty' | 'fails' | 'waiting';
let asked: string[] = [];
const originalFetch = global.fetch;
const settle = () => act(async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'everybody', server: Server) {
  cleanup();
  window.localStorage.clear();
  if (look === 'old') window.localStorage.setItem(LOOK_KEY, 'old');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input);
    asked.push(`${init?.method ?? 'GET'} ${url} ${init?.credentials} ${String(init?.body ?? '')}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (server === 'waiting') return new Promise(() => {});
    if (server === 'fails') return answer({}, 500);
    if (url.includes('observation-projection')) return answer({ items: server === 'empty' ? [] : SEEN });
    if (url.includes('/video/list?')) return answer({ items: [round('older', '10')], has_more: false, next_cursor: null });
    if (url.includes('/video/list')) return answer(server === 'empty' ? { items: [], has_more: false, next_cursor: null } : { items: FIRST, has_more: true, next_cursor: { before_at: '2026-12-19T15:00:00.000Z', before_id: 'gone' } });
    if (url.endsWith('/refused')) return answer({ error: REFUSED }, 409);
    if (url.endsWith('/gone')) return answer({ error: 'Not found' }, 404);
    const id = url.split('/').at(-1);
    return answer({ stream_url: `https://film.example/${id}`, title: `Round ${id}`, coach_notes: id === 'noted' ? NOTES : [] });
  }) as unknown as typeof fetch;
  render(<AthleteVideoAnalysisPage />);
  await settle();
}

/** All the page says and offers, in order, and where the keyboard is. */
function read() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (walker.nextNode()) words.push(walker.currentNode.textContent ?? '');
  return {
    words: words.filter((one) => one.trim()),
    parts: [...document.body.querySelectorAll('main, a, button, h1, h2, h3, li, article, video, track, [role], [aria-labelledby], [data-film-row]')].map((one) => [
      one.tagName, ...['data-gate', 'href', 'type', 'role', 'aria-label', 'aria-labelledby', 'aria-disabled', 'aria-expanded', 'disabled', 'tabindex', 'data-film-row', 'src', 'controls', 'autoplay', 'kind'].map((name) => one.getAttribute(name)), one.textContent,
    ]),
    keyboardOn: document.activeElement?.textContent,
    asked: [...asked],
  };
}
const play = (nth: number) => async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Play' })[nth]); await settle(); };
const press = (name: string) => async () => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const nothing = async () => {};
const darkSet = () => document.body.querySelector('.dark');

afterEach(() => { cleanup(); global.fetch = originalFetch; window.localStorage.clear(); });

it('wears the new look for everybody, and the old one on a device that keeps it', async () => {
  await open('everybody', 'full');
  expect(document.body.querySelector('.reel')).not.toBeNull();
  await open('old', 'full');
  expect(document.body.querySelector('.reel, .set, .sheet, .dark, [data-paper]')).toBeNull();
});

it.each<[string, Server, (() => Promise<void>)[], string]>([
  ['the rounds', 'full', [nothing], 'Round noted'],
  ['a round with notes', 'full', [play(0)], 'Hands home.'],
  ['a round without notes', 'full', [play(1)], 'No coach notes on this round.'],
  ['one round after another, then closed', 'full', [play(0), play(1), press('Close')], 'Round bare'],
  ['a refusal, in the server\'s own words', 'full', [play(2)], REFUSED],
  ['a refusal while another round is open', 'full', [play(0), play(2)], REFUSED],
  ['a round that would not open', 'full', [play(3)], 'That round would not open. Try it again.'],
  ['a round opened from a note', 'full', [press('Watch this round')], 'Coach Dee'],
  ['all the notes, and older film', 'full', [press('Show all 7'), press('Show older'), press('Show fewer')], 'Round older'],
  ['no film', 'empty', [nothing, press('Check for new film')], 'No film yet. It shows up here when your coach puts some up.'],
  ['a failed read', 'fails', [nothing, press('Check for new film')], 'Your film could not be checked just now.'],
  ['a read still out', 'waiting', [nothing], 'Loading…'],
])('says, offers, asks for and focuses the same: %s', async (_what, server, steps, mustSay) => {
  const run = async (look: 'old' | 'everybody') => {
    await open(look, server);
    const after = [];
    for (const step of steps) { await step(); after.push(read()); }
    return after;
  };
  const old = await run('old');
  expect(old.at(-1)?.words.join('\n')).toContain(mustSay);
  expect(await run('everybody')).toEqual(old);
});

it('shows a dark set, which says and offers nothing, until a round is chosen and after it is closed', async () => {
  await open('everybody', 'full');
  const dark = darkSet();
  expect(dark?.getAttribute('aria-hidden')).toBe('true');
  expect(dark?.textContent).toBe('');
  expect(dark?.querySelector('a, button, video, img, [tabindex], [role]')).toBeNull();
  await play(0)();
  expect(darkSet()).toBeNull();
  expect(document.querySelectorAll('.cabinet')).toHaveLength(1);
  await press('Close')();
  expect(darkSet()).not.toBeNull();
  expect(document.querySelector('video, .pad')).toBeNull();
});

it('puts nothing in the box with the picture, and starts nothing by itself', async () => {
  await open('everybody', 'full');
  await play(0)();
  const video = document.querySelector('video') as HTMLVideoElement;
  expect([...(video.parentElement as HTMLElement).children]).toEqual([video]);
  expect([video.autoplay, video.controls]).toEqual([false, true]);
  await play(1)();
  expect(document.querySelector('video')?.getAttribute('src')).toBe('https://film.example/bare');
  expect(document.body.textContent).not.toContain('Hands home.');
});

it('draws the knobs under the picture and never over it, and the dark set on wide screens only', () => {
  const sheet = readFileSync(path.join(__dirname, 'FilmRoom.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  expect(sheet).toMatch(/\n\.picture \{ display: block; width: 100%; max-height: 68vh; background: #000000; \}/);
  expect(sheet.match(/\.picture \{/g)).toHaveLength(1);
  expect([...sheet.matchAll(/[.\w-]+::(?:before|after)/g)].map(([one]) => one)).toEqual(['.cabinet::after', '.cabinet::after']);
  expect(sheet).not.toMatch(/\bvideo\b|z-index/);
  // The knobs' strip and its gap fit in the wood under the tube, at both widths.
  const wood = [...sheet.matchAll(/\.cabinet \{[^}]*?padding: \d+px \d+px (\d+)px/g)].map(([, px]) => Number(px));
  const gaps = [...sheet.matchAll(/\.cabinet::after \{[^}]*?bottom: (\d+)px/g)].map(([, px]) => Number(px));
  expect([wood.length, gaps.length]).toEqual([2, 2]);
  wood.forEach((px, i) => expect(gaps[i] + 56).toBeLessThan(px));
  expect(sheet).toMatch(/\n\.dark \{ display: none; \}/);
  expect(sheet.slice(sheet.indexOf('@media (min-width: 1000px)')).split('@media print')[0]).toContain('.dark { display: block; }');
  // Measured: the app's bar is up to 181px deep on a phone and 145px on a tablet.
  expect([...sheet.matchAll(/scroll-margin[\w-]*: (\d+)px/g)].map(([, px]) => Number(px))).toEqual([200, 160]);
});
