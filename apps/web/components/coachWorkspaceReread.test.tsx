/**
 * @jest-environment jsdom
 */

// REREAD-3 PR a: the coach's readiness board and check-in marks are read again on return
// (21F-F3), and an older escalation read never replaces a newer one (21E-F2).

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

import CoachWorkspace from './CoachWorkspace';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));
jest.mock('./CoachFloorFocus', () => ({ __esModule: true, default: () => null }));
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

jest.setTimeout(20000);

let clock = 1_000_000;
beforeEach(() => {
  clock = 1_000_000;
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

describe('REREAD-3 coach readiness board and marks', () => {
  test('REREAD-3 the board and today\'s marks are read again on return', async () => {
    const calls = { board: 0, marks: 0 };
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/api/pilot/athletes/list')) return jsonResponse({ items: [ATHLETE] });
      if (url.includes('/api/pilot/coach/readiness-board')) { calls.board += 1; return jsonResponse({ items: [] }); }
      if (url.includes('/api/pilot/coach/attendance-today')) { calls.marks += 1; return jsonResponse({ marks: [], covered: [] }); }
      return jsonResponse(HEALTHY_EMPTY);
    }) as unknown as typeof fetch;
    await act(async () => { render(<CoachWorkspace />); });
    expect(calls).toEqual({ board: 1, marks: 1 });
    await comeBack();
    expect(calls).toEqual({ board: 2, marks: 2 });
  });

  test('REREAD-3 a failed re-read says the board could not be read, not the old board', async () => {
    let failBoard = false;
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/api/pilot/athletes/list')) return jsonResponse({ items: [ATHLETE] });
      if (url.includes('/api/pilot/coach/readiness-board')) {
        return failBoard ? jsonResponse({ error: 'x' }, false) : jsonResponse({ items: [] });
      }
      return jsonResponse(HEALTHY_EMPTY);
    }) as unknown as typeof fetch;
    await act(async () => { render(<CoachWorkspace />); });
    expect(await screen.findByText(/No fresh readiness check-ins/)).toBeTruthy();
    failBoard = true;
    await comeBack();
    expect(await screen.findByText(/Readiness could not be read/)).toBeTruthy();
    expect(screen.queryByText(/No fresh readiness check-ins/)).toBeNull();
  });
});

describe('REREAD-3 readiness: the newest read wins', () => {
  test('REREAD-3 a slow older board read that failed does not replace a newer good one', async () => {
    let boardReads = 0;
    let releaseHeld: (() => void) | undefined;
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/api/pilot/athletes/list')) return jsonResponse({ items: [ATHLETE] });
      if (url.includes('/api/pilot/coach/readiness-board')) {
        boardReads += 1;
        if (boardReads === 2) {
          await new Promise<void>((resolve) => { releaseHeld = resolve; });
          return jsonResponse({ error: 'x' }, false);
        }
        return jsonResponse({ items: [] });
      }
      return jsonResponse(HEALTHY_EMPTY);
    }) as unknown as typeof fetch;
    await act(async () => { render(<CoachWorkspace />); });
    await comeBack();
    await comeBack();
    expect(boardReads).toBe(3);
    await act(async () => { releaseHeld?.(); });
    expect(screen.queryByText(/Readiness could not be read/)).toBeNull();
    expect(screen.getByText(/No fresh readiness check-ins/)).toBeTruthy();
  });
});

describe('REREAD-3 escalations: the newest read wins', () => {
  test('REREAD-3 a late return read does not drop the escalation Refresh just showed', async () => {
    const ESCALATION = {
      escalation_id: 'esc_1', athlete_id: 'ath_1', source_type: 'near_miss', severity: 'high',
      reason: 'Fell off the bag during rounds', status: 'open', created_at: '2026-12-10T10:00:00Z',
    };
    let escalationReads = 0;
    let releaseHeld: (() => void) | undefined;
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/api/pilot/escalations')) {
        escalationReads += 1;
        if (escalationReads === 1) return jsonResponse({ escalations: [] });
        if (escalationReads === 2) {
          // The return read: held, and it will answer with the list as it was before Refresh.
          await new Promise<void>((resolve) => { releaseHeld = resolve; });
          return jsonResponse({ escalations: [] });
        }
        return jsonResponse({ escalations: [ESCALATION] });
      }
      if (url.includes('/api/pilot/athletes/list')) return jsonResponse({ items: [ATHLETE] });
      return jsonResponse(HEALTHY_EMPTY);
    }) as unknown as typeof fetch;
    await act(async () => { render(<CoachWorkspace />); });
    await comeBack();
    expect(escalationReads).toBe(2);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh safety escalations' }));
    });
    expect(await screen.findByText(/Fell off the bag during rounds/)).toBeTruthy();
    await act(async () => { releaseHeld?.(); });
    expect(screen.getByText(/Fell off the bag during rounds/)).toBeTruthy();
  });
});
