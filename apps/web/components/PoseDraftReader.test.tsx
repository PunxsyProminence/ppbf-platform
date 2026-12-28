/**
 * @jest-environment jsdom
 */

// ALGO-POSE-SLICE-5, 5-A2: the pose-draft reader. Blind while open (by state, whatever an answer carries), one PATCH
// per press for the chance shown, a skip sends nothing, the end names what this coach has not answered, close always
// sends a boolean, and every change asks the page to read the list again. The held notes are tested on the page.

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import PoseDraftReader, { type PoseDraftList } from './PoseDraftReader';

type Answer = Response | Promise<Response>;
const reply = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
function later() {
  let answer!: (response: Response) => void;
  const promise = new Promise<Response>((resolve) => { answer = resolve; });
  return { promise, answer };
}

const row = (draftId: string, overrides: Record<string, unknown> = {}) => ({
  draftId, athleteId: 'ath-1', behaviourKey: 'bk_jab', filmedOn: '2026-07-30', state: 'open' as const, mayTap: true, canTapNow: true, ...overrides,
});
const chances = (n: number, mine: Array<string | null> = [], extra: Record<string, unknown> = {}) => Array.from({ length: n }, (_, i) => ({
  chance: i + 1, startMs: 1500 + i * 1000, middleMs: 2000 + i * 1000, endMs: 2500 + i * 1000, mine: mine[i] ?? null, taps: null, reading: null, ...extra,
}));
const view = (draftId: string, overrides: Record<string, unknown> = {}) => ({
  ...row(draftId), videoSessionId: `vid-${draftId}`, taskContextKey: 'film_study', taskConstraint: 'controlled', chances: chances(3), ...overrides,
});

let calls: Array<{ url: string; init?: RequestInit }>;
let draftRead: Record<string, () => Answer>;
let patchAnswer: (body: Record<string, unknown>) => Answer;
let keysAnswer: () => Answer;
let videoAnswer: (url: string) => Answer;
let play: jest.SpyInstance;
let pause: jest.SpyInstance;

beforeEach(() => {
  calls = [];
  draftRead = { d1: () => reply({ ok: true, draft: view('d1') }) };
  patchAnswer = (body) => reply({ ok: true, tap: { chance: body.chance, polarity: body.polarity } });
  keysAnswer = () => reply({ ok: true, keys: [{ behaviour_key: 'bk_jab', label: 'Jab return' }] });
  videoAnswer = () => reply({ stream_url: 'https://blob.example/clip.mp4', title: 'Clip' });
  global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith('/api/pilot/coach/behaviour-keys')) return Promise.resolve(keysAnswer());
    if (url.includes('/api/pilot/video/')) return Promise.resolve(videoAnswer(url));
    const id = decodeURIComponent(url.split('/behaviour-drafts/')[1] ?? '');
    if (init?.method === 'PATCH') return Promise.resolve(patchAnswer(JSON.parse(String(init.body)) as Record<string, unknown>));
    return Promise.resolve(draftRead[id]?.() ?? reply({ ok: false, error: 'That draft is not in this gym.' }, 400));
  }) as unknown as typeof fetch;
  play = jest.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
  pause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
});
afterEach(() => { play.mockRestore(); pause.mockRestore(); });

const roster: Record<string, string> = { 'ath-1': 'Test Athlete One' };
function mount(list: Exclude<PoseDraftList, { kind: 'not_here' }> = { kind: 'list', drafts: [row('d1')] }) {
  const onChanged = jest.fn();
  const athleteName = jest.fn((id: string) => roster[id] ?? null);
  const clipRefusal = jest.fn(async () => 'This video is being checked.');
  render(<PoseDraftReader list={list} athleteName={athleteName} onChanged={onChanged} clipRefusal={clipRefusal} />);
  return { onChanged, athleteName, clipRefusal };
}
const urls = () => calls.map((call) => call.url);
const patches = () => calls.filter((call) => call.init?.method === 'PATCH').map((call) => JSON.parse(String(call.init!.body)) as Record<string, unknown>);
const draftReads = (id: string) => calls.filter((call) => !call.init?.method && call.url.endsWith(`/behaviour-drafts/${id}`)).length;
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const noButton = (name: string | RegExp) => expect(screen.queryByRole('button', { name })).toBeNull();
const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
async function openAndLoad(index = 0) {
  fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[index]!);
  await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
  fireEvent.loadedMetadata(document.querySelector('video')!);
  await screen.findByRole('button', { name: /Shown/ });
}

