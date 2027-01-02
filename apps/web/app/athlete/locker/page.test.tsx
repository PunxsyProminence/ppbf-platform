/**
 * @jest-environment jsdom
 */

/*
 * The athlete's earned page (lane FLOORCARD, FC-1b). What is worth a test:
 *   1. their own record: the only athlete it asks for is the one the session
 *      says is signed in;
 *   2. a failed read never reads as "nothing earned yet", and can be retried;
 *   3. the page's name is one constant: the h1, the door label and the
 *      directory are held equal to it;
 *   4. the door is the athlete's only;
 *   5. the name is the one Jason gave: "Locker".
 */

import fs from 'node:fs';
import path from 'node:path';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import AthleteEarnedPage from './page';
import { BUILDING } from '@/components/buildingMap';
import { EARNED_PAGE_NAME, EARNED_PAGE_SLUG } from '@/components/EarnedItemsCard';
import { LOOK_KEY } from '@/components/look/looks';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { readonly children: ReactNode; readonly allowedRoles: string[] }) => (
    <div data-allowed-roles={allowedRoles.join(',')}>{children}</div>
  ),
}));

const EARNED = {
  ok: true,
  athlete_id: 'ath-own',
  session_seals: [{ sessions: 5, earned_on: '2026-10-02' }],
  milestones: [],
  recognitions: [],
  recognitions_capped: false,
  goals_reached: [],
  one_percent_club: [],
};

