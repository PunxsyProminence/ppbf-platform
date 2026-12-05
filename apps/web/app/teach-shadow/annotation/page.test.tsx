/**
 * @jest-environment jsdom
 */

// The annotation bench.
//
// What this suite pins is the half of the contract that lives in the browser:
// an annotator cannot leave the clip, cannot type into a submitted set, and is
// never shown a visibility or certainty field they could skip. The server
// enforces all three again (and the database under it), so nothing here is the
// only guard -- but the page is where a coach actually meets the rules, and a
// page that quietly lets them past one produces work that gets refused on save.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import { BODY_POINTS_0_4 } from '@/src/server/pilot/calibration/ontology';

import CoachCalibrationPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

const PROJECT = {
  calibration_project_id: 'proj-1',
  name: 'Pilot study',
  ontology_version: 'boxing-ontology-0.1',
  status: 'annotating',
};

const CLIP = {
  calibration_clip_id: 'clip-1',
  calibration_project_id: 'proj-1',
  video_session_id: 'vid-1',
  athlete_id: 'ath-1',
  clip_code: 'C-01',
  start_ms: 12_000,
  end_ms: 18_000,
  primary_sampling_reason: 'combination',
  playable: true,
};

const OPEN_SET = {
  annotation_set_id: 'set-1',
  calibration_clip_id: 'clip-1',
  annotator_account_id: 'coach-1',
  ontology_version: 'boxing-ontology-0.1',
  status: 'in_progress',
  submitted_at: null,
  pass_number: 1,
};

const PUNCH_EVENT = {
  event_id: 'evt-1',
  event_class: 'punch',
  actor_track: 'red corner',
  opponent_track: null,
  start_ms: 12_400,
  end_ms: 12_800,
  contact_ms: null,
  peak_ms: null,
  physical_hand: 'left',
  hand_role: 'lead',
  stance: null,
  punch_type: 'lead_straight',
  target_zone: 'head',
  contact_result: 'clean_target_contact',
  contact_zone: null,
  defense_type: null,
  visibility: 'partially_occluded',
  certainty: 'probable',
  combination_group: null,
  sequence_order: null,
  counter_against_event_id: null,
  defends_against_event_id: null,
};

const BODY_POINT_SET = { ...OPEN_SET, ontology_version: 'boxing-ontology-0.4' };

/* A body-points answer with one moment opened and two points on it, as the
   server shapes it: the set's own point list in marking order (0.4's 23),
   and the missing list in the server's wording verbatim. */
const BODY_DATA = {
  ok: true,
  set: BODY_POINT_SET,
  expected_points: [...BODY_POINTS_0_4],
  moments: [
    {
      body_moment_id: 'mom-1',
      event_id: 'evt-1',
      moment_slot: 'start',
      moment_kind: 'start',
      observation_ms: 12_400,
      event_start_ms: 12_400,
      event_end_ms: 12_800,
      lead_side: 'orthodox',
      guard_type: null,
      source_frame_width_px: null,
      source_frame_height_px: null,
      points: [
        { body_point_id: 'p-1', point_code: 'nose', state: 'placed', x_norm: 0.5, y_norm: 0.2 },
        { body_point_id: 'p-2', point_code: 'chin', state: 'not_visible', x_norm: null, y_norm: null },
      ],
    },
  ],
  stance_labels: [],
  missing: [
    'evt-1: end moment',
    'evt-1: middle moment',
    'evt-1: stance type',
    'evt-1: start guard',
    'evt-1: start points, 2 of 23',
  ],
};

interface Options {
  set?: unknown;
  events?: unknown[];
  eventsResponse?: () => { ok: boolean; body: unknown };
  /** The body-points answer: a value, or a function called per read (which
   * may return a promise, or throw to stand for a network failure). */
  bodyData?: unknown | (() => unknown);
  bodyDataOk?: boolean;
  submitResponse?: () => { ok: boolean; body: unknown };
  /** The set the submit route answers with (before its status is set). */
  submitSet?: unknown;
  /** A body-points write's answer; undefined falls back to the echo. */
  bodyWriteResponse?: (path: string, method: string, body: Record<string, unknown>) => { ok: boolean; body: unknown } | undefined;
  /** The answer to a re-mark (`remark: true`); by default the new pass, `afterRemark.set`.
   * `opened` says the server opened the next pass although it refused (an
   * audit failure, another window). 'throw' and 'throw-after-opening' stand
   * for a lost answer. It may return a promise. */
  remarkResponse?: () => RemarkOutcome | Promise<RemarkOutcome>;
  /** Called for each read of the workspace, numbered from 1; an answer here
   * replaces the usual one, and 'throw' stands for a network failure. */
  workspaceAnswer?: (readNumber: number) => { ok: boolean; body: unknown } | 'throw' | undefined;
  /** The project the workspace reads carry; PROJECT by default. */
  project?: unknown;
  /** Awaited before the stream link answers, to hold the clip load there. */
  streamGate?: () => Promise<void>;
  /** What the workspace read answers once a re-mark has been opened. */
  afterRemark?: { set: unknown; events: unknown[] };
}

type RemarkOutcome = { ok: boolean; body: unknown; opened?: boolean } | 'throw' | 'throw-after-opening';

const calls: Array<{ url: string; method: string; body: unknown }> = [];

function mockFetch(options: Options = {}) {
  let remarked = false;
  let workspaceReads = 0;
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({
      url,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    });

    const json = (body: unknown, ok = true) => ({
      ok,
      status: ok ? 200 : 400,
      json: async () => body,
      headers: new Headers(),
    } as unknown as Response);

    if (url.includes('/api/pilot/calibration/projects')) {
      return json({ ok: true, projects: [PROJECT] });
    }
    if (url.includes('/api/pilot/calibration/clips')) {
      return json({ ok: true, clips: [CLIP] });
    }
    if (url.includes('/api/pilot/calibration/body-points/')) {
      const path = url.slice(url.indexOf('/body-points/') + '/body-points'.length);
      const sent = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
      const outcome = options.bodyWriteResponse?.(path, method, sent);
      if (outcome) return json(outcome.body, outcome.ok);
      // The routes' own shapes, echoing what was sent.
      if (path === '/moments' && method === 'POST') {
        return json({ ok: true, moment: { ...BODY_DATA.moments[0], body_moment_id: 'mom-new', event_id: sent.event_id, moment_slot: sent.moment_slot, observation_ms: sent.observation_ms ?? 12_400, points: [] } });
      }
      if (path === '/moments' && method === 'PUT') {
        return json({ ok: true, moment: { ...BODY_DATA.moments[0], lead_side: sent.lead_side ?? null, guard_type: sent.guard_type ?? null, points: undefined } });
      }
      if (path === '/points' && method === 'PUT') {
        const marks = sent.points as { point_code: string; state: string; x_norm?: number; y_norm?: number }[];
        return json({
          ok: true,
          points: [
            ...BODY_DATA.moments[0].points.filter((p) => !marks.some((m) => m.point_code === p.point_code)),
            ...marks.map((m, i) => ({ body_point_id: `p-new-${i}`, point_code: m.point_code, state: m.state, x_norm: m.x_norm ?? null, y_norm: m.y_norm ?? null })),
          ],
        });
      }
      if (path === '/stance' && method === 'PUT') {
        return json({ ok: true, stance_label: { event_id: sent.event_id, stance_type: sent.stance_type } });
      }
      return json({ ok: true });
    }
    if (url.includes('/api/pilot/calibration/body-points')) {
      if (options.bodyDataOk === false) {
        return json({ error: 'Not found: no such annotation set in this organization' }, false);
      }
      const answer = typeof options.bodyData === 'function'
        ? (options.bodyData as () => unknown)()
        : options.bodyData ?? BODY_DATA;
      return json(await answer);
    }
    if (url.includes('/api/pilot/calibration/annotation-set/submit')) {
      if (options.submitResponse) {
        const outcome = options.submitResponse();
        return json(outcome.body, outcome.ok);
      }
      const base = (options.submitSet ?? OPEN_SET) as typeof OPEN_SET;
      return json({
        ok: true,
        set: { ...base, status: 'submitted', submitted_at: '2026-08-27T10:00:00.000Z' },
        event_count: 1,
      });
    }
    if (url.includes('/api/pilot/calibration/annotation-set')) {
      if (method === 'POST' && typeof init?.body === 'string' && (JSON.parse(init.body) as { remark?: unknown }).remark === true) {
        const outcome = await (options.remarkResponse?.() ?? { ok: true, body: { ok: true, created: true, set: options.afterRemark?.set } });
        if (outcome === 'throw') throw new TypeError('Failed to fetch');
        if (outcome === 'throw-after-opening') {
          remarked = true;
          throw new TypeError('Failed to fetch');
        }
        if (outcome.ok || outcome.opened) remarked = true;
        return json(outcome.body, outcome.ok);
      }
      if (method === 'POST') {
        return json({ ok: true, created: true, set: OPEN_SET });
      }
      workspaceReads += 1;
      const answer = options.workspaceAnswer?.(workspaceReads);
      if (answer === 'throw') throw new TypeError('Failed to fetch');
      if (answer) return json(answer.body, answer.ok);
      if (remarked && options.afterRemark) {
        return json({ ok: true, project: options.project ?? PROJECT, clip: CLIP, set: options.afterRemark.set, events: options.afterRemark.events });
      }
      return json({
        ok: true,
        project: options.project ?? PROJECT,
        clip: CLIP,
        set: options.set === undefined ? OPEN_SET : options.set,
        events: options.events ?? [],
      });
    }
    if (url.includes('/api/pilot/calibration/events')) {
      const outcome = options.eventsResponse?.() ?? { ok: true, body: { ok: true } };
      return json(outcome.body, outcome.ok);
    }
    if (url.includes('/api/pilot/teach-shadow/footage/')) {
      await options.streamGate?.();
      // The teaching door's own response shape, not the Film Study route's:
      // it carries no `title`, and a mock that offered one would let a later
      // change read a field the live route never sends.
      return json({
        ok: true,
        video_session_id: 'vid-1',
        file_name: 'take-1.mp4',
        stream_url: 'https://blob.example/clip.mp4?sig=abc',
        expires_in_minutes: 60,
      });
    }
    // NO BRANCH FOR THE FILM STUDY VIDEO ROUTE, deliberately. That route
    // refuses take-backed footage, which is the only footage a clip can come
    // from, so a page that asked it would get no stream -- and gets none here.
    return json({ ok: true });
  }) as unknown as typeof fetch;
}

async function openClip() {
  await act(async () => {
    render(<CoachCalibrationPage />);
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Calibration project'), { target: { value: 'proj-1' } });
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Clip'), { target: { value: 'clip-1' } });
  });
}

