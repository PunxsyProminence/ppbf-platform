/**
 * @jest-environment jsdom
 */

// A FAMILY'S FILM IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words,
// controls, refusals and requests, in the same order. It is film of children: a guardian sees their own child's, only
// ever under that child's name, and a refusal reads word for word as the server wrote it.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import ParentVideoPage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div> }));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude of the Long Name';
const ACE = { athlete_id: 'a1', full_name: 'Ace Example' };
const BO = { athlete_id: 'a2', full_name: 'Bo Example' };
const round = (id: string, more: object = {}) => ({ video_session_id: id, title: `Round ${id}`, file_name: `${id}.mp4`, file_size_bytes: 2_000_000, status: 'ready', created_at: '2026-07-30T00:00:00.000Z', ...more });
const FILM: Record<string, object[]> = { a1: [round('ace1'), round('ace2', { title: LONG })], a2: [round('bo1')] };
const NOTE = { text: 'Hands home.\nThen the feet.', coach_name: 'Coach Jane', noted_at: '2026-07-30T14:00:00.000Z' };
const REFUSED = "Blocked: 1 of this athlete's guardians has withdrawn media consent.";

type Read = object[] | 'fails' | 'lost' | 'waiting';
interface Server { children?: Read; film?: Read; play?: 'refused' | 'fails' | 'lost' | 'waiting' | 'bare' }
let asked: string[] = [];
let broughtUp: string[] = [];
let later: (() => void)[] = [];
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  broughtUp = [];
  later = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    // The app's bar asks who is signed in; that is not the page's.
    if (url.endsWith('/auth/session')) return Promise.resolve({ ok: false, status: 401, json: async () => ({}) });
    asked.push(`${init?.method ?? 'GET'} ${url} ${init?.credentials} ${String(init?.body ?? '')}`);
    const reply = (body: object, status = 200) => ({ ok: status < 400, status, json: async () => body });
    const answer = (body: object, status = 200) => Promise.resolve(reply(body, status));
    const read = (what: Read) => (what === 'waiting' ? new Promise(() => {}) : what === 'lost' ? Promise.reject(new TypeError('Failed to fetch')) : what === 'fails' ? answer({}, 500) : answer({ items: what }));
    if (url.includes('/athletes/list')) return read(server.children ?? [ACE]);
    if (url.includes('/video/list')) return read(server.film ?? FILM[new URL(url, 'http://gym').searchParams.get('athlete_id') as string]);
    const id = url.split('/').at(-1);
    const film = { stream_url: `https://film.example/${id}`, title: `Playing ${id}`, coach_notes: server.play === 'bare' ? undefined : [NOTE] };
    if (server.play === 'waiting') return new Promise((done) => { later.push(() => done(reply(film))); });
    if (server.play === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return server.play === 'refused' ? answer({ error: REFUSED }, 409) : server.play === 'fails' ? answer({ error: 'inside words' }, 500) : answer(film);
  }) as unknown as typeof fetch;
  const { container } = render(<ParentVideoPage />);
  await settle();
  return container;
}
const press = (name: string, nth = 0) => async () => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const land = async () => { later.forEach((one) => one()); await settle(); };

/** Every word with the kind of part it stands in, every control, the picture, every notice, the gate and every request. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, textarea')].map((one) => [one.tagName, one.textContent, one.getAttribute('href'), (one as HTMLButtonElement).disabled, one.getAttribute('aria-pressed')].join('|'));
  const pictures = [...box.querySelectorAll('video, track, img, canvas, iframe')].map((one) => [one.tagName, ...['src', 'poster', 'controls', 'autoplay', 'loop', 'preload', 'kind'].map((name) => one.getAttribute(name))].join('|'));
  const notices = [...box.querySelectorAll('.alert, .empty, [role="alert"], [role="group"], section[aria-labelledby]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  return { words, offers, pictures, notices, gate: box.querySelector('[data-gate]')?.getAttribute('data-gate'), asked: [...asked] };
}
/** The page taken through the same steps in both looks, and compared after each. */
async function bothWays(server: Server, steps: (() => Promise<void>)[] = []) {
  const run = async (look: 'old' | 'new') => {
    const box = await open(look, server);
    expect(box.querySelector('.lid') !== null).toBe(look === 'new');
    const seen = [told(box)];
    for (const step of steps) { await step(); seen.push(told(box)); }
    return seen;
  };
  const old = await run('old');
  expect(await run('new')).toEqual(old);
  return old.at(-1) as ReturnType<typeof told>;
}

