/**
 * @jest-environment jsdom
 */

// THE FIVE PAGES OF TEACH SHADOW IN BOTH LOOKS, through the pages themselves (issue #3131): one server, two drawings,
// the same words, controls, notices, requests and roles. The new one is the wrapping bench (bench.tsx).

import type { ComponentType, ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import LabelAgreementPage from './agreement/page';
import CutStudyClipPage from './cut/page';
import TrainingExportPage from './export/page';
import LabellingPage from './labelling/page';
import TeachShadowHomePage from './page';

/** Who the page says may be there: it is compared, not waved through. */
let mockGates: string[] = [];
jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => { mockGates.push(allowedRoles.join(',')); return children; },
}));
jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { children: ReactNode; allowedRoles: string[] }) => { mockGates.push(allowedRoles.join(',')); return children; },
}));
jest.mock('@/components/usePilotSession', () => ({
  ...jest.requireActual('@/components/usePilotSession'),
  usePilotSession: () => ({ role: 'coach', loading: false }),
}));
jest.mock('@/components/roleSession', () => ({
  ...jest.requireActual('@/components/roleSession'),
  getRoleSessionSnapshot: () => mockSession,
}));
const mockSession = { role: 'coach', displayName: 'Coach Sample' };
const mockLeft: string[] = [];
jest.mock('@/components/labellingModeClient', () => ({
  ...jest.requireActual('@/components/labellingModeClient'),
  leaveLabelling: (to = '/login') => { mockLeft.push(to); },
}));

const T = '/api/pilot/teach-shadow';
const C = '/api/pilot/calibration';
type Answer = object | 'waits' | { status: number; body: object };
type Server = Record<string, Answer | Answer[]>;
const no = (error: string, status = 409): Answer => ({ status, body: { error } });

const cell = (punch_type: string, events: number, clips = events) => ({ punch_type, stance: null, events, clips });
const COVERAGE = {
  capture: { recording_sessions: 5, capture_takes: 19, captured_files: 37, takes_with_multiple_files: 11 },
  refused: { files: 8, awaiting_human_review: 3, by_reason: [{ reason: 'CONTENT_SCREEN_REFUSED', files: 8 }] },
  clips_cut: 64,
  versions: [
    {
      ontology_version: 'boxing-ontology-0.4', role: 'new_studies', submitted_sets: 41, clips_with_two_submitted_sets: 17, adjudications: 9, gold_records: 13, gold_candidates: 6, stance_split: false,
      punch_evidence: [cell('lead_straight', 412, 57), cell('lead_hook', 6, 3), ...['rear_hook', 'rear_uppercut', 'overhand', 'a', 'b', 'c', 'd', 'e'].map((one) => cell(one, 0))],
      defense_evidence: [{ defense_type: 'slip', events: 28, clips: 14 }],
    },
    { ontology_version: 'boxing-ontology-0.1', role: 'finishing', submitted_sets: 22, clips_with_two_submitted_sets: 5, adjudications: 2, gold_records: 1, gold_candidates: 0, stance_split: true, punch_evidence: [], defense_evidence: [] },
  ],
  vocabulary: { punch_types: ['lead_straight', 'lead_hook'], defense_types: ['slip', 'roll'], stances: ['orthodox', 'southpaw'] },
};
const heldTake = (video_session_id: string, more: object = {}) => ({ video_session_id, file_name: `${video_session_id}.webm`, take_number: 3, camera_view: 'front', status: 'quarantined', scan_state: 'held', releasable: true, refused_by_scan: false, ...more });
const HELD = [heldTake('h-1'), heldTake('h-2'), heldTake('h-3', { status: 'infected', releasable: false }), heldTake('h-4', { releasable: false, refused_by_scan: true, take_number: null, camera_view: null }), heldTake('h-5', { releasable: false })];
const take = (video_session_id: string, more: object = {}) => ({ video_session_id, file_name: `${video_session_id}.webm`, take_number: 2, camera_view: 'side', created_at: '2026-12-01T12:00:00Z', status: 'clean', clips_cut: 0, clips_labelled: 0, archived: false, archive_reason: null, capture_take_id: `take-${video_session_id}`, training_context: 'mitts', marks: null, file_facts: { cameraAngle: null, syncCueMs: null }, ...more });
const RELEASED = [take('r-1'), take('r-2', { clips_cut: 1 }), take('r-3', { clips_cut: 4, clips_labelled: 2 }), take('r-4', { archived: true, archive_reason: 'Bad take.' })];
const PROJECTS = [{ calibration_project_id: 'p-1', name: 'Round 1', ontology_version: 'boxing-ontology-0.4', status: 'active' }, { calibration_project_id: 'p-2', name: 'Old round', ontology_version: 'boxing-ontology-0.0', status: 'active' }];

