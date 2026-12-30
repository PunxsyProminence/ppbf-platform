/**
 * @jest-environment jsdom
 */

// MARKING A CLIP IN BOTH LOOKS, through the page itself (issue #3131): one server, two drawings, the same words, controls,
// notices, requests (in order, with what they carry) and roles. On the bench (MarkBench.module.css) a word stands where the
// press it answers was made, and stays with it. How the page itself works is page.test.tsx, which wears the new look.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';
import { BODY_POINTS_0_4 } from '@/src/server/pilot/calibration/ontology';

import ClipAnnotationPage from './page';

/** Who the page says may be there: it is compared, not waved through. */
let mockGates: string[] = [];
jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => { mockGates.push(allowedRoles.join(',')); return children; },
}));
jest.mock('@/components/roleSession', () => ({ ...jest.requireActual('@/components/roleSession'), getRoleSessionSnapshot: () => mockSession }));
const mockSession = { role: 'coach', displayName: 'Coach Sample' };

const C = '/api/pilot/calibration';
const T = '/api/pilot/teach-shadow';
type Answer = object | 'waits' | 'lost' | { status: number; body: object };
type Server = Record<string, Answer | Answer[]>;
const no = (error: string, status = 409): Answer => ({ status, body: { error } });

const event = (event_id: string, event_class: string, more: object = {}) => ({
  event_id, event_class, actor_track: 'fighter_1', opponent_track: null, start_ms: 5000, end_ms: 5600, contact_ms: 5300, peak_ms: null, physical_hand: 'left', hand_role: 'lead', stance: null,
  punch_type: 'lead_straight', target_zone: 'head', contact_result: 'clean_target_contact', contact_zone: 'head', defense_type: null, visibility: 'clear', certainty: 'certain', combination_group: null,
  sequence_order: null, counter_against_event_id: null, defends_against_event_id: null, received_from_event_id: null, ...more,
});
const EVENTS = [event('e1', 'punch'), event('e2', 'received_punch', { actor_track: 'fighter_2', received_from_event_id: 'e1' }), event('e3', 'defense', { actor_track: 'fighter_2', start_ms: 7000, end_ms: 7600, contact_ms: null, defense_type: 'slip', contact_result: null })];
const moment = (body_moment_id: string, moment_slot: string, observation_ms: number) => ({
  body_moment_id, event_id: 'e1', moment_slot, moment_kind: moment_slot, observation_ms, event_start_ms: 5000, event_end_ms: 5600, lead_side: 'orthodox', guard_type: null, source_frame_width_px: null, source_frame_height_px: null,
  points: [{ body_point_id: 'p1', point_code: 'nose', state: 'placed', x_norm: 0.4, y_norm: 0.2 }, { body_point_id: 'p2', point_code: 'chin', state: 'not_visible', x_norm: null, y_norm: null }],
});
const BODY = { expected_points: [...BODY_POINTS_0_4], moments: [moment('m1', 'start', 5000), moment('m2', 'end', 5600)], stance_labels: [{ event_id: 'e1', stance_type: 'other' }], missing: ['e1: middle moment', 'e3: start moment'] };
const PROJECT = { calibration_project_id: 'p-1', name: 'Round 1', ontology_version: 'boxing-ontology-0.5', status: 'active' };
const CLIP = { calibration_clip_id: 'c-1', calibration_project_id: 'p-1', video_session_id: 'v-1', athlete_id: null, clip_code: 'C-01', start_ms: 4000, end_ms: 10_000, primary_sampling_reason: 'combination', playable: true };
const SET = { annotation_set_id: 's-1', calibration_clip_id: 'c-1', annotator_account_id: 'x', ontology_version: 'boxing-ontology-0.5', status: 'in_progress', submitted_at: null, pass_number: 1 };
const work = (set: object | null, events: object[] = EVENTS, project: object = PROJECT) => ({ project, clip: CLIP, set, events });
const OPEN: Server = {
  [`${T}/labelling-mode`]: { status: 401, body: {} }, [`${C}/projects`]: { projects: [PROJECT] }, [`${C}/clips`]: { clips: [CLIP, { ...CLIP, calibration_clip_id: 'c-2', clip_code: 'C-02' }] },
  [`GET ${C}/annotation-set`]: work(SET), [`${T}/footage/v-1/stream`]: { stream_url: 'https://blob.example/a' }, [`${C}/body-points`]: BODY,
};

