/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import TeachShadowCapturePage from './page';
import { CAPTURE_MAX_BLOB_BYTES } from '@/lib/capturePolicy';
import { readVideoFrameSize } from '@/src/lib/videoFrameSize';
import { wearTheOldLook } from '@/src/testing/openDrawers';

// jsdom decodes no video; the read itself runs in Chromium (e2e/coach-capture-frame-size.spec.ts).
jest.mock('@/src/lib/videoFrameSize', () => ({ readVideoFrameSize: jest.fn(async () => null) }));
const mockReadFrameSize = jest.mocked(readVideoFrameSize);

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }: { readonly href: string; readonly children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

/*
 * WHAT THIS SUITE IS FOR.
 *
 * This is the surface that builds the recognition corpus, and the Film Study
 * recorder is the surface that must never feed it. The two mirror each other:
 * everything asserted here as PRESENT is asserted absent in
 * app/coach/video-analysis/capture/page.test.tsx, and the pair is what makes
 * the owner's no-promotion ruling a property of the code rather than a note
 * in a design document.
 *
 * The take is the load-bearing one. It groups the angles of one attempt and
 * it is what makes a video part of the corpus at all, so a recording that
 * lost it would look fine on screen and quietly become an ungrouped upload --
 * discoverable only much later, in the data, when alternate views of one
 * punch turned out to be spread across a train/test split.
 */

interface RecorderInstance {
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  state: string;
  start: jest.Mock;
  stop: jest.Mock;
}

let recorderInstances: RecorderInstance[] = [];

class FakeMediaRecorder implements RecorderInstance {
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  state = 'inactive';
  start: jest.Mock;
  stop: jest.Mock;

  constructor() {
    this.start = jest.fn(() => { this.state = 'recording'; });
    this.stop = jest.fn(() => { this.state = 'inactive'; this.onstop?.(); });
    recorderInstances.push(this);
  }

  static isTypeSupported() { return true; }
}

const SESSION = {
  recording_session_id: 'rs-1',
  join_code: 'H7K2QP',
  training_context: 'heavy_bag',
  state: 'open',
  current_take: { capture_take_id: 'take-1', take_number: 1, state: 'open', files: [] },
};

const uploads: FormData[] = [];
const sessionPosts: Array<Record<string, unknown>> = [];
// What the reload lookup (?mine=1) answers. null is the ordinary case: this
// coach has nothing open, so the page offers to start one.
let resumableSession: typeof SESSION | null = null;
// How the next uploads answer, front first; empty means success.
let uploadAnswers: Array<{ ok: boolean; status: number; error?: string; body?: Record<string, unknown> }> = [];
// When set, each re-read of the session waits here for its release, answering
// with the session as it was when the read began (a slow read on gym wifi).
let heldReads: Array<() => void> | null = null;
// How a take-marks save answers (200 echoes the marks sent), and the session reads made.
let takeMarksStatus = 200;
let sessionReads = 0;
/* VIDLIST-1 PR b: how the server answers "leave", and whether the "which
   session am I in" read answers at all. */
let leaveAnswer: 'left' | 'refused' | 'no-words' | 'throw' = 'left';
/* What the join answer says: another coach's session (true) or the caller's own. */
let joinAnswerJoined = true;
let mineReadFails = false;
/* Holds an upload open until a test releases it. */
let uploadGate: Array<() => void> | null = null;

function mockFetch() {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    /*
     * TS-ANON-01: DELIBERATELY NOT ANSWERED. This page must not read the
     * roster any more -- who is being filmed is settled at clearance, and a
     * picker here would put the name back on the anonymous surface. The
     * throw below turns a reintroduced roster fetch into a failing test
     * rather than a silently passing one.
     */
    if (url.includes('/api/pilot/video/capture-session')) {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        sessionPosts.push(body);
        if (body.action === 'join') {
          const answered = { ...(JSON.parse(JSON.stringify(SESSION)) as typeof SESSION), joined: joinAnswerJoined };
          return { ok: true, status: 200, json: async () => ({ ok: true, session: answered }) } as Response;
        }
        if (body.action === 'leave') {
          if (leaveAnswer === 'throw') throw new TypeError('Failed to fetch');
          if (leaveAnswer === 'no-words') {
            return { ok: false, status: 502, json: async () => { throw new SyntaxError('not json'); } } as unknown as Response;
          }
          if (leaveAnswer === 'refused') {
            const refused = { error: 'You started this session. Finish session ends it.' };
            return { ok: false, status: 400, json: async () => refused } as Response;
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, recording_session_id: body.recording_session_id, state: 'open', left: true }),
          } as Response;
        }
        if (body.action === 'set_take_marks') {
          if (takeMarksStatus !== 200) {
            const refused = { error: 'These marks were changed on another screen. Reload them and try again.' };
            return { ok: false, status: takeMarksStatus, json: async () => refused } as Response;
          }
          const boxer = (id: unknown) => (typeof id === 'string' ? { boxerGroupId: id, label: 'Boxer A' } : null);
          const marks = {
            fighter1: boxer(body.fighter_1),
            fighter2: boxer(body.fighter_2),
            adultsOnlyConfirmedAt: body.adults_only ? '2026-12-04T10:00:00.000Z' : null,
          };
          return { ok: true, status: 200, json: async () => ({ ok: true, marks }) } as Response;
        }
      }
      if (url.includes('mine=1')) {
        if (mineReadFails) throw new TypeError('Failed to fetch');
        const answered = resumableSession ? (JSON.parse(JSON.stringify(resumableSession)) as typeof SESSION) : null;
        return { ok: true, status: 200, json: async () => ({ session: answered }) } as Response;
      }
      if (init?.method !== 'POST') sessionReads += 1;
      if (init?.method !== 'POST' && heldReads) {
        const asItWas = JSON.parse(JSON.stringify(SESSION)) as typeof SESSION;
        const gate = heldReads;
        await new Promise<void>((release) => gate.push(release));
        return { ok: true, status: 200, json: async () => ({ session: asItWas }) } as Response;
      }
      /* A COPY PER ANSWER, as a server sends. Handing the page this object
         itself let a test change the page's state in place, so a test could
         pass without the read it describes (review B, finding 5). */
      const answered = JSON.parse(JSON.stringify(SESSION)) as typeof SESSION;
      return { ok: true, status: 200, json: async () => ({ session: answered }) } as Response;
    }
    if (url.includes('/api/pilot/video/upload')) {
      uploads.push(init!.body as FormData);
      if (uploadGate) {
        const gate = uploadGate;
        await new Promise<void>((release) => gate.push(release));
      }
      const answer = uploadAnswers.shift();
      // status 0: the connection dropped before any answer came back.
      if (answer?.status === 0) throw new TypeError('Failed to fetch');
      if (answer && !answer.ok) {
        return { ok: false, status: answer.status, json: async () => ({ error: answer.error }) } as Response;
      }
      return { ok: true, status: 202, json: async () => answer?.body ?? { ok: true } } as Response;
    }
    // Read only by the take-marks panel, which shows only when the payload has marks.
    if (url.includes('/api/pilot/teach-shadow/boxer-groups')) {
      const boxers = [{ boxer_group_id: 'g-a', label: 'Boxer A', last_filmed_at: null }];
      return { ok: true, status: 200, json: async () => ({ ok: true, available: true, boxers }) } as Response;
    }
    // Any other URL is a failure, not a default -- see the note in the Film
    // Study suite. A catch-all would let a fetch added later go unexercised.
    throw new Error(`Unexpected fetch in this test: ${url}`);
  });
}

beforeEach(() => {
  recorderInstances = [];
  uploads.length = 0;
  sessionPosts.length = 0;
  resumableSession = null;
  uploadAnswers = [];
  heldReads = null;
  takeMarksStatus = 200;
  sessionReads = 0;
  leaveAnswer = 'left';
  joinAnswerJoined = true;
  mineReadFails = false;
  uploadGate = null;
  (global as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder;
  Object.defineProperty(global.navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: jest.fn(async () => ({ getTracks: () => [{ stop: jest.fn() }] })) },
  });
  HTMLMediaElement.prototype.play = jest.fn(async () => {});
  global.fetch = mockFetch() as unknown as typeof fetch;
});

async function renderPage() {
  // The reload lookup answers on mount; flush it so a test sees the settled page.
  await act(async () => {
    render(<TeachShadowCapturePage />);
  });
}

async function openSession() {
  await renderPage();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Start recording session' }));
  });
  await screen.findByText('H7K2QP');
}

test('says where the footage goes, above the control that records it', async () => {
  /*
   * WITH A SESSION OPEN, so there is a Record control to be above. The first
   * version of this test rendered the page in its no-session state, where the
   * only thing on screen is the session form -- it asserted the sentence
   * existed and could not have caught the sentence moving BELOW the controls,
   * which is the arrangement the owner made an acceptance requirement.
   */
  await openSession();

  const statement = screen.getByText(
    /Media recorded here belongs to the recognition-teaching workflow, not Film Study/i,
  );
  const control = screen.getByRole('button', { name: 'Record Example for Shadow' });

  expect(statement.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING)
    .toBeTruthy();
});

