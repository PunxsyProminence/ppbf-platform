/**
 * @jest-environment jsdom
 */

// ALGO-POSE-SLICE-5, 5-C: the organization admin's make form. It sends exactly the six things the route reads, the run
// file as its text and nothing of it drawn or logged; it offers only the chosen athlete's released videos and the active
// names; a refusal is shown as sent and holds nothing; any other answer asks the page to hold the video and read again.
// Who sees the form is tested in the reader and on the page.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { ATTEMPT_CONTEXTS, TASK_CONSTRAINTS } from '@/src/server/pilot/behaviourObservations';

// The lists are pinned to the server's module; its database and audit imports are not used here.
jest.mock('@/src/server/pilot/db', () => ({}));
jest.mock('@/src/server/pilot/audit', () => ({}));

import PoseDraftMake, { CONTEXTS, TASKS, type MakeVideo } from './PoseDraftMake';

const reply = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
const RUN_TEXT = '{"format":"ppbf-pose-run-1","synthetic":true,"marker":"RUN-FILE-CONTENT-7731"}';

const athletes = [{ athlete_id: 'ath-1', full_name: 'Test Athlete One' }, { athlete_id: 'ath-2', full_name: 'Test Athlete Two' }];
const video = (id: string, overrides: Partial<MakeVideo> = {}): MakeVideo => ({
  video_session_id: id, title: `Clip ${id}`, file_name: `${id}.mp4`, athlete_id: 'ath-1', status: 'ready', ...overrides,
});
const VIDEOS = [video('vid-1'), video('vid-held', { status: 'uploaded' }), video('vid-2', { athlete_id: 'ath-2' }), video('vid-3', { title: '' })];

let posts: Array<Record<string, unknown>>;
let postAnswer: () => Response | Promise<Response>;
let keysAnswer: () => Response;
let keyReads: number;

beforeEach(() => {
  posts = [];
  keyReads = 0;
  postAnswer = () => reply({ ok: true, draft: { draftId: '6f1c2d3e-0000-4000-8000-000000000001', chances: 12 } }, 201);
  keysAnswer = () => reply({ ok: true, keys: [
    { behaviour_key: 'bk_jab', label: 'Jab return', status: 'active' },
    { behaviour_key: 'bk_old', label: 'Old guard', status: 'retired' },
  ] });
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/pilot/coach/behaviour-keys')) {
      keyReads += 1;
      return Promise.resolve(keysAnswer());
    }
    if (url.endsWith('/api/pilot/coach/behaviour-drafts') && init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return Promise.resolve(postAnswer());
    }
    return Promise.resolve(reply({ ok: false, error: 'Not found' }, 404));
  }) as unknown as typeof fetch;
});

// The page's side of a make: each send is recorded as [video, 'sending'], and its answer as [video, outcome].
function recorder() {
  const calls: Array<[string, string]> = [];
  const onMake = Object.assign((video: string) => {
    calls.push([video, 'sending']);
    return (outcome: string) => { calls.push([video, outcome]); };
  }, { mock: { calls } });
  return onMake;
}

function mount(videos: MakeVideo[] = VIDEOS) {
  const onMake = recorder();
  render(<PoseDraftMake athletes={athletes} videos={videos} onMake={onMake} />);
  return { onMake };
}
const box = (label: string) => screen.getByLabelText(label) as HTMLSelectElement;
const options = (label: string) => Array.from(box(label).options).map((option) => option.textContent);
const makeButton = () => screen.getByRole('button', { name: 'Make the draft' }) as HTMLButtonElement;
const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });
function chooseFile(text = RUN_TEXT) {
  fireEvent.change(screen.getByLabelText('Run file'), { target: { files: [new File([text], 'run.json', { type: 'application/json' })] } });
}
async function fillAll() {
  await screen.findByRole('option', { name: 'Jab return' });
  chooseFile();
  fireEvent.change(box('Athlete'), { target: { value: 'ath-1' } });
  fireEvent.change(box('Released video'), { target: { value: 'vid-1' } });
  fireEvent.change(box('Behaviour'), { target: { value: 'bk_jab' } });
  fireEvent.change(box('What they are doing'), { target: { value: 'film_study' } });
  fireEvent.change(box('Task'), { target: { value: 'controlled' } });
}

