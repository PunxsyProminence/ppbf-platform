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

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import AthleteEarnedPage from './page';
import { BUILDING } from '@/components/buildingMap';
import { EARNED_PAGE_NAME, EARNED_PAGE_SLUG } from '@/components/EarnedItemsCard';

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

function stub({ session = { authenticated: true, athlete_id: 'ath-own' }, earnedStatus = 200, earned = EARNED } = {}) {
  fetchMock = jest.fn(async (url: string) => {
    if (url.endsWith('/api/pilot/auth/session')) return json(200, session);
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