describe('the list', () => {
  test('a row names the athlete, the behaviour, the day filmed as its own calendar day, and the state', async () => {
    mount();
    expect(await screen.findByText('Test Athlete One · Jab return · filmed July 30, 2026 · open')).toBeTruthy();
  });

  test('none, refused and unreadable each say so; only unreadable offers Read pose drafts again', async () => {
    const { unmount } = render(<PoseDraftReader list={{ kind: 'list', drafts: [] }} athleteName={() => null} onChanged={jest.fn()} clipRefusal={jest.fn()} />);
    expect(screen.getByText('No pose drafts for athletes you can see.')).toBeTruthy();
    unmount();
    const refused = render(<PoseDraftReader list={{ kind: 'refused', words: 'Only staff of this gym can use a draft.' }} athleteName={() => null} onChanged={jest.fn()} clipRefusal={jest.fn()} />);
    expect(screen.getByText('Only staff of this gym can use a draft.')).toBeTruthy();
    noButton('Read pose drafts again');
    refused.unmount();
    const { onChanged } = mount({ kind: 'unreadable' });
    expect(screen.getByText('Pose drafts could not be read.')).toBeTruthy();
    fireEvent.click(button('Read pose drafts again'));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  test('a row out of reach offers Close only: no draft read, no playback, nothing from the roster', async () => {
    const { athleteName } = mount({ kind: 'list', drafts: [row('d9', { athleteId: null, mayTap: false, canTapNow: false })] });
    expect(await screen.findByText(/^An athlete you cannot see · Jab return/)).toBeTruthy();
    noButton('Open');
    fireEvent.click(button('Close this draft'));
    fireEvent.click(button('Close it'));
    await settle();
    expect(patches()).toEqual([{ action: 'close', evenIfOneReader: false }]);
    expect(draftReads('d9')).toBe(0);
    expect(urls().some((url) => url.includes('/api/pilot/video/'))).toBe(false);
    expect(athleteName).not.toHaveBeenCalled();
  });

  test('a roster that has no name shows a fallback, never a raw id', async () => {
    mount({ kind: 'list', drafts: [row('d1', { athleteId: 'ath-unknown' })] });
    expect(await screen.findByText(/^An athlete whose name could not be read · /)).toBeTruthy();
    expect(screen.queryByText(/ath-unknown/)).toBeNull();
  });

  test('the names failing: no answer buttons, a retry, and Close stays', async () => {
    keysAnswer = () => reply({ error: 'Internal server error' }, 500);
    mount();
    await screen.findByText('The behaviour name could not be read.');
    fireEvent.click(button('Open'));
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    fireEvent.loadedMetadata(document.querySelector('video')!);
    await settle();
    noButton(/Shown/);
    expect(button('Close this draft')).toBeTruthy();
    keysAnswer = () => reply({ ok: true, keys: [{ behaviour_key: 'bk_jab', label: 'Jab return' }] });
    fireEvent.click(button('Read the names again'));
    expect(await screen.findByRole('button', { name: 'Shown' })).toBeTruthy();
  });
});

describe('opening a draft', () => {
  test('opening asks the page for the list again, reads the draft, then the clip', async () => {
    const { onChanged } = mount();
    await openAndLoad();
    expect(onChanged).toHaveBeenCalledTimes(1);
    const order = urls().filter((url) => url.includes('/behaviour-drafts/d1') || url.includes('/api/pilot/video/'));
    expect(order).toEqual(['/api/pilot/coach/behaviour-drafts/d1', '/api/pilot/video/vid-d1']);
    expect(screen.getByText('Chance 1 of 3')).toBeTruthy();
  });

  test('a refused draft read shows the route\'s words and the panel stays closed', async () => {
    draftRead.d1 = () => reply({ ok: false, error: 'You do not have access to this athlete.' }, 403);
    mount();
    fireEvent.click(button('Open'));
    expect(await screen.findByText('You do not have access to this athlete.')).toBeTruthy();
    noButton('Close this draft');
    expect(document.querySelector('video')).toBeNull();
  });

  test('switching drafts while a read is out drops the first answer', async () => {
    const slow = later();
    draftRead.d1 = () => slow.promise;
    draftRead.d2 = () => reply({ ok: true, draft: view('d2', { chances: chances(5) }) });
    mount({ kind: 'list', drafts: [row('d1'), row('d2')] });
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[1]!);
    await screen.findByText('Chance 1 of 5');
    await act(async () => { slow.answer(reply({ ok: true, draft: view('d1') })); });
    await settle();
    expect(screen.getByText('Chance 1 of 5')).toBeTruthy();
    expect(urls().filter((url) => url.includes('/api/pilot/video/'))).toEqual(['/api/pilot/video/vid-d2']);
  });

  test('it starts at the first chance not answered, and a fully answered draft at chance 1 with the coach\'s own answer', async () => {
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { chances: chances(3, ['occurrence', null, null]) }) });
    draftRead.d2 = () => reply({ ok: true, draft: view('d2', { chances: chances(2, ['counterexample', 'occurrence']) }) });
    mount({ kind: 'list', drafts: [row('d1'), row('d2')] });
    await openAndLoad(0);
    expect(screen.getByText('Chance 2 of 3')).toBeTruthy();
    await openAndLoad(1);
    expect(screen.getByText('Chance 1 of 2')).toBeTruthy();
    expect(screen.getByText('Your answer: Not shown')).toBeTruthy();
  });
});

