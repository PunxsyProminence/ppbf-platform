/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import FilmStudyCapturePage from './page';
import { CAPTURE_MAX_BLOB_BYTES } from '@/lib/capturePolicy';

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
 * Film Study and Teach Shadow both record, and the owner has ruled that what
 * they produce never mixes: there is no promotion path in either direction.
 * Two things make that real rather than aspirational, and both are asserted
 * here because both are one careless edit from being undone:
 *
 *   1. The page SAYS where the footage goes, before any control to record it.
 *      A coach who films a genuinely useful teaching sequence on this page
 *      cannot move it afterwards, so the decision has to be made in front of
 *      them rather than discovered later.
 *
 *   2. The upload sends NO capture_take_id. A take is what groups the angles
 *      of one attempt and what makes footage part of the recognition corpus,
 *      so a takeless upload cannot join one. The absence is the contract.
 *
 * The second is the one a refactor would break silently: adding a take here
 * would look like a feature and would quietly make Film Study footage
 * promotable.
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

const uploads: FormData[] = [];
let athleteListStatus = 200;
// How the next uploads answer, front first; empty means success.
let uploadAnswers: Array<{ status: number; error: string; body?: Record<string, unknown>; wait?: Promise<void> }> = [];

function mockFetch() {
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/athletes/list')) {
      return {
        ok: athleteListStatus === 200,
        status: athleteListStatus,
        json: async () => ({
          items: [
            { athlete_id: 'ath-1', full_name: 'Neeko Neale' },
            { athlete_id: 'ath-2', full_name: 'Second Athlete' },
          ],
        }),
      } as Response;
    }
    if (url.includes('/api/pilot/video/upload')) {
      uploads.push(init!.body as FormData);
      const answer = uploadAnswers.shift();
      if (answer?.wait) await answer.wait;
      // status 0: the connection dropped before any answer came back.
      if (answer?.status === 0) throw new TypeError('Failed to fetch');
      if (answer && answer.status < 300) return { ok: true, status: answer.status, json: async () => answer.body ?? { ok: true } } as Response;
      if (answer) return { ok: false, status: answer.status, json: async () => ({ error: answer.error }) } as Response;
      return { ok: true, status: 202, json: async () => ({ ok: true }) } as Response;
    }
    /*
     * ANY OTHER URL IS A FAILURE, NOT A DEFAULT. A catch-all that answered
     * ok:true would let a fetch added later pass through this suite without
     * ever being exercised -- the exact defect that leaves
     * app/coach/video-analysis/page.test.tsx:156 unable to see a new read.
     */
    throw new Error(`Unexpected fetch in this test: ${url}`);
  });
}

beforeEach(() => {
  recorderInstances = [];
  uploads.length = 0;
  athleteListStatus = 200;
  uploadAnswers = [];
  (global as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder;
  Object.defineProperty(global.navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: jest.fn(async () => ({ getTracks: () => [{ stop: jest.fn() }] })) },
  });
  // jsdom does not implement playback and throws rather than returning a
  // promise, which the page would then call .catch on.
  HTMLMediaElement.prototype.play = jest.fn(async () => {});
  global.fetch = mockFetch() as unknown as typeof fetch;
});

async function renderPage() {
  render(<FilmStudyCapturePage />);
  // The athlete roster is fetched on mount; without settling it the select is
  // empty and every recording test would fail for the wrong reason.
  await screen.findByRole('option', { name: 'Neeko Neale' });
}

async function recordOneClip() {
  fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record for Film Study' }));
  });

  const recorder = recorderInstances[0]!;
  await act(async () => {
    recorder.ondataavailable?.({ data: new Blob(['x']) });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  });
  await waitFor(() => expect(uploads).toHaveLength(1));
  return uploads[0]!;
}

test('says where the footage goes, above the control that records it', async () => {
  await renderPage();

  const statement = screen.getByText(
    /Media recorded here stays in Film Study and cannot be moved into Teach Shadow/i,
  );
  const control = screen.getByRole('button', { name: 'Record for Film Study' });

  /*
   * ORDER IS THE POINT, not mere presence. The same sentence below the button
   * is read after the decision instead of before it, which is no use to
   * somebody who has already pressed record.
   */
  expect(statement.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING)
    .toBeTruthy();
});

test('offers the other destination rather than leaving a coach on the wrong page', async () => {
  await renderPage();

  const link = screen.getAllByRole('link').find((el) => el.getAttribute('href') === '/teach-shadow/capture');
  expect(link).toBeDefined();
});

test('a Film Study recording carries no take, so it can never join the corpus', async () => {
  await renderPage();
  const form = await recordOneClip();

  // The absence IS the contract. A take is what makes footage recognition
  // evidence; sending one here would quietly make Film Study promotable.
  expect(form.get('capture_take_id')).toBeNull();
  expect(form.get('recording_session_id')).toBeNull();
  expect(form.get('athlete_id')).toBe('ath-1');
  expect(form.get('capture_source')).toBe('in_app_recording');
});

test('refuses to open the camera until the recording can name its athlete', async () => {
  await renderPage();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record for Film Study' }));
  });

  // The server refuses an in-app recording with no athlete, because the
  // guardian-consent sweep only runs for a video that names one. Failing here
  // first means the coach is told before the camera opens, not after the rep.
  expect(await screen.findByRole('alert')).toHaveTextContent(/choose which athlete/i);
  expect(recorderInstances).toHaveLength(0);
  expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
});