beforeEach(() => { Element.prototype.scrollIntoView = function sight(this: Element) { broughtUp.push(this.className); }; });
afterEach(() => { cleanup(); delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView; window.localStorage.clear(); window.sessionStorage.clear(); });

describe('says, offers and asks for what the old page does', () => {
  it.each<[string, Server, string]>([
    ['one child\'s rounds', {}, `P ${LONG}`],
    ['a child with a very long name', { children: [{ athlete_id: 'a1', full_name: LONG }] }, `H1 ${LONG}'s Film`],
    ['a child with no name on file', { children: [{ athlete_id: 'a1', full_name: '' }] }, "H2 Your athlete's rounds"],
    ['no film yet', { film: [] }, 'P No film yet. It shows up here when a coach puts some up.'],
    ['film that failed', { film: 'fails' }, 'P The film did not load. Try again in a minute.'],
    ['film with no answer', { film: 'lost' }, 'P Failed to fetch'],
    ['film on its way', { film: 'waiting' }, 'P Loading film...'],
    ['nobody linked', { children: [] }, 'DIV No linked athletes'],
    ['a family that failed', { children: 'fails' }, 'P This is a loading problem, not your account. Reload to try again.'],
    ['a family with no answer', { children: 'lost' }, 'DIV Could not load your linked athletes'],
    ['a family on its way', { children: 'waiting' }, 'SPAN Loading your linked athletes...'],
    ['two children and none picked', { children: [ACE, BO] }, 'P Choose a child'],
  ])('with %s', async (_what, server, says) => {
    const seen = await bothWays(server);
    expect(seen.gate).toBe('parent');
    expect(seen.words).toContain(says);
    expect(seen.pictures).toEqual([]);
  });

  it.each<[string, Server, (() => Promise<void>)[], string, string | null]>([
    ['played', {}, [press('Play')], `P ${NOTE.text}`, 'ace1'],
    ['played with no notes on it', { play: 'bare' }, [press('Play')], 'P No coach notes on this round.', 'ace1'],
    ['played, then another', {}, [press('Play'), press('Play', 1)], 'H2 Playing ace2', 'ace2'],
    ['played, then closed', {}, [press('Play'), press('Close')], "H2 Ace Example's rounds", null],
    ['refused, in the server\'s own words', { play: 'refused' }, [press('Play')], `P ${REFUSED}`, null],
    ['that would not open', { play: 'fails' }, [press('Play')], 'P That round would not open. Try it again.', null],
    ['with no answer', { play: 'lost' }, [press('Play')], 'P Failed to fetch', null],
    ['on its way', { play: 'waiting' }, [press('Play')], 'BUTTON Loading...', null],
    ['that comes after all', { play: 'waiting' }, [press('Play'), land], 'H2 Playing ace1', 'ace1'],
  ])('with a round %s', async (_what, server, steps, says, showing) => {
    const seen = await bothWays(server, steps);
    expect(seen.words).toContain(says);
    expect(seen.asked.slice(0, 3)).toEqual(['GET /api/pilot/athletes/list include ', 'GET /api/pilot/video/list?athlete_id=a1 include ', 'GET /api/pilot/video/ace1 include ']);
    // The picture, its controls and its captions: no poster, nothing that starts by itself.
    expect(seen.pictures).toEqual(showing ? [`VIDEO|https://film.example/${showing}||||||`, 'TRACK|||||||captions'] : []);
  });

  it('with one child\'s round still on its way when the other child is picked: it never lands', async () => {
    const seen = await bothWays({ children: [ACE, BO], play: 'waiting' }, [press('Ace Example'), press('Play'), press('Bo Example'), land, press('Ace Example'), land]);
    expect(seen.pictures).toEqual([]);
    expect(seen.words).toContain("H1 Ace Example's Film");
  });
});

