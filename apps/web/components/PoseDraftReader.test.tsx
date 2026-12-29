/**
 * @jest-environment jsdom
 */

// ALGO-POSE-SLICE-5, 5-A2: the pose-draft reader. Blind while open (by state, whatever an answer carries), one PATCH
// per press for the chance shown, a skip sends nothing, the end names what this coach has not answered, close always
// sends a boolean, and every change asks the page to read the list again. The held notes are tested on the page.

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';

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
// A Close or Withdraw is answered once its confirm button goes: the code acts on the answer before it clears it.
const answered = (confirm: 'Close it' | 'Withdraw it') => waitFor(() => noButton(confirm));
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
    expect(await screen.findByText('Chance 1: you, Shown · coaches, 2 shown, 1 not shown · AI draft, Shown')).toBeTruthy();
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
    // A refusal is not a fault: loading it again would only be refused again (5-A2 review).
    noButton('Load the clip again');
    expect(button('Close this draft')).toBeTruthy();
  });

  test('a playback read that fails, not refused, offers Load the clip again', async () => {
    videoAnswer = () => reply({ error: 'Internal server error' }, 500);
    mount();
    fireEvent.click(button('Open'));
    expect(await screen.findByText('This video is being checked.')).toBeTruthy();
    videoAnswer = () => reply({ stream_url: 'https://blob.example/clip.mp4', title: 'Clip' });
    fireEvent.click(button('Load the clip again'));
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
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
    // Only a 2xx moves on: the re-read keeps the chance the refusal was for. A 403 refuses access, so it takes the clip
    // and with it the taps (R3149-C03); the others leave both.
    if (status === 403) {
      await settle();
      expect(document.querySelector('video')).toBeNull();
      noButton('Shown');
    } else {
      await waitFor(() => expect((button('Shown') as HTMLButtonElement).disabled).toBe(false));
    }
    expect(screen.getByText('Chance 1 of 3')).toBeTruthy();
  });

  test('R3149-C03 a stopped draft draws no video: opened stopped, it makes no playback call', async () => {
    const stopped = { state: 'stopped', mayTap: false, canTapNow: false };
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { ...stopped, chances: chances(1, ['occurrence'], { taps: { shown: 1, notShown: 0 }, reading: 'shown' }) }) });
    mount({ kind: 'list', drafts: [row('d1', stopped)] });
    fireEvent.click(button('Open'));
    expect(await screen.findByText(/This draft stopped/)).toBeTruthy();
    await settle();
    expect(document.querySelector('video')).toBeNull();
    expect(urls().some((url) => url.includes('/api/pilot/video/'))).toBe(false);
  });

  test('R3149-C03 a tap answered POSE_DRAFT_STOPPED takes the video away at once, before the re-read lands', async () => {
    patchAnswer = () => reply({ ok: false, error: 'This video may no longer be used, so its draft is now closed. Taps already made are kept.', code: 'POSE_DRAFT_STOPPED' }, 409);
    mount();
    await openAndLoad();
    const reread = later();
    draftRead.d1 = () => reread.promise;
    fireEvent.click(button('Shown'));
    await screen.findByText(/This video may no longer be used/);
    expect(document.querySelector('video')).toBeNull();
    await act(async () => { reread.answer(reply({ ok: true, draft: view('d1', { state: 'stopped', mayTap: false, canTapNow: false, chances: chances(1) }) })); });
    await screen.findByText(/This draft stopped/);
    expect(document.querySelector('video')).toBeNull();
  });

  test.each([
    ['a 403', 403, { error: 'Pose drafts are not open here.' }],
    // Not the gone draft's words, which bar the clip under any status (R3149-C03a): this row pins the 404 itself.
    ['a 404', 404, { error: 'That athlete is no longer on file.' }],
    ['a 401', 401, { error: 'Sign in again.' }],
    ['a consent refusal', 409, { error: 'Consent no longer covers this video.', code: 'SHADOW_FILM_CONSENT_WITHDRAWN' }],
    ['a lost clip (S-05)', 400, { error: 'That is not a Film Study video of this athlete.', code: 'POSE_DRAFT_CLIP_LOST' }],
  ])('R3149-C03 a tap refused with %s takes the video away, and the re-read does not bring it back', async (_name, status, body) => {
    patchAnswer = () => reply({ ok: false, ...body }, status);
    mount();
    await openAndLoad();
    fireEvent.click(button('Shown'));
    await screen.findByText(body.error);
    await settle();
    expect(draftReads('d1')).toBe(2);
    expect(document.querySelector('video')).toBeNull();
  });

  test('R3149-C03 a re-read that finds the draft stopped takes the video, whatever the tap was refused for', async () => {
    patchAnswer = () => reply({ ok: false, error: 'Whoever made a draft of this clip is no longer on file, so it takes no more taps. It can still be closed.' }, 409);
    mount();
    await openAndLoad();
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { state: 'stopped', mayTap: false, canTapNow: false, chances: chances(1) }) });
    fireEvent.click(button('Shown'));
    await screen.findByText(/This draft stopped/);
    expect(document.querySelector('video')).toBeNull();
  });

  test('R3149-C03 a control, passes unchanged: a tap refused for a reason that can be put right keeps the video', async () => {
    patchAnswer = () => reply({ ok: false, error: 'Someone has just changed who is in that video. Try again.', code: 'POSE_DRAFT_CLIP_MOVED' }, 409);
    mount();
    await openAndLoad();
    fireEvent.click(button('Shown'));
    await screen.findByText('Someone has just changed who is in that video. Try again.');
    await settle();
    expect(document.querySelector('video')).not.toBeNull();
  });

  test('R3149-C03 a re-read that is refused takes the panel and its video away (passes unchanged: the panel closes on a refused read)', async () => {
    // A refusal the tap check leaves alone, so only the refused re-read can take the video.
    patchAnswer = () => reply({ ok: false, error: 'Whoever made a draft of this clip is no longer on file, so it takes no more taps. It can still be closed.' }, 409);
    mount();
    await openAndLoad();
    draftRead.d1 = () => reply({ ok: false, error: 'That draft is not in this gym.' }, 404);
    fireEvent.click(button('Shown'));
    await screen.findByText('That draft is not in this gym.');
    expect(document.querySelector('video')).toBeNull();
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
    expect(screen.queryByText(/· AI draft, /)).toBeNull();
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
    expect(within(screen.getByRole('group', { name: 'Close this draft' })).getByText('Test Athlete One · Jab return · filmed July 30, 2026')).toBeTruthy();
    expect(patches()).toEqual([]);
    await act(async () => { fireEvent.click(button('Close it')); fireEvent.click(button('Close it')); });
    expect(await screen.findByText(question)).toBeTruthy();
    expect(button('Keep it open')).toBeTruthy();
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { state: 'closed', mayTap: false, canTapNow: false, chances: chances(1, ['counterexample'], { taps: { shown: 1, notShown: 1 }, reading: 'shown' }) }) });
    fireEvent.click(button('Close anyway'));
    expect(await screen.findByText('Chance 1: you, Not shown · coaches, 1 shown, 1 not shown · AI draft, Shown · differs')).toBeTruthy();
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
  // By state, never by mayTap (R3140-06): the maker's view of an open draft is as blind as any coach's. The answer
  // carries a reading and counts that appear nowhere else on screen, so any format of either is caught (5-A2 review).
  test.each([
    ['a coach who may tap', { mayTap: true, canTapNow: true }],
    ['the maker, who may not', { mayTap: false, canTapNow: false }],
  ])('an open draft whose answer wrongly carries taps and readings draws neither, for %s', async (_name, gate) => {
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { ...gate, chances: chances(3, ['occurrence'], { taps: { shown: 7, notShown: 9 }, reading: 'cannot_tell' }) }) });
    mount({ kind: 'list', drafts: [row('d1', gate)] });
    fireEvent.click(button('Open'));
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    fireEvent.loadedMetadata(document.querySelector('video')!);
    const blind = () => {
      const text = document.body.textContent ?? '';
      expect(text).not.toMatch(/model|could not tell|cannot_tell|differs|coaches/i);
      expect(text).not.toMatch(/[79]/);
    };
    await screen.findByText('Chance 2 of 3');
    blind();
    fireEvent.click(button(/Back/));
    expect(screen.getByText('Your answer: Shown')).toBeTruthy();
    blind();
    for (let i = 0; i < 3; i += 1) fireEvent.click(button(/Skip this chance/));
    expect(screen.getByText(/No answer from you yet/)).toBeTruthy();
    blind();
  });

  test('every control takes the tap floor in every state, the answers twice it, and all text is t-body', async () => {
    const question = 'No chance in this draft has been read by two coaches. Once it is closed, none can be. Close it anyway?';
    patchAnswer = () => reply({ ok: false, error: question, code: 'POSE_DRAFT_ONE_READER' }, 409);
    keysAnswer = () => reply({ error: 'Internal server error' }, 500);
    const floors = () => {
      for (const each of screen.getAllByRole('button')) expect(each.className).toContain('btn--tap');
      for (const each of document.querySelectorAll('section p')) expect(each.className).toContain('t-body');
    };
    mount({ kind: 'list', drafts: [row('d1'), row('d9', { athleteId: null, mayTap: false, canTapNow: false })] });
    await screen.findByRole('button', { name: 'Read the names again' });
    floors();
    keysAnswer = () => reply({ ok: true, keys: [{ behaviour_key: 'bk_jab', label: 'Jab return' }] });
    fireEvent.click(button('Read the names again'));
    await openAndLoad();
    for (const name of ['Shown', /Not shown/]) expect((button(name) as HTMLElement).style.minHeight).toBe('calc(var(--tap) * 2)');
    floors();
    fireEvent.error(document.querySelector('video')!);
    await screen.findByRole('button', { name: 'Load the clip again' });
    floors();
    for (let i = 0; i < 3; i += 1) fireEvent.click(button(/Skip this chance/));
    await screen.findByRole('button', { name: 'Go to chance 1' });
    floors();
    fireEvent.click(screen.getAllByRole('button', { name: 'Close this draft' })[1]!);
    fireEvent.click(button('Close it'));
    await screen.findByRole('button', { name: 'Close anyway' });
    floors();
    expect(document.querySelector('section')?.getAttribute('data-surface')).toBe('kiosk');
  });
});