test('carries none of the Teach Shadow grouping controls', async () => {
  await renderPage();

  /*
   * Film Study records one coach filming one athlete. Join codes, takes and
   * multi-angle sessions belong to the surface that builds a corpus, and
   * their appearance here would mean the separation had been undone in the UI
   * even if the upload still looked right.
   */
  expect(screen.queryByText(/join code/i)).toBeNull();
  expect(screen.queryByRole('button', { name: /next take/i })).toBeNull();
  expect(screen.queryByRole('button', { name: /finish session/i })).toBeNull();
  expect(screen.queryByRole('button', { name: /start recording session/i })).toBeNull();
});

test('a file chosen from the device is not called an in-app recording', async () => {
  await renderPage();
  fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });

  // The file input is hidden; the button opens it and fixes whose footage it
  // is (WRONGREC-1), so the test goes the way a coach does.
  fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'clip.mp4', { type: 'video/mp4' })] },
    });
  });

  await waitFor(() => expect(uploads).toHaveLength(1));
  // Provenance is declared, never inferred. Calling a file this app never
  // recorded an in-app recording would be a false claim about somebody
  // else's bytes.
  expect(uploads[0]!.get('capture_source')).toBe('file_upload');
  expect(uploads[0]!.get('capture_take_id')).toBeNull();
});

test('a refused athlete list is reported, not left as an empty required picker', async () => {
  athleteListStatus = 403;
  render(<FilmStudyCapturePage />);

  await screen.findByText('The athlete list could not be loaded, so recording is unavailable.');
  expect(screen.queryByRole('option', { name: 'Neeko Neale' })).toBeNull();
});

describe('WRONGREC-1 (10D-F11): footage, its athlete and its title stay together', () => {
  test('WRONGREC-1 the athlete and title are fixed at Record; the boxes are held; the title clears after', async () => {
    await renderPage();
    const picker = screen.getByLabelText(/which athlete/i) as HTMLSelectElement;
    const titleBox = screen.getByLabelText(/what this is/i) as HTMLInputElement;
    fireEvent.change(picker, { target: { value: 'ath-1' } });
    fireEvent.change(titleBox, { target: { value: 'Footage of the first athlete' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record for Film Study' }));
    });

    // While the camera runs, neither box can move to somebody else.
    expect(picker).toBeDisabled();
    expect(titleBox).toBeDisabled();
    // And even a value forced into them does not reach the upload.
    fireEvent.change(titleBox, { target: { value: 'Footage of the second athlete' } });
    fireEvent.change(picker, { target: { value: 'ath-2' } });

    const recorder = recorderInstances[0]!;
    await act(async () => {
      recorder.ondataavailable?.({ data: new Blob(['x']) });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    });
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]!.get('athlete_id')).toBe('ath-1');
    expect(uploads[0]!.get('title')).toBe('Footage of the first athlete');
    await waitFor(() => expect(titleBox.value).toBe(''));
  });

  test('WRONGREC-1 choosing another athlete empties the title', async () => {
    await renderPage();
    const picker = screen.getByLabelText(/which athlete/i) as HTMLSelectElement;
    const titleBox = screen.getByLabelText(/what this is/i) as HTMLInputElement;
    fireEvent.change(picker, { target: { value: 'ath-1' } });
    fireEvent.change(titleBox, { target: { value: 'Footage of the first athlete' } });
    fireEvent.change(picker, { target: { value: 'ath-2' } });
    expect(titleBox.value).toBe('');
  });

  test('WRONGREC-1 a chosen file goes to the athlete and title it was opened for', async () => {
    await renderPage();
    const picker = screen.getByLabelText(/which athlete/i) as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: 'ath-1' } });
    fireEvent.change(screen.getByLabelText(/what this is/i), { target: { value: 'First athlete, bag work' } });
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    // The picker moves while the device's file dialog is still open.
    fireEvent.change(picker, { target: { value: 'ath-2' } });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'clip.mp4', { type: 'video/mp4' })] } });
    });
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]!.get('athlete_id')).toBe('ath-1');
    expect(uploads[0]!.get('title')).toBe('First athlete, bag work');
  });
});

/*
 * FILMCAP-1 PR a (10D-F1). A Film Study recording whose upload failed is kept
 * in this page's memory with the athlete and title fixed at Record, and offered
 * back: Try again, Save to this phone, Discard with a confirmation.
 */
