/**
 * @jest-environment jsdom
 */

// READYTILE-1: after a failed readiness refresh the tile says "Unavailable" (never a count from an
// old or empty read) and the roster's "not validated" marks go; a later good read restores them
// (24E-F7, 19C-F3).

import type { ReactNode } from 'react';
import { act, render, screen } from '@testing-library/react';

import CoachWorkspace from './CoachWorkspace';
import { openDrawersAsTheyAreDrawn, wearTheOldLook } from '@/src/testing/openDrawers';

openDrawersAsTheyAreDrawn();

const floorProps: Array<{ athletes: ReadonlyArray<{ id: string; unvalidatedReading?: boolean }> }> = [];

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));
jest.mock('./CoachFloorFocus', () => ({
  __esModule: true,
  default: (props: { athletes: ReadonlyArray<{ id: string; unvalidatedReading?: boolean }> }) => {
    floorProps.push(props);
    return null;
  },
}));
jest.mock('./CoachNeedsYouStrip', () => ({ __esModule: true, default: () => null }));

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => body } as unknown as Response;
}

const HEALTHY_EMPTY = {
  ok: true, authenticated: true, account_id: 'acct_coach_1', items: [], queue: [], run: null,
  classes: [], goals: [], activities: [], marks: [], covered: [], announcements: [],
  painReports: [], barrierReports: [], escalations: [], windowDays: 14, truncated: false,
};
const ATHLETE = { athlete_id: 'ath_1', full_name: 'Test Athlete', gym_status: 'active' };
// A staff judgement: method nobody established, so it is kept beside the athlete, not as a band.
const JUDGEMENT = { athlete_id: 'ath_1', status: 'YELLOW', score: 5, method: 'UNKNOWN' };

jest.setTimeout(20000);

let clock = 1_000_000;
beforeEach(() => {
  clock = 1_000_000;
  floorProps.length = 0;
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => {
  jest.restoreAllMocks();
});

async function comeBack() {
  clock += 5000;
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

function marked(): boolean | undefined {
  return floorProps[floorProps.length - 1]?.athletes.find((a) => a.id === 'ath_1')?.unvalidatedReading;
}

describe('READYTILE-1 failed readiness refresh', () => {
  test('READYTILE-1 a failed re-read shows Unavailable, never 0 alerts, and clears the stale mark; a good read restores it', async () => {
    wearTheOldLook();
    let mode: 'good' | 'fail' = 'good';
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/api/pilot/athletes/list')) return jsonResponse({ items: [ATHLETE] });
      if (url.includes('/api/pilot/coach/readiness-board')) {
        return mode === 'fail' ? jsonResponse({ error: 'x' }, false) : jsonResponse({ items: [JUDGEMENT] });
      }
      return jsonResponse(HEALTHY_EMPTY);
    }) as unknown as typeof fetch;

    await act(async () => { render(<CoachWorkspace />); });
    // Good read: a count and the mark.
    expect(await screen.findByText(/staff judgement\(s\) recorded but not counted/)).toBeTruthy();
    expect(marked()).toBe(true);

    mode = 'fail';
    await comeBack();
    expect(await screen.findByText('Unavailable')).toBeTruthy();
    expect(screen.queryByText(/staff judgement\(s\) recorded/)).toBeNull();
    expect(screen.queryByText(/to adjust the plan/)).toBeNull();
    expect(marked()).toBe(false);

    mode = 'good';
    await comeBack();
    expect(await screen.findByText(/staff judgement\(s\) recorded but not counted/)).toBeTruthy();
    expect(screen.queryByText('Unavailable')).toBeNull();
    expect(marked()).toBe(true);
  });
});