function json(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

let fetchMock: jest.Mock;

function stub({ session = { authenticated: true, athlete_id: 'ath-own' }, earnedStatus = 200, earned = EARNED, days = [] as string[] } = {}) {
  fetchMock = jest.fn(async (url: string) => {
    if (url.endsWith('/api/pilot/auth/session')) return json(200, session);
    if (url.endsWith('/api/pilot/good-nights')) return json(200, { days });
    if (url.includes('/api/pilot/earned/athlete')) return json(earnedStatus, earnedStatus === 200 ? earned : { ok: false });
    throw new Error(`unexpected ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
}

async function renderPage() {
  await act(async () => {
    render(<AthleteEarnedPage />);
  });
}

function earnedCalls(): string[] {
  return fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/api/pilot/earned/'));
}

describe('the athlete\'s earned page', () => {
  test('reads the signed-in athlete\'s own record, and only theirs', async () => {
    stub();
    await renderPage();

    expect(earnedCalls()).toEqual([expect.stringMatching(/\/api\/pilot\/earned\/athlete\?athlete_id=ath-own$/)]);
    expect(screen.getByText('5 sessions logged')).toBeTruthy();
  });

  test('a failed read says so, never "nothing here yet", and a retry reads again', async () => {
    stub({ earnedStatus: 500 });
    await renderPage();

    expect(screen.getByText('This page could not be read right now. Nothing you earned has gone anywhere.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Nothing here yet');

    stub();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(screen.getByText('5 sessions logged')).toBeTruthy();
  });

  test('the first completed session, as the server sends it, reads as "Walked in" (Q-W A)', async () => {
    stub({ earned: { ...EARNED, session_seals: [{ sessions: 1, earned_on: '2026-09-02' }] } });
    await renderPage();

    expect(screen.getByText('Walked in')).toBeTruthy();
    expect(document.body.textContent).not.toContain('1 sessions logged');
  });

  test('a session with no athlete behind it asks for no one\'s record', async () => {
    stub({ session: { authenticated: true, athlete_id: '' } });
    await renderPage();

    expect(earnedCalls()).toEqual([]);
    expect(screen.getByText('This page could not be read right now. Nothing you earned has gone anywhere.')).toBeTruthy();
  });

  test('the page is the athlete\'s only', async () => {
    stub();
    const { container } = render(<AthleteEarnedPage />);
    await act(async () => {});
    expect(container.querySelector('[data-allowed-roles]')?.getAttribute('data-allowed-roles')).toBe('athlete');
  });
});

describe('one name, held in one constant', () => {
  test('the h1, the door label and the directory all equal the constant', () => {
    const source = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
    const h1 = /<h1[^>]*>\s*([^<{]+?)\s*<\/h1>/.exec(source)?.[1];
    expect(h1).toBe(EARNED_PAGE_NAME);
    expect(path.basename(__dirname)).toBe(EARNED_PAGE_SLUG);

    const door = BUILDING.find((each) => each.href === `/athlete/${EARNED_PAGE_SLUG}`);
    expect(door?.label).toBe(EARNED_PAGE_NAME);
    expect(door?.roles).toEqual(['athlete']);
  });

  test('the athlete\'s home card for the page uses the same name and directory', () => {
    const workspace = fs.readFileSync(path.join(__dirname, '../../../components/AthleteWorkspace.tsx'), 'utf8');
    expect(workspace).toContain(`>${EARNED_PAGE_NAME}</p>`);
    expect(workspace).toContain(`href="/athlete/${EARNED_PAGE_SLUG}"`);
    expect(workspace).toMatch(new RegExp(`>\\s*Open ${EARNED_PAGE_NAME}\\s*<`));
  });

  test('the name is not "Floor Card" (App Overwatch, plan GO)', () => {
    expect(EARNED_PAGE_NAME.toLowerCase()).not.toContain('floor card');
  });

  test('the name is Jason\'s: "Locker", at /athlete/locker (App Overwatch on PR 2415, 2026-12-04)', () => {
    // The plan holds the name and its path segment in one constant, "set with the name" (section 2).
    expect(EARNED_PAGE_NAME).toBe('Locker');
    expect(EARNED_PAGE_SLUG).toBe('locker');
  });
});

// ---- REREAD-4 PR b: the screen comes back into view ----
let rereadTick = 0;
/** The person comes back to the tab: past the hook's one-second gap, visible, event fired. */
async function comeBack() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  rereadTick += 1;
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000 * rereadTick);
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}
afterAll(() => jest.restoreAllMocks());

describe('REREAD-4 PR b: the athlete\'s Locker on return', () => {
  test('something earned meanwhile shows on return', async () => {
    stub();
    await renderPage();
    expect(screen.getByText('5 sessions logged')).toBeTruthy();
    stub({ earned: { ...EARNED, session_seals: [{ sessions: 5, earned_on: '2026-10-02' }, { sessions: 10, earned_on: '2026-11-02' }] } });
    await comeBack();
    expect(screen.getByText('10 sessions logged')).toBeTruthy();
  });

  test('a failed return read keeps the card and does not say it could not be read', async () => {
    stub();
    await renderPage();
    stub({ earnedStatus: 500 });
    await comeBack();
    expect(screen.getByText('5 sessions logged')).toBeTruthy();
    expect(screen.queryByText(/could not be read right now/)).toBeNull();
  });

  test("their own good nights hang in the new look's Locker; the old look asks for none", async () => {
    stub({ days: ['2026-12-29'] });
    await renderPage();
    expect(screen.getByRole('region', { name: 'Good nights' }).textContent).toContain('Dec 29');
    cleanup();
    window.localStorage.setItem(LOOK_KEY, 'old');
    stub({ days: ['2026-12-29'] });
    await renderPage();
    window.localStorage.removeItem(LOOK_KEY);
    expect(screen.queryByText('Good nights')).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('good-nights'))).toEqual([]);
  });

  test('an older answer never replaces a newer one', async () => {
    stub();
    await renderPage();
    const releases: Array<() => void> = [];
    const bodies: unknown[] = [];
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/api/pilot/auth/session')) return json(200, { authenticated: true, athlete_id: 'ath-own' });
      if (url.endsWith('/api/pilot/good-nights')) return json(200, { days: [] });
      await new Promise<void>((resolve) => { releases.push(resolve); });
      return json(200, bodies[releases.length - 1] ?? EARNED);
    });
    await comeBack();
    await comeBack();
    expect(releases).toHaveLength(2);
    const older = { ...EARNED, session_seals: [{ sessions: 10, earned_on: '2026-11-02' }] };
    const newer = { ...EARNED, session_seals: [{ sessions: 25, earned_on: '2026-12-02' }] };
    bodies[0] = older; bodies[1] = newer;
    await act(async () => { releases[1](); });
    await act(async () => { releases[0](); });
    expect(screen.getByText('25 sessions logged')).toBeTruthy();
    expect(screen.queryByText('10 sessions logged')).toBeNull();
  });

  test('a return read after sign-out (the session answers 401) drops the card', async () => {
    stub();
    await renderPage();
    expect(screen.getByText('5 sessions logged')).toBeTruthy();
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/api/pilot/auth/session') ? json(401, {}) : json(200, EARNED)));
    await comeBack();
    expect(screen.queryByText('5 sessions logged')).toBeNull();
    expect(screen.getByText(/could not be read right now/)).toBeTruthy();
  });
});

describe('CAPS-2 (23F-F8): a refused "Show older" on the card is a refused read of the page', () => {
  const POS = { created_at: '2026-11-22 18:00:00.000123+00', recognition_id: 'r-2' };
  const WITH_OLDER = {
    ...EARNED,
    recognitions: [0, 1, 2].map((i) => ({
      recognition_id: `r-${i}`, coach_display_name: 'Coach J.', kind: 'good_partner', note: `Note ${i}`, created_at: '2026-11-22T18:00:00.000Z',
    })),
    recognitions_capped: true,
    recognitions_next: POS,
  };

  function stubOlder(olderStatus: number) {
    fetchMock = jest.fn(async (url: string) => {
      if (url.endsWith('/api/pilot/auth/session')) return json(200, { authenticated: true, athlete_id: 'ath-own' });
      if (url.includes('/api/pilot/earned/athlete')) return json(200, WITH_OLDER);
      if (url.includes('/api/pilot/achievements/recognition')) return json(olderStatus, olderStatus === 200 ? { ok: true, items: [], next: null } : {});
      throw new Error(`unexpected ${url}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  }

  test.each([401, 403, 404])('%s drops the card and says the page could not be read', async (status) => {
    stubOlder(status);
    await renderPage();
    expect(screen.getByText('Note 0', { exact: false })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });

    expect(screen.queryByText('Note 0', { exact: false })).toBeNull();
    expect(screen.queryByText('5 sessions logged')).toBeNull();
    expect(screen.getByText(/could not be read right now/)).toBeTruthy();
  });

  test.each([400, 500, 503])('%s keeps the card and offers the older ones again', async (status) => {
    stubOlder(status);
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });

    expect(screen.getByText('Note 0', { exact: false })).toBeTruthy();
    expect(screen.getByText('Older ones could not be read just now.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