describe('FILMCAP-1: a failed upload keeps the recording', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function stubSaveToPhone() {
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = jest.fn(() => 'blob:saved');
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = jest.fn();
    const clicked: HTMLAnchorElement[] = [];
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this);
    });
    return clicked;
  }

  async function holdOne() {
    uploadAnswers = [{ status: 400, error: 'Service unavailable' }];
    await renderPage();
    fireEvent.change(screen.getByLabelText(/what this is/i), { target: { value: 'Southpaw counters' } });
    await recordOneClip();
    return screen.findByTestId('held-recording');
  }

  test('FILMCAP-1 the held panel names the athlete and title fixed at Record, and Try again sends the same', async () => {
    const held = await holdOne();
    expect(held).toHaveTextContent(/A recording of Neeko Neale, .Southpaw counters., did not upload/);
    expect(held).toHaveTextContent(/being kept on this page/);
    expect(held).toHaveTextContent(/not saved to your phone yet/);

    // The athlete box moves to somebody else: the held file does not.
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-2' } });
    expect(screen.getByTestId('held-recording')).toHaveTextContent(/A recording of Neeko Neale/);
    // And the error about the held file is not wiped by that change.
    expect(screen.getByRole('alert')).toHaveTextContent('Service unavailable');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(uploads[1]!.get('athlete_id')).toBe('ath-1');
    expect(uploads[1]!.get('title')).toBe('Southpaw counters');
    expect((uploads[1]!.get('file') as File).size).toBe((uploads[0]!.get('file') as File).size);
    await waitFor(() => expect(screen.queryByTestId('held-recording')).toBeNull());
  });

  test('FILMCAP-1 Record waits while a file is held: aria-disabled, no camera, and the held panel is shown', async () => {
    await holdOne();
    const record = screen.getByRole('button', { name: 'Record for Film Study' });
    expect(record).toBeEnabled();
    expect(record).toHaveAttribute('aria-disabled', 'true');
    await act(async () => {
      fireEvent.click(record);
    });
    expect(recorderInstances).toHaveLength(1);
    expect(screen.getByTestId('held-panel')).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'A recording is still being kept on this page. Try it again, or save it to this phone and then discard it here, before recording another.',
    );
  });

  test('FILMCAP-1 "Choose a file instead" waits too, and the held file\'s error stays', async () => {
    await holdOne();
    const choose = screen.getByRole('button', { name: 'Choose a file instead' });
    expect(choose).toHaveAttribute('aria-disabled', 'true');
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const opened = jest.spyOn(input, 'click');
    fireEvent.click(choose);
    expect(opened).not.toHaveBeenCalled();
    expect(screen.getByTestId('held-panel')).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('Service unavailable');
    expect(uploads).toHaveLength(1);
  });

  test('FILMCAP-1 a held file sent again after the box moved on does not clear the other athlete\'s title', async () => {
    await holdOne();
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-2' } });
    fireEvent.change(screen.getByLabelText(/what this is/i), { target: { value: 'Southpaw counters' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    await waitFor(() => expect(screen.queryByTestId('held-recording')).toBeNull());
    expect((screen.getByLabelText(/what this is/i) as HTMLInputElement).value).toBe('Southpaw counters');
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

  test('FILMCAP-1 hold, press Record, discard: no alert is left about the file that is gone', async () => {
    await holdOne();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record for Film Study' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/still being kept/);
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    await waitFor(() => expect(screen.queryByTestId('held-recording')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('FILMCAP-1 the saved file is named for Film Study, never shadow-capture', async () => {
    await holdOne();
    const clicked = stubSaveToPhone();
    fireEvent.click(screen.getByRole('button', { name: 'Save to this phone' }));
    expect(clicked).toHaveLength(1);
    expect(clicked[0]!.download).toMatch(/^film-study-/);
    expect(screen.getByTestId('held-recording')).toBeInTheDocument();
  });

  test('FILMCAP-1 discard asks first; after a save it asks to check the copy', async () => {
    await holdOne();
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    expect(confirm).toHaveBeenLastCalledWith('Discard this recording? It is not saved anywhere else.');
    expect(screen.getByTestId('held-recording')).toBeInTheDocument();
    stubSaveToPhone();
    fireEvent.click(screen.getByRole('button', { name: 'Save to this phone' }));
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    expect(confirm).toHaveBeenLastCalledWith('Discard this recording? Check first that the copy is on this phone.');
    await waitFor(() => expect(screen.queryByTestId('held-recording')).toBeNull());
  });

  test('FILMCAP-1 the limit line is not shown over a held file', async () => {
    uploadAnswers = [{ status: 400, error: 'down' }];
    await renderPage();
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record for Film Study' }));
    });
    await act(async () => {
      // Only its size is read to stop the recorder.
      recorderInstances[0]!.ondataavailable?.({ data: { size: CAPTURE_MAX_BLOB_BYTES } as unknown as Blob });
    });
    await screen.findByTestId('held-recording');
    expect(screen.queryByText(/is being kept\. Record again to carry on/)).toBeNull();
    // Nor after it is discarded: it is not being kept any more.
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    await waitFor(() => expect(screen.queryByTestId('held-recording')).toBeNull());
    expect(screen.queryByText(/is being kept\. Record again to carry on/)).toBeNull();
  });
});

describe('FILMCAP-1 PR b: one id per recording, and a lost answer is not known', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('FILMCAP-1 the recording carries one id, and Try again sends the same one', async () => {
    uploadAnswers = [{ status: 0, error: '' }];
    await renderPage();
    await recordOneClip();
    await screen.findByTestId('held-recording');
    const id = uploads[0]!.get('video_session_id');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(uploads[1]!.get('video_session_id')).toBe(id);
  });

  test('FILMCAP-1 a dropped connection is "not known", never "did not upload", and the browser\'s words are not shown', async () => {
    uploadAnswers = [{ status: 0, error: '' }];
    await renderPage();
    await recordOneClip();
    const held = await screen.findByTestId('held-recording');
    expect(held).toHaveTextContent(/^It is not known whether this recording arrived\. Try again: it is never stored twice\. A recording of Neeko Neale is being kept/);
    expect(held).not.toHaveTextContent(/did not upload/);
    expect(screen.getByRole('alert')).toHaveTextContent('No answer came back, so it is not known whether this recording arrived.');
    expect(document.body).not.toHaveTextContent(/Failed to fetch/);
  });

  test('FILMCAP-1 a 4xx is a refusal: "did not upload", with the server\'s words', async () => {
    uploadAnswers = [{ status: 413, error: 'Too large.' }];
    await renderPage();
    await recordOneClip();
    expect(await screen.findByTestId('held-recording')).toHaveTextContent(/A recording of Neeko Neale did not upload/);
    expect(screen.getByRole('alert')).toHaveTextContent('Too large.');
  });

  test('FILMCAP-1 after Save to this phone the panel asks to delete the copy once it is in the app', async () => {
    uploadAnswers = [{ status: 400, error: 'down' }];
    await renderPage();
    await recordOneClip();
    await screen.findByTestId('held-recording');
    expect(screen.getByTestId('held-recording')).not.toHaveTextContent(/delete the copy/);
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = jest.fn(() => 'blob:saved');
    (URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = jest.fn();
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Save to this phone' }));
    expect(screen.getByTestId('held-recording')).toHaveTextContent('When the recording is in the app, delete the copy on this phone.');
  });

  test('FILMCAP-1 a chosen file whose answer was lost, chosen again for the same athlete, keeps its id; for another athlete it gets a new one', async () => {
    uploadAnswers = [{ status: 0, error: '' }];
    await renderPage();
    const picker = screen.getByLabelText(/which athlete/i);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const choose = async (athlete: string) => {
      fireEvent.change(picker, { target: { value: athlete } });
      fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
      await act(async () => {
        fireEvent.change(input, { target: { files: [new File(['x'], 'clip.mp4', { type: 'video/mp4', lastModified: 7 })] } });
      });
    };
    await choose('ath-1');
    await waitFor(() => expect(uploads).toHaveLength(1));
    await choose('ath-1');
    await waitFor(() => expect(uploads).toHaveLength(2));
    await choose('ath-2');
    await waitFor(() => expect(uploads).toHaveLength(3));
    const ids = uploads.map((form) => form.get('video_session_id'));
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  test('FILMCAP-1 a phone that could not make an id is not told it is never stored twice', async () => {
    const realCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    try {
      uploadAnswers = [{ status: 0, error: '' }];
      await renderPage();
      await recordOneClip();
      const held = await screen.findByTestId('held-recording');
      expect(uploads[0]!.get('video_session_id')).toBeNull();
      expect(held).toHaveTextContent(/^It is not known whether this recording arrived\. (A recording|It is being kept)/);
      expect(held).not.toHaveTextContent(/twice/);
          } finally {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: realCrypto });
    }
  });

  test('FILMCAP-1 discarding a recording that is not known asks with words that say it may not have arrived', async () => {
    uploadAnswers = [{ status: 0, error: '' }];
    await renderPage();
    await recordOneClip();
    await screen.findByTestId('held-recording');
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    expect(confirm).toHaveBeenLastCalledWith('Discard this recording? It is not known whether it arrived, and it is not saved on this phone.');
    expect(screen.getByTestId('held-recording')).toBeInTheDocument();
  });

  test('FILMCAP-1 a chosen file whose answer was lost says to choose the same file again; a refusal does not', async () => {
    uploadAnswers = [{ status: 0, error: '' }, { status: 413, error: 'Too large.' }];
    await renderPage();
    const picker = screen.getByLabelText(/which athlete/i);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const choose = async () => {
      fireEvent.change(picker, { target: { value: 'ath-1' } });
      fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
      await act(async () => {
        fireEvent.change(input, { target: { files: [new File(['x'], 'clip.mp4', { type: 'video/mp4', lastModified: 7 })] } });
      });
    };
    await choose();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No answer came back, so it is not known whether this recording arrived. Choose the same file again for the same athlete: it is never stored twice.',
    );
    await choose();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Too large.'));
    expect(screen.getByRole('alert')).not.toHaveTextContent(/Choose the same file again/);
  });
});

/*
 * ALGO-POSE-SLICE-5, 5-B: WHEN A CHOSEN FILE WAS FILMED. The boxes are read with the athlete and title when the
 * picker opens; a refusal sends nothing and opens no picker. A file keeps the time it was first sent with under its
 * upload id, and the line after each send names the time sent (plan, sections 4 and 6). The reading itself, on the
 * gym clock, is tested under the zone guard in lib/filmedAt.test.ts.
 */
describe('5-B: when a chosen file was filmed', () => {
  const T1 = { day: '2026-12-01', time: '18:00', iso: '2026-12-01T23:00:00.000Z', words: 'December 1, 2026 at 6:00 PM' };
  const T2 = { day: '2026-12-02', time: '09:15', iso: '2026-12-02T14:15:00.000Z', words: 'December 2, 2026 at 9:15 AM' };
  const T3 = { day: '2026-12-03', time: '20:30', iso: '2026-12-04T01:30:00.000Z', words: 'December 3, 2026 at 8:30 PM' };
  const NOT_USED = 'The time typed now was not used: this file keeps the filming time it was first sent with.';
  const NOT_CHANGED = 'The stored file was not changed.';
  const SAVED = { status: 202, error: '', body: { already_saved: true } };

  const boxes = (day: string, time: string) => {
    fireEvent.change(screen.getByLabelText('Day filmed'), { target: { value: day } });
    fireEvent.change(screen.getByLabelText('Time filmed'), { target: { value: time } });
  };
  const fileInput = () => document.querySelector('input[type="file"]') as HTMLInputElement;
  const pick = async (file: File) => {
    await act(async () => {
      fireEvent.change(fileInput(), { target: { files: [file] } });
    });
  };
  const clip = (name = 'clip.mp4') => new File(['x'], name, { type: 'video/mp4', lastModified: 7 });
  // Choose a file the way a coach does: the athlete, the boxes, the button, then the file.
  const choose = async (when: { day: string; time: string } | null, athlete = 'ath-1', file = clip()) => {
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: athlete } });
    boxes(when?.day ?? '', when?.time ?? '');
    const sent = uploads.length;
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    await pick(file);
    await waitFor(() => expect(uploads).toHaveLength(sent + 1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose a file instead' })).not.toBeDisabled());
  };
  // Choose another file, leaving the athlete and the boxes as they are.
  const chooseAgain = async (file: File, total: number) => {
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    await pick(file);
    await waitFor(() => expect(uploads).toHaveLength(total));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose a file instead' })).not.toBeDisabled());
  };
  const sentAt = (index: number) => uploads[index]!.get('recorded_at');
  const line = () => screen.getByText(/^(Filming time sent|No filming time was sent)/);

  test('the boxes send the instant, in UTC, and the line names it in gym time', async () => {
    await renderPage();
    await choose(T1);
    expect(sentAt(0)).toBe(T1.iso);
    expect(line()).toHaveTextContent(`Filming time sent: ${T1.words}, gym time.`);
    expect(line()).not.toHaveTextContent(/not used/);
  });

  test('both boxes empty send no recorded_at, as before, and the line says none was sent', async () => {
    await renderPage();
    await choose(null);
    expect(sentAt(0)).toBeNull();
    expect(line()).toHaveTextContent(/^No filming time was sent\.$/);
  });

  test.each([
    ['one box alone', '2026-12-01', '', 'Fill in both the day and the time it was filmed, or leave both empty.'],
    ['a time later than now', '2099-01-01', '10:00', 'That time is later than now.'],
    ['a time the clocks skip', '2026-03-08', '02:30', 'That time did not happen on that day: the clocks went forward an hour.'],
    ['a time the clocks repeat', '2026-11-01', '01:30', 'That time happened twice on that day, when the clocks went back an hour. Use a time outside that hour.'],
  ])('%s is refused: the line says which, the picker does not open, nothing is sent', async (_name, day, time, reason) => {
    await renderPage();
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });
    boxes(day, time);
    const opened = jest.spyOn(fileInput(), 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    expect(screen.getByRole('alert')).toHaveTextContent(reason);
    expect(opened).not.toHaveBeenCalled();
    // A file arriving anyway is not sent: no subject was fixed.
    await pick(clip());
    expect(uploads).toHaveLength(0);
  });

  test('the time is fixed when the picker opens, with the athlete and title', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });
    boxes(T1.day, T1.time);
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    boxes(T2.day, T2.time);
    await pick(clip());
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(sentAt(0)).toBe(T1.iso);
  });

  test('Record still sends the recorder\'s own time, whatever the boxes hold', async () => {
    await renderPage();
    boxes(T1.day, '');
    const before = Date.now();
    const form = await recordOneClip();
    const at = Date.parse(String(form.get('recorded_at')));
    expect(at).toBeGreaterThanOrEqual(before - 1000);
    expect(at).toBeLessThanOrEqual(Date.now());
    expect(form.get('capture_source')).toBe('in_app_recording');
    expect(screen.queryByText(/Fill in both/)).toBeNull();
  });

  test('Record still sends the recorder\'s own time when both boxes hold a good time', async () => {
    await renderPage();
    boxes(T1.day, T1.time);
    const before = Date.now();
    const form = await recordOneClip();
    expect(form.get('recorded_at')).not.toBe(T1.iso);
    const at = Date.parse(String(form.get('recorded_at')));
    expect(at).toBeGreaterThanOrEqual(before - 1000);
    expect(at).toBeLessThanOrEqual(Date.now());
    expect(form.get('capture_source')).toBe('in_app_recording');
  });

  const dayBox = () => screen.getByLabelText('Day filmed') as HTMLInputElement;
  const timeBox = () => screen.getByLabelText('Time filmed') as HTMLInputElement;

  test('a stored send empties the boxes, as it does the title, so another file takes no time', async () => {
    await renderPage();
    await choose(T1, 'ath-1', clip('one.mp4'));
    await waitFor(() => expect(dayBox().value).toBe(''));
    expect(timeBox().value).toBe('');
    await chooseAgain(clip('two.mp4'), 2);
    expect(sentAt(1)).toBeNull();
  });

  test('after a refused send another file of the same athlete takes no time, unless one is typed again', async () => {
    uploadAnswers = [{ status: 400, error: 'That file is not a video.' }];
    await renderPage();
    await choose(T1, 'ath-1', clip('one.mp4'));
    await waitFor(() => expect(dayBox().value).toBe(''));
    expect(timeBox().value).toBe('');
    await chooseAgain(clip('two.mp4'), 2);
    expect(sentAt(1)).toBeNull();
    boxes(T2.day, T2.time);
    await chooseAgain(clip('three.mp4'), 3);
    expect(sentAt(2)).toBe(T2.iso);
  });

  test('after a refused send the same file again keeps the time that send carried, with the boxes empty', async () => {
    uploadAnswers = [{ status: 400, error: 'That file is not a video.' }];
    await renderPage();
    await choose(T1, 'ath-1', clip('one.mp4'));
    await waitFor(() => expect(dayBox().value).toBe(''));
    await chooseAgain(clip('one.mp4'), 2);
    expect(sentAt(1)).toBe(T1.iso);
    expect(line()).toHaveTextContent(`Filming time sent: ${T1.words}, gym time. No time was typed now`);
  });

  test('after a refused send, another athlete and another file: no recorded_at is sent', async () => {
    uploadAnswers = [{ status: 400, error: 'That file is not a video.' }];
    await renderPage();
    await choose(T1, 'ath-1', clip('one.mp4'));
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-2' } });
    await chooseAgain(clip('two.mp4'), 2);
    expect(uploads[1]!.get('athlete_id')).toBe('ath-2');
    expect(sentAt(1)).toBeNull();
  });

  test.each([['with an upload id', true], ['with no upload id', false]])('after a refused send, the same file for another athlete takes no time (%s)', async (_name, withId) => {
    const realCrypto = globalThis.crypto;
    if (!withId) Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    try {
      uploadAnswers = [{ status: 400, error: 'That file is not a video.' }];
      await renderPage();
      await choose(T1, 'ath-1', clip('one.mp4'));
      fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-2' } });
      await chooseAgain(clip('one.mp4'), 2);
      expect(uploads[1]!.get('athlete_id')).toBe('ath-2');
      expect(sentAt(1)).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: realCrypto });
    }
  });

  test('with no upload id, a refused send at T1 and then a stored one at T2: the same file again takes neither', async () => {
    const realCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    try {
      uploadAnswers = [{ status: 400, error: 'That file is not a video.' }];
      await renderPage();
      await choose(T1, 'ath-1', clip('one.mp4'));
      boxes(T2.day, T2.time);
      await chooseAgain(clip('one.mp4'), 2);
      expect(sentAt(1)).toBe(T2.iso);
      await waitFor(() => expect(dayBox().value).toBe(''));
      await chooseAgain(clip('one.mp4'), 3);
      expect(sentAt(2)).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: realCrypto });
    }
  });

  test('a refused send for an athlete changed while the picker was open: the same file for the new athlete takes no time', async () => {
    uploadAnswers = [{ status: 400, error: 'That file is not a video.' }];
    await renderPage();
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });
    boxes(T1.day, T1.time);
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-2' } });
    await pick(clip('one.mp4'));
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]!.get('athlete_id')).toBe('ath-1');
    expect(sentAt(0)).toBe(T1.iso);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose a file instead' })).not.toBeDisabled());
    await chooseAgain(clip('one.mp4'), 2);
    expect(uploads[1]!.get('athlete_id')).toBe('ath-2');
    expect(sentAt(1)).toBeNull();
  });

  test('changing the athlete empties both boxes: a time typed for one athlete\'s file does not go with another\'s', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });
    boxes(T1.day, T1.time);
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-2' } });
    expect(dayBox().value).toBe('');
    expect(timeBox().value).toBe('');
    await chooseAgain(clip('two.mp4'), 1);
    expect(sentAt(0)).toBeNull();
  });

  test.each([
    ['the day box, part typed', 'Day filmed', { badInput: true, valid: false }],
    ['the time box, part typed', 'Time filmed', { badInput: true, valid: false }],
    ['the day box, not valid', 'Day filmed', { badInput: false, valid: false }],
    ['the time box, not valid', 'Time filmed', { badInput: false, valid: false }],
  ])('%s, which reads as empty, is refused: the picker does not open, nothing is sent', async (_name, label, validity) => {
    await renderPage();
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });
    Object.defineProperty(screen.getByLabelText(label), 'validity', { configurable: true, value: validity });
    const opened = jest.spyOn(fileInput(), 'click');
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    expect(screen.getByRole('alert')).toHaveTextContent('The day or the time it was filmed could not be read.');
    expect(opened).not.toHaveBeenCalled();
    await pick(clip());
    expect(uploads).toHaveLength(0);
  });

  test('both boxes are held while a send is out', async () => {
    let release!: () => void;
    uploadAnswers = [{ status: 202, error: '', wait: new Promise<void>((resolve) => { release = resolve; }) }];
    await renderPage();
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });
    boxes(T1.day, T1.time);
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    await pick(clip());
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(dayBox()).toBeDisabled();
    expect(timeBox()).toBeDisabled();
    await act(async () => { release(); });
    await waitFor(() => expect(dayBox()).not.toBeDisabled());
    expect(timeBox()).not.toBeDisabled();
  });

  test('after a refused send the line still names the time that send carried', async () => {
    uploadAnswers = [{ status: 400, error: 'That file is not a video.' }];
    await renderPage();
    await choose(T1, 'ath-1', clip('one.mp4'));
    expect(screen.getByText('That file is not a video.')).toBeInTheDocument();
    expect(line().textContent).toBe(`Filming time sent: ${T1.words}, gym time.`);
  });

  test('a lost answer empties the boxes too: the same file again keeps its time, and another file does not take it', async () => {
    uploadAnswers = [{ status: 0, error: '' }];
    await renderPage();
    await choose(T1, 'ath-1', clip('one.mp4'));
    await waitFor(() => expect((screen.getByLabelText('Day filmed') as HTMLInputElement).value).toBe(''));
    expect((screen.getByLabelText('Time filmed') as HTMLInputElement).value).toBe('');
    await chooseAgain(clip('one.mp4'), 2);
    expect(sentAt(1)).toBe(T1.iso);
    await chooseAgain(clip('two.mp4'), 3);
    expect(sentAt(2)).toBeNull();
  });

  test('with no upload id a lost answer empties the boxes too: the same file again keeps its time, another file takes none', async () => {
    const realCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    try {
      uploadAnswers = [{ status: 0, error: '' }, { status: 0, error: '' }];
      await renderPage();
      await choose(T1, 'ath-1', clip('one.mp4'));
      await waitFor(() => expect((screen.getByLabelText('Day filmed') as HTMLInputElement).value).toBe(''));
      expect((screen.getByLabelText('Time filmed') as HTMLInputElement).value).toBe('');
      await chooseAgain(clip('one.mp4'), 2);
      expect(sentAt(1)).toBe(T1.iso);
      expect(uploads[0]!.get('video_session_id')).toBeNull();
      await chooseAgain(clip('two.mp4'), 3);
      expect(sentAt(2)).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: realCrypto });
    }
  });

  test('with no upload id a stored send still empties the boxes, so another file takes no time', async () => {
    const realCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    try {
      await renderPage();
      await choose(T1, 'ath-1', clip('one.mp4'));
      expect(uploads[0]!.get('video_session_id')).toBeNull();
      await waitFor(() => expect((screen.getByLabelText('Day filmed') as HTMLInputElement).value).toBe(''));
      expect((screen.getByLabelText('Time filmed') as HTMLInputElement).value).toBe('');
      await chooseAgain(clip('two.mp4'), 2);
      expect(sentAt(1)).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: realCrypto });
    }
  });

  test('after a send already kept, a refusal under that id empties the boxes the coach typed again', async () => {
    uploadAnswers = [{ status: 0, error: '' }, { status: 403, error: 'Forbidden.' }];
    await renderPage();
    await choose(T1, 'ath-1', clip('one.mp4'));
    boxes(T2.day, T2.time);
    await chooseAgain(clip('one.mp4'), 2);
    expect(sentAt(1)).toBe(T1.iso);
    await waitFor(() => expect((screen.getByLabelText('Day filmed') as HTMLInputElement).value).toBe(''));
    await chooseAgain(clip('two.mp4'), 3);
    expect(sentAt(2)).toBeNull();
  });

  test('the boxes are emptied after the send even when the athlete was changed while the picker was open', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });
    boxes(T1.day, T1.time);
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-2' } });
    await pick(clip('one.mp4'));
    await waitFor(() => expect(uploads).toHaveLength(1));
    expect(uploads[0]!.get('athlete_id')).toBe('ath-1');
    await waitFor(() => expect((screen.getByLabelText('Day filmed') as HTMLInputElement).value).toBe(''));
    expect((screen.getByLabelText('Time filmed') as HTMLInputElement).value).toBe('');
  });

  test('after a lost answer too, the boxes are emptied whatever athlete is chosen now', async () => {
    uploadAnswers = [{ status: 0, error: '' }];
    await renderPage();
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });
    boxes(T1.day, T1.time);
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-2' } });
    await pick(clip('one.mp4'));
    await waitFor(() => expect(uploads).toHaveLength(1));
    await waitFor(() => expect((screen.getByLabelText('Day filmed') as HTMLInputElement).value).toBe(''));
    expect((screen.getByLabelText('Time filmed') as HTMLInputElement).value).toBe('');
  });

  test('boxes changed while the picker was open are kept after the send', async () => {
    await renderPage();
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });
    boxes(T1.day, T1.time);
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    boxes(T2.day, T2.time);
    await pick(clip());
    await waitFor(() => expect(uploads).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose a file instead' })).not.toBeDisabled());
    expect((screen.getByLabelText('Day filmed') as HTMLInputElement).value).toBe(T2.day);
    expect((screen.getByLabelText('Time filmed') as HTMLInputElement).value).toBe(T2.time);
  });

  test('the line is about the last chosen file only: a refused Choose, Record, or another athlete clears it', async () => {
    const shown = () => screen.queryByText(/^(Filming time sent|No filming time was sent)/);
    await renderPage();
    await choose(T1);
    expect(shown()).not.toBeNull();
    boxes(T1.day, '');
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Fill in both');
    expect(shown()).toBeNull();
    await choose(T2, 'ath-1', clip('two.mp4'));
    expect(shown()).not.toBeNull();
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-2' } });
    expect(shown()).toBeNull();
    await choose(T3, 'ath-2', clip('three.mp4'));
    expect(sentAt(2)).toBe(T3.iso);
    expect(shown()).not.toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record for Film Study' })); });
    expect(shown()).toBeNull();
  });

  test('the line is gone while a send is out, and after a failed send it still names the time sent', async () => {
    let release!: () => void;
    uploadAnswers = [{ status: 202, error: '' }, { status: 0, error: '', wait: new Promise<void>((resolve) => { release = resolve; }) }, { status: 0, error: '' }];
    await renderPage();
    await choose(T1);
    expect(line()).toHaveTextContent(`Filming time sent: ${T1.words}, gym time.`);
    // The same file again, the boxes now T2: the send carries T1 and is lost; the line waits for its answer.
    fireEvent.change(screen.getByLabelText(/which athlete/i), { target: { value: 'ath-1' } });
    boxes(T2.day, T2.time);
    fireEvent.click(screen.getByRole('button', { name: 'Choose a file instead' }));
    await pick(clip());
    await waitFor(() => expect(uploads).toHaveLength(2));
    expect(screen.queryByText(/^(Filming time sent|No filming time was sent)/)).toBeNull();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Choose a file instead' })).not.toBeDisabled());
    expect(sentAt(1)).toBe(T1.iso);
    expect(line()).toHaveTextContent(`Filming time sent: ${T1.words}, gym time. ${NOT_USED}`);
    expect(line()).not.toHaveTextContent(NOT_CHANGED);
  });

  test('a lost answer, then the same file with a changed time: the second send carries the first time, and the line says so', async () => {
    uploadAnswers = [{ status: 0, error: '' }];
    await renderPage();
    await choose(T1);
    await choose(T2);
    expect(uploads[1]!.get('video_session_id')).toBe(uploads[0]!.get('video_session_id'));
    expect(sentAt(1)).toBe(T1.iso);
    expect(line()).toHaveTextContent(`Filming time sent: ${T1.words}, gym time. ${NOT_USED}`);
    expect(line()).not.toHaveTextContent(T2.words);
  });

  test('a good upload at T1, then the same file with T2: T1 is sent, and on already_saved the stored file was not changed', async () => {
    uploadAnswers = [{ status: 202, error: '' }, SAVED];
    await renderPage();
    await choose(T1);
    await choose(T2);
    expect(sentAt(1)).toBe(T1.iso);
    expect(line()).toHaveTextContent(`Filming time sent: ${T1.words}, gym time. ${NOT_USED} ${NOT_CHANGED}`);
  });

  test('a refusal on the first send, then a new time: the new time is sent', async () => {
    uploadAnswers = [{ status: 413, error: 'Too large.' }];
    await renderPage();
    await choose(T1);
    await choose(T2);
    expect(sentAt(1)).toBe(T2.iso);
    expect(line()).toHaveTextContent(new RegExp(`^Filming time sent: ${T2.words}, gym time\\.$`));
  });

  test('another athlete: a new id and the new time', async () => {
    uploadAnswers = [{ status: 0, error: '' }];
    await renderPage();
    await choose(T1);
    await choose(T2, 'ath-2');
    expect(uploads[1]!.get('video_session_id')).not.toBe(uploads[0]!.get('video_session_id'));
    expect(sentAt(1)).toBe(T2.iso);
  });

  test('S5R-01 a lost answer, then a 429, then a new time: the first time is sent and named, never the new one', async () => {
    uploadAnswers = [{ status: 0, error: '' }, { status: 429, error: 'Too many uploads.' }];
    await renderPage();
    await choose(T1);
    await choose(T2);
    expect(sentAt(1)).toBe(T1.iso);
    await choose(T3);
    expect(sentAt(2)).toBe(T1.iso);
    expect(line()).toHaveTextContent(`Filming time sent: ${T1.words}, gym time. ${NOT_USED}`);
    expect(line()).not.toHaveTextContent(T3.words);
  });

  test('S5R-01 a lost answer, then a 403, then already_saved: the first time is kept through the 403', async () => {
    uploadAnswers = [{ status: 0, error: '' }, { status: 403, error: 'Forbidden.' }, SAVED];
    await renderPage();
    await choose(T1);
    await choose(T2);
    await choose(T3);
    expect([sentAt(1), sentAt(2)]).toEqual([T1.iso, T1.iso]);
    expect(line()).toHaveTextContent(`Filming time sent: ${T1.words}, gym time. ${NOT_USED} ${NOT_CHANGED}`);
  });

  test('S5R-01 a lost answer, then a 2xx without already_saved and a changed time: the typed time was not used', async () => {
    uploadAnswers = [{ status: 0, error: '' }, { status: 202, error: '' }];
    await renderPage();
    await choose(T1);
    await choose(T2);
    expect(sentAt(1)).toBe(T1.iso);
    expect(line()).toHaveTextContent(`Filming time sent: ${T1.words}, gym time. ${NOT_USED}`);
    expect(line()).not.toHaveTextContent(NOT_CHANGED);
  });

  test('S5R-08 a 2xx, then a 429, then a new time: the first time is sent, named, and the stored file was not changed', async () => {
    uploadAnswers = [{ status: 202, error: '' }, { status: 429, error: 'Too many uploads.' }, SAVED];
    await renderPage();
    await choose(T1);
    await choose(T2);
    await choose(T3);
    expect([sentAt(1), sentAt(2)]).toEqual([T1.iso, T1.iso]);
    expect(line()).toHaveTextContent(`Filming time sent: ${T1.words}, gym time. ${NOT_USED} ${NOT_CHANGED}`);
  });

  test('no upload id (no crypto): two files with two times each send their own', async () => {
    const realCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
    try {
      uploadAnswers = [{ status: 0, error: '' }];
      await renderPage();
      await choose(T1, 'ath-1', clip('one.mp4'));
      await choose(T2, 'ath-1', clip('two.mp4'));
      expect(uploads.map((form) => form.get('video_session_id'))).toEqual([null, null]);
      expect([sentAt(0), sentAt(1)]).toEqual([T1.iso, T2.iso]);
      expect(line()).not.toHaveTextContent(/not used/);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, value: realCrypto });
    }
  });
});
