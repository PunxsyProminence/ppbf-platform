/**
 * @jest-environment jsdom
 */

// THE COACH'S FILM ROOM IN BOTH LOOKS, through the page itself (issue #3131). The new look is a drawing: the same
// reads, words, refusals and presses, in the same order. So the page is taken through the same steps in both, from one
// server, and compared after each.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import CoachVideoAnalysisPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, roleLabel, routeLabel, allowedRoles }: { children: ReactNode; roleLabel: string; routeLabel: string; allowedRoles: string[] }) => (
    <main data-gate={[roleLabel, routeLabel, ...allowedRoles].join()}>{children}</main>
  ),
}));

const LONG = 'Wilhelmina_Josephine_Featherstonehaugh-Nakamura-Vanderwoude.mp4';
const clip = (id: string, status: string, over: object = {}) => ({
  video_session_id: id, title: `Clip ${id}`, notes: '', file_name: `${id}.mp4`, file_size_bytes: 24_000_000, mime_type: 'video/mp4', status,
  athlete_id: 'a1', uploaded_by_account_id: 'coach-1', created_at: '2026-12-20T15:00:00.000Z', ...over,
});
const CLIPS = [
  clip('mine', 'quarantined', { notes: 'Watch the feet.\nHands home.' }), clip('theirs', 'quarantined', { uploaded_by_account_id: 'coach-2' }),
  clip('ready', 'ready', { file_name: LONG }), clip('refused', 'ready', { athlete_id: null }), clip('scan', 'processing'),
];
const note = (id: string, over: object = {}) => ({
  proposal_id: id, athlete_id: 'a1', video_session_id: 'ready', origin: 'model_proposed', observation_text: `Seen ${id}.`, model_deployment: 'vision-a',
  frames_analyzed: 12, review_state: 'pending_review', corrected_observation_text: null, created_at: '2026-12-21T15:00:00.000Z', ...over,
});
const NOTES = [
  note('one'), note('told', { origin: 'coach_reported', frames_analyzed: null }), note('again', { review_state: 'corrected', corrected_observation_text: 'Better words.' }),
  note('filed', { escalations: [{ rule_name: 'Headgear on', severity: 'high' }] }), note('kept', { review_state: 'accepted' }),
];
const tally = (modelDeployment: string, acceptRateDisplay: string | null, pendingCount: number) => ({
  modelDeployment, status: 'available', reviewedCount: 30, acceptedCount: 21, rejectedCount: 9, pendingCount, acceptRate: null, acceptRateDisplay, meanFramesAnalyzed: acceptRateDisplay ? 12 : null,
});
const DRAFTS = [{ draftId: 'd1', behaviourKey: 'k1', athleteId: 'a1', state: 'open', createdAt: '2026-12-21T15:00:00.000Z' }];
const REFUSED = "Blocked: 1 of this athlete's guardians has withdrawn media consent.";

type Server = 'full' | 'empty' | 'fails' | 'waiting' | 'drafts';
let asked: string[] = [];
const originalFetch = global.fetch;
const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });

async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.clear();
  window.localStorage.setItem(LOOK_KEY, look === 'old' ? 'old' : 'try');
  asked = [];
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const sent = init?.body instanceof FormData ? JSON.stringify([...init.body.entries()].map(([key, value]) => [key, value instanceof File ? value.name : value])) : String(init?.body ?? '');
    asked.push(`${init?.method ?? 'GET'} ${url} ${init?.credentials} ${sent}`);
    const answer = (body: object, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
    if (url.endsWith('/auth/session')) return answer({ authenticated: true, role: 'coach', account_id: 'coach-1', organization_id: 'org-1' });
    if (server === 'waiting') return new Promise(() => {});
    if (server === 'fails') return answer({}, 500);
    const none = server === 'empty';
    if (url.includes('/video/list?') && url.includes('before_at')) return answer({ items: [clip('older', 'ready')], has_more: false });
    if (url.includes('/video/list')) return answer({ items: none ? [] : CLIPS, has_more: !none });
    if (url.includes('/video/clips')) return answer({ items: [] });
    if (url.includes('/review-link')) return answer({ url: 'https://film.example/held', title: 'Clip mine' });
    if (url.endsWith('/release')) return answer({ ok: true });
    if (url.endsWith('/upload')) return answer({ error: 'That file is too large.' }, 413);
    if (url.endsWith('/video/refused')) return answer({ error: REFUSED }, 409);
    if (/\/video\/\w+$/.test(url)) return answer({ stream_url: 'https://film.example/ready', title: 'Clip ready' });
    if (url.includes('/athletes/list')) return answer({ items: none ? [] : [{ athlete_id: 'a1', full_name: 'Ace Example' }] });
    if (url.includes('observation-projection')) return answer({ items: none ? [] : [{ id: 'o1', source: 'event', label: 'Film study completed', entity_type: null, entity_id: null, review_state: 'pending_review', created_at: '2026-12-20T00:00:00Z' }] });
    if (url.includes('/film-study/validation')) return answer({ summary: 'Coaches accepted 21 of 30.', validation: { minimumReviewed: 20, byDeployment: none ? [] : [tally('vision-a', '70%', 3), tally('vision-b', null, 0)] } });
    if (url.includes('/film-study/proposals')) return answer(init?.method ? { ok: true } : { proposals: none ? [] : NOTES });
    if (url.endsWith('/behaviour-drafts/d1')) return answer({}, 500);
    if (url.includes('/behaviour-drafts')) return server === 'drafts' ? answer({ drafts: DRAFTS }) : answer({ error: 'Pose drafts are not open here.' }, 403);
    if (url.includes('/compliance/rules')) return answer({ rules: none ? [] : [{ rule_id: 'r1', rule_name: 'Headgear on', severity: 'high' }] });
    if (url.includes('/compliance/violations')) return answer({ ok: true });
    if (url.includes('/shadow/video-analysis')) return answer({ status: 'failed', code: 'GUARDIAN_CONSENT_WITHDRAWN' }, 409);
    return answer({});
  }) as unknown as typeof fetch;
  render(<CoachVideoAnalysisPage />);
  await settle();
}

