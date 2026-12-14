/**
 * @jest-environment jsdom
 */

/*
 * The guardian's earned page (lane FLOORCARD, FC-1c). What is worth a test:
 *   1. the child it reads is one of this guardian's, by the family pages' one
 *      picker (the shared checks are in ../chosenChildPreselect.test.tsx);
 *   2. a slow answer for the child picked before never lands under the child
 *      picked after;
 *   3. a failed read, of the children or of the record, never reads as "none";
 *   4. the items are framed for a family (audience 'family');
 *   5. one name, and the door is the guardian's only.
 */

import fs from 'node:fs';
import path from 'node:path';

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import ParentEarnedPage from './page';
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

const KIDS = [
  { athlete_id: 'kid-a', full_name: 'Avery Doe' },
  { athlete_id: 'kid-b', full_name: 'Blake Doe' },
];

function earnedFor(sessions: number) {
  return {
    ok: true,
    session_seals: [{ sessions, earned_on: '2026-10-02' }],
    milestones: [
      { milestone_key: 'conditioning.plank_one_minute', awarded_by_role: 'self', coach_display_name: null, note: '', awarded_at: '2026-11-21T18:00:00.000Z' },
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
  kids = KIDS as Array<{ athlete_id: string; full_name: string }>,
  kidsStatus = 200,
  kidsBody,
  earnedStatus = 200,
}: { kids?: Array<{ athlete_id: string; full_name: string }>; kidsStatus?: number; kidsBody?: unknown; earnedStatus?: number } = {}) {
  fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/pilot/athletes/list')) {
      if (kidsBody !== undefined) return json(kidsStatus, kidsBody);
      return json(kidsStatus, kidsStatus === 200 ? { items: kids } : {});
    }
    if (url.includes('/api/pilot/earned/athlete')) {
      const id = new URL(url, 'http://localhost').searchParams.get('athlete_id');
      return json(earnedStatus, earnedStatus === 200 ? earnedFor(id === 'kid-b' ? 13 : 5) : { ok: false });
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
    render(<ParentEarnedPage />);
  });
  await act(async () => {});
}

afterEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe('the guardian\'s earned page', () => {
  test('a one-child family opens on that child, in a family\'s words', async () => {
    stub({ kids: [KIDS[0]] });
    await renderPage();

    expect(earnedReads()).toEqual(['kid-a']);
    // The catalogue's family words for five sessions and for a mark the child made.
    expect(screen.getByText('They marked it themselves', { exact: false })).toBeTruthy();
    expect(document.body.textContent).not.toContain('You marked it');
  });

  test('a slow answer for the child picked before never lands under the child picked after', async () => {
    stub();
    let releaseA: (() => void) | undefined;
    const base = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).includes('athlete_id=kid-a')) {
        await new Promise<void>((resolve) => { releaseA = resolve; });
      }
      return base(input);
    });
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Avery Doe' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Blake Doe' }));
    });
    await act(async () => {});
    // Blake's answer (13 sessions) is on screen, under Blake's name.
    expect(screen.getByRole('heading', { name: 'For Blake Doe' })).toBeTruthy();
    const blakeText = document.body.textContent;
    await act(async () => {
      releaseA?.();
    });
    await act(async () => {});

    expect(earnedReads()).toEqual(['kid-a', 'kid-b']);
    expect(document.body.textContent).toBe(blakeText);
  });

  test.each([
    ['a refused read', { kidsStatus: 500 }],
    ['a 200 without the list', { kidsBody: { ok: true } }],
  ])('children that could not be read (%s) are not "no child linked", and no record is read', async (_label, options) => {
    stub(options);
    await renderPage();

    expect(screen.getByText('Your linked children could not be loaded. This is not a statement that you have none. Reload and try again.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('No child is linked');
    expect(earnedReads()).toEqual([]);
  });

  test('a guardian with no linked child is told so, and no record is read', async () => {
    stub({ kids: [] });
    await renderPage();

    expect(screen.getByText('No child is linked to this account yet. The gym\'s administrator sets that link up.')).toBeTruthy();
    expect(earnedReads()).toEqual([]);
  });

  test('a failed record read says so, never "nothing here yet", and a retry reads again', async () => {
    stub({ kids: [KIDS[0]], earnedStatus: 500 });
    await renderPage();

    expect(screen.getByText('This could not be read right now. This is not a statement that nothing has been earned.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Nothing here yet');

    stub({ kids: [KIDS[0]] });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    await act(async () => {});
    expect(earnedReads()).toEqual(['kid-a']);
    expect(screen.getByText('They marked it themselves', { exact: false })).toBeTruthy();
  });

  test('the page is the guardian\'s only', async () => {
    stub({ kids: [KIDS[0]] });
    const { container } = render(<ParentEarnedPage />);
    await act(async () => {});
    expect(container.querySelector('[data-allowed-roles]')?.getAttribute('data-allowed-roles')).toBe('parent');
  });
});

describe('one name, held in one constant', () => {
  test('the h1, the door label and the directory all equal the constant; the door is the guardian\'s', () => {
    const source = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
    const h1 = /<h1[^>]*>\s*([^<{]+?)\s*<\/h1>/.exec(source)?.[1];
    expect(h1).toBe(EARNED_PAGE_NAME);
    expect(path.basename(__dirname)).toBe(EARNED_PAGE_SLUG);

    const door = BUILDING.find((each) => each.href === `/parent/${EARNED_PAGE_SLUG}`);
    expect(door?.label).toBe(EARNED_PAGE_NAME);
    expect(door?.roles).toEqual(['parent']);
  });
});

describe('CAPS-2 (23F-F8): a guardian whose link was removed meanwhile does not keep the child\'s card', () => {
  const POS = { created_at: '2026-11-22 18:00:00.000123+00', recognition_id: 'r-2' };
  const WITH_OLDER = {
    ...earnedFor(5),
    athlete_id: 'kid-a',
    recognitions: [0, 1, 2].map((i) => ({
      recognition_id: `r-${i}`, coach_display_name: 'Coach J.', kind: 'good_partner', note: `Note ${i}`, created_at: '2026-11-22T18:00:00.000Z',
    })),
    recognitions_capped: true,
    recognitions_next: POS,
  };

  function stubOlder(olderStatus: number) {
    fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/pilot/athletes/list')) return json(200, { items: [KIDS[0]] });
      if (url.includes('/api/pilot/earned/athlete')) return json(200, WITH_OLDER);
      if (url.includes('/api/pilot/achievements/recognition')) return json(olderStatus, {});
      throw new Error(`unexpected ${url}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  }

  test.each([401, 403, 404])('a refused "Show older" (%s) drops the card: this reading is failed', async (status) => {
    stubOlder(status);
    await renderPage();
    expect(screen.getByText('Note 0', { exact: false })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });

    expect(screen.queryByText('Note 0', { exact: false })).toBeNull();
    expect(screen.getByText(/This could not be read right now/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  test.each([400, 500, 503])('%s keeps the card and offers the older ones again', async (status) => {
    stubOlder(status);
    await renderPage();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    });

    expect(screen.getByText('Note 0', { exact: false })).toBeTruthy();
    expect(screen.getByText('Older ones could not be read just now.')).toBeTruthy();
  });
});
