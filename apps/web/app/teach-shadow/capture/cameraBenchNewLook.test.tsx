/**
 * @jest-environment jsdom
 */

// THE CAMERA PAGE IN BOTH LOOKS, through the page itself (issue #3131): one server and one stand-in camera, two drawings,
// the same words, controls, notices, requests and roles. How the page itself works is page.test.tsx, in the new look.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import TeachShadowCapturePage from './page';

/** Who the page says may be there: it is compared, not waved through. */
let mockGates: string[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => { mockGates.push(allowedRoles.join(',')); return children; },
}));
jest.mock('@/components/roleSession', () => ({ ...jest.requireActual('@/components/roleSession'), getRoleSessionSnapshot: () => mockSession }));
const mockSession = { role: 'coach', displayName: 'Coach Sample' };
jest.mock('@/src/lib/videoFrameSize', () => ({ readVideoFrameSize: async () => null }));
let mockIds = 0;
jest.mock('@/lib/uploadId', () => ({ ...jest.requireActual('@/lib/uploadId'), makeUploadId: () => { mockIds += 1; return `upload-${mockIds}`; } }));

const DOOR = '/api/pilot/video/capture-session';
type Answer = object | 'waits' | 'lost' | { status: number; body: object };
type Server = Record<string, Answer>;
const no = (error: string, status = 409): Answer => ({ status, body: { error } });
const FILE = { videoSessionId: 'v-1', cameraView: 'front', uploadedByAccountId: 'x', status: 'quarantined' };
const session = (more: object = {}, take: object = {}) => ({ recording_session_id: 'rs-1', join_code: 'H7K2QP', training_context: 'heavy_bag', state: 'open', current_take: { capture_take_id: 't-1', take_number: 1, state: 'open', files: [FILE], ...take }, ...more });
const MARKS = { fighter1: { boxerGroupId: 'g-1', label: 'Boxer A' }, fighter2: null, adultsOnlyConfirmedAt: null };
const MARKED = session({ marks_available: true }, { marks: MARKS, files: [{ ...FILE, cameraAngle: 'side', cameraHeight: 'chest', frameWidthPx: 1280, frameHeightPx: 720, syncCueMs: null }, { ...FILE, videoSessionId: 'v-2', cameraView: null, status: 'ready' }] });
const NONE: Server = { [`GET ${DOOR}?mine=1`]: { session: null }, [`POST ${DOOR}`]: { session: session() }, '/api/pilot/teach-shadow/boxer-groups': { boxers: [{ boxer_group_id: 'g-1', label: 'Boxer A', last_filmed_at: null }] } };
const IN = (one: object = session()): Server => ({ ...NONE, [`GET ${DOOR}?mine=1`]: { session: one }, [`GET ${DOOR}?recording_session_id=rs-1`]: { session: one }, '/api/pilot/video/upload': { ok: true } });

const cameras: Camera[] = [];
class Camera {
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  state = 'inactive';
  start = () => { this.state = 'recording'; };
  stop = () => { this.state = 'inactive'; this.onstop?.(); };
  constructor() { cameras.push(this); }
  static isTypeSupported() { return true; }
}
let asked: string[] = [];
let camera: () => Promise<object>;
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });
async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look);
  asked = []; mockGates = []; mockIds = 0; cameras.length = 0;
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const method = init?.method ?? 'GET';
    const sent = init?.body instanceof FormData ? [...init.body.entries()].filter(([name]) => name !== 'file' && name !== 'recorded_at').map(([name, value]) => `${name}=${String(value)}`).join('&') : String(init?.body ?? '');
    asked.push(`${method} ${url} ${sent}`);
    const how = server[`${method} ${url}`] ?? server[url];
    if (how === undefined) throw new Error(`nobody answers ${method} ${url}`);
    if (how === 'waits') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    const { status, body } = 'body' in (how as object) && 'status' in (how as object) ? how as { status: number; body: object } : { status: 200, body: how as object };
    return Promise.resolve({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
  }) as unknown as typeof fetch;
  const { container } = render(<TeachShadowCapturePage />);
  await settle();
  return container;
}
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); };
const roll = async () => { await press('Record Example for Shadow'); act(() => { cameras[0].ondataavailable?.({ data: new Blob([new Uint8Array(1024 * 1024)]) }); }); await settle(); };

/** Every word with the kind of part it stands in, every control with its state, and every message, as a reader has them. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, option')].map((one) => [
    one.tagName, one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'), one.getAttribute('accept'), one.getAttribute('aria-pressed'), one.getAttribute('aria-disabled'), one.getAttribute('aria-describedby'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const says = [...box.querySelectorAll('[role="alert"], [role="status"], [role="note"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  // What went wrong and what is kept stand under the camera on the bench, so the order may differ; nothing else may.
  return { words: words.sort(), offers: offers.sort(), says: says.sort(), asked: [...asked], gates: [...new Set(mockGates)] };
}
/** Words with no ground of their own under them: the wall is a dark mat with pale lines, and nothing is read off it. */
const onTheWall = (box: HTMLElement) => [...box.querySelectorAll('*')]
  .filter((one) => [...one.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()))
  .filter((one) => !one.closest('[data-paper], .bench, .bed, .mat-leather, .alert, .btn')).map((one) => one.textContent);
