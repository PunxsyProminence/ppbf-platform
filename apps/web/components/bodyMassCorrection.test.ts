/**
 * @jest-environment jsdom
 */

import { postBodyMassCorrection } from './BodyMassCorrection';

// BODYMASS-1 (OVERWATCH GO on #2725, Q3 A): the shared correction helper.
// The coach's panel is covered in coachWellnessCheckIn.test.tsx; this holds
// the athlete's path, whose read again carries no athlete id.

const PATH = '/api/pilot/athlete/check-in/body-mass';
const ENTRY = { observation_id: 'obs-zero', kilograms: 0, pounds: 0, observed_at: '2026-09-21T17:00:00.000Z' };
const FIXED = { observation_id: 'obs-fixed', kilograms: 52, pounds: 114.6, observed_at: '2026-09-21T17:00:00.000Z' };

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body } as unknown as Response;
}

afterEach(() => jest.restoreAllMocks());

test('a lost reply reads the athlete\'s own weights again, by the same path and no id, and hands that read back', async () => {
  const read = { body_mass: { latest: FIXED, correctable_entries: [FIXED] } };
  const fetchMock = jest.fn()
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(json(read));
  global.fetch = fetchMock as unknown as typeof fetch;

  const result = await postBodyMassCorrection(PATH, { observation_id: 'obs-zero' }, 114.6, 'lb');

  expect(fetchMock.mock.calls[1][0]).toMatch(/\/api\/pilot\/athlete\/check-in\/body-mass$/);
  expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'GET' });
  expect(result).toEqual({
    ok: true,
    message: 'No answer came back, so whether the correction saved was not known. '
      + 'Reading again, the earlier entry is no longer listed to correct.',
    payload: read,
  });
});

test('a read that still lists the entry is not a save; nothing is said to have failed', async () => {
  global.fetch = jest.fn()
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(json({ body_mass: { latest: null, correctable_entries: [ENTRY] } })) as unknown as typeof fetch;

  const result = await postBodyMassCorrection(PATH, { observation_id: 'obs-zero' }, 114.6, 'lb');
  expect(result.ok).toBe(false);
  expect(result.message).toBe('No answer came back, so whether the correction saved was not known. '
    + 'Reading again, the record still shows the earlier weight. Try again.');
});

test('a refusal is still the server\'s own reason, and is not read again', async () => {
  const fetchMock = jest.fn().mockResolvedValueOnce(json({ error: 'body_mass must be from 44.1 to 551.2 lb, or omitted.' }, 400));
  global.fetch = fetchMock as unknown as typeof fetch;

  const result = await postBodyMassCorrection(PATH, { observation_id: 'obs-zero' }, 900, 'lb');
  expect(result).toEqual({ ok: false, message: 'body_mass must be from 44.1 to 551.2 lb, or omitted.', payload: null });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('the athlete hears that the results could not be calculated, after the correction', async () => {
  global.fetch = jest.fn().mockResolvedValueOnce(json({
    corrected: { observation_id: 'obs-fixed', supersedes_observation_id: 'obs-zero', calculation_failed: true },
    body_mass: { latest: FIXED, correctable_entries: [FIXED] },
  })) as unknown as typeof fetch;

  const result = await postBodyMassCorrection(PATH, { observation_id: 'obs-zero' }, 114.6, 'lb');
  expect(result.message).toBe('Corrected to 114.6 lb. The earlier entry stays on record. Its results could not be calculated.');
});

test('a read-back with no weight at all is not handed back, so the panel keeps the sentence', async () => {
  global.fetch = jest.fn()
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(json({ body_mass: null })) as unknown as typeof fetch;

  const result = await postBodyMassCorrection(PATH, { observation_id: 'obs-zero' }, 114.6, 'lb');
  expect(result).toEqual({
    ok: true,
    message: 'No answer came back, so whether the correction saved was not known. '
      + 'Reading again, the earlier entry is no longer listed to correct. Reload to see the current weights.',
    payload: null,
  });
});
