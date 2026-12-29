/**
 * @jest-environment jsdom
 */

// RECORD FOR FILM STUDY IN BOTH LOOKS, through the page itself (issue #3131): every notice and every step of a
// recording, word for word and in the same order, with the same requests, from one camera and one server.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import FilmStudyCapturePage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => <div data-gate={allowedRoles.join()}>{children}</div>,
}));

interface Recorder { ondataavailable: ((event: { data: Blob }) => void) | null; onstop: (() => void) | null; state: string }
const made: Recorder[] = [];
class FakeRecorder implements Recorder {
  ondataavailable: Recorder['ondataavailable'] = null;
  onstop: Recorder['onstop'] = null;
  state = 'inactive';
  constructor() { made.push(this); }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.onstop?.(); }
  static isTypeSupported() { return true; }
}

type Server = 'full' | 'refused' | 'lost' | 'noRoster';
let asked: string[] = [];
const originalFetch = global.fetch;
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server, camera: 'given' | 'denied' = 'given') {
  cleanup();
  window.localStorage.clear();
  window.localStorage.setItem(LOOK_KEY, look === 'old' ? 'old' : 'try');
  asked = [];
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: jest.fn(() => (camera === 'given'
    ? Promise.resolve({ getTracks: () => [{ stop: jest.fn() }] }) : Promise.reject(new DOMException('no', 'NotAllowedError')))) } });
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    // Made on the spot, so not the same twice: the recording's id, its time and its file's name.
    const sent = init?.body instanceof FormData ? [...init.body.entries()].map(([key, value]) => `${key}=${value instanceof File || /_id$|_at$/.test(key) && key !== 'athlete_id' ? '*' : value}`).join('&') : '';
    asked.push(`${init?.method ?? 'GET'} ${url} ${init?.credentials} ${sent}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (url.includes('/athletes/list')) return server === 'noRoster' ? answer({}, 500) : answer({ items: [{ athlete_id: 'a1', full_name: 'Ace Example' }, { athlete_id: 'a2', full_name: 'Bo Sample' }] });
    if (server === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    return server === 'refused' ? answer({ error: 'That recording was refused.' }, 400) : answer({ ok: true }, 202);
  }) as unknown as typeof fetch;
  render(<FilmStudyCapturePage />);
  await settle();
}

function read() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (walker.nextNode()) words.push(walker.currentNode.textContent ?? '');
  return {
    all: words.join(''),
    parts: [...document.body.querySelectorAll('[data-gate], main, a, button, h1, label, legend, input, select, option, video, [role], [tabindex], [data-testid]')].map((one) => [
      one.tagName, (one as HTMLInputElement).value, ...['data-gate', 'href', 'type', 'accept', 'placeholder', 'role', 'aria-disabled', 'disabled', 'tabindex', 'data-testid', 'muted', 'playsinline'].map((name) => one.getAttribute(name)), one.textContent,
    ]),
    keyboardOn: document.activeElement?.textContent,
    asked: [...asked],
  };
}
const press = (name: string) => async () => { const button = screen.getByRole('button', { name }); button.focus(); fireEvent.click(button); await settle(); };
const pick = (value: string) => async () => { fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value } }); };
const name = async () => { fireEvent.change(screen.getByLabelText(/what this is/i), { target: { value: 'Counter work' } }); };
const film = async () => { await act(async () => { made.at(-1)?.ondataavailable?.({ data: new Blob(['x'.repeat(300_000)]) }); }); };
const choose = async () => {
  await press('Choose a file instead')();
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [new File(['x'], 'clip.mp4', { type: 'video/mp4' })] } });
  await settle();
};
const nothing = async () => {};
const RECORD = 'Record for Film Study';

beforeEach(() => {
  (global as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder;
  HTMLMediaElement.prototype.play = jest.fn(async () => {});
  jest.spyOn(window, 'confirm').mockReturnValue(true);
});
afterEach(() => { cleanup(); jest.restoreAllMocks(); global.fetch = originalFetch; window.localStorage.clear(); });

it.each<[string, Server, 'given' | 'denied', (() => Promise<void>)[], string]>([
  ['the page as it opens', 'full', 'given', [nothing], 'Media recorded here stays in Film Study and cannot be moved into Teach Shadow.'],
  ['Record before an athlete is picked', 'full', 'given', [press(RECORD)], 'Choose which athlete this is of before recording.'],
  ['a camera that was not allowed', 'full', 'denied', [pick('a1'), press(RECORD)], 'Attention'],
  ['a recording, step by step', 'full', 'given', [pick('a1'), name, press(RECORD), film, press('Stop'), pick('a2')], 'One recording has been sent to Film Study.'],
  ['a recording that was refused, then let go', 'refused', 'given', [pick('a1'), name, press(RECORD), film, press('Stop'), press(RECORD), press('Discard recording')], RECORD],
  ['a recording nobody is sure of, and tried again', 'lost', 'given', [pick('a1'), press(RECORD), film, press('Stop'), press('Try again')], 'It is not known whether this recording arrived.'],
  ['a chosen file', 'full', 'given', [pick('a1'), choose], 'sent to Film Study.'],
  ['a chosen file that was refused', 'refused', 'given', [pick('a1'), choose], 'That recording was refused.'],
  ['a list of athletes that could not be read', 'noRoster', 'given', [nothing], 'The athlete list could not be loaded, so recording is unavailable.'],
])('says, offers, asks for and focuses the same: %s', async (_what, server, camera, steps, mustSay) => {
  const run = async (look: 'old' | 'new') => {
    await open(look, server, camera);
    const after = [];
    for (const step of steps) { await step(); after.push(read()); }
    return after;
  };
  const old = await run('old');
  expect(old.at(-1)?.all).toContain(mustSay);
  expect(await run('new')).toEqual(old);
});

it('lights the lamp only while it records, beside the words that say so', async () => {
  await open('old', 'full');
  expect(document.querySelector('.camera, .slate, .finder, .tag, [data-paper]')).toBeNull();
  await open('new', 'full');
  await pick('a1')();
  expect([document.querySelector('.camera') === null, document.querySelector('.rolling')]).toEqual([false, null]);
  await press(RECORD)();
  expect(document.querySelector('.rolling')?.textContent).toMatch(/Recording · 0\.0 MB of \d+ MB/);
  await press('Stop')();
  expect(document.querySelector('.rolling')).toBeNull();
});

it('draws nothing over the picture', () => {
  const sheet = readFileSync(path.join(__dirname, 'Camera.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  expect(new Set([...sheet.matchAll(/([.\w-]+)::(?:before|after)/g)].map(([, one]) => one))).toEqual(new Set(['.camera', '.rolling']));
  // The lamp stands on the camera's top plate, clear of everything in it.
  expect(sheet).toMatch(/\.camera::before \{ content: ''; position: absolute; top: -17px; left: 34px; width: 34px; height: 15px;/);
  expect(sheet).not.toMatch(/z-index|\bvideo\b/);
  expect(sheet.match(/scroll-margin[^;}]*/g)).toEqual(['scroll-margin-block: min(230px, 60vh) min(130px, 20vh)']);
});
