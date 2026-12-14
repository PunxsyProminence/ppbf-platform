/**
 * @jest-environment jsdom
 */

// Barriers and attendance -- the page over `/api/pilot/coach/barrier-attendance`
// (lane BARRIER-1b, CAP-AD-006; OVERWATCH: GO on #2518). What these pin: the
// latest complete past quarter is asked for first, and choosing another asks
// for that one; a kind with figures shows both groups side by side in the
// coach workspace's words; a held-back kind says "Fewer than 5 athletes" and
// shows no figure; an empty quarter is not shown as zero; the page says what
// went together, not what caused it; a refusal is a stamp (Law 7) and a
// failure shows no figures.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import BarriersAndAttendancePage from './page';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock('@/components/ClusterNav', () => ({
  __esModule: true,
  default: ({ cluster }: { cluster: string }) => <nav data-cluster={cluster} />,
}));

// Shaped exactly like BarrierAttendance in src/server/pilot/barrierAttendance.ts.
function answer(quarter: string) {
  return {
    ok: true,
    scope: 'organization_aggregate',
    quarter,
    from: '2026-07-01',
    to: '2026-09-30',
    minimum_group_size: 5,
    time_zone: 'America/New_York',
    kinds: [
      {
        kind: 'home_barrier',
        status: 'available',
        reported: { athletes: 6, days_present_per_athlete: 4.5, present_share: 0.64 },
        not_reported: { athletes: 31, days_present_per_athlete: 9, present_share: 0.81 },
      },
      { kind: 'transportation_barrier', status: 'insufficient_data', reported: null, not_reported: null },
    ],
  };
}

const fetchMock = jest.fn();

function respond(status: number, body: unknown) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-09T15:00:00Z'), doNotFake: ['setTimeout', 'setInterval', 'queueMicrotask', 'nextTick', 'setImmediate'] });
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

function askedQuarter(call: number): string | null {
  return new URL(String(fetchMock.mock.calls[call][0]), 'http://localhost').searchParams.get('quarter');
}

it('asks for the latest complete quarter and shows both groups of a kind side by side', async () => {
  fetchMock.mockImplementation(() => respond(200, answer('2026-Q3')));
  await act(async () => { render(<BarriersAndAttendancePage />); });

  expect(askedQuarter(0)).toBe('2026-Q3');
  await screen.findByText('Something at home');
  expect(screen.getByText('Family reported it')).toBeTruthy();
  expect(screen.getByText('Did not report it')).toBeTruthy();
  expect(screen.getByText('4.5')).toBeTruthy();
  expect(screen.getByText('64%')).toBeTruthy();
  expect(screen.getByText('81%')).toBeTruthy();
  expect(screen.getByText('6')).toBeTruthy();
  expect(screen.getByText('31')).toBeTruthy();
});

it('a held-back kind says fewer than 5 and shows no figure', async () => {
  fetchMock.mockImplementation(() => respond(200, answer('2026-Q3')));
  await act(async () => { render(<BarriersAndAttendancePage />); });

  await screen.findByText('Getting to the gym');
  expect(screen.getByText('Fewer than 5 athletes in a group, so no figures are shown for this barrier.')).toBeTruthy();
  // Only the one available kind has group headings.
  expect(screen.getAllByText('Family reported it')).toHaveLength(1);
});

it('an empty quarter is not shown as zero', async () => {
  fetchMock.mockImplementation(() => respond(200, {
    ...answer('2026-Q3'),
    kinds: [
      { kind: 'home_barrier', status: 'unavailable', reported: null, not_reported: null },
      { kind: 'transportation_barrier', status: 'unavailable', reported: null, not_reported: null },
    ],
  }));
  await act(async () => { render(<BarriersAndAttendancePage />); });

  expect(await screen.findAllByText('No athlete has a present or absent day in this quarter.')).toHaveLength(2);
  expect(screen.queryByText('0')).toBeNull();
  expect(screen.queryByText('0%')).toBeNull();
});