test('the destination is stated before a session even exists', async () => {
  // Read before the first decision, not after it: a coach choosing between
  // the two recorders has not started a session yet.
  await renderPage();

  expect(
    screen.getByText(/Media recorded here belongs to the recognition-teaching workflow, not Film Study/i),
  ).toBeInTheDocument();
});

test('a recording carries the take it was started against', async () => {
  await openSession();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record Example for Shadow' }));
  });
  await act(async () => {
    recorderInstances[0]!.ondataavailable?.({ data: new Blob(['x']) });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  });

  await waitFor(() => expect(uploads).toHaveLength(1));
  const form = uploads[0]!;
  // Without this the angles of one attempt cannot be kept on the same side of
  // a train/test split, which is the single property the grouping exists for.
  expect(form.get('capture_take_id')).toBe('take-1');
  // TS-ANON-01: teaching media names nobody, and the server REFUSES an upload
  // that does. Absence here is the contract, not an omission.
  expect(form.get('athlete_id')).toBeNull();
  expect(form.get('capture_source')).toBe('in_app_recording');
  expect(form.get('recorded_at')).toEqual(expect.any(String));
});

test('the take is fixed when recording starts, not when it stops', async () => {
  await openSession();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record Example for Shadow' }));
  });

  /*
   * THE FAILURE THIS CATCHES. A coach who presses "Next take" while the camera
   * is still running would, under a stop-time read, have the footage filed
   * against the NEW take -- silently, and only discoverable later in the data.
   * The advancing session here answers with take-2; the upload must still say
   * take-1, because that is the attempt that was actually filmed.
   */
  SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };

  await act(async () => {
    recorderInstances[0]!.ondataavailable?.({ data: new Blob(['x']) });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  });

  await waitFor(() => expect(uploads).toHaveLength(1));
  expect(uploads[0]!.get('capture_take_id')).toBe('take-1');

  SESSION.current_take = { capture_take_id: 'take-1', take_number: 1, state: 'open', files: [] };
});

test('the camera view is the one that was typed when filming started', async () => {
  /*
   * A coach on the second phone types 'front', presses record, then
   * repositions the phone mid-rep and retypes the field -- or types ahead for
   * the angle they are about to shoot. Read at stop time, the footage would be
   * filed under a viewpoint it was not shot from, and nothing downstream could
   * tell: a wrong camera_view is a plausible-looking label nobody checks.
   */
  await openSession();
  fireEvent.change(screen.getByLabelText(/this camera/i), { target: { value: 'front' } });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record Example for Shadow' }));
  });
  fireEvent.change(screen.getByLabelText(/this camera/i), { target: { value: 'side' } });
  await act(async () => {
    recorderInstances[0]!.ondataavailable?.({ data: new Blob(['x']) });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  });

  await waitFor(() => expect(uploads).toHaveLength(1));
  expect(uploads[0]!.get('camera_view')).toBe('front');
});

test('nothing stands between a coach and recording', async () => {
  /*
   * THE OWNER RULE, PINNED. Filming to teach the recognizer is not gated: no
   * consent, no clearance, no participant, and no page to pass through first.
   * A session starts from this screen, and nobody is named anywhere on it.
   *
   * This suite has held the opposite twice -- first that the camera refused
   * until a recording named its athlete, then that a session could only come
   * from a clearance page. Both were restrictions the owner removed.
   */
  await renderPage();

  expect(screen.getByRole('button', { name: 'Start recording session' })).toBeEnabled();
  expect(screen.queryByLabelText(/which athlete/i)).toBeNull();
  expect(document.body.textContent ?? '').not.toMatch(/clearance|consent/i);
});

test('offers mitts and sparring beside shadowboxing and heavy bag, and not "other" (TS-Q1 A)', async () => {
  await renderPage();

  // The server refuses 'other' too; this is the half a coach can see.
  const options = screen.getAllByRole('option').map((option) => option.textContent);
  expect(options).toEqual(['Shadowboxing', 'Heavy bag', 'Mitts', 'Sparring']);
});

test('a sparring session is asked for as sparring, and shown as sparring', async () => {
  await renderPage();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'sparring' } });
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') sessionPosts.push(JSON.parse(String(init.body)));
    void input;
    return {
      ok: true, status: 200, json: async () => ({ session: { ...SESSION, training_context: 'sparring' } }),
    } as Response;
  }) as unknown as typeof fetch;

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Start recording session' }));
  });

  expect(sessionPosts).toEqual([{ action: 'create', training_context: 'sparring' }]);
  expect(await screen.findByText(/Take 1 · sparring/)).toBeInTheDocument();
});

test('TS-ANON-01 -- the camera opens with nobody named', async () => {
  // The old refusal is gone, and its absence is asserted rather than assumed:
  // recording starts, and the recorder is actually constructed.
  await openSession();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record Example for Shadow' }));
  });

  expect(recorderInstances).toHaveLength(1);
  expect(screen.queryByRole('alert')).toBeNull();
});

test('an angle chosen from a file joins the same take, and says it was not recorded here', async () => {
  await openSession();

  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await act(async () => {
    // As a coach does: the picker opens from the button, for the take on screen (WRONGREC-1 PR c).
    fireEvent.click(screen.getByRole('button', { name: 'Add an angle from a file' }));
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'angle.mp4', { type: 'video/mp4' })] },
    });
  });

  await waitFor(() => expect(uploads).toHaveLength(1));
  expect(uploads[0]!.get('capture_take_id')).toBe('take-1');
  // Provenance is declared, never inferred from the presence of a take.
  expect(uploads[0]!.get('capture_source')).toBe('file_upload');
});

test('leads back into Teach Shadow rather than into Film Study', async () => {
  await renderPage();

  const hrefs = screen.getAllByRole('link').map((el) => el.getAttribute('href'));
  expect(hrefs).toContain('/teach-shadow');
  expect(hrefs).not.toContain('/coach/video-analysis');
});

test('a take that cannot be re-read after an upload says so, never "Nothing recorded", and does not call the upload failed', async () => {
  const base = mockFetch();
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    // The GET re-read fails; opening the session (POST) and the upload succeed.
    if (url.includes('/api/pilot/video/capture-session') && init?.method !== 'POST') {
      return { ok: false, status: 500, json: async () => ({ error: 'boom' }) } as Response;
    }
    return base(input, init);
  }) as unknown as typeof fetch;

  await openSession();
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await act(async () => {
    // As a coach does: the picker opens from the button, for the take on screen (WRONGREC-1 PR c).
    fireEvent.click(screen.getByRole('button', { name: 'Add an angle from a file' }));
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'angle.mp4', { type: 'video/mp4' })] },
    });
  });

  await waitFor(() => expect(uploads).toHaveLength(1));
  expect(await screen.findByTestId('angles-unreadable')).toBeTruthy();
  expect(screen.queryByText(/Nothing recorded against this take yet/)).toBeNull();
  expect(screen.queryByText(/could not be added to this take/)).toBeNull();
});

// NO TEXT ON THE WALL, the check #1108 put on Label Agreement. The error alert
// used to stand on the bare page ground; .alert--warning is only a tint with
// light type, so it was unreadable there. jsdom cannot measure contrast, so
// this pins the structural cause: every element that carries its own text
// sits inside a material. Buttons and button-styled links are exempt because
// they carry their own face.
afterEach(() => { window.localStorage.removeItem('ppbf.look'); });
// The old look's own materials. What the bench is drawn on is held in cameraBenchNewLook.test.tsx.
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

test('no text sits on the wall before a session, or inside one', async () => {
  wearTheOldLook();
  let container!: HTMLElement;
  await act(async () => {
    ({ container } = render(<TeachShadowCapturePage />));
  });
  expect(textOnTheWall(container)).toEqual([]);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Start recording session' }));
  });
  await screen.findByText('H7K2QP');
  expect(textOnTheWall(container)).toEqual([]);
});

test('a refused session start puts its alert on a material, not the wall', async () => {
  wearTheOldLook();
  global.fetch = jest.fn(async () => (
    { ok: false, status: 403, json: async () => ({ error: 'Forbidden: role not allowed' }) } as Response
  )) as unknown as typeof fetch;
  let container!: HTMLElement;
  await act(async () => {
    ({ container } = render(<TeachShadowCapturePage />));
  });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Start recording session' }));
  });
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Forbidden: role not allowed');
  expect(alert.closest(MATERIAL)).toHaveClass('mat-leather');
  expect(textOnTheWall(container)).toEqual([]);
});