beforeEach(() => {
  calls.length = 0;
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('opening a clip starts the playhead at the clip start, not at zero', async () => {
  global.fetch = mockFetch();

  await openClip();

  expect(screen.getByTestId('playhead').textContent).toContain('0:12.000');
  expect(screen.getByTestId('playhead').textContent).toContain('0:00.000 into the clip');
});

test('the stream comes from the teaching footage door, never the Film Study route or the review link', async () => {
  /*
   * THIS TEST USED TO PIN THE DEFECT. It required the Film Study video route,
   * which refuses take-backed footage -- the only footage a clip can be cut
   * from -- so the suite was green while the labelling screen could not play
   * a single clip it was allowed to show.
   */
  global.fetch = mockFetch();

  await openClip();

  const streamCalls = calls.filter((call) => call.url.includes('/api/pilot/teach-shadow/footage/'));
  expect(streamCalls).toHaveLength(1);
  expect(streamCalls[0].url).toMatch(/\/api\/pilot\/teach-shadow\/footage\/vid-1\/stream$/);
  expect(streamCalls[0].method).toBe('GET');
  expect(calls.some((call) => call.url.includes('/api/pilot/video'))).toBe(false);
  expect(calls.some((call) => call.url.includes('review-link'))).toBe(false);

  // And the player actually received it: a page that asked the right door and
  // dropped the answer would pass every assertion above.
  await waitFor(() => {
    expect(document.querySelector('video')?.getAttribute('src')).toBe('https://blob.example/clip.mp4?sig=abc');
  });
});

test('seeking past the end of the clip lands on the end, not past it', async () => {
  global.fetch = mockFetch();

  await openClip();

  await act(async () => {
    fireEvent.change(screen.getByLabelText('Seek within the clip'), { target: { value: '99000' } });
  });
  expect(screen.getByTestId('playhead').textContent).toContain('0:18.000');

  await act(async () => {
    fireEvent.change(screen.getByLabelText('Seek within the clip'), { target: { value: '0' } });
  });
  expect(screen.getByTestId('playhead').textContent).toContain('0:12.000');
});

test('stepping forward past the end of the clip stops at the end', async () => {
  global.fetch = mockFetch();

  await openClip();

  // Eight one-second steps from 12.000 would reach 20.000; the clip ends at
  // 18.000. Deliberately driven through the step buttons rather than the range
  // input: a range element clamps to its own max in the browser, so a test
  // that only scrubbed would pass with no clamp in the page at all.
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '+1000ms' }));
    });
  }

  expect(screen.getByTestId('playhead').textContent).toContain('0:18.000');
});

test('stepping backward from the clip start does not walk out of the clip', async () => {
  global.fetch = mockFetch();

  await openClip();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '-1000ms' }));
  });

  expect(screen.getByTestId('playhead').textContent).toContain('0:12.000');
});

test('a punch form asks for visibility and certainty in the open, not behind a disclosure', async () => {
  global.fetch = mockFetch();

  await openClip();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add punch' }));
  });

  const visibility = screen.getByLabelText('Visibility (of the footage)');
  const certainty = screen.getByLabelText('Certainty (yours)');
  expect(visibility).toBeTruthy();
  expect(certainty).toBeTruthy();
  // Neither may sit inside the collapsed <details> block.
  expect(visibility.closest('details')).toBeNull();
  expect(certainty.closest('details')).toBeNull();
  // And neither is answered for the annotator.
  expect((visibility as HTMLSelectElement).value).toBe('');
  expect((certainty as HTMLSelectElement).value).toBe('');
});

test('a punch is posted with the labels the annotator chose', async () => {
  global.fetch = mockFetch();

  await openClip();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add punch' }));
  });

  await act(async () => {
    fireEvent.change(screen.getByLabelText('Actor (which fighter)'), { target: { value: 'red corner' } });
    fireEvent.change(screen.getByLabelText('Punch type'), { target: { value: 'rear_hook' } });
    fireEvent.change(screen.getByLabelText('Physical hand'), { target: { value: 'right' } });
    fireEvent.change(screen.getByLabelText('Hand role'), { target: { value: 'rear' } });
    fireEvent.change(screen.getByLabelText('Target zone (aimed at)'), { target: { value: 'torso' } });
    fireEvent.change(screen.getByLabelText('Contact result'), { target: { value: 'guard_contact' } });
    fireEvent.change(screen.getByLabelText('Visibility (of the footage)'), { target: { value: 'clear' } });
    fireEvent.change(screen.getByLabelText('Certainty (yours)'), { target: { value: 'uncertain' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
  });

  const write = calls.find((call) => call.url.includes('/calibration/events'));
  expect(write?.method).toBe('POST');
  expect(write?.body).toMatchObject({
    annotation_set_id: 'set-1',
    event_class: 'punch',
    actor_track: 'red corner',
    punch_type: 'rear_hook',
    physical_hand: 'right',
    hand_role: 'rear',
    target_zone: 'torso',
    contact_result: 'guard_contact',
    visibility: 'clear',
    certainty: 'uncertain',
    start_ms: 12_000,
  });
});

test('a defense is posted with no punch fields attached to it', async () => {
  global.fetch = mockFetch();

  await openClip();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add defense' }));
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Actor (which fighter)'), { target: { value: 'blue corner' } });
    fireEvent.change(screen.getByLabelText('Defense type'), { target: { value: 'slip' } });
    fireEvent.change(screen.getByLabelText('Visibility (of the footage)'), { target: { value: 'camera_cut' } });
    fireEvent.change(screen.getByLabelText('Certainty (yours)'), { target: { value: 'probable' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
  });

  const write = calls.find((call) => call.url.includes('/calibration/events'));
  const body = write?.body as Record<string, unknown>;
  expect(body.event_class).toBe('defense');
  expect(body.defense_type).toBe('slip');
  expect(body.punch_type).toBe('');
  expect(body.target_zone).toBe('');
  expect(body.contact_result).toBe('');
  expect(body.combination_group).toBe('');
});

test('a span that runs backwards is refused before it reaches the server', async () => {
  global.fetch = mockFetch();

  await openClip();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add punch' }));
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('End (ms, video time)'), { target: { value: '12000' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
  });

  expect(screen.getByRole('alert').textContent).toContain('stay inside the clip');
  expect(calls.some((call) => call.url.includes('/calibration/events'))).toBe(false);
});

test('a timestamp typed outside the clip is pulled back to the clip', async () => {
  global.fetch = mockFetch();

  await openClip();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add punch' }));
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Start (ms, video time)'), { target: { value: '999999' } });
  });

  expect((screen.getByLabelText('Start (ms, video time)') as HTMLInputElement).value).toBe('18000');
});

test('an existing event can be edited, and the edit replaces that event', async () => {
  global.fetch = mockFetch({ events: [PUNCH_EVENT] });

  await openClip();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  });

  expect((screen.getByLabelText('Punch type') as HTMLSelectElement).value).toBe('lead_straight');

  await act(async () => {
    fireEvent.change(screen.getByLabelText('Punch type'), { target: { value: 'lead_hook' } });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save replacement' }));
  });

  const write = calls.find((call) => call.url.includes('/calibration/events'));
  expect(write?.method).toBe('PUT');
  expect(write?.body).toMatchObject({ event_id: 'evt-1', punch_type: 'lead_hook' });
});

test('an event can be withdrawn', async () => {
  global.fetch = mockFetch({ events: [PUNCH_EVENT] });

  await openClip();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  });

  const write = calls.find((call) => call.url.includes('/calibration/events'));
  expect(write?.method).toBe('DELETE');
  expect(write?.body).toMatchObject({ annotation_set_id: 'set-1', event_id: 'evt-1' });
});

test('a refusal from the server is shown to the annotator in its own words', async () => {
  global.fetch = mockFetch({
    eventsResponse: () => ({
      ok: false,
      body: { error: 'Missing punch_type: not a value in boxing-ontology-0.1' },
    }),
  });

  await openClip();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Add punch' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
  });

  await waitFor(() => {
    expect(screen.getByRole('alert').textContent).toContain('Missing punch_type');
  });
});

test('submitting takes a confirmation and then locks the set', async () => {
  global.fetch = mockFetch({ events: [PUNCH_EVENT] });

  await openClip();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Submit annotation set' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Yes, submit 1 event/ }));
  });

  expect(calls.some((call) => call.url.includes('/annotation-set/submit'))).toBe(true);
  expect(screen.getByText('Submitted · read-only')).toBeTruthy();
});

describe('a submitted set', () => {
  const SUBMITTED = { ...OPEN_SET, status: 'submitted', submitted_at: '2026-08-01T00:00:00.000Z' };

  test('offers no way to add, edit, delete or submit again', async () => {
    global.fetch = mockFetch({ set: SUBMITTED, events: [PUNCH_EVENT] });

    await openClip();

    expect(screen.queryByRole('button', { name: 'Add punch' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add defense' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit annotation set' })).toBeNull();
  });

  test('says plainly that it cannot be reopened, and still shows the work', async () => {
    global.fetch = mockFetch({ set: SUBMITTED, events: [PUNCH_EVENT] });

    await openClip();

    expect(screen.getAllByText(/read-only/).length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('annotation-event')).toHaveLength(1);
    expect(screen.getByText(/visibility partially occluded/)).toBeTruthy();
  });

  test('a status this build does not recognise is treated as closed', async () => {
    global.fetch = mockFetch({ set: { ...OPEN_SET, status: 'adjudicated' }, events: [] });

    await openClip();

    expect(screen.queryByRole('button', { name: 'Add punch' })).toBeNull();
  });
});

test('a clip with no set of the annotator\'s own offers to open one', async () => {
  global.fetch = mockFetch({ set: null });

  await openClip();

  expect(screen.getByRole('button', { name: 'Open my annotation set' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Add punch' })).toBeNull();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Open my annotation set' }));
  });

  const open = calls.find(
    (call) => call.url.endsWith('/calibration/annotation-set') && call.method === 'POST',
  );
  expect(open?.body).toMatchObject({ calibration_clip_id: 'clip-1' });
});