const HOME: Server = { [`${T}/coverage`]: { coverage: COVERAGE }, [`${T}/held`]: { items: HELD }, [`${T}/released`]: { items: RELEASED }, [`${T}/labeller-pin`]: { has_pin: false, display_name: null, set_at: null } };
const CUT: Server = { [`${T}/released`]: { items: RELEASED, marks_available: true }, [`${C}/projects`]: { projects: PROJECTS, annotatable_ontology_versions: ['boxing-ontology-0.4'] }, [`${T}/footage/r-2/stream`]: { stream_url: 'https://blob.example/a' } };

const rate = (count: number, denominator = 40, denominatorKind = 'actions compared') => ({ count, denominator, denominatorKind, rate: count / denominator });
const REPORT = {
  project_name: 'Round 1', status: 'available', comparison_count: 12, minimum_comparisons: 10, matching_window_ms: 80, clip_progress: { total_clips: 20, still_to_do_count: 6, left_out_count: 2 },
  report: {
    disagreementCounts: { BOUNDARY: 22, PUNCH_TYPE: 3, CERTAINTY: 0 }, disagreementRates: { BOUNDARY: rate(22), PUNCH_TYPE: rate(3), CERTAINTY: rate(0) },
    boundaryDeltas: { start_ms: { count: 9, medianAbsoluteMs: 120 }, contact_ms: { count: 1, medianAbsoluteMs: 95 }, end_ms: { count: 0, medianAbsoluteMs: null } },
    unknownRate: rate(4, 300, 'values'), hedgedCertaintyRate: rate(6, 80, 'actions'), adjudicationRate: rate(5, 27, 'actions'),
  },
};
const NOTHING = { clipsCompared: 0, readingPairs: 0, matchedEvents: 0, middleReadDifferently: 0, markedAtDifferentTimes: 0, momentsOnOneSideOnly: 0, cells: [] };
const POINT = { momentSlot: 'start', pointCode: 'lead_wrist', pointPairs: 12, measured: 11, clipsMeasured: 11, agreedNotVisible: 1, visibilityDisagreements: 2, notMeasured: 0, medianError: 0.043, p90Error: 0.12 };
const points = (two_coaches: object) => ({ agreement: { minimumClips: 10, momentToleranceMs: 80, kinds: { same_coach_remarked: NOTHING, two_coaches } } });
const MEASURED = { ...NOTHING, clipsCompared: 12, readingPairs: 12, matchedEvents: 30, middleReadDifferently: 2, cells: [POINT] };
const AGREE: Server = { [`${C}/projects`]: { projects: [PROJECTS[0]] }, [`${C}/qa-report`]: REPORT, [`${C}/body-points/agreement`]: points(MEASURED) };

const EXPORTS = [{ export_id: 'export-made-up', exported_at: '2026-12-01T12:00:00Z', ontology_versions: ['boxing-ontology-0.4'], files_by_split: { train: 12, validation: 3, test: 4 }, footage_withdrawn_since: true, no_longer_confirmed_adults_only: false, held_out_since_in_training: true }];
const EXPORT: Server = { [`${T}/training-exports`]: { exports: EXPORTS }, [`${C}/held-out-boxers`]: { boxers: [{ boxer: 'Boxer A', held_out_at: '2026-11-01T12:00:00Z' }] }, [`${T}/boxer-groups`]: { available: true, boxers: [{ boxer_group_id: 'g-1', label: 'Boxer B', last_filmed_at: null }] } };

