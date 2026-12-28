/**
 * @jest-environment jsdom
 */

// The browser's door to /api/pilot/teach-shadow/labelling-mode (PUNCH-1 4b).
// What this pins: only the server saying "labelling, ending later" draws the
// labelling view; every other answer either falls to the page's ordinary gate
// or to a retry. And the PIN goes in the PUT body only.

import { subscribeSessionChange } from '@/src/lib/sessionChanged';

import {
  endLabellingMode,
  leaveLabelling,
  localEndMs,
  minutesLeft,
  readLabellingMode,
  startLabellingMode,
  switchLabeller,
} from './labellingModeClient';

interface Call {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

const calls: Call[] = [];

function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(headers),
      json: async () => body,
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

const NOW = Date.parse('2026-12-05T16:00:00Z');

beforeEach(() => {
  calls.length = 0;
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  jest.restoreAllMocks();
});

const LABELLING = {
  mode: 'labelling',
  display_name: 'Coach Sample',
  ends_at: '2026-12-05T16:40:00.000Z',
  picker: [
    { account_id: 'acct-1', display_name: 'Coach Sample' },
    { account_id: 'acct-2', display_name: 'Coach Other' },
  ],
};

describe('readLabellingMode', () => {
  test('a live labelling mode reads as labelling, with the picker and the end time', async () => {
    answer(200, LABELLING);
    const read = await readLabellingMode();
    expect(read).toEqual({
      kind: 'labelling',
      state: {
        displayName: 'Coach Sample',
        endsAtLocalMs: Date.parse(LABELLING.ends_at),
        picker: LABELLING.picker,
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/\/api\/pilot\/teach-shadow\/labelling-mode$/);
    expect(calls[0].init?.method ?? 'GET').toBe('GET');
  });

  test('a full session, a 401 and a 403 read as not labelling', async () => {
    answer(200, { mode: 'full' });
    await expect(readLabellingMode()).resolves.toEqual({ kind: 'not_labelling' });
    answer(401, { error: 'Unauthorized' });
    await expect(readLabellingMode()).resolves.toEqual({ kind: 'not_labelling' });
    answer(403, { error: 'Forbidden' });
    await expect(readLabellingMode()).resolves.toEqual({ kind: 'not_labelling' });
  });

  test('a 200 that does not say labelling is not labelling', async () => {
    answer(200, { ok: true });
    await expect(readLabellingMode()).resolves.toEqual({ kind: 'not_labelling' });
  });

  test('an end time already past is not labelling, even if the server said so', async () => {
    answer(200, { ...LABELLING, ends_at: '2026-12-05T15:59:59.000Z' });
    await expect(readLabellingMode()).resolves.toEqual({ kind: 'not_labelling' });
  });

  test('a server error, a broken body or no network is an error, never labelling', async () => {
    answer(500, { error: 'boom' });
    await expect(readLabellingMode()).resolves.toEqual({ kind: 'error' });
    answer(200, { mode: 'labelling', picker: [] });
    await expect(readLabellingMode()).resolves.toEqual({ kind: 'error' });
    answer(200, { ...LABELLING, ends_at: 'not a time' });
    await expect(readLabellingMode()).resolves.toEqual({ kind: 'error' });
    global.fetch = jest.fn(async () => {
      throw new TypeError('network');
    }) as unknown as typeof fetch;
    await expect(readLabellingMode()).resolves.toEqual({ kind: 'error' });
  });

  test('the end time moves onto this device clock by the Date header', async () => {
    // The server's clock reads 15:50 while this tablet reads 16:00: the tablet is ten minutes ahead.
    answer(200, LABELLING, { date: 'Sat, 05 Dec 2026 15:50:00 GMT' });
    const read = await readLabellingMode();
    expect(read.kind).toBe('labelling');
    if (read.kind === 'labelling') {
      expect(read.state.endsAtLocalMs).toBe(Date.parse('2026-12-05T16:50:00Z'));
    }
  });

  test("a tablet clock that runs behind still stops drawing when the server's hour is up", async () => {
    // The server's clock reads 16:39:30, 30 seconds before the end; the tablet reads 16:00.
    answer(200, LABELLING, { date: 'Sat, 05 Dec 2026 16:39:30 GMT' });
    const read = await readLabellingMode();
    expect(read.kind).toBe('labelling');
    if (read.kind === 'labelling') expect(read.state.endsAtLocalMs - NOW).toBe(30_000);
  });

  test('picker entries without a name or id are dropped', async () => {
    answer(200, { ...LABELLING, picker: [{ account_id: 'acct-1' }, { display_name: 'x' }, LABELLING.picker[1]] });
    const read = await readLabellingMode();
    expect(read.kind === 'labelling' && read.state.picker).toEqual([LABELLING.picker[1]]);
  });
});

describe('localEndMs and minutesLeft', () => {
  test('no readable Date header uses the end time as sent', () => {
    expect(localEndMs('2026-12-05T16:40:00Z', null, NOW)).toBe(Date.parse('2026-12-05T16:40:00Z'));
    expect(localEndMs('2026-12-05T16:40:00Z', 'garbage', NOW)).toBe(Date.parse('2026-12-05T16:40:00Z'));
    expect(localEndMs('nope', null, NOW)).toBeNull();
  });

  test('minutes left round up and never go below zero', () => {
    expect(minutesLeft(NOW + 60_000, NOW)).toBe(1);
    expect(minutesLeft(NOW + 60_001, NOW)).toBe(2);
    expect(minutesLeft(NOW + 1, NOW)).toBe(1);
    expect(minutesLeft(NOW - 5_000, NOW)).toBe(0);
  });
});

describe('writes', () => {
  test('switchLabeller sends the PIN in the PUT body only, never in the address', async () => {
    answer(200, { ok: true, ends_at: LABELLING.ends_at });
    await expect(switchLabeller('acct-2', '4821')).resolves.toEqual({ ok: true, error: null, status: 200 });
    expect(calls[0].init?.method).toBe('PUT');
    expect(calls[0].url).not.toContain('4821');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ account_id: 'acct-2', pin: '4821' });
  });

  test("a refused switch carries the server's own words", async () => {
    answer(403, { error: 'That name and PIN do not match' });
    await expect(switchLabeller('acct-2', '0000')).resolves.toEqual({
      ok: false,
      error: 'That name and PIN do not match',
      status: 403,
    });
    answer(429, { error: 'Too many PIN attempts. Wait a moment and try again' });
    await expect(switchLabeller('acct-2', '0000')).resolves.toEqual({
      ok: false,
      error: 'Too many PIN attempts. Wait a moment and try again',
      status: 429,
    });
  });

  test('start is a POST and end is a DELETE, with no body', async () => {
    answer(200, { ok: true });
    await startLabellingMode();
    await endLabellingMode();
    expect(calls.map((call) => call.init?.method)).toEqual(['POST', 'DELETE']);
    expect(calls.every((call) => call.init?.body === undefined)).toBe(true);
  });

  test('a 200 without ok, or no network, is not a success', async () => {
    answer(200, {});
    await expect(startLabellingMode()).resolves.toEqual({ ok: false, error: null, status: 200 });
    global.fetch = jest.fn(async () => {
      throw new TypeError('network');
    }) as unknown as typeof fetch;
    await expect(endLabellingMode()).resolves.toEqual({ ok: false, error: null, status: null });
  });

  test("a 401 says this device's labelling session is gone, so the page can leave", async () => {
    answer(401, { error: 'Unauthorized' });
    await expect(switchLabeller('acct-2', '4821')).resolves.toEqual({ ok: false, error: 'Unauthorized', status: 401 });
    await expect(endLabellingMode()).resolves.toEqual({ ok: false, error: 'Unauthorized', status: 401 });
  });
});

// Start, switch and end rewrite the session cookie, and a switch hands the
// device to another person: whatever shows a name has to ask again.
describe('labelling mode says the session changed', () => {
  const told = jest.fn();
  let off: () => void;
  beforeEach(() => {
    told.mockClear();
    off = subscribeSessionChange(told);
  });
  afterEach(() => off());

  const writes: Array<[string, () => Promise<unknown>]> = [
    ['start', () => startLabellingMode()],
    ['switch', () => switchLabeller('acct-2', '1234')],
    ['end', () => endLabellingMode()],
  ];

  test.each(writes)('%s: before the request answers, and again when it does', async (_name, write) => {
    answer(200, { ok: true });
    const done = write();
    expect(told).toHaveBeenCalledTimes(1);
    await done;
    expect(told).toHaveBeenCalledTimes(2);
  });

  test.each(writes)('%s: the same when it is refused', async (_name, write) => {
    answer(403, { error: 'no' });
    await write();
    expect(told).toHaveBeenCalledTimes(2);
  });

  test('leaving the page says so too, for a mode that ran out', () => {
    // jsdom cannot navigate; it only logs that it was asked to.
    jest.spyOn(console, 'error').mockImplementation(() => {});
    leaveLabelling();
    expect(told).toHaveBeenCalledTimes(1);
  });
});
