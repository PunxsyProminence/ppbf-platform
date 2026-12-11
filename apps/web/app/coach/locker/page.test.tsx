/**
 * @jest-environment jsdom
 */

/*
 * The coach's earned page (lane FLOORCARD, FC-1c). What is worth a test:
 *   1. one athlete at a time: nothing is read until a coach picks, and then
 *      only that athlete;
 *   2. a slow answer for the athlete picked before never lands under the one
 *      picked after;
 *   3. a failed read, of the roster or of the record, never reads as "none";
 *   4. the items are framed as a third person reads them (audience 'family');
 *   5. one name; the door and the page are the coach's only (App Overwatch
 *      Q1 A: no gym-admin line);
 *   6. the floor minimums: the page's own text is --t-md or larger, and its
 *      controls wear the kiosk classes that lift them to 55px. The kiosk
 *      surface itself (the layout) is held by src/design/kioskTapFloor.test.tsx.
 */

import fs from 'node:fs';
import path from 'node:path';

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import CoachEarnedPage from './page';
import { BUILDING } from '@/components/buildingMap';
import { EARNED_PAGE_NAME, EARNED_PAGE_SLUG } from '@/components/EarnedItemsCard';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { readonly children: ReactNode; readonly allowedRoles: string[] }) => (
    <div data-allowed-roles={allowedRoles.join(',')}>{children}</div>
  ),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => <a href={href}>{children}</a>,
}));

const ROSTER = [
  { athlete_id: 'ath-b', full_name: 'Blake Roe' },
  { athlete_id: 'ath-a', full_name: 'Avery Roe' },
];

function earnedFor(id: string | null) {
  return {
    ok: true,
    session_seals: [],
    milestones: [
      { milestone_key: 'conditioning.plank_one_minute', awarded_by_role: 'self', coach_display_name: null, note: id ?? '', awarded_at: '2026-11-21T18:00:00.000Z' },
    ],
    recognitions: [],
    recognitions_capped: false,
    goals_reached: [],
    one_percent_club: [],
  };
}

