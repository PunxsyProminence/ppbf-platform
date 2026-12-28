/** @jest-environment jsdom */

// The start-day control (SHADOW U5 design 7.3 and section 3's send and re-read rules): what it shows,
// what it sends, and that it never shows a day, or lets go, before a definite answer and a read made after it.

import '@testing-library/jest-dom';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TextEncoder } from 'node:util';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { GapStartDayControl, READ_BACK_WAITS_MS, RESEND_WAITS_MS, useGapStartDays } from './GapStartDay';

type Body = Record<string, unknown>;
type Reply = { status: number; body: unknown } | 'dropped' | 'hangs' | Promise<{ status: number; body: unknown }>;

const ME = 'acct-made-up-1';
const FAILED = 'The before and after readings could not be read.';
const item = (over: Body = {}): Body => ({
  gap_id: 'gap-1', evaluation_day: '2026-12-01', start_day: null, start_day_version: 0,
  start_day_changed: false, can_record_start_day: true, change_pending: false, ...over,
});
const items = (...list: Body[]): Reply => ({ status: 200, body: { items: list } });
const applied = (day: string | null, version = 1): Reply => ({
  status: 200, body: { gap_id: 'gap-1', status: 'applied', start_day: day, start_day_version: version },
});
const refused = (status: number, code?: string, error = 'words'): Reply => ({ status, body: { error, ...(code ? { code } : {}) } });

let reads: Reply[];
let writes: Reply[];
let account: string | null;
/** Who the GET says read; the signed-in account unless a test says otherwise. */
let readBy: string | null | undefined;
let nobody: boolean;
/** When set, the session answers only once it resolves. */
let sessionGate: Promise<void> | null;
let sent: Body[];
let readUrls: string[];
let sessions: number;

/** The last reply given is repeated once the list runs out. */
const next = (list: Reply[]) => (list.length > 1 ? list.shift()! : list[0]);

beforeEach(() => {
  jest.useFakeTimers();
  reads = [items(item())];
  writes = [applied('2026-12-05')];
  account = ME;
  readBy = undefined;
  nobody = false;
  sessionGate = null;
  sent = [];
  readUrls = [];
  sessions = 0;
  window.sessionStorage.clear();
  // jsdom has neither; every browser this app supports has both.
  globalThis.TextEncoder ??= TextEncoder as typeof globalThis.TextEncoder;
  Object.defineProperty(globalThis.crypto, 'subtle', { configurable: true, value: {
    digest: async (_name: string, data: Uint8Array) => new Uint8Array(createHash('sha256').update(data).digest()).buffer,
  } });
  let made = 0;
  Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: () => `request-${made += 1}` });
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    let reply: Reply;
    if (url.includes('/auth/session')) {
      sessions += 1;
      await sessionGate;
      reply = nobody ? { status: 200, body: { authenticated: false } } : account === null ? 'dropped' : { status: 200, body: { authenticated: true, account_id: account } };
    } else if (init?.method === 'POST') {
      sent.push(JSON.parse(String(init.body)) as Body);
      reply = next(writes);
    } else {
      readUrls.push(url);
      reply = next(reads);
    }
    if (reply === 'hangs') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }
    const answer = await reply;
    if (init?.method !== 'POST' && typeof answer === 'object' && answer.status === 200) {
      const id = readBy === undefined ? account : readBy;
      answer.body = { ...(answer.body as Body), ...(id === null ? {} : { read_by_account_id: id }) };
    }
    if (answer === 'dropped') throw new TypeError('network');
    return { ok: answer.status < 400, status: answer.status, json: async () => answer.body } as Response;
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

const GAPS = [{}];
function Card({ athleteId = 'ath-1', gaps = GAPS }: { athleteId?: string; gaps?: unknown[] }) {
  const startDays = useGapStartDays(athleteId, gaps);
  return (
    <>
      {startDays.notice ? <p data-testid="notice">{startDays.notice}</p> : null}
      <GapStartDayControl gapId="gap-1" gapName="Load up" startDays={startDays} />
      <GapStartDayControl gapId="gap-2" gapName="Second" startDays={startDays} />
    </>
  );
}

const pass = (ms = 0) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const field = () => screen.getByLabelText('First day the work was done: Load up') as HTMLInputElement;
const saveButton = () => screen.getByRole('button', { name: 'Save start day: Load up' });
const notice = () => screen.queryByTestId('notice')?.textContent ?? null;
const line = () => screen.getByRole('status').textContent;

async function show(props: { athleteId?: string; gaps?: unknown[] } = {}) {
  const view = render(<Card {...props} />);
  await pass();
  return view;
}
async function saveDay(day = '2026-12-05') {
  fireEvent.change(field(), { target: { value: day } });
  fireEvent.click(saveButton());
  await pass();
}

test('saves the day as the account that loaded the athlete, then shows the day the server read back', async () => {
  reads = [items(item()), items(item({ start_day: '2026-12-05', start_day_version: 1 }))];
  await show();
  expect(saveButton()).toBeDisabled();
  expect(field().min).toBe('2026-12-01');
  expect(screen.getByText('The day the athlete first did this work, not the day it was assigned.')).toBeInTheDocument();

  await saveDay();
  expect(sent).toEqual([{
    athlete_id: 'ath-1', gap_id: 'gap-1', day: '2026-12-05', request_id: 'request-1', expected_start_day_version: 0, made_by_account_id: ME,
  }]);
  expect(line()).toBe('Start day: December 5, 2026.');
  expect(field().value).toBe('2026-12-05');
  expect(document.body.textContent).not.toContain(ME);
});

test('a browser with no crypto.randomUUID still saves, under a valid request id', async () => {
  Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: undefined });
  Object.defineProperty(globalThis.crypto, 'getRandomValues', { configurable: true, value: (bytes: Uint8Array) => bytes.fill(255) });
  await show();
  await saveDay();
  // The shape the route asks for (http.ts isUuid).
  expect(sent[0].request_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
});

test('a recorded day can be changed or removed, against the version it read', async () => {
  const recorded = item({ start_day: '2026-12-05', start_day_version: 3, start_day_changed: true });
  reads = [items(recorded), items(item({ start_day_version: 4, start_day_changed: true }))];
  await show();
  expect(line()).toMatch(/ \(changed\)\.$/);
  expect(saveButton()).toBeDisabled(); // nothing to save: it is the stored day
  let answer!: (reply: { status: number; body: unknown }) => void;
  writes = [new Promise((resolve) => { answer = resolve; })];
  fireEvent.click(screen.getByRole('button', { name: 'Remove start day: Load up' }));
  await pass();
  // Already gone from the field too, before any answer.
  expect(field().value).toBe('');
  expect(line()).toBe('Reading...');
  await act(async () => { answer(await (applied(null, 4) as { status: number; body: unknown })); });
  expect(sent[0]).toMatchObject({ day: null, expected_start_day_version: 3 });
  expect(line()).toBe('Start day removed.');
  expect(field().value).toBe('');
  expect(screen.queryByRole('button', { name: /Remove start day/ })).toBeNull();
});

