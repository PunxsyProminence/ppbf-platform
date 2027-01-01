/**
 * @jest-environment jsdom
 */

// The header is where the comment box lives, because it is the one surface
// every signed-in person already has in front of them. Two things must stay
// true of it: the box reaches everyone, including a child on a PIN session, and
// the triage link reaches only the people who work that queue.

import type { ReactNode } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';

import { usePathname } from 'next/navigation';

import GlobalRoleHeader from './GlobalRoleHeader';
import { OrganizationProfileProvider } from './OrganizationProfileProvider';
import { PPBF_PROFILE } from '@/src/testing/organizationProfileFixtures';
import { BUILDING } from './buildingMap';
import WallWear from './look/WallWear';
import { landed } from './look/wear/marks';
import { getRoleSessionSnapshot, loadAuthoritativeRoleSession, persistAuthoritativeRoleSession } from './roleSession';
import { keepWear } from '@/src/lib/keptWear';

const mockUsePathname = usePathname as jest.MockedFunction<typeof usePathname>;

const mockReplace = jest.fn();

jest.mock('next/navigation', () => ({
  usePathname: jest.fn(() => '/dashboard'),
  useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, className }: { readonly children: ReactNode; readonly href: string; readonly className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

const mockClearRoleSession = jest.fn();

jest.mock('./roleSession', () => ({
  getRoleSessionSnapshot: jest.fn(),
  subscribeRoleSession: () => () => {},
  clearRoleSession: () => mockClearRoleSession(),
  loadAuthoritativeRoleSession: jest.fn(),
  persistAuthoritativeRoleSession: jest.fn(),
}));

// Lane U1, AS2-b: the idle watcher itself is tested in tabletIdleSignOut.test.tsx;
// here only where the bar mounts it, and whether with its plate.
jest.mock('./TabletIdleSignOut', () => ({
  __esModule: true,
  default: ({ showPlate = true }: { readonly showPlate?: boolean }) => (
    <span data-testid="tablet-idle-watch" data-plate={String(showPlate)} />
  ),
}));

const mockSnapshot = getRoleSessionSnapshot as jest.MockedFunction<typeof getRoleSessionSnapshot>;
const mockLoadAuthoritative = loadAuthoritativeRoleSession as jest.MockedFunction<typeof loadAuthoritativeRoleSession>;
const mockPersistAuthoritative = persistAuthoritativeRoleSession as jest.MockedFunction<typeof persistAuthoritativeRoleSession>;

function renderAs(role: string | null) {
  mockSnapshot.mockReturnValue(
    role === null ? null : ({ role, expiresAt: Date.now() + 60_000 } as never),
  );
  render(<GlobalRoleHeader />);
}

beforeEach(() => {
  mockUsePathname.mockReturnValue('/dashboard');
  // Every render with no cached session now fires the self-heal check (see
  // GlobalRoleHeader's effect). Defaulting it to a pending, never-resolving
  // promise keeps the existing "before anyone is signed in" tests exercising
  // exactly the pre-auth render they intend, rather than a real fetch.
  mockLoadAuthoritative.mockReturnValue(new Promise(() => {}));
});

afterEach(() => {
  jest.clearAllMocks();
});

it.each(['athlete', 'parent', 'coach', 'volunteer', 'staff', 'board', 'admin', 'platform_owner'])(
  'gives a signed-in %s the comment box',
  (role) => {
    renderAs(role);

    expect(screen.getByRole('button', { name: /tell us/i })).toBeTruthy();
  },
);

// F-122: the role pill printed the session role raw ("platform_owner").
it.each([
  ['platform_owner', 'Platform Owner'],
  ['organization_admin', 'Gym Admin'],
  ['athlete', 'Athlete'],
])('names a signed-in %s in plain words on the bar', (role, words) => {
  renderAs(role);

  expect(screen.getByText(words)).toBeTruthy();
  expect(screen.queryByText(role)).toBeNull();
});

it('offers nothing to submit before anyone is signed in', () => {
  renderAs(null);

  expect(screen.queryByRole('button', { name: /tell us/i })).toBeNull();
});

// AS10-7 (lane AS-10; app scrub OFF-15; plan #2018 Q12 B): the link says the title of the page it
// opens, "Feedback Triage", read from its door in BUILDING (OD-2026-10-17-001 ruling 1).
const FEEDBACK_TRIAGE = BUILDING.find((door) => door.href === '/admin/feedback')?.label;

it.each(['admin', 'platform_owner'])('links %s to the queue they work, by its page title', (role) => {
  renderAs(role);

  expect(FEEDBACK_TRIAGE).toBe('Feedback Triage');
  const link = screen.getByRole('link', { name: FEEDBACK_TRIAGE }) as HTMLAnchorElement;
  expect(link.getAttribute('href')).toBe('/admin/feedback');
});

it.each(['athlete', 'parent', 'coach', 'volunteer', 'staff', 'board'])(
  'does not offer %s a way into other people submissions',
  (role) => {
    renderAs(role);

    // By address, so the check does not depend on the link's words.
    expect(document.querySelector('a[href="/admin/feedback"]')).toBeNull();
  },
);

/* THE OPERATIONS CONTROL, WHICH HAD NO COVERAGE AT ALL.

   It sat on this bar unconditionally -- every signed-in role, every route,
   one tab stop from Logout -- while the Triage link directly above it was
   already role-scoped. The owner decision of 2026-08-26 makes the hub
   administration, so for fourteen of the sixteen roles this control's only
   outcome was a redirect back to the dashboard they came from, with nothing
   said about why.

   Written as the same admitted/refused pair as Triage on purpose: these two
   controls sit beside each other and now answer the same shape of question,
   so a future reader can see at a glance that both are scoped. */
it.each(['admin', 'platform_owner'])('offers %s the Operations hub', (role) => {
  renderAs(role);

  const link = screen.getByRole('link', { name: 'Operations' }) as HTMLAnchorElement;
  expect(link.getAttribute('href')).toBe('/operations');
});

it.each(['athlete', 'parent', 'coach', 'volunteer', 'staff', 'board'])(
  'does not offer %s a control that would only bounce them',
  (role) => {
    renderAs(role);

    expect(screen.queryByRole('link', { name: 'Operations' })).toBeNull();
  },
);

it('offers a signed-out visitor nothing of the kind', () => {
  renderAs(null);

  expect(screen.queryByRole('link', { name: 'Operations' })).toBeNull();
});

/* The bar still has to be a bar. Removing a control from a row is exactly the
   change that quietly takes its neighbours with it, and Bell is the one exit
   every refused role still needs. */
it.each(['athlete', 'coach', 'parent', 'staff', 'volunteer', 'board'])(
  'still gives %s the rest of the session bar',
  (role) => {
    renderAs(role);

    // The session bar's own Home; the job bar may draw a second Home beside it (U-17, below).
    expect(screen.getAllByRole('link', { name: 'Home' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Logout' })).toBeTruthy();
  },
);

/* UI walk U-17: the bar and the job bar ("Your jobs") both said "Home" and
   named different addresses. Every "Home" on the header now names one page,
   the one the role lands on. */
const hrefsNamed = (name: string) => screen.queryAllByRole('link', { name }).map((link) => link.getAttribute('href'));

it.each([
  ['athlete', '/dashboard', 1],
  ['coach', '/coach/environment/intake-router', 2],
  ['parent', '/parent/dashboard', 2],
  ['admin', '/admin/people', 2],
  ['platform_owner', '/admin/platform', 2],
  ['staff', '/workspace', 2],
  ['volunteer', '/workspace', 2],
  ['board', '/board', 2],
])('every "Home" a %s sees on the header goes to %s', (role, page, count) => {
  renderAs(role);

  expect(hrefsNamed('Home')).toEqual(Array(count).fill(page));
});

it.each([
  ['the session bar', 0],
  ['the job bar', 1],
])("returns a parent on an open Parent Hub tab to Overview from %s's Home", (_where, index) => {
  mockUsePathname.mockReturnValue('/parent/dashboard');
  window.history.replaceState(null, '', '/parent/dashboard?tab=attendance');
  renderAs('parent');
  const home = screen.getAllByRole('link', { name: 'Home' })[index];

  const event = new MouseEvent('click', { bubbles: true, cancelable: true });
  act(() => {
    home.dispatchEvent(event);
  });

  expect(event.defaultPrevented).toBe(true);
  expect(window.location.search).toBe('');
  window.history.replaceState(null, '', '/');
});

/* The athlete workspace keeps its own note of the open tab, written only by its
   own setter. A tab changed in place from up here left that note on the tab the
   athlete had left, and the next check-in could move them to the Floor. */
it("does not change an athlete's open tab in place: Home loads the workspace afresh", () => {
  mockUsePathname.mockReturnValue('/athlete/dashboard');
  window.history.replaceState(null, '', '/athlete/dashboard?tab=my-dashboard');
  renderAs('athlete');
  const home = screen.getByRole('link', { name: 'Home' });
  let handledInPlace = true;
  home.addEventListener('click', (e) => {
    handledInPlace = e.defaultPrevented;
    e.preventDefault();
  });

  act(() => {
    home.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });

  expect(home.getAttribute('href')).toBe('/dashboard');
  expect(handledInPlace).toBe(false);
  expect(window.location.search).toBe('?tab=my-dashboard');
  window.history.replaceState(null, '', '/');
});

it("names a seat holder's two pages differently: Home is the seat, Board hub the job bar's", () => {
  mockSnapshot.mockReturnValue({ role: 'board', boardSeat: 'treasurer', expiresAt: Date.now() + 60_000 } as never);
  render(<GlobalRoleHeader />);

  expect(hrefsNamed('Home')).toEqual(['/board/treasurer']);
  expect(hrefsNamed('Board hub')).toEqual(['/board']);
});

// Regression coverage for the bug this branch fixes: the Logout button used
// to depend entirely on some OTHER component (RoleSessionGate, /login's own
// effect) having already populated the shared in-memory cache. A page
// without that gate left the bar stuck on the pre-auth look forever, even
// with a perfectly valid server session -- "no logout button" with no way
// to sign out short of already knowing to revisit /login.
describe('self-heal against the server when no session is cached', () => {
  it('asks the server directly, and persists what it finds', async () => {
    mockLoadAuthoritative.mockResolvedValue({
      ok: true,
      session: { role: 'coach', expiresAt: Date.now() + 60_000 },
      destination: '/coach/operations',
    });

    renderAs(null);

    await waitFor(() => {
      expect(mockLoadAuthoritative).toHaveBeenCalledWith(
        expect.stringContaining('/api/pilot/auth/session'),
        expect.anything(),
      );
    });

    // No explicit method: the endpoint only implements POST (RoleSessionGate
    // learned this the hard way -- see its fix for the 405-as-"logged out"
    // incident), and loadAuthoritativeRoleSession defaults to POST when the
    // caller doesn't override it.
    expect(mockLoadAuthoritative.mock.calls[0][1]).not.toHaveProperty('method');

    await waitFor(() => {
      expect(mockPersistAuthoritative).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'coach' }),
      );
    });
  });

  it('does not persist anything when the server says unauthenticated', async () => {
    mockLoadAuthoritative.mockResolvedValue({ ok: false, reason: 'unauthenticated' });

    renderAs(null);

    await waitFor(() => {
      expect(mockLoadAuthoritative).toHaveBeenCalled();
    });

    expect(mockPersistAuthoritative).not.toHaveBeenCalled();
  });

  it('does not ask the server once a session is already cached', async () => {
    renderAs('athlete');

    // Give any stray microtask a turn, then confirm nothing fired.
    await act(async () => {});

    expect(mockLoadAuthoritative).not.toHaveBeenCalled();
  });

  it('does not ask the server while sitting on /login', async () => {
    mockUsePathname.mockReturnValue('/login');

    renderAs(null);

    await act(async () => {});

    expect(mockLoadAuthoritative).not.toHaveBeenCalled();
  });
});

/* ==========================================================================
   P0.2 — A REFUSAL IS THE WHOLE SCREEN

   docs/shadow-ui/PRODUCTION-FAST-TRACK.md: the SHADOW deny screen is "Title +
   body + Dashboard + Logout only -- no library, no mode badge, no chat, no
   Master Mode". app/shadow/page.tsx renders exactly that, and this bar used to
   overrule it from above: the full signed-in chassis sat on top of every
   refusal, including the Corridor -- which opens a `room--board` panel naming
   every board door a board member holds, the "Board chrome on deny"
   ROOM-PURPOSE-DNA.md forbids -- plus a second Dashboard (labelled Bell) and a
   second Logout beside the two the refusal already offers.

   Nothing guarded any of this before these tests.
   ========================================================================== */

describe('the deny screen keeps this bar out of it', () => {
  it('offers a refused session nothing at all to press', () => {
    mockUsePathname.mockReturnValue('/shadow');
    mockSnapshot.mockReturnValue({ role: 'board', expiresAt: Date.now() + 60_000 } as never);
    render(<OrganizationProfileProvider profile={{ ...PPBF_PROFILE, shortName: 'RLBF' }}><GlobalRoleHeader /></OrganizationProfileProvider>);

    // The mark of the gym they are signed in to, and nothing else. Not a second Dashboard, not a second Logout.
    expect(screen.getByText('RLBF')).toBeTruthy();
    expect(screen.queryByText('PPBF')).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('gives it no corridor, so no board door is named on a deny', () => {
    mockUsePathname.mockReturnValue('/shadow');
    renderAs('board');

    expect(screen.queryByRole('button', { name: /after hours/i })).toBeNull();
    expect(screen.queryByText('board')).toBeNull();
  });

  it.each(['tell us', 'jump', 'sound'])('drops the %s control too', (label) => {
    mockUsePathname.mockReturnValue('/shadow');
    renderAs('board');

    expect(screen.queryByRole('button', { name: new RegExp(label, 'i') })).toBeNull();
  });

  // The two halves of "only on a refusal". Either one failing means the branch
  // has become route-wide or role-wide, and somebody has lost their session bar
  // on a working surface -- the exact bug the self-heal effect above exists for.
  it('leaves the full bar alone for a role SHADOW admits, on the same route', () => {
    mockUsePathname.mockReturnValue('/shadow');
    renderAs('coach');

    expect(screen.getByRole('button', { name: 'Logout' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /after hours/i })).toBeTruthy();
  });

  it('leaves the full bar alone for the board everywhere the board belongs', () => {
    mockUsePathname.mockReturnValue('/board');
    renderAs('board');

    expect(screen.getByRole('button', { name: 'Logout' })).toBeTruthy();
    // The session bar's Home and the job bar's: one page between them.
    expect(screen.getAllByRole('link', { name: 'Home' }).map((link) => link.getAttribute('href'))).toEqual(['/board', '/board']);
  });

  it('is not fooled by a route the map has never heard of', () => {
    mockUsePathname.mockReturnValue('/nowhere-at-all');
    renderAs('board');

    expect(screen.getByRole('button', { name: 'Logout' })).toBeTruthy();
  });
});


/*
 * THE SAFETY BADGE IS PART OF THE CHASSIS, NOT PART OF A PAGE.
 *
 * /api/pilot/escalations is a pull surface by construction, so an
 * unacknowledged high or critical escalation about a child reached a coach
 * only when the coach chose to open the right page. This bar is the one
 * component mounted on every route, which is the only place that fixes.
 *
 * These pin the mounting and the two boundaries around it: which roles get it,
 * and the surfaces that deliberately carry no controls at all.
 */
describe('the safety escalation badge rides the session bar', () => {
  function stubEscalations(escalations: Array<Record<string, unknown>>) {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, escalations }),
    } as unknown as Response));
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  function fetchedUrls(fetchMock: jest.Mock): string[] {
    return fetchMock.mock.calls.map(([url]) => String(url));
  }

  async function renderAsAsync(role: string | null) {
    mockSnapshot.mockReturnValue(
      role === null ? null : ({ role, expiresAt: Date.now() + 60_000 } as never),
    );
    await act(async () => {
      render(<GlobalRoleHeader />);
    });
  }

  test('a coach sees an open critical escalation from any surface the bar reaches', async () => {
    stubEscalations([{ escalation_id: 'e1', severity: 'critical', status: 'open' }]);
    mockUsePathname.mockReturnValue('/coach/drills');

    await renderAsAsync('coach');

    expect(screen.getByText(/Safety 1 critical/)).toBeTruthy();
  });

  test('the same coach on a completely unrelated surface still sees it', async () => {
    // The point of putting this on the chassis rather than on the workspace.
    stubEscalations([{ escalation_id: 'e1', severity: 'high', status: 'open' }]);
    mockUsePathname.mockReturnValue('/schedule');

    await renderAsAsync('coach');

    expect(screen.getByText(/Safety 1 high/)).toBeTruthy();
  });

  test('an athlete never carries somebody else\'s safety count on their bar', async () => {
    const fetchMock = stubEscalations([{ escalation_id: 'e1', severity: 'critical', status: 'open' }]);

    await renderAsAsync('athlete');

    expect(screen.queryByText(/Safety/)).toBeNull();
    // No escalation read at all. The one read an athlete's bar makes is the
    // gym's room names, open to every signed-in member (lane W4-9, RN-2).
    expect(fetchedUrls(fetchMock).filter((url) => url.includes('/api/pilot/escalations'))).toEqual([]);
    expect(fetchedUrls(fetchMock).every((url) => url.endsWith('/api/pilot/room-names') || url.endsWith('/api/pilot/auth/session?name=1'))).toBe(true);
  });

  test('a board member gets no count either -- the board reads aggregates only', async () => {
    const fetchMock = stubEscalations([{ escalation_id: 'e1', severity: 'critical', status: 'open' }]);

    await renderAsAsync('board');

    expect(screen.queryByText(/Safety/)).toBeNull();
    expect(fetchedUrls(fetchMock).filter((url) => url.includes('/api/pilot/escalations'))).toEqual([]);
    expect(fetchedUrls(fetchMock).every((url) => url.endsWith('/api/pilot/room-names') || url.endsWith('/api/pilot/auth/session?name=1') || url.endsWith('/api/pilot/auth/gyms'))).toBe(true);
  });

  test('a signed-out visitor gets nothing, and nothing is fetched', async () => {
    const fetchMock = stubEscalations([{ escalation_id: 'e1', severity: 'critical', status: 'open' }]);

    await renderAsAsync(null);

    expect(screen.queryByText(/Safety/)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('a refusal screen still carries no controls, badge included', async () => {
    /* P0.2's rule is that a refusal is the whole screen -- "Title + body +
       Dashboard + Logout only" -- and the badge gets no exemption from it:
       it renders inside the full bar, below the early return, so a deny
       screen drops it with everything else.

       Measured rather than assumed, because the interaction is easy to get
       backwards: /shadow is the ONLY surface carrying refusesInPlace, and it
       admits the coach role (MEMBER_GATE). So no surface in this build denies
       a coach in place, and a coach never loses this count to a deny screen.
       The role that IS refused there is board, which never had the badge --
       the board reads aggregates only. Both halves are asserted here so that
       adding a coach-refusing surface later shows up as a decision rather
       than as a coach quietly losing a safeguarding indicator. */
    // The board is refused on /shadow, and gets the bare mark: no badge, and
    // no other control either.
    stubEscalations([{ escalation_id: 'e1', severity: 'critical', status: 'open' }]);
    mockUsePathname.mockReturnValue('/shadow');

    await renderAsAsync('board');

    expect(screen.queryByText(/Safety/)).toBeNull();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  test('the coach, whom that same surface admits, keeps the badge on it', async () => {
    // The other half of the measurement above: /shadow denies in place only
    // for roles outside MEMBER_GATE, and coach is inside it.
    stubEscalations([{ escalation_id: 'e1', severity: 'critical', status: 'open' }]);
    mockUsePathname.mockReturnValue('/shadow');

    await renderAsAsync('coach');

    expect(screen.getByText(/Safety 1 critical/)).toBeTruthy();
  });

  test('the wall display never shows it -- that screen faces the room', async () => {
    stubEscalations([{ escalation_id: 'e1', severity: 'critical', status: 'open' }]);
    mockUsePathname.mockReturnValue('/wall');

    await renderAsAsync('coach');

    expect(screen.queryByText(/Safety/)).toBeNull();
  });
});

/* THE PHONE BAR, PARENT PORTAL WALK 2026-10-19 ITEM 11.

   At 375px the corridor button read "FRONT OF…": the caption, the role plate and
   the corridor shared one row that could not wrap, and the corridor took what
   was left. jsdom compiles no CSS, so these hold the classes that decide it:
   the caption and the current-surface name step off the phone (`hidden`, back
   at `sm`), the room name does not, and the group may wrap. The same
   technique roleStandaloneOperations uses for the bell link. */
describe('the phone bar keeps the whole room name', () => {
  function classesOf(element: Element): string[] {
    return Array.from(element.classList);
  }

  it('hides the "Session active" caption and the surface name below the sm width, and never the room name', () => {
    mockUsePathname.mockReturnValue('/parent/dashboard');
    renderAs('parent');

    const caption = screen.getByText('Session active');
    // In the new look it steps off tablets and laptops too: only a wide desk has the room for it.
    expect(classesOf(caption)).toEqual(expect.arrayContaining(['hidden', 'min-[1600px]:inline']));
    cleanup();
    window.localStorage.setItem('ppbf.look', 'old');
    renderAs('parent');
    expect(classesOf(screen.getByText('Session active'))).toEqual(expect.arrayContaining(['hidden', 'sm:inline']));
    cleanup();
    window.localStorage.removeItem('ppbf.look');
    renderAs('parent');

    // AS-4 (U2-4c): the plate names Search's room for the page, from the Room Map.
    const trigger = screen.getByRole('button', { name: /where you are: the family room/i });
    const room = trigger.querySelector('.corridor-trigger-lbl') as HTMLElement;
    expect(room.textContent).toBe('The Family Room');
    expect(classesOf(room)).not.toContain('hidden');

    const surface = trigger.querySelector('.corridor-trigger-here') as HTMLElement;
    expect(surface.textContent).toBe('Parent Hub');
    expect(classesOf(surface)).toEqual(expect.arrayContaining(['hidden', 'sm:inline']));
  });

  it('lets the caption, role plate and corridor group wrap instead of clipping the corridor', () => {
    mockUsePathname.mockReturnValue('/parent/dashboard');
    renderAs('parent');

    const group = screen.getByText('Session active').parentElement as HTMLElement;
    expect(classesOf(group)).toContain('flex-wrap');
    // The role plate and the corridor are in that same group.
    expect(group.textContent).toContain('Parent');
    expect(group.querySelector('.corridor-root')).not.toBeNull();
  });
});

/* GYM TABLET IDLE SIGN-OUT (lane U1, AS2-b; OW25-53 A). Every signed-in screen
   carries the watcher, refusal screens included: a marked tablet left on a
   refusal must still sign itself out. The plate rides the full bar only. */
describe('the gym tablet idle watcher rides every signed-in bar', () => {
  it('marks a session boundary when the server answers that nobody is signed in, and not on an error', async () => {
    window.localStorage.clear();
    mockLoadAuthoritative.mockResolvedValueOnce({ ok: false, reason: 'server_error', statusCode: 503 } as never);
    renderAs(null);
    await act(async () => {
      await Promise.resolve();
    });
    expect(window.localStorage.getItem('ppbf.device.gymTabletSignedOutAt')).toBeNull();
    cleanup();

    mockLoadAuthoritative.mockResolvedValueOnce({ ok: false, reason: 'unauthenticated', signedOut: true } as never);
    renderAs(null);
    await act(async () => {
      await Promise.resolve();
    });
    expect(window.localStorage.getItem('ppbf.device.gymTabletSignedOutAt')).not.toBeNull();
  });

  // An athlete's own phone keeps how worn it is between page loads (keptWear.ts). On a public page this bar is the one
  // that hears that the athlete's session is over.
  it.each([
    ['the server answers that nobody is signed in', () => mockLoadAuthoritative.mockResolvedValueOnce({ ok: false, reason: 'unauthenticated', signedOut: true } as never), null, 0.5],
    ['the server has an error', () => mockLoadAuthoritative.mockResolvedValueOnce({ ok: false, reason: 'server_error', statusCode: 503 } as never), '0.9', 0.9],
    ['nobody answers', () => mockLoadAuthoritative.mockRejectedValueOnce(new Error('offline')), '0.9', 0.9],
    ['the answer does not say so', () => mockLoadAuthoritative.mockResolvedValueOnce({ ok: false, reason: 'unauthenticated' } as never), '0.9', 0.9],
  ])("the last athlete's wear, when %s", async (_what, arrange, left, drawn) => {
    window.localStorage.clear();
    keepWear(null);
    keepWear(0.9);
    mockUsePathname.mockReturnValue('/');
    mockSnapshot.mockReturnValue(null);
    arrange();
    const { container } = render(<><GlobalRoleHeader /><WallWear gym={0.5} /></>);
    await waitFor(() => expect(container.querySelector('.wear-wall')?.getAttribute('data-landed')).toBe(String(landed(drawn))));
    expect(window.localStorage.getItem('ppbf.wear.own')).toBe(left);
    keepWear(null);
  });

  it('is on the signed-in bar, with its plate', () => {
    renderAs('athlete');
    expect(screen.getByTestId('tablet-idle-watch').getAttribute('data-plate')).toBe('true');
  });

  it('is on a refusal screen too, without the plate', () => {
    mockUsePathname.mockReturnValue('/shadow');
    renderAs('board');
    expect(screen.getByTestId('tablet-idle-watch').getAttribute('data-plate')).toBe('false');
  });

  it('is on /change-pin with nothing cached: a session owing a PIN change is never cached', () => {
    mockUsePathname.mockReturnValue('/change-pin');
    renderAs(null);
    expect(screen.getByTestId('tablet-idle-watch').getAttribute('data-plate')).toBe('false');
  });

  it('is not mounted for a signed-out visitor or on /login', () => {
    renderAs(null);
    expect(screen.queryByTestId('tablet-idle-watch')).toBeNull();
    cleanup();
    mockUsePathname.mockReturnValue('/login');
    renderAs('athlete');
    expect(screen.queryByTestId('tablet-idle-watch')).toBeNull();
  });
});

describe('the job bar rides the full session bar (AS-4, U2-4b)', () => {
  it('draws the coach their job sections as tags', () => {
    renderAs('coach');
    const nav = screen.getByRole('navigation', { name: 'Your jobs' });
    expect(nav.className).toMatch(/job-bar--rail/);
    expect(nav.querySelector('.leather-tag')).toBeTruthy();
  });

  it('draws no bar for an athlete (Q14 A) or a signed-out visitor', () => {
    renderAs('athlete');
    expect(screen.queryByRole('navigation', { name: 'Your jobs' })).toBeNull();
    cleanup();
    renderAs(null);
    expect(screen.queryByRole('navigation', { name: 'Your jobs' })).toBeNull();
  });

  it('keeps it off a refusal screen, like every other control', () => {
    mockUsePathname.mockReturnValue('/shadow');
    renderAs('board');
    expect(screen.queryByRole('navigation', { name: 'Your jobs' })).toBeNull();
  });
});

/* ATH-09 (lane SIGNIN-FIX, Overwatch Q1 = A on #2143): /wall was a dead end
   for anyone signed in. The bar drew nothing there and skipped the session
   check, so there was no Home, no Logout and no gym tablet idle sign-out. The
   gym TV, which nobody signs in to, must render exactly as before. */
describe('/wall: a way out for whoever is signed in, and nothing for the TV', () => {
  beforeEach(() => {
    mockUsePathname.mockReturnValue('/wall');
  });

  it('renders nothing for the signed-out TV, before and after the server answers', async () => {
    window.localStorage.clear();
    mockLoadAuthoritative.mockResolvedValueOnce({ ok: false, reason: 'unauthenticated', signedOut: true } as never);
    mockSnapshot.mockReturnValue(null);

    const { container } = render(<GlobalRoleHeader />);
    expect(container.innerHTML).toBe('');

    await act(async () => {
      await Promise.resolve();
    });

    expect(container.innerHTML).toBe('');
    expect(mockPersistAuthoritative).not.toHaveBeenCalled();
    expect(screen.queryByTestId('tablet-idle-watch')).toBeNull();
  });

  it('asks the server once per load on the signed-out TV, and marks only the tablet keys', async () => {
    window.localStorage.clear();
    window.localStorage.setItem('ppbf.unrelated', 'kept');
    // The device mark survives; the last-use clock is cleared (review B NIT).
    window.localStorage.setItem('ppbf.device.gymTablet', '1');
    window.localStorage.setItem('ppbf.device.gymTabletLastUse', '123');
    mockLoadAuthoritative.mockResolvedValue({ ok: false, reason: 'unauthenticated', signedOut: true } as never);
    mockSnapshot.mockReturnValue(null);

    const { rerender } = render(<GlobalRoleHeader />);
    await act(async () => {
      await Promise.resolve();
    });
    rerender(<GlobalRoleHeader />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockLoadAuthoritative).toHaveBeenCalledTimes(1);
    expect(mockLoadAuthoritative.mock.calls[0][0]).toContain('/api/pilot/auth/session');
    expect(mockLoadAuthoritative.mock.calls[0][1]).not.toHaveProperty('method');
    const keys = Object.keys(window.localStorage).sort();
    expect(keys).toEqual(['ppbf.device.gymTablet', 'ppbf.device.gymTabletSignedOutAt', 'ppbf.unrelated']);
    expect(window.localStorage.getItem('ppbf.unrelated')).toBe('kept');
    expect(window.localStorage.getItem('ppbf.device.gymTablet')).toBe('1');
  });

  it.each([
    ['a thrown fetch (offline)', () => mockLoadAuthoritative.mockRejectedValueOnce(new Error('offline'))],
    ['a 5xx', () => mockLoadAuthoritative.mockResolvedValueOnce({ ok: false, reason: 'server_error', statusCode: 503 } as never)],
    ['an unreadable answer (no signedOut)', () => mockLoadAuthoritative.mockResolvedValueOnce({ ok: false, reason: 'unauthenticated' } as never)],
  ])('renders nothing for the TV, and marks nothing, on %s', async (_label, arrange) => {
    window.localStorage.clear();
    arrange();
    mockSnapshot.mockReturnValue(null);

    const { container } = render(<GlobalRoleHeader />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.innerHTML).toBe('');
    expect(window.localStorage.getItem('ppbf.device.gymTabletSignedOutAt')).toBeNull();
  });

  it('learns a session /wall was opened with, by address, and keeps it', async () => {
    mockLoadAuthoritative.mockResolvedValueOnce({
      ok: true,
      session: { role: 'athlete', expiresAt: Date.now() + 60_000 },
      destination: '/athlete',
    } as never);
    mockSnapshot.mockReturnValue(null);

    render(<GlobalRoleHeader />);

    await waitFor(() => {
      expect(mockPersistAuthoritative).toHaveBeenCalledWith(expect.objectContaining({ role: 'athlete' }));
    });
  });

  it('shows the way out once the server answers that someone is signed in (review A, NIT 3)', async () => {
    // The cache, as the real roleSession would hold it: what is persisted is
    // what the next snapshot reads.
    let cached: unknown = null;
    mockSnapshot.mockImplementation(() => cached as never);
    mockPersistAuthoritative.mockImplementation((next) => {
      cached = next;
      return next;
    });
    mockLoadAuthoritative.mockResolvedValueOnce({
      ok: true,
      session: { role: 'athlete', expiresAt: Date.now() + 60_000 },
      destination: '/athlete',
    } as never);

    const { container, rerender } = render(<GlobalRoleHeader />);
    expect(container.innerHTML).toBe('');
    await act(async () => {
      await Promise.resolve();
    });
    // subscribeRoleSession is a no-op in this file, so the store's change
    // notice is stood in for by a re-render.
    rerender(<GlobalRoleHeader />);

    expect(screen.getByRole('link', { name: 'Home' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Logout' })).toBeTruthy();
    expect(screen.getByTestId('tablet-idle-watch').getAttribute('data-plate')).toBe('false');
  });

  it('gives a signed-in person Home and Logout, at least 55px, and the idle watch without its plate', () => {
    renderAs('athlete');

    const home = screen.getByRole('link', { name: 'Home' });
    expect(home.getAttribute('href')).toBe('/dashboard');
    const logout = screen.getByRole('button', { name: 'Logout' });
    for (const control of [home, logout]) {
      // --tap is 55px (kioskTypeFloor.test.ts holds the token).
      expect(control.className).toContain('min-h-[var(--tap)]');
      expect(control.className).toContain('min-w-[var(--tap)]');
    }
    expect(screen.getByTestId('tablet-idle-watch').getAttribute('data-plate')).toBe('false');

    // Laid over the board, pinned inline (globals.css `body > *` would
    // otherwise make it relative), under the idle banner (1000).
    const plate = document.querySelector('[data-wall-session-exit]') as HTMLElement;
    expect(plate.style.position).toBe('fixed');
    expect(Number(plate.style.zIndex)).toBeLessThan(1000);
  });

  it('draws nothing else of the bar on /wall: no role words, Tell Us, corridor or jobs', () => {
    renderAs('coach');

    expect(screen.queryByText('Coach')).toBeNull();
    expect(screen.queryByRole('button', { name: /tell us/i })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Your jobs' })).toBeNull();
    expect(document.querySelector('header')).toBeNull();
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('signs out from /wall the way the bar does', async () => {
    const fetchMock = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({}) } as unknown as Response));
    global.fetch = fetchMock as unknown as typeof fetch;
    renderAs('athlete');

    act(() => {
      screen.getByRole('button', { name: 'Logout' }).click();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/pilot/auth/logout'),
      expect.objectContaining({ method: 'POST', credentials: 'include', keepalive: true }),
    );
    // The exit now waits for the server's answer (review 21G-F3).
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/login'));
    expect(mockClearRoleSession).toHaveBeenCalled();
  });
});

/* Review 21G-F3. Logout used to fire the request and leave for /login whatever
   came back, so a sign-out the server refused (the session still alive in the
   HttpOnly cookie) was shown as done. It now waits: OK or 401 is done (the
   same rule as the gym tablet's idle sign-out, src/lib/signOut.ts); a refusal
   keeps this device signed in and says so; no answer at all says only that
   the sign-out could not be confirmed (Overwatch, #2572). */
describe('Logout waits for the server and says what really happened (21G-F3)', () => {
  const originalFetch = global.fetch;
  let logoutAnswers: Array<() => Promise<Response>>;
  let logoutCalls: number;

  beforeEach(() => {
    logoutAnswers = [];
    logoutCalls = 0;
    global.fetch = jest.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('/api/pilot/auth/logout')) {
        logoutCalls += 1;
        const next = logoutAnswers.shift();
        if (next) return next();
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
      }
      return new Promise<Response>(() => {});
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const answer = (status: number) => async () =>
    ({ ok: status >= 200 && status < 300, status, json: async () => ({}) } as unknown as Response);

  async function pressLogout() {
    await act(async () => {
      screen.getByRole('button', { name: 'Logout' }).click();
    });
  }

  it('an OK answer clears this device and goes to /login', async () => {
    logoutAnswers.push(answer(200));
    renderAs('coach');

    await pressLogout();

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/login'));
    expect(mockClearRoleSession).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a 401 (no session left to end) counts as signed out', async () => {
    logoutAnswers.push(answer(401));
    renderAs('athlete');

    await pressLogout();

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/login'));
    expect(mockClearRoleSession).toHaveBeenCalledTimes(1);
  });

  it('a refused sign-out keeps this device signed in and says so, with the mark', async () => {
    logoutAnswers.push(answer(500));
    renderAs('coach');

    await pressLogout();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('That did not sign you out. You are still signed in here.');
    expect(alert.textContent).toContain('\u25b2');
    expect(mockClearRoleSession).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: 'Logout' }) as HTMLButtonElement).disabled).toBe(false);

    // Pressed again and done this time: the device leaves.
    logoutAnswers.push(answer(200));
    await pressLogout();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/login'));
    expect(mockClearRoleSession).toHaveBeenCalledTimes(1);
  });

  it('no answer at all says only that the sign-out could not be confirmed', async () => {
    logoutAnswers.push(async () => {
      throw new TypeError('Failed to fetch');
    });
    renderAs('parent');

    await pressLogout();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not confirm the sign-out. Try again.');
    expect(alert.textContent).not.toMatch(/signed (in|out)/i);
    expect(mockClearRoleSession).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('a refusal on /wall is said on the wall exit itself', async () => {
    mockUsePathname.mockReturnValue('/wall');
    logoutAnswers.push(answer(500));
    renderAs('athlete');

    await pressLogout();

    const alert = await screen.findByRole('alert');
    expect(alert.closest('[data-wall-session-exit]')).not.toBeNull();
    expect(alert.textContent).toContain('You are still signed in here.');
    expect(mockClearRoleSession).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('a second press while the first is out sends no second request', async () => {
    let release: (value: Response) => void = () => {};
    logoutAnswers.push(() => new Promise<Response>((resolve) => { release = resolve; }));
    renderAs('coach');

    await pressLogout();
    expect((screen.getByRole('button', { name: 'Logout' }) as HTMLButtonElement).disabled).toBe(true);
    await pressLogout();
    expect(logoutCalls).toBe(1);

    await act(async () => {
      release({ ok: true, status: 200, json: async () => ({}) } as unknown as Response);
    });
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/login'));
  });

  it('a gateway\'s 502/503/504 is not taken as the server refusing', async () => {
    logoutAnswers.push(answer(504));
    renderAs('coach');

    await pressLogout();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not confirm the sign-out. Try again.');
    expect(alert.textContent).not.toMatch(/signed (in|out)/i);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('a refusal still shows when the same session is re-cached while the request is out', async () => {
    // A page gate re-persisting the session makes a new snapshot object for the
    // same person (roleSession.ts); the answer that lands after it must show.
    let release: (value: Response) => void = () => {};
    logoutAnswers.push(() => new Promise<Response>((resolve) => { release = resolve; }));
    mockSnapshot.mockReturnValue({ role: 'coach', expiresAt: Date.now() + 60_000 } as never);
    const { rerender } = render(<GlobalRoleHeader />);

    await pressLogout();
    mockSnapshot.mockReturnValue({ role: 'coach', expiresAt: Date.now() + 120_000 } as never);
    rerender(<GlobalRoleHeader />);
    expect((screen.getByRole('button', { name: 'Logout' }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      release({ ok: false, status: 500, json: async () => ({}) } as unknown as Response);
    });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('You are still signed in here.');
    expect(mockReplace).not.toHaveBeenCalled();
    expect(logoutCalls).toBe(1);
  });

  it('the line is not drawn in .t-body, whose legacy 14px rule would outrank the kiosk size', async () => {
    logoutAnswers.push(answer(500));
    renderAs('coach');
    await pressLogout();

    const alert = await screen.findByRole('alert');
    expect(alert.className).not.toMatch(/\bt-body\b/);
    expect(alert.className).toContain('text-[length:var(--t-md)]');
    expect(alert.className).toContain('text-[color:var(--bone-100)]');
  });

  it('a later session on this device does not inherit the last one\'s failure line', async () => {
    logoutAnswers.push(answer(500));
    mockSnapshot.mockReturnValue({ role: 'coach', expiresAt: Date.now() + 60_000 } as never);
    const { rerender } = render(<GlobalRoleHeader />);
    await pressLogout();
    await screen.findByRole('alert');

    // The same mounted bar (it lives in the layout): the cache empties (the
    // idle sign-out) and someone else signs in.
    mockSnapshot.mockReturnValue(null);
    rerender(<GlobalRoleHeader />);
    mockSnapshot.mockReturnValue({ role: 'athlete', expiresAt: Date.now() + 60_000 } as never);
    rerender(<GlobalRoleHeader />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByRole('button', { name: 'Logout' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