describe('the form', () => {
  test('a good make sends exactly the six things, the run file as its text, and asks the page to hold the video', async () => {
    const { onMake } = mount();
    await fillAll();
    // jsdom's file input always reads '' here, so the clearing is seen at its setter.
    const input = screen.getByLabelText('Run file') as HTMLInputElement;
    const cleared = jest.fn();
    Object.defineProperty(input, 'value', { configurable: true, get: () => '', set: cleared });
    fireEvent.click(makeButton());
    expect(await screen.findByText('The draft was made, with 12 chances.')).toBeTruthy();
    expect(posts).toEqual([{
      runFile: RUN_TEXT, athleteId: 'ath-1', videoSessionId: 'vid-1', behaviourKey: 'bk_jab', attemptContext: 'film_study', taskConstraint: 'controlled',
    }]);
    expect(onMake.mock.calls).toEqual([['vid-1', 'sending'], ['vid-1', 'made']]);
    expect(cleared).toHaveBeenCalledWith('');
    expect(box('Released video').value).toBe('');
    expect(makeButton().disabled).toBe(true);
  });

  test('after a good make, the next one waits for a run file to be chosen again', async () => {
    mount();
    await fillAll();
    fireEvent.click(makeButton());
    await screen.findByText('The draft was made, with 12 chances.');
    fireEvent.change(box('Released video'), { target: { value: 'vid-3' } });
    expect(makeButton().disabled).toBe(true);
    chooseFile();
    expect(makeButton().disabled).toBe(false);
  });

  test('the run file is never drawn or logged', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => jest.spyOn(console, level).mockImplementation(() => undefined));
    mount();
    await fillAll();
    expect(document.body.innerHTML).not.toContain('RUN-FILE-CONTENT');
    fireEvent.click(makeButton());
    await screen.findByText('The draft was made, with 12 chances.');
    expect(document.body.innerHTML).not.toContain('RUN-FILE-CONTENT');
    for (const store of [window.sessionStorage, window.localStorage]) {
      for (let i = 0; i < store.length; i += 1) expect(String(store.getItem(store.key(i)!))).not.toContain('RUN-FILE-CONTENT');
    }
    for (const log of logs) {
      expect(JSON.stringify(log.mock.calls)).not.toContain('RUN-FILE-CONTENT');
      log.mockRestore();
    }
  });

  test('only the chosen athlete\'s released videos are offered, and a new athlete clears the video', async () => {
    mount();
    await screen.findByRole('option', { name: 'Jab return' });
    expect(options('Released video')).toEqual(['Choose']);
    fireEvent.change(box('Athlete'), { target: { value: 'ath-1' } });
    expect(options('Released video')).toEqual(['Choose', 'Clip vid-1', 'vid-3.mp4']);
    fireEvent.change(box('Released video'), { target: { value: 'vid-1' } });
    fireEvent.change(box('Athlete'), { target: { value: 'ath-2' } });
    expect(box('Released video').value).toBe('');
    expect(options('Released video')).toEqual(['Choose', 'Clip vid-2']);
    fireEvent.change(box('Athlete'), { target: { value: 'ath-1' } });
    expect(box('Released video').value).toBe('');
  });

  test('an athlete with no released video here says so', async () => {
    mount([video('vid-held', { status: 'uploaded' })]);
    await screen.findByRole('option', { name: 'Jab return' });
    fireEvent.change(box('Athlete'), { target: { value: 'ath-1' } });
    expect(screen.getByText('No released video of this athlete is in the library on this page.')).toBeTruthy();
  });

  test('only active behaviour names are offered', async () => {
    mount();
    await screen.findByRole('option', { name: 'Jab return' });
    expect(options('Behaviour')).toEqual(['Choose', 'Jab return']);
  });

  test('the two lists are the window\'s, and the server\'s', () => {
    expect(CONTEXTS.map((item) => item.value)).toEqual([...ATTEMPT_CONTEXTS]);
    expect(TASKS.map((item) => item.value)).toEqual([...TASK_CONSTRAINTS]);
    // Each word as the sampled window draws it (its lists are not exported, so its source is read).
    const window = readFileSync(join(__dirname, 'BehaviourSampleWindow.tsx'), 'utf8');
    for (const item of [...CONTEXTS, ...TASKS]) expect(window).toContain(`{ value: '${item.value}', label: '${item.label}' }`);
  });

  test.each([
    ['the run file', () => fireEvent.change(screen.getByLabelText('Run file'), { target: { files: [] } })],
    ['the athlete', () => fireEvent.change(box('Athlete'), { target: { value: '' } })],
    ['the video', () => fireEvent.change(box('Released video'), { target: { value: '' } })],
    ['the behaviour', () => fireEvent.change(box('Behaviour'), { target: { value: '' } })],
    ['what they are doing', () => fireEvent.change(box('What they are doing'), { target: { value: '' } })],
    ['the task', () => fireEvent.change(box('Task'), { target: { value: '' } })],
  ])('without %s, Make the draft is held and sends nothing', async (_name, undo) => {
    mount();
    await fillAll();
    expect(makeButton().disabled).toBe(false);
    undo();
    expect(makeButton().disabled).toBe(true);
    fireEvent.click(makeButton());
    await settle();
    expect(posts).toHaveLength(0);
  });

  test('a video that leaves the library holds the button', async () => {
    const onMake = recorder();
    const { rerender } = render(<PoseDraftMake athletes={athletes} videos={VIDEOS} onMake={onMake} />);
    await fillAll();
    rerender(<PoseDraftMake athletes={athletes} videos={[video('vid-3')]} onMake={onMake} />);
    expect(makeButton().disabled).toBe(true);
  });

  test('two presses in one frame send one make', async () => {
    let answer!: (response: Response) => void;
    postAnswer = () => new Promise<Response>((resolve) => { answer = resolve; });
    mount();
    await fillAll();
    const make = makeButton();
    act(() => { make.click(); make.click(); });
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(makeButton().disabled).toBe(true);
    expect((screen.getByLabelText('Athlete') as HTMLSelectElement).disabled).toBe(true);
    await act(async () => { answer(reply({ ok: true, draft: { chances: 3 } }, 201)); });
    await settle();
    expect(posts).toHaveLength(1);
  });
});