describe('body points', () => {
  const bodyPointCalls = () => calls.filter((call) => call.url.includes('/api/pilot/calibration/body-points'));

  test('a 0.1 set is never asked for body points and shows no body-point section', async () => {
    global.fetch = mockFetch({ events: [PUNCH_EVENT] });

    await openClip();
    // And after an event write, which is when a body-point set re-reads.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    });

    expect(bodyPointCalls()).toHaveLength(0);
    expect(screen.queryByTestId('body-point-progress')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add punch' })).toBeTruthy();
  });

  test('on a body-point set, who did it is Fighter 1 or Fighter 2, picked by the coach (OD-2026-10-08-005 A-Q10a)', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [{ ...PUNCH_EVENT, actor_track: 'fighter_2' }] });

    await openClip();
    // The saved event reads as the coach would say it.
    expect(screen.getByTestId('annotation-event').textContent).toContain('Fighter 2');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add defense' }));
    });
    const actor = screen.getByLabelText('Who did it') as HTMLSelectElement;
    const opponent = screen.getByLabelText('Against (optional)') as HTMLSelectElement;
    // A choice, not a text box, and nothing pre-picked.
    expect(actor.tagName).toBe('SELECT');
    expect([...actor.options].map((option) => option.textContent)).toEqual(['Choose…', 'Fighter 1', 'Fighter 2']);
    expect(actor.value).toBe('');
    expect([...opponent.options].map((option) => option.textContent)).toEqual(['Nobody', 'Fighter 1', 'Fighter 2']);
    expect(screen.queryByLabelText('Actor (which fighter)')).toBeNull();

    await act(async () => {
      fireEvent.change(actor, { target: { value: 'fighter_2' } });
      fireEvent.change(opponent, { target: { value: 'fighter_1' } });
      fireEvent.change(screen.getByLabelText('Defense type'), { target: { value: 'slip' } });
      fireEvent.change(screen.getByLabelText('Visibility (of the footage)'), { target: { value: 'clear' } });
      fireEvent.change(screen.getByLabelText('Certainty (yours)'), { target: { value: 'clear' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
    });

    const write = calls.find((call) => call.url.includes('/calibration/events') && call.method === 'POST');
    expect(write?.body).toMatchObject({ actor_track: 'fighter_2', opponent_track: 'fighter_1' });
  });

  test('a body-point set reads its marks and shows the server\'s count and missing list', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [PUNCH_EVENT] });

    await openClip();

    const reads = bodyPointCalls();
    expect(reads).toHaveLength(1);
    expect(reads[0].method).toBe('GET');
    expect(reads[0].url).toMatch(/\/api\/pilot\/calibration\/body-points\?annotation_set_id=set-1$/);

    const section = screen.getByTestId('body-point-progress');
    expect(section.textContent).toContain('5 items still to mark');
    expect(screen.getByTestId('body-point-totals').textContent).toBe(
      'Points 2 of 69 · moments opened 1 of 3 · stance types 0 of 1',
    );
    expect(section.textContent).toContain('start at 0:12.400 · 2 of 23 points · lead side orthodox · guard not set');
    expect(section.textContent).toContain('middle · not opened');
    // On an in-progress set the stance type is a control, not a line.
    expect((screen.getByLabelText('Stance type (once per event)') as HTMLSelectElement).value).toBe('');

    // The server's wording after the colon is kept; the event id in front is
    // swapped for the event's place in the clip.
    const missing = screen.getByTestId('body-point-missing').textContent ?? '';
    expect(missing).toContain('punch at 0:12.400 (red corner): start points, 2 of 23');
    expect(missing).toContain('punch at 0:12.400 (red corner): stance type');
    expect(missing).not.toContain('evt-1');
  });

  test('body points are re-read after an event write, and the re-read is what is shown', async () => {
    let reads = 0;
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyData: () => {
        reads += 1;
        // The second read answers as the database would after the event's
        // marks were cascaded away.
        return reads === 1 ? BODY_DATA : { ...BODY_DATA, moments: [], missing: ['evt-1: start moment'] };
      },
    });

    await openClip();
    expect(screen.getByTestId('body-point-totals').textContent).toContain('Points 2 of 69');

    // The event holds marks, so Delete asks first (slice c); the write is
    // the second press.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete it anyway' }));
    });

    expect(bodyPointCalls()).toHaveLength(2);
    await waitFor(() => {
      expect(screen.getByTestId('body-point-totals').textContent).toContain('Points 0 of 69');
    });
    expect(screen.getByTestId('body-point-progress').textContent).toContain('1 item still to mark');
  });

  test('body points are read when a set is opened, and again after submit', async () => {
    global.fetch = mockFetch({ set: null, events: [] });

    await openClip();
    expect(bodyPointCalls()).toHaveLength(0);

    // The mock's POST answers with OPEN_SET (0.1), so opening it must not
    // read body points either; the read happens only for a body-point set.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open my annotation set' }));
    });
    expect(bodyPointCalls()).toHaveLength(0);

    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      submitSet: BODY_POINT_SET,
      bodyData: { ...BODY_DATA, missing: [] },
    });
    calls.length = 0;
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Clip'), { target: { value: '' } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Clip'), { target: { value: 'clip-1' } });
    });
    expect(bodyPointCalls()).toHaveLength(1);

    // Pressing Submit re-reads the marks (the gate, slice c): read 2.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit annotation set' }));
    });
    expect(bodyPointCalls()).toHaveLength(2);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Yes, submit 1 event/ }));
    });
    // And once more after the set is locked, for the read-only view: read 3.
    expect(bodyPointCalls()).toHaveLength(3);
    expect(screen.getByTestId('body-point-progress')).toBeTruthy();
  });

  test('a refused submit re-reads the marks so the panel shows what the server named', async () => {
    let reads = 0;
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyData: () => {
        reads += 1;
        // Reads 1 (open) and 2 (the gate's re-read) say complete; the server
        // then refuses anyway (a write from another tab landed in between),
        // and read 3 shows what it named.
        return reads <= 2 ? { ...BODY_DATA, missing: [] } : BODY_DATA;
      },
      submitResponse: () => ({
        ok: false,
        body: {
          error: 'Missing body points: 5 items still to mark',
          code: 'CALIBRATION_BODY_POINTS_INCOMPLETE',
          missing: BODY_DATA.missing,
        },
      }),
    });

    await openClip();
    expect(screen.getByTestId('body-point-progress').textContent).toContain('Complete');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit annotation set' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Yes, submit 1 event/ }));
    });

    // The route's own list is shown with the refusal, made readable.
    const alert = screen.getByRole('alert').textContent ?? '';
    expect(alert).toContain('Missing body points');
    expect(alert).toContain('Still to mark: punch at 0:12.400 (red corner): end moment;');
    await waitFor(() => {
      expect(screen.getByTestId('body-point-progress').textContent).toContain('5 items still to mark');
    });
    expect(screen.queryByRole('button', { name: /Yes, submit/ })).toBeNull();
  });

  test('a body-points reply that lands after the clip was left is dropped', async () => {
    let release: (() => void) | null = null;
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyData: () => new Promise<unknown>((resolve) => {
        release = () => resolve(BODY_DATA);
      }),
    });

    await openClip();
    expect(bodyPointCalls()).toHaveLength(1);
    expect(screen.queryByTestId('body-point-progress')).toBeNull();

    // The coach leaves the clip before the read answers.
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Clip'), { target: { value: '' } });
    });
    await act(async () => {
      release?.();
    });

    expect(screen.queryByTestId('body-point-progress')).toBeNull();
  });

  test('a body-points read that fails outright is reported, and the events still show', async () => {
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyData: () => { throw new TypeError('Failed to fetch'); },
    });

    await openClip();

    expect(screen.getByRole('alert').textContent).toContain('could not be read');
    expect(screen.getAllByTestId('annotation-event')).toHaveLength(1);
  });

  test('a complete set says so, with nothing still to mark', async () => {
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyData: { ...BODY_DATA, missing: [] },
    });

    await openClip();

    expect(screen.getByTestId('body-point-progress').textContent).toContain('Complete');
    expect(screen.queryByTestId('body-point-missing')).toBeNull();
  });

  test('a refused body-points read is shown beside the section, and the events still show', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [PUNCH_EVENT], bodyDataOk: false });

    await openClip();

    expect(screen.getByRole('alert').textContent).toContain('Body points could not be read');
    expect(screen.queryByTestId('body-point-progress')).toBeNull();
    expect(screen.getAllByTestId('annotation-event')).toHaveLength(1);
  });

  test('a submitted body-point set still shows its marks, read-only', async () => {
    global.fetch = mockFetch({
      set: { ...BODY_POINT_SET, status: 'submitted', submitted_at: '2026-08-01T00:00:00.000Z' },
      events: [PUNCH_EVENT],
      bodyData: { ...BODY_DATA, missing: [] },
    });

    await openClip();

    expect(screen.getByTestId('body-point-progress')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});

describe('the submit gate and the edit warning (body-point sets)', () => {
  const bodyPointReads = () => calls.filter((call) => call.url.includes('/body-points?'));

  test('Submit cannot be pressed while the server lists missing items, and the count is shown', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [PUNCH_EVENT] });

    await openClip();

    const submit = screen.getByRole('button', { name: 'Submit annotation set' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(screen.getByTestId('submit-gate').textContent).toBe('5 items still to mark · listed under Body points');
    await act(async () => {
      fireEvent.click(submit);
    });
    expect(screen.queryByRole('button', { name: /Yes, submit/ })).toBeNull();
    expect(calls.some((call) => call.url.includes('/annotation-set/submit'))).toBe(false);
  });

  test('Submit re-reads the marks first; a missing item that appeared since stops it before the confirmation', async () => {
    let reads = 0;
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyData: () => {
        reads += 1;
        return reads === 1 ? { ...BODY_DATA, missing: [] } : BODY_DATA;
      },
    });

    await openClip();
    expect((screen.getByRole('button', { name: 'Submit annotation set' }) as HTMLButtonElement).disabled).toBe(false);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit annotation set' }));
    });

    expect(bodyPointReads()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Yes, submit/ })).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('5 items are still to mark');
    expect((screen.getByRole('button', { name: 'Submit annotation set' }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls.some((call) => call.url.includes('/annotation-set/submit'))).toBe(false);
  });

  test('a 0.1 set submits as before: no gate, no re-read', async () => {
    global.fetch = mockFetch({ events: [PUNCH_EVENT] });

    await openClip();
    expect((screen.getByRole('button', { name: 'Submit annotation set' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: 'Edit' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit annotation set' }));
    });
    expect(screen.getByRole('button', { name: /Yes, submit 1 event/ })).toBeTruthy();
    expect(bodyPointReads()).toHaveLength(0);
    expect(screen.queryByTestId('submit-gate')).toBeNull();
  });

  test('editing an event that holds marks opens the editor at once: no replace warning, and the save is a PATCH', async () => {
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [{ ...PUNCH_EVENT, contact_ms: 12_600 }],
      bodyData: { ...BODY_DATA, stance_labels: [{ event_id: 'evt-1', stance_type: 'other' }] },
    });

    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    });
    expect(screen.queryByTestId('event-marks-warning')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Edit event' })).toBeTruthy();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Punch type'), { target: { value: 'lead_hook' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });

    expect(screen.queryByTestId('save-marks-warning')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Replace it and remove the marks' })).toBeNull();
    const writes = calls.filter((call) => call.url.includes('/calibration/events') && call.method !== 'GET');
    expect(writes.map((write) => write.method)).toEqual(['PATCH']);
    expect(writes[0].body).toMatchObject({ event_id: 'evt-1', punch_type: 'lead_hook' });
  });

  test('a field the server refuses on a marked event is shown in the server\'s own words', async () => {
    const refusal = 'Conflict: this event has body marks, so its start cannot change. Remove its marked moments first.';
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [{ ...PUNCH_EVENT, contact_ms: 12_600 }],
      eventsResponse: () => ({ ok: false, body: { error: refusal } }),
    });

    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(refusal);
    });
  });

  test('deleting an event that holds marks warns first; nothing is sent until the second press', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [PUNCH_EVENT] });

    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    });
    expect(calls.some((call) => call.url.includes('/calibration/events'))).toBe(false);
    expect(screen.getByTestId('event-marks-warning').textContent).toContain('Deleting the event removes all of them.');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete it anyway' }));
    });
    const write = calls.find((call) => call.url.includes('/calibration/events'));
    expect(write?.method).toBe('DELETE');
  });

  test('while the marks are unread, Edit, Delete and Submit wait rather than act as if there were none', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [PUNCH_EVENT], bodyDataOk: false });

    await openClip();

    expect((screen.getByRole('button', { name: 'Edit' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Submit annotation set' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByTestId('annotation-event')).toHaveLength(1);
  });

  test('a failed re-read on Submit keeps the marks on screen and the button pressable', async () => {
    let reads = 0;
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyData: () => {
        reads += 1;
        if (reads === 2) throw new TypeError('Failed to fetch');
        return { ...BODY_DATA, missing: [] };
      },
    });

    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit annotation set' }));
    });

    // Two alerts: the page's refusal and the panel's own "could not be read".
    expect(screen.getAllByRole('alert').map((node) => node.textContent).join(' ')).toContain('Press Submit again');
    expect(screen.getByTestId('body-point-progress')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Submit annotation set' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: /Yes, submit/ })).toBeNull();
  });

  test('an open delete confirm closes when the marks it counts are removed, rather than claim a link', async () => {
    let reads = 0;
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyData: () => {
        reads += 1;
        return reads === 1 ? BODY_DATA : { ...BODY_DATA, moments: [], missing: [] };
      },
    });

    await openClip();
    await act(async () => {
      fireEvent.click(within(screen.getByTestId('annotation-event')).getByRole('button', { name: 'Delete' }));
    });
    expect(screen.getByTestId('event-marks-warning').textContent).toContain('2 points on 1 moment');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove start moment' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Yes, remove it and its 2 points' }));
    });

    expect(screen.queryByTestId('event-marks-warning')).toBeNull();
    expect(screen.queryByText(/linked to a received punch/)).toBeNull();
  });

  test('an event with no marks edits and deletes without a warning', async () => {
    const BARE = { ...PUNCH_EVENT, event_id: 'evt-2', start_ms: 13_000, end_ms: 13_300 };
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [BARE] });

    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    });
    expect(screen.queryByTestId('event-marks-warning')).toBeNull();
    expect(screen.getByLabelText('Punch type')).toBeTruthy();
  });
});

