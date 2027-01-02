/**
 * @jest-environment jsdom
 */

// THE STRIPS OF TAPE: one a day, its date and nothing else; the year once the same day has come round again; and where
// there is nothing to hang, or it could not be read, nothing is drawn and nothing is said.

import { act, render, screen, within } from '@testing-library/react';

import NightTape from './NightTape';

const fetchMock = jest.fn();
const said = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
const hang = async () => {
  const wall = render(<NightTape name="Good nights" about="Somebody beat their best." />);
  await act(async () => {});
  return wall;
};
const strips = () => within(screen.getByRole('region', { name: 'Good nights' })).getAllByRole('listitem').map((one) => one.textContent);
/** Long enough after the last read, the screen comes back into view. */
const comeBack = async () => {
  jest.setSystemTime(Date.now() + 60_000);
  await act(async () => { jest.advanceTimersByTime(60_000); window.dispatchEvent(new Event('focus')); });
};

beforeEach(() => {
  jest.useFakeTimers({ now: Date.parse('2027-01-02T04:30:00Z') }); // still New Year's Day at the gym
  global.fetch = fetchMock as never;
  fetchMock.mockReset();
});
afterEach(() => jest.useRealTimers());

test('one strip a day, newest first, with its date; its year only from a year on', async () => {
  fetchMock.mockResolvedValue(said({ days: ['2026-12-29', '2026-01-02', '2026-01-01', '2025-11-04'] }));
  await hang();
  expect(strips()).toEqual(['Dec 29', 'Jan 2', 'Jan 1, 2026', 'Nov 4, 2025']);
  expect(screen.getByText('Dec 29').getAttribute('datetime')).toBe('2026-12-29');
  expect(screen.getByText('Somebody beat their best.')).toBeTruthy();
});

test.each([
  ['no good nights yet', said({ days: [] })],
  ['an answer that is not a list', said({ days: 'soon' })],
  ['a day that is not a day', said({ days: ['<b>', 7, null, ['2026-12-29']] })],
  ['a server that is down', said({ error: 'x', days: ['2026-12-29'] }, 503)],
])('%s: nothing hangs and nothing is said', async (_name, answer) => {
  fetchMock.mockResolvedValue(answer);
  expect((await hang()).container.innerHTML).toBe('');
});

test('no connection: nothing hangs, and nothing breaks', async () => {
  fetchMock.mockRejectedValue(new Error('offline'));
  expect((await hang()).container.innerHTML).toBe('');
});

test('read again when the screen comes back: a new night goes up, a failed read takes none down, a sign-out takes all down', async () => {
  fetchMock.mockResolvedValue(said({ days: ['2026-12-29'] }));
  const { container } = await hang();
  fetchMock.mockResolvedValue(said({ days: ['2026-12-31', '2026-12-29'] }));
  await comeBack();
  expect(strips()).toEqual(['Dec 31', 'Dec 29']);
  fetchMock.mockResolvedValue(said({}, 503));
  await comeBack();
  fetchMock.mockRejectedValue(new Error('offline'));
  await comeBack();
  expect(strips()).toEqual(['Dec 31', 'Dec 29']);
  fetchMock.mockResolvedValue(said({ error: 'No.' }, 401));
  await comeBack();
  expect(container.innerHTML).toBe('');
});