// THE 5-A2 REVIEWS' CASES (two fresh-context reviews at 24400070): each pins a hold, a guard or a state the plan names.
describe('the reviews\' cases', () => {
  test('a names read that lacks the draft\'s behaviour: no answer buttons, the line, and a retry that reads the names again', async () => {
    keysAnswer = () => reply({ ok: true, keys: [{ behaviour_key: 'bk_other', label: 'Guard up' }] });
    mount();
    expect(await screen.findByText('The behaviour name could not be read.')).toBeTruthy();
    expect(screen.getByText(/ · a behaviour whose name could not be read · /)).toBeTruthy();
    fireEvent.click(button('Open'));
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    fireEvent.loadedMetadata(document.querySelector('video')!);
    await settle();
    noButton(/Shown/);
    expect(button('Close this draft')).toBeTruthy();
    keysAnswer = () => reply({ ok: true, keys: [{ behaviour_key: 'bk_jab', label: 'Jab return' }] });
    fireEvent.click(button('Read the names again'));
    expect(await screen.findByRole('button', { name: 'Shown' })).toBeTruthy();
    expect(screen.queryByText('The behaviour name could not be read.')).toBeNull();
  });

  test.each([
    [{ mayTap: false, canTapNow: false }, 'This draft takes no taps from you.'],
    [{ mayTap: false, canTapNow: true }, 'This draft takes no taps from you.'],
    [{ mayTap: true, canTapNow: false }, 'The clip or a consent does not pass a check just now. That can be put right.'],
  ])('an open draft that takes no tap from this coach now: no answer buttons, and the line says why (%o)', async (gate, line) => {
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', gate) });
    mount({ kind: 'list', drafts: [row('d1', gate)] });
    fireEvent.click(button('Open'));
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    fireEvent.loadedMetadata(document.querySelector('video')!);
    expect(await screen.findByText(line)).toBeTruthy();
    expect(button('Play this chance')).toBeTruthy();
    noButton(/Shown/);
  });

  test('switching drafts while a playback link is out drops the first link', async () => {
    const slow = later();
    draftRead.d2 = () => reply({ ok: true, draft: view('d2', { chances: chances(5) }) });
    videoAnswer = (url) => (url.endsWith('/vid-d1') ? slow.promise : reply({ stream_url: 'https://blob.example/d2.mp4', title: 'Clip' }));
    mount({ kind: 'list', drafts: [row('d1'), row('d2')] });
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[0]!);
    await waitFor(() => expect(urls()).toContain('/api/pilot/video/vid-d1'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[1]!);
    await waitFor(() => expect(document.querySelector('video')?.getAttribute('src')).toBe('https://blob.example/d2.mp4'));
    await act(async () => { slow.answer(reply({ stream_url: 'https://blob.example/d1.mp4', title: 'Clip' })); });
    await settle();
    expect(document.querySelector('video')?.getAttribute('src')).toBe('https://blob.example/d2.mp4');
    expect(screen.getByText('Chance 1 of 5')).toBeTruthy();
  });

  test.each(['tap', 'close'] as const)('Open is held while a %s is out, even pressed in the same frame', async (kind) => {
    const held = later();
    patchAnswer = () => held.promise;
    draftRead.d2 = () => reply({ ok: true, draft: view('d2', { chances: chances(5) }) });
    mount({ kind: 'list', drafts: [row('d1'), row('d2')] });
    await openAndLoad(0);
    if (kind === 'close') fireEvent.click(button('Close this draft'));
    const send = kind === 'tap' ? button('Shown') : button('Close it');
    await act(async () => { fireEvent.click(send); fireEvent.click(screen.getAllByRole('button', { name: 'Open' })[1]!); });
    expect(draftReads('d2')).toBe(0);
    for (const each of screen.getAllByRole('button', { name: 'Open' })) expect((each as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      held.answer(kind === 'tap' ? reply({ ok: true, tap: { chance: 1, polarity: 'occurrence' } }) : reply({ ok: true, closed: true, stopped: false }));
    });
    await settle();
    expect((screen.getAllByRole('button', { name: 'Open' })[1] as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText('Chance 1 of 5')).toBeNull();
  });

  test.each(['close first', 'tap first'] as const)('a tap and a close pressed in the same frame send only the first (%s)', async (order) => {
    patchAnswer = () => later().promise;
    mount();
    await openAndLoad();
    fireEvent.click(button('Close this draft'));
    await act(async () => {
      if (order === 'close first') { fireEvent.click(button('Close it')); fireEvent.click(button('Shown')); }
      else { fireEvent.click(button('Shown')); fireEvent.click(button('Close it')); }
    });
    expect(patches()).toEqual([order === 'close first' ? { action: 'close', evenIfOneReader: false } : { action: 'tap', chance: 1, polarity: 'occurrence' }]);
  });

  test('every answer and move is held until a refused tap\'s re-read settles, which keeps its chance', async () => {
    const reread = later();
    patchAnswer = () => reply({ ok: false, error: 'This draft is closed.' }, 400);
    mount();
    await openAndLoad();
    fireEvent.click(button(/Skip this chance/));
    draftRead.d1 = () => reread.promise;
    fireEvent.click(button('Shown'));
    await screen.findByText('This draft is closed.');
    for (const name of ['Shown', /Not shown/, /Skip this chance/, /Back/, 'Close this draft', 'Open']) expect((button(name) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { reread.answer(reply({ ok: true, draft: view('d1') })); });
    await waitFor(() => expect((button('Shown') as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByText('Chance 2 of 3')).toBeTruthy();
  });

  test('while a close is out, every control that moves or closes is held', async () => {
    const held = later();
    patchAnswer = () => held.promise;
    mount();
    await openAndLoad();
    for (let i = 0; i < 3; i += 1) fireEvent.click(button(/Skip this chance/));
    fireEvent.click(button('Close this draft'));
    fireEvent.click(button('Close it'));
    for (const name of ['Go to chance 1', /Back/, 'Close this draft', 'Close it', 'Keep it open', 'Open']) expect((button(name) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { held.answer(reply({ ok: true, closed: true, stopped: false })); });
    await settle();
  });

  test('a move pressed in the same frame as the clip loading keeps both', async () => {
    mount();
    fireEvent.click(button('Open'));
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    await act(async () => { fireEvent.loadedMetadata(document.querySelector('video')!); fireEvent.click(button(/Skip this chance/)); });
    expect(screen.getByText('Chance 2 of 3')).toBeTruthy();
    expect(button('Play this chance')).toBeTruthy();
  });

  test('R3149-C05 the comparison says in plain words that it is an AI draft', async () => {
    const closed = { state: 'closed', mayTap: false, canTapNow: false };
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { ...closed, chances: chances(1, ['occurrence'], { taps: { shown: 1, notShown: 0 }, reading: 'not_shown' }) }) });
    mount({ kind: 'list', drafts: [row('d1', closed)] });
    fireEvent.click(button('Open'));
    expect(await screen.findByText('Jab return: each chance of this AI draft, after it closed')).toBeTruthy();
    expect(screen.getByText('Chance 1: you, Shown · coaches, 1 shown, 0 not shown · AI draft, Not shown · differs')).toBeTruthy();
  });

  test('R3149-C05 a stopped draft says the AI draft\'s readings are not shown', async () => {
    const stopped = { state: 'stopped', mayTap: false, canTapNow: false };
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { ...stopped, chances: chances(1, ['occurrence'], { taps: { shown: 1, notShown: 0 } }) }) });
    mount({ kind: 'list', drafts: [row('d1', stopped)] });
    fireEvent.click(button('Open'));
    expect(await screen.findByText('Jab return: each chance of this AI draft, after it closed')).toBeTruthy();
    expect(screen.getByText('This draft stopped: its video may no longer be used. Taps already made count. The AI draft\'s readings are not shown.')).toBeTruthy();
  });

  test.each([
    ['refused', { kind: 'refused', words: 'Only staff of this gym can use a draft.' }],
  ] as const)('R3149-C03 a list read that is %s takes an open panel and its video away', async (_name, refused) => {
    const props = { athleteName: (id: string) => roster[id] ?? null, onChanged: jest.fn(), clipRefusal: jest.fn(async () => '') };
    const { rerender } = render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...props} />);
    await openAndLoad();
    rerender(<PoseDraftReader list={refused} {...props} />);
    expect(document.querySelector('video')).toBeNull();
    noButton(/Shown/);
    // A later list that shows the draft again does not bring the old clip back without an Open.
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...props} />);
    expect(document.querySelector('video')).toBeNull();
  });

  test('the comparison: Could not tell is its own word, and differs needs the coach\'s answer and a Shown or Not shown reading', async () => {
    const base = chances(1)[0]!;
    const closed = { state: 'closed', mayTap: false, canTapNow: false };
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { ...closed, chances: [
      { ...base, chance: 1, mine: 'occurrence', taps: { shown: 1, notShown: 0 }, reading: 'cannot_tell' },
      { ...base, chance: 2, mine: null, taps: { shown: 0, notShown: 1 }, reading: 'shown' },
      { ...base, chance: 3, mine: 'occurrence', taps: { shown: 1, notShown: 0 }, reading: 'shown' },
      { ...base, chance: 4, mine: 'occurrence', taps: { shown: 1, notShown: 0 }, reading: 'not_shown' },
    ] }) });
    mount({ kind: 'list', drafts: [row('d1', closed)] });
    fireEvent.click(button('Open'));
    expect(await screen.findByText('Chance 1: you, Shown · coaches, 1 shown, 0 not shown · AI draft, Could not tell')).toBeTruthy();
    expect(screen.getByText('Chance 2: you, no answer · coaches, 0 shown, 1 not shown · AI draft, Shown')).toBeTruthy();
    expect(screen.getByText('Chance 3: you, Shown · coaches, 1 shown, 0 not shown · AI draft, Shown')).toBeTruthy();
    expect(screen.getByText('Chance 4: you, Shown · coaches, 1 shown, 0 not shown · AI draft, Not shown · differs')).toBeTruthy();
  });

  test.each([
    ['leaves this coach\'s reach', [row('d1', { athleteId: null, mayTap: false, canTapNow: false })]],
    ['leaves the list', [row('d2')]],
  ])('an open panel whose row %s is not drawn, and closing reads nothing back', async (_name, drafts) => {
    const props = { athleteName: (id: string) => roster[id] ?? null, onChanged: jest.fn(), clipRefusal: jest.fn(async () => '') };
    const { rerender } = render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...props} />);
    await openAndLoad();
    rerender(<PoseDraftReader list={{ kind: 'list', drafts }} {...props} />);
    expect(document.querySelector('video')).toBeNull();
    noButton(/Shown/);
    noButton('Play this chance');
    if (drafts[0]!.draftId === 'd1') {
      fireEvent.click(button('Close this draft'));
      fireEvent.click(button('Close it'));
      await answered('Close it');
      await settle();
      expect(patches()).toEqual([{ action: 'close', evenIfOneReader: false }]);
    }
    expect(draftReads('d1')).toBe(1);
    // S-02: the panel and its link are gone, not hidden: the row back in reach draws no clip until an Open asks again.
    const clipCalls = urls().filter((url) => url.includes('/api/pilot/video/')).length;
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...props} />);
    await settle();
    expect(document.querySelector('video')).toBeNull();
    expect(screen.queryByText(/Chance \d of/)).toBeNull();
    expect(urls().filter((url) => url.includes('/api/pilot/video/'))).toHaveLength(clipCalls);
  });

  test('R3149-C03 S-02 a clip link that lands while the row is out of the list is not drawn when the row comes back', async () => {
    const slow = later();
    videoAnswer = () => slow.promise;
    const props = { athleteName: (id: string) => roster[id] ?? null, onChanged: jest.fn(), clipRefusal: jest.fn(async () => '') };
    const { rerender } = render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...props} />);
    fireEvent.click(button('Open'));
    await waitFor(() => expect(urls().some((url) => url.includes('/api/pilot/video/'))).toBe(true));
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d2')] }} {...props} />);
    await act(async () => { slow.answer(reply({ stream_url: 'https://blob.example/clip.mp4', title: 'Clip' })); });
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...props} />);
    await settle();
    expect(document.querySelector('video')).toBeNull();
  });

  test('R3149-C03 S-01 a list that shows the open panel\'s draft stopped takes the clip at once and reads the draft again', async () => {
    const props = { athleteName: (id: string) => roster[id] ?? null, onChanged: jest.fn(), clipRefusal: jest.fn(async () => '') };
    const { rerender } = render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...props} />);
    await openAndLoad();
    const reread = later();
    draftRead.d1 = () => reread.promise;
    const stopped = { state: 'stopped', mayTap: false, canTapNow: false };
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1', stopped)] }} {...props} />);
    expect(document.querySelector('video')).toBeNull();
    noButton(/Shown/);
    await waitFor(() => expect(draftReads('d1')).toBe(2));
    await act(async () => { reread.answer(reply({ ok: true, draft: view('d1', { ...stopped, chances: chances(1, ['occurrence'], { taps: { shown: 1, notShown: 0 } }) }) })); });
    await screen.findByText(/This draft stopped/);
    expect(document.querySelector('video')).toBeNull();
    await settle();
    expect(draftReads('d1')).toBe(2);
  });

  test.each([
    ['the open view', (): Answer => reply({ ok: true, draft: view('d1') })],
    ['a fault', (): Answer => reply({ error: 'Internal server error' }, 500)],
    ['no answer', (): Answer => Promise.reject(new TypeError('network'))],
  ])('R3149-C04 L-04 a tap\'s re-read answered with %s after the list\'s newer re-read changes nothing: the stopped view stays', async (_name, late) => {
    // A Withdraw cannot be sent while Open's read is out (M-01), so the older read here is a tap's.
    const props = { athleteName: (id: string) => roster[id] ?? null, onChanged: jest.fn(), clipRefusal: jest.fn(async () => '') };
    const { rerender } = render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...props} />);
    await openAndLoad();
    // A refusal the tap check leaves alone, so the tap reads the draft again.
    patchAnswer = () => reply({ ok: false, error: 'Whoever made a draft of this clip is no longer on file, so it takes no more taps. It can still be closed.' }, 409);
    const tapRead = later();
    const stopped = { state: 'stopped', mayTap: false, canTapNow: false };
    let reads = 0;
    draftRead.d1 = () => { reads += 1; return reads === 1 ? tapRead.promise.then(() => late()) : reply({ ok: true, draft: view('d1', { ...stopped, chances: chances(1, ['occurrence'], { taps: { shown: 1, notShown: 0 } }) }) }); };
    fireEvent.click(button('Shown'));
    await waitFor(() => expect(draftReads('d1')).toBe(2));
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1', stopped)] }} {...props} />);
    await screen.findByText(/This draft stopped/);
    expect(draftReads('d1')).toBe(3);
    await act(async () => { tapRead.answer(reply({})); });
    await settle();
    expect(screen.getByText(/This draft stopped/)).toBeTruthy();
    expect(screen.queryByText(/Chance \d of/)).toBeNull();
    expect(document.querySelector('video')).toBeNull();
    expect(draftReads('d1')).toBe(3);
  });

  test('R3149 M-01 while Open\'s read is out, Withdraw on that row is held, so its re-read cannot leave the panel without its clip', async () => {
    const first = later();
    draftRead.d1 = () => first.promise;
    render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} athleteName={(id: string) => roster[id] ?? null} onChanged={jest.fn()} clipRefusal={jest.fn(async () => '')} mayWithdraw />);
    fireEvent.click(button('Open'));
    expect((button('Withdraw this draft') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button('Withdraw this draft'));
    expect(screen.queryByRole('group', { name: 'Withdraw this draft' })).toBeNull();
    await act(async () => { first.answer(reply({ ok: true, draft: view('d1') })); });
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    expect((button('Withdraw this draft') as HTMLButtonElement).disabled).toBe(false);
    expect(patches()).toEqual([]);
  });

  test('R3149 M-02 opening a row the list already shows stopped reads the draft once', async () => {
    const stopped = { state: 'stopped', mayTap: false, canTapNow: false };
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { ...stopped, chances: chances(1) }) });
    mount({ kind: 'list', drafts: [row('d1', stopped)] });
    fireEvent.click(button('Open'));
    await screen.findByText(/This draft stopped/);
    await settle();
    expect(draftReads('d1')).toBe(1);
  });

  test('R3149 T-01 a row the list shows stopped, opened and read back open, draws no clip: the link is dropped, and the draft is read once more', async () => {
    const stopped = { state: 'stopped', mayTap: false, canTapNow: false };
    const slow = later();
    const reread = later();
    videoAnswer = () => slow.promise;
    let reads = 0;
    draftRead.d1 = () => { reads += 1; return reads === 1 ? reply({ ok: true, draft: view('d1') }) : reread.promise; };
    mount({ kind: 'list', drafts: [row('d1', stopped)] });
    fireEvent.click(button('Open'));
    await waitFor(() => expect(urls().filter((url) => url.includes('/api/pilot/video/'))).toHaveLength(1));
    await waitFor(() => expect(draftReads('d1')).toBe(2));
    // The link lands while the panel shows the open view the server read back: it is not drawn.
    await act(async () => { slow.answer(reply({ stream_url: 'https://blob.example/clip.mp4', title: 'Clip' })); });
    await settle();
    expect(document.querySelector('video')).toBeNull();
    noButton('Load the clip again');
    await act(async () => { reread.answer(reply({ ok: true, draft: view('d1', { ...stopped, chances: chances(1) }) })); });
    await screen.findByText(/This draft stopped/);
    await settle();
    expect(document.querySelector('video')).toBeNull();
    expect(draftReads('d1')).toBe(2);
    expect(urls().filter((url) => url.includes('/api/pilot/video/'))).toHaveLength(1);
  });

  // Fix round 2 (OVERWATCH 8168457682). The server says this once a draft is gone or de-identified, with no code.
  const GONE = 'That draft is not in this gym.';
  const clipCalls = () => urls().filter((url) => url.includes('/api/pilot/video/')).length;
  const readerProps = { athleteName: (id: string) => roster[id] ?? null, onChanged: jest.fn(), clipRefusal: jest.fn(async () => 'This video is being checked.'), mayWithdraw: true };

  test.each([
    ['a tap', 'tap', 400],
    ['a tap, under another status', 'tap', 409],
    ['a Close', 'close', 400],
    ['a Withdraw', 'withdraw', 400],
  ])('R3149-C03a %s answered "That draft is not in this gym." (%s, %i) takes the clip at once, before the re-read lands', async (_name, kind, status) => {
    patchAnswer = () => reply({ ok: false, error: GONE }, status);
    render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...readerProps} />);
    await openAndLoad();
    const reread = later();
    draftRead.d1 = () => reread.promise;
    if (kind === 'tap') fireEvent.click(button('Shown'));
    else {
      fireEvent.click(button(kind === 'close' ? 'Close this draft' : 'Withdraw this draft'));
      fireEvent.click(button(kind === 'close' ? 'Close it' : 'Withdraw it'));
    }
    await screen.findByText(GONE);
    expect(document.querySelector('video')).toBeNull();
    noButton(/Shown/);
    await waitFor(() => expect(draftReads('d1')).toBe(2));
    await act(async () => { reread.answer(reply({ ok: false, error: GONE }, 400)); });
    await settle();
    expect(document.querySelector('video')).toBeNull();
    expect(clipCalls()).toBe(1);
  });

  test.each([
    ['allows it', () => reply({ stream_url: 'https://blob.example/again.mp4', title: 'Clip' }), true],
    ['refuses it', () => reply({ error: 'Refused.' }, 403), false],
  ])('R3149-C03b a list that moves the open draft to canTapNow false drops the clip at once and asks afresh; the server %s', async (_name, again, drawnAgain) => {
    const { rerender } = render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...readerProps} />);
    await openAndLoad();
    const fresh = later();
    videoAnswer = () => fresh.promise;
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1', { canTapNow: false })] }} {...readerProps} />);
    expect(document.querySelector('video')).toBeNull();
    await waitFor(() => expect(clipCalls()).toBe(2));
    await act(async () => { fresh.answer(again()); });
    await settle();
    expect(document.querySelector('video')?.getAttribute('src') ?? null).toBe(drawnAgain ? 'https://blob.example/again.mp4' : null);
    // The same block, listed again, asks nothing more; a block that clears and comes back asks once more.
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1', { canTapNow: false })] }} {...readerProps} />);
    await settle();
    expect(clipCalls()).toBe(2);
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...readerProps} />);
    await settle();
    expect(clipCalls()).toBe(2);
    videoAnswer = () => reply({ error: 'Refused.' }, 403);
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1', { canTapNow: false })] }} {...readerProps} />);
    await waitFor(() => expect(clipCalls()).toBe(3));
    await settle();
    expect(document.querySelector('video')).toBeNull();
  });

  test('R3149-C03b a draft read that moves to canTapNow false drops the clip and asks afresh, and an older clip answer is not drawn over it', async () => {
    mount();
    await openAndLoad();
    // A refusal that can be put right, so the tap reads the draft again; that read shows the block.
    patchAnswer = () => reply({ ok: false, error: 'Someone has just changed who is in that video. Try again.', code: 'POSE_DRAFT_CLIP_MOVED' }, 409);
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { canTapNow: false }) });
    const fresh = later();
    videoAnswer = () => fresh.promise;
    fireEvent.click(button('Shown'));
    await waitFor(() => expect(clipCalls()).toBe(2));
    expect(document.querySelector('video')).toBeNull();
    await act(async () => { fresh.answer(reply({ error: 'Refused.' }, 403)); });
    await settle();
    expect(document.querySelector('video')).toBeNull();
    expect(screen.getByText('This video is being checked.')).toBeTruthy();
    // Asking again under the block is one ask, not one more from the block.
    fireEvent.click(button('Load the clip again'));
    await waitFor(() => expect(clipCalls()).toBe(3));
    await settle();
    expect(clipCalls()).toBe(3);
  });

  test('R3149-C03b a clip asked before the block that answers after the fresh ask is not drawn', async () => {
    const first = later();
    const fresh = later();
    let asks = 0;
    videoAnswer = () => { asks += 1; return asks === 1 ? first.promise : fresh.promise; };
    const { rerender } = render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...readerProps} />);
    fireEvent.click(button('Open'));
    await waitFor(() => expect(clipCalls()).toBe(1));
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1', { canTapNow: false })] }} {...readerProps} />);
    await waitFor(() => expect(clipCalls()).toBe(2));
    await act(async () => { fresh.answer(reply({ error: 'Refused.' }, 403)); });
    await act(async () => { first.answer(reply({ stream_url: 'https://blob.example/clip.mp4', title: 'Clip' })); });
    await settle();
    expect(document.querySelector('video')).toBeNull();
  });

  // A move to mayTap false is not a block: the draft takes no taps from this coach, but its clip passed (R3149-C03b).
  test.each(['the list', 'a read'])('R3149-C03b control: an open draft that %s shows taking no taps (mayTap false) keeps its clip, with one clip request', async (source) => {
    const none = { mayTap: false, canTapNow: false };
    const { rerender } = render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...readerProps} />);
    await openAndLoad();
    if (source === 'the list') rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1', none)] }} {...readerProps} />);
    else {
      patchAnswer = () => reply({ ok: false, error: 'Whoever made a draft of this clip is no longer on file, so it takes no more taps. It can still be closed.' }, 409);
      draftRead.d1 = () => reply({ ok: true, draft: view('d1', none) });
      fireEvent.click(button('Shown'));
      await waitFor(() => expect(draftReads('d1')).toBe(2));
      await screen.findByText('This draft takes no taps from you.');
    }
    await settle();
    expect(document.querySelector('video')?.getAttribute('src')).toBe('https://blob.example/clip.mp4');
    expect(clipCalls()).toBe(1);
  });

  test('R3149-C03b a draft opened under a block, that the list then shows clear and blocked again, drops the clip and asks afresh (V-01)', async () => {
    const flags = { mayTap: true, canTapNow: false };
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', flags) });
    const { rerender } = render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1', flags)] }} {...readerProps} />);
    fireEvent.click(button('Open'));
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...readerProps} />);
    await settle();
    expect(document.querySelector('video')).not.toBeNull();
    expect(clipCalls()).toBe(1);
    const fresh = later();
    videoAnswer = () => fresh.promise;
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1', flags)] }} {...readerProps} />);
    expect(document.querySelector('video')).toBeNull();
    await waitFor(() => expect(clipCalls()).toBe(2));
    await act(async () => { fresh.answer(reply({ error: 'Refused.' }, 403)); });
    await settle();
    expect(document.querySelector('video')).toBeNull();
    expect(clipCalls()).toBe(2);
  });

  test('R3149-C03b after a read shows the block, a list that moves to blocked asks afresh too, though the read stays blocked (V-01)', async () => {
    const { rerender } = render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1')] }} {...readerProps} />);
    await openAndLoad();
    patchAnswer = () => reply({ ok: false, error: 'Someone has just changed who is in that video. Try again.', code: 'POSE_DRAFT_CLIP_MOVED' }, 409);
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { canTapNow: false }) });
    fireEvent.click(button('Shown'));
    await waitFor(() => expect(clipCalls()).toBe(2));
    await settle();
    expect(document.querySelector('video')?.getAttribute('src')).toBe('https://blob.example/clip.mp4');
    videoAnswer = () => reply({ error: 'Refused.' }, 403);
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1', { canTapNow: false })] }} {...readerProps} />);
    expect(document.querySelector('video')).toBeNull();
    await waitFor(() => expect(clipCalls()).toBe(3));
    await settle();
    expect(document.querySelector('video')).toBeNull();
    expect(clipCalls()).toBe(3);
  });

  test.each([
    ['a maker, who may not tap', { mayTap: false, canTapNow: false }],
    ['a draft opened under a block', { mayTap: true, canTapNow: false }],
  ])('R3149-C03b control: %s keeps its clip through a later list, with one clip request', async (_name, flags) => {
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', flags) });
    const { rerender } = render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1', flags)] }} {...readerProps} />);
    fireEvent.click(button('Open'));
    await waitFor(() => expect(document.querySelector('video')).not.toBeNull());
    rerender(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1', flags)] }} {...readerProps} />);
    await settle();
    expect(document.querySelector('video')?.getAttribute('src')).toBe('https://blob.example/clip.mp4');
    expect(clipCalls()).toBe(1);
  });

  test.each([
    ['a Close on another row, out of reach, answered stopped', 'close', () => reply({ ok: true, closed: true, stopped: true })],
    ['a Withdraw on another row refused for access', 'withdraw', () => reply({ ok: false, error: 'Refused here.' }, 403)],
  ])('R3149-C03 S-04 %s leaves the open panel\'s clip alone', async (_name, kind, answer) => {
    patchAnswer = answer;
    draftRead.d2 = () => reply({ ok: true, draft: view('d2') });
    // A row offers Close only out of this coach's reach, and Withdraw only in it.
    const other = kind === 'close' ? row('d2', { athleteId: null, mayTap: false, canTapNow: false }) : row('d2');
    render(<PoseDraftReader list={{ kind: 'list', drafts: [row('d1'), other] }} athleteName={(id: string) => roster[id] ?? null} onChanged={jest.fn()} clipRefusal={jest.fn(async () => '')} mayWithdraw />);
    await openAndLoad(0);
    const second = within(screen.getAllByRole('listitem')[1]!);
    fireEvent.click(second.getByRole('button', { name: kind === 'close' ? 'Close this draft' : 'Withdraw this draft' }));
    fireEvent.click(button(kind === 'close' ? 'Close it' : 'Withdraw it'));
    await answered(kind === 'close' ? 'Close it' : 'Withdraw it');
    await settle();
    expect(document.querySelector('video')).not.toBeNull();
  });
});