describe('body-point marking', () => {
  const writes = () => calls.filter((call) => call.url.includes('/api/pilot/calibration/body-points/'));

  /* jsdom lays nothing out and its <video> has no picture; the canvas reads
     these, so the page's tap path needs them to exist. A 1920x1080 video in
     a 400x225 box: the picture fills it. */
  const videoProps = { videoWidth: 1920, videoHeight: 1080, clientWidth: 400, clientHeight: 225 };
  let pause: jest.SpyInstance;
  beforeEach(() => {
    for (const [name, value] of Object.entries(videoProps)) {
      Object.defineProperty(HTMLVideoElement.prototype, name, { configurable: true, get: () => value });
    }
    // jsdom's pause() throws "not implemented"; the page holds the video on
    // the moment by pausing it, and the hold is what is asserted below.
    pause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  });
  afterEach(() => {
    for (const name of Object.keys(videoProps)) {
      delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>)[name];
    }
    pause.mockRestore();
  });

  async function openStartMoment() {
    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark start' }));
    });
    await waitFor(() => {
      expect(screen.getByTestId('body-point-moment-panel')).toBeTruthy();
    });
  }

  test('opening a start moment posts the slot with no time, then holds the video on the server\'s time', async () => {
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyData: { ...BODY_DATA, moments: [] },
    });

    await openClip();
    // The playhead is at the clip start (12.000); the event starts at 12.400.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open start' }));
    });

    const open = writes().find((call) => call.method === 'POST');
    expect(open?.body).toEqual({ annotation_set_id: 'set-1', event_id: 'evt-1', moment_slot: 'start', source_frame_width_px: 1920, source_frame_height_px: 1080 });
    expect(screen.getByTestId('playhead').textContent).toContain('0:12.400');
    expect(pause).toHaveBeenCalled();
  });

  test('opening the middle of an event with no contact time sends the playhead, held inside the event', async () => {
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyData: { ...BODY_DATA, moments: [] },
    });

    await openClip();
    expect(screen.getByRole('button', { name: 'Open middle at playhead (full extension)' })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open middle at playhead (full extension)' }));
    });

    const open = writes().find((call) => call.method === 'POST');
    // Playhead 12.000 is before the event's 12.400 start: pulled to it.
    expect(open?.body).toMatchObject({ moment_slot: 'middle', observation_ms: 12_400 });
  });

  test('the middle of an event with a contact time is opened without a time', async () => {
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [{ ...PUNCH_EVENT, contact_ms: 12_600 }],
      bodyData: { ...BODY_DATA, moments: [] },
    });

    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open middle (at contact)' }));
    });

    const open = writes().find((call) => call.method === 'POST');
    expect(open?.body).not.toHaveProperty('observation_ms');
  });

  test('a tap places the next unmarked point as a fraction of the picture, one request per tap', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [PUNCH_EVENT] });

    await openStartMoment();
    // nose placed and chin not visible already: neck is next in marking order.
    expect(screen.getByTestId('body-point-next').textContent).toContain('place neck');

    await act(async () => {
      fireEvent.click(screen.getByTestId('body-point-canvas'), { clientX: 100, clientY: 45, detail: 1 });
    });

    const mark = writes().find((call) => call.url.endsWith('/points') && call.method === 'PUT');
    const body = mark?.body as { body_moment_id: string; points: { point_code: string; state: string; x_norm: number; y_norm: number }[] };
    expect(body.body_moment_id).toBe('mom-1');
    expect(body.points).toHaveLength(1);
    expect(body.points[0].point_code).toBe('neck');
    expect(body.points[0].state).toBe('placed');
    expect(body.points[0].x_norm).toBeCloseTo(0.25, 9);
    expect(body.points[0].y_norm).toBeCloseTo(0.2, 9);
    // And the next point is now mid hip.
    await waitFor(() => {
      expect(screen.getByTestId('body-point-next').textContent).toContain('place mid hip');
    });
  });

  test('Not visible records that observation; Clear removes a mark; Undo takes back the last placement', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [PUNCH_EVENT] });

    await openStartMoment();
    const row = (code: string) => screen.getByTestId('body-point-list').querySelector(`[data-point-code="${code}"]`) as HTMLElement;

    await act(async () => {
      fireEvent.click(row('neck').querySelector('button[type="button"]:nth-of-type(2)') as HTMLElement); // Not visible
    });
    let mark = writes().filter((call) => call.url.endsWith('/points') && call.method === 'PUT').pop();
    expect(mark?.body).toMatchObject({ body_moment_id: 'mom-1', points: [{ point_code: 'neck', state: 'not_visible' }] });
    expect((mark?.body as { points: Record<string, unknown>[] }).points[0]).not.toHaveProperty('x_norm');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Undo last placement' }));
    });
    // neck had no mark before: undo removes the row.
    const removed = writes().filter((call) => call.url.endsWith('/points') && call.method === 'DELETE').pop();
    expect(removed?.body).toEqual({ annotation_set_id: 'set-1', body_moment_id: 'mom-1', point_code: 'neck' });

    // Clear on a point the server holds (nose).
    await act(async () => {
      fireEvent.click(row('nose').querySelector('button[type="button"]:nth-of-type(3)') as HTMLElement); // Clear
    });
    mark = writes().filter((call) => call.url.endsWith('/points') && call.method === 'DELETE').pop();
    expect(mark?.body).toMatchObject({ point_code: 'nose' });
  });

  test('a scrub off the moment lifts the hold even when paused: taps place nothing until the coach goes back', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [PUNCH_EVENT] });

    await openStartMoment();
    expect(screen.getByTestId('body-point-next')).toBeTruthy();

    // Paused, but stepped 250 ms past the moment.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '+250ms' }));
    });
    expect(screen.queryByTestId('body-point-next')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('not held on this moment');
    await act(async () => {
      fireEvent.click(screen.getByTestId('body-point-canvas'), { clientX: 100, clientY: 45, detail: 1 });
    });
    expect(writes().some((call) => call.url.endsWith('/points'))).toBe(false);

    // One fine step (40 ms) is within the hold: a browser lands on its
    // nearest frame, not on the exact millisecond.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Go to the moment' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '+40ms' }));
    });
    expect(screen.getByTestId('body-point-next')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByTestId('body-point-canvas'), { clientX: 100, clientY: 45, detail: 1 });
    });
    expect(writes().filter((call) => call.url.endsWith('/points') && call.method === 'PUT')).toHaveLength(1);
  });

  test('Undo after Clear puts the cleared mark back, and a failed undo keeps its turn', async () => {
    let failNext = false;
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyWriteResponse: (path, method) => {
        if (path === '/points' && method === 'PUT' && failNext) {
          failNext = false;
          return { ok: false, body: { error: 'Request refused (500).' } };
        }
        return undefined;
      },
    });

    await openStartMoment();
    const row = (code: string) => screen.getByTestId('body-point-list').querySelector(`[data-point-code="${code}"]`) as HTMLElement;

    // nose is placed at (0.5, 0.2) on the server. Clear it, then undo.
    await act(async () => {
      fireEvent.click(row('nose').querySelectorAll('button')[2]); // Clear
    });
    failNext = true;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Undo last placement' }));
    });
    // The undo's write failed: the entry stays, so it can be tried again.
    expect((screen.getByRole('button', { name: 'Undo last placement' }) as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Undo last placement' }));
    });
    const restores = writes().filter((call) => call.url.endsWith('/points') && call.method === 'PUT');
    expect(restores).toHaveLength(2);
    expect(restores[1].body).toMatchObject({ points: [{ point_code: 'nose', state: 'placed', x_norm: 0.5, y_norm: 0.2 }] });
    expect((screen.getByRole('button', { name: 'Undo last placement' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('removing a moment is asked twice, with its point count', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [PUNCH_EVENT] });

    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Remove start moment' }));
    });
    expect(writes().some((call) => call.method === 'DELETE')).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Yes, remove it and its 2 points' }));
    });
    const removed = writes().find((call) => call.method === 'DELETE');
    expect(removed?.url.endsWith('/moments')).toBe(true);
    expect(removed?.body).toEqual({ annotation_set_id: 'set-1', body_moment_id: 'mom-1' });
  });

  test('a mark written since the last read lifts the Submit hold; the press re-reads before confirming', async () => {
    let reads = 0;
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyData: () => {
        reads += 1;
        // Reads 1 and 2 (open; select the moment) still list missing items;
        // read 3, the gate's own, finds everything marked.
        return reads <= 2 ? BODY_DATA : { ...BODY_DATA, missing: [] };
      },
    });

    await openStartMoment();
    const submit = () => screen.getByRole('button', { name: 'Submit annotation set' }) as HTMLButtonElement;
    expect(submit().disabled).toBe(true);
    expect(screen.getByTestId('submit-gate')).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByTestId('body-point-canvas'), { clientX: 100, clientY: 45, detail: 1 });
    });
    // The list is now stale, so it no longer holds the coach back.
    expect(submit().disabled).toBe(false);
    expect(screen.queryByTestId('submit-gate')).toBeNull();

    await act(async () => {
      fireEvent.click(submit());
    });
    expect(reads).toBe(3);
    expect(screen.getByRole('button', { name: /Yes, submit 1 event/ })).toBeTruthy();
  });

  test('the panel names whose body is being marked', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [PUNCH_EVENT] });

    await openStartMoment();
    expect(screen.getByTestId('body-point-moment-panel').textContent).toContain('Marking red corner, start moment');
  });

  test('lead side and guard are set on the moment; the stance type on the event', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [PUNCH_EVENT] });

    await openStartMoment();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Lead side at this moment'), { target: { value: 'southpaw' } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Guard at this moment'), { target: { value: 'usa_boxing__half_guard' } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Stance type (once per event)'), { target: { value: 'usa_boxing__classic' } });
    });

    const momentWrites = writes().filter((call) => call.url.endsWith('/moments') && call.method === 'PUT');
    expect(momentWrites[0].body).toEqual({ annotation_set_id: 'set-1', body_moment_id: 'mom-1', lead_side: 'southpaw' });
    expect(momentWrites[1].body).toEqual({ annotation_set_id: 'set-1', body_moment_id: 'mom-1', guard_type: 'usa_boxing__half_guard' });
    const stance = writes().find((call) => call.url.endsWith('/stance'));
    expect(stance?.method).toBe('PUT');
    expect(stance?.body).toEqual({ annotation_set_id: 'set-1', event_id: 'evt-1', stance_type: 'usa_boxing__classic' });
    // The guard option reads as the manual's heading with the body and page.
    expect(screen.getByText('Half Guard, USA Boxing, p. 82 (PDF 83)')).toBeTruthy();
  });

  test('an already-open slot is read back and shown, not refused', async () => {
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyData: { ...BODY_DATA, moments: [] },
      bodyWriteResponse: (path, method) => (path === '/moments' && method === 'POST'
        ? { ok: false, body: { error: 'Conflict: that moment is already open', code: 'CALIBRATION_BODY_MOMENT_SLOT_TAKEN' } }
        : undefined),
    });

    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open start' }));
    });

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('already open');
    expect(calls.filter((call) => call.url.includes('/body-points?')).length).toBeGreaterThanOrEqual(2);
  });

  test('when the event under a moment changed, the page reloads rather than marking on a ghost', async () => {
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyWriteResponse: (path, method) => (path === '/points' && method === 'PUT'
        ? { ok: false, body: { error: 'Conflict: the event changed', code: 'CALIBRATION_BODY_MOMENT_EVENT_CHANGED' } }
        : undefined),
    });

    await openStartMoment();
    const workspaceReads = () => calls.filter((call) => call.url.includes('/annotation-set?')).length;
    const before = workspaceReads();
    await act(async () => {
      fireEvent.click(screen.getByTestId('body-point-canvas'), { clientX: 100, clientY: 45, detail: 1 });
    });

    expect(workspaceReads()).toBe(before + 1);
    expect(screen.queryByTestId('body-point-moment-panel')).toBeNull();
  });

  test('a write that lost a race is sent once more', async () => {
    let attempts = 0;
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [PUNCH_EVENT],
      bodyWriteResponse: (path, method) => {
        if (path !== '/points' || method !== 'PUT') return undefined;
        attempts += 1;
        return attempts === 1
          ? { ok: false, body: { error: 'Conflict: write race', code: 'CALIBRATION_BODY_POINTS_WRITE_RACE' } }
          : undefined;
      },
    });

    await openStartMoment();
    await act(async () => {
      fireEvent.click(screen.getByTestId('body-point-canvas'), { clientX: 100, clientY: 45, detail: 1 });
    });

    expect(attempts).toBe(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('the event form on a body-point set has no stance or peak, asks the contact time in the open, and refuses a contact punch without one', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [] });

    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add punch' }));
    });

    expect(screen.queryByLabelText('Stance')).toBeNull();
    expect(screen.queryByLabelText('Peak (ms, video time)')).toBeNull();
    const contact = screen.getByLabelText(/^Contact \(ms, video time\)/);
    expect(contact.closest('details')).toBeNull();

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Contact result'), { target: { value: 'guard_contact' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
    });
    expect(screen.getByRole('alert').textContent).toContain('needs its contact time');
    expect(calls.some((call) => call.url.includes('/calibration/events'))).toBe(false);

    // A miss needs none, and the 0.1 fields go out empty.
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Contact result'), { target: { value: 'no_contact' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
    });
    const write = calls.find((call) => call.url.includes('/calibration/events'));
    expect(write?.body).toMatchObject({ stance: '', peak_ms: '', contact_ms: '' });
  });

  test('the contact rule holds both ways: a time on a miss or an uncertain punch is refused, a time on a contact is sent', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [] });

    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add punch' }));
    });
    // The event starts at the playhead (12.000) and runs 500 ms; "Mark
    // contact at playhead" lands inside the event.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark contact at playhead' }));
    });
    expect((screen.getByLabelText(/^Contact \(ms, video time\)/) as HTMLInputElement).value).toBe('12000');

    for (const result of ['no_contact', 'uncertain_contact']) {
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Contact result'), { target: { value: result } });
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
      });
      expect(screen.getByRole('alert').textContent).toContain('carries no contact time');
      expect(calls.some((call) => call.url.includes('/calibration/events'))).toBe(false);
    }

    // Every contact result accepts the time and sends it.
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Contact result'), { target: { value: 'non_target_contact' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
    });
    const write = calls.find((call) => call.url.includes('/calibration/events'));
    expect(write?.body).toMatchObject({ contact_result: 'non_target_contact', contact_ms: '12000' });

    // An uncertain punch with the field cleared is sent without a time.
    calls.length = 0;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add punch' }));
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Contact result'), { target: { value: 'uncertain_contact' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
    });
    expect(calls.find((call) => call.url.includes('/calibration/events'))?.body).toMatchObject({ contact_ms: '' });
  });

  test('"Mark contact at playhead" stays inside the event, not just the clip', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [] });

    await openClip();
    // Move the playhead to 14.000, then start an event there (14.000 to
    // 14.500), then move the playhead on by a second: the contact mark must
    // be pulled back to the event's end, 14.500.
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Seek within the clip'), { target: { value: '14000' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add punch' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '+1000ms' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Mark contact at playhead' }));
    });
    expect((screen.getByLabelText(/^Contact \(ms, video time\)/) as HTMLInputElement).value).toBe('14500');
  });

  test('editing an event on a body-point set never sends a stance or a peak', async () => {
    global.fetch = mockFetch({
      set: BODY_POINT_SET,
      events: [{ ...PUNCH_EVENT, event_id: 'evt-2', stance: 'orthodox', peak_ms: 12_600, contact_ms: null, contact_result: 'no_contact' }],
      bodyData: { ...BODY_DATA, moments: [], missing: [] },
    });

    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });
    const write = calls.find((call) => call.url.includes('/calibration/events'));
    expect(write?.method).toBe('PATCH');
    expect(write?.body).toMatchObject({ stance: '', peak_ms: '' });
  });

  test('a 0.1 set\'s event form still has its stance and peak fields', async () => {
    global.fetch = mockFetch({ events: [] });

    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add punch' }));
    });

    expect(screen.getByLabelText('Stance')).toBeTruthy();
    expect(screen.getByLabelText('Peak (ms, video time)')).toBeTruthy();
    expect(screen.getByLabelText('Contact (ms, video time)').closest('details')).not.toBeNull();
  });

  test('a submitted body-point set shows its moments but offers no marking control', async () => {
    global.fetch = mockFetch({
      set: { ...BODY_POINT_SET, status: 'submitted', submitted_at: '2026-08-01T00:00:00.000Z' },
      events: [PUNCH_EVENT],
    });

    await openClip();

    expect(screen.queryByRole('button', { name: 'Mark start' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Open / })).toBeNull();
    expect(screen.queryByLabelText('Stance type (once per event)')).toBeNull();
    expect(screen.getByTestId('body-point-progress').textContent).toContain('stance type · not set');
  });
});