test('from the send until the re-read, the old day is gone and the control is off', async () => {
  let answer!: (reply: { status: number; body: unknown }) => void;
  let reread!: (reply: { status: number; body: unknown }) => void;
  reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 })), new Promise((resolve) => { reread = resolve; })];
  writes = [new Promise((resolve) => { answer = resolve; })];
  await show();
  await saveDay();
  const held = () => {
    expect(line()).toBe('Reading...');
    expect(field().value).toBe('');
    expect(field()).toBeDisabled();
    expect(saveButton()).toBeDisabled();
  };
  held();
  await act(async () => { answer(await (applied('2026-12-05', 2) as { status: number; body: unknown })); });
  held();
  await act(async () => { reread({ status: 200, body: { items: [item({ start_day: '2026-12-05', start_day_version: 2, start_day_changed: true })] } }); });
  expect(line()).toMatch(/^Start day: .*December 5.* \(changed\)\.$/);
  expect(field()).toBeEnabled();
});

test.each([['a dropped connection', 'dropped' as Reply], ['a 5xx', refused(503)], ['a 408 from in front of the app', refused(408)], ['a success it cannot read', { status: 200, body: null } as Reply]])(
  '%s is no answer: the same request is sent again', async (_name, first) => {
    reads = [items(item()), items(item({ start_day: '2026-12-05', start_day_version: 1 }))];
    writes = [first, { status: 200, body: { gap_id: 'gap-1', status: 'already_applied', start_day: '2026-12-05', start_day_version: 1 } }];
    await show();
    await saveDay();
    expect(line()).toBe('Reading...');
    expect(readUrls).toHaveLength(1);
    await pass(RESEND_WAITS_MS[0]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(line()).toMatch(/^Start day: /);
  },
);

test('past the bound: said so, no day, and the control stays off through later reads', async () => {
  reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
  writes = ['dropped'];
  const view = await show();
  await saveDay();
  await pass(RESEND_WAITS_MS.reduce((sum, wait) => sum + wait, 0));
  expect(sent).toHaveLength(1 + RESEND_WAITS_MS.length);
  expect(RESEND_WAITS_MS.reduce((sum, wait) => sum + wait, 0)).toBeGreaterThan(60_000);
  expect(line()).toBe('Couldn’t confirm the change. Reload to check.');
  expect(field().value).toBe('');
  view.rerender(<Card gaps={[{}]} />);
  await pass();
  expect(line()).toBe('Couldn’t confirm the change. Reload to check.');
  expect(saveButton()).toBeDisabled();
});

test('a refusal on the first send is said in the server’s words; the typed day stays to be corrected', async () => {
  writes = [refused(400, 'START_DAY_IN_FUTURE', 'Pick a day that is not in the future.')];
  await show();
  await saveDay('2027-01-01');
  await pass(60_000);
  expect(sent).toHaveLength(1);
  expect(line()).toBe('Pick a day that is not in the future.');
  expect(field().value).toBe('2027-01-01');
  expect(saveButton()).toBeEnabled();
});

test('a refusal after a re-send settles nothing', async () => {
  writes = ['dropped', refused(404), applied('2026-12-05')];
  await show();
  await saveDay();
  await pass(RESEND_WAITS_MS[0]);
  expect(line()).toBe('Reading...');
  await pass(RESEND_WAITS_MS[1]);
  expect(sent).toHaveLength(3);
});

test('a version conflict reads again and says so', async () => {
  reads = [items(item()), items(item({ start_day: '2026-12-03', start_day_version: 1 }))];
  writes = [{ status: 409, body: { error: 'words', code: 'START_DAY_VERSION_CONFLICT', gap_id: 'gap-1', start_day: '2026-12-03', start_day_version: 1 } }];
  await show();
  await saveDay();
  expect(line()).toMatch(/^The start day was changed since this page read it\. Check it and save again\. Start day: .*December 3/);
  await saveDay('2026-12-06');
  expect(sent[1]).toMatchObject({ expected_start_day_version: 1, request_id: 'request-2' });
});

test('another account signed in elsewhere: the server refuses the first send, and a re-send is never made', async () => {
  writes = [refused(409, 'SAVE_MADE_BY_ANOTHER_ACCOUNT')];
  await show();
  account = 'acct-made-up-2';
  await saveDay();
  expect(sent[0].made_by_account_id).toBe(ME);
  expect(notice()).toBe('The signed-in account changed. Reload to check the start day.');
  cleanup();

  writes = ['dropped'];
  account = ME;
  await show();
  await saveDay();
  account = 'acct-made-up-2';
  await pass(120_000);
  expect(sent).toHaveLength(2);
  expect(notice()).toBe('The signed-in account changed. Reload to check the start day.');
  expect(window.sessionStorage).toHaveLength(0);
});

test('the save is made as the account whose read is on screen, whoever is signed in by then', async () => {
  readBy = ME;
  account = 'acct-made-up-2';
  await show();
  await saveDay();
  expect(sent[0].made_by_account_id).toBe(ME);
});

test('a later read by another account ends the page: nothing typed before is saved as theirs', async () => {
  const view = await show();
  fireEvent.change(field(), { target: { value: '2026-12-05' } });
  account = 'acct-made-up-2';
  view.rerender(<Card gaps={[{}]} />);
  await pass();
  expect(notice()).toBe('The signed-in account changed. Reload to check the start day.');
  expect(screen.queryByRole('button')).toBeNull();
});

test('another account on a later visit cannot send what the first one left unanswered', async () => {
  writes = ['dropped'];
  const view = await show();
  await saveDay();
  await pass(120_000);
  expect(screen.getByRole('button', { name: 'Send it again: Load up' })).toBeInTheDocument();
  const before = sent.length;
  view.rerender(<Card athleteId="ath-2" gaps={[]} />);
  await pass();
  account = 'acct-made-up-2';
  view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
  await pass();
  expect(document.body.textContent).toBe('The signed-in account changed. Reload to check the start day.');
  expect(screen.queryByRole('button')).toBeNull();
  await pass(120_000);
  expect(sent).toHaveLength(before);
});

test('nobody signed in when a re-send is due: it says so, sends nothing, and keeps the change for that account', async () => {
  writes = ['dropped'];
  await show();
  await saveDay();
  nobody = true;
  await pass(120_000);
  expect(notice()).toBe('Your sign-in has ended. Sign in again, then reload to check the start day.');
  expect(sent).toHaveLength(1);
  expect(window.sessionStorage).toHaveLength(1);
});

test('the page ending while it asks who is signed in stops the re-send', async () => {
  writes = ['dropped'];
  const view = await show();
  await saveDay();
  let open!: () => void;
  sessionGate = new Promise((resolve) => { open = resolve; });
  await pass(RESEND_WAITS_MS[0]);
  reads = [refused(401)];
  view.rerender(<Card gaps={[{}]} />);
  await pass();
  expect(notice()).toBe('Your sign-in has ended. Sign in again, then reload to check the start day.');
  await act(async () => { open(); });
  await pass(120_000);
  expect(sent).toHaveLength(1);
});

// Fix order 8073262738, item 2: what proves the session or the access is gone clears every gap, not only the one saved.
test.each([
  ['a 401 on the save', refused(401), undefined, 'Your sign-in has ended. Sign in again, then reload to check the start day.'],
  ['a 403 on the save', refused(403), undefined, 'Your account cannot open these start days. Reload to check.'],
  ['a save made by another account', refused(409, 'SAVE_MADE_BY_ANOTHER_ACCOUNT'), undefined, 'The signed-in account changed. Reload to check the start day.'],
  ['a 401 on a read', undefined, refused(401), 'Your sign-in has ended. Sign in again, then reload to check the start day.'],
  ['a 403 on a read', undefined, refused(403), 'Your account cannot open these start days. Reload to check.'],
] as Array<[string, Reply | undefined, Reply | undefined, string]>)(
  '%s takes every gap’s day off the page, and nothing is read or sent after it', async (_name, write, reread, words) => {
    reads = [items(item(), item({ gap_id: 'gap-2', start_day: '2026-12-04', start_day_version: 1 }))];
    const view = await show();
    expect(document.body.textContent).toContain('December 4');
    if (write) {
      writes = [write];
      await saveDay();
    } else {
      reads = [reread!];
      view.rerender(<Card gaps={[{}]} />);
      await pass();
    }
    expect(notice()).toBe(words);
    expect(document.body.textContent).toBe(words);
    expect(screen.queryByRole('button')).toBeNull();
    const [readsSoFar, sentSoFar] = [readUrls.length, sent.length];
    view.rerender(<Card athleteId="ath-2" gaps={[{}]} />);
    await pass(120_000);
    expect([readUrls.length, sent.length]).toEqual([readsSoFar, sentSoFar]);
  },
);

test('no answer about who is signed in: nothing is sent again until there is one', async () => {
  writes = ['dropped', applied('2026-12-05')];
  await show();
  await saveDay();
  account = null;
  await pass(RESEND_WAITS_MS[0]);
  expect(sent).toHaveLength(1);
  account = ME;
  await pass(RESEND_WAITS_MS[1]);
  expect(sent).toHaveLength(2);
});

test('a pending change hides the day and is read again after 3, 6 and 12 seconds, until it clears', async () => {
  const pending = items(item({ change_pending: true }));
  reads = [pending, pending, pending, items(item({ start_day: '2026-12-05', start_day_version: 1 }))];
  await show();
  expect(line()).toBe('A start-day change is pending confirmation.');
  expect(field()).toBeDisabled();
  expect(saveButton()).toBeDisabled();
  await pass(2_999);
  expect(readUrls).toHaveLength(1);
  await pass(1);
  expect(readUrls).toHaveLength(2);
  await pass(6_000);
  expect(readUrls).toHaveLength(3);
  await pass(12_000);
  expect(readUrls).toHaveLength(4);
  expect(line()).toMatch(/^Start day: /);
  await pass(120_000);
  expect(readUrls).toHaveLength(4);
  expect(sessions).toBe(0);
});

test('those reads never wait more than 30 seconds', async () => {
  reads = [items(item({ change_pending: true }))];
  await show();
  await pass(3_000 + 6_000 + 12_000 + 24_000);
  expect(readUrls).toHaveLength(5);
  await pass(30_000);
  expect(readUrls).toHaveLength(6);
  await pass(30_000);
  expect(readUrls).toHaveLength(7);
});

test('a refusal that lands while the coach is away is said on return, once', async () => {
  let answer!: (reply: { status: number; body: unknown }) => void;
  writes = [new Promise((resolve) => { answer = resolve; })];
  const view = await show();
  await saveDay('2027-01-01');
  const visitTo = async (athleteId: string) => {
    view.rerender(<Card athleteId={athleteId} gaps={athleteId === 'ath-1' ? [{}] : []} />);
    await pass();
  };
  await visitTo('ath-2');
  await act(async () => { answer({ status: 400, body: { code: 'START_DAY_IN_FUTURE', error: 'Pick a day that is not in the future.' } }); });
  await visitTo('ath-1');
  expect(line()).toBe('Pick a day that is not in the future.');
  await visitTo('ath-2');
  await visitTo('ath-1');
  expect(line()).toBe('');
});

test('those reads go on after one that failed, stop on a refusal, and stop when the page is left', async () => {
  const pending = items(item({ change_pending: true }));
  reads = [pending, 'dropped', pending, refused(404)];
  await show();
  await pass(3_000);
  expect(notice()).toBe(FAILED);
  await pass(6_000 + 12_000);
  expect(readUrls).toHaveLength(4);
  await pass(120_000);
  expect(readUrls).toHaveLength(4);
  cleanup();

  reads = [pending];
  const view = await show();
  view.unmount();
  await pass(120_000);
  expect(readUrls).toHaveLength(5);
});

test('while the page is hidden they pause, and start again at 3 seconds on return', async () => {
  let visibility = 'visible';
  const spy = jest.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility as DocumentVisibilityState);
  reads = [items(item({ change_pending: true }))];
  await show();
  await pass(3_000);
  visibility = 'hidden';
  fireEvent(document, new Event('visibilitychange'));
  await pass(120_000);
  expect(readUrls).toHaveLength(2);
  visibility = 'visible';
  fireEvent(document, new Event('visibilitychange'));
  await pass(3_000);
  expect(readUrls).toHaveLength(3);
  spy.mockRestore();
});

