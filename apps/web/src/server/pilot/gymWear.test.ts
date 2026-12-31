import { clearGymWear, gymDatesChanged, gymWearToday } from './gymWear';
import { listPhases } from './programPhases';

jest.mock('./programPhases', () => ({ listPhases: jest.fn() }));
const read = listPhases as jest.Mock;
const WINTER = { phase_id: 'winter', started_on: '2026-01-01', ended_on: '2026-01-11' };
const at = (when: string) => ({ now: () => Date.parse(when), databaseConfigured: true });
const landed = () => new Promise((done) => { setImmediate(done); });

beforeEach(() => { clearGymWear(); read.mockReset(); });

it('holds no page: the first is drawn clean, and the ones after it by the dates of the operating gym', async () => {
  read.mockResolvedValue([WINTER]);
  expect(gymWearToday(at('2026-01-06T17:00:00Z'))).toBe(0);
  await landed();
  expect(gymWearToday(at('2026-01-06T17:00:01Z'))).toBe(0.5);
  expect(read.mock.calls).toEqual([['punxsy_prominence']]);
});

it('asks again after a minute, once, and answers with what it has meanwhile', async () => {
  read.mockResolvedValueOnce([WINTER]);
  gymWearToday(at('2026-01-06T17:00:00Z'));
  await landed();
  read.mockResolvedValueOnce([{ ...WINTER, ended_on: '2026-01-21' }]);
  expect(gymWearToday(at('2026-01-06T17:00:59Z'))).toBe(0.5);
  expect(read).toHaveBeenCalledTimes(1);
  expect(gymWearToday(at('2026-01-06T17:01:00Z'))).toBe(0.5);
  gymWearToday(at('2026-01-06T17:01:00Z'));
  expect(read).toHaveBeenCalledTimes(2);
  await landed();
  expect(gymWearToday(at('2026-01-06T17:01:01Z'))).toBe(0.25);
});

it('keeps the last dates when they cannot be read, does not ask on every page, and never throws', async () => {
  read.mockRejectedValueOnce(new Error('no database'));
  expect(gymWearToday(at('2026-01-06T17:00:00Z'))).toBe(0);
  await landed();
  expect(gymWearToday(at('2026-01-06T17:00:10Z'))).toBe(0);
  expect(read).toHaveBeenCalledTimes(1);
  read.mockResolvedValueOnce([WINTER]);
  gymWearToday(at('2026-01-06T17:01:10Z'));
  await landed();
  read.mockRejectedValueOnce(new Error('no database'));
  gymWearToday(at('2026-01-06T17:03:00Z'));
  await landed();
  expect(gymWearToday(at('2026-01-06T17:03:01Z'))).toBe(0.5);
});

it("goes by the gym's day, not by the clock in Greenwich", async () => {
  read.mockResolvedValue([WINTER]);
  gymWearToday(at('2026-01-07T04:59:00Z'));
  await landed();
  expect(gymWearToday(at('2026-01-07T04:59:00Z'))).toBe(0.5); // still the evening of the 6th in Punxsutawney
  expect(gymWearToday(at('2026-01-07T05:01:00Z'))).toBe(0.6);
});

it('begins no second read while one hangs, however long it takes', async () => {
  read.mockReturnValue(new Promise(() => {}));
  for (const when of ['17:00:00', '17:02:00', '17:30:00']) expect(gymWearToday(at(`2026-01-06T${when}Z`))).toBe(0);
  expect(read).toHaveBeenCalledTimes(1);
});

it('is right on the very next page after a save, also when an older read is still on its way', async () => {
  let late: (phases: object[]) => void = () => {};
  read.mockReturnValueOnce(new Promise((done) => { late = done; }));
  gymWearToday(at('2026-01-06T17:00:00Z'));
  read.mockReturnValueOnce(landed().then(() => [WINTER])); // the one who saved waits for it
  await gymDatesChanged(at('2026-01-06T17:00:05Z'));
  expect(gymWearToday(at('2026-01-06T17:00:05Z'))).toBe(0.5);
  late([]);
  await landed();
  expect(gymWearToday(at('2026-01-06T17:00:06Z'))).toBe(0.5);
  read.mockRejectedValueOnce(new Error('no database'));
  await expect(gymDatesChanged(at('2026-01-06T17:00:07Z'))).resolves.toBeUndefined();
  expect(gymWearToday(at('2026-01-06T17:00:08Z'))).toBe(0.5);
});

it('is one for the whole server: a save through a route reaches the copy of this module that the pages have', async () => {
  read.mockResolvedValue([]);
  gymWearToday(at('2026-01-06T17:00:00Z'));
  await landed();
  jest.isolateModules(() => {
    const routes = jest.requireActual<typeof import('./gymWear')>('./gymWear');
    expect(routes.gymWearToday).not.toBe(gymWearToday);
    jest.requireMock<{ listPhases: jest.Mock }>('./programPhases').listPhases.mockResolvedValue([WINTER]);
    void routes.gymDatesChanged(at('2026-01-06T17:00:05Z'));
  });
  await landed();
  expect(gymWearToday(at('2026-01-06T17:00:06Z'))).toBe(0.5);
});

describe('left to itself, as the layout asks', () => {
  const before = process.env.AZURE_POSTGRES_CONNECTION_STRING;
  afterEach(() => {
    if (before === undefined) delete process.env.AZURE_POSTGRES_CONNECTION_STRING;
    else process.env.AZURE_POSTGRES_CONNECTION_STRING = before;
  });

  it('reads where a database is set, and only there', async () => {
    delete process.env.AZURE_POSTGRES_CONNECTION_STRING;
    gymWearToday();
    await gymDatesChanged();
    expect(read).not.toHaveBeenCalled();
    process.env.AZURE_POSTGRES_CONNECTION_STRING = 'postgres://nowhere';
    read.mockResolvedValue([{ phase_id: 'long', started_on: '2000-01-01', ended_on: '2100-01-01' }]);
    gymWearToday();
    await landed();
    expect(gymWearToday()).toBeGreaterThan(0.2);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

it('asks nothing where there is no database', () => {
  expect(gymWearToday({ now: () => Date.parse('2026-01-06T17:00:00Z'), databaseConfigured: false })).toBe(0);
  expect(read).not.toHaveBeenCalled();
});