// 5-C: Withdraw and the make form, for the organization admin alone (the page decides; the server too).
describe('5-C: withdraw and the make form', () => {
  function mountAdmin(list: Exclude<PoseDraftList, { kind: 'not_here' }> = { kind: 'list', drafts: [row('d1')] }, make: React.ReactNode = null) {
    const onChanged = jest.fn();
    render(<PoseDraftReader list={list} athleteName={(id) => roster[id] ?? null} onChanged={onChanged} clipRefusal={async () => 'Refused.'} mayWithdraw make={make} />);
    return { onChanged };
  }
  const group = () => screen.getByRole('group', { name: 'Withdraw this draft' });

  test('Withdraw is offered only when the page says so, and only on an open row of an athlete in reach', async () => {
    const drafts = [row('d1'), row('d2', { state: 'closed' }), row('d3', { state: 'stopped' }), row('d4', { athleteId: null })];
    const { unmount } = render(<PoseDraftReader list={{ kind: 'list', drafts }} athleteName={() => null} onChanged={jest.fn()} clipRefusal={jest.fn()} />);
    noButton('Withdraw this draft');
    unmount();
    mountAdmin({ kind: 'list', drafts });
    await screen.findAllByText(/Jab return/);
    const offered = screen.getAllByRole('button', { name: 'Withdraw this draft' });
    expect(offered).toHaveLength(1);
    expect(offered[0]!.closest('li')!.textContent).toContain('· open');
    expect(offered[0]!.closest('li')!.textContent).toContain('Open');
  });

  test('Withdraw asks first, names the draft, and Keep it sends nothing', async () => {
    const { onChanged } = mountAdmin();
    await screen.findByText(/Jab return/);
    fireEvent.click(button('Withdraw this draft'));
    expect(within(group()).getByText('Test Athlete One · Jab return · filmed July 30, 2026')).toBeTruthy();
    expect(patches()).toHaveLength(0);
    for (const each of within(group()).getAllByRole('button')) expect(each.className).toContain('btn--tap');
    for (const each of group().querySelectorAll('p')) expect(each.className).toContain('t-body');
    expect(group().querySelectorAll('p')).toHaveLength(2);
    fireEvent.click(button('Keep it'));
    await settle();
    expect(screen.queryByRole('group', { name: 'Withdraw this draft' })).toBeNull();
    expect(patches()).toHaveLength(0);
    expect(onChanged).not.toHaveBeenCalled();
  });

  test('Withdraw it sends exactly one withdraw for that draft, says so, and asks the page to read again', async () => {
    patchAnswer = () => reply({ ok: true });
    const { onChanged } = mountAdmin({ kind: 'list', drafts: [row('d0'), row('d1')] });
    await screen.findAllByText(/Jab return/);
    fireEvent.click(screen.getAllByRole('button', { name: 'Withdraw this draft' })[1]!);
    fireEvent.click(button('Withdraw it'));
    expect(await screen.findByText('The draft was withdrawn.')).toBeTruthy();
    expect(patches()).toEqual([{ action: 'withdraw' }]);
    expect(calls.filter((call) => call.init?.method === 'PATCH').map((call) => call.url)).toEqual([expect.stringMatching(/\/behaviour-drafts\/d1$/)]);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('group', { name: 'Withdraw this draft' })).toBeNull();
  });

  test.each([
    ['a refusal', () => reply({ ok: false, error: 'That draft is closed, so it cannot be withdrawn.' }, 409), 'That draft is closed, so it cannot be withdrawn.'],
    ['a refusal of the role', () => reply({ ok: false, error: 'Only an organization admin of this gym can make or withdraw a draft.' }, 403), 'Only an organization admin of this gym can make or withdraw a draft.'],
    ['a refusal of the session', () => reply({ ok: false, error: 'Sign in again.' }, 401), 'Sign in again.'],
    ['a draft not found', () => reply({ ok: false, error: 'That draft is not here.' }, 404), 'That draft is not here.'],
    ['a fault', () => reply({ error: 'Internal server error' }, 500), 'It is not known whether the draft was withdrawn.'],
    ['a 503', () => reply({ error: 'Service unavailable' }, 503), 'It is not known whether the draft was withdrawn.'],
    ['no answer', () => Promise.reject(new Error('offline')), 'It is not known whether the draft was withdrawn.'],
  ])('after %s the words are shown and the page reads again', async (_name, answer, words) => {
    patchAnswer = answer;
    const { onChanged } = mountAdmin();
    await screen.findByText(/Jab return/);
    fireEvent.click(button('Withdraw this draft'));
    fireEvent.click(button('Withdraw it'));
    expect(await screen.findByText(words)).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  test('withdrawing the draft open in the panel reads it back, and it takes no more answers', async () => {
    patchAnswer = () => reply({ ok: true });
    mountAdmin();
    await openAndLoad();
    const before = draftReads('d1');
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { state: 'withdrawn' }) });
    fireEvent.click(button('Withdraw this draft'));
    fireEvent.click(button('Withdraw it'));
    expect(await screen.findByText('This draft was withdrawn.')).toBeTruthy();
    expect(draftReads('d1')).toBe(before + 1);
    noButton('Shown');
    noButton(/Not shown/);
  });

  test('while a withdraw is out every change is held, and a tap pressed in the same frame is not sent', async () => {
    const held = later();
    patchAnswer = () => held.promise;
    mountAdmin();
    await openAndLoad();
    fireEvent.click(button('Withdraw this draft'));
    await act(async () => { fireEvent.click(button('Withdraw it')); fireEvent.click(button('Shown')); });
    expect(patches()).toEqual([{ action: 'withdraw' }]);
    for (const name of ['Shown', 'Withdraw this draft', 'Withdraw it', 'Keep it', 'Close this draft', 'Open']) {
      expect(screen.getAllByRole('button', { name }).every((each) => (each as HTMLButtonElement).disabled)).toBe(true);
    }
    await act(async () => { held.answer(reply({ ok: true })); });
    await settle();
    expect(patches()).toEqual([{ action: 'withdraw' }]);
  });

  test('Withdraw it pressed twice in one frame sends one withdraw', async () => {
    patchAnswer = () => later().promise;
    mountAdmin();
    await screen.findByText(/Jab return/);
    fireEvent.click(button('Withdraw this draft'));
    const send = button('Withdraw it');
    await act(async () => { send.click(); send.click(); });
    expect(patches()).toEqual([{ action: 'withdraw' }]);
  });

  test('a withdraw pressed in the same frame as a tap is not sent', async () => {
    patchAnswer = () => later().promise;
    mountAdmin();
    await openAndLoad();
    fireEvent.click(button('Withdraw this draft'));
    await act(async () => { fireEvent.click(button('Shown')); fireEvent.click(button('Withdraw it')); });
    expect(patches()).toEqual([{ action: 'tap', chance: 1, polarity: 'occurrence' }]);
  });

  test.each([
    ['a refusal of the session', 401, 'Sign in again.'],
    ['a draft not found', 404, 'That draft is not here.'],
  ])('a close answered with %s shows the server\'s words', async (_name, status, words) => {
    patchAnswer = () => reply({ ok: false, error: words }, status);
    mount();
    await openAndLoad();
    fireEvent.click(button('Close this draft'));
    fireEvent.click(button('Close it'));
    expect(await screen.findByText(words)).toBeTruthy();
  });

  test.each(['close', 'withdraw'] as const)('R3149-C04 a %s whose answer is not known holds every control until its re-read lands', async (kind) => {
    patchAnswer = () => Promise.reject(new TypeError('network'));
    mountAdmin();
    await openAndLoad();
    const reread = later();
    draftRead.d1 = () => reread.promise;
    if (kind === 'close') { fireEvent.click(button('Close this draft')); fireEvent.click(button('Close it')); }
    else { fireEvent.click(button('Withdraw this draft')); fireEvent.click(button('Withdraw it')); }
    await screen.findByText(`It is not known whether the draft was ${kind === 'close' ? 'closed' : 'withdrawn'}.`);
    // The re-read is out: a second press, a move and a tap are all ignored.
    for (const name of [/Skip this chance/, 'Close this draft', 'Withdraw this draft', 'Shown', 'Open']) expect((button(name) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button(kind === 'close' ? 'Close this draft' : 'Withdraw this draft'));
    fireEvent.click(button(/Skip this chance/));
    fireEvent.click(button('Shown'));
    expect(screen.queryByRole('group', { name: kind === 'close' ? 'Close this draft' : 'Withdraw this draft' })).toBeNull();
    expect(screen.getByText('Chance 1 of 3')).toBeTruthy();
    expect(patches()).toHaveLength(1);
    await act(async () => { reread.answer(reply({ ok: true, draft: view('d1', { chances: chances(3, ['occurrence']) }) })); });
    await settle();
    // The re-read's answer is the newest state: chance 1, with the answer it carries, and the controls back.
    expect(screen.getByText('Chance 1 of 3')).toBeTruthy();
    expect(screen.getByText('Your answer: Shown')).toBeTruthy();
    expect((button(/Skip this chance/) as HTMLButtonElement).disabled).toBe(false);
    expect(patches()).toHaveLength(1);
    // Nothing older is left to land: a move made now stays.
    fireEvent.click(button(/Skip this chance/));
    await settle();
    expect(screen.getByText('Chance 2 of 3')).toBeTruthy();
  });

  test('R3149-C03 a Close answered stopped takes the video away at once, before the re-read lands', async () => {
    patchAnswer = () => reply({ ok: true, closed: true, stopped: true });
    mount();
    await openAndLoad();
    const reread = later();
    draftRead.d1 = () => reread.promise;
    fireEvent.click(button('Close this draft'));
    fireEvent.click(button('Close it'));
    await answered('Close it');
    await settle();
    expect(document.querySelector('video')).toBeNull();
    await act(async () => { reread.answer(reply({ ok: true, draft: view('d1', { state: 'stopped', mayTap: false, canTapNow: false, chances: chances(1) }) })); });
    await screen.findByText(/This draft stopped/);
    expect(document.querySelector('video')).toBeNull();
  });

  test.each([
    ['a link', () => reply({ stream_url: 'https://blob.example/clip.mp4', title: 'Clip' })],
    ['a fault', () => reply({ error: 'Internal server error' }, 500)],
    ['an answer with no link', () => reply({ title: 'Clip' })],
  ])('R3149-C03 %s for the clip that lands after a Close answered stopped is dropped: no video, no Load the clip again', async (_name, late) => {
    const slow = later();
    videoAnswer = () => slow.promise;
    patchAnswer = () => reply({ ok: true, closed: true, stopped: true });
    draftRead.d1 = () => reply({ ok: true, draft: view('d1', { state: 'open', chances: chances(1) }) });
    mount();
    fireEvent.click(button('Open'));
    fireEvent.click(await screen.findByRole('button', { name: 'Close this draft' }));
    fireEvent.click(button('Close it'));
    await answered('Close it');
    await settle();
    await act(async () => { slow.answer(late()); });
    await settle();
    expect(document.querySelector('video')).toBeNull();
    noButton('Load the clip again');
  });

  test.each([
    ['close', 'Close this draft', 'Close it', 404],
    ['withdraw', 'Withdraw this draft', 'Withdraw it', 403],
  ])('R3149-C03 a %s refused for access takes the video away', async (_kind, first, confirm, status) => {
    patchAnswer = () => reply({ ok: false, error: 'Refused here.' }, status);
    mountAdmin();
    await openAndLoad();
    fireEvent.click(button(first));
    fireEvent.click(button(confirm));
    await screen.findByText('Refused here.');
    await settle();
    expect(document.querySelector('video')).toBeNull();
  });

  test('a close answered with a fault says it is not known whether the draft was closed', async () => {
    patchAnswer = () => reply({ error: 'Service unavailable' }, 503);
    mount();
    await openAndLoad();
    fireEvent.click(button('Close this draft'));
    fireEvent.click(button('Close it'));
    expect(await screen.findByText('It is not known whether the draft was closed.')).toBeTruthy();
    expect(screen.queryByText('Service unavailable')).toBeNull();
  });

  test('a re-read that fails or is refused hides the make form but keeps it, so a make out keeps its guard and its answer', () => {
    function Pressed() {
      const [count, setCount] = useState(0);
      return <button type="button" className="btn btn--tap" onClick={() => setCount(count + 1)}>{`Pressed ${count}`}</button>;
    }
    const props = { athleteName: () => null, onChanged: jest.fn(), clipRefusal: jest.fn(), make: <Pressed /> };
    const { rerender } = render(<PoseDraftReader list={{ kind: 'list', drafts: [] }} {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pressed 0' }));
    for (const list of [{ kind: 'unreadable' }, { kind: 'refused', words: 'Only staff of this gym can use a draft.' }] as const) {
      rerender(<PoseDraftReader list={list} {...props} />);
      expect(screen.queryByRole('button', { name: /^Pressed/ })).toBeNull();
      rerender(<PoseDraftReader list={{ kind: 'list', drafts: [] }} {...props} />);
      expect(screen.getByRole('button', { name: 'Pressed 1' })).toBeTruthy();
    }
  });

  test('the make form is drawn inside the kiosk section after a list read, and never on a refused or unreadable list', () => {
    const form = <p className="t-body" data-testid="make-form">The form</p>;
    const { unmount } = render(<PoseDraftReader list={{ kind: 'list', drafts: [] }} athleteName={() => null} onChanged={jest.fn()} clipRefusal={jest.fn()} make={form} />);
    expect(screen.getByTestId('make-form').closest('section')!.getAttribute('data-surface')).toBe('kiosk');
    unmount();
    for (const list of [{ kind: 'refused', words: 'Only staff of this gym can use a draft.' }, { kind: 'unreadable' }] as const) {
      const each = render(<PoseDraftReader list={list} athleteName={() => null} onChanged={jest.fn()} clipRefusal={jest.fn()} make={form} />);
      expect(screen.queryByTestId('make-form')).toBeNull();
      each.unmount();
    }
  });
});