describe('answers', () => {
  test.each([
    [400, 'That behaviour name is not on the active list.'],
    [401, 'Sign in again.'],
    [403, 'Pose drafts are not open here.'],
    [404, 'That video is not in this gym.'],
    [403, 'Only an organization admin of this gym can make or withdraw a draft.'],
    [409, 'This clip already has a draft for that behaviour.'],
    [413, 'Unsupported upload: the request is larger than 1,048,576 bytes. Send fewer files at a time.'],
    [422, 'The run file does not say synthetic.'],
  ])('a %i refusal is shown as sent and keeps the form; a 409 is told apart, so the page can keep the video held', async (status, words) => {
    postAnswer = () => reply({ ok: false, error: words }, status);
    const { onMake } = mount();
    await fillAll();
    fireEvent.click(makeButton());
    expect(await screen.findByText(words)).toBeTruthy();
    expect(onMake.mock.calls).toEqual([['vid-1', 'sending'], ['vid-1', status === 409 ? 'conflict' : 'refused']]);
    expect(box('Released video').value).toBe('vid-1');
    expect(makeButton().disabled).toBe(false);
  });

  test('the page is told just before the make goes out, so it can hold the video before any draft exists', async () => {
    let postsAtSending = -1;
    const onMake = jest.fn(() => { postsAtSending = posts.length; return () => {}; });
    render(<PoseDraftMake athletes={athletes} videos={VIDEOS} onMake={onMake} />);
    await fillAll();
    fireEvent.click(makeButton());
    await screen.findByText('The draft was made, with 12 chances.');
    expect(postsAtSending).toBe(0);
    expect(posts).toHaveLength(1);
  });

  test.each([
    ['a fault', () => reply({ error: 'Internal server error' }, 500)],
    ['no answer', () => Promise.reject(new Error('offline'))],
  ])('after %s the run file is still not in the page, and nothing of it is kept in storage', async (_name, answer) => {
    // Every write is seen, however late it lands or if it is taken back.
    const writes = jest.spyOn(Storage.prototype, 'setItem');
    postAnswer = answer;
    mount();
    await fillAll();
    fireEvent.click(makeButton());
    await screen.findByText(/^It is not known whether the draft was made/);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 100)); });
    const written = JSON.stringify(writes.mock.calls);
    writes.mockRestore();
    expect(written).not.toContain('RUN-FILE-CONTENT');
    expect(document.body.innerHTML).not.toContain('RUN-FILE-CONTENT');
    for (const store of [window.sessionStorage, window.localStorage]) {
      for (let i = 0; i < store.length; i += 1) expect(String(store.getItem(store.key(i)!))).not.toContain('RUN-FILE-CONTENT');
    }
    expect(document.cookie).not.toContain('RUN-FILE-CONTENT');
  });

  test('a refusal with no words names the status', async () => {
    postAnswer = () => reply({}, 409);
    const { onMake } = mount();
    await fillAll();
    fireEvent.click(makeButton());
    expect(await screen.findByText('The server answered 409.')).toBeTruthy();
    expect(onMake.mock.calls).toEqual([['vid-1', 'sending'], ['vid-1', 'conflict']]);
  });

  test.each([
    ['a fault', () => reply({ error: 'Internal server error' }, 500)],
    ['a 503', () => reply({ error: 'The database is not available.' }, 503)],
    ['no answer', () => Promise.reject(new Error('offline'))],
  ])('after %s it is not known whether a draft was made: the page holds the video and reads again', async (_name, answer) => {
    postAnswer = answer;
    const { onMake } = mount();
    await fillAll();
    fireEvent.click(makeButton());
    expect(await screen.findByText("It is not known whether the draft was made, so that video's Film Study notes are not shown here until this page is opened again.")).toBeTruthy();
    expect(onMake.mock.calls).toEqual([['vid-1', 'sending'], ['vid-1', 'not_known']]);
    expect(makeButton().disabled).toBe(false);
  });

  test('a good make whose answer has no count still says it was made', async () => {
    postAnswer = () => reply({ ok: true }, 201);
    const { onMake } = mount();
    await fillAll();
    fireEvent.click(makeButton());
    expect(await screen.findByText('The draft was made.')).toBeTruthy();
    expect(onMake.mock.calls).toEqual([['vid-1', 'sending'], ['vid-1', 'made']]);
  });

  test('a run file that cannot be read sends nothing and holds nothing', async () => {
    const read = jest.spyOn(FileReader.prototype, 'readAsText').mockImplementation(function (this: FileReader) {
      setTimeout(() => this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>), 0);
    });
    const { onMake } = mount();
    await fillAll();
    fireEvent.click(makeButton());
    expect(await screen.findByText('The run file could not be read, so nothing was sent.')).toBeTruthy();
    expect(posts).toHaveLength(0);
    expect(onMake.mock.calls).toEqual([]);
    read.mockRestore();
  });

  test('names that could not be read say so, offer no behaviour, and can be read again', async () => {
    keysAnswer = () => reply({ error: 'Internal server error' }, 500);
    mount();
    expect(await screen.findByText('The behaviour names could not be read.')).toBeTruthy();
    expect(screen.queryByLabelText('Behaviour')).toBeNull();
    keysAnswer = () => reply({ ok: true, keys: [{ behaviour_key: 'bk_jab', label: 'Jab return', status: 'active' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Read the behaviour names again' }));
    expect(await screen.findByRole('option', { name: 'Jab return' })).toBeTruthy();
    expect(keyReads).toBe(2);
    expect(screen.queryByText('The behaviour names could not be read.')).toBeNull();
  });
});

describe('floors', () => {
  test('every button is the tap floor, every box the kiosk input, every line and label the body size', async () => {
    keysAnswer = () => reply({ error: 'Internal server error' }, 500);
    postAnswer = () => reply({ ok: false, error: 'Pose drafts are not open here.' }, 403);
    mount([video('vid-held', { status: 'uploaded' })]);
    await screen.findByText('The behaviour names could not be read.');
    chooseFile();
    fireEvent.change(box('Athlete'), { target: { value: 'ath-1' } });
    for (const each of screen.getAllByRole('button')) expect(each.className).toContain('btn--tap');
    for (const each of document.querySelectorAll('p')) expect(each.className).toContain('t-body');
    for (const each of document.querySelectorAll('label')) expect(each.className).toContain('t-label');
    // .input and .select alone are 46px high; .input--kiosk is the design system's floor for a box.
    const boxes = document.querySelectorAll('select, input');
    expect(boxes.length).toBe(5);
    for (const each of boxes) expect(each.className.split(' ')).toContain('input--kiosk');
    expect(screen.getByRole('heading', { name: 'Make a pose draft' }).className).toBe('t-eyebrow');
    expect(document.querySelectorAll('p').length).toBeGreaterThanOrEqual(2);
  });

  test('with the names read, the Behaviour box and the answer line are on the floors too', async () => {
    mount();
    await fillAll();
    expect(box('Behaviour').className.split(' ')).toContain('input--kiosk');
    fireEvent.click(makeButton());
    const line = await screen.findByText('The draft was made, with 12 chances.');
    expect(line.tagName).toBe('P');
    expect(line.className).toContain('t-body');
  });
});
