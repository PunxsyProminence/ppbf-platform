import { clearGymWear, gymWearToday } from './gymWear';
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

it('asks nothing where there is no database', () => {
  expect(gymWearToday({ now: () => Date.parse('2026-01-06T17:00:00Z'), databaseConfigured: false })).toBe(0);
  expect(read).not.toHaveBeenCalled();
});