test('a conflict is still said when the day has moved on again by the read-back', async () => {
  reads = [items(item()), items(item({ start_day: '2026-12-03', start_day_version: 2 }))];
  writes = [{ status: 409, body: { error: 'words', code: 'START_DAY_VERSION_CONFLICT', start_day: '2026-12-02', start_day_version: 1 } }];
  await show();
  await saveDay();
  expect(line()).toMatch(/^The start day was changed since .* Start day: December 3/);
});

test.each([['on another athlete', true], ['here, with another change pending', false]])(
  'a conflict that lands while the coach is %s is said once the day is known, until it moves on', async (_name, away) => {
    const conflict = { status: 409, body: { error: 'words', code: 'START_DAY_VERSION_CONFLICT', start_day: '2026-12-08', start_day_version: 2 } };
    const newer = (version: number) => items(item({ start_day: '2026-12-08', start_day_version: version }));
    let answer!: (reply: { status: number; body: unknown }) => void;
    reads = away ? [items(item()), newer(2)] : [items(item()), items(item({ change_pending: true, start_day_version: 2 })), newer(3)];
    writes = [new Promise((resolve) => { answer = resolve; })];
    const view = await show();
    await saveDay();
    if (away) {
      view.rerender(<Card athleteId="ath-2" gaps={[]} />);
      await pass();
    }
    await act(async () => { answer(conflict); });
    if (away) view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
    await pass(3_000);
    expect(line()).toMatch(/^The start day was changed since .* Start day: December 8/);
    reads = [newer(4)];
    view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
    await pass();
    expect(line()).toBe('Start day: December 8, 2026.');
  },
);