/* jsdom has no object URLs or downloads; Save to this phone needs both. */
function stubSaveToPhone() {
  (URL as unknown as { createObjectURL: unknown }).createObjectURL = jest.fn(() => 'blob:saved');
  (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = jest.fn();
  jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
}

async function recordOnce() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record Example for Shadow' }));
  });
  await act(async () => {
    recorderInstances[0]!.ondataavailable?.({ data: new Blob(['footage-bytes']) });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  });
}

describe('a failed or refused upload keeps the footage (TEACH-02)', () => {
  test('the recording is held, the person is told, and retry sends the same file again', async () => {
    uploadAnswers = [{ ok: false, status: 503, error: 'Service unavailable' }];
    await openSession();

    await recordOnce();

    await waitFor(() => expect(uploads).toHaveLength(1));
    const held = await screen.findByTestId('held-recording');
    expect(held).toHaveTextContent(/being kept on this page/);
    // It must not claim the phone has it: the bytes are in page memory only.
    expect(held).toHaveTextContent(/not saved to your phone yet/);
    expect(held).toHaveTextContent(/nothing has been thrown away/i);
    // A 5xx is not known (FILMCAP-1 PR b): the server's words are not shown as a refusal.
    expect(screen.getByRole('alert')).toHaveTextContent('No answer came back, so it is not known whether this recording arrived.');
    expect(held).toHaveTextContent('It is not known whether this recording arrived. Try again: it is never stored twice.');
    expect(screen.getByRole('button', { name: 'Save to this phone' })).toBeEnabled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });

    await waitFor(() => expect(uploads).toHaveLength(2));
    const first = uploads[0]!.get('file') as File;
    const second = uploads[1]!.get('file') as File;
    expect(second.size).toBe(first.size);
    expect(second.size).toBe('footage-bytes'.length);
    expect(uploads[1]!.get('capture_take_id')).toBe('take-1');
    await waitFor(() => expect(screen.queryByTestId('held-recording')).toBeNull());
  });

  test('a take closed under the recording keeps the recording and says the take is closed', async () => {
    uploadAnswers = [{ ok: false, status: 409, error: 'That attempt is already closed. Start the next take and record again.' }];
    await openSession();

    await recordOnce();
    await screen.findByTestId('held-recording');
    expect(screen.queryByTestId('held-take-closed')).toBeNull();

    try {
      // Saved to the phone first: until then Next take waits for it (FILMCAP-1).
      stubSaveToPhone();
      fireEvent.click(screen.getByRole('button', { name: 'Save to this phone' }));
      // Next take: this one's view moves to take 2.
      SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Next take' }));
      });

      expect(await screen.findByTestId('held-take-closed')).toHaveTextContent(/will be refused/i);
      // Still held, still saveable -- and NOT quietly re-filed against take 2.
      expect(screen.getByTestId('held-recording')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save to this phone' })).toBeEnabled();
      // Try again would only be refused, so it is not offered as a live control.
      expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();
      expect(uploads).toHaveLength(1);
    } finally {
      SESSION.current_take = { capture_take_id: 'take-1', take_number: 1, state: 'open', files: [] };
    }
  });

  test('finishing the session does not drop a held recording either', async () => {
    uploadAnswers = [{ ok: false, status: 409, error: 'closed' }];
    await openSession();
    await recordOnce();
    await screen.findByTestId('held-recording');
    // Saved to the phone first: until then Finish waits for it (FILMCAP-1).
    stubSaveToPhone();
    fireEvent.click(screen.getByRole('button', { name: 'Save to this phone' }));

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Finish session' }));
    });

    expect(await screen.findByRole('button', { name: 'Start recording session' })).toBeInTheDocument();
    expect(screen.getByTestId('held-recording')).toBeInTheDocument();
    expect(screen.getByTestId('held-take-closed')).toBeInTheDocument();
  });

  test('another recording cannot be started over a held one', async () => {
    uploadAnswers = [{ ok: false, status: 400, error: 'down' }];
    await openSession();
    await recordOnce();
    await screen.findByTestId('held-recording');

    expect(screen.getByRole('button', { name: 'Record Example for Shadow' })).toBeDisabled();
  });

  test('discarding asks first, and declining keeps the recording', async () => {
    uploadAnswers = [{ ok: false, status: 400, error: 'down' }];
    await openSession();
    await recordOnce();
    await screen.findByTestId('held-recording');

    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    expect(confirm).toHaveBeenCalled();
    expect(screen.getByTestId('held-recording')).toBeInTheDocument();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    await waitFor(() => expect(screen.queryByTestId('held-recording')).toBeNull());
    confirm.mockRestore();
  });

  test('the held panel stands on a material, not the bare wall', async () => {
    wearTheOldLook();
    uploadAnswers = [{ ok: false, status: 400, error: 'down' }];
    let container!: HTMLElement;
    await act(async () => {
      ({ container } = render(<TeachShadowCapturePage />));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start recording session' }));
    });
    await screen.findByText('H7K2QP');
    await recordOnce();
    await screen.findByTestId('held-recording');

    expect(textOnTheWall(container)).toEqual([]);
  });
});

describe('a reload goes back into the coach own open session (TEACH-04)', () => {
  test('the open session and its join code come back without starting anything', async () => {
    resumableSession = { ...SESSION, created_at: '2026-10-01T10:00:00Z' } as unknown as typeof SESSION;

    await renderPage();

    expect(await screen.findByText('H7K2QP')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start recording session' })).toBeNull();
    // The coach is told this was picked up, not started, with when it began.
    expect(screen.getByTestId('session-resumed')).toHaveTextContent(/Picked up your open session, started .*Finish session/);
    // Nothing was created or joined to get here.
    expect(sessionPosts).toEqual([]);
  });

  // VIDSTATE-1 (OVERWATCH A on #2676): a session this coach JOINED is put
  // back too, but Finish would end another coach's filming, so the notice
  // says so and does not suggest it.
  test('a joined session comes back with its own notice: whose it is, that Finish ends it for every phone, and that Leave takes only this phone off', async () => {
    resumableSession = { ...SESSION, created_at: '2026-10-01T10:00:00Z', joined: true } as unknown as typeof SESSION;

    await renderPage();

    expect(await screen.findByText('H7K2QP')).toBeInTheDocument();
    const notice = screen.getByTestId('session-resumed');
    expect(notice).toHaveTextContent(
      'Picked up the session you joined. Finish session ends it for every phone; Leave on this phone takes only this phone off it.',
    );
    expect(notice).not.toHaveTextContent(/your open session|If this is not the one you meant|started/);
    expect(sessionPosts).toEqual([]);
  });

  test('a session the coach started still reads as before when the lookup says joined: false', async () => {
    resumableSession = { ...SESSION, created_at: '2026-10-01T10:00:00Z', joined: false } as unknown as typeof SESSION;

    await renderPage();

    expect(await screen.findByText('H7K2QP')).toBeInTheDocument();
    expect(screen.getByTestId('session-resumed')).toHaveTextContent(/Picked up your open session, started .*If this is not the one you meant, press Finish session\./);
  });

  test('a session started on this page carries no "picked up" notice', async () => {
    await openSession();

    expect(screen.queryByTestId('session-resumed')).toBeNull();
  });

  test('with nothing open the page offers to start one, as before', async () => {
    await renderPage();

    expect(screen.getByRole('button', { name: 'Start recording session' })).toBeEnabled();
    expect(screen.queryByText('H7K2QP')).toBeNull();
  });

  test('Start and Join wait for the lookup, so a pending session cannot be doubled', async () => {
    let answer!: (response: Response) => void;
    const base = mockFetch();
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('mine=1')) return new Promise<Response>((resolve) => { answer = resolve; });
      return base(input, init);
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<TeachShadowCapturePage />);
    });
    expect(screen.getByRole('button', { name: 'Start recording session' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Join session' })).toBeDisabled();

    await act(async () => {
      answer({ ok: true, status: 200, json: async () => ({ session: SESSION }) } as Response);
    });
    expect(await screen.findByText('H7K2QP')).toBeInTheDocument();
  });

  describe('a lookup that never answers cannot lock the coach out', () => {
    let lateAnswer!: (response: Response) => void;

    beforeEach(() => {
      jest.useFakeTimers();
      const base = mockFetch();
      // Ignores the abort signal on purpose: a hung network call may answer
      // long after the page gave up, and that late answer must count for nothing.
      global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('mine=1')) return new Promise<Response>((resolve) => { lateAnswer = resolve; });
        return base(input, init);
      }) as unknown as typeof fetch;
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    test('Start and Join come back after the bound, and the page says it could not check', async () => {
      await act(async () => {
        render(<TeachShadowCapturePage />);
      });
      expect(screen.getByRole('button', { name: 'Start recording session' })).toBeDisabled();

      await act(async () => {
        jest.advanceTimersByTime(5000);
      });
      // Still inside the bound.
      expect(screen.getByRole('button', { name: 'Start recording session' })).toBeDisabled();

      await act(async () => {
        jest.advanceTimersByTime(1500);
      });
      expect(screen.getByRole('button', { name: 'Start recording session' })).toBeEnabled();
      expect(screen.getByRole('alert')).toHaveTextContent(/Could not check whether you already have a session open/);
    });

    test('a late reply does not replace a session the coach has since started', async () => {
      await act(async () => {
        render(<TeachShadowCapturePage />);
      });
      await act(async () => {
        jest.advanceTimersByTime(7000);
      });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Start recording session' }));
      });
      expect(await screen.findByText('H7K2QP')).toBeInTheDocument();

      await act(async () => {
        lateAnswer({
          ok: true,
          status: 200,
          json: async () => ({ session: { ...SESSION, recording_session_id: 'rs-late', join_code: 'LATE99' } }),
        } as Response);
      });

      expect(screen.getByText('H7K2QP')).toBeInTheDocument();
      expect(screen.queryByText('LATE99')).toBeNull();
      expect(screen.queryByTestId('session-resumed')).toBeNull();
    });
  });

  test('a lookup that fails says so rather than quietly offering a second session', async () => {
    const base = mockFetch();
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('mine=1')) {
        return { ok: false, status: 500, json: async () => ({ error: 'boom' }) } as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;

    await renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not check whether you already have a session open/);
    expect(screen.getByRole('button', { name: 'Start recording session' })).toBeEnabled();
  });
});