let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });
async function open(look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look);
  asked = []; mockGates = [];
  const turns: Record<string, number> = {};
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const method = init?.method ?? 'GET';
    asked.push(`${method} ${url} ${String(init?.body ?? '')}`);
    const at = url.split('?')[0];
    const key = `${method} ${at}` in server ? `${method} ${at}` : at;
    const given = server[key];
    if (given === undefined) throw new Error(`nobody answers ${method} ${url}`);
    const turn = turns[key] ?? 0; turns[key] = turn + 1;
    const how = Array.isArray(given) ? given[Math.min(turn, given.length - 1)] : given;
    if (how === 'waits') return new Promise(() => {});
    if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
    const { status, body } = 'body' in (how as object) && 'status' in (how as object) ? how as { status: number; body: object } : { status: 200, body: how as object };
    return Promise.resolve({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
  }) as unknown as typeof fetch;
  const { container } = render(<ClipAnnotationPage />);
  await settle();
  return container;
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const pick = async (label: string | RegExp, value: string, nth = 0) => { fireEvent.change(screen.getAllByLabelText(label)[nth], { target: { value } }); await settle(); };
const openClip = async () => { await pick('Calibration project', 'p-1'); await pick('Clip', 'c-1'); };
const markStart = async () => { await openClip(); await press('Mark start'); };
const row = (code: string) => screen.getByTestId('body-point-list').querySelector(`[data-point-code="${code}"]`) as HTMLElement;
const notVisible = async (code: string) => { fireEvent.click(within(row(code)).getByRole('button', { name: 'Not visible' })); await settle(); };

/** Every word with the kind of part it stands in, every control with its state, and every message, as a reader has them. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, option, summary')].map((one) => [
    one.tagName, one.id, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('aria-pressed'), one.getAttribute('min'), one.getAttribute('max'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const says = [...box.querySelectorAll('[role="alert"], [role="status"], [role="alertdialog"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`).sort();
  const labels = [...box.querySelectorAll('label')].map((one) => [one.textContent, one.getAttribute('for')]);
  const lists = [...box.querySelectorAll('ul, ol, table')].map((one) => [one.tagName, one.querySelectorAll('li, tr').length]);
  // A message may stand elsewhere on the bench; every other word is in the order it was.
  const order = words.filter((one) => !says.some((said) => said.includes(one.slice(one.indexOf(' ') + 1))));
  return { words: [...words].sort(), order, offers, says, labels, lists, asked: [...asked], gates: [...new Set(mockGates)] };
}
/** Words with no ground of their own under them: the wall is a dark mat with pale lines, and nothing is read off it. */
const onTheWall = (box: HTMLElement) => [...box.querySelectorAll('*')]
  .filter((one) => [...one.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()))
  .filter((one) => !one.closest('[data-paper], .bench, .bed, .alert, .btn')).map((one) => one.textContent);
async function bothWays(server: Server, then: () => Promise<void> | void = openClip) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, server);
    await then();
    expect(box.querySelector('.room') !== null).toBe(look === 'new');
    if (look === 'new') expect(onTheWall(box)).toEqual([]);
    seen.push(told(box));
  }
  expect(seen[0].words.length).toBeGreaterThan(2);
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}
/** The part of the page a message stands in, by its heading. */
const beside = (words: string) => {
  const said = screen.getByText(words);
  return (said.closest('li') ?? said.closest('section'))?.textContent ?? 'the page';
};

const into = jest.fn();
beforeEach(() => {
  into.mockClear();
  Element.prototype.scrollIntoView = function sight(this: Element) { into(this.textContent); };
  HTMLMediaElement.prototype.pause = jest.fn();
});
afterEach(() => { cleanup(); jest.restoreAllMocks(); window.localStorage.clear(); delete (Element.prototype as Partial<Element>).scrollIntoView; });

