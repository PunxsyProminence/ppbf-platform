/**
 * @jest-environment jsdom
 */

// CUT A STUDY CLIP -- the step the teaching loop was missing.
//
// What this suite pins is the shape of the act: a clip cannot be cut without a
// study, footage, a span that is actually a span, and a code two annotators can
// say out loud. And that the footage is fetched from TEACHING's playback door,
// never the Film Study route -- which is the contradiction that made the whole
// calibration lab unusable and is the reason this page exists.

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import CutStudyClipPage from './page';
import { formatMediaOffset } from '@/src/lib/clipTime';
import { LOOK_KEY } from '@/components/look/looks';
import { wearTheOldLook } from '@/src/testing/openDrawers';

// The tests of what the page from before the new look stands on ask for it by name. The bench is benchNewLook.test.tsx.
afterEach(() => window.localStorage.removeItem(LOOK_KEY));

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, className }: { readonly children: ReactNode; readonly href: string; readonly className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

/* The cutter's list is the whole gym's released footage (SHADOW-1 17G-F10;
   Jason, 2026-12-10: "A: All coaches' footage (Recommended)"), asked for with
   scope=gym, at the route's ceiling of 100 rows. Matched exactly, so a read
   without either is an unexpected request. */
const RELEASED_URL = '/api/pilot/teach-shadow/released?scope=gym&limit=100';
const PROJECTS_URL = '/api/pilot/calibration/projects';
const CLIPS_URL = '/api/pilot/calibration/clips';
const STREAM_URL = (id: string) => `/api/pilot/teach-shadow/footage/${id}/stream`;
const CAPTURE_SESSION_URL = '/api/pilot/video/capture-session';
const BOXER_GROUPS_URL = '/api/pilot/teach-shadow/boxer-groups';

/*
 * A catch-all fetch mock that answers ok:true to anything is a known hazard in
 * this repo: a fetch added later is never exercised and the suite still reports
 * green. Worse here, because this page turns every read error into the alert,
 * so an unrecognised URL would masquerade as the error state. So: record it and
 * fail the test on the record.
 */
const unexpectedRequests: string[] = [];

const FOOTAGE_LIVE = {
  video_session_id: 'vs-live',
  file_name: 'take-2-front.webm',
  take_number: 2,
  camera_view: 'front',
  created_at: '2026-01-01T00:00:00.000Z',
  status: 'ready',
  clips_cut: 3,
  clips_labelled: 1,
  archived: false,
};

const FOOTAGE_ARCHIVED = {
  ...FOOTAGE_LIVE,
  video_session_id: 'vs-gone',
  file_name: 'take-9-desk.webm',
  take_number: 9,
  status: 'archived',
  archived: true,
};

const PROJECT = {
  calibration_project_id: 'proj-1',
  name: 'Calibration round 1',
  ontology_version: 'boxing-ontology-0.1',
  status: 'draft',
};

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

function mockFetch(overrides: {
  released?: () => Response;
  projects?: () => Response;
  stream?: () => Response;
  clips?: () => Response;
  captureSession?: (body: Record<string, unknown>) => Response;
} = {}) {
  const mock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const requested = String(input);
    void init;
    if (requested === RELEASED_URL) {
      return (overrides.released ?? (() => jsonResponse({ ok: true, items: [FOOTAGE_LIVE] })))();
    }
    if (requested === PROJECTS_URL && init?.method !== 'POST') {
      return (overrides.projects ?? (() => jsonResponse({
        ok: true,
        projects: [PROJECT],
        supported_ontology_version: 'boxing-ontology-0.4',
        annotatable_ontology_versions: ['boxing-ontology-0.1', 'boxing-ontology-0.4'],
      })))();
    }
    if (requested === PROJECTS_URL) {
      return jsonResponse({ ok: true, project: { ...PROJECT, calibration_project_id: 'proj-new' } });
    }
    if (requested === STREAM_URL('vs-live') || requested === STREAM_URL('vs-side')) {
      return (overrides.stream ?? (() => jsonResponse({
        ok: true, stream_url: 'https://blob.example/take.webm?sas',
      })))();
    }
    if (requested === CLIPS_URL) {
      return (overrides.clips ?? (() => jsonResponse({ ok: true, clip: { clip_code: 'C-01' } })))();
    }
    if (requested === CAPTURE_SESSION_URL && init?.method === 'POST' && overrides.captureSession) {
      return overrides.captureSession(JSON.parse(String(init.body)) as Record<string, unknown>);
    }
    if (requested === BOXER_GROUPS_URL && init?.method !== 'POST') {
      return jsonResponse({ ok: true, available: true, boxers: [{ boxer_group_id: 'group-a', label: 'Boxer A', last_filmed_at: null }] });
    }
    unexpectedRequests.push(requested);
    throw new Error(`Unexpected fetch: ${requested}`);
  });
  global.fetch = mock as unknown as typeof fetch;
  return mock;
}

function requestedUrls(mock: ReturnType<typeof mockFetch>): string[] {
  return mock.mock.calls.map(([input]) => String(input));
}

const originalFetch = global.fetch;