test.each([
  ['a 0.1 set', OPEN_SET],
  ['a body-point set with its progress on screen', BODY_POINT_SET],
])('nothing on the page states a frame number or a frame rate (%s)', async (_name, set) => {
  global.fetch = mockFetch({ set, events: [PUNCH_EVENT] });

  await openClip();
  if (set === BODY_POINT_SET) {
    expect(screen.getByTestId('body-point-progress')).toBeTruthy();
  }

  const text = document.body.textContent ?? '';
  // "frame 412", "frame #412", "f412", "at 30fps" -- any of these would be a
  // precision claim the platform cannot back, because it stores no frame rate
  // and the browser exposes no frame index. The page is allowed to SAY that
  // (and does), which is why this looks for a frame NUMBER rather than the
  // word.
  expect(text).not.toMatch(/frames?\s*#?\d/i);
  expect(text).not.toMatch(/\d\s*fps\b/i);
});

// Lane AS-11 (app scrub CS-19; Q9 = A): an empty picker says what to do first,
// in the words approved as written. A read that failed or never finished is
// not read as "no study".
describe('an empty picker says what to do first (lane AS-11)', () => {
  const NO_STUDY = /No study yet\. Studies are made on/;
  const UNREAD = 'The studies could not be read. Reload and try again.';
  const NO_CLIPS = 'This study has no clips yet. Clips are cut on Cut Study Clips.';

  function respond(body: unknown, status = 200) {
    return { ok: status < 400, status, json: async () => body, headers: new Headers() } as unknown as Response;
  }

  function studiesFetch(
    projects: () => Promise<Response> | Response,
    clips: unknown[] | (() => Promise<Response> | Response) = [CLIP],
  ) {
    const base = mockFetch();
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/pilot/calibration/projects')) return projects();
      if (url.includes('/api/pilot/calibration/clips')) {
        return typeof clips === 'function' ? clips() : respond({ ok: true, clips });
      }
      return base(input, init);
    }) as unknown as typeof fetch;
  }

  async function renderPage() {
    await act(async () => {
      render(<CoachCalibrationPage />);
    });
  }

  it('with no study read back, it says none exists yet and links Cut Study Clips', async () => {
    global.fetch = studiesFetch(() => respond({ ok: true, projects: [] }));
    await renderPage();

    const line = screen.getByText(NO_STUDY);
    const link = line.querySelector('a');
    expect(link?.textContent).toBe('Cut Study Clips');
    expect(link?.getAttribute('href')).toBe('/teach-shadow/cut');
    expect(line.textContent).toBe('No study yet. Studies are made on Cut Study Clips.');
    expect(screen.queryByText(UNREAD)).toBeNull();
  });

  it('a read that failed says the studies could not be read, never that there are none', async () => {
    global.fetch = studiesFetch(() => { throw new TypeError('Failed to fetch'); });
    await renderPage();

    expect(screen.getByRole('alert').textContent).toContain(UNREAD);
    expect(screen.queryByText(NO_STUDY)).toBeNull();
  });

  it('a refused read shows its refusal, and neither line', async () => {
    global.fetch = studiesFetch(() => respond({ error: 'Forbidden' }, 403));
    await renderPage();

    expect(screen.getByText('Refused')).toBeTruthy();
    expect(screen.queryByText(NO_STUDY)).toBeNull();
    expect(screen.queryByText(UNREAD)).toBeNull();
  });

  it('while the read is out, neither line shows', async () => {
    global.fetch = studiesFetch(() => new Promise<Response>(() => {}));
    await renderPage();

    expect(screen.queryByText(NO_STUDY)).toBeNull();
    expect(screen.queryByText(UNREAD)).toBeNull();
  });

  it('a study with no clips says so; one with clips says nothing', async () => {
    global.fetch = studiesFetch(() => respond({ ok: true, projects: [PROJECT] }), []);
    await renderPage();
    expect(screen.queryByText(NO_CLIPS)).toBeNull();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Calibration project'), { target: { value: 'proj-1' } });
    });
    expect(screen.getByText(NO_CLIPS)).toBeTruthy();
    expect(screen.queryByText(NO_STUDY)).toBeNull();

    cleanup();
    global.fetch = studiesFetch(() => respond({ ok: true, projects: [PROJECT] }), [CLIP]);
    await renderPage();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Calibration project'), { target: { value: 'proj-1' } });
    });
    expect(screen.queryByText(NO_CLIPS)).toBeNull();
  });

  it.each([
    ['still out', () => new Promise<Response>(() => {})],
    ['refused', () => respond({ error: 'Forbidden' }, 403)],
  ])('a clips read that is %s is not read as "no clips"', async (_name, clips) => {
    global.fetch = studiesFetch(() => respond({ ok: true, projects: [PROJECT] }), clips);
    await renderPage();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Calibration project'), { target: { value: 'proj-1' } });
    });
    expect(screen.queryByText(NO_CLIPS)).toBeNull();
  });

  it('a clips read that fails offline is not read as "no clips"', async () => {
    global.fetch = studiesFetch(() => respond({ ok: true, projects: [PROJECT] }), () => { throw new TypeError('Failed to fetch'); });
    await renderPage();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Calibration project'), { target: { value: 'proj-1' } });
    });
    expect(screen.queryByText(NO_CLIPS)).toBeNull();
  });

  // A late answer for a study the coach has left must not speak for the study
  // they are on (review finding on #2034).
  describe('when the coach changes study before the first clips read answers', () => {
    const OTHER = { ...PROJECT, calibration_project_id: 'proj-2', name: 'Second study' };
    const OTHER_CLIP = { ...CLIP, calibration_clip_id: 'clip-2', clip_code: 'C-2' };

    function heldClips() {
      const answers = new Map<string, (response: Response) => void>();
      const fetchFn = studiesFetch(() => respond({ ok: true, projects: [PROJECT, OTHER] }));
      const base = fetchFn as unknown as jest.Mock;
      const route = base.getMockImplementation()!;
      base.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/pilot/calibration/clips')) {
          const id = new URL(url, 'http://localhost').searchParams.get('calibration_project_id') ?? '';
          return new Promise<Response>((resolve) => { answers.set(id, resolve); });
        }
        return route(input, init);
      });
      global.fetch = fetchFn;
      return answers;
    }

    async function choose(id: string) {
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Calibration project'), { target: { value: id } });
      });
    }

    it("the first study's late empty answer does not say the second study has no clips", async () => {
      const answers = heldClips();
      await renderPage();
      await choose('proj-1');
      await choose('proj-2');
      await act(async () => {
        answers.get('proj-2')!(respond({ ok: true, clips: [OTHER_CLIP] }));
      });
      await act(async () => {
        answers.get('proj-1')!(respond({ ok: true, clips: [] }));
      });
      expect(screen.queryByText(NO_CLIPS)).toBeNull();
      expect(screen.getAllByRole('option').some((option) => option.getAttribute('value') === 'clip-2')).toBe(true);
    });

    it("the first study's late clips do not land in the second study's picker", async () => {
      const answers = heldClips();
      await renderPage();
      await choose('proj-1');
      await choose('proj-2');
      await act(async () => {
        answers.get('proj-2')!(respond({ ok: true, clips: [] }));
      });
      await act(async () => {
        answers.get('proj-1')!(respond({ ok: true, clips: [CLIP] }));
      });
      expect(screen.getByText(NO_CLIPS)).toBeTruthy();
      expect(screen.getAllByRole('option').some((option) => option.getAttribute('value') === 'clip-1')).toBe(false);
    });

    it("the first study's late refusal is not shown under the second", async () => {
      const answers = heldClips();
      await renderPage();
      await choose('proj-1');
      await choose('proj-2');
      await act(async () => {
        answers.get('proj-1')!(respond({ error: 'Forbidden' }, 403));
      });
      expect(screen.queryByText('Refused')).toBeNull();
    });
  });
});