test('a conflict met on return by another pending change is still said on the visit after that', async () => {
  let answer!: (reply: { status: number; body: unknown }) => void;
  writes = [new Promise((resolve) => { answer = resolve; })];
  const view = await show();
  await saveDay();
  const visitTo = async (athleteId: string) => {
    view.rerender(<Card athleteId={athleteId} gaps={athleteId === 'ath-1' ? [{}] : []} />);
    await pass();
  };
  await visitTo('ath-2');
  await act(async () => { answer({ status: 409, body: { code: 'START_DAY_VERSION_CONFLICT', start_day_version: 1 } }); });
  reads = [items(item({ change_pending: true, start_day_version: 1 }))];
  await visitTo('ath-1');
  expect(line()).toBe('A start-day change is pending confirmation.');
  await visitTo('ath-2');
  reads = [items(item({ start_day: '2026-12-08', start_day_version: 2 }))];
  await visitTo('ath-1');
  expect(line()).toMatch(/^The start day was changed since .* Start day: December 8/);
});

test('coming back to an athlete shows nothing until a new read, even with no save made', async () => {
  reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 })), 'hangs'];
  const view = await show();
  view.rerender(<Card athleteId="ath-2" gaps={[]} />);
  await pass();
  view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
  await pass();
  expect(screen.queryByRole('status')).toBeNull();
});

test('coming back into view during a read leaves no second timer behind', async () => {
  let land!: (reply: { status: number; body: unknown }) => void;
  reads = [items(item({ change_pending: true })), new Promise((resolve) => { land = resolve; }), items(item({ change_pending: true }))];
  const view = await show();
  await pass(3_000);
  fireEvent(document, new Event('visibilitychange'));
  await act(async () => { land({ status: 200, body: { items: [item({ change_pending: true })] } }); });
  view.unmount();
  await pass(120_000);
  expect(readUrls).toHaveLength(2);
});

test('a late answer for the athlete before is never shown for this one', async () => {
  let late!: (reply: { status: number; body: unknown }) => void;
  reads = [new Promise((resolve) => { late = resolve; }), items(item({ start_day: '2026-12-09', start_day_version: 1 }))];
  const view = await show();
  view.rerender(<Card athleteId="ath-2" gaps={[{}]} />);
  await pass();
  await act(async () => { late({ status: 200, body: { items: [item({ start_day: '2026-12-02', start_day_version: 1 })] } }); });
  expect(line()).toMatch(/December 9/);
  expect(readUrls[1]).toContain('athlete_id=ath-2');
});

test('the last athlete’s days are gone at once, before this one’s have been read', async () => {
  reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 })), 'hangs'];
  const view = await show();
  expect(line()).toMatch(/December 2/);
  view.rerender(<Card athleteId="ath-2" gaps={[{}]} />);
  await pass();
  expect(screen.queryByRole('status')).toBeNull();
});

test('a change still open when the coach looks at another athlete is still held on return', async () => {
  writes = ['dropped'];
  const view = await show();
  await saveDay();
  reads = [items()];
  view.rerender(<Card athleteId="ath-2" gaps={[{}]} />);
  await pass();
  expect(screen.queryByRole('status')).toBeNull();
  reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
  view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
  await pass();
  expect(line()).toBe('Reading...');
  writes = [applied('2026-12-05', 2)];
  reads = [items(item({ start_day: '2026-12-05', start_day_version: 2 }))];
  await pass(RESEND_WAITS_MS[0]);
  expect(line()).toMatch(/December 5/);
});

// Review of SHADOW-SD-1, H1: what was read before the answer must not come back as the current day.
test.each([['an athlete with no gaps', 'ath-2', [] as unknown[]], ['no athlete', '', [] as unknown[]]])(
  'an answer that lands while %s is on screen: on return, no day and no control until a new read', async (_name, other, otherGaps) => {
    let answer!: (reply: { status: number; body: unknown }) => void;
    reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
    writes = [new Promise((resolve) => { answer = resolve; })];
    const view = await show();
    await saveDay();
    view.rerender(<Card athleteId={other} gaps={otherGaps} />);
    await pass();
    await act(async () => { answer(await (applied('2026-12-05', 2) as { status: number; body: unknown })); });
    reads = ['hangs'];
    view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
    await pass();
    expect(document.body.textContent).not.toMatch(/Start day: /);
    expect(screen.queryByLabelText('First day the work was done: Load up')).toBeNull();
  },
);

test('two reads of one athlete that answer in the wrong order: only the newest is shown', async () => {
  let first!: (reply: { status: number; body: unknown }) => void;
  reads = [new Promise((resolve) => { first = resolve; }), items(item({ start_day: '2026-12-09', start_day_version: 2 }))];
  const view = await show();
  view.rerender(<Card gaps={[{}]} />);
  await pass();
  await act(async () => { first({ status: 200, body: { items: [item({ start_day: '2026-12-02', start_day_version: 1 })] } }); });
  expect(line()).toMatch(/December 9/);
});