async function bothWays(server: Server, then: () => Promise<void> | void = () => {}) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    await then();
    expect(box.querySelector('.room') !== null).toBe(look === 'new');
    if (look === 'new') expect(onTheWall(box)).toEqual([]);
    seen.push(told(box));
  }
  expect(seen[0].words.length).toBeGreaterThan(5);
  expect(seen[1]).toEqual(seen[0]);
  expect(seen[1].gates).toEqual(['coach,admin']);
  return seen[1];
}

const into = jest.fn();
beforeEach(() => {
  into.mockClear();
  Element.prototype.scrollIntoView = function sight(this: Element) { into(this.textContent); };
  HTMLMediaElement.prototype.play = jest.fn(async () => {});
  camera = async () => ({ getTracks: () => [{ stop: () => {} }] });
  (global as unknown as { MediaRecorder: unknown }).MediaRecorder = Camera;
  Object.defineProperty(global.navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => camera() } });
});
afterEach(() => { cleanup(); jest.restoreAllMocks(); window.localStorage.clear(); delete (Element.prototype as Partial<Element>).scrollIntoView; });

describe('says, offers and asks for what the old look does', () => {
  it.each([
    ['nothing open', NONE, () => {}, /Start a session[\s\S]*Join a session/],
    ['the look for an open session on its way', { ...NONE, [`GET ${DOOR}?mine=1`]: 'waits' }, () => {}, /Start recording session/],
    ['that look refused', { ...NONE, [`GET ${DOOR}?mine=1`]: no('x', 500) }, () => {}, /Could not check whether you already have a session open\./],
    ['a session that could not be started', { ...NONE, [`POST ${DOOR}`]: no('Not today.') }, () => press('Start recording session'), /Attention[\s\S]*Not today\./],
    ['a session just started', { ...NONE, ...IN(), [`GET ${DOOR}?mine=1`]: { session: null } }, () => press('Start recording session'), /H7K2QP[\s\S]*Take 1 · heavy bag/],
    ['a session joined from another phone, with marks', IN({ ...MARKED, joined: true }), () => {}, /Picked up the session you joined\.[\s\S]*Who is in this take[\s\S]*This phone’s height[\s\S]*Leave on this phone/],
    ['a session finished elsewhere, with nothing on the take', IN(session({ state: 'closed' }, { files: [] })), () => {}, /This session was finished on another phone\.[\s\S]*Nothing recorded against this take yet\./],
    ['a next take that was refused', { ...IN(), [`POST ${DOOR}`]: no('Not the next one.') }, () => press('Next take'), /Not the next one\./],
    ['a next take another press had opened', { ...IN(), [`POST ${DOOR}`]: { session: session({}, { capture_take_id: 't-2', take_number: 2 }), moved_on_elsewhere: true } }, () => press('Next take'), /The next take was already open\./],
    ['a recording running', IN({ ...session(), joined: true }), roll, /Recording · 1\.0 MB of 45 MB[\s\S]*Stop recording before you leave this session\./],
    ['a recording being sent', { ...IN(), '/api/pilot/video/upload': 'waits' }, async () => { await roll(); await press('Stop'); }, /Uploading…/],
    ['a recording that was sent', IN(MARKED), async () => { await roll(); await press('Stop'); }, /Angles on this take/],
    ['a recording that was refused, and is kept', { ...IN(), '/api/pilot/video/upload': no('This take has closed.') }, async () => { await roll(); await press('Stop'); }, /This take has closed\.[\s\S]*A recording did not upload\. It is being kept on this page/],
    ['a recording whose answer was lost', { ...IN(), '/api/pilot/video/upload': 'lost' }, async () => { await roll(); await press('Stop'); }, /It is not known whether this recording arrived\. Try again: it is never stored twice\./],
  ] as [string, Server, () => Promise<void> | void, RegExp][])('with %s', async (_what, server, then, says) => {
    const seen = await bothWays(server, then);
    expect(document.body.textContent).toMatch(says);
    if (_what.includes('sent') || _what.includes('refused, and')) expect(seen.asked.find((one) => one.includes('/upload'))).toMatch(/capture_take_id=t-1&capture_source=in_app_recording.*video_session_id=upload-1/);
  });
});