describe('a received punch (boxing-ontology-0.5; plan #2350, RP-4)', () => {
  const RECEIVED_SET = { ...OPEN_SET, ontology_version: 'boxing-ontology-0.5' };
  /** No marks yet: nothing on any event. */
  const NO_MARKS = { ...BODY_DATA, set: RECEIVED_SET, moments: [], missing: [] };
  /** Fighter 1's jab that landed glancing on the head, contact at 12.600. */
  const JAB = {
    ...PUNCH_EVENT,
    event_id: 'evt-jab',
    actor_track: 'fighter_1',
    contact_ms: 12_600,
    contact_result: 'glancing_target_contact',
    contact_zone: 'head',
    received_from_event_id: null,
  };
  const MISS = { ...JAB, event_id: 'evt-miss', start_ms: 14_000, end_ms: 14_300, contact_ms: null, contact_result: 'no_contact', contact_zone: 'none' };
  const COUNTER_PUNCH = { ...JAB, event_id: 'evt-f2', actor_track: 'fighter_2', start_ms: 15_000, end_ms: 15_300, contact_ms: 15_100 };
  const HIT = {
    ...PUNCH_EVENT,
    event_id: 'evt-hit',
    event_class: 'received_punch',
    actor_track: 'fighter_2',
    opponent_track: 'fighter_1',
    physical_hand: null,
    hand_role: null,
    punch_type: null,
    target_zone: null,
    contact_ms: 12_600,
    contact_result: 'guard_contact',
    contact_zone: 'head',
    received_from_event_id: 'evt-jab',
  };

  const eventWrites = () => calls.filter((call) => call.url.includes('/calibration/events') && call.method !== 'GET');
  const optionsOf = (labelText: string) =>
    [...(screen.getByLabelText(labelText) as HTMLSelectElement).options].map((option) => option.value);

  test('only a 0.5 set offers "Add received punch"', async () => {
    global.fetch = mockFetch({ set: BODY_POINT_SET, events: [] });
    await openClip();
    expect(screen.queryByRole('button', { name: 'Add received punch' })).toBeNull();
    expect(screen.queryByTestId('received-tally')).toBeNull();
    cleanup();

    global.fetch = mockFetch({ set: RECEIVED_SET, events: [], bodyData: NO_MARKS });
    await openClip();
    expect(screen.getByRole('button', { name: 'Add received punch' })).toBeTruthy();
  });

  test('the form asks who was hit, from which punch (the other fighter\'s contact punches), and only contact results and zones', async () => {
    global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB, MISS, COUNTER_PUNCH], bodyData: NO_MARKS });
    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add received punch' }));
    });

    expect(screen.getByRole('heading', { name: 'New received punch' })).toBeTruthy();
    expect(screen.getByLabelText('Who was hit')).toBeTruthy();
    expect(screen.getByLabelText('Hit by (optional)')).toBeTruthy();
    expect(screen.queryByLabelText('Punch type')).toBeNull();
    expect(screen.queryByText('Optional detail')).toBeNull();
    // A miss is never offered; with nobody chosen yet, either fighter's punch.
    expect(optionsOf('From which punch (optional)')).toEqual(['', 'evt-jab', 'evt-f2']);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Who was hit'), { target: { value: 'fighter_2' } });
    });
    expect(optionsOf('From which punch (optional)')).toEqual(['', 'evt-jab']);

    expect(optionsOf('Contact result')).toEqual([
      '', 'clean_target_contact', 'glancing_target_contact', 'guard_contact', 'non_target_contact',
    ]);
    expect(optionsOf('Contact zone (where it landed on them)')).not.toContain('none');
    expect(optionsOf('Contact zone (where it landed on them)')).toContain('unknown');
    expect(screen.getByTestId('received-zone-help').textContent).toContain('guard contact, zone head');
  });

  test('a punch already linked to another received punch is not offered again', async () => {
    global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB, COUNTER_PUNCH, HIT], bodyData: NO_MARKS });
    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add received punch' }));
    });
    expect(optionsOf('From which punch (optional)')).toEqual(['', 'evt-f2']);
  });

  test('picking the punch pre-fills what it can, every field stays editable, and the save sends the link', async () => {
    global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB], bodyData: NO_MARKS });
    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add received punch' }));
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('From which punch (optional)'), { target: { value: 'evt-jab' } });
    });

    expect((screen.getByLabelText('Who was hit') as HTMLSelectElement).value).toBe('fighter_2');
    expect((screen.getByLabelText('Hit by (optional)') as HTMLSelectElement).value).toBe('fighter_1');
    expect((screen.getByLabelText('Contact result') as HTMLSelectElement).value).toBe('glancing_target_contact');
    expect((screen.getByLabelText('Contact zone (where it landed on them)') as HTMLSelectElement).value).toBe('head');
    expect((screen.getByLabelText(/^Contact \(ms, video time\)/) as HTMLInputElement).value).toBe('12600');

    // Answer A: the hit's result need not match the punch's.
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Contact result'), { target: { value: 'guard_contact' } });
      fireEvent.change(screen.getByLabelText('Visibility (of the footage)'), { target: { value: 'clear' } });
      fireEvent.change(screen.getByLabelText('Certainty (yours)'), { target: { value: 'clear' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
    });

    const [write] = eventWrites();
    expect(write.method).toBe('POST');
    expect(write.body).toMatchObject({
      event_class: 'received_punch',
      actor_track: 'fighter_2',
      opponent_track: 'fighter_1',
      start_ms: 12_400,
      end_ms: 12_800,
      contact_ms: '12600',
      contact_result: 'guard_contact',
      contact_zone: 'head',
      received_from_event_id: 'evt-jab',
      physical_hand: '',
      hand_role: '',
      punch_type: '',
      target_zone: '',
      counter_against_event_id: '',
      defends_against_event_id: '',
    });
  });

  test('a received punch without its contact time is refused before it reaches the server', async () => {
    global.fetch = mockFetch({ set: RECEIVED_SET, events: [], bodyData: NO_MARKS });
    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add received punch' }));
    });
    expect(screen.getByLabelText('Contact (ms, video time) — required: when it landed')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
    });
    expect(screen.getByRole('alert').textContent).toContain('needs its contact time');
    expect(eventWrites()).toHaveLength(0);
  });

  test('on a 0.5 set an edit is made in place: no marks warning, PATCH, never PUT', async () => {
    // BODY_DATA holds a moment on evt-1: on 0.4 this edit would ask first.
    global.fetch = mockFetch({
      set: RECEIVED_SET,
      events: [{ ...JAB, event_id: 'evt-1' }],
      bodyData: { ...BODY_DATA, set: RECEIVED_SET },
    });
    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    });

    expect(screen.queryByTestId('event-marks-warning')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Edit event' })).toBeTruthy();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Punch type'), { target: { value: 'lead_hook' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });

    expect(screen.queryByTestId('save-marks-warning')).toBeNull();
    const writes = eventWrites();
    expect(writes.map((write) => write.method)).toEqual(['PATCH']);
    expect(writes[0].body).toMatchObject({ event_id: 'evt-1', punch_type: 'lead_hook' });
    // A punch sends no link key, so the edit leaves the stored link alone.
    expect(writes[0].body).not.toHaveProperty('received_from_event_id');
  });

  test('a received punch reads with its link, and the tally counts what each fighter took', async () => {
    global.fetch = mockFetch({
      set: RECEIVED_SET,
      bodyData: NO_MARKS,
      events: [
        JAB,
        HIT,
        { ...HIT, event_id: 'evt-hit-2', start_ms: 16_000, end_ms: 16_300, contact_ms: 16_100, received_from_event_id: null, contact_result: 'clean_target_contact', contact_zone: 'torso' },
        { ...HIT, event_id: 'evt-hit-3', actor_track: 'fighter_1', opponent_track: 'fighter_2', start_ms: 17_000, end_ms: 17_300, contact_ms: 17_100, received_from_event_id: null, contact_zone: 'unknown' },
      ],
    });
    await openClip();

    const listed = screen.getAllByTestId('annotation-event').map((item) => item.textContent ?? '');
    expect(listed.some((text) => text.includes("from Fighter 1's lead straight at 0:12.400"))).toBe(true);
    expect(listed.some((text) => text.includes('not linked to a punch'))).toBe(true);

    const rows = [...screen.getByTestId('received-tally').querySelectorAll('tbody tr')]
      .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent));
    expect(rows).toEqual([
      // Fighter, all taken, head, torso, clean head/torso/elsewhere, guard or arms, non-target, place not seen.
      ['Fighter 1', '1', '0', '0', '0 / 0 / 0', '0', '0', '1'],
      ['Fighter 2', '2', '1', '1', '0 / 1 / 0', '0', '0', '0'],
    ]);
  });

  test('picking a punch never overwrites what the coach chose, and a second pick clears what the first filled', async () => {
    const JAB_NO_ZONE = { ...JAB, event_id: 'evt-jab-2', start_ms: 14_000, end_ms: 14_300, contact_ms: 14_100, contact_result: 'clean_target_contact', contact_zone: null };
    global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB, JAB_NO_ZONE], bodyData: NO_MARKS });
    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add received punch' }));
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Contact result'), { target: { value: 'guard_contact' } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('From which punch (optional)'), { target: { value: 'evt-jab' } });
    });
    // The coach's result stays; the blank zone and contact time are filled.
    expect((screen.getByLabelText('Contact result') as HTMLSelectElement).value).toBe('guard_contact');
    expect((screen.getByLabelText('Contact zone (where it landed on them)') as HTMLSelectElement).value).toBe('head');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('From which punch (optional)'), { target: { value: 'evt-jab-2' } });
    });
    // The second punch has no zone: the first punch's "head" goes, the coach's result stays.
    expect((screen.getByLabelText('Contact zone (where it landed on them)') as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText('Contact result') as HTMLSelectElement).value).toBe('guard_contact');
    expect((screen.getByLabelText(/^Contact \(ms, video time\)/) as HTMLInputElement).value).toBe('14100');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Contact zone (where it landed on them)'), { target: { value: 'torso' } });
      fireEvent.change(screen.getByLabelText('Visibility (of the footage)'), { target: { value: 'clear' } });
      fireEvent.change(screen.getByLabelText('Certainty (yours)'), { target: { value: 'clear' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save event' }));
    });
    expect(eventWrites()[0].body).toMatchObject({
      received_from_event_id: 'evt-jab-2',
      start_ms: 14_000,
      end_ms: 14_300,
      contact_ms: '14100',
      contact_result: 'guard_contact',
      contact_zone: 'torso',
    });
  });

  test('choosing the puncher as the one hit clears a link to their own punch', async () => {
    global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB], bodyData: NO_MARKS });
    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add received punch' }));
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('From which punch (optional)'), { target: { value: 'evt-jab' } });
    });
    expect((screen.getByLabelText('Who was hit') as HTMLSelectElement).value).toBe('fighter_2');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Who was hit'), { target: { value: 'fighter_1' } });
    });
    expect((screen.getByLabelText('From which punch (optional)') as HTMLSelectElement).value).toBe('');
  });

  test('editing a linked received punch keeps its link and its own times, and sends no hand', async () => {
    // Its own span differs from the punch's: linking on an edit must not move it.
    const OWN_TIMES = { ...HIT, start_ms: 12_500, end_ms: 12_900, contact_ms: 12_700 };
    global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB, OWN_TIMES], bodyData: NO_MARKS });
    await openClip();
    const hitRow = screen.getAllByTestId('annotation-event').find((item) => (item.textContent ?? '').includes('took'));
    await act(async () => {
      fireEvent.click(within(hitRow as HTMLElement).getByRole('button', { name: 'Edit' }));
    });
    expect((screen.getByLabelText('From which punch (optional)') as HTMLSelectElement).value).toBe('evt-jab');
    // Re-picking the same punch on an edit changes nothing the coach saved.
    await act(async () => {
      fireEvent.change(screen.getByLabelText('From which punch (optional)'), { target: { value: '' } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('From which punch (optional)'), { target: { value: 'evt-jab' } });
      fireEvent.change(screen.getByLabelText('Contact zone (where it landed on them)'), { target: { value: 'torso' } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });

    const writes = eventWrites();
    expect(writes.map((write) => write.method)).toEqual(['PATCH']);
    expect(writes[0].body).toMatchObject({
      event_id: 'evt-hit',
      event_class: 'received_punch',
      received_from_event_id: 'evt-jab',
      start_ms: 12_500,
      end_ms: 12_900,
      contact_ms: '12700',
      contact_result: 'guard_contact',
      contact_zone: 'torso',
      physical_hand: '',
      hand_role: '',
    });
  });

  test('a counter never names a received punch', async () => {
    global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB, HIT], bodyData: NO_MARKS });
    await openClip();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add punch' }));
    });
    expect(optionsOf('Counter against')).toEqual(['', 'evt-jab']);
  });

  describe('deleting a punch a received punch names (F6, OD-2026-12-02-015 item 8; FIX-CAL-Q1 A)', () => {
    const SENTENCE = 'The received punch linked to it stays, and will show as not linked.';
    /** The jab's row: the received punch's own row reads "took". */
    const jabRow = () => screen.getAllByTestId('annotation-event')
      .find((item) => !(item.textContent ?? '').includes('took')) as HTMLElement;
    /** One moment with points on the jab. */
    const JAB_MARKED = {
      ...BODY_DATA,
      set: RECEIVED_SET,
      moments: [{ ...BODY_DATA.moments[0], event_id: 'evt-jab' }],
      missing: [],
    };
    const pressDelete = async () => {
      await act(async () => {
        fireEvent.click(within(jabRow()).getByRole('button', { name: 'Delete' }));
      });
    };

    test('with no marks, the existing confirm opens with the one sentence; nothing is sent until the second press', async () => {
      global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB, HIT], bodyData: NO_MARKS });
      await openClip();
      await pressDelete();

      const warning = screen.getByTestId('event-marks-warning');
      expect(warning.textContent).toContain(SENTENCE);
      // No marks are on it, so the confirm names none.
      expect(warning.textContent).not.toMatch(/mark/i);
      expect(warning.querySelector('.alert-title')?.textContent).toBe('This punch is linked to a received punch');
      expect(within(warning).getByRole('button', { name: 'Keep this punch' })).toBeTruthy();
      expect(within(warning).queryByRole('button', { name: 'Keep the marks' })).toBeNull();
      expect(eventWrites()).toEqual([]);

      await act(async () => {
        fireEvent.click(within(warning).getByRole('button', { name: 'Delete it anyway' }));
      });
      expect(eventWrites().map((write) => [write.method, write.body])).toEqual([
        ['DELETE', { annotation_set_id: RECEIVED_SET.annotation_set_id, event_id: 'evt-jab' }],
      ]);
    });

    test('"Keep this punch" closes the confirm and sends nothing', async () => {
      global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB, HIT], bodyData: NO_MARKS });
      await openClip();
      await pressDelete();
      await act(async () => {
        fireEvent.click(within(screen.getByTestId('event-marks-warning')).getByRole('button', { name: 'Keep this punch' }));
      });
      expect(screen.queryByTestId('event-marks-warning')).toBeNull();
      expect(eventWrites()).toEqual([]);
    });

    test('with marks, the confirm carries the marks text and the sentence', async () => {
      global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB, HIT], bodyData: JAB_MARKED });
      await openClip();
      await pressDelete();

      const warning = screen.getByTestId('event-marks-warning');
      expect(warning.textContent).toContain('Deleting the event removes all of them.');
      expect(warning.textContent).toContain(SENTENCE);
      expect(within(warning).getByRole('button', { name: 'Keep the marks' })).toBeTruthy();
    });

    test('a punch nobody names: no marks deletes at one press, and marks get no sentence', async () => {
      global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB], bodyData: NO_MARKS });
      await openClip();
      await pressDelete();
      expect(screen.queryByTestId('event-marks-warning')).toBeNull();
      expect(eventWrites().map((write) => write.method)).toEqual(['DELETE']);
      cleanup();
      calls.length = 0;

      global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB], bodyData: JAB_MARKED });
      await openClip();
      await pressDelete();
      expect(screen.getByTestId('event-marks-warning').textContent).not.toContain(SENTENCE);
    });

    test('an open confirm closes when the received punch naming the punch is deleted, rather than claim a link', async () => {
      let current: unknown[] = [JAB, HIT];
      global.fetch = mockFetch({
        set: RECEIVED_SET,
        bodyData: NO_MARKS,
        workspaceAnswer: () => ({ ok: true, body: { ok: true, project: PROJECT, clip: CLIP, set: RECEIVED_SET, events: current } }),
      });
      await openClip();
      await pressDelete();
      expect(screen.getByTestId('event-marks-warning').textContent).toContain(SENTENCE);

      current = [JAB];
      const hitRow = screen.getAllByTestId('annotation-event').find((item) => (item.textContent ?? '').includes('took'));
      await act(async () => {
        fireEvent.click(within(hitRow as HTMLElement).getByRole('button', { name: 'Delete' }));
      });
      expect(screen.getAllByTestId('annotation-event')).toHaveLength(1);
      expect(screen.queryByTestId('event-marks-warning')).toBeNull();
    });

    test('deleting the received punch itself is unchanged: no sentence', async () => {
      global.fetch = mockFetch({ set: RECEIVED_SET, events: [JAB, HIT], bodyData: NO_MARKS });
      await openClip();
      const hitRow = screen.getAllByTestId('annotation-event').find((item) => (item.textContent ?? '').includes('took'));
      await act(async () => {
        fireEvent.click(within(hitRow as HTMLElement).getByRole('button', { name: 'Delete' }));
      });
      expect(screen.queryByTestId('event-marks-warning')).toBeNull();
      expect(eventWrites().map((write) => write.body)).toEqual([
        { annotation_set_id: RECEIVED_SET.annotation_set_id, event_id: 'evt-hit' },
      ]);
    });
  });
});