describe('what a coach reads for their own angle (TEACH-10)', () => {
  test.each([
    ['quarantined', 'Uploaded, being checked'],
    ['ready', 'Ready'],
  ])('%s reads %s, not the raw word', async (status, label) => {
    resumableSession = {
      ...SESSION,
      current_take: {
        ...SESSION.current_take,
        files: [{ videoSessionId: 'v1', cameraView: 'side', uploadedByAccountId: 'a', status }],
      },
    } as unknown as typeof SESSION;

    await renderPage();

    expect(await screen.findByText(`side · ${label}`)).toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toMatch(/quarantined/i);
  });
});

/*
 * WITH TAKE MARKS (lane PUNCH-1, PR 2a; plan #2390 item 2). Only when the
 * payload says marks_available. Without it the page is exactly today's, which
 * every test above holds.
 */
describe('with take marks available', () => {
  const MARKED = { fighter1: { boxerGroupId: 'g-a', label: 'Boxer A' }, fighter2: null, adultsOnlyConfirmedAt: null };
  const session = SESSION as unknown as Record<string, unknown> & { current_take: Record<string, unknown> };

  beforeEach(() => {
    session.marks_available = true;
    SESSION.current_take = { capture_take_id: 'take-1', take_number: 1, state: 'open', files: [] };
    session.current_take.marks = { fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null };
    mockReadFrameSize.mockReset();
    mockReadFrameSize.mockResolvedValue(null);
  });
  afterEach(() => {
    delete session.marks_available;
    SESSION.recording_session_id = 'rs-1';
    SESSION.training_context = 'heavy_bag';
    SESSION.current_take = { capture_take_id: 'take-1', take_number: 1, state: 'open', files: [] };
  });

  async function recordOnce() {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record Example for Shadow' }));
    });
    await act(async () => {
      recorderInstances[recorderInstances.length - 1]!.ondataavailable?.({ data: new Blob(['x']) });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    });
  }

  test('the marks panel shows, and the angle and height lists replace the typed view', async () => {
    await openSession();
    expect(screen.getByTestId('take-marks')).toBeInTheDocument();
    expect(screen.queryByLabelText(/This camera.s view/)).toBeNull();
    const angle = screen.getByLabelText(/This phone.s angle/) as HTMLSelectElement;
    const height = screen.getByLabelText(/This phone.s height/) as HTMLSelectElement;
    expect(within(angle).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Angle not picked', 'Front', 'Front 45°', 'Side', 'Rear 45°', 'Rear', 'Overhead',
    ]);
    expect(within(height).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Height not recorded', 'Floor', 'Waist', 'Chest', 'Head', 'Above head',
    ]);
  });

  test('a recording carries the picked angle and height and the frame size read from the file, and no typed view', async () => {
    mockReadFrameSize.mockResolvedValue({ widthPx: 1280, heightPx: 720 });
    await openSession();
    fireEvent.change(screen.getByLabelText(/This phone.s angle/), { target: { value: 'side' } });
    fireEvent.change(screen.getByLabelText(/This phone.s height/), { target: { value: 'chest' } });
    await recordOnce();
    await waitFor(() => expect(uploads).toHaveLength(1));
    const form = uploads[0]!;
    expect(form.get('camera_angle')).toBe('side');
    expect(form.get('camera_height')).toBe('chest');
    expect(form.get('frame_width_px')).toBe('1280');
    expect(form.get('frame_height_px')).toBe('720');
    expect(form.get('camera_view')).toBeNull();
    expect(form.get('capture_take_id')).toBe('take-1');
    // The size is read from the very file the upload carries.
    expect(mockReadFrameSize).toHaveBeenCalledTimes(1);
    expect(mockReadFrameSize.mock.calls[0]![0]).toBe(form.get('file'));
  });

  test('nothing picked and a size that cannot be read: none of them is sent, never a 0, and the file still uploads', async () => {
    await openSession();
    await recordOnce();
    await waitFor(() => expect(uploads).toHaveLength(1));
    const form = uploads[0]!;
    for (const field of ['camera_angle', 'camera_height', 'frame_width_px', 'frame_height_px', 'camera_view']) {
      expect(form.get(field)).toBeNull();
    }
  });

  test('a chosen file carries the same facts', async () => {
    mockReadFrameSize.mockResolvedValue({ widthPx: 720, heightPx: 1280 });
    await openSession();
    fireEvent.change(screen.getByLabelText(/This phone.s angle/), { target: { value: 'rear_45' } });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      // As a coach does: the picker opens from the button, for the take on screen (WRONGREC-1 PR c).
      fireEvent.click(screen.getByRole('button', { name: 'Add an angle from a file' }));
      fireEvent.change(input, { target: { files: [new File(['x'], 'angle.mp4', { type: 'video/mp4' })] } });
    });
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]!.get('capture_source')).toBe('file_upload');
    expect(uploads[0]!.get('camera_angle')).toBe('rear_45');
    expect(uploads[0]!.get('frame_width_px')).toBe('720');
    expect(uploads[0]!.get('frame_height_px')).toBe('1280');
  });

  test('each file on the take reads its facts as a word and a glyph: never blank, never 0', async () => {
    session.current_take.files = [
      {
        videoSessionId: 'vid-1', cameraView: null, uploadedByAccountId: 'acct', status: 'ready',
        cameraAngle: 'side', cameraHeight: 'chest', frameWidthPx: 1280, frameHeightPx: 720, syncCueMs: 1500,
      },
      {
        videoSessionId: 'vid-2', cameraView: null, uploadedByAccountId: 'acct', status: 'quarantined',
        cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: null,
      },
      {
        videoSessionId: 'vid-3', cameraView: 'by the ropes', uploadedByAccountId: 'acct', status: 'ready',
        cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: null,
      },
    ];
    await openSession();
    const lines = screen.getAllByTestId('take-file').map((line) => line.textContent);
    expect(lines).toEqual([
      '✓ Side · ✓ Height: Chest · ✓ Frame: 1280 × 720 · ✓ Sync cue: 0:01.500 · Ready',
      '○ Angle not picked · ○ Height: Not recorded · ○ Frame: Not recorded · ○ Sync cue: Not marked · Uploaded, being checked',
      '✓ by the ropes · ○ Height: Not recorded · ○ Frame: Not recorded · ○ Sync cue: Not marked · Ready',
    ]);
  });

  test('a file whose angle the server did not save reads "Angle not saved" on the phone that sent it', async () => {
    uploadAnswers = [{ ok: true, status: 202, body: { video_session_id: 'vid-9', file_marks: { camera_angle: 'not_saved' } } }];
    await openSession();
    fireEvent.change(screen.getByLabelText(/This phone.s angle/), { target: { value: 'front' } });
    session.current_take.files = [
      {
        videoSessionId: 'vid-9', cameraView: null, uploadedByAccountId: 'acct', status: 'quarantined',
        cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: null,
      },
    ];
    await recordOnce();
    await waitFor(() => expect(screen.getAllByTestId('take-file')[0]).toHaveTextContent('○ Angle not saved'));
  });

  test('after Next take, "Same as last take" offers the marks this page saw on the take before', async () => {
    session.current_take.marks = MARKED;
    await openSession();
    expect(screen.queryByRole('button', { name: /Same as last take/ })).toBeNull();
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    session.current_take.marks = { fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null };
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next take' }));
    });
    await screen.findByRole('button', { name: /Same as last take/ });
    expect(sessionPosts.filter((post) => post.action === 'set_take_marks')).toEqual([]);
  });

  test('a new session offers nothing from the last session: "Same as last take" is this session\'s takes only', async () => {
    session.current_take.marks = MARKED;
    await openSession();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Finish session' }));
    });
    SESSION.recording_session_id = 'rs-2';
    SESSION.current_take = { capture_take_id: 'take-9', take_number: 1, state: 'open', files: [] };
    session.current_take.marks = { fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null };
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start recording session' }));
    });
    await screen.findByTestId('take-marks');
    expect(screen.queryByRole('button', { name: /Same as last take/ })).toBeNull();
  });

  test('the panel is told the take\'s context: on sparring an empty Fighter 2 reads "Not marked", on heavy bag "No one else"', async () => {
    session.current_take.marks = MARKED;
    SESSION.training_context = 'sparring';
    await openSession();
    expect((screen.getByLabelText(/^Fighter 2/) as HTMLSelectElement).selectedOptions[0].textContent).toBe('Not marked');
  });

  test('a re-read that comes back without marks leaves the pickers up, and the picked angle is still sent', async () => {
    await openSession();
    fireEvent.change(screen.getByLabelText(/This phone.s angle/), { target: { value: 'side' } });
    // The next read of the take fails (the payload then carries no marks).
    delete session.marks_available;
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next take' }));
    });
    expect(screen.queryByLabelText(/This camera.s view/)).toBeNull();
    expect((screen.getByLabelText(/This phone.s angle/) as HTMLSelectElement).value).toBe('side');
    await recordOnce();
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]!.get('camera_angle')).toBe('side');
    expect(uploads[0]!.get('camera_view')).toBeNull();
  });

  test('a re-read that began before a save does not put the old marks back on screen', async () => {
    await openSession();
    heldReads = [];
    const held = heldReads;
    await recordOnce();
    // The upload's re-read is out, holding the take as it was: nobody marked.
    await waitFor(() => expect(held).toHaveLength(1));
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^Fighter 1/), { target: { value: 'g-a' } });
    });
    const fighter1 = () => screen.getByLabelText(/^Fighter 1/) as HTMLSelectElement;
    expect(fighter1().value).toBe('g-a');
    await act(async () => {
      held[0]!();
    });
    expect(fighter1().value).toBe('g-a');
  });

  test('"Same as last take" offers the marks saved on this screen during the take before', async () => {
    await openSession();
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^Fighter 1/), { target: { value: 'g-a' } });
    });
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    session.current_take.marks = { fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null };
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next take' }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: /Same as last take/ }));
    });
    const saves = sessionPosts.filter((post) => post.action === 'set_take_marks');
    expect(saves).toHaveLength(2);
    expect(saves[1]).toMatchObject({ capture_take_id: 'take-2', fighter_1: 'g-a', fighter_2: null, adults_only: false });
  });

  test('a save refused because another phone changed the marks re-reads the take', async () => {
    takeMarksStatus = 409;
    await openSession();
    const readsBefore = sessionReads;
    await act(async () => {
      fireEvent.change(screen.getByLabelText(/^Fighter 1/), { target: { value: 'g-a' } });
    });
    await waitFor(() => expect(sessionReads).toBe(readsBefore + 1));
    expect((screen.getByLabelText(/^Fighter 1/) as HTMLSelectElement).value).toBe('');
  });

  test('while recording, who is in the take cannot be changed', async () => {
    await openSession();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record Example for Shadow' }));
    });
    expect(screen.getByLabelText(/^Fighter 1/)).toBeDisabled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    });
  });

  test('a recording held after a failed upload keeps its angle when it is sent again', async () => {
    uploadAnswers = [{ ok: false, status: 400, error: 'Service unavailable' }];
    await openSession();
    fireEvent.change(screen.getByLabelText(/This phone.s angle/), { target: { value: 'rear' } });
    await recordOnce();
    await screen.findByTestId('held-recording');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(uploads[1]!.get('camera_angle')).toBe('rear');
  });

  test('a chosen file whose angle was not saved reads "Angle not saved"; a saved one does not', async () => {
    uploadAnswers = [
      { ok: true, status: 202, body: { video_session_id: 'vid-7', file_marks: { camera_angle: 'not_saved' } } },
      { ok: true, status: 202, body: { video_session_id: 'vid-8', file_marks: { camera_angle: 'saved' } } },
    ];
    await openSession();
    fireEvent.change(screen.getByLabelText(/This phone.s angle/), { target: { value: 'front' } });
    const unsaved = {
      uploadedByAccountId: 'acct', status: 'quarantined', cameraView: null,
      cameraAngle: null, cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: null,
    };
    session.current_take.files = [{ videoSessionId: 'vid-7', ...unsaved }, { videoSessionId: 'vid-8', ...unsaved }];
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    for (const name of ['one.mp4', 'two.mp4']) {
      await act(async () => {
        // As a coach does: the picker opens from the button, for the take on screen (WRONGREC-1 PR c).
        fireEvent.click(screen.getByRole('button', { name: 'Add an angle from a file' }));
        fireEvent.change(input, { target: { files: [new File(['x'], name, { type: 'video/mp4' })] } });
      });
    }
    await waitFor(() => expect(uploads).toHaveLength(2));
    const lines = screen.getAllByTestId('take-file').map((line) => line.textContent);
    expect(lines[0]).toContain('○ Angle not saved');
    expect(lines[1]).toContain('○ Angle not picked');
  });

  test('the angle and height pickers are a gym-floor surface, and nothing on the page speaks of minors', async () => {
    await openSession();
    expect(screen.getByLabelText(/This phone.s angle/).closest('[data-surface]')).toHaveAttribute('data-surface', 'kiosk');
    expect(document.body).not.toHaveTextContent(/minor|child|under 18|under-18/i);
  });

  test('with marks, the list of files is a gym-floor surface and its glyphs are not read aloud', async () => {
    session.current_take.files = [
      {
        videoSessionId: 'vid-1', cameraView: null, uploadedByAccountId: 'acct', status: 'ready',
        cameraAngle: 'side', cameraHeight: null, frameWidthPx: null, frameHeightPx: null, syncCueMs: null,
      },
    ];
    await openSession();
    const line = screen.getByTestId('take-file');
    expect(line.closest('ul')).toHaveAttribute('data-surface', 'kiosk');
    const glyphs = Array.from(line.querySelectorAll('[aria-hidden="true"]')).map((glyph) => glyph.textContent);
    expect(glyphs).toEqual(['✓ ', '○ ', '○ ', '○ ']);
  });

  test('without marks no frame size is read or sent, even one the file would give', async () => {
    delete session.marks_available;
    mockReadFrameSize.mockResolvedValue({ widthPx: 1280, heightPx: 720 });
    await openSession();
    await recordOnce();
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(mockReadFrameSize).not.toHaveBeenCalled();
    expect(uploads[0]!.get('frame_width_px')).toBeNull();
    expect(uploads[0]!.get('frame_height_px')).toBeNull();
  });

  test('without marks the list of files is today\'s: no surface attribute and no glyphs', async () => {
    delete session.marks_available;
    session.current_take.files = [
      { videoSessionId: 'vid-1', cameraView: 'side on', uploadedByAccountId: 'acct', status: 'ready' },
    ];
    await openSession();
    const line = screen.getByText(/side on · Ready/);
    expect(line.closest('ul')).not.toHaveAttribute('data-surface');
    expect(line.textContent).toBe('side on · Ready');
  });
});

