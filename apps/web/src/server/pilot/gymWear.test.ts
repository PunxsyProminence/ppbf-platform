import { clearGymWear, gymDatesChanged, gymWearToday } from './gymWear';
import { listPhases } from './programPhases';

jest.mock('./programPhases', () => ({ listPhases: jest.fn() }));
const read = listPhases as jest.Mock;
const WINTER = { phase_id: 'winter', started_on: '2026-01-01', ended_on: '2026-01-11' };
const at = (when: string) => ({ now: () => Date.parse(when), databaseConfigured: true });
const landed = () => new Promise((done) => { setImmediate(done); });

beforeEach(() => { clearGymWear(); read.mockReset(); });

it('the first pages after a start wait for the dates of the operating gym, read once for all of them', async () => {
  read.mockReturnValue(landed().then(() => [WINTER]));
  expect(await Promise.all([gymWearToday(at('2026-01-06T17:00:00Z')), gymWearToday(at('2026-01-06T17:00:00Z'))])).toEqual([0.5, 0.5]);
  expect(await gymWearToday(at('2026-01-06T17:00:01Z'))).toBe(0.5);
  expect(read.mock.calls).toEqual([['punxsy_prominence']]);
});

it('asks again after a minute, once, and answers with what it has meanwhile', async () => {
  read.mockResolvedValueOnce([WINTER]);
  void gymWearToday(at('2026-01-06T17:00:00Z'));
  await landed();
  read.mockReturnValueOnce(landed().then(() => [{ ...WINTER, ended_on: '2026-01-21' }]));
  expect(await gymWearToday(at('2026-01-06T17:00:59Z'))).toBe(0.5);
  expect(read).toHaveBeenCalledTimes(1);
  expect(await gymWearToday(at('2026-01-06T17:01:00Z'))).toBe(0.5);
  void gymWearToday(at('2026-01-06T17:01:00Z'));
  expect(read).toHaveBeenCalledTimes(2);
  await landed();
  expect(await gymWearToday(at('2026-01-06T17:01:01Z'))).toBe(0.25);
});

it('keeps the last dates when they cannot be read, does not ask on every page, and never throws', async () => {
  read.mockRejectedValueOnce(new Error('no database'));
  expect(await gymWearToday(at('2026-01-06T17:00:00Z'))).toBe(0);
  await landed();
  expect(await gymWearToday(at('2026-01-06T17:00:10Z'))).toBe(0);
  expect(read).toHaveBeenCalledTimes(1);
  read.mockResolvedValueOnce([WINTER]);
  void gymWearToday(at('2026-01-06T17:01:10Z'));
  await landed();
  read.mockRejectedValueOnce(new Error('no database'));
  void gymWearToday(at('2026-01-06T17:03:00Z'));
  await landed();
  expect(await gymWearToday(at('2026-01-06T17:03:01Z'))).toBe(0.5);
});

it("goes by the gym's day, not by the clock in Greenwich", async () => {
  read.mockResolvedValue([WINTER]);
  void gymWearToday(at('2026-01-07T04:59:00Z'));
  await landed();
  expect(await gymWearToday(at('2026-01-07T04:59:00Z'))).toBe(0.5); // still the evening of the 6th in Punxsutawney
  expect(await gymWearToday(at('2026-01-07T05:01:00Z'))).toBe(0.6);
});

it('a database that never answers holds the first page for two and a half seconds and no other, and is asked again after a minute', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  try {
    read.mockReturnValue(new Promise(() => {}));
    let share: number | null = null;
    void gymWearToday(at('2026-01-06T17:00:00Z')).then((one) => { share = one; });
    jest.advanceTimersByTime(2_400);
    await landed();
    expect(share).toBeNull();
    jest.advanceTimersByTime(200);
    await landed();
    expect(share).toBe(0);
    for (const [when, times] of [['17:00:03', 1], ['17:00:59', 1], ['17:01:00', 2], ['17:01:30', 2], ['17:30:00', 3]] as const) {
      expect(await gymWearToday(at(`2026-01-06T${when}Z`))).toBe(0);
      expect([when, read.mock.calls.length]).toEqual([when, times]);
    }
    // Whoever saves a date is not held for longer either.
    let saved = false;
    void gymDatesChanged(at('2026-01-06T17:30:00Z')).then(() => { saved = true; });
    jest.advanceTimersByTime(2_600);
    await landed();
    expect(saved).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  } finally { jest.useRealTimers(); }
});

it('holds no page after the first: a slow read goes on behind it', async () => {
  read.mockResolvedValueOnce([WINTER]);
  await gymWearToday(at('2026-01-06T17:00:00Z'));
  read.mockReturnValueOnce(new Promise(() => {}));
  expect(await gymWearToday(at('2026-01-06T17:05:00Z'))).toBe(0.5);
  expect(read).toHaveBeenCalledTimes(2);
});

it('is right on the very next page after a save: the one who saved waits for it', async () => {
  read.mockResolvedValueOnce([]);
  await gymWearToday(at('2026-01-06T17:00:00Z'));
  read.mockReturnValueOnce(landed().then(() => [WINTER]));
  await gymDatesChanged(at('2026-01-06T17:00:05Z'));
  expect(await gymWearToday(at('2026-01-06T17:00:05Z'))).toBe(0.5);
  read.mockRejectedValueOnce(new Error('no database'));
  await expect(gymDatesChanged(at('2026-01-06T17:00:07Z'))).resolves.toBeUndefined();
  expect(await gymWearToday(at('2026-01-06T17:00:08Z'))).toBe(0.5);
});