describe('a recording that runs', () => {
  const plate = (box: HTMLElement) => [box.querySelector('.rolling')?.textContent ?? null, box.querySelector('.running') !== null];
  it('is said in words, on its plate, exactly while the page says it is recording', async () => {
    let letIn: (stream: object) => void = () => {};
    camera = () => new Promise((done) => { letIn = done; });
    const box = await open('new', { ...IN(), '/api/pilot/video/upload': 'waits' });
    expect(plate(box)).toEqual([null, false]);
    await press('Record Example for Shadow');
    expect(screen.getByRole('button', { name: 'Opening camera…' })).toBeTruthy();
    expect(plate(box)).toEqual([null, false]);
    await act(async () => { letIn({ getTracks: () => [{ stop: () => {} }] }); });
    await settle();
    expect(plate(box)).toEqual(['Recording · 0.0 MB of 45 MB', true]);
    expect(box.querySelector('.rolling')?.getAttribute('role')).toBe('status');
    await press('Stop');
    expect(screen.getByRole('button', { name: 'Uploading…' })).toBeTruthy();
    expect(plate(box)).toEqual([null, false]);
  });
  it('brings Stop into sight as it begins, for its plate pushes Stop down, and not for somebody who has moved on', async () => {
    let letIn: (stream: object) => void = () => {};
    camera = () => new Promise((done) => { letIn = done; });
    const start = async (then: () => void) => { await press('Record Example for Shadow'); then(); await act(async () => { letIn({ getTracks: () => [{ stop: () => {} }] }); }); await settle(); };
    await open('new', IN());
    jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 2000, bottom: 2068, left: 0, right: 0, width: 0, height: 68, x: 0, y: 2000, toJSON: () => ({}) });
    await start(() => {});
    expect(into.mock.calls).toEqual([['Stop']]);
    into.mockClear();
    await open('new', IN());
    await start(() => { fireEvent.wheel(window); });
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(into).not.toHaveBeenCalled();
  });
  it('is dark on its pale plate: the house sheet inks a paragraph by --ink, and on the bench\'s black top that is a pale one', () => {
    const plated = readFileSync(join(__dirname, 'CameraBench.module.css'), 'utf8').match(/\.rolling \{([^}]*)\}/)?.[1] ?? '';
    expect(plated).toMatch(/background: #fff8e6; --ink: #8f1810; color: #8f1810;/);
  });
  it('is not said when the camera was refused, and why is said under the camera', async () => {
    camera = async () => { throw new Error('No camera for you.'); };
    const box = await open('new', IN());
    await press('Record Example for Shadow');
    expect(plate(box)).toEqual([null, false]);
    expect(screen.getByRole('alert').closest('.bed')?.querySelector('video')).toBeTruthy();
  });
  it('has nothing on the picture, before or while it runs, and no other colour over it', async () => {
    const box = await open('new', IN());
    const picture = () => { const video = box.querySelector('video') as HTMLVideoElement; return [video.childElementCount, video.className, video.getAttribute('poster'), video.style.length, video.style.aspectRatio, video.parentElement?.querySelectorAll('video ~ [aria-hidden]').length]; };
    expect(picture()).toEqual([0, 'preview', null, 1, '16 / 9', 0]);
    await roll();
    expect(picture()).toEqual([0, 'preview', null, 1, '16 / 9', 0]);
    expect(box.querySelectorAll('img, picture, canvas')).toHaveLength(0);
  });
});

describe('what went wrong', () => {
  const far = () => jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 2000, bottom: 2100, left: 0, right: 0, width: 0, height: 100, x: 0, y: 2000, toJSON: () => ({}) });
  it('stands under the camera, with what is kept after it, and is brought into sight', async () => {
    const box = await open('new', { ...IN(), '/api/pilot/video/upload': no('This take has closed.') });
    await roll();
    far();
    await press('Stop');
    expect(into).toHaveBeenCalledWith(expect.stringContaining('This take has closed.'));
    expect(box.querySelector('.bed')?.textContent).toContain('This take has closed.');
    expect(box.querySelector('.bed')?.nextElementSibling?.getAttribute('data-testid')).toBe('held-panel');
    // Next take waits for it, and leads to it.
    fireEvent.click(screen.getByRole('button', { name: 'Next take' }));
    expect(document.activeElement).toBe(screen.getByTestId('held-panel'));
  });
  it('never pulls the page from under somebody who has moved on, or who pressed nothing', async () => {
    far();
    await open('new', { ...NONE, [`GET ${DOOR}?mine=1`]: no('x', 500) });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(into).not.toHaveBeenCalled();
    await open('new', { ...IN(), [`POST ${DOOR}`]: no('Not the next one.') });
    fireEvent.click(screen.getByRole('button', { name: 'Next take' }));
    fireEvent.wheel(window);
    await settle();
    expect(screen.getByText('Not the next one.')).toBeTruthy();
    expect(into).not.toHaveBeenCalled();
  });
});