/*
 * WRONGREC-1 PR c (11E-F9, 11E-F4 / 17G-F7, 17G-F8). What the page sends and
 * shows after the session or take on screen changes: a file goes to the take
 * it was picked for, a re-read begun before Finish or Next take does not put
 * the old session or take back, and a session finished on another phone
 * stops offering Next take.
 */
describe('WRONGREC-1 PR c: a re-read or a picked file lands only on the take it was for', () => {
  const mutable = SESSION as unknown as Record<string, unknown>;

  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    mutable.state = 'open';
    delete mutable.marks_available;
    SESSION.current_take = { capture_take_id: 'take-1', take_number: 1, state: 'open', files: [] };
  });

  async function poll() {
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
  }

  test('WRONGREC-1 PR c a file picked while the take advanced goes to the take the picker was opened on', async () => {
    await openSession();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add an angle from a file' }));
    });
    // Another phone pressed Next take; this phone's poll sees it while the picker is open.
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    await poll();
    expect(screen.getByText(/Take 2 ·/)).toBeInTheDocument();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'pair-one.mp4', { type: 'video/mp4' })] } });
    });
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]!.get('capture_take_id')).toBe('take-1');
  });

  test('WRONGREC-1 PR c a re-read begun before Finish does not bring the session back', async () => {
    await openSession();
    heldReads = [];
    const held = heldReads;
    await poll();
    expect(held).toHaveLength(1);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Finish session' }));
    });
    expect(screen.getByRole('button', { name: 'Start recording session' })).toBeInTheDocument();
    await act(async () => {
      held[0]!();
    });
    expect(screen.queryByText('H7K2QP')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start recording session' })).toBeInTheDocument();
  });

  test('WRONGREC-1 PR c a re-read begun before Next take does not bring the last take back', async () => {
    await openSession();
    heldReads = [];
    const held = heldReads;
    await poll();
    expect(held).toHaveLength(1);
    heldReads = null;
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next take' }));
    });
    expect(screen.getByText(/Take 2 ·/)).toBeInTheDocument();
    // The held read answers with take 1, as it was when it began.
    await act(async () => {
      held[0]!();
    });
    expect(screen.getByText(/Take 2 ·/)).toBeInTheDocument();
    expect(screen.queryByText(/Take 1 ·/)).toBeNull();
  });

  test('WRONGREC-1 PR c a session finished on another phone disables Next take and says why; Finish still works', async () => {
    await openSession();
    mutable.state = 'closed';
    mutable.current_take = null;
    await poll();
    expect(screen.getByTestId('session-finished-elsewhere')).toHaveTextContent(
      'This session was finished on another phone. Press Finish session to leave it.',
    );
    expect(screen.getByRole('button', { name: 'Next take' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Finish session' })).toBeEnabled();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Finish session' }));
    });
    expect(screen.getByRole('button', { name: 'Start recording session' })).toBeInTheDocument();
  });

  test('WRONGREC-1 PR c an open session shows no finished line and keeps Next take', async () => {
    await openSession();
    await poll();
    expect(screen.queryByTestId('session-finished-elsewhere')).toBeNull();
    expect(screen.getByRole('button', { name: 'Next take' })).toBeEnabled();
  });

  test('WRONGREC-1 PR c an older poll answering after a newer one does not put the last take back (Next take on another phone)', async () => {
    await openSession();
    heldReads = [];
    const held = heldReads;
    await poll();
    expect(held).toHaveLength(1);
    heldReads = null;
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    await poll();
    expect(screen.getByText(/Take 2 ·/)).toBeInTheDocument();
    await act(async () => {
      held[0]!();
    });
    expect(screen.getByText(/Take 2 ·/)).toBeInTheDocument();
  });

  test('WRONGREC-1 PR c an older poll does not reopen a session finished on another phone', async () => {
    await openSession();
    heldReads = [];
    const held = heldReads;
    await poll();
    heldReads = null;
    mutable.state = 'closed';
    mutable.current_take = null;
    await poll();
    expect(screen.getByTestId('session-finished-elsewhere')).toBeInTheDocument();
    await act(async () => {
      held[0]!();
    });
    expect(screen.getByTestId('session-finished-elsewhere')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next take' })).toBeDisabled();
  });

  test('WRONGREC-1 PR c "Picked up your open session" is not shown on the next session started', async () => {
    resumableSession = JSON.parse(JSON.stringify(SESSION)) as typeof SESSION;
    await renderPage();
    expect(screen.getByTestId('session-resumed')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Finish session' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start recording session' }));
    });
    expect(await screen.findByText('H7K2QP')).toBeInTheDocument();
    expect(screen.queryByTestId('session-resumed')).toBeNull();
  });

  test('WRONGREC-1 PR c a failed re-read of the last take is not shown under the next one', async () => {
    await openSession();
    const base = global.fetch;
    let failReads = true;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (failReads && url.includes('capture-session?recording_session_id') && init?.method !== 'POST') {
        return { ok: false, status: 503, json: async () => ({ error: 'wifi' }) } as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    await poll();
    expect(screen.getByTestId('angles-unreadable')).toBeInTheDocument();
    failReads = false;
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next take' }));
    });
    expect(screen.getByText(/Take 2 ·/)).toBeInTheDocument();
    expect(screen.queryByTestId('angles-unreadable')).toBeNull();
  });

  test('WRONGREC-1 PR c the capture screen marks only an open take, and a closed take says so', async () => {
    mutable.marks_available = true;
    (SESSION.current_take as Record<string, unknown>).marks = { fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null };
    const base = global.fetch;
    const closedWords = 'That take has closed, so these marks were not saved. The screen now shows the current take.';
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST' && String(init.body).includes('"set_take_marks"')) {
        sessionPosts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { ok: false, status: 409, json: async () => ({ error: closedWords, code: 'TAKE_CLOSED' }) } as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    await openSession();
    await act(async () => {
      fireEvent.change(await screen.findByLabelText(/^Fighter 1/), { target: { value: 'g-a' } });
    });
    const saves = sessionPosts.filter((post) => post.action === 'set_take_marks');
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ capture_take_id: 'take-1', open_take_only: true });
    expect(await screen.findByRole('alert')).toHaveTextContent(closedWords);
  });
  test('TSCAP-1 Finish while marks are saving leaves no take-closed message on the start screen', async () => {
    mutable.marks_available = true;
    (SESSION.current_take as Record<string, unknown>).marks = { fighter1: null, fighter2: null, adultsOnlyConfirmedAt: null };
    const base = global.fetch;
    const closedWords = 'That take has closed, so these marks were not saved. The screen now shows the current take.';
    let release: (() => void) | null = null;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST' && String(init.body).includes('"set_take_marks"')) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { ok: false, status: 409, json: async () => ({ error: closedWords, code: 'TAKE_CLOSED' }) } as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    await openSession();
    await act(async () => {
      fireEvent.change(await screen.findByLabelText(/^Fighter 1/), { target: { value: 'g-a' } });
    });
    expect(release).not.toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Finish session' }));
    });
    expect(screen.getByRole('button', { name: 'Start recording session' })).toBeInTheDocument();
    await act(async () => {
      release!();
    });
    expect(screen.queryByText(closedWords)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

/*
 * "LEAVE ON THIS PHONE" (VIDLIST-1 PR b; REVIEW-3P 31C-F1). A coach in a
 * session they JOINED gets off it on this phone without ending it for the
 * other phones, and loses no recorded clip. OVERWATCH on #2708: Q1 A (joined
 * sessions only), Q2 A (the notice), condition 3 (a lost answer is re-read,
 * never reported as a leave).
 */
describe('leave on this phone (VIDLIST-1 PR b)', () => {
  async function joinSession() {
    await renderPage();
    fireEvent.change(screen.getByLabelText('Join code'), { target: { value: 'H7K2QP' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Join session' }));
    });
    await screen.findByText('H7K2QP');
  }

  const leaveButton = () => screen.getByRole('button', { name: 'Leave on this phone' });

  async function pressLeave() {
    await act(async () => {
      fireEvent.click(leaveButton());
    });
  }

  test('a session joined by code offers Leave beside Finish', async () => {
    await joinSession();
    expect(leaveButton()).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Finish session' })).toBeInTheDocument();
  });

  test('joining their own session by code from a second phone offers no Leave (Q1 A)', async () => {
    joinAnswerJoined = false;
    await joinSession();
    expect(screen.queryByRole('button', { name: 'Leave on this phone' })).toBeNull();
  });

  test('after Finish on a joined session, a session started next offers no Leave', async () => {
    await joinSession();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Finish session' }));
    });
    await waitFor(() => expect(screen.queryByText('H7K2QP')).toBeNull());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start recording session' }));
    });
    await screen.findByText('H7K2QP');
    expect(screen.queryByRole('button', { name: 'Leave on this phone' })).toBeNull();
  });

  test('after Leave, a session started next offers no Leave', async () => {
    await joinSession();
    await pressLeave();
    await waitFor(() => expect(screen.queryByText('H7K2QP')).toBeNull());
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start recording session' }));
    });
    await screen.findByText('H7K2QP');
    expect(screen.queryByRole('button', { name: 'Leave on this phone' })).toBeNull();
  });

  test('a session this coach started offers no Leave (Q1 A)', async () => {
    await openSession();
    expect(screen.queryByRole('button', { name: 'Leave on this phone' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Finish session' })).toBeInTheDocument();
  });

  test('a session picked up as joined on a reload offers Leave; one picked up as started does not', async () => {
    resumableSession = { ...SESSION, created_at: '2026-10-01T10:00:00Z', joined: true } as unknown as typeof SESSION;
    await renderPage();
    await screen.findByText('H7K2QP');
    expect(leaveButton()).toBeEnabled();
  });

  test('a session picked up as started on a reload offers no Leave', async () => {
    resumableSession = { ...SESSION, created_at: '2026-10-01T10:00:00Z', joined: false } as unknown as typeof SESSION;
    await renderPage();
    await screen.findByText('H7K2QP');
    expect(screen.queryByRole('button', { name: 'Leave on this phone' })).toBeNull();
  });

  test('Leave takes this phone off the session and closes nothing for the other phones', async () => {
    await joinSession();
    await pressLeave();

    expect(sessionPosts.filter((post) => post.action === 'leave')).toEqual([{ action: 'leave', recording_session_id: 'rs-1' }]);
    expect(sessionPosts.some((post) => post.action === 'close')).toBe(false);
    await waitFor(() => expect(screen.queryByText('H7K2QP')).toBeNull());
    // Back to Start or Join, and both can be pressed.
    expect(screen.getByRole('button', { name: 'Join session' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Start recording session' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a refused leave is shown in the server words and the session stays on this phone', async () => {
    leaveAnswer = 'refused';
    await joinSession();
    await pressLeave();

    expect(await screen.findByRole('alert')).toHaveTextContent('You started this session. Finish session ends it.');
    expect(screen.getByText('H7K2QP')).toBeInTheDocument();
  });

  test.each(['throw', 'no-words'] as const)(
    'a lost answer (%s) is re-read: still in the session, it says so and stays',
    async (answer) => {
      leaveAnswer = answer;
      await joinSession();
      resumableSession = { ...SESSION, joined: true } as unknown as typeof SESSION;
      await pressLeave();

      expect(await screen.findByRole('alert')).toHaveTextContent('Leaving did not go through. This phone is still in the session.');
      expect(screen.getByText('H7K2QP')).toBeInTheDocument();
      expect(leaveButton()).toBeEnabled();
    },
  );

  test('a lost answer is re-read: no longer in the session, the phone is off it', async () => {
    leaveAnswer = 'throw';
    await joinSession();
    resumableSession = null;
    await pressLeave();

    await waitFor(() => expect(screen.queryByText('H7K2QP')).toBeNull());
    expect(screen.getByRole('button', { name: 'Join session' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Start recording session' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a lost answer whose re-read names ANOTHER session is unknown: this one stays, and Leave can be pressed again', async () => {
    leaveAnswer = 'throw';
    await joinSession();
    resumableSession = { ...SESSION, recording_session_id: 'rs-2', joined: false } as unknown as typeof SESSION;
    await pressLeave();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not check whether this phone left the session. Press Leave on this phone again.',
    );
    expect(screen.getByText('H7K2QP')).toBeInTheDocument();
    expect(leaveButton()).toBeEnabled();
  });

  test('a lost answer whose re-read also fails never says the phone left', async () => {
    leaveAnswer = 'throw';
    await joinSession();
    mineReadFails = true;
    await pressLeave();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not check whether this phone left the session. Press Leave on this phone again.',
    );
    expect(screen.getByText('H7K2QP')).toBeInTheDocument();
  });

  test('while recording, Leave waits and says why', async () => {
    await joinSession();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record Example for Shadow' }));
    });

    expect(leaveButton()).toBeDisabled();
    expect(screen.getByTestId('leave-wait')).toHaveTextContent('Stop recording before you leave this session.');
  });

  test('while the camera is opening, Leave waits and says why', async () => {
    await joinSession();
    Object.defineProperty(global.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: jest.fn(() => new Promise(() => {})) },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record Example for Shadow' }));
    });

    expect(leaveButton()).toBeDisabled();
    expect(screen.getByTestId('leave-wait')).toHaveTextContent('Stop recording before you leave this session.');
  });

  test('while a file is being added to the take, Leave waits and says it is uploading', async () => {
    uploadGate = [];
    await joinSession();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add an angle from a file' }));
      fireEvent.change(input, { target: { files: [new File(['x'], 'angle.mp4', { type: 'video/mp4' })] } });
    });

    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(leaveButton()).toBeDisabled();
    expect(screen.getByTestId('leave-wait')).toHaveTextContent('A clip is still uploading. You can leave when it has finished.');

    const gate = uploadGate;
    uploadGate = null;
    await act(async () => {
      gate.forEach((release) => release());
    });
    await waitFor(() => expect(leaveButton()).toBeEnabled());
  });

  test('while a clip uploads, Leave waits and says why; once it has finished, Leave is back', async () => {
    uploadGate = [];
    await joinSession();
    await recordOnce();

    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(leaveButton()).toBeDisabled();
    expect(screen.getByTestId('leave-wait')).toHaveTextContent('A clip is still uploading. You can leave when it has finished.');
    expect(sessionPosts.some((post) => post.action === 'leave')).toBe(false);

    const gate = uploadGate;
    uploadGate = null;
    await act(async () => {
      gate.forEach((release) => release());
    });
    await waitFor(() => expect(leaveButton()).toBeEnabled());
    expect(screen.queryByTestId('leave-wait')).toBeNull();
  });

  test('a recording kept after a failed upload holds Leave until it is retried, saved or discarded', async () => {
    uploadAnswers = [{ ok: false, status: 400, error: 'Service unavailable' }];
    await joinSession();
    await recordOnce();

    await screen.findByTestId('held-recording');
    expect(leaveButton()).toBeDisabled();
    expect(screen.getByTestId('leave-wait')).toHaveTextContent(
      'A recording on this page has not uploaded. Try again, save it to this phone, or discard it before you leave.',
    );
  });
});

/*
 * FILMCAP-1 PR a (11E-F6, 11E-F5). Next take and Finish wait for a held file of
 * the open take until it is sent, saved to the phone or discarded; a file for a
 * closed take locks nothing; Next take sends the take it showed and says so when
 * the session had already moved on.
 */
describe('FILMCAP-1: a held file and the take it belongs to', () => {
  const lockWords = 'A recording for this take has not uploaded. Send it again, save it to this phone, or discard it first.';

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    SESSION.current_take = { capture_take_id: 'take-1', take_number: 1, state: 'open', files: [] };
  });

  async function holdOne() {
    uploadAnswers = [{ ok: false, status: 400, error: 'down' }];
    await openSession();
    await recordOnce();
    await screen.findByTestId('held-recording');
  }

  test.each(['Next take', 'Finish session'])('FILMCAP-1 %s waits: aria-disabled, described by one sentence, and a press sends nothing and shows the held panel', async (name) => {
    await holdOne();
    const button = screen.getByRole('button', { name });
    // Never `disabled`: a browser drops focus from a disabled button.
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    const describedBy = button.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent(lockWords);

    const postsBefore = sessionPosts.length;
    await act(async () => {
      fireEvent.click(button);
    });

    expect(sessionPosts.length).toBe(postsBefore);
    expect(screen.getByTestId('held-panel')).toHaveFocus();
    expect(screen.getByTestId('held-recording')).toBeInTheDocument();
  });

  test('FILMCAP-1 once saved to the phone, Next take works and the file is still held', async () => {
    await holdOne();
    stubSaveToPhone();
    fireEvent.click(screen.getByRole('button', { name: 'Save to this phone' }));

    const next = screen.getByRole('button', { name: 'Next take' });
    expect(next).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText(lockWords)).toBeNull();
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    await act(async () => {
      fireEvent.click(next);
    });

    expect(sessionPosts.at(-1)).toEqual(expect.objectContaining({ action: 'advance_take', capture_take_id: 'take-1' }));
    expect(await screen.findByText(/Take 2 ·/)).toBeInTheDocument();
    expect(screen.getByTestId('held-recording')).toBeInTheDocument();
    // Record still waits for the held file.
    expect(screen.getByRole('button', { name: 'Record Example for Shadow' })).toBeDisabled();
  });

  test('FILMCAP-1 after Save to this phone the panel no longer says it is not saved yet', async () => {
    await holdOne();
    expect(screen.getByTestId('held-recording')).toHaveTextContent(/not saved to your phone yet/);
    stubSaveToPhone();
    fireEvent.click(screen.getByRole('button', { name: 'Save to this phone' }));
    const held = screen.getByTestId('held-recording');
    expect(held).toHaveTextContent('Save to this phone was pressed. Check that the copy is on your phone before you discard it here or close this page.');
    expect(held).not.toHaveTextContent(/not saved to your phone yet/);
  });

  test('FILMCAP-1 hold, then discard: no alert is left about the file that is gone', async () => {
    await holdOne();
    expect(screen.getByRole('alert')).toHaveTextContent('down');
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    await waitFor(() => expect(screen.queryByTestId('held-recording')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('FILMCAP-1 discard leaves an error that is about something else, such as a chosen angle that failed', async () => {
    uploadAnswers = [
      { ok: false, status: 400, error: 'down' },
      { ok: false, status: 413, error: 'That chosen file is too large.' },
    ];
    await openSession();
    await recordOnce();
    await screen.findByTestId('held-recording');
    fireEvent.click(screen.getByRole('button', { name: 'Add an angle from a file' }));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'angle.mp4', { type: 'video/mp4' })] } });
    });
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(await screen.findByRole('alert')).toHaveTextContent('That chosen file is too large.');
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    await waitFor(() => expect(screen.queryByTestId('held-recording')).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent('That chosen file is too large.');
  });

  test('FILMCAP-1 after a save the discard question asks to check the copy', async () => {
    await holdOne();
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    expect(confirm).toHaveBeenLastCalledWith('Discard this recording? It is not saved anywhere else.');
    stubSaveToPhone();
    fireEvent.click(screen.getByRole('button', { name: 'Save to this phone' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    expect(confirm).toHaveBeenLastCalledWith('Discard this recording? Check first that the copy is on this phone.');
  });

  test('FILMCAP-1 a held file for a take another phone already closed locks nothing', async () => {
    jest.useFakeTimers();
    await holdOne();
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(screen.getByText(/Take 2 ·/)).toBeInTheDocument();
    expect(screen.getByTestId('held-take-closed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next take' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('button', { name: 'Finish session' })).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText(lockWords)).toBeNull();
  });

  test('FILMCAP-1 the limit line is not shown over a held file', async () => {
    uploadAnswers = [{ ok: false, status: 400, error: 'down' }];
    await openSession();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record Example for Shadow' }));
    });
    // A chunk at the ceiling stops the recorder itself.
    await act(async () => {
      // Only its size is read to stop the recorder; a real Blob that large is not needed.
      recorderInstances[0]!.ondataavailable?.({ data: { size: CAPTURE_MAX_BLOB_BYTES } as unknown as Blob });
    });
    await screen.findByTestId('held-recording');
    expect(screen.queryByText(/is being kept\. Start the next take to carry on/)).toBeNull();
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    await waitFor(() => expect(screen.queryByTestId('held-recording')).toBeNull());
    expect(screen.queryByText(/is being kept\. Start the next take to carry on/)).toBeNull();
  });

  test('FILMCAP-1 Next take sends the take on screen, and an answer that the session had moved on says so', async () => {
    await openSession();
    SESSION.current_take = { capture_take_id: 'take-3', take_number: 3, state: 'open', files: [] };
    const realFetch = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await (realFetch as jest.Mock)(input, init);
      if (init?.method === 'POST' && String(init.body).includes('advance_take')) {
        const payload = await response.json();
        return { ok: true, status: 200, json: async () => ({ ...payload, moved_on_elsewhere: true }) } as Response;
      }
      return response;
    }) as unknown as typeof fetch;

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next take' }));
    });

    expect(sessionPosts.at(-1)).toEqual({ action: 'advance_take', recording_session_id: 'rs-1', capture_take_id: 'take-1' });
    expect(await screen.findByTestId('moved-on-elsewhere')).toHaveTextContent(
      'The next take was already open. This is the take that is open now.',
    );
    expect(screen.getByText(/Take 3 ·/)).toBeInTheDocument();
  });

  test('FILMCAP-1 the "already open" notice goes when a refresh shows another take', async () => {
    jest.useFakeTimers();
    await openSession();
    SESSION.current_take = { capture_take_id: 'take-3', take_number: 3, state: 'open', files: [] };
    const realFetch = global.fetch;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await (realFetch as jest.Mock)(input, init);
      if (init?.method === 'POST' && String(init.body).includes('advance_take')) {
        const payload = await response.json();
        return { ok: true, status: 200, json: async () => ({ ...payload, moved_on_elsewhere: true }) } as Response;
      }
      return response;
    }) as unknown as typeof fetch;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Next take' }));
    });
    expect(screen.getByTestId('moved-on-elsewhere')).toBeInTheDocument();

    SESSION.current_take = { capture_take_id: 'take-4', take_number: 4, state: 'open', files: [] };
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(screen.getByText(/Take 4 ·/)).toBeInTheDocument();
    expect(screen.queryByTestId('moved-on-elsewhere')).toBeNull();
  });
});