it('has one read running at a time: saves that come meanwhile are followed by one more, and that one counts', async () => {
  const done: ((phases: object[]) => void)[] = [];
  read.mockImplementation(() => new Promise((answer) => { done.push(answer); }));
  void gymWearToday(at('2026-01-06T17:00:00Z'));
  const saved = Promise.all(Array.from({ length: 12 }, () => gymDatesChanged(at('2026-01-06T17:00:05Z'))));
  await landed();
  expect(done).toHaveLength(1);
  done[0]([]); // what was there before the saves
  await landed();
  expect(done).toHaveLength(2);
  done[1]([WINTER]);
  await saved;
  expect(await gymWearToday(at('2026-01-06T17:00:06Z'))).toBe(0.5);
  expect(read).toHaveBeenCalledTimes(2);
  // The next save has a read of its own, and one that comes while that is running has one more after it.
  void gymDatesChanged(at('2026-01-06T17:00:07Z'));
  expect(done).toHaveLength(3);
  void gymDatesChanged(at('2026-01-06T17:00:08Z'));
  done[2]([WINTER]);
  await landed();
  expect(done).toHaveLength(4);
  done[3]([{ ...WINTER, ended_on: '2026-01-21' }]);
  await landed();
  expect(await gymWearToday(at('2026-01-06T17:00:09Z'))).toBe(0.25);
  expect(read).toHaveBeenCalledTimes(4);
});

it('has no gap in which a save starts a read beside another: whenever it comes, what was saved last counts', async () => {
  // A save after every single step of the read before it.
  for (let steps = 0; steps < 12; steps += 1) {
    clearGymWear(); read.mockReset();
    let end = '2026-01-11'; let open = 0; let most = 0;
    read.mockImplementation(async () => { open += 1; most = Math.max(most, open); const seen = end; await Promise.resolve(); await Promise.resolve(); open -= 1; return [{ ...WINTER, ended_on: seen }]; });
    void gymDatesChanged(at('2026-01-06T17:00:00Z'));
    for (let i = 0; i < steps; i += 1) await Promise.resolve();
    end = '2026-01-21';
    await Promise.all([gymDatesChanged(at('2026-01-06T17:00:01Z')), gymDatesChanged(at('2026-01-06T17:00:01Z'))]);
    expect([steps, most, await gymWearToday(at('2026-01-06T17:00:02Z'))]).toEqual([steps, 1, 0.25]);
    expect(read.mock.calls.length).toBeLessThanOrEqual(3);
  }
});

it('does not listen to a read it has given up on', async () => {
  let late: (phases: object[]) => void = () => {};
  read.mockResolvedValueOnce([]);
  await gymWearToday(at('2026-01-06T17:00:00Z'));
  read.mockReturnValueOnce(new Promise((answer) => { late = answer; }));
  void gymWearToday(at('2026-01-06T17:02:00Z'));
  read.mockResolvedValueOnce([WINTER]);
  await gymDatesChanged(at('2026-01-06T17:04:00Z'));
  late([{ ...WINTER, ended_on: '2026-01-21' }]);
  await landed();
  expect(await gymWearToday(at('2026-01-06T17:04:01Z'))).toBe(0.5);
});

it('is one for the whole server: a save through a route reaches the copy of this module that the pages have', async () => {
  read.mockResolvedValue([]);
  void gymWearToday(at('2026-01-06T17:00:00Z'));
  await landed();
  jest.isolateModules(() => {
    const routes = jest.requireActual<typeof import('./gymWear')>('./gymWear');
    expect(routes.gymWearToday).not.toBe(gymWearToday);
    jest.requireMock<{ listPhases: jest.Mock }>('./programPhases').listPhases.mockResolvedValue([WINTER]);
    void routes.gymDatesChanged(at('2026-01-06T17:00:05Z'));
  });
  await landed();
  expect(await gymWearToday(at('2026-01-06T17:00:06Z'))).toBe(0.5);
});

describe('left to itself, as the layout asks', () => {
  const before = process.env.AZURE_POSTGRES_CONNECTION_STRING;
  afterEach(() => {
    if (before === undefined) delete process.env.AZURE_POSTGRES_CONNECTION_STRING;
    else process.env.AZURE_POSTGRES_CONNECTION_STRING = before;
  });

  it('reads where a database is set, and only there', async () => {
    delete process.env.AZURE_POSTGRES_CONNECTION_STRING;
    void gymWearToday();
    await gymDatesChanged();
    expect(read).not.toHaveBeenCalled();
    process.env.AZURE_POSTGRES_CONNECTION_STRING = 'postgres://nowhere';
    read.mockResolvedValue([{ phase_id: 'long', started_on: '2000-01-01', ended_on: '2100-01-01' }]);
    void gymWearToday();
    await landed();
    expect(await gymWearToday()).toBeGreaterThan(0.2);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

it('asks nothing where there is no database', async () => {
  expect(await gymWearToday({ now: () => Date.parse('2026-01-06T17:00:00Z'), databaseConfigured: false })).toBe(0);
  expect(read).not.toHaveBeenCalled();
});