/** All the page says and offers, in order, and where the keyboard is. */
function read() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (walker.nextNode()) words.push(walker.currentNode.textContent ?? '');
  return {
    all: words.join(''),
    words: words.filter((one) => one.trim()),
    parts: [...document.body.querySelectorAll('main, a, button, h1, h2, h3, li, label, input, select, textarea, option, video, track, .badge, [role], [aria-label], [aria-labelledby], [data-testid], [data-row-key], [data-surface]')].map((one) => [
      one.tagName, (one as HTMLInputElement).value, ...['data-gate', 'id', 'for', 'href', 'type', 'accept', 'placeholder', 'role', 'aria-label', 'aria-labelledby', 'aria-disabled', 'aria-expanded', 'disabled', 'tabindex', 'data-testid', 'data-row-key', 'data-surface', 'src', 'controls', 'autoplay', 'kind'].map((name) => one.getAttribute(name)?.replace(/_r_\w+_/, 'react-id')), one.textContent,
    ]),
    keyboardOn: document.activeElement?.textContent,
    asked: [...asked],
  };
}
const press = (name: string, nth = 0) => async () => { const button = screen.getAllByRole('button', { name })[nth]; button.focus(); fireEvent.click(button); await settle(); };
const type = (label: RegExp | string, value: string, nth = 0) => async () => { fireEvent.change(screen.getAllByLabelText(label)[nth], { target: { value } }); };
const send = async () => {
  fireEvent.change(document.getElementById('video-file') as HTMLInputElement, { target: { files: [new File(['x'], 'new.mp4', { type: 'video/mp4' })] } });
  fireEvent.submit(document.querySelector('form') as HTMLFormElement);
  await settle();
};
const nothing = async () => {};
const inRoom = (name: string) => document.body.querySelector(`.${name}`);

beforeEach(() => { jest.spyOn(window, 'confirm').mockReturnValue(true); });
afterEach(() => { cleanup(); jest.restoreAllMocks(); global.fetch = originalFetch; window.localStorage.clear(); });

it('wears the new look where it is asked for, and none of it on a device that keeps the old one', async () => {
  await open('new', 'full');
  for (const part of ['room', 'table', 'clipboard', 'projector']) expect(inRoom(part)).not.toBeNull();
  await open('old', 'full');
  expect(document.body.querySelector('.room, .top, .screen, .ticket, .table, .can, .clipboard, .form, svg, [data-paper]')).toBeNull();
  expect(document.querySelectorAll('.mat-leather').length).toBeGreaterThan(5);
});