describe('says, offers and asks for what the old look does', () => {
  it('a clip with events, marks, a moment open, a form open and a warning open', async () => {
    const seen = await bothWays(OPEN, async () => { await markStart(); await press('Add punch'); await press('Delete'); await press('Remove start moment'); });
    expect(seen.gates).toEqual(['coach,admin']);
    expect(seen.asked.map((one) => one.split('?')[0].trim())).toEqual([`GET ${T}/labelling-mode`, `GET ${C}/projects`, `GET ${C}/clips`, `GET ${C}/annotation-set`, `GET ${T}/footage/v-1/stream`, `GET ${C}/body-points`, `GET ${C}/body-points`]);
    expect(seen.says.join('\n')).toMatch(/alertdialog This punch holds body-point marks4 points on 2 moments, and its stance type\./);
    expect(seen.words).toEqual(expect.arrayContaining(['H2 New punch', 'BUTTON Yes, remove it and its ', 'BUTTON Placing', 'BUTTON Mark contact at playhead', 'P  still to mark · listed under Body points']));
    expect(seen.offers.length).toBeGreaterThan(150);
  });
  it.each([
    ['studies on their way', { ...OPEN, [`${C}/projects`]: 'waits' }, () => {}, /Study and clip/],
    ['no study yet', { ...OPEN, [`${C}/projects`]: { projects: [] } }, () => {}, /No study yet\. Studies are made on/],
    ['studies that were refused', { ...OPEN, [`${C}/projects`]: no('The studies are off.', 500) }, () => {}, /The studies are off\./],
    ['studies that could not be read', { ...OPEN, [`${C}/projects`]: 'lost' }, () => {}, /The studies could not be read\. Reload and try again\./],
    ['a study with no clips', { ...OPEN, [`${C}/clips`]: { clips: [] } }, () => pick('Calibration project', 'p-1'), /This study has no clips yet\./],
    ['clips that were refused', { ...OPEN, [`${C}/clips`]: no('The clips are off.', 500) }, () => pick('Calibration project', 'p-1'), /The clips are off\./],
    ['a clip that was refused', { ...OPEN, [`GET ${C}/annotation-set`]: no('Not this clip.', 403) }, openClip, /Not this clip\./],
    ['a clip nobody opened a set on', { ...OPEN, [`GET ${C}/annotation-set`]: work(null, []) }, openClip, /You have not opened a set for this clip\./],
    ['a set with nothing in it', { ...OPEN, [`GET ${C}/annotation-set`]: work(SET, []), [`${C}/body-points`]: { ...BODY, moments: [], stance_labels: [], missing: [] } }, openClip, /No events recorded yet\. An empty set is a real reading/],
    ['footage that was refused', { ...OPEN, [`${T}/footage/v-1/stream`]: no('Not found.', 404) }, openClip, /Load fresh footage/],
    ['marks that could not be read', { ...OPEN, [`${C}/body-points`]: no('Marks are off.', 500) }, openClip, /Body points could not be read[\s\S]*Marks are off\./],
    ['a submitted pass', { ...OPEN, [`GET ${C}/annotation-set`]: work({ ...SET, status: 'submitted', submitted_at: '2026-12-01T12:00:00Z', pass_number: 2 }) }, openClip, /Re-mark this clip blind/],
    ['a pass under older words', { ...OPEN, [`GET ${C}/annotation-set`]: work({ ...SET, status: 'submitted' }, EVENTS, { ...PROJECT, ontology_version: 'boxing-ontology-0.6' }) }, openClip, /so it cannot be re-marked\./],
    ['a set with no body points, and its form', { ...OPEN, [`GET ${C}/annotation-set`]: work({ ...SET, ontology_version: 'boxing-ontology-0.1' }) }, async () => { await openClip(); await press('Edit'); }, /Replace event[\s\S]*Actor \(which fighter\)[\s\S]*Peak \(ms, video time\)/],
    ['a received punch being corrected', OPEN, async () => { await openClip(); await press('Edit', 1); }, /Who was hit[\s\S]*From which punch/],
  ] as [string, Server, () => Promise<void> | void, RegExp][])('with %s', async (_what, server, then, says) => {
    const seen = await bothWays(server, then);
    expect(document.body.textContent).toMatch(says);
    if (/refused|could not|on their way/.test(_what)) expect(seen.words.join()).not.toMatch(/No study yet|has no clips yet|No events recorded yet/);
  });
  it.each([
    ['somebody labelling', 'Coach Sample', async () => { await openClip(); }, 'P Labelling: Coach Sample · ends in 37 minutes'],
    ['nobody chosen', null, () => {}, 'H1 Choose who is labelling'],
  ] as [string, string | null, () => Promise<void> | void, string][])('on the labelling tablet with %s, and asks no role gate', async (_what, display_name, then, says) => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-30T12:00:00.000Z'));
    const seen = await bothWays({ ...OPEN, [`${T}/labelling-mode`]: { mode: 'labelling', display_name, ends_at: '2026-12-30T12:37:00.000Z', picker: [] } }, then);
    expect(seen.words).toContain(says);
    expect(seen.gates).toEqual([]);
    expect(seen.offers.filter((one) => one.startsWith('A|')).map((one) => one.split('|')[3])).toEqual(['/teach-shadow/labelling']);
  });
  it('a point marked, a moment opened, removed and closed, a side and a stance picked, an event saved and removed, and the sealing', async () => {
    const server: Server = {
      ...OPEN, [`${C}/body-points`]: { ...BODY, missing: [] }, [`PUT ${C}/body-points/points`]: { points: BODY.moments[0].points }, [`DELETE ${C}/body-points/points`]: { ok: true }, [`POST ${C}/body-points/moments`]: { moment: BODY.moments[0] },
      [`PUT ${C}/body-points/moments`]: { moment: BODY.moments[0] }, [`DELETE ${C}/body-points/moments`]: { ok: true }, [`PUT ${C}/body-points/stance`]: { ok: true }, [`${C}/events`]: { ok: true }, [`${C}/annotation-set/submit`]: { set: { ...SET, status: 'submitted' } },
    };
    const seen = await bothWays(server, async () => {
      await markStart(); await notVisible('neck'); await press('Undo last placement'); await press('Clear'); await pick('Lead side at this moment', 'southpaw'); await pick('Stance type (once per event)', 'unknown', 1);
      await press('Close this moment'); await press('Open middle (at contact)'); await press('Remove end moment'); await press(/^Yes, remove it/); await press('Add defense'); await press('Save event'); await press('Delete', 2);
      await press('Submit annotation set'); await press(/^Yes, submit/);
    });
    const writes = seen.asked.filter((one) => !one.startsWith('GET')).map((one) => one.split(' ').slice(0, 2).join(' ').replace(C, ''));
    expect(writes).toEqual(['PUT /body-points/points', 'DELETE /body-points/points', 'DELETE /body-points/points', 'PUT /body-points/moments', 'PUT /body-points/stance', 'POST /body-points/moments', 'DELETE /body-points/moments', 'POST /events', 'DELETE /events', 'POST /annotation-set/submit']);
    expect(seen.says).toContain('status Submitted. This set is now read-only and cannot be reopened.');
  });
});

