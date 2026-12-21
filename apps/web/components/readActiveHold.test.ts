// HOLDREAD-1 follow-up: the one hold read (components/clearanceReading.ts): never cached, a 401 or 403 is its own error, a read that never answers fails,
// and a wrong shape or another child's hold is a failure, never "no hold".
import { HOLD_READ_TIMEOUT_MS, HoldReadRefused, readActiveHold } from './clearanceReading';

const HOLD = {
  hold_id: 'h-1',
  athlete_id: 'ath-1',
  status: 'active',
  scope: 'all_training',
  athlete_explanation: 'Rest the hand.',
  lift_condition_text: 'A doctor clears it.',
};

const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  (global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});
afterEach(() => { jest.useRealTimers(); });

const answer = (status: number, body: unknown) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body } as Response);

describe('readActiveHold', () => {
  it('asks for no cache and reads one athlete\'s active holds', async () => {
    fetchMock.mockReturnValue(answer(200, { ok: true, holds: [HOLD] }));
    const hold = await readActiveHold('ath-1');
    expect(hold).toMatchObject({ hold_id: 'h-1' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/api/pilot/training-holds?athlete_id=ath-1&status=active');
    expect(init).toMatchObject({ method: 'GET', credentials: 'include', cache: 'no-store' });
    expect(init.signal).toBeDefined();
  });

  it('an empty list is "no hold" (the only array that is)', async () => {
    fetchMock.mockReturnValue(answer(200, { ok: true, holds: [] }));
    expect(await readActiveHold('ath-1')).toBeNull();
  });

  it.each([401, 403])('a %s is a HoldReadRefused carrying the status, never "no hold"', async (status) => {
    fetchMock.mockReturnValue(answer(status, { error: 'x' }));
    const error = await readActiveHold('ath-1').catch((caught) => caught);
    expect(error).toBeInstanceOf(HoldReadRefused);
    expect((error as HoldReadRefused).status).toBe(status);
  });

  it.each([404, 500, 503])('a %s is an ordinary failure (not a refusal)', async (status) => {
    fetchMock.mockReturnValue(answer(status, {}));
    const error = await readActiveHold('ath-1').catch((caught) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(HoldReadRefused);
  });

  it.each([
    ['not ok', { ok: false, holds: [] }],
    ['no holds array', { ok: true }],
    ['null body', null],
    ['an entry that is not a hold', { ok: true, holds: [{}] }],
    ['another child\'s hold', { ok: true, holds: [{ ...HOLD, athlete_id: 'ath-2' }] }],
    ['a lifted hold', { ok: true, holds: [{ ...HOLD, status: 'lifted' }] }],
  ])('a wrong shape (%s) is a failure, never "no hold"', async (_label, body) => {
    fetchMock.mockReturnValue(answer(200, body));
    await expect(readActiveHold('ath-1')).rejects.toThrow('Unable to read this athlete');
  });

  it('a read that never answers fails after the timeout (it does not hang)', async () => {
    jest.useFakeTimers();
    fetchMock.mockImplementation((_url: string, init: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    const settled = readActiveHold('ath-1').then(() => 'resolved', (error: Error) => error.name);
    jest.advanceTimersByTime(HOLD_READ_TIMEOUT_MS + 1);
    expect(await settled).toBe('AbortError');
  });
});
