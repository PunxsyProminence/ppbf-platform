/**
 * @jest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';

import UsaBoxingPage from './page';
import { ATHLETE_SAFETY_PAGE, handOffArrivalAthlete, takeArrivalAthlete } from '@/components/decisionLoopArrival';

// The USA Boxing page (P12, BB2-11) picks a member and mounts the two panels,
// each pinned in its own suite and stubbed here. These pin the page: the
// member arrives in page memory, never in the address, and only if the
// roster lists them; each panel gets the member and their name; a write out
// locks the pick and the other panel (one write across the page).

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { readonly children: ReactNode; readonly allowedRoles: readonly string[] }) => (
    <div data-testid="gate" data-roles={allowedRoles.join(',')}>{children}</div>
  ),
}));
jest.mock('@/components/ClusterNav', () => ({ __esModule: true, default: () => null }));
type PanelProps = { readonly athleteId: string; readonly athleteName: string; readonly locked?: boolean; readonly onBusy?: (busy: boolean) => void };
// Each stub counts its mounts, so a remount for another member shows.
const mockMounts: Record<string, number> = {};
function mockPanel(testId: string) {
  return {
    __esModule: true,
    default: function Panel({ athleteId, athleteName, locked, onBusy }: PanelProps) {
      useEffect(() => { mockMounts[testId] = (mockMounts[testId] ?? 0) + 1; }, []);
      return (
        <div data-testid={testId} data-athlete={athleteId} data-name={athleteName} data-locked={String(!!locked)}>
          <button type="button" onClick={() => onBusy?.(true)}>{`${testId} write out`}</button>
          <button type="button" onClick={() => onBusy?.(false)}>{`${testId} write back`}</button>
        </div>
      );
    },
  };
}
jest.mock('@/components/UsabMembershipPanel', () => mockPanel('membership-panel'));
jest.mock('@/components/AthletePhysicalsPanel', () => mockPanel('physicals-panel'));

const ROSTER = [{ athlete_id: 'ath-1', full_name: 'Rosa Diaz' }, { athlete_id: 'ath-2', full_name: 'Sam Roe' }];
let urls: string[];

async function show(roster: unknown = ROSTER, ok = true) {
  urls = [];
  global.fetch = jest.fn((url: RequestInfo | URL) => {
    urls.push(String(url));
    return Promise.resolve({ ok, status: ok ? 200 : 500, json: async () => ({ items: roster }) } as Response);
  }) as unknown as typeof fetch;
  await act(async () => {
    render(<UsaBoxingPage />);
  });
}

const pick = () => screen.getByLabelText('Member') as HTMLSelectElement;

afterEach(() => {
  cleanup();
  takeArrivalAthlete('/coach/usa-boxing');
  jest.restoreAllMocks();
});

test('staff only: the page admits a coach and a gym admin', async () => {
  await show();
  expect(screen.getByTestId('gate').getAttribute('data-roles')).toBe('coach,admin');
});

test('nothing is mounted until a member is chosen; then each panel gets that member', async () => {
  await show();
  expect(urls).toEqual([expect.stringContaining('/api/pilot/athletes/list')]);
  expect(screen.queryByTestId('membership-panel')).toBeNull();
  fireEvent.change(pick(), { target: { value: 'ath-2' } });
  expect(screen.getByTestId('membership-panel').getAttribute('data-athlete')).toBe('ath-2');
  expect(screen.getByTestId('physicals-panel').getAttribute('data-athlete')).toBe('ath-2');
  expect(screen.getByTestId('membership-panel').getAttribute('data-name')).toBe('Sam Roe');
  expect(screen.getByTestId('physicals-panel').getAttribute('data-name')).toBe('Sam Roe');
  expect(screen.getByRole('heading', { level: 2, name: 'USA Boxing Membership: Sam Roe' })).toBeTruthy();
  expect(screen.getByRole('heading', { level: 2, name: 'Physicals: Sam Roe' })).toBeTruthy();
});

test('the page is named for both records, and says nothing about holding saves', async () => {
  await show();
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('USA Boxing and Physicals');
  expect(document.body.textContent).not.toContain('Nothing here holds a save anywhere else.');
});

test('a member handed over for this page is chosen, from page memory only', async () => {
  handOffArrivalAthlete('ath-2', '/coach/usa-boxing');
  await show();
  expect(pick().value).toBe('ath-2');
  expect(urls.some((url) => url.includes('ath-2'))).toBe(false);
  expect(window.location.href).not.toContain('ath-2');
});

test('a hand-off for another page, or for a member the roster does not list, chooses no one', async () => {
  handOffArrivalAthlete('ath-2', ATHLETE_SAFETY_PAGE);
  await show();
  expect(pick().value).toBe('');
  cleanup();
  handOffArrivalAthlete('ath-9', '/coach/usa-boxing');
  await show();
  expect(pick().value).toBe('');
  expect(screen.queryByTestId('membership-panel')).toBeNull();
  expect(screen.queryByTestId('physicals-panel')).toBeNull();
});

test('another member remounts both panels', async () => {
  await show();
  for (const key of Object.keys(mockMounts)) delete mockMounts[key];
  fireEvent.change(pick(), { target: { value: 'ath-1' } });
  expect(mockMounts).toEqual({ 'membership-panel': 1, 'physicals-panel': 1 });
  fireEvent.change(pick(), { target: { value: 'ath-2' } });
  expect(mockMounts).toEqual({ 'membership-panel': 2, 'physicals-panel': 2 });
  expect(screen.getByTestId('membership-panel').getAttribute('data-athlete')).toBe('ath-2');
});

test('a write out in one panel locks the other panel until it is back', async () => {
  await show();
  fireEvent.change(pick(), { target: { value: 'ath-1' } });
  const locked = (testId: string) => screen.getByTestId(testId).getAttribute('data-locked');
  expect([locked('membership-panel'), locked('physicals-panel')]).toEqual(['false', 'false']);
  fireEvent.click(screen.getByRole('button', { name: 'membership-panel write out' }));
  expect([locked('membership-panel'), locked('physicals-panel')]).toEqual(['false', 'true']);
  fireEvent.click(screen.getByRole('button', { name: 'membership-panel write back' }));
  fireEvent.click(screen.getByRole('button', { name: 'physicals-panel write out' }));
  expect([locked('membership-panel'), locked('physicals-panel')]).toEqual(['true', 'false']);
  fireEvent.click(screen.getByRole('button', { name: 'physicals-panel write back' }));
  expect([locked('membership-panel'), locked('physicals-panel')]).toEqual(['false', 'false']);
});

test('a write out in either panel locks the pick until it is back', async () => {
  await show();
  fireEvent.change(pick(), { target: { value: 'ath-1' } });
  for (const testId of ['membership-panel', 'physicals-panel']) {
    fireEvent.click(screen.getByRole('button', { name: `${testId} write out` }));
    expect(pick().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: `${testId} write back` }));
    expect(pick().disabled).toBe(false);
  }
});

test('a roster that could not be read says so and offers no pick', async () => {
  await show(null, false);
  expect(screen.getByRole('alert').textContent).toContain('Your roster could not be loaded. Reload to try again.');
  expect(screen.queryByLabelText('Member')).toBeNull();
});