afterEach(() => {
  expect(unexpectedRequests).toEqual([]);
  unexpectedRequests.length = 0;
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

/** Open the take, then mark a usable span and name the clip. */
async function prepareCut(fetchMock: ReturnType<typeof mockFetch>) {
  fireEvent.click(await screen.findByRole('button', { name: 'Open this take' }));
  await waitFor(() => { expect(requestedUrls(fetchMock)).toContain(STREAM_URL('vs-live')); });

  const player = await screen.findByTestId('cutter-player');
  // jsdom has no media pipeline, so currentTime is driven directly -- the page
  // reads it from the event target, which is what a real timeupdate carries.
  fireEvent.timeUpdate(player, { target: { currentTime: 1.5 } });
  fireEvent.click(screen.getByRole('button', { name: 'Mark start here' }));
  fireEvent.timeUpdate(player, { target: { currentTime: 7 } });
  fireEvent.click(screen.getByRole('button', { name: 'Mark end here' }));

  fireEvent.change(screen.getByLabelText(/clip code/i), { target: { value: 'C-01' } });
  fireEvent.change(screen.getByLabelText(/^study$/i), { target: { value: 'proj-1' } });
}

test('the footage plays through teaching\'s own door, never the Film Study route', async () => {
  /*
   * THE WHOLE REASON THIS PAGE EXISTS. Only take-backed footage may be cut, and
   * /api/pilot/video/[videoId] refuses take-backed footage -- so a cutter that
   * reached for the Film Study route would be broken on arrival, exactly as the
   * annotation page was for four days.
   */
  const fetchMock = mockFetch();
  render(<CutStudyClipPage />);

  fireEvent.click(await screen.findByRole('button', { name: 'Open this take' }));

  await waitFor(() => { expect(requestedUrls(fetchMock)).toContain(STREAM_URL('vs-live')); });
  expect(requestedUrls(fetchMock).some((url) => url.startsWith('/api/pilot/video/'))).toBe(false);
});

test('the cutter\'s video has its own play controls, and playing it moves the time line as the nudge buttons do', async () => {
  const fetchMock = mockFetch();
  render(<CutStudyClipPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Open this take' }));
  await waitFor(() => { expect(requestedUrls(fetchMock)).toContain(STREAM_URL('vs-live')); });
  const player = await screen.findByTestId('cutter-player');
  expect(player).toHaveAttribute('controls');
  // Playing (or scrubbing with the player's own bar) raises timeupdate with the new position.
  fireEvent.timeUpdate(player, { target: { currentTime: 4.25 } });
  expect(screen.getByText(`At ${formatMediaOffset(4250)}`)).toBeInTheDocument();
  // The page's own nudge buttons keep working from where the player is.
  fireEvent.click(screen.getByRole('button', { name: '+1000ms' }));
  expect(screen.getByText(`At ${formatMediaOffset(5250)}`)).toBeInTheDocument();
});

test('the footage list is asked for with scope=gym and limit=100, the whole gym\'s footage, and never without them (17G-F10)', async () => {
  const fetchMock = mockFetch({
    released: () => jsonResponse({ ok: true, items: [{ ...FOOTAGE_LIVE, file_name: 'another-coach-take.webm' }] }),
  });
  render(<CutStudyClipPage />);

  await screen.findByText('another-coach-take.webm');
  const released = requestedUrls(fetchMock).filter((url) => url.startsWith('/api/pilot/teach-shadow/released'));
  expect(released.length).toBeGreaterThan(0);
  expect(released.every((url) => url === RELEASED_URL)).toBe(true);
});

test('archived footage is not offered, because it can only be refused', async () => {
  mockFetch({ released: () => jsonResponse({ ok: true, items: [FOOTAGE_LIVE, FOOTAGE_ARCHIVED] }) });
  render(<CutStudyClipPage />);

  await screen.findByText('take-2-front.webm');
  expect(screen.queryByText('take-9-desk.webm')).not.toBeInTheDocument();
});

test('a study still on 0.1 stays cuttable after new studies move to 0.4; one the page cannot label is not (OD-2026-10-02-008 4A)', async () => {
  mockFetch({
    projects: () => jsonResponse({
      ok: true,
      projects: [
        PROJECT,
        { ...PROJECT, calibration_project_id: 'proj-04', name: 'Body points round', ontology_version: 'boxing-ontology-0.4' },
        { ...PROJECT, calibration_project_id: 'proj-02', name: 'Old 0.2 round', ontology_version: 'boxing-ontology-0.2' },
      ],
      supported_ontology_version: 'boxing-ontology-0.4',
      annotatable_ontology_versions: ['boxing-ontology-0.1', 'boxing-ontology-0.4'],
    }),
  });
  render(<CutStudyClipPage />);

  const running = await screen.findByRole('option', { name: 'Calibration round 1' });
  expect(running).not.toBeDisabled();
  expect(screen.getByRole('option', { name: 'Body points round' })).not.toBeDisabled();
  const closed = screen.getByRole('option', { name: /Old 0\.2 round/ });
  expect(closed).toBeDisabled();
  expect(closed).toHaveTextContent('boxing-ontology-0.2, which this page cannot label');
});

test('a clip cannot be cut until the study, the footage, the span and the code are all there', async () => {
  const fetchMock = mockFetch();
  render(<CutStudyClipPage />);

  await screen.findByText('take-2-front.webm');
  // No footage open yet, so the marking step is not even on screen.
  expect(screen.queryByRole('button', { name: 'Cut this clip' })).not.toBeInTheDocument();

  await prepareCut(fetchMock);
  expect(screen.getByRole('button', { name: 'Cut this clip' })).toBeEnabled();
});

test('an end before the start is refused in words, not by a dead button', async () => {
  // A Cut button that is simply inert tells somebody nothing about why.
  const fetchMock = mockFetch();
  render(<CutStudyClipPage />);

  await screen.findByText('take-2-front.webm');
  fireEvent.click(screen.getByRole('button', { name: 'Open this take' }));
  const player = await screen.findByTestId('cutter-player');

  fireEvent.timeUpdate(player, { target: { currentTime: 9 } });
  fireEvent.click(screen.getByRole('button', { name: 'Mark start here' }));
  fireEvent.timeUpdate(player, { target: { currentTime: 2 } });
  fireEvent.click(screen.getByRole('button', { name: 'Mark end here' }));

  expect(screen.getByText(/end must come after the start/i)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Cut this clip' })).toBeDisabled();
  expect(requestedUrls(fetchMock)).not.toContain(CLIPS_URL);
});

test('cutting sends the span in milliseconds and the reason from the vocabulary', async () => {
  const fetchMock = mockFetch();
  render(<CutStudyClipPage />);

  await screen.findByText('take-2-front.webm');
  await prepareCut(fetchMock);
  fireEvent.click(screen.getByRole('button', { name: 'Cut this clip' }));

  await waitFor(() => { expect(requestedUrls(fetchMock)).toContain(CLIPS_URL); });

  const call = fetchMock.mock.calls.find(([input]) => String(input) === CLIPS_URL);
  const body = JSON.parse(String(call?.[1]?.body));
  expect(body).toMatchObject({
    calibration_project_id: 'proj-1',
    video_session_id: 'vs-live',
    clip_code: 'C-01',
    start_ms: 1_500,
    end_ms: 7_000,
  });
  // Whatever the first vocabulary term is, it is a term and not free text.
  expect(typeof body.primary_sampling_reason).toBe('string');
  expect(body.primary_sampling_reason.length).toBeGreaterThan(0);
});

test('after a cut the take and the study stay open, and the span and code clear', async () => {
  // The next clip is nearly always from the same take, so re-picking both
  // every time would be the page fighting the work.
  const fetchMock = mockFetch();
  render(<CutStudyClipPage />);

  await screen.findByText('take-2-front.webm');
  await prepareCut(fetchMock);
  fireEvent.click(screen.getByRole('button', { name: 'Cut this clip' }));

  expect(await screen.findByRole('status')).toHaveTextContent(/cut/i);
  expect(screen.getByLabelText(/clip code/i)).toHaveValue('');
  expect(screen.getByText(/Start not marked\./)).toBeInTheDocument();
  expect(screen.getByTestId('cutter-player')).toBeInTheDocument();
});

test('a refused cut shows the server\'s own reason', async () => {
  const fetchMock = mockFetch({
    clips: () => jsonResponse({ error: 'This study already has a clip called "C-01". Pick another code.' }, false),
  });
  render(<CutStudyClipPage />);

  await screen.findByText('take-2-front.webm');
  await prepareCut(fetchMock);
  fireEvent.click(screen.getByRole('button', { name: 'Cut this clip' }));

  expect(await screen.findByRole('alert')).toHaveTextContent(/already has a clip called/i);
});

test('a failed read is an alert, not a gym that has filmed nothing', async () => {
  // Falling back to an empty list would make a specific and wrong claim about
  // somebody's work -- the same rule the coverage read holds.
  mockFetch({ released: () => jsonResponse({ error: 'Released footage could not be read.' }, false) });
  render(<CutStudyClipPage />);

  expect(await screen.findByRole('alert')).toHaveTextContent('Released footage could not be read.');
  expect(screen.queryByText(/Nothing to cut yet/)).not.toBeInTheDocument();
});

test('no athlete name reaches the footage picker', async () => {
  /*
   * Teaching media names nobody, so footage is identified by take, view and
   * file. Scoped to the LIST rather than the whole page on purpose: the page's
   * own opening paragraph says "nothing here scores an athlete", which is the
   * sentence a coach needs to read and not a name leaking out. A test that
   * failed on it would punish saying the true thing.
   */
  mockFetch({ released: () => jsonResponse({ ok: true, items: [FOOTAGE_LIVE] }) });
  render(<CutStudyClipPage />);

  const row = (await screen.findByText('take-2-front.webm')).closest('li');
  expect(row).not.toBeNull();
  expect(row!.textContent?.toLowerCase()).not.toContain('athlete');
});

// NO TEXT ON THE WALL, the check #1108 put on Label Agreement. This page's
// title, introduction, error and notice used to stand on the bare page ground
// in type made for the dark materials. jsdom cannot measure contrast, so this
// pins the structural cause: every element that carries its own text sits
// inside a material. Buttons and button-styled links are exempt because they
// carry their own face.
const MATERIAL = '.mat-leather, .mat-wood';

function textOnTheWall(container: HTMLElement): string[] {
  const bare: string[] = [];
  for (const element of Array.from(container.querySelectorAll('*'))) {
    const ownText = Array.from(element.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent ?? '')
      .join('')
      .trim();
    if (!ownText) continue;
    if (element.closest(MATERIAL)) continue;
    if (element.closest('.btn')) continue;
    bare.push(`<${element.tagName.toLowerCase()}> ${ownText}`);
  }
  return bare;
}

test('the title and introduction are on the wood header, not the wall', async () => {
  wearTheOldLook();
  mockFetch();
  const { container } = render(<CutStudyClipPage />);

  await screen.findByText('take-2-front.webm');
  const header = screen.getByRole('heading', { level: 1, name: 'Cut Study Clips' }).closest('header');
  expect(header).toHaveClass('mat-wood');
  expect(header).toHaveTextContent('Teach Shadow');
  expect(header).toHaveTextContent(/Nothing here scores an athlete\./);
  expect(textOnTheWall(container)).toEqual([]);
});

test('no text sits on the wall when a read fails', async () => {
  wearTheOldLook();
  mockFetch({ released: () => jsonResponse({ error: 'Released footage could not be read.' }, false) });
  const { container } = render(<CutStudyClipPage />);

  const alert = await screen.findByRole('alert');
  expect(alert.closest(MATERIAL)).toHaveClass('mat-leather');
  expect(textOnTheWall(container)).toEqual([]);
});

test('no text sits on the wall after a cut, or when a cut is refused', async () => {
  wearTheOldLook();
  const fetchMock = mockFetch();
  const view = render(<CutStudyClipPage />);

  await screen.findByText('take-2-front.webm');
  await prepareCut(fetchMock);
  fireEvent.click(screen.getByRole('button', { name: 'Cut this clip' }));
  expect((await screen.findByRole('status')).closest(MATERIAL)).toHaveClass('mat-leather');
  expect(textOnTheWall(view.container)).toEqual([]);
  view.unmount();

  const refused = mockFetch({
    clips: () => jsonResponse({ error: 'This study already has a clip called "C-01". Pick another code.' }, false),
  });
  const again = render(<CutStudyClipPage />);
  await screen.findByText('take-2-front.webm');
  await prepareCut(refused);
  fireEvent.click(screen.getByRole('button', { name: 'Cut this clip' }));
  expect((await screen.findByRole('alert')).closest(MATERIAL)).toHaveClass('mat-leather');
  expect(textOnTheWall(again.container)).toEqual([]);
});

describe('take marks and the sync cue on the cut screen (PUNCH-1, PR 2b)', () => {
  const MARKED = {
    ...FOOTAGE_LIVE,
    capture_take_id: 'take-2',
    training_context: 'sparring',
    marks: { fighter1: { boxerGroupId: 'group-a', label: 'Boxer A' }, fighter2: null, adultsOnlyConfirmedAt: null },
    file_facts: { cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: null },
  };
  const SAME_TAKE_OTHER_ANGLE = { ...MARKED, video_session_id: 'vs-side', file_name: 'take-2-side.webm' };
  const withMarks = (items: unknown[] = [MARKED]) => () => jsonResponse({ ok: true, items, marks_available: true });

  async function openTake() {
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open this take' }))[0]!);
    return screen.findByTestId('cutter-player');
  }

  test('the footage picker shows a file\'s picked angle in words, else its typed view, else "View not described" (2a-Q1 A)', async () => {
    mockFetch({
      released: withMarks([
        { ...MARKED, camera_view: null, file_facts: { ...MARKED.file_facts, cameraAngle: 'rear_45' } },
        { ...SAME_TAKE_OTHER_ANGLE, take_number: 3, camera_view: 'by the ring door' },
        { ...SAME_TAKE_OTHER_ANGLE, video_session_id: 'vs-none', take_number: 4, camera_view: null },
      ]),
    });
    render(<CutStudyClipPage />);
    expect((await screen.findByText(/^Take 2 · /)).textContent).toBe('Take 2 · Rear 45°');
    expect(screen.getByText(/^Take 3 · /).textContent).toBe('Take 3 · by the ring door');
    expect(screen.getByText(/^Take 4 · /).textContent).toBe('Take 4 · View not described');
  });

  test('without marks the cut screen is today\'s: no cue, no panel, no boxer list read', async () => {
    const fetchMock = mockFetch();
    render(<CutStudyClipPage />);
    await openTake();
    expect(screen.queryByTestId('sync-cue')).toBeNull();
    expect(screen.queryByTestId('take-marks')).toBeNull();
    expect(requestedUrls(fetchMock)).not.toContain(BOXER_GROUPS_URL);
  });

  test('with marks, the opened file reads "Sync cue: Not marked", word and glyph, on the gym-floor surface', async () => {
    mockFetch({ released: withMarks() });
    render(<CutStudyClipPage />);
    await openTake();
    const cue = screen.getByTestId('sync-cue');
    expect(cue).toHaveAttribute('data-surface', 'kiosk');
    expect(cue).toHaveTextContent('○ Sync cue: Not marked');
    expect(cue.querySelector('[aria-hidden="true"]')?.textContent).toBe('○ ');
    expect(cue).not.toHaveTextContent(/\b0\.00\b|0:00/);
  });

  test('"The cue is here" waits for a moment to mark, then saves the player\'s time for this file only', async () => {
    const posts: Array<Record<string, unknown>> = [];
    mockFetch({
      released: withMarks(),
      captureSession: (body) => {
        posts.push(body);
        return jsonResponse({ ok: true, file: { videoSessionId: 'vs-live', syncCueMs: body.sync_cue_ms } });
      },
    });
    render(<CutStudyClipPage />);
    const player = await openTake();
    const here = screen.getByRole('button', { name: /The cue is here/ });
    expect(here).toBeDisabled();
    fireEvent.timeUpdate(player, { target: { currentTime: 1.5 } });
    fireEvent.click(here);
    await waitFor(() => expect(screen.getByTestId('sync-cue')).toHaveTextContent(`✓ Sync cue: ${formatMediaOffset(1500)}`));
    expect(posts).toStrictEqual([{ action: 'set_file_marks', video_session_id: 'vs-live', sync_cue_ms: 1500 }]);
  });

  test('a marked cue can be cleared, which sends null, never 0', async () => {
    const posts: Array<Record<string, unknown>> = [];
    mockFetch({
      released: withMarks([{ ...MARKED, file_facts: { ...MARKED.file_facts, syncCueMs: 2500 } }]),
      captureSession: (body) => {
        posts.push(body);
        return jsonResponse({ ok: true, file: { videoSessionId: 'vs-live', syncCueMs: body.sync_cue_ms } });
      },
    });
    render(<CutStudyClipPage />);
    await openTake();
    expect(screen.getByTestId('sync-cue')).toHaveTextContent(`✓ Sync cue: ${formatMediaOffset(2500)}`);
    fireEvent.click(screen.getByRole('button', { name: /Clear the cue/ }));
    await waitFor(() => expect(screen.getByTestId('sync-cue')).toHaveTextContent('○ Sync cue: Not marked'));
    expect(posts).toStrictEqual([{ action: 'set_file_marks', video_session_id: 'vs-live', sync_cue_ms: null }]);
  });

  test('a refused cue says why and leaves the cue as it was', async () => {
    mockFetch({
      released: withMarks(),
      captureSession: () => jsonResponse({ error: 'Take marks are not available until the database is updated' }, false),
    });
    render(<CutStudyClipPage />);
    const player = await openTake();
    fireEvent.timeUpdate(player, { target: { currentTime: 2 } });
    fireEvent.click(screen.getByRole('button', { name: /The cue is here/ }));
    await waitFor(() => expect(screen.getByTestId('sync-cue')).toHaveTextContent('Take marks are not available until the database is updated'));
    expect(screen.getByTestId('sync-cue')).toHaveTextContent('○ Sync cue: Not marked');
  });

  test('the take\'s marks panel shows for the opened file, told the take\'s context, and a save marks every angle of the take', async () => {
    const posts: Array<Record<string, unknown>> = [];
    mockFetch({
      released: withMarks([MARKED, SAME_TAKE_OTHER_ANGLE]),
      captureSession: (body) => {
        posts.push(body);
        return jsonResponse({
          ok: true,
          marks: { fighter1: { boxerGroupId: 'group-a', label: 'Boxer A' }, fighter2: null, adultsOnlyConfirmedAt: '2026-12-04T10:00:00.000Z' },
        });
      },
    });
    render(<CutStudyClipPage />);
    await openTake();
    const panel = await screen.findByTestId('take-marks');
    // Sparring: an empty Fighter 2 is "Not marked", not "No one else".
    expect((screen.getByLabelText(/^Fighter 2/) as HTMLSelectElement).selectedOptions[0]!.textContent).toBe('Not marked');
    fireEvent.click(await screen.findByRole('button', { name: /Yes/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Yes/ })).toHaveAttribute('aria-pressed', 'true'));
    expect(posts).toStrictEqual([{
      action: 'set_take_marks',
      capture_take_id: 'take-2',
      fighter_1: 'group-a',
      fighter_2: null,
      adults_only: true,
      shown: { fighter_1: 'group-a', fighter_2: null, adults_only_confirmed: false },
    }]);
    expect(panel).not.toHaveTextContent(/minor|child|under 18/i);
    // The other angle of the same take, opened next, shows the saved confirmation without a re-read.
    fireEvent.click(screen.getAllByRole('button', { name: 'Open this take' })[0]!);
    expect(await screen.findByRole('button', { name: /Yes/ })).toHaveAttribute('aria-pressed', 'true');
  });

  /** A response the test hands back when it chooses. */
  function held() {
    let release!: (response: Response) => void;
    const promise = new Promise<Response>((resolve) => { release = resolve; });
    return { promise, release };
  }

  test('a link that answers after the coach opened another file is dropped: the open file plays, and its cue is the one saved', async () => {
    const posts: Array<Record<string, unknown>> = [];
    const firstLink = held();
    const base = mockFetch({
      released: withMarks([MARKED, { ...SAME_TAKE_OTHER_ANGLE, take_number: 3 }]),
      captureSession: (body) => {
        posts.push(body);
        return jsonResponse({ ok: true, file: { videoSessionId: body.video_session_id, syncCueMs: body.sync_cue_ms } });
      },
    });
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === STREAM_URL('vs-live')) {
        await base(input, init);
        return firstLink.promise;
      }
      if (String(input) === STREAM_URL('vs-side')) {
        await base(input, init);
        return jsonResponse({ ok: true, stream_url: 'https://blob.example/side.webm?sas' });
      }
      return base(input, init);
    }) as typeof fetch;
    render(<CutStudyClipPage />);
    const [openLive, openSide] = await screen.findAllByRole('button', { name: 'Open this take' });
    fireEvent.click(openLive!);
    fireEvent.click(openSide!);
    const player = await screen.findByTestId('cutter-player');
    await waitFor(() => expect(player).toHaveAttribute('src', 'https://blob.example/side.webm?sas'));
    await act(async () => { firstLink.release(jsonResponse({ ok: true, stream_url: 'https://blob.example/live.webm?sas' })); });
    expect(screen.getByTestId('cutter-player')).toHaveAttribute('src', 'https://blob.example/side.webm?sas');
    fireEvent.timeUpdate(screen.getByTestId('cutter-player'), { target: { currentTime: 4 } });
    fireEvent.click(screen.getByRole('button', { name: /The cue is here/ }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ video_session_id: 'vs-side', sync_cue_ms: 4000 });
  });

  test('a cue save still running, or its refusal, shows on its own file only', async () => {
    const save = held();
    mockFetch({
      released: withMarks([MARKED, { ...SAME_TAKE_OTHER_ANGLE, take_number: 3 }]),
      captureSession: () => { throw new Error('replaced below'); },
    });
    const base = global.fetch;
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === CAPTURE_SESSION_URL) return save.promise;
      return base(input, init);
    }) as typeof fetch;
    render(<CutStudyClipPage />);
    const player = await openTake();
    fireEvent.timeUpdate(player, { target: { currentTime: 2 } });
    fireEvent.click(screen.getByRole('button', { name: /The cue is here/ }));
    expect(screen.getByTestId('sync-cue')).toHaveTextContent('Saving…');
    // The coach moves to the other angle while the save is out (the open file's button reads "Open again").
    fireEvent.click(screen.getAllByRole('button', { name: 'Open this take' })[0]!);
    await waitFor(() => expect(screen.getByText(/^Take 3 · /).textContent).toContain('· Open'));
    expect(screen.getByTestId('sync-cue')).not.toHaveTextContent('Saving…');
    await act(async () => { save.release(jsonResponse({ error: 'Not found' }, false)); });
    expect(screen.getByTestId('sync-cue')).not.toHaveTextContent('Not found');
    // Back on the first file, its refusal is there.
    fireEvent.click(screen.getAllByRole('button', { name: 'Open this take' })[0]!);
    await waitFor(() => expect(screen.getByTestId('sync-cue')).toHaveTextContent('Not found'));
  });

  test('a cue save on another angle neither frees this angle\'s cue button nor drops its refusal (automated review 4807725444)', async () => {
    const saves = [held(), held()];
    let posted = 0;
    mockFetch({
      released: withMarks([MARKED, { ...SAME_TAKE_OTHER_ANGLE, take_number: 3 }]),
      captureSession: () => { throw new Error('replaced below'); },
    });
    const base = global.fetch;
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === CAPTURE_SESSION_URL) return saves[posted++]!.promise;
      return base(input, init);
    }) as typeof fetch;
    render(<CutStudyClipPage />);
    const firstPlayer = await openTake();
    fireEvent.timeUpdate(firstPlayer, { target: { currentTime: 2 } });
    fireEvent.click(screen.getByRole('button', { name: /The cue is here/ }));
    expect(screen.getByTestId('sync-cue')).toHaveTextContent('Saving…');
    // The other angle, while the first save is out: its own cue is saved too.
    fireEvent.click(screen.getAllByRole('button', { name: 'Open this take' })[0]!);
    await waitFor(() => expect(screen.getByText(/^Take 3 · /).textContent).toContain('· Open'));
    fireEvent.timeUpdate(await screen.findByTestId('cutter-player'), { target: { currentTime: 3 } });
    fireEvent.click(screen.getByRole('button', { name: /The cue is here/ }));
    expect(screen.getByTestId('sync-cue')).toHaveTextContent('Saving…');
    // Back on the first angle, its save is still out: it reads "Saving…" and its button stays locked.
    fireEvent.click(screen.getAllByRole('button', { name: 'Open this take' })[0]!);
    await waitFor(() => expect(screen.getByText(/^Take 2 · /).textContent).toContain('· Open'));
    fireEvent.timeUpdate(await screen.findByTestId('cutter-player'), { target: { currentTime: 4 } });
    expect(screen.getByTestId('sync-cue')).toHaveTextContent('Saving…');
    expect(screen.getByRole('button', { name: /The cue is here/ })).toBeDisabled();
    expect(posted).toBe(2);
    // Its refusal lands while it is open, and is shown; the other angle's success does not wipe it.
    await act(async () => { saves[0]!.release(jsonResponse({ error: 'Not found' }, false)); });
    await waitFor(() => expect(screen.getByTestId('sync-cue')).toHaveTextContent('Not found'));
    await act(async () => { saves[1]!.release(jsonResponse({ ok: true, file: { syncCueMs: 3000 } })); });
    expect(screen.getByTestId('sync-cue')).toHaveTextContent('Not found');
  });

  test('a list read that left before a cue save does not put the old cue back', async () => {
    let releasedReads = 0;
    const staleRead = held();
    const cueAfterSave = { ...MARKED, file_facts: { ...MARKED.file_facts, syncCueMs: 1500 } };
    mockFetch({
      captureSession: (body) => body.action === 'set_take_marks'
        ? ({ ok: false, status: 409, json: async () => ({ error: 'changed' }) } as Response)
        : jsonResponse({ ok: true, file: { videoSessionId: 'vs-live', syncCueMs: 1500 } }),
    });
    const base = global.fetch;
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === RELEASED_URL) {
        releasedReads += 1;
        await base(input, init);
        if (releasedReads === 1) return jsonResponse({ ok: true, items: [MARKED], marks_available: true });
        if (releasedReads === 2) return staleRead.promise;
        return jsonResponse({ ok: true, items: [cueAfterSave], marks_available: true });
      }
      return base(input, init);
    }) as typeof fetch;
    render(<CutStudyClipPage />);
    const player = await openTake();
    // A 409 on the panel starts a list read, which is held.
    fireEvent.click(await screen.findByRole('button', { name: /Yes/ }));
    await waitFor(() => expect(releasedReads).toBe(2));
    fireEvent.timeUpdate(player, { target: { currentTime: 1.5 } });
    fireEvent.click(screen.getByRole('button', { name: /The cue is here/ }));
    await waitFor(() => expect(releasedReads).toBe(3));
    await act(async () => { staleRead.release(jsonResponse({ ok: true, items: [MARKED], marks_available: true })); });
    expect(screen.getByTestId('sync-cue')).toHaveTextContent(`✓ Sync cue: ${formatMediaOffset(1500)}`);
  });

  test('no footage, no panel: a refused link shows neither the cue button nor the adults-only question', async () => {
    mockFetch({
      released: withMarks(),
      stream: () => jsonResponse({ error: 'That footage could not be opened.' }, false),
    });
    render(<CutStudyClipPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open this take' }))[0]!);
    await screen.findByText('That footage could not be opened.');
    expect(screen.queryByTestId('take-marks')).toBeNull();
    expect(screen.getByRole('button', { name: /The cue is here/ })).toBeDisabled();
  });

  test('at the start of the footage the cue block says what to do, not only a disabled button', async () => {
    mockFetch({ released: withMarks() });
    render(<CutStudyClipPage />);
    const player = await openTake();
    await waitFor(() => expect(player).toHaveAttribute('src', 'https://blob.example/take.webm?sas'));
    expect(screen.getByTestId('sync-cue')).toHaveTextContent('Play or step the footage to the cue, then mark it.');
    fireEvent.timeUpdate(player, { target: { currentTime: 0.5 } });
    expect(screen.getByTestId('sync-cue')).not.toHaveTextContent('Play or step the footage to the cue');
  });

  test('a panel save refused because another screen changed the take re-reads the list', async () => {
    const fetchMock = mockFetch({
      released: withMarks(),
      captureSession: () => ({ ok: false, status: 409, json: async () => ({ error: 'changed' }) } as Response),
    });
    render(<CutStudyClipPage />);
    await openTake();
    await screen.findByTestId('take-marks');
    const releasedReads = () => requestedUrls(fetchMock).filter((url) => url === RELEASED_URL).length;
    const readsBefore = releasedReads();
    fireEvent.click(await screen.findByRole('button', { name: /Yes/ }));
    await waitFor(() => expect(releasedReads()).toBe(readsBefore + 1));
  });
});