describe('whose film it is', () => {
  it('stands on the lid and on the box, and nothing of the other child is left when one is picked', async () => {
    const box = await open('new', { children: [ACE, BO] });
    expect(box.querySelector('.box, .screen, .carton')).toBeNull();
    await press('Ace Example')();
    await press('Play')();
    const named = () => [box.querySelector('.lid h1')?.textContent, box.querySelector('.box > .end')?.textContent];
    expect(named()).toEqual(["Ace Example's Film", "Ace Example's rounds"]);
    expect(box.querySelector('.screen')?.textContent).toContain('Playing ace1');
    await press('Bo Example')();
    expect(named()).toEqual(["Bo Example's Film", "Bo Example's rounds"]);
    expect(box.querySelector('.screen, video')).toBeNull();
    expect([...box.querySelectorAll('.carton .name')].map((one) => one.textContent)).toEqual(['Round bo1']);
    expect(box.textContent).not.toMatch(/Playing ace1|Round ace1/);
  });
});

describe('the box', () => {
  it('hangs no sheet and shows no picture until a round is on it, and none when a round is refused', async () => {
    for (const play of [undefined, 'refused', 'waiting'] as const) {
      const box = await open('new', { play });
      if (play) await press('Play')();
      expect(box.querySelectorAll('.carton')).toHaveLength(2);
      expect(box.querySelector('.screen, video, img, svg, canvas')).toBeNull();
    }
  });

  it('brings a round that opens, and a refusal, into sight; a list that failed moves nothing', async () => {
    await open('new', {});
    expect(broughtUp).toEqual([]);
    await press('Play')();
    await press('Play', 1)();
    expect(broughtUp).toEqual(['screen', 'screen']);
    await open('new', { play: 'refused' });
    await press('Play')();
    await press('Play')();
    expect(broughtUp).toEqual(['alert alert--warning refused', 'alert alert--warning refused']);
    await open('new', { film: 'fails' });
    expect(broughtUp).toEqual([]);
  });

  it('leaves none of itself on a device that keeps the old look', async () => {
    const box = await open('old', {});
    await press('Play')();
    expect(box.querySelector('.things, .lid, .screen, .box, .carton, .picture, [data-paper]')).toBeNull();
    expect(box.querySelector('.on-canvas > .mx-auto > .mat-paper')).not.toBeNull();
    expect(broughtUp).toEqual([]);
  });

  it('draws nothing over a picture, keeps a note\'s own lines, and keeps the keyboard clear of the bars', () => {
    const sheet = readFileSync(path.join(__dirname, 'FilmBox.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(sheet.match(/\.picture\b[^}]*\}/g)).toEqual(['.picture { display: block; width: 100%; max-height: 68vh; margin-top: 16px; border: 12px solid #0b0806; background: #000000; }', '.picture { display: none; }']);
    expect(sheet).not.toMatch(/\bvideo\b|position: (?:sticky|fixed)/);
    // The pegs hang on the line above the title, and take no press.
    expect(sheet).toMatch(/\.screen::after \{[^}]*top: 6px;[^}]*height: 46px;[^}]*pointer-events: none; \}/);
    expect(sheet).toContain('.said { white-space: pre-wrap; }');
    expect(sheet).toContain('.things :is(a, button, h2, .screen, .refused) { scroll-margin-block: min(280px, 60vh) min(110px, 20vh); }');
  });
});
