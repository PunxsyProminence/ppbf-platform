/**
 * @jest-environment jsdom
 */

// THE GYM OFFICE IN BOTH LOOKS, through the page itself (issue #3131, lane F). The new look is a drawing: the same
// reads, the same words, the same presses. So the page is drawn both ways from one server, and whatever the old one
// says or offers the new one must too, on every tab, with every read answered, empty, refused or still waiting.

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

import { LOOK_KEY } from '@/components/look/looks';

import PeopleConsolePage from './page';

jest.mock('@/components/RoleSessionGate', () => ({ __esModule: true, default: ({ children }: { children: ReactNode }) => children }));
let mockRole = 'organization_admin';
jest.mock('@/components/usePilotSession', () => ({
  usePilotSession: () => ({ loading: false, role: mockRole, accountId: 'boss', authProvider: 'microsoft' }),
  isOrganizationAdminSessionRole: (role: string) => role === 'organization_admin',
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

const LONG = 'Wilhelmina Josephine Featherstonehaugh-Nakamura-Vanderwoude';
const member = (account_id: string, role: string, over: object = {}) => ({
  account_id, role, login_email: role === 'athlete' ? null : `${account_id}@gym.example`, auth_provider: role === 'athlete' ? 'ppbf_local' : 'microsoft',
  athlete_id: null, active_flag: true, has_pin: false, membership_active: true, created_at: '2026-09-01T12:00:00Z', ...over,
});
const MEMBERS = [
  member('boss', 'organization_admin'),
  member('coach-one', 'coach', { staff_display_name: LONG }),
  member('helper', 'volunteer', { active_flag: false }),
  member('oldpin', 'staff', { auth_provider: 'ppbf_local' }),
  member('mum', 'parent', { guardian_recorded_name: 'Dana Example' }),
  member('nobodys', 'parent', { guardian_recorded_name: 'Sam Stranded' }),
  member('kid', 'athlete', { athlete_id: 'ath-001', has_pin: true }),
  member('newkid', 'athlete', { athlete_id: 'ath-002' }),
];
const ROSTER = [['ath-001', 'Ace Example', 'kid'], ['ath-002', LONG, 'newkid'], ['ath-003', 'No Login', null]]
  .map(([athlete_id, full_name, account_id]) => ({ athlete_id, full_name, account_id, account_active: true, has_pin: false, account_updated_at: null }));
const LINKS = [
  { account_id: 'mum', parent_id: 'p1', athlete_id: 'ath-001', athlete_full_name: 'Ace Example', relationship_to_athlete: 'mother' },
  { account_id: 'mum', parent_id: 'p1', athlete_id: 'ath-009', athlete_full_name: 'Grown Example', relationship_to_athlete: 'mother', link_ended: true },
];
const STAFF = 'GET /api/pilot/admin/staff';
const DIRECTORY = 'GET /api/pilot/admin/athlete-pin-directory';
const FULL: Record<string, unknown> = {
  [STAFF]: { ok: true, organization_name: 'Example Gym', members: MEMBERS, guardian_links: LINKS },
  [DIRECTORY]: { ok: true, items: ROSTER },
};

type Look = 'old' | 'new';
let asked: string[] = [];
let server: Record<string, unknown> = {};
const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });

async function open(look: Look, answers: Record<string, unknown> = FULL, address = '/admin/people') {
  cleanup();
  window.history.replaceState(null, '', address);
  window.localStorage.setItem(LOOK_KEY, look === 'new' ? 'try' : 'old');
  asked = [];
  server = answers;
  global.fetch = jest.fn((url: unknown, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(url).replace(/^https?:\/\/[^/]+/, '')}`;
    asked.push(`${key} ${String(init?.body ?? '')}`);
    const body = server[key];
    if (body === 'waiting') return new Promise(() => {});
    return Promise.resolve({ ok: body !== undefined && !(body as { error?: string }).error, status: body ? 400 : 500, json: async () => body ?? {} });
  }) as unknown as typeof fetch;
  const { container } = render(<PeopleConsolePage />);
  await settle();
  return container;
}

/** Everything the page says, and everything it offers with the name a screen reader gives it. Order is each look's own. */
function told(box: HTMLElement) {
  const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  const words: string[] = [];
  while (walker.nextNode()) { const text = walker.currentNode.textContent?.replace(/\s+/g, ' ').trim(); if (text) words.push(text); }
  const offers = [...box.querySelectorAll('a, button, input, select, option, textarea')].map((one) => [
    one.tagName, one.getAttribute('aria-label') ?? (one as HTMLInputElement).labels?.[0]?.textContent ?? one.textContent, one.getAttribute('href'), one.id,
    (one as HTMLInputElement).disabled, (one as HTMLInputElement).required, (one as HTMLInputElement).value,
  ].join('|'));
  const notices = [...box.querySelectorAll('[role="alert"], [role="status"]')].map((one) => `${one.getAttribute('role')}: ${one.textContent}`);
  return { words: words.sort(), offers: offers.sort(), notices };
}
/** The only things the new look says that the old one does not, and the other way about. */
function sameBut(oldBox: ReturnType<typeof told>, newBox: ReturnType<typeof told>) {
  expect(newBox.words.filter((one) => one !== 'Front desk' && one !== 'Office pages')).toEqual(oldBox.words.filter((one, i, all) => one !== 'People' || all.indexOf(one) !== i));
  expect(newBox.offers.filter((one) => !one.includes('#office-pages'))).toEqual(oldBox.offers);
  expect(newBox.notices).toEqual(oldBox.notices);
}
const isNew = (box: HTMLElement) => box.querySelector('.rack, .tabs') !== null;
const bothWays = async (answers: Record<string, unknown>, address?: string, then: () => Promise<void> = async () => {}) => {
  const seen = [];
  for (const look of ['old', 'new'] as const) {
    const box = await open(look, answers, address);
    expect(isNew(box)).toBe(look === 'new');
    await then();
    seen.push({ ...told(box), asked: [...asked] });
  }
  expect(seen[1].asked).toEqual(seen[0].asked);
  sameBut(seen[0], seen[1]);
  return seen[1];
};
const press = async (name: string | RegExp, inside: HTMLElement = document.body) => { fireEvent.click(within(inside).getAllByRole('button', { name })[0]); await settle(); };
const card = (name: string) => screen.getAllByRole('row').find((row) => row.textContent?.startsWith(name)) as HTMLElement;

beforeEach(() => { mockRole = 'organization_admin'; window.localStorage.clear(); });

describe('says and offers what the old look does', () => {
  it.each([
    ['a full roster', FULL, 'Dana Example'],
    ['an empty gym', { ...FULL, [STAFF]: { ok: true, members: [], guardian_links: [] }, [DIRECTORY]: { ok: true, items: [] } }, 'Nobody here yet.'],
    ['a roster still being read', { [STAFF]: 'waiting', [DIRECTORY]: 'waiting' }, 'Loading your gym roster...'],
    ['a refused read', { [STAFF]: { error: 'Not allowed here' } }, 'Not allowed here'],
    ['athletes that could not be read', { [STAFF]: FULL[STAFF] }, 'The athlete roster could not be read, so athlete rows offer no new activation code, sign-out, deactivate, reactivate or Microsoft sign-in reset. Reload the page to try again.'],
    ['guardian links that could not be read', { ...FULL, [STAFF]: { ok: true, members: MEMBERS } }, 'Guardian links could not be read'],
  ])('with %s, on every tab', async (_what, answers, says) => {
    expect((await bothWays(answers)).words).toContain(says);
    await bothWays(answers, '/admin/people?tab=add-athlete');
    await bothWays(answers, '/admin/people?tab=invite-staff&role=parent');
  });

  it('when the roster is searched, and when nobody matches', async () => {
    const find = (value: string) => async () => { fireEvent.change(screen.getByLabelText('Find a person'), { target: { value } }); await settle(); };
    await bothWays(FULL, undefined, find('ace'));
    expect((await bothWays(FULL, undefined, find('zzzz'))).words).toContain('No one on the roster matches. Clear the box to see everyone.');
  });

  it('to somebody whose job this page is not', async () => {
    mockRole = 'platform_owner';
    const [was, is] = [told(await open('old')), told(await open('new'))];
    expect(is).toEqual(was);
    expect(is.words).toContain('People is managed per gym');
  });
});

describe('every press is armed first, then asks the server the same thing', () => {
  const ok = { ok: true };
  it.each([
    ['Ace Example', 'Issue New Activation Code', 'Issue The New Code', 'POST /api/pilot/admin/accounts/pin-reset', { ...ok, activation_code: 'TEST-CODE', expires_at: '2027-01-05T00:00:00Z' }],
    ['Ace Example', /out on every device/, 'Sign Them Out', 'POST /api/pilot/admin/accounts/revoke', ok],
    [LONG, /^Deactivate/, 'Confirm Deactivate', 'POST /api/pilot/admin/accounts/deactivate', ok],
    [LONG, /^Reset Microsoft/, 'Confirm Reset', 'POST /api/pilot/admin/accounts/microsoft-unbind', { ...ok, cleared: true }],
    [LONG, /^Clear labelling/, 'Confirm Clear', 'DELETE /api/pilot/teach-shadow/labeller-pin', { ...ok, cleared: true }],
    ['Oldpin', /^Repair/, 'Confirm Repair', 'POST /api/pilot/admin/accounts/repair-auth-provider', ok],
    ['Dana Example', 'Remove', 'Confirm Remove', 'DELETE /api/pilot/admin/staff', ok],
  ])('%s: %s', async (who, first, second, route, answer) => {
    for (const reply of [answer, { error: 'The server said no.' }]) {
      const armed: Array<string | null> = [];
      const seen = await bothWays({ ...FULL, [route]: reply }, undefined, async () => {
        const before = asked.length;
        await press(first, card(who));
        expect(asked).toHaveLength(before);
        // What it says before the second press is the same in both looks.
        armed.push(card(who).textContent);
        await press(second, card(who));
        expect(asked[before]).toMatch(route);
      });
      expect(armed[1]).toBe(armed[0]);
      if (reply !== answer) expect(seen.words).toContain('The server said no.');
    }
  });

  it('switches somebody back on, names a coach, and moves a guardian', async () => {
    await bothWays({ ...FULL, 'POST /api/pilot/admin/accounts/deactivate': ok }, undefined, () => press(/^Reactivate/));
    await bothWays({ ...FULL, 'PATCH /api/pilot/admin/staff': ok }, undefined, async () => {
      await press('Edit Name');
      fireEvent.change(screen.getByLabelText(/^Name for/), { target: { value: 'Jordan Example' } });
      await press('Save Name');
      expect(asked.join()).toContain('"display_name":"Jordan Example"');
    });
    await bothWays({ ...FULL, 'POST /api/pilot/admin/guardian-login': ok }, undefined, async () => {
      await press(/To New Email$/);
      fireEvent.change(screen.getByLabelText('New email'), { target: { value: 'new@gym.example' } });
      await press('Confirm Move');
      expect(asked.join()).toContain('"to_email":"new@gym.example"');
    });
  });

  it('adds an athlete, and shows the code once, until Done', async () => {
    const answers = {
      ...FULL,
      'POST /api/pilot/athletes': ok,
      'POST /api/pilot/admin/athlete-accounts': { ...ok, activation_code: 'TEST-CODE', expires_at: '2027-01-05T00:00:00Z' },
      'POST /api/pilot/athletes/get': { ok: true, found: false },
    };
    const add = async () => {
      const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
      type('Full name', 'New Example'); type('Date of birth', '2012-02-02'); type('Weight class', 'fly'); type('Emergency contact note', 'Dana'); type('Coach', 'coach-one'); type('Sign-in ID', 'southpaw12');
      await press('Add Athlete & Get Code');
    };
    const seen = await bothWays(answers, '/admin/people?tab=add-athlete', add);
    expect(seen.words).toEqual(expect.arrayContaining(['TEST-CODE', 'southpaw12', 'Next: add a guardian']));
    await press('Done');
    expect(screen.queryByText('TEST-CODE')).toBeNull();
  });

  it('invites a coach', async () => {
    await bothWays({ ...FULL, 'POST /api/pilot/admin/staff': ok }, '/admin/people?tab=invite-staff', async () => {
      fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'fresh@gym.example' } });
      await press('Add To My Gym');
      expect(asked.join()).toContain('"login_email":"fresh@gym.example"');
    });
  });
});

describe('the rack', () => {
  it('is still a table to a screen reader: five named columns, one row a person, in the server\'s order', async () => {
    await open('new');
    const table = screen.getByRole('table', { name: 'Everyone in this gym' });
    expect(within(table).getAllByRole('columnheader').map((one) => one.textContent)).toEqual(['Person', 'Role', 'Sign-in', 'Sees', 'Actions']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(MEMBERS.length);
    // A browser drops these from a table that is laid out as cards, so each is written on the element.
    for (const one of table.querySelectorAll('thead, tbody, tr, th, td')) expect(one.hasAttribute('role')).toBe(true);
    for (const row of rows) expect([...row.children].map((cell) => cell.getAttribute('data-what'))).toEqual(['Person', 'Role', 'Sign-in', 'Sees', 'Actions']);
    expect(rows[4].textContent).toMatch(/^Dana Example/);
  });

  it('marks the open tab in more than colour, and follows a press', async () => {
    await open('new');
    const tab = (name: string | RegExp) => screen.getByRole('button', { name });
    expect(tab('Everyone (8)').getAttribute('aria-current')).toBe('true');
    await press('Add Athlete');
    expect(tab('Add Athlete').getAttribute('aria-current')).toBe('true');
    expect(tab('Everyone (8)').hasAttribute('aria-current')).toBe(false);
  });

  it('takes the Office pages link to the office pages', async () => {
    const box = await open('new');
    const link = screen.getByRole('link', { name: 'Office pages' });
    expect(box.querySelector(link.getAttribute('href') as string)?.contains(screen.getByRole('navigation', { name: 'Office pages' }))).toBe(true);
  });
});