describe('what the marks and the cue touch, and what they leave alone (review B, PR 2b)', () => {
  const PMARKED = {
    ...FOOTAGE_LIVE,
    capture_take_id: 'take-2',
    training_context: 'sparring',
    marks: { fighter1: { boxerGroupId: 'group-a', label: 'Boxer A' }, fighter2: null, adultsOnlyConfirmedAt: null },
    file_facts: { cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: null },
  };
  const PSIDE = { ...PMARKED, video_session_id: 'vs-side', file_name: 'take-2-side.webm' };
  const POTHER = { ...PMARKED, video_session_id: 'vs-side', file_name: 'take-3-front.webm', take_number: 3, capture_take_id: 'take-3' };
  const pWith = (items: unknown[]) => () => jsonResponse({ ok: true, items, marks_available: true });
  const echo = (body: Record<string, unknown>) => jsonResponse({ ok: true, file: { videoSessionId: 'vs-live', syncCueMs: body.sync_cue_ms } });
  async function pOpen() {
    fireEvent.click((await screen.findAllByRole('button', { name: 'Open this take' }))[0]!);
    return screen.findByTestId('cutter-player');
  }

  test('a cue marked on one angle leaves the other angle "Not marked"', async () => {
    const fetchMock = mockFetch({ released: pWith([PMARKED, PSIDE]), captureSession: echo });
    render(<CutStudyClipPage />);
    const player = await pOpen();
    fireEvent.timeUpdate(player, { target: { currentTime: 1.5 } });
    fireEvent.click(screen.getByRole('button', { name: /The cue is here/ }));
    await waitFor(() => expect(screen.getByTestId('sync-cue')).toHaveTextContent('✓ Sync cue:'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Open this take' })[0]!);
    await waitFor(() => expect(requestedUrls(fetchMock)).toContain(STREAM_URL('vs-side')));
    await waitFor(() => expect(screen.getByTestId('sync-cue')).toHaveTextContent('○ Sync cue: Not marked'));
  });

  test('an adults-only confirmation saved on one take does not show on another take', async () => {
    mockFetch({
      released: pWith([PMARKED, POTHER]),
      captureSession: () => jsonResponse({ ok: true, marks: { ...PMARKED.marks, adultsOnlyConfirmedAt: '2026-12-04T10:00:00.000Z' } }),
    });
    render(<CutStudyClipPage />);
    await pOpen();
    fireEvent.click(await screen.findByRole('button', { name: /Yes/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Yes/ })).toHaveAttribute('aria-pressed', 'true'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Open this take' })[0]!);
    await waitFor(() => expect(screen.getByRole('button', { name: /Yes/ })).toHaveAttribute('aria-pressed', 'false'));
  });

  test('the take\'s own context reaches the panel: a solo take reads "No one else" for an empty Fighter 2', async () => {
    mockFetch({ released: pWith([{ ...PMARKED, training_context: 'shadowboxing' }]) });
    render(<CutStudyClipPage />);
    await pOpen();
    await screen.findByTestId('take-marks');
    expect((screen.getByLabelText(/^Fighter 2/) as HTMLSelectElement).selectedOptions[0]!.textContent).toBe('No one else');
  });

  test('the marks gate nothing: with no fighters, no confirmation and no cue, a clip still cuts', async () => {
    const fetchMock = mockFetch({ released: pWith([{ ...PMARKED, marks: { fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null } }]) });
    render(<CutStudyClipPage />);
    await prepareCut(fetchMock);
    fireEvent.click(screen.getByRole('button', { name: 'Cut this clip' }));
    await waitFor(() => expect(requestedUrls(fetchMock)).toContain(CLIPS_URL));
  });

  test('no Clear button while nothing is marked', async () => {
    mockFetch({ released: pWith([PMARKED]) });
    render(<CutStudyClipPage />);
    await pOpen();
    await screen.findByTestId('sync-cue');
    expect(screen.queryByRole('button', { name: /Clear the cue/ })).toBeNull();
  });

  test('a take the marks read did not return shows the cue but no marks panel', async () => {
    mockFetch({ released: pWith([{ ...PMARKED, marks: null }]) });
    render(<CutStudyClipPage />);
    await pOpen();
    await screen.findByTestId('sync-cue');
    expect(screen.queryByTestId('take-marks')).toBeNull();
  });

  test('the cue button is enabled from 1 ms', async () => {
    mockFetch({ released: pWith([PMARKED]) });
    render(<CutStudyClipPage />);
    const player = await pOpen();
    fireEvent.timeUpdate(player, { target: { currentTime: 0.001 } });
    expect(screen.getByRole('button', { name: /The cue is here/ })).not.toBeDisabled();
  });

  test('the screen shows the cue the server stored, not the one it asked for', async () => {
    mockFetch({ released: pWith([PMARKED]), captureSession: () => jsonResponse({ ok: true, file: { videoSessionId: 'vs-live', syncCueMs: 1499 } }) });
    render(<CutStudyClipPage />);
    const player = await pOpen();
    fireEvent.timeUpdate(player, { target: { currentTime: 1.5 } });
    fireEvent.click(screen.getByRole('button', { name: /The cue is here/ }));
    await waitFor(() => expect(screen.getByTestId('sync-cue')).toHaveTextContent(`✓ Sync cue: ${formatMediaOffset(1499)}`));
  });

  test('an ok answer without the file is a refusal in words', async () => {
    mockFetch({ released: pWith([PMARKED]), captureSession: () => jsonResponse({ ok: true }) });
    render(<CutStudyClipPage />);
    const player = await pOpen();
    fireEvent.timeUpdate(player, { target: { currentTime: 1.5 } });
    fireEvent.click(screen.getByRole('button', { name: /The cue is here/ }));
    await waitFor(() => expect(screen.getByTestId('sync-cue')).toHaveTextContent('The sync cue could not be saved.'));
  });

  test('the cue buttons lock while a cue save is in flight', async () => {
    mockFetch({
      released: pWith([{ ...PMARKED, file_facts: { ...PMARKED.file_facts, syncCueMs: 2500 } }]),
      captureSession: () => new Promise<Response>(() => {}) as unknown as Response,
    });
    render(<CutStudyClipPage />);
    const player = await pOpen();
    fireEvent.timeUpdate(player, { target: { currentTime: 1.5 } });
    fireEvent.click(screen.getByRole('button', { name: /The cue is here/ }));
    await waitFor(() => expect(screen.getByTestId('sync-cue')).toHaveTextContent('Saving…'));
    expect(screen.getByRole('button', { name: /The cue is here/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Clear the cue/ })).toBeDisabled();
  });

  test('no minors wording anywhere on the cut screen with marks', async () => {
    mockFetch({ released: pWith([PMARKED]) });
    const { container } = render(<CutStudyClipPage />);
    await pOpen();
    await screen.findByTestId('take-marks');
    expect(container).not.toHaveTextContent(/\bminors?\b|\bchild(ren)?\b|under 18/i);
  });
});