it.each<[string, Server, (() => Promise<void>)[], string]>([
  ['the room as it opens', 'full', [nothing], 'Showing the newest 5 videos. Older videos are not listed until you show them.'],
  ['a held clip watched, then released', 'full', [press('Watch first'), press('Release')], 'Clip mine'],
  ['a clip played, then closed', 'full', [press('Play'), press('Close')], 'Clip ready'],
  ['a clip refused, in the server\'s own words', 'full', [press('Play', 1)], REFUSED],
  ['a Film Study request refused for consent', 'full', [press('Request Film Study')], 'Film Study refused: a guardian has withdrawn media consent for an athlete in this video.'],
  ['a clip\'s tags', 'full', [press('Tags'), press('Close tags')], 'Clip theirs'],
  ['older film, to the last page', 'full', [press('Show older')], 'Clip older'],
  ['an upload with no file, then one refused', 'full', [press('Upload Video'), type('Title', 'New clip'), send], 'That file is too large.'],
  ['a note accepted, and one turned down', 'full', [press('Accept'), press('Reject')], 'Seen kept.'],
  ['a correction without words, then with them', 'full', [press('Correct'), type(/^Corrected observation/, 'Said better.'), press('Correct')], 'Seen one.'],
  ['a note escalated', 'full', [press('Escalate to Compliance'), type(/^Compliance rule this breaks/, 'r1'), press('Escalate to Compliance')], 'This observation still needs its own verdict.'],
  ['something the model missed', 'full', [press('Add to review queue'), type('Athlete', 'a1'), type('Video session', 'ready'), type(/^What did you see/, 'Chin up.'), press('Add to review queue')], 'Record Something The Model Missed'],
  ['notes held back for a pose draft', 'drafts', [nothing, press('Read pose drafts again')], 'could not be checked, so none are shown here.'],
  ['nothing on file', 'empty', [nothing], 'No videos uploaded yet.'],
  ['reads that failed', 'fails', [nothing], 'The video library could not be read, so this cannot say whether there is footage to record against.'],
  ['reads still out', 'waiting', [nothing], 'Checking for open pose drafts.'],
])('says, offers, asks for and focuses the same: %s', async (_what, server, steps, mustSay) => {
  const run = async (look: 'old' | 'new') => {
    await open(look, server);
    const after = [];
    for (const step of steps) { await step(); after.push(read()); }
    return after;
  };
  const old = await run('old');
  expect(old.at(-1)?.all).toContain(mustSay);
  expect(await run('new')).toEqual(old);
});

it('never takes a failed read for an empty table or an empty queue', async () => {
  await open('new', 'fails');
  expect(inRoom('table')?.textContent).toContain('Failed to load video library');
  expect(document.body.textContent).not.toMatch(/No videos uploaded yet|No Film Study observations awaiting review|No accepted notes yet/);
});

it('shows an empty screen, which says and offers nothing, until a clip is on it and after it is closed', async () => {
  await open('new', 'full');
  const blank = inRoom('blank');
  expect([blank?.getAttribute('aria-hidden'), blank?.textContent]).toEqual(['true', '']);
  expect(blank?.querySelector('a, button, video, img, [tabindex], [role]')).toBeNull();
  expect(inRoom('projector')?.getAttribute('aria-hidden')).toBe('true');
  expect(inRoom('lit')).toBeNull();
  await press('Play')();
  expect([inRoom('blank'), inRoom('lit') === null]).toEqual([null, false]);
  const video = document.querySelector('video') as HTMLVideoElement;
  expect([video.autoplay, video.controls, video.className]).toEqual([false, true, 'picture']);
  expect([...(video.parentElement as HTMLElement).children].map((one) => one.className)).toEqual(['roller', 'picture']);
  await press('Close')();
  expect(inRoom('blank')).not.toBeNull();
});

it('tapes shut only what is held, opens only what is released, and says which in words', async () => {
  await open('new', 'full');
  const cans = [...document.querySelectorAll('[data-row-key]')].map((can) => [can.getAttribute('data-row-key'), can.className, can.querySelector('.badge')?.textContent]);
  expect(cans).toEqual([
    ['mine', 'can sealed', '▲Held for review'], ['theirs', 'can sealed', '▲Held for review'],
    ['ready', 'can open', '✓Released'], ['refused', 'can open', '✓Released'], ['scan', 'can', '◉processing'],
  ]);
});

it('draws nothing over a picture, and keeps the keyboard clear of the app\'s bars', () => {
  const sheet = readFileSync(path.join(__dirname, 'BackRoom.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  expect(sheet).toMatch(/\n\.picture \{ display: block; width: 100%; max-height: 68vh; border: [^;}]+; border-width: [^;}]+; background: #000000; \}/);
  expect(sheet.match(/\.picture\b/g)).toHaveLength(1);
  expect(sheet).not.toMatch(/\bvideo\b/);
  // What is drawn with a ::before or ::after, none of it in the box with the picture.
  const drawn = new Set([...sheet.matchAll(/([.\w-]+)::(?:before|after)/g)].map(([, one]) => one));
  expect([...drawn].sort()).toEqual(['.can', '.clipboard', '.needle', '.open', '.sealed', '.ticket', '.top.lit']);
  expect([...sheet.matchAll(/z-index: ([-\d]+)/g)].map(([, one]) => one)).toEqual(['-1']);
  expect(sheet).toMatch(/\n\.blank \{ display: none; \}/);
  // Measured: the app's bar is up to 210px deep for a coach.
  expect(sheet.match(/scroll-margin[^;}]*/g)).toEqual(['scroll-margin-block: min(230px, 60vh) min(130px, 20vh)']);
});