describe('the clip', () => {
  test('Play seeks to the start in seconds and pauses at the end; Pause at the middle seeks there and pauses', async () => {
    mount();
    await openAndLoad();
    const video = document.querySelector('video')!;
    fireEvent.click(button('Play this chance'));
    expect(video.currentTime).toBe(1.5);
    expect(play).toHaveBeenCalledTimes(1);
    video.currentTime = 2.4;
    fireEvent.timeUpdate(video);
    expect(pause).not.toHaveBeenCalled();
    video.currentTime = 2.5;
    fireEvent.timeUpdate(video);
    expect(pause).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Pause at the middle'));
    expect(video.currentTime).toBe(2);
    expect(pause).toHaveBeenCalledTimes(2);
  });

  test('no answer buttons before the clip loads', async () => {
    mount();
    fireEvent.click(button('Open'));
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    await settle();
    noButton(/Shown/);
    noButton('Play this chance');
  });

  test('a draft with no video makes no playback call, and a closed one still compares', async () => {
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { state: 'closed', mayTap: false, canTapNow: false, videoSessionId: null, chances: chances(1, ['occurrence'], { taps: { shown: 2, notShown: 1 }, reading: 'shown' }) }) });
    mount({ kind: 'list', drafts: [row('d1', { state: 'closed', mayTap: false, canTapNow: false })] });
    fireEvent.click(button('Open'));
    expect(await screen.findByText('Chance 1: you, Shown · coaches, 2 shown, 1 not shown · model, Shown')).toBeTruthy();
    expect(screen.getByText(/video is no longer on file/)).toBeTruthy();
    expect(urls().some((url) => url.includes('/api/pilot/video/'))).toBe(false);
  });

  test('a refused playback read shows the page\'s words, no answer buttons, and Close stays', async () => {
    videoAnswer = () => reply({ error: 'held' }, 409);
    const { clipRefusal } = mount();
    fireEvent.click(button('Open'));
    expect(await screen.findByText('This video is being checked.')).toBeTruthy();
    expect(clipRefusal).toHaveBeenCalledTimes(1);
    noButton(/Shown/);
    expect(button('Close this draft')).toBeTruthy();
  });

  test('a clip that will not play takes the answer buttons away, and Load the clip again reads a new link', async () => {
    mount();
    await openAndLoad();
    fireEvent.error(document.querySelector('video')!);
    expect(await screen.findByText('The clip could not be played.')).toBeTruthy();
    noButton(/Shown/);
    fireEvent.click(button('Load the clip again'));
    await settle();
    expect(urls().filter((url) => url.includes('/api/pilot/video/'))).toHaveLength(2);
  });
});