test('the read after the answer is tried three times, then the page says it cannot confirm', async () => {
  reads = [items(item()), 'dropped'];
  const view = await show();
  await saveDay();
  await pass(6_000);
  expect(readUrls).toHaveLength(4);
  expect(line()).toBe('Couldn’t confirm the change. Reload to check.');
  // After those tries the failed read is owed like any other (design section 3): 3 seconds, then doubling.
  await pass(2_999);
  expect(readUrls).toHaveLength(4);
  await pass(1);
  expect(readUrls).toHaveLength(5);
  await pass(5_999);
  expect(readUrls).toHaveLength(5);
  await pass(1);
  expect(readUrls).toHaveLength(6);
  expect(line()).toBe('Couldn’t confirm the change. Reload to check.');
  // The change itself was answered, so only the stored day is left to ask for.
  reads = [items(item({ start_day: '2026-12-05', start_day_version: 1 }))];
  view.rerender(<Card gaps={[{}]} />);
  await pass();
  expect(screen.queryByRole('button', { name: /^Send it again/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Check the stored day: Load up' }));
  await pass();
  expect(line()).toBe('Start day: December 5, 2026.');
});

test('one dropped read after the answer is only a pause', async () => {
  reads = [items(item()), 'dropped', items(item({ start_day: '2026-12-05', start_day_version: 1 }))];
  await show();
  await saveDay();
  await pass(2_000);
  expect(line()).toBe('Start day: December 5, 2026.');
});

test('a first send that hangs is given up on after 15 seconds and sent again', async () => {
  writes = ['hangs', applied('2026-12-05')];
  await show();
  await saveDay();
  await pass(15_000 + RESEND_WAITS_MS[0] - 1);
  expect(sent).toHaveLength(1);
  await pass(1);
  expect(sent).toHaveLength(2);
});

test('either 409 settles a re-send too', async () => {
  writes = ['dropped', refused(409, 'START_DAY_VERSION_CONFLICT')];
  await show();
  await saveDay();
  await pass(RESEND_WAITS_MS[0]);
  expect(readUrls).toHaveLength(2);
  await pass(120_000);
  expect(sent).toHaveLength(2);
  cleanup();
  writes = ['dropped', refused(409, 'SAVE_MADE_BY_ANOTHER_ACCOUNT')];
  await show();
  await saveDay();
  await pass(RESEND_WAITS_MS[0]);
  expect(notice()).toBe('The signed-in account changed. Reload to check the start day.');
  await pass(120_000);
  expect(sent).toHaveLength(4);
});

test('leaving the page ends the re-sends', async () => {
  writes = ['dropped'];
  const view = await show();
  await saveDay();
  view.unmount();
  await pass(120_000);
  expect(sent).toHaveLength(1);
});

test('a 404 on the first send is said, and the athlete is read again', async () => {
  reads = [items(item()), refused(404)];
  writes = [refused(404)];
  await show();
  await saveDay();
  expect(line()).toBe('This gap could not be found for this athlete, or your access to their work has ended. Nothing changed. Reload to check.');
  expect(readUrls).toHaveLength(2);
  // The athlete is refused too, so no other gap's day is left on screen.
  expect(notice()).toBe(FAILED);
  expect(screen.queryByRole('button')).toBeNull();
});

test('a 404 for one gap leaves the others, and its own words stay', async () => {
  const other = item({ gap_id: 'gap-2', start_day: '2026-12-04', start_day_version: 1 });
  reads = [items(item(), other), items(other)];
  writes = [refused(404)];
  await show();
  await saveDay();
  const said = screen.getAllByRole('status').map((status) => status.textContent);
  expect(said[0]).toMatch(/^This gap could not be found/);
  expect(said[1]).toBe('Start day: December 4, 2026.');
});

test('what was said about a save goes when the stored day moves on, or the coach moves to another athlete', async () => {
  reads = [items(item({ start_day: '2026-12-05', start_day_version: 1 })), items(item({ start_day_version: 2 }))];
  writes = [applied(null, 2)];
  const view = await show();
  fireEvent.click(screen.getByRole('button', { name: 'Remove start day: Load up' }));
  await pass();
  expect(line()).toBe('Start day removed.');
  reads = [items(item({ start_day: '2026-12-07', start_day_version: 3, start_day_changed: true }))];
  view.rerender(<Card gaps={[{}]} />);
  await pass();
  expect(line()).toBe('Start day: December 7, 2026 (changed).');

  writes = [refused(400, 'START_DAY_IN_FUTURE', 'Pick a day that is not in the future.')];
  await saveDay('2027-01-01');
  expect(line()).toMatch(/^Pick a day/);
  view.rerender(<Card athleteId="ath-2" gaps={[]} />);
  await pass();
  view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
  await pass();
  expect(line()).toBe('Start day: December 7, 2026 (changed).');
});

test('a day being typed survives a failed read for another gap, and after a removal the date field has the focus', async () => {
  reads = [items(item({ start_day: '2026-12-05', start_day_version: 1 }), item({ gap_id: 'gap-2', change_pending: true })), 'dropped',
    items(item({ start_day: '2026-12-05', start_day_version: 1 }))];
  await show();
  fireEvent.change(field(), { target: { value: '2026-12-08' } });
  await pass(3_000);
  expect(screen.queryByLabelText('First day the work was done: Load up')).toBeNull();
  await pass(6_000);
  expect(field().value).toBe('2026-12-08');

  reads = [items(item({ start_day_version: 2 }))];
  writes = [applied(null, 2)];
  const remove = screen.getByRole('button', { name: 'Remove start day: Load up' });
  remove.focus();
  fireEvent.click(remove);
  await pass();
  expect(field()).toHaveFocus();
});

test('no string on the control uses a word the design bars (4.5)', () => {
  const source = readFileSync(join(__dirname, 'GapStartDay.tsx'), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  expect(source).toContain('Couldn’t confirm the change');
  expect(source).not.toMatch(/\b(worked|didn['’]t work|failed|regressed|declined|no effect|ineffective|proved|caused)\b/i);
});

test('two gaps: a change on one leaves the other as it is', async () => {
  reads = [items(item(), item({ gap_id: 'gap-2', start_day: '2026-12-04', start_day_version: 1 }))];
  writes = ['dropped'];
  await show();
  await saveDay();
  const [first, second] = screen.getAllByRole('status').map((status) => status.textContent);
  expect(first).toBe('Reading...');
  expect(second).toMatch(/December 4/);
  expect(screen.getByLabelText('First day the work was done: Second')).toBeEnabled();
});

test('nothing is offered for a gap the server did not list, and with no gaps nothing is asked', async () => {
  reads = [items(item({ can_record_start_day: false }))];
  await show();
  expect(screen.queryByText('First day the work was done')).toBeNull();
  expect(sessions).toBe(0);
  cleanup();
  readUrls = [];
  await show({ gaps: [] });
  expect(readUrls).toEqual([]);
});

test('when the page cannot tell who is signed in, or make a request id, it says which, and saves nothing', async () => {
  account = null;
  await show();
  expect(field()).toBeDisabled();
  expect(line()).toMatch(/^This page could not check who is signed in/);
  cleanup();

  account = ME;
  Object.defineProperty(globalThis.crypto, 'randomUUID', { configurable: true, value: undefined });
  const getRandomValues = globalThis.crypto.getRandomValues;
  Object.defineProperty(globalThis.crypto, 'getRandomValues', { configurable: true, value: undefined });
  await show();
  expect(field()).toBeDisabled();
  expect(line()).toBe('This browser cannot save a start day. Use a newer one.');
  Object.defineProperty(globalThis.crypto, 'getRandomValues', { configurable: true, value: getRandomValues });
});

describe('a change with no answer, after a reload (design section 3)', () => {
  /** What a reload is to this control: a new mount over the same sessionStorage. */
  async function reload() {
    cleanup();
    return show();
  }
  const kept = () => Object.entries({ ...window.sessionStorage });

  test('the record holds only the listed fields, under a tag that is not the account id, and a definite answer clears it', async () => {
    let answer!: (reply: { status: number; body: unknown }) => void;
    writes = [new Promise((resolve) => { answer = resolve; })];
    await show();
    await saveDay();
    expect(kept()).toHaveLength(1);
    const [key, value] = kept()[0];
    expect(Object.keys(JSON.parse(value)).sort()).toEqual(['day', 'expected_start_day_version', 'gap_id', 'request_id', 'sent_at']);
    expect(key + value).not.toContain(ME);
    expect(key).toMatch(/^ppbf\.gapStartDay\.[0-9a-f]{64}\.ath-1\/gap-1$/);
    await act(async () => { answer(await (applied('2026-12-05') as { status: number; body: unknown })); });
    expect(kept()).toEqual([]);
  });

  test.each([['a correction', '2026-12-05'], ['a removal', null]])('%s is said to be unconfirmed, and the same request is sent again', async (_name, day) => {
    reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
    writes = ['dropped'];
    await show();
    if (day === null) {
      fireEvent.click(screen.getByRole('button', { name: 'Remove start day: Load up' }));
      await pass();
    } else await saveDay(day);

    let answer!: (reply: { status: number; body: unknown }) => void;
    writes = [new Promise((resolve) => { answer = resolve; })];
    await reload();
    expect(line()).toBe('An earlier change to this start day was not confirmed. Sending it again...');
    expect(document.body.textContent).not.toContain('December 2');
    expect(field()).toBeDisabled();
    expect(field().value).toBe('');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);

    reads = [items(item({ start_day: day, start_day_version: 2, start_day_changed: true }))];
    await act(async () => { answer(await (applied(day, 2) as { status: number; body: unknown })); });
    expect(line()).toBe(day === null ? 'Start day removed.' : 'Start day: December 5, 2026 (changed).');
    expect(kept()).toEqual([]);
  });

  test('still no answer: the coach can send it again, or check the stored day, which lets the change go', async () => {
    reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
    writes = ['dropped'];
    await show();
    await saveDay();
    await reload();
    // Sent once by itself, under the same request id, and then it is the coach's choice.
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(line()).toBe('Couldn’t confirm the change. Reload to check.');
    await pass(120_000);
    expect(sent).toHaveLength(2);
    const before = sent.length;
    writes = ['hangs'];
    fireEvent.click(screen.getByRole('button', { name: 'Send it again: Load up' }));
    await pass();
    expect(sent).toHaveLength(before + 1);
    expect(sent[before]).toEqual(sent[0]);
    expect(line()).toBe('An earlier change to this start day was not confirmed. Sending it again...');
    expect(screen.queryByRole('button', { name: /^Check the stored day/ })).toBeNull();
    await pass(120_000);
    expect(sent).toHaveLength(before + 1);

    fireEvent.click(screen.getByRole('button', { name: 'Check the stored day: Load up' }));
    await pass();
    expect(line()).toBe('Start day: December 2, 2026.');
    expect(field()).toBeEnabled();
    const settled = sent.length;
    await reload();
    expect(sent).toHaveLength(settled);
    expect(line()).toBe('Start day: December 2, 2026.');
  });

  test('a resumed change that meets a newer day says the earlier change was not saved', async () => {
    writes = ['dropped'];
    await show();
    await saveDay();
    writes = [refused(409, 'START_DAY_VERSION_CONFLICT')];
    reads = [items(item({ start_day: '2026-12-08', start_day_version: 1 }))];
    await reload();
    expect(line()).toBe('An earlier change to this start day was not saved, because the day was changed after it. Check it and save again. Start day: December 8, 2026.');
    expect(kept()).toEqual([]);
  });

  test('an answer that lands after the page was left clears its own record, and never a newer change’s', async () => {
    const answers: Array<(reply: { status: number; body: unknown }) => void> = [];
    const later = () => new Promise<{ status: number; body: unknown }>((resolve) => { answers.push(resolve); });
    writes = [later(), later(), later()];
    await show();
    await saveDay();
    cleanup();
    expect(kept()).toHaveLength(1);
    await act(async () => { answers[0]({ status: 200, body: { status: 'applied', start_day: '2026-12-05', start_day_version: 1 } }); });
    expect(kept()).toEqual([]);

    await show();
    await saveDay();
    const newer = JSON.stringify({ ...JSON.parse(kept()[0][1]), request_id: 'a-newer-change' });
    window.sessionStorage.setItem(kept()[0][0], newer);
    cleanup();
    await act(async () => { answers[1]({ status: 200, body: { status: 'applied', start_day: '2026-12-05', start_day_version: 1 } }); });
    expect(kept().map(([, value]) => value)).toEqual([newer]);
  });

  describe('Check the stored day keeps the change until that day has been read (SD-08)', () => {
    const offers = () => [/^Send it again/, /^Check the stored day/].map((name) => screen.queryByRole('button', { name }) !== null);
    const check = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Check the stored day: Load up' }));
      await pass();
    };
    async function held() {
      reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
      writes = ['dropped'];
      await show();
      await saveDay();
      const view = await reload();
      expect(offers()).toEqual([true, true]);
      return view;
    }

    test('every read fails: the record and both offers stay, and a reload still recovers the change', async () => {
      await held();
      const before = kept();
      reads = ['dropped'];
      await check();
      expect(kept()).toEqual(before);
      await pass(6_000);
      expect(kept()).toEqual(before);
      const count = sent.length;
      writes = [applied('2026-12-05', 2)];
      reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 })), items(item({ start_day: '2026-12-05', start_day_version: 2 }))];
      await reload();
      expect(sent).toHaveLength(count + 1);
      expect(sent[count]).toEqual(sent[0]);
      expect(line()).toBe('Start day: December 5, 2026.');
      expect(kept()).toEqual([]);
    });

    test('after a failed check, without a reload: both offers work on the kept change', async () => {
      await held();
      reads = ['dropped'];
      await check();
      await pass(6_000);
      expect(line()).toBe('Couldn’t confirm the change. Reload to check.');
      expect(offers()).toEqual([true, true]);
      const count = sent.length;
      fireEvent.click(screen.getByRole('button', { name: 'Send it again: Load up' }));
      await pass();
      expect(sent).toHaveLength(count + 1);
      expect(sent[count]).toEqual(sent[0]);
      reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
      await check();
      expect(line()).toBe('Start day: December 2, 2026.');
      expect(kept()).toEqual([]);
    });

    test('while the server still has a change open: said so, and nothing is let go until the day is known', async () => {
      await held();
      reads = [items(item({ change_pending: true, start_day_version: 1 }))];
      await check();
      expect(line()).toBe('A start-day change is pending confirmation.');
      expect(field()).toBeDisabled();
      expect(offers()).toEqual([true, true]);
      expect(kept()).toHaveLength(1);
      reads = [items(item({ start_day: '2026-12-05', start_day_version: 2, start_day_changed: true }))];
      await check();
      expect(line()).toBe('Start day: December 5, 2026 (changed).');
      expect(kept()).toEqual([]);
      expect(field()).toBeEnabled();
    });

    test.each([['staying', false], ['leaving and coming back', true]])('a check that found a change open is finished by the page’s own next read (%s)', async (_name, leaves) => {
      const view = await held();
      const count = sent.length;
      const open = items(item({ change_pending: true, start_day_version: 1 }));
      reads = [open];
      await check();
      if (leaves) {
        view.rerender(<Card athleteId="ath-2" gaps={[]} />);
        await pass();
        view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
        await pass();
      }
      expect(line()).toBe('A start-day change is pending confirmation.');
      expect(kept()).toHaveLength(1);
      reads = [items(item({ start_day: '2026-12-05', start_day_version: 2 }))];
      await pass(3_000);
      expect(line()).toBe('Start day: December 5, 2026.');
      expect(field()).toBeEnabled();
      expect(offers()).toEqual([false, false]);
      expect(kept()).toEqual([]);
      expect(sent).toHaveLength(count);
    });

    test('pressed just after coming back, before that visit’s read has landed: it only looks, and nothing is sent', async () => {
      const view = await held();
      view.rerender(<Card athleteId="ath-2" gaps={[]} />);
      await pass();
      reads = ['hangs', items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
      view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
      await pass();
      const count = sent.length;
      await check();
      expect(sent).toHaveLength(count);
      expect(line()).toBe('Start day: December 2, 2026.');
      expect(kept()).toEqual([]);
    });

    /** Both gaps hold an unconfirmed change; the coach has just come back, and the page's own read is still out. */
    async function bothHeldAndBack(whileAway: () => void) {
      const both = items(item({ start_day_version: 1 }), item({ gap_id: 'gap-2' }));
      reads = [both];
      writes = ['dropped'];
      const view = await show();
      await saveDay();
      fireEvent.change(screen.getByLabelText('First day the work was done: Second'), { target: { value: '2026-12-06' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save start day: Second' }));
      await pass(120_000);
      expect(kept()).toHaveLength(2);
      view.rerender(<Card athleteId="ath-2" gaps={[]} />);
      await pass();
      whileAway();
      view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
      await pass();
      return both;
    }

    test('pressed for one gap before the visit’s read has landed: its read sends no other gap’s change', async () => {
      let land: (reply: { status: number; body: unknown }) => void = () => {};
      const both = await bothHeldAndBack(() => { reads = ['hangs', new Promise((resolve) => { land = resolve; }), 'hangs']; });
      const count = sent.length;
      await check();
      const before = readUrls.length;
      land(both as { status: number; body: unknown });
      await pass();
      // The check has its answer, and the page has begun its own read again: still nothing sent.
      expect(sent).toHaveLength(count);
      expect(field()).toBeEnabled();
      expect(readUrls).toHaveLength(before + 1);
      expect(kept()).toHaveLength(1);
    });

    test('the read a check displaced is made again, and recovers the other gap’s change once', async () => {
      await bothHeldAndBack(() => { reads = ['hangs', items(item({ start_day_version: 1 }), item({ gap_id: 'gap-2' }))]; });
      const count = sent.length;
      await check();
      await pass(60_000);
      expect(sent.slice(count).map((body) => body.gap_id)).toEqual(['gap-2']);
    });

    test.each<[string, Reply]>([['is dropped', 'dropped'], ['hangs', 'hangs']])('the read made after a check %s: the day the check read, and its control, stay', async (_name, failure) => {
      const both = items(item({ start_day: '2026-12-02', start_day_version: 1 }), item({ gap_id: 'gap-2' }));
      await bothHeldAndBack(() => { reads = ['hangs', both, failure]; });
      await check();
      const before = readUrls.length;
      await pass(120_000);
      expect(before).toBeGreaterThan(2);
      // The failed read is said, and the day the check read stays on the control, also through the retries.
      expect(readUrls.length).toBeGreaterThan(before);
      expect(notice()).toBe(FAILED);
      expect(screen.getAllByRole('status')[0]).toHaveTextContent('Start day: December 2, 2026.');
      expect(field()).toBeEnabled();
    });

    test('a refusal of the read made after a check does take the days away', async () => {
      await bothHeldAndBack(() => { reads = ['hangs', items(item({ start_day_version: 1 }), item({ gap_id: 'gap-2' })), refused(404)]; });
      await check();
      expect(notice()).toBe(FAILED);
    });

    test('after the visit’s own read failed, a check reads once and sends no other gap’s change', async () => {
      await bothHeldAndBack(() => { reads = ['dropped', items(item({ start_day_version: 1 }), item({ gap_id: 'gap-2' }))]; });
      const [count, before] = [sent.length, readUrls.length];
      await check();
      await pass(60_000);
      expect(readUrls).toHaveLength(before + 1);
      expect(sent).toHaveLength(count);
      expect(kept()).toHaveLength(1);
    });

    test('a check that takes the place of a later read of the page, its changes already sent again, reads once', async () => {
      const view = await held();
      reads = ['hangs', items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
      view.rerender(<Card athleteId="ath-1" gaps={[{}, {}]} />);
      await pass();
      const before = readUrls.length;
      await check();
      await pass(60_000);
      expect(readUrls).toHaveLength(before + 1);
      expect(screen.getAllByRole('status')[0]).toHaveTextContent('Start day: December 2, 2026.');
    });

    test('left during a check that displaced the visit’s read: nothing more is read for the athlete left', async () => {
      const view = await held();
      view.rerender(<Card athleteId="ath-2" gaps={[]} />);
      await pass();
      reads = ['hangs'];
      view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
      await pass();
      await check();
      const before = readUrls.length;
      view.rerender(<Card athleteId="ath-2" gaps={[]} />);
      await pass(60_000);
      expect(readUrls).toHaveLength(before);
    });

    test('once the visit’s changes have been sent again, a check brings no further read', async () => {
      await held();
      reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
      const before = readUrls.length;
      await check();
      await pass(60_000);
      expect(readUrls).toHaveLength(before + 1);
    });

    test('when its reads all fail, the page’s own read does not send the change the coach asked to check', async () => {
      const both = items(item({ start_day_version: 1 }), item({ gap_id: 'gap-2' }));
      await bothHeldAndBack(() => { reads = ['hangs', ...READ_BACK_WAITS_MS.map((): Reply => 'dropped'), both]; });
      const count = sent.length;
      await check();
      await pass(60_000);
      expect(sent.slice(count).map((body) => body.gap_id)).toEqual(['gap-2']);
      expect(screen.getByRole('button', { name: 'Send it again: Load up' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Check the stored day: Load up' })).toBeInTheDocument();
      expect(kept()).toHaveLength(2);
    });

    test('its retry does not carry over to a later visit: that visit’s own read is the only one', async () => {
      const view = await held();
      reads = ['dropped'];
      await check();
      view.rerender(<Card athleteId="ath-2" gaps={[]} />);
      await pass();
      reads = ['hangs', items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
      view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
      await pass();
      const [count, readCount] = [sent.length, readUrls.length];
      await pass(6_000);
      expect(sent).toHaveLength(count);
      expect(readUrls).toHaveLength(readCount);
      expect(kept()).toHaveLength(1);
    });

    test('with no day readable, a check in progress says it is reading, and offers nothing meanwhile', async () => {
      await held();
      reads = ['dropped'];
      await check();
      expect(screen.queryByLabelText('First day the work was done: Load up')).toBeNull();
      expect(line()).toBe('Reading...');
      expect(offers()).toEqual([false, false]);
    });

    test('a check from an earlier visit lets go of nothing that was sent again since', async () => {
      const view = await held();
      reads = ['dropped'];
      await check();
      view.rerender(<Card athleteId="ath-2" gaps={[]} />);
      await pass();
      const open = items(item({ change_pending: true, start_day_version: 1 }));
      reads = [open];
      writes = [refused(503)];
      view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
      await pass();
      // The old check wakes and reads a change still open; a later read finds none.
      await pass(2_000);
      reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
      await pass(30_000);
      expect(kept()).toHaveLength(1);
      expect(offers()).toEqual([true, true]);
    });

    test('sending it again takes over from a check that is waiting: that check lets nothing go', async () => {
      await held();
      reads = [items(item({ change_pending: true, start_day_version: 1 }))];
      await check();
      writes = ['dropped'];
      fireEvent.click(screen.getByRole('button', { name: 'Send it again: Load up' }));
      await pass();
      reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
      await pass(30_000);
      expect(line()).toBe('Couldn’t confirm the change. Reload to check.');
      expect(kept()).toHaveLength(1);
    });

    test('left and come back during a check: the kept change is sent again, and the old check settles nothing', async () => {
      const view = await held();
      reads = ['dropped'];
      await check();
      view.rerender(<Card athleteId="ath-2" gaps={[]} />);
      await pass();
      reads = [items(item({ start_day: '2026-12-02', start_day_version: 1 }))];
      writes = ['hangs'];
      const count = sent.length;
      view.rerender(<Card athleteId="ath-1" gaps={[{}]} />);
      await pass();
      expect(sent).toHaveLength(count + 1);
      await pass(6_000);
      expect(line()).toMatch(/^An earlier change/);
      expect(kept()).toHaveLength(1);
    });
  });

  test('it is sent once for the visit, however often the page reads again while it is open', async () => {
    writes = ['dropped'];
    await show();
    await saveDay();
    reads = [items(item({ change_pending: true }))];
    const view = await reload();
    expect(sent).toHaveLength(2);
    await pass(60_000);
    view.rerender(<Card gaps={[{}]} />);
    await pass();
    expect(readUrls.length).toBeGreaterThan(4);
    expect(sent).toHaveLength(2);
  });

  test('a refusal of the resumed send settles nothing: the original may still land', async () => {
    writes = ['dropped'];
    await show();
    await saveDay();
    writes = [refused(400, 'START_DAY_IN_FUTURE')];
    await reload();
    expect(line()).toBe('Couldn’t confirm the change. Reload to check.');
    expect(kept()).toHaveLength(1);
  });

  test('two gaps each keep their own record, and both are sent again', async () => {
    reads = [items(item(), item({ gap_id: 'gap-2' }))];
    writes = ['dropped'];
    await show();
    await saveDay('2026-12-05');
    fireEvent.change(screen.getByLabelText('First day the work was done: Second'), { target: { value: '2026-12-06' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save start day: Second' }));
    await pass();
    expect(kept()).toHaveLength(2);
    await reload();
    expect(sent.slice(2).map((body) => [body.gap_id, body.day]).sort()).toEqual([['gap-1', '2026-12-05'], ['gap-2', '2026-12-06']]);
  });

  test('a different account drops it and sends nothing; a sign-in that only ended keeps it', async () => {
    writes = ['dropped'];
    await show();
    await saveDay();
    reads = [refused(401)];
    await reload();
    expect(kept()).toHaveLength(1);
    reads = [items(item())];
    account = 'acct-made-up-2';
    await reload();
    await pass(120_000);
    expect(sent).toHaveLength(1);
    expect(kept()).toEqual([]);
  });

  test('a record that cannot be read, or for a gap no longer listed, is dropped and not sent', async () => {
    writes = ['dropped'];
    await show();
    await saveDay();
    const [key, value] = kept()[0];
    reads = [items(item({ gap_id: 'gap-2' }))];
    await reload();
    expect(kept()).toEqual([]);
    reads = [items(item())];
    for (const bad of ['not json', JSON.stringify({ ...JSON.parse(value), request_id: 5 })]) {
      window.sessionStorage.setItem(key, bad);
      await reload();
      expect(kept()).toEqual([]);
    }
    expect(sent).toHaveLength(1);
  });

  test('with storage or the tag unavailable the save is still sent', async () => {
    const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
    await show();
    await saveDay();
    expect(sent).toHaveLength(1);
    setItem.mockRestore();
    cleanup();
    Object.defineProperty(globalThis.crypto, 'subtle', { configurable: true, value: undefined });
    await show();
    await saveDay();
    expect(sent).toHaveLength(2);
    expect(kept()).toEqual([]);
  });
});