describe('FILMCAP-1 PR b: one id per recording, and a lost answer is not known', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    SESSION.current_take = { capture_take_id: 'take-1', take_number: 1, state: 'open', files: [] };
  });

  async function loseOne() {
    uploadAnswers = [{ ok: false, status: 0 }];
    await openSession();
    await recordOnce();
    return screen.findByTestId('held-recording');
  }

  test('FILMCAP-1 the recording carries one id, and Try again sends the same one', async () => {
    await loseOne();
    const id = uploads[0]!.get('video_session_id');
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(uploads[1]!.get('video_session_id')).toBe(id);
  });

  test('FILMCAP-1 a dropped connection is "not known"; Next take\'s sentence says "not confirmed yet"; the browser\'s words are not shown', async () => {
    const held = await loseOne();
    expect(held).toHaveTextContent(/^It is not known whether this recording arrived\. Try again: it is never stored twice\./);
    expect(held).not.toHaveTextContent(/did not upload/);
    expect(screen.getByTestId('held-locks-take')).toHaveTextContent(
      'A recording for this take is not confirmed yet. Send it again, save it to this phone, or discard it first.',
    );
    expect(document.body).not.toHaveTextContent(/Failed to fetch/);
  });

  test('FILMCAP-1 a not-known file whose take closed can still be sent again: if it arrived, it is saved', async () => {
    jest.useFakeTimers();
    await loseOne();
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId('held-take-closed')).toHaveTextContent(/If it arrived before that, Try again says so/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  test('FILMCAP-1 a refused file whose take closed still cannot be sent again', async () => {
    jest.useFakeTimers();
    uploadAnswers = [{ ok: false, status: 400, error: 'down' }];
    await openSession();
    await recordOnce();
    await screen.findByTestId('held-recording');
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId('held-take-closed')).toHaveTextContent(/so it will be refused/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();
  });

  test('FILMCAP-1 after Save to this phone the panel asks to delete the copy once it is in the app', async () => {
    await loseOne();
    expect(screen.getByTestId('held-recording')).not.toHaveTextContent(/delete the copy/);
    stubSaveToPhone();
    fireEvent.click(screen.getByRole('button', { name: 'Save to this phone' }));
    expect(screen.getByTestId('held-recording')).toHaveTextContent('When the recording is in the app, delete the copy on this phone.');
  });

  test('FILMCAP-1 an angle chosen again for the same take keeps its id', async () => {
    uploadAnswers = [{ ok: false, status: 0 }];
    await openSession();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    for (const expected of [1, 2]) {
      fireEvent.click(screen.getByRole('button', { name: 'Add an angle from a file' }));
      await act(async () => {
        fireEvent.change(input, { target: { files: [new File(['x'], 'angle.mp4', { type: 'video/mp4', lastModified: 7 })] } });
      });
      await waitFor(() => expect(uploads).toHaveLength(expected));
    }
    expect(uploads[0]!.get('video_session_id')).toBeTruthy();
    expect(uploads[1]!.get('video_session_id')).toBe(uploads[0]!.get('video_session_id'));
  });

  test('FILMCAP-1 a phone that could not make an id is not told it is never stored twice', async () => {
    const realCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    try {
      uploadAnswers = [{ ok: false, status: 0 }];
      await openSession();
      await recordOnce();
      const held = await screen.findByTestId('held-recording');
      expect(uploads[0]!.get('video_session_id')).toBeNull();
      expect(held).toHaveTextContent(/^It is not known whether this recording arrived\. (A recording|It is being kept)/);
      expect(held).not.toHaveTextContent(/twice/);
          } finally {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: realCrypto });
    }
  });

  test('FILMCAP-1 discarding a recording that is not known asks with words that say it may not have arrived', async () => {
    uploadAnswers = [{ ok: false, status: 0 }];
    await openSession();
    await recordOnce();
    await screen.findByTestId('held-recording');
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    expect(confirm).toHaveBeenLastCalledWith('Discard this recording? It is not known whether it arrived, and it is not saved on this phone.');
    expect(screen.getByTestId('held-recording')).toBeInTheDocument();
  });

  test('FILMCAP-1 lost, then signed out (401), then the take closes: still not known, Try again on', async () => {
    jest.useFakeTimers();
    uploadAnswers = [{ ok: false, status: 0 }, { ok: false, status: 401, error: 'Sign in again to upload.' }];
    await openSession();
    await recordOnce();
    await screen.findByTestId('held-recording');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(screen.getByRole('alert')).toHaveTextContent('Sign in again to upload.');
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId('held-recording')).toHaveTextContent(/^It is not known whether this recording arrived\./);
    expect(screen.getByTestId('held-take-closed')).toHaveTextContent(/If it arrived before that, Try again says so/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
  });

  test('FILMCAP-1 lost, then a 409 after the take closed: refused, and Try again is off', async () => {
    jest.useFakeTimers();
    uploadAnswers = [{ ok: false, status: 0 }, { ok: false, status: 409, error: 'That attempt is already closed. Start the next take and record again.' }];
    await openSession();
    await recordOnce();
    await screen.findByTestId('held-recording');
    SESSION.current_take = { capture_take_id: 'take-2', take_number: 2, state: 'open', files: [] };
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(screen.getByTestId('held-recording')).toHaveTextContent(/^A recording did not upload\./);
    expect(screen.getByTestId('held-take-closed')).toHaveTextContent(/so it will be refused/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();
  });

  test('FILMCAP-1 a chosen angle whose answer was lost says to choose the same file again', async () => {
    uploadAnswers = [{ ok: false, status: 0 }];
    await openSession();
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.click(screen.getByRole('button', { name: 'Add an angle from a file' }));
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'angle.mp4', { type: 'video/mp4', lastModified: 7 })] } });
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No answer came back, so it is not known whether this recording arrived. Choose the same file again for this same take: it is never stored twice.',
    );
  });
});