const MODE = { mode: 'labelling', display_name: 'Coach Sample', ends_at: '2026-12-30T12:37:00.000Z', picker: [{ account_id: 'a-1', display_name: 'Coach Sample' }, { account_id: 'a-2', display_name: 'Coach Other' }] };
const TABLET: Server = { [`${T}/labelling-mode`]: MODE };

let asked: string[] = [];
const settle = () => act(async () => { for (let i = 0; i < 30; i += 1) await Promise.resolve(); });

async function open(Page: ComponentType, look: 'old' | 'new', server: Server) {
  cleanup();
  window.localStorage.setItem(LOOK_KEY, look);
  asked = []; mockGates = []; mockLeft.length = 0;
  const turns: Record<string, number> = {};
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    const url = String(input).replace(/^https?:\/\/[^/]+/, '');
    const method = init?.method ?? 'GET';
    // The four digits of a PIN are never written down, not even here.
    asked.push(`${method} ${url} ${String(init?.body ?? '').replace(/"pin":"\d+"/, '"pin":"four digits"')}`);
    const at = url.split('?')[0];
    const key = `${method} ${at}` in server ? `${method} ${at}` : at;
    const given = server[key];
    if (given === undefined) throw new Error(`nobody answers ${method} ${url}`);
    const turn = turns[key] ?? 0; turns[key] = turn + 1;
    const how = Array.isArray(given) ? given[Math.min(turn, given.length - 1)] : given;
    if (how === 'waits') return new Promise(() => {});
    const { status, body } = 'body' in (how as object) && 'status' in (how as object) ? how as { status: number; body: object } : { status: 200, body: how as object };
    return Promise.resolve({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
  }) as unknown as typeof fetch;
  const { container } = render(<Page />);
  await settle();
  return container;
}
const press = async (name: string | RegExp, nth = 0) => { fireEvent.click(screen.getAllByRole('button', { name })[nth]); await settle(); };
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** Every word with the kind of part it stands in, every control with its state, and every message, as a reader has them. */
function told(box: HTMLElement) {
  const words: string[] = [];
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent?.trim()) words.push(`${walker.currentNode.parentElement?.tagName} ${walker.currentNode.textContent}`);
  const offers = [...box.querySelectorAll('a, button, input, select, option, summary')].map((one) => [
    one.tagName, one.id, one.getAttribute('aria-label') ?? one.textContent, one.getAttribute('href'), one.getAttribute('placeholder'), one.getAttribute('aria-expanded'), (one as HTMLInputElement).value, (one as HTMLInputElement).disabled,
  ].join('|'));
  const says = [...box.querySelectorAll('[role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')} ${one.textContent}`);
  const lists = [...box.querySelectorAll('ul, dl, table')].map((one) => [one.getAttribute('aria-label'), one.children.length]);
  return { words, offers, says, lists, asked: [...asked], gates: [...new Set(mockGates)], left: [...mockLeft] };
}
/** `moved`: a refusal stands beside what was refused, so only the order of the words may differ. */
async function bothWays(Page: ComponentType, server: Server, then: () => Promise<void> | void = () => {}, moved = false) {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(Page, look, server);
    expect(box.querySelector('.room') !== null).toBe(look === 'new');
    await then();
    const one = told(box);
    expect(one.words.length).toBeGreaterThan(2);
    if (look === 'new') expect(onTheWall(box)).toEqual([]);
    seen.push(moved ? { ...one, words: [...one.words].sort(), says: [...one.says].sort() } : one);
  }
  expect(seen[1]).toEqual(seen[0]);
  return seen[1];
}
/** Words with no ground of their own under them: the wall is a dark mat with pale lines, and nothing is read off it. */
const onTheWall = (box: HTMLElement) => [...box.querySelectorAll('*')]
  .filter((one) => [...one.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()))
  .filter((one) => { const ground = one.closest('[data-paper], .bench, .mat-leather, .alert, .btn, .under'); return !ground || ground.matches('.under'); })
  .map((one) => one.textContent); // `.under` hangs below its length of tape, on the wall: what stands in it brings its own ground.

const into = jest.fn();
beforeEach(() => {
  jest.useFakeTimers({ now: Date.parse('2026-12-30T12:00:00.000Z') });
  into.mockClear();
  Element.prototype.scrollIntoView = function sight(this: Element) { into(this.textContent); };
});
afterEach(() => { cleanup(); jest.useRealTimers(); jest.restoreAllMocks(); window.localStorage.clear(); delete (Element.prototype as Partial<Element>).scrollIntoView; });

describe('the front of the room says, offers and asks for what the old look does', () => {
  const reads = ['coverage', 'held', 'released'].map((one) => `GET ${T}/${one} `);
  it('loaded: the thinnest punches, the held takes, the counts and the footage', async () => {
    const seen = await bothWays(TeachShadowHomePage, HOME);
    expect(seen.gates).toEqual(['coach,admin']);
    expect(seen.asked.slice().sort()).toEqual([...reads, `GET ${T}/labeller-pin `].sort());
    expect(seen.words.join('\n')).toMatch(/A scanner found malware in this file\. It cannot be released by anyone\./);
    expect(seen.words.join('\n')).toMatch(/Your Labelling PIN[\s\S]*Labelling Tablet/);
    expect(seen.offers.filter((one) => one.startsWith('A|')).length).toBeGreaterThan(7);
  });
  it.each([
    ['nothing there yet', { ...HOME, [`${T}/held`]: { items: [] }, [`${T}/released`]: { items: [] } }, 'P Nothing is waiting. Footage the content screen clears on its own never appears here — only takes it could not decide about.'],
    ['nothing answered yet', { ...HOME, [`${T}/coverage`]: 'waits', [`${T}/held`]: 'waits', [`${T}/released`]: 'waits' }, 'P Reading held footage…'],
    ['every read refused', { ...HOME, [`${T}/coverage`]: no('No figures.'), [`${T}/held`]: no('No queue.'), [`${T}/released`]: no('No list.') }, 'P No list.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(TeachShadowHomePage, server);
    expect(seen.words).toContain(says);
    if (says === 'P No list.') expect(seen.words.join()).not.toMatch(/Nothing is waiting|Nothing released yet/);
  });

  it('a take that could not be released says so on its own card, and nowhere else', async () => {
    jest.spyOn(window, 'open').mockImplementation(() => ({ location: { replace: () => {} }, close: () => {} }) as unknown as Window);
    const seen = await bothWays(TeachShadowHomePage, { ...HOME, '/api/pilot/video/review-link': { url: 'https://blob.example/v' }, '/api/pilot/video/h-2/release': no('Not yours to release.') }, async () => { await press('Open for review', 1); await press('Release', 1); }, true);
    expect(seen.says).toContain('alert ▲AttentionNot yours to release.');
    expect(screen.getByText('Not yours to release.').closest('li')?.textContent).toContain('h-2.webm');
  });
  it('a review window the browser stopped asks for no link, and says so on that card', async () => {
    jest.spyOn(window, 'open').mockImplementation(() => null);
    const seen = await bothWays(TeachShadowHomePage, HOME, () => press('Open for review'), true);
    expect(seen.asked.some((one) => one.includes('review-link'))).toBe(false);
    expect(screen.getByText(/Your browser blocked the review window/).closest('li')?.textContent).toContain('h-1.webm');
  });
  it('withdrawing a take asks why first; a refusal keeps what was typed, on that card', async () => {
    const why = 'Why is this being withdrawn? (optional)';
    const seen = await bothWays(TeachShadowHomePage, { ...HOME, '/api/pilot/video/r-2/archive': no('Reload and check before deciding again.') }, async () => { await press('Archive', 1); fill(why, 'Bad lamp'); await press('Archive', 1); }, true);
    expect(seen.asked).toContain('POST /api/pilot/video/r-2/archive {"action":"archive","reason":"Bad lamp"}');
    expect((screen.getByLabelText(why) as HTMLInputElement).value).toBe('Bad lamp');
    expect(screen.getByText('Reload and check before deciding again.').closest('li')?.textContent).toContain('r-2.webm');
  });
  it('a take that was put back, with a list that could not be read again, says so over the list and is brought into sight', async () => {
    const seen = await bothWays(TeachShadowHomePage, { ...HOME, [`${T}/released`]: [{ items: RELEASED }, no('Released footage could not be read.', 500)], '/api/pilot/video/r-4/archive': { ok: true } }, () => press('Restore to the corpus'));
    expect(seen.says).toContain('alert ▲AttentionReleased footage could not be read.');
    expect(screen.getByText('Released footage could not be read.').closest('li')).toBeNull();
    expect(into).toHaveBeenCalledWith(expect.stringContaining('Released footage could not be read.'));
  });
  it('hangs every length alike, and draws no figure: no dial, no bar, no picture', async () => {
    const box = await open(TeachShadowHomePage, 'new', HOME);
    const strips = [...box.querySelectorAll('.strips > li')];
    expect(strips).toHaveLength(8);
    expect(new Set(strips.map((one) => `${one.className}|${one.getAttribute('style')}`)).size).toBe(1);
    // The two panels for a coach's own PIN and tablet, in `.pair`, are shared parts and size their own headings.
    expect([...box.querySelectorAll('img, video, picture, canvas, meter, progress, svg, [style]')].filter((one) => !one.closest('.pair'))).toEqual([]);
  });
});

describe('the cutting page', () => {
  const mark = async () => {
    await press('Open this take', 1);
    const player = screen.getByTestId('cutter-player');
    fireEvent.timeUpdate(player, { target: { currentTime: 1.5 } }); await press('Mark start here');
    fireEvent.timeUpdate(player, { target: { currentTime: 7 } }); await press('Mark end here');
    fill('Clip code', 'C-01'); fill('Study', 'p-1');
  };
  it.each([
    ['loaded', CUT, 'P r-1.webm'],
    ['nothing to cut', { ...CUT, [`${T}/released`]: { items: [] } }, 'P Nothing to cut yet. Footage appears here once it has cleared the content screen or been released by hand.'],
    ['the lists on their way', { ...CUT, [`${T}/released`]: 'waits' }, 'P Reading footage…'],
    ['a list that failed', { ...CUT, [`${T}/released`]: no('Released footage could not be read.', 500) }, 'P Released footage could not be read.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(CutStudyClipPage, server);
    expect(seen.words).toContain(says);
    expect(seen.gates).toEqual(['coach,admin']);
    expect(seen.words.join()).not.toMatch(says.includes('failed') || says.includes('could not') ? /Nothing to cut yet/ : /never/);
  });
  it('an opened take is brought into sight, with the keyboard, each time it is opened', async () => {
    await bothWays(CutStudyClipPage, CUT, () => press('Open this take', 1));
    expect(into).toHaveBeenCalledTimes(1);
    expect(document.activeElement?.textContent).toBe('Mark the moment');
    await press('Open again');
    expect(into).toHaveBeenCalledTimes(2);
  });
  it('a clip that was cut, one that was refused, and one that was cut with a list that could not be read again', async () => {
    const cut = await bothWays(CutStudyClipPage, { ...CUT, [`${C}/clips`]: { ok: true } }, async () => { await mark(); await press('Cut this clip'); }, true);
    expect(cut.asked.find((one) => one.includes('/clips'))).toBe(`POST ${C}/clips {"calibration_project_id":"p-1","video_session_id":"r-2","clip_code":"C-01","start_ms":1500,"end_ms":7000,"primary_sampling_reason":"${(screen.getByLabelText('Why this moment') as HTMLSelectElement).value}"}`);
    expect(screen.getByText(/It is in the study and ready to label\./).closest('section')?.textContent).toContain('Mark the moment');
    await bothWays(CutStudyClipPage, { ...CUT, [`${C}/clips`]: no('Pick another code.') }, async () => { await mark(); await press('Cut this clip'); }, true);
    expect(screen.getByText('Pick another code.').closest('section')?.textContent).toContain('Mark the moment');
    into.mockClear();
    const half = await bothWays(CutStudyClipPage, { ...CUT, [`${T}/released`]: [CUT[`${T}/released`] as object, no('Released footage could not be read.', 500)], [`${C}/clips`]: { ok: true } }, async () => { await mark(); await press('Cut this clip'); });
    expect(half.says.slice(0, 2)).toEqual(['alert ▲AttentionReleased footage could not be read.', expect.stringMatching(/^status Clip "C-01" cut/)]);
    expect(into).toHaveBeenLastCalledWith(expect.stringMatching(/could not be read\.Clip "C-01" cut/));
  });
  it('a cut that was refused is brought into sight for somebody still there, and is gone when another take is opened', async () => {
    const refused: Server = { ...CUT, [`${C}/clips`]: no('That video is not available.'), [`${T}/footage/r-1/stream`]: { stream_url: 'https://blob.example/r-1' } };
    await open(CutStudyClipPage, 'new', refused);
    await mark();
    into.mockClear();
    await press('Cut this clip');
    expect(into.mock.calls).toEqual([[expect.stringContaining('That video is not available.')]]);
    await press('Open this take');
    expect(screen.queryByText('That video is not available.')).toBeNull();
    // Somebody who has gone on is not moved.
    await open(CutStudyClipPage, 'new', refused);
    await mark();
    into.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Cut this clip' }));
    screen.getByRole('link', { name: 'Go and label' }).focus();
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('That video is not available.');
    expect(into).not.toHaveBeenCalled();
  });
  it('a study that was started says so beside the button', async () => {
    const seen = await bothWays(CutStudyClipPage, { ...CUT, [`POST ${C}/projects`]: { project: PROJECTS[0] } }, async () => { fill('Or start a new study', 'Round 3'); await press('Start study'); }, true);
    expect(seen.asked).toContain(`POST ${C}/projects {"name":"Round 3"}`);
    expect(screen.getByText(/Study "Round 3" started/).closest('section')?.textContent).toContain('Which study');
  });
  it('the piece has an end cut only where one is marked, and is no piece when its end comes first', async () => {
    await open(CutStudyClipPage, 'new', CUT);
    await press('Open this take', 1);
    const piece = () => screen.getByText(/(Start not marked|Starts at)/).className;
    const player = screen.getByTestId('cutter-player');
    expect(piece()).toBe('piece');
    fireEvent.timeUpdate(player, { target: { currentTime: 9 } }); await press('Mark start here');
    expect(piece()).toBe('piece from');
    fireEvent.timeUpdate(player, { target: { currentTime: 2 } }); await press('Mark end here');
    expect(piece()).toBe('piece from to wrong');
    fireEvent.timeUpdate(player, { target: { currentTime: 12 } }); await press('Mark end here');
    expect(piece()).toBe('piece from to');
  });
});

describe('the labelling tablet', () => {
  const pin = async () => { await press('☰ Coach Other'); for (const digit of ['1', '2', '3', '4']) await press(digit); };
  it.each([
    ['somebody labelling', TABLET, 'STRONG Coach Sample'],
    ['nobody chosen', { [`${T}/labelling-mode`]: { ...MODE, display_name: null } }, 'P Nobody is chosen to label yet. Pick your name below and enter your PIN.'],
    ['nobody with a PIN', { [`${T}/labelling-mode`]: { ...MODE, picker: [] } }, 'P Nobody in this gym has a labelling PIN yet. Each coach sets their own on Teach Shadow while signed in normally.'],
    ['a device not in labelling mode', { [`${T}/labelling-mode`]: { status: 401, body: {} } }, 'P This device is not in labelling mode. A coach or organization admin starts it from Teach Shadow.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(LabellingPage, server);
    expect(seen.words).toContain(says);
    expect(seen.gates).toEqual(says.includes('not in labelling mode') ? ['coach,admin'] : []);
  });
  it('the pad: the same keys in the same order, and no digit pressed is anywhere on the page', async () => {
    const seen = await bothWays(LabellingPage, TABLET, pin);
    expect(within(screen.getByRole('group', { name: 'PIN for Coach Other' })).getAllByRole('button').map((one) => one.textContent)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '✕ Clear', '0', '⌫ Back', '✓ Switch to Coach Other']);
    expect(seen.words).toContain('SPAN 4 of 4 digits entered');
    expect(document.body.innerHTML).not.toMatch(/1234/);
    expect(seen.asked).toHaveLength(1);
  });
  it('a PIN that was refused says so beside the pad, and nothing typed is left', async () => {
    const seen = await bothWays(LabellingPage, { ...TABLET, [`PUT ${T}/labelling-mode`]: no('That name and PIN do not match', 403) }, async () => { await pin(); await press(/Switch to Coach Other/); }, true);
    expect(seen.asked[1]).toBe(`PUT ${T}/labelling-mode {"account_id":"a-2","pin":"four digits"}`);
    expect(seen.words).toContain('SPAN 0 of 4 digits entered');
    expect(screen.getByRole('alert').closest('section')?.textContent).toContain('Enter Coach Other');
    expect(seen.left).toEqual([]);
  });
  it('a matching PIN, and the end, each leave for a page of their own', async () => {
    const on = await bothWays(LabellingPage, { ...TABLET, [`PUT ${T}/labelling-mode`]: { ok: true } }, async () => { await pin(); await press(/Switch to Coach Other/); });
    expect(on.left).toEqual(['/teach-shadow/annotation']);
    const off = await bothWays(LabellingPage, { ...TABLET, [`DELETE ${T}/labelling-mode`]: { ok: true } }, () => press('■ End labelling'));
    expect(off.left).toEqual(['/login']);
    await bothWays(LabellingPage, { ...TABLET, [`DELETE ${T}/labelling-mode`]: no('Not now.', 500) }, () => press('■ End labelling'), true);
    expect(screen.getByRole('alert').closest('section')?.textContent).toContain('End labelling');
  });
});

describe('the agreement page', () => {
  const everything = async () => { await press('Show detail'); await press('Show body-point detail'); };
  it('says every figure the old look does, and no other', async () => {
    const seen = await bothWays(LabelAgreementPage, AGREE, everything);
    expect(seen.gates).toEqual(['coach,admin']);
    expect(seen.words).toEqual(expect.arrayContaining(['TD 22 differences across 40 actions compared', 'TD 8%', 'TD —']));
    expect(seen.words.join('\n')).toMatch(/typically 4\.3%/);
  });
  it.each([
    ['no study', { ...AGREE, [`${C}/projects`]: { projects: [] } }, /There is no study yet\./],
    ['two studies, none chosen', { ...AGREE, [`${C}/projects`]: { projects: PROJECTS } }, /Choose a study…/],
    ['studies on their way', { ...AGREE, [`${C}/projects`]: 'waits' }, /Reading studies…/],
    ['studies that failed', { ...AGREE, [`${C}/projects`]: no('The studies could not be read.', 500) }, /The studies could not be read\./],
    ['figures on their way', { ...AGREE, [`${C}/qa-report`]: 'waits', [`${C}/body-points/agreement`]: 'waits' }, /Reading body points…/],
    ['figures that failed', { ...AGREE, [`${C}/qa-report`]: no('No report.', 500), [`${C}/body-points/agreement`]: no('No points.', 500) }, /No points\./],
    ['a study with no body points', { ...AGREE, [`${C}/body-points/agreement`]: { agreement: null } }, /there is nothing to compare here/],
  ] as [string, Server, RegExp][])('with %s', async (_what, server, says) => {
    expect((await bothWays(LabelAgreementPage, server)).words.join('\n')).toMatch(says);
  });

  it('has a ground under every word at the picker, and while a chosen study is read', async () => {
    const seen = await bothWays(LabelAgreementPage, { ...AGREE, [`${C}/projects`]: { projects: PROJECTS }, [`${C}/qa-report`]: 'waits', [`${C}/body-points/agreement`]: 'waits' }, () => { fill('Study', 'p-1'); });
    expect(seen.words.join('\n')).toMatch(/Reading…/);
  });
  it.each([['a word this page does not know', { status: 'a_word_added_later', comparison_count: 2 }], ['fewer clips than it says it needs', { comparison_count: 2 }]])('%s is never a clean sheet', async (_what, half) => {
    await open(LabelAgreementPage, 'new', { ...AGREE, [`${C}/qa-report`]: { ...REPORT, ...half } });
    expect(screen.getByTestId('headline').closest('.sheet')?.className).toBe('sheet thin');
  });

  it.each([
    ['nothing compared', { ...REPORT, status: 'insufficient_data', comparison_count: 0, report: null }, NOTHING],
    ['too few clips', { ...REPORT, status: 'insufficient_data', comparison_count: 2, report: { ...REPORT.report } }, { ...MEASURED, clipsCompared: 2, cells: [{ ...POINT, clipsMeasured: 2, medianError: null, p90Error: null }] }],
    ['clips compared and nothing matched on them', { ...REPORT, status: 'insufficient_data', comparison_count: 3, report: null }, { ...NOTHING, clipsCompared: 12 }],
  ])('%s is never a clean sheet, and has no figure the server did not send', async (_what, report, two) => {
    const seen = await bothWays(LabelAgreementPage, { ...AGREE, [`${C}/qa-report`]: report, [`${C}/body-points/agreement`]: points(two) });
    expect(screen.getByTestId('headline').closest('.sheet')?.className).toBe('sheet thin');
    expect(screen.getByTestId('block-two_coaches').className).toBe('sheet thin');
    expect(screen.getByTestId('block-same_coach_remarked').className).toBe('sheet thin');
    expect(seen.words.join('\n')).not.toMatch(/\d%/);
  });
  it('draws no bar, dial, tick or picture beside a figure, and a finished one is a plain sheet', async () => {
    const box = await open(LabelAgreementPage, 'new', AGREE);
    await everything();
    expect(screen.getByTestId('headline').closest('.sheet')?.className).toBe('sheet');
    expect(screen.getByTestId('block-two_coaches').className).toBe('sheet');
    expect(box.querySelector('img, video, canvas, meter, progress, svg, [style]')).toBeNull();
    expect(box.textContent).not.toMatch(/[✓✔]/);
  });
});

describe('the export page', () => {
  it.each([
    ['loaded', EXPORT, 'P Footage withdrawn since: yes'],
    ['nothing yet', { ...EXPORT, [`${T}/training-exports`]: { exports: [] }, [`${C}/held-out-boxers`]: { boxers: [] } }, 'P No export yet.'],
    ['lists on their way', { ...EXPORT, [`${T}/training-exports`]: 'waits' }, 'P Loading…'],
    ['lists that failed', { [`${T}/training-exports`]: no('Exports are off.', 503), [`${C}/held-out-boxers`]: no('x', 500), [`${T}/boxer-groups`]: no('x', 500) }, 'P Exports are off.'],
  ] as [string, Server, string][])('with %s', async (_what, server, says) => {
    const seen = await bothWays(TrainingExportPage, server);
    expect(seen.words).toContain(says);
    expect(seen.gates).toEqual(['admin']);
    if (says.includes('off')) expect(seen.words.join()).not.toMatch(/No export yet|No boxer is held out/);
  });
  it('a boxer held out: asked first, then sent, then said', async () => {
    const seen = await bothWays(TrainingExportPage, { ...EXPORT, [`POST ${C}/held-out-boxers`]: { boxer: 'Boxer B' } }, async () => { fill('Boxer', 'g-1'); await press('Hold out this boxer'); await press('Yes, hold out Boxer B'); });
    expect(seen.asked).toContain(`POST ${C}/held-out-boxers {"boxer_group_id":"g-1"}`);
    expect(seen.says).toContain('status Boxer B is held out.');
  });
  it('an export that was refused, with what was left out', async () => {
    const seen = await bothWays(TrainingExportPage, { ...EXPORT, [`POST ${T}/training-exports`]: { status: 409, body: { error: 'Nothing to export.', left_out: { archived: 2 } } } }, () => press('Export'));
    expect(seen.says).toContain('alert Nothing to export.2 takes left out: archived');
  });
});