function json(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

let fetchMock: jest.Mock;

function stub({
  rosterStatus = 200,
  rosterBody,
  earnedStatus = 200,
  earnedBody,
}: { rosterStatus?: number; rosterBody?: unknown; earnedStatus?: number; earnedBody?: unknown } = {}) {
  fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/pilot/athletes/list')) {
      if (rosterBody !== undefined) return json(rosterStatus, rosterBody);
      return json(rosterStatus, rosterStatus === 200 ? { items: ROSTER } : {});
    }
    if (url.includes('/api/pilot/earned/athlete')) {
      const id = new URL(url, 'http://localhost').searchParams.get('athlete_id');
      if (earnedBody !== undefined) return json(earnedStatus, earnedBody);
      return json(earnedStatus, earnedStatus === 200 ? earnedFor(id) : { ok: false });
    }
    throw new Error(`unexpected ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
}

function earnedReads(): string[] {
  return fetchMock.mock.calls
    .map(([input]) => new URL(String(input), 'http://localhost'))
    .filter((url) => url.pathname.includes('/api/pilot/earned/'))
    .map((url) => url.searchParams.get('athlete_id') ?? '');
}

async function renderPage() {
  await act(async () => {
    render(<CoachEarnedPage />);
  });
  await act(async () => {});
}

async function pick(athleteId: string) {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: athleteId } });
  });
  await act(async () => {});
}

describe('the coach\'s earned page', () => {
  test('reads nobody until a coach picks, then only the athlete picked, as a third person reads it', async () => {
    stub();
    await renderPage();
    expect(earnedReads()).toEqual([]);
    // The roster, by name.
    expect(screen.getByRole('option', { name: 'Avery Roe' })).toBeTruthy();

    await pick('ath-a');
    expect(earnedReads()).toEqual(['ath-a']);
    // Whose record it is: the card itself names nobody.
    expect(screen.getByRole('heading', { name: 'For Avery Roe' })).toBeTruthy();
    expect(screen.getByText('They marked it themselves', { exact: false })).toBeTruthy();
    expect(document.body.textContent).not.toContain('You marked it');
  });

  test('picking nobody again reads nobody and clears the record', async () => {
    stub();
    await renderPage();
    await pick('ath-a');
    await pick('');

    expect(earnedReads()).toEqual(['ath-a']);
    expect(screen.queryByText('“ath-a”')).toBeNull();
    expect(document.body.textContent).not.toContain('could not be read');
  });

  test('a slow answer for the athlete picked before never lands under the athlete picked after', async () => {
    stub();
    let releaseA: (() => void) | undefined;
    const base = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).includes('athlete_id=ath-a')) {
        await new Promise<void>((resolve) => { releaseA = resolve; });
      }
      return base(input);
    });
    await renderPage();

    await pick('ath-a');
    await pick('ath-b');
    expect(screen.getByText('“ath-b”')).toBeTruthy();
    await act(async () => {
      releaseA?.();
    });
    await act(async () => {});

    expect(earnedReads()).toEqual(['ath-a', 'ath-b']);
    expect(screen.getByText('“ath-b”')).toBeTruthy();
    expect(screen.queryByText('“ath-a”')).toBeNull();
  });

  test.each([
    ['a refused roster read', { rosterStatus: 500 }],
    ['a 200 without the list', { rosterBody: { ok: true } }],
  ])('%s says so, is not an empty gym, and reads no record', async (_label, options) => {
    stub(options);
    await renderPage();

    expect(screen.getByText('The athlete list could not be read, so there is nobody to pick. Reload the page to try again.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('No athletes on your roster');
    expect(earnedReads()).toEqual([]);
  });

  test('a late failure for the athlete picked before never replaces the athlete picked after', async () => {
    stub();
    let failA: (() => void) | undefined;
    const base = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).includes('athlete_id=ath-a')) {
        await new Promise<void>((resolve) => { failA = resolve; });
        return json(500, { ok: false });
      }
      return base(input);
    });
    await renderPage();

    await pick('ath-a');
    await pick('ath-b');
    await act(async () => {
      failA?.();
    });
    await act(async () => {});

    expect(screen.getByText('“ath-b”')).toBeTruthy();
    expect(document.body.textContent).not.toContain('could not be read');
  });

  test('a failed record read says so, never "nothing here yet", and a retry reads again', async () => {
    stub({ earnedStatus: 500 });
    await renderPage();
    await pick('ath-a');

    expect(screen.getByText('This could not be read right now. This is not a statement that nothing has been earned.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Nothing here yet');

    stub();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    await act(async () => {});
    expect(earnedReads()).toEqual(['ath-a']);
    expect(screen.getByText('“ath-a”')).toBeTruthy();
  });

  test('a 200 without the five lists is a failed read, not "nothing here yet"', async () => {
    stub({ earnedBody: { ok: true, session_seals: [], milestones: [], recognitions: [], goals_reached: [] } });
    await renderPage();
    await pick('ath-a');

    expect(screen.getByText('This could not be read right now. This is not a statement that nothing has been earned.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Nothing here yet');
  });

  test('the page is the coach\'s only (Q1 A)', async () => {
    stub();
    const { container } = render(<CoachEarnedPage />);
    await act(async () => {});
    expect(container.querySelector('[data-allowed-roles]')?.getAttribute('data-allowed-roles')).toBe('coach');
  });
});

describe('one name, held in one constant', () => {
  test('the h1, the door label and the directory all equal the constant; the door is the coach\'s', () => {
    const source = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
    const h1 = /<h1[^>]*>\s*([^<{]+?)\s*<\/h1>/.exec(source)?.[1];
    expect(h1).toBe(EARNED_PAGE_NAME);
    expect(path.basename(__dirname)).toBe(EARNED_PAGE_SLUG);

    const door = BUILDING.find((each) => each.href === `/coach/${EARNED_PAGE_SLUG}`);
    expect(door?.label).toBe(EARNED_PAGE_NAME);
    expect(door?.roles).toEqual(['coach']);
  });
});

describe('the floor minimums (a coach reads this on the floor)', () => {
  /** Text below --t-md, as src/design/athleteKioskTypeFloor.test.ts spells it. */
  const BELOW_FLOOR = /--t-(?:sm|xs)\b|\btext-(?:xs|sm)\b|text-\[\d+(?:\.\d+)?px\]|fontSize:\s*['"]?\d+(?:\.\d+)?px|font-size:\s*\d+(?:\.\d+)?px/;
  const code = (source: string) => source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/^\s*\/\/.*$/gm, '');

  test.each(['app/coach/locker/page.tsx', 'components/earnedRead.tsx'])('%s declares no text below --t-md', (file) => {
    const source = code(fs.readFileSync(path.join(__dirname, '../../..', file), 'utf8'));
    expect(source.split('\n').filter((line) => BELOW_FLOOR.test(line))).toEqual([]);
  });

  test('the picker and the retry wear the kiosk classes that make them 55px', async () => {
    // The design system's .select and .btn set their own height unlayered, which a
    // Tailwind height cannot beat; .input--kiosk and .btn--kiosk are what lift them
    // (kioskTapFloor.test.tsx records the measurement).
    stub({ earnedStatus: 500 });
    await renderPage();
    await pick('ath-a');
    expect(screen.getByLabelText('Athlete').className.split(' ')).toEqual(expect.arrayContaining(['select', 'input--kiosk']));
    expect(screen.getByRole('button', { name: 'Try again' }).className.split(' ')).toContain('btn--kiosk');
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

describe('REREAD-4 PR b: the coach\'s Locker on return', () => {
  test('the athlete on screen is read again on return and shows the new record', async () => {
    stub();
    await renderPage();
    await pick('ath-a');
    expect(earnedReads()).toEqual(['ath-a']);
    stub({ earnedBody: { ...earnedFor('ath-a'), session_seals: [{ sessions: 10, earned_on: '2026-12-01' }] } });
    await comeBack();
    expect(screen.getByText('10 sessions logged')).toBeTruthy();
    expect(earnedReads()).toEqual(['ath-a']);
  });

  test('nothing is read on return until an athlete is picked', async () => {
    stub();
    await renderPage();
    await comeBack();
    expect(earnedReads()).toEqual([]);
  });

  test('a failed return read keeps the card on screen', async () => {
    stub({ earnedBody: { ...earnedFor('ath-a'), session_seals: [{ sessions: 10, earned_on: '2026-12-01' }] } });
    await renderPage();
    await pick('ath-a');
    expect(screen.getByText('10 sessions logged')).toBeTruthy();
    stub({ earnedStatus: 500 });
    await comeBack();
    expect(screen.getByText('10 sessions logged')).toBeTruthy();
    expect(screen.queryByText(/could not be read right now/)).toBeNull();
  });

  test('a refused return read (access removed meanwhile) drops the card instead of keeping it', async () => {
    stub({ earnedBody: { ...earnedFor('ath-a'), session_seals: [{ sessions: 10, earned_on: '2026-12-01' }] } });
    await renderPage();
    await pick('ath-a');
    expect(screen.getByText('10 sessions logged')).toBeTruthy();
    stub({ earnedStatus: 403 });
    await comeBack();
    expect(screen.queryByText('10 sessions logged')).toBeNull();
    expect(screen.getByText(/could not be read right now/)).toBeTruthy();
  });
});