it('says what went together, not what caused it', async () => {
  fetchMock.mockImplementation(() => respond(200, answer('2026-Q3')));
  await act(async () => { render(<BarriersAndAttendancePage />); });

  expect(screen.getByText(/This shows what went together, not what caused what\. It names no one and changes no plan\./)).toBeTruthy();
  // Which marks count, beside Stopped Coming's meaning of "came" (reviewer on #2525).
  expect(screen.getByText(/open-gym .here. taps are not counted\s+here/)).toBeTruthy();
  // The figures name their calendar quarter.
  expect(await screen.findByText(/Calendar quarter: .+ to .+\./)).toBeTruthy();
});

it('offers only complete past quarters, and choosing one asks for it', async () => {
  fetchMock.mockImplementation((url: string) => respond(200, answer(new URL(url, 'http://localhost').searchParams.get('quarter') ?? '')));
  await act(async () => { render(<BarriersAndAttendancePage />); });

  const select = screen.getByLabelText('Quarter') as HTMLSelectElement;
  const offered = [...select.options].map((option) => option.value);
  expect(offered[0]).toBe('2026-Q3');
  expect(offered).not.toContain('2026-Q4');
  expect(offered).toHaveLength(8);
  expect(offered[7]).toBe('2024-Q4');

  await act(async () => { fireEvent.change(select, { target: { value: '2025-Q4' } }); });
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(askedQuarter(1)).toBe('2025-Q4');
});

it('a refusal is a stamp, and no figure shows', async () => {
  fetchMock.mockImplementation(() => respond(403, { error: 'Forbidden' }));
  await act(async () => { render(<BarriersAndAttendancePage />); });

  await screen.findByText(/barriers and attendance are read by a coach or the gym admin of this gym/);
  expect(screen.queryByText('Family reported it')).toBeNull();
});

it('a failure or an answer of the wrong shape shows no figures', async () => {
  fetchMock.mockImplementation(() => respond(200, { ...answer('2026-Q3'), kinds: [{ kind: 'home_barrier', status: 'insufficient_data', reported: { athletes: 2 }, not_reported: null }] }));
  await act(async () => { render(<BarriersAndAttendancePage />); });

  await screen.findByText('Could not read barriers and attendance, so no figures are shown.');
  expect(screen.queryByText('Family reported it')).toBeNull();
});

it.each([
  ['an available group under 5 athletes', { kinds: [
    { kind: 'home_barrier', status: 'available',
      reported: { athletes: 2, days_present_per_athlete: 3, present_share: 0.5 },
      not_reported: { athletes: 31, days_present_per_athlete: 9, present_share: 0.81 } },
    { kind: 'transportation_barrier', status: 'insufficient_data', reported: null, not_reported: null },
  ] }],
  ['a minimum group under 5', { minimum_group_size: 3 }],
  ['an unknown kind', { kinds: [
    { kind: 'home_barrier', status: 'insufficient_data', reported: null, not_reported: null },
    { kind: 'something_else', status: 'insufficient_data', reported: null, not_reported: null },
  ] }],
  ['a kind twice', { kinds: [
    { kind: 'home_barrier', status: 'insufficient_data', reported: null, not_reported: null },
    { kind: 'home_barrier', status: 'insufficient_data', reported: null, not_reported: null },
  ] }],
  ['a scope other than the gym-wide one', { scope: 'athlete' }],
])('%s is not shown: the page reads it as a failed read', async (_label, change) => {
  fetchMock.mockImplementation(() => respond(200, { ...answer('2026-Q3'), ...change }));
  await act(async () => { render(<BarriersAndAttendancePage />); });

  await screen.findByText('Could not read barriers and attendance, so no figures are shown.');
  expect(screen.queryByText('Family reported it')).toBeNull();
  expect(screen.queryByText('2')).toBeNull();
});