describe('answering', () => {
  test('a tap sends exactly the chance shown and its polarity; a double press sends one; the buttons are held meanwhile', async () => {
    const held = later();
    patchAnswer = () => held.promise;
    mount();
    await openAndLoad();
    // Both presses before React draws again, as a quick double tap can land.
    await act(async () => { fireEvent.click(button('Shown')); fireEvent.click(button('Shown')); });
    fireEvent.click(button(/Not shown/));
    expect(patches()).toEqual([{ action: 'tap', chance: 1, polarity: 'occurrence' }]);
    for (const name of ['Shown', /Not shown/, /Skip this chance/]) expect((button(name) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { held.answer(reply({ ok: true, tap: { chance: 1, polarity: 'occurrence' } })); });
    expect(await screen.findByText('Chance 2 of 3')).toBeTruthy();
  });

  test('Skip sends nothing; Back, then a tap, revises that chance', async () => {
    mount();
    await openAndLoad();
    fireEvent.click(button(/Skip this chance/));
    expect(screen.getByText('Chance 2 of 3')).toBeTruthy();
    expect(patches()).toEqual([]);
    fireEvent.click(button(/Not shown/));
    await screen.findByText('Chance 3 of 3');
    fireEvent.click(button(/Back/));
    fireEvent.click(button('Shown'));
    await settle();
    expect(patches()).toEqual([{ action: 'tap', chance: 2, polarity: 'counterexample' }, { action: 'tap', chance: 2, polarity: 'occurrence' }]);
  });

  test.each([
    ['a skip of a middle chance', [false, true, false]],
    ['a skip of the last chance', [false, false, true]],
  ])('%s: the end names the chance with no answer and offers it, and never says every chance is answered', async (_name, skips) => {
    mount();
    await openAndLoad();
    for (const skip of skips) {
      fireEvent.click(button(skip ? /Skip this chance/ : 'Shown'));
      await settle();
    }
    const missing = skips.indexOf(true) + 1;
    expect(screen.getByText(`No answer from you yet for chance ${missing}.`)).toBeTruthy();
    expect(screen.queryByText('You have answered every chance.')).toBeNull();
    fireEvent.click(button(`Go to chance ${missing}`));
    expect(screen.getByText(`Chance ${missing} of 3`)).toBeTruthy();
  });

  test('answers to every chance: the panel says so', async () => {
    mount();
    await openAndLoad();
    for (let i = 0; i < 3; i += 1) {
      fireEvent.click(button('Shown'));
      await settle();
    }
    expect(screen.getByText('You have answered every chance.')).toBeTruthy();
  });

  test.each([
    [403, 'You made a draft of this clip, so you cannot tap it: your reading would not be blind.'],
    [409, 'Whoever made a draft of this clip is no longer on file, so it takes no more taps. It can still be closed.'],
    [400, 'This draft is closed.'],
  ])('a %s refusal shows its words, asks for the list again and reads the draft again', async (status, words) => {
    patchAnswer = () => reply({ ok: false, error: words }, status);
    const { onChanged } = mount();
    await openAndLoad();
    fireEvent.click(button('Shown'));
    expect(await screen.findByText(words)).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(2);
    expect(draftReads('d1')).toBe(2);
  });

  test('a tap that stops the draft shows the words, and the re-read shows it stopped with no model column', async () => {
    const words = 'This video may no longer be used, so its draft is now closed. Taps already made are kept.';
    patchAnswer = () => reply({ ok: false, error: words, code: 'POSE_DRAFT_STOPPED' }, 409);
    mount();
    await openAndLoad();
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { state: 'stopped', mayTap: false, canTapNow: false, chances: chances(1, [null], { taps: { shown: 0, notShown: 1 }, reading: 'shown' }) }) });
    fireEvent.click(button('Shown'));
    expect(await screen.findByText(words)).toBeTruthy();
    expect(await screen.findByText(/This draft stopped/)).toBeTruthy();
    expect(screen.getByText('Chance 1: you, no answer · coaches, 0 shown, 1 not shown')).toBeTruthy();
    expect(screen.queryByText(/model,/)).toBeNull();
  });

  test('a tap whose answer is lost says so, reads the draft again, and stays on that chance', async () => {
    patchAnswer = () => Promise.reject(new TypeError('network'));
    mount();
    await openAndLoad();
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { chances: chances(3, ['occurrence']) }) });
    fireEvent.click(button('Shown'));
    expect(await screen.findByText(/It is not known whether that tap was saved/)).toBeTruthy();
    expect(await screen.findByText('Your answer: Shown')).toBeTruthy();
    expect(screen.getByText('Chance 1 of 3')).toBeTruthy();
  });
});