describe('the picture is as it was', () => {
  it('has nothing on it or round it but the marks, and no still of it anywhere', async () => {
    const box = await open('new', OPEN);
    await markStart();
    const video = screen.getByTestId('calibration-player');
    expect([video.className, video.getAttribute('style'), video.getAttribute('poster'), video.getAttribute('controls')]).toEqual(['', null, null, null]);
    expect([...(video.parentElement as HTMLElement).children].filter((one) => one !== video && one.getAttribute('data-testid') !== 'body-point-canvas')).toEqual([]);
    // The marks keep the inks they had on the old sheet: those of paper.
    expect(video.parentElement?.getAttribute('data-paper')).toBe('true');
    expect(box.querySelectorAll('img, picture, canvas, [style*="url"]')).toHaveLength(0);
  });
});

describe('a word stands where the press it answers was made', () => {
  const REFUSES: Server = { ...OPEN, [`${C}/body-points/points`]: no('No such mark.'), [`${C}/body-points/moments`]: no('No such moment.'), [`${C}/body-points/stance`]: no('No such stance.'), [`${C}/events`]: no('No such event.'), [`${C}/body-points`]: { ...BODY, missing: [] }, [`${C}/annotation-set/submit`]: no('Not yet.') };
  it('a refused point with that point, a refused side in that moment, a refused stance and a refused removal with their event', async () => {
    await open('new', REFUSES);
    await markStart();
    await notVisible('neck');
    expect(row('neck').textContent).toContain('No such mark.');
    await pick('Lead side at this moment', 'southpaw');
    expect(beside('No such moment.')).toContain('Marking Fighter 1, start moment');
    expect(screen.queryByText('No such mark.')).toBeNull();
    await pick('Stance type (once per event)', 'unknown', 1);
    expect(beside('No such stance.')).toContain('received punch at 0:05.000 (Fighter 2)');
    await press('Delete', 2);
    expect(beside('No such event.')).toMatch(/^defense · 0:07\.000/);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });
  it('a refusal is never seen on another moment, or under another form', async () => {
    await open('new', REFUSES);
    await markStart();
    await notVisible('neck');
    await press('Mark end');
    expect(row('neck').textContent).not.toContain('No such mark.');
    expect(screen.getByText('No such mark.').closest('section, li')).toBeNull();
    await press('Add defense'); await press('Save event');
    const form = () => screen.getByRole('heading', { name: 'New defense' }).closest('section');
    expect(form()?.nextElementSibling?.textContent).toContain('No such event.');
    await press('Add defense');
    expect(form()?.nextElementSibling?.textContent).not.toContain('No such event.');
    expect(screen.getByText('No such event.')).toBeTruthy();
  });
  it('a notice from before does not walk over to the next press', async () => {
    await open('new', { ...REFUSES, [`DELETE ${C}/body-points/moments`]: { ok: true } });
    await openClip();
    await press('Remove end moment'); await press(/^Yes, remove it/);
    expect(beside('Moment removed, with its points.')).toContain('punch at 0:05.000 (Fighter 1)');
    await pick('Stance type (once per event)', 'unknown', 1);
    expect(beside('No such stance.')).toContain('(Fighter 2)');
    expect(beside('Moment removed, with its points.')).toContain('punch at 0:05.000 (Fighter 1)');
  });
  it('a refused sealing stands at the sealing, and a clip that could not be opened at the head of the page', async () => {
    await open('new', REFUSES);
    await openClip();
    await press('Submit annotation set'); await press(/^Yes, submit/);
    expect(screen.getByRole('heading', { name: 'Submit' }).closest('section')?.nextElementSibling?.textContent).toContain('Not yet.');
    const box = await open('new', { ...OPEN, [`GET ${C}/annotation-set`]: no('Not this clip.', 403) });
    await openClip();
    expect(box.querySelector('header')?.nextElementSibling?.textContent).toContain('Not this clip.');
  });
  it('is brought into sight when it is not, and never for somebody who has moved on', async () => {
    await open('new', REFUSES);
    await openClip();
    jest.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: -400, bottom: -300, left: 0, right: 0, width: 0, height: 100, x: 0, y: -400, toJSON: () => ({}) });
    await press('Delete', 2);
    expect(into).toHaveBeenCalledTimes(1);
    expect(into).toHaveBeenCalledWith(expect.stringContaining('No such event.'));
    into.mockClear();
    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[2]);
    fireEvent.wheel(window);
    await settle();
    expect(screen.getByText('No such event.')).toBeTruthy();
    expect(into).not.toHaveBeenCalled();
  });
});