describe('re-marking a clip blind (PUNCH-1, item 3)', () => {
  const SUBMITTED = { ...OPEN_SET, status: 'submitted', submitted_at: '2026-08-01T00:00:00.000Z' };
  const PASS_2 = { ...OPEN_SET, annotation_set_id: 'set-2', pass_number: 2 };
  const remarkButton = () => screen.queryByRole('button', { name: 'Re-mark this clip blind' });
  const remarkPosts = () => calls.filter(
    (call) => call.url.endsWith('/calibration/annotation-set') && call.method === 'POST',
  );

  test('a submitted first pass offers it, and says pass 2 opens empty and pass 1 leaves this screen', async () => {
    global.fetch = mockFetch({ set: SUBMITTED, events: [PUNCH_EVENT] });
    await openClip();

    expect(remarkButton()?.hasAttribute('disabled')).toBe(false);
    expect(screen.getByTestId('remark-start').textContent).toContain(
      'Pass 2 opens empty, and from then on this screen shows you that pass, not pass 1',
    );
    expect(screen.getByTestId('remark-start').textContent).toContain('Pass 1 stays submitted as it is.');
    // A first pass is not labelled with its number: nothing changes for a coach who never re-marks.
    expect(screen.getByText('Submitted · read-only')).toBeTruthy();
    expect(screen.queryByText(/genuine re-annotation is a new set/)).toBeNull();
  });

  test.each([
    ['an open set', OPEN_SET],
    ['no set', null],
    ['a status this build does not recognise', { ...SUBMITTED, status: 'adjudicated' }],
    ['a submitted set whose pass number cannot be read', { ...SUBMITTED, pass_number: undefined }],
    ['a submitted set whose pass number is text', { ...SUBMITTED, pass_number: '2' }],
    ['a submitted set with pass number 0', { ...SUBMITTED, pass_number: 0 }],
  ])('%s offers no re-mark', async (_label, set) => {
    global.fetch = mockFetch({ set, events: [] });
    await openClip();

    expect(remarkButton()).toBeNull();
  });

  test('it asks for the next pass in so many words, then shows that pass, empty and open, with its number', async () => {
    global.fetch = mockFetch({ set: SUBMITTED, events: [PUNCH_EVENT], afterRemark: { set: PASS_2, events: [] } });
    await openClip();
    expect(screen.getAllByTestId('annotation-event')).toHaveLength(1);
    const readsBefore = calls.filter((call) => call.url.includes('/annotation-set?')).length;

    await act(async () => {
      fireEvent.click(remarkButton()!);
    });

    expect(remarkPosts().map((call) => call.body)).toStrictEqual([{ calibration_clip_id: 'clip-1', remark: true }]);
    // Read before asking, and re-read after, not taken from the answer alone:
    // the submitted pass's events are gone.
    expect(calls.filter((call) => call.url.includes('/annotation-set?')).length).toBe(readsBefore + 2);
    expect(screen.queryAllByTestId('annotation-event')).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Add punch' })).toBeTruthy();
    expect(screen.getByText(/Pass 2 ·/).textContent).toBe('Pass 2 · In progress');
    expect(screen.getByText('Pass 2 is open and empty. Mark the clip as you see it now.')).toBeTruthy();
    expect(remarkButton()).toBeNull();
  });

  test('a refusal that opened nothing says why, and the re-read shows the submitted pass again', async () => {
    global.fetch = mockFetch({
      set: SUBMITTED,
      events: [PUNCH_EVENT],
      remarkResponse: () => ({
        ok: false,
        body: { error: 'Forbidden: this clip was re-marked from another window while this request waited; reload it before re-marking again' },
      }),
    });
    await openClip();

    await act(async () => {
      fireEvent.click(remarkButton()!);
    });

    expect(screen.getByText(/re-marked from another window/)).toBeTruthy();
    expect(screen.getAllByTestId('annotation-event')).toHaveLength(1);
    expect(screen.getByText('Submitted · read-only')).toBeTruthy();
    expect(remarkButton()?.hasAttribute('disabled')).toBe(false);
    expect(screen.queryByText(/is open and empty/)).toBeNull();
  });

  test('a refusal that came after the server opened the next pass shows that pass, not the earlier one', async () => {
    // The route's audit-failure 500 (and a 403 from another window) can come
    // after the next pass exists; the server no longer serves the earlier one.
    global.fetch = mockFetch({
      set: SUBMITTED,
      events: [PUNCH_EVENT],
      remarkResponse: () => ({
        ok: false,
        opened: true,
        body: { error: 'The re-mark pass was opened but could not be audited. Do not re-mark again.' },
      }),
      afterRemark: { set: PASS_2, events: [] },
    });
    await openClip();

    await act(async () => {
      fireEvent.click(remarkButton()!);
    });

    expect(screen.getByText(/could not be audited/)).toBeTruthy();
    expect(screen.queryAllByTestId('annotation-event')).toHaveLength(0);
    expect(screen.getByText(/Pass 2 ·/).textContent).toBe('Pass 2 · In progress');
    expect(remarkButton()).toBeNull();
    expect(screen.queryByText(/is open and empty/)).toBeNull();
  });

  test('a lost answer to the re-mark says so, and the re-read shows the pass the server holds', async () => {
    global.fetch = mockFetch({
      set: SUBMITTED,
      events: [PUNCH_EVENT],
      remarkResponse: () => 'throw-after-opening',
      afterRemark: { set: PASS_2, events: [] },
    });
    await openClip();

    await act(async () => {
      fireEvent.click(remarkButton()!);
    });

    expect(screen.getByText('The re-mark got no answer.')).toBeTruthy();
    expect(screen.queryAllByTestId('annotation-event')).toHaveLength(0);
    expect(screen.getByText(/Pass 2 ·/).textContent).toBe('Pass 2 · In progress');
  });

  test.each([
    ['refused', { ok: false, body: { error: 'Service unavailable: try again shortly' } } as const],
    ['lost', 'throw' as const],
  ])('a re-read %s after the re-mark leaves nothing of the earlier pass on screen', async (_label, reread) => {
    let readsAfterOpen = -1;
    global.fetch = mockFetch({
      set: SUBMITTED,
      events: [PUNCH_EVENT],
      afterRemark: { set: PASS_2, events: [] },
      workspaceAnswer: () => {
        if (readsAfterOpen < 0) return undefined;
        readsAfterOpen += 1;
        return readsAfterOpen === 2 ? reread : undefined;
      },
    });
    await openClip();
    readsAfterOpen = 0;

    await act(async () => {
      fireEvent.click(remarkButton()!);
    });

    expect(screen.getByText(/Reload the page to see your latest pass\.$/)).toBeTruthy();
    expect(screen.queryAllByTestId('annotation-event')).toHaveLength(0);
    expect(screen.queryByText('Submitted · read-only')).toBeNull();
    expect(remarkButton()).toBeNull();
    expect(screen.queryByText(/is open and empty/)).toBeNull();
  });

  test('a screen left open after another screen re-marked the clip shows the latest pass and asks for nothing', async () => {
    let readsAfterOpen = -1;
    global.fetch = mockFetch({
      set: SUBMITTED,
      events: [PUNCH_EVENT],
      workspaceAnswer: () => {
        if (readsAfterOpen < 0) return undefined;
        readsAfterOpen += 1;
        return { ok: true, body: { ok: true, project: PROJECT, clip: CLIP, set: PASS_2, events: [] } };
      },
    });
    await openClip();
    readsAfterOpen = 0;

    await act(async () => {
      fireEvent.click(remarkButton()!);
    });

    expect(remarkPosts()).toHaveLength(0);
    expect(screen.getByText('This clip changed on another screen. This screen now shows your latest pass, and nothing was re-marked.')).toBeTruthy();
    expect(screen.queryAllByTestId('annotation-event')).toHaveLength(0);
    expect(screen.getByText(/Pass 2 ·/).textContent).toBe('Pass 2 · In progress');
  });

  test('an already-open pass that holds marks is not called empty', async () => {
    global.fetch = mockFetch({
      set: SUBMITTED,
      events: [PUNCH_EVENT],
      remarkResponse: () => ({ ok: true, body: { ok: true, created: false, set: PASS_2 } }),
      afterRemark: { set: PASS_2, events: [{ ...PUNCH_EVENT, annotation_set_id: 'set-2', event_id: 'evt-2' }] },
    });
    await openClip();

    await act(async () => {
      fireEvent.click(remarkButton()!);
    });

    expect(screen.getByText('Pass 2 was already open and holds what you marked in it. Carry on marking the clip as you see it now.')).toBeTruthy();
    expect(screen.queryByText(/is open and empty/)).toBeNull();
  });

  test('while the request is out the button cannot be pressed again, and a second press clears the first refusal', async () => {
    let release: (outcome: RemarkOutcome) => void = () => {};
    let presses = 0;
    global.fetch = mockFetch({
      set: SUBMITTED,
      events: [PUNCH_EVENT],
      remarkResponse: () => {
        presses += 1;
        if (presses === 1) return { ok: false, body: { error: 'Forbidden: try again' } };
        return new Promise<RemarkOutcome>((resolve) => { release = resolve; });
      },
      afterRemark: { set: PASS_2, events: [] },
    });
    await openClip();

    await act(async () => {
      fireEvent.click(remarkButton()!);
    });
    expect(screen.getByText('Forbidden: try again')).toBeTruthy();

    await act(async () => {
      fireEvent.click(remarkButton()!);
    });
    expect(screen.queryByText('Forbidden: try again')).toBeNull();
    expect(remarkButton()?.hasAttribute('disabled')).toBe(true);

    await act(async () => {
      release({ ok: true, body: { ok: true, created: true, set: PASS_2 } });
    });
    expect(remarkPosts()).toHaveLength(2);
    expect(screen.getByText(/Pass 2 ·/).textContent).toBe('Pass 2 · In progress');
  });

  test('a pass labelled under another vocabulary than its project\'s says it cannot be re-marked, and offers no button', async () => {
    global.fetch = mockFetch({
      set: { ...SUBMITTED, ontology_version: 'boxing-ontology-0.4' },
      events: [],
      bodyData: { ...BODY_DATA, moments: [], missing: [] },
    });
    await openClip();

    expect(remarkButton()).toBeNull();
    expect(screen.getByText(/This pass was labelled under boxing-ontology-0\.4 and the project is now stamped boxing-ontology-0\.1, so it cannot be re-marked\./)).toBeTruthy();
  });

  test('a re-mark pressed before the clip has finished loading is not overtaken by that load\'s body-point read', async () => {
    const PROJECT_04 = { ...PROJECT, ontology_version: 'boxing-ontology-0.4' };
    const SUBMITTED_04 = { ...SUBMITTED, ontology_version: 'boxing-ontology-0.4' };
    const PASS_2_04 = { ...PASS_2, ontology_version: 'boxing-ontology-0.4' };
    let openStream: () => void = () => {};
    let held = true;
    global.fetch = mockFetch({
      project: PROJECT_04,
      set: SUBMITTED_04,
      events: [],
      afterRemark: { set: PASS_2_04, events: [] },
      bodyData: { ...BODY_DATA, moments: [], missing: [] },
      streamGate: () => (held ? new Promise<void>((resolve) => { openStream = resolve; }) : Promise.resolve()),
    });
    await openClip();
    held = false;

    await act(async () => {
      fireEvent.click(remarkButton()!);
    });
    await act(async () => {
      openStream();
    });

    const bodyReads = calls.filter((call) => call.method === 'GET' && call.url.includes('/body-points?'));
    expect(bodyReads.map((call) => new URL(call.url, 'http://local').searchParams.get('annotation_set_id'))).toStrictEqual(['set-2']);
    expect(screen.getByText(/Pass 2 ·/).textContent).toBe('Pass 2 · In progress');
  });

  test('a submitted later pass shows its number and offers the pass after it', async () => {
    global.fetch = mockFetch({ set: { ...SUBMITTED, annotation_set_id: 'set-2', pass_number: 2 }, events: [] });
    await openClip();

    expect(screen.getByText(/Pass 2 ·/).textContent).toBe('Pass 2 · Submitted · read-only');
    expect(screen.getByTestId('remark-start').textContent).toContain('Pass 3 opens empty');
    expect(screen.getByTestId('remark-start').textContent).toContain('not pass 2');
  });
});

