/**
 * @jest-environment jsdom
 */

/*
 * An adult's own earned page (lane FLOORCARD, FC-3b; plan section 4, "one
 * page, gated to the adult gym roles, showing the signed-in person's own
 * card; a door in the Office corridor"). What is worth a test:
 *   1. their own card: the page asks for no one by id, and reads only
 *      GET /api/pilot/earned/me (Q4 A, the person only);
 *   2. a failed read never reads as "nothing here yet", and can be retried;
 *   3. the gate is the plan's seven roles (section 5, line 6), as the client
 *      spells them; the door shows to the same roles and sits in the Office;
 *   4. the page's name is one constant, held equal to the h1 and the door, and
 *      it is not the athlete page's name: a coach and a parent already have a
 *      door by that name (FC-1c), for an athlete's page.
 */

import fs from 'node:fs';
import path from 'node:path';

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

import AdultEarnedPage from './page';
import { BUILDING } from '@/components/buildingMap';
import { ADULT_EARNED_PAGE_NAME, EARNED_PAGE_NAME, EARNED_PAGE_SLUG } from '@/components/EarnedItemsCard';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children, allowedRoles }: { readonly children: ReactNode; readonly allowedRoles: string[] }) => (
    <div data-allowed-roles={allowedRoles.join(',')}>{children}</div>
  ),
}));

const CARD = {
  ok: true,
  parts: ['certifications'],
  sessions_coached: [],
  drills_floor_tested: [],
  development_goals_completed: [],
  certifications: [{ clearance_type_id: 'ct-cpr', name: 'CPR and First Aid', issuing_authority: 'Red Cross', issued_on: '2026-01-05' }],
  family_goals_met: [],
};

/** The plan's seven roles as the client spells them: organization_admin and admin are both 'admin' there. */
const PAGE_ROLES = ['coach', 'parent', 'admin', 'staff', 'volunteer', 'board'];

function json(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

let fetchMock: jest.Mock;

function stub({ status = 200, card = CARD as unknown } = {}) {
  fetchMock = jest.fn(async (url: string) => {
    if (url.includes('/api/pilot/earned/me')) return json(status, status === 200 ? card : { ok: false });
    throw new Error(`unexpected ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
}

async function renderPage() {
  await act(async () => {
    render(<AdultEarnedPage />);
  });
}

describe('an adult\'s own earned page', () => {
  test('reads the signed-in person\'s own card, naming no one', async () => {
    stub();
    await renderPage();

    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([expect.stringMatching(/\/api\/pilot\/earned\/me$/)]);
    expect(screen.getByText('CPR and First Aid')).toBeTruthy();
  });

  test('a failed read says so, never "nothing here yet", and a retry reads again', async () => {
    stub({ status: 500 });
    await renderPage();

    expect(screen.getByText('This page could not be read right now. Nothing you earned has gone anywhere.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Nothing here yet');

    stub();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(screen.getByText('CPR and First Aid')).toBeTruthy();
  });

  test('a reply missing a list is a failed read, not an empty card', async () => {
    stub({ card: { ok: true, parts: ['certifications'] } });
    await renderPage();

    expect(screen.getByText('This page could not be read right now. Nothing you earned has gone anywhere.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Nothing here yet');
  });

  test('the page admits the plan\'s seven adult gym roles, and no athlete', async () => {
    stub();
    const { container } = render(<AdultEarnedPage />);
    await act(async () => {});
    expect(container.querySelector('[data-allowed-roles]')?.getAttribute('data-allowed-roles')).toBe(PAGE_ROLES.join(','));
  });
});

describe('one name, held in one constant', () => {
  const source = fs.readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
  const door = BUILDING.find((each) => each.href === `/${EARNED_PAGE_SLUG}`);

  test('the h1, the door label and the directory all follow the constants', () => {
    const h1 = /<h1[^>]*>\s*([^<{]+?)\s*<\/h1>/.exec(source)?.[1];
    expect(h1).toBe(ADULT_EARNED_PAGE_NAME);
    expect(path.basename(__dirname)).toBe(EARNED_PAGE_SLUG);
    expect(door?.label).toBe(ADULT_EARNED_PAGE_NAME);
  });

  test('the door is in the Office, for the same roles the page admits', () => {
    expect(door?.room).toBe('office');
    expect(door?.roles).toEqual(PAGE_ROLES);
  });

  test('it is not the athlete page\'s name, so no menu shows two doors of one name', () => {
    expect(ADULT_EARNED_PAGE_NAME).not.toBe(EARNED_PAGE_NAME);
    expect(BUILDING.filter((each) => each.label === ADULT_EARNED_PAGE_NAME)).toHaveLength(1);
  });

  test('the name is not "Floor Card" (App Overwatch, plan GO)', () => {
    expect(ADULT_EARNED_PAGE_NAME.toLowerCase()).not.toContain('floor card');
  });
});