describe('closing', () => {
  test('it asks first, always sends a boolean, and true only after Close anyway', async () => {
    const question = 'No chance in this draft has been read by two coaches. Once it is closed, none can be. Close it anyway?';
    patchAnswer = (body) => (body.evenIfOneReader === true ? reply({ ok: true, closed: true, stopped: false }) : reply({ ok: false, error: question, code: 'POSE_DRAFT_ONE_READER' }, 409));
    const { onChanged } = mount();
    await openAndLoad();
    fireEvent.click(button('Close this draft'));
    expect(screen.getByText('Closing ends this draft for every coach, and no one can tap it again.')).toBeTruthy();
    expect(patches()).toEqual([]);
    await act(async () => { fireEvent.click(button('Close it')); fireEvent.click(button('Close it')); });
    expect(await screen.findByText(question)).toBeTruthy();
    expect(button('Keep it open')).toBeTruthy();
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { state: 'closed', mayTap: false, canTapNow: false, chances: chances(1, ['counterexample'], { taps: { shown: 1, notShown: 1 }, reading: 'shown' }) }) });
    fireEvent.click(button('Close anyway'));
    expect(await screen.findByText('Chance 1: you, Not shown · coaches, 1 shown, 1 not shown · model, Shown · differs')).toBeTruthy();
    expect(patches()).toEqual([{ action: 'close', evenIfOneReader: false }, { action: 'close', evenIfOneReader: true }]);
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  test('another refusal shows its words; Keep it open sends nothing', async () => {
    patchAnswer = () => reply({ ok: false, error: 'That draft was withdrawn.' }, 409);
    mount();
    await openAndLoad();
    fireEvent.click(button('Close this draft'));
    fireEvent.click(button('Keep it open'));
    expect(patches()).toEqual([]);
    fireEvent.click(button('Close this draft'));
    fireEvent.click(button('Close it'));
    expect(await screen.findByText('That draft was withdrawn.')).toBeTruthy();
  });
});

describe('blind on screen', () => {
  test('an open draft whose answer wrongly carries taps and readings draws neither', async () => {
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { chances: chances(3, ['occurrence'], { taps: { shown: 4, notShown: 0 }, reading: 'not_shown' }) }) });
    mount();
    await openAndLoad();
    fireEvent.click(button(/Back/));
    expect(screen.getByText('Your answer: Shown')).toBeTruthy();
    expect(screen.queryByText(/coaches,|model,|differs|Could not tell/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/\b4 shown\b|not_shown/);
  });

  test('every control takes the tap floor, and the section opts into the type floor', async () => {
    mount();
    await openAndLoad();
    fireEvent.click(button('Close this draft'));
    for (const each of screen.getAllByRole('button')) expect(each.className).toContain('btn--tap');
    expect(document.querySelector('section')?.getAttribute('data-surface')).toBe('kiosk');
  });
});