// ---------------------------------------------------------------------------
// The labelling tablet (PUNCH-1 4b; 4b-Q1 A, 7431777214 on #2390). This page
// is one of two that draw for a labelling session, which /auth/session
// refuses. In labelling mode it draws the bench with the hand-over bar, and
// leaves out the doors to pages that refuse the session.
describe('labelling mode', () => {
  const ENDS_AT = new Date(Date.now() + 42 * 60_000).toISOString();

  function withLabellingMode(answer: { status: number; body: unknown }) {
    const inner = mockFetch();
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/pilot/teach-shadow/labelling-mode')) {
        calls.push({ url: String(input), method: init?.method ?? 'GET', body: null });
        return {
          ok: answer.status === 200,
          status: answer.status,
          headers: new Headers(),
          json: async () => answer.body,
        } as unknown as Response;
      }
      return inner(input, init);
    }) as unknown as typeof fetch;
  }

  test('a labelling session gets the bench, who is labelling, and Switch labeller', async () => {
    global.fetch = withLabellingMode({
      status: 200,
      body: { mode: 'labelling', display_name: 'Coach Sample', ends_at: ENDS_AT, picker: [] },
    });
    await openClip();

    expect(screen.getByText(/^Labelling: Coach Sample · ends in 4[12] minutes$/)).toBeTruthy();
    const handOver = screen.getByRole('link', { name: '⇄ Switch labeller' });
    expect(handOver.getAttribute('href')).toBe('/teach-shadow/labelling');
    // The bench itself works: the clip opened.
    expect((screen.getByLabelText('Clip') as HTMLSelectElement).value).toBe('clip-1');
    // No door to a page that refuses a labelling session.
    expect(screen.queryByRole('navigation', { name: /Teach Shadow/i })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Coach video console' })).toBeNull();
  });

  test('a full session keeps the ordinary page: its doors, and no hand-over bar', async () => {
    global.fetch = withLabellingMode({ status: 200, body: { mode: 'full' } });
    await openClip();

    expect(screen.getByRole('link', { name: 'Coach video console' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: '⇄ Switch labeller' })).toBeNull();
    expect(screen.queryByText(/^Labelling:/)).toBeNull();
  });

  test('a refused read (401) is the ordinary page, never the labelling bar', async () => {
    global.fetch = withLabellingMode({ status: 401, body: { error: 'Unauthorized' } });
    await openClip();

    expect(screen.queryByRole('link', { name: '⇄ Switch labeller' })).toBeNull();
  });

  test('an ended mode (end time past) is never drawn as labelling', async () => {
    global.fetch = withLabellingMode({
      status: 200,
      body: { mode: 'labelling', display_name: 'Coach Sample', ends_at: new Date(Date.now() - 1_000).toISOString(), picker: [] },
    });
    await openClip();

    expect(screen.queryByRole('link', { name: '⇄ Switch labeller' })).toBeNull();
    expect(screen.queryByText(/^Labelling:/)).toBeNull();
  });

  test('a mode with nobody chosen (started without a PIN) draws no bench, only the way to choose', async () => {
    global.fetch = withLabellingMode({
      status: 200,
      body: { mode: 'labelling', display_name: null, ends_at: ENDS_AT, picker: [] },
    });
    await act(async () => {
      render(<CoachCalibrationPage />);
    });

    expect(screen.getByRole('heading', { name: 'Choose who is labelling' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '☰ Choose who is labelling' }).getAttribute('href')).toBe('/teach-shadow/labelling');
    expect(screen.queryByLabelText('Calibration project')).toBeNull();
    expect(screen.queryByText(/Name not set/)).toBeNull();
    expect(screen.queryByText(/^Labelling:/)).toBeNull();
  });

  test('with no study yet, a labelling session is told where studies are made, with no link to a page that refuses it', async () => {
    const labellingFetch = withLabellingMode({
      status: 200,
      body: { mode: 'labelling', display_name: 'Coach Sample', ends_at: ENDS_AT, picker: [] },
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/pilot/calibration/projects')) {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ ok: true, projects: [] }) } as unknown as Response;
      }
      return labellingFetch(input, init);
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<CoachCalibrationPage />);
    });

    const line = screen.getByText(/No study yet\. Studies are made on/);
    expect(line.textContent).toBe('No study yet. Studies are made on Cut Study Clips.');
    expect(line.querySelector('a')).toBeNull();
  });
});
