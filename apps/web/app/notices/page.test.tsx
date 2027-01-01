/**
 * @jest-environment jsdom
 */

// Notices used to exist only as rows an engineer inserted by hand, so the
// author had no way to see which of them a member could actually read. These
// pin the distinction the surface has to keep visible: live, scheduled,
// expired, and retired are four different things.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

import NoticesPage from './page';
import type { AnnouncementItem } from '@/components/AnnouncementBanner';
import { LOOK_KEY } from '@/components/look/looks';
import { wearTheOldLook } from '@/src/testing/openDrawers';

jest.mock('@/components/RoleSessionGate', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { readonly children: ReactNode; readonly href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

// Switchable per test; the `mock` prefix lets the factory read it.
let mockSessionRole = 'coach';
jest.mock('@/components/usePilotSession', () => ({
  usePilotSession: () => ({
    role: mockSessionRole,
    organizationId: 'org-1',
    authProvider: 'microsoft',
    accountId: 'coach-1',
    mustChangePin: false,
    loading: false,
  }),
}));

function item(overrides: Partial<AnnouncementItem> = {}): AnnouncementItem {
  return {
    announcement_id: 'ann-1',
    message: 'Gloves on at 5.',
    author_name: 'Coach M.',
    author_role: 'coach',
    created_at: '2026-07-30T12:00:00.000Z',
    placement: 'gym_notices',
    kind: 'notice',
    active: true,
    starts_at: null,
    ends_at: null,
    ...overrides,
  };
}

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, json: async () => body } as Response;
}

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
  window.localStorage.removeItem(LOOK_KEY);
});

async function renderPage(fetchMock: jest.Mock) {
  global.fetch = fetchMock as unknown as typeof fetch;
  await act(async () => {
    render(<NoticesPage />);
  });
  return fetchMock;
}

function listFetch(announcements: AnnouncementItem[]): jest.Mock {
  return jest.fn(async (url: unknown) => {
    if (String(url).includes('/api/pilot/announcements/get')) {
      return jsonResponse({ ok: true, announcements });
    }
    throw new Error(`Unexpected fetch: ${String(url)}`);
  });
}

test('the author sees which items are live and which are not', async () => {
  await renderPage(
    listFetch([
      item({ announcement_id: 'a-live', message: 'Gloves on at 5.' }),
      item({ announcement_id: 'a-sched', message: 'Tournament sign-ups open Monday.', starts_at: '2099-01-01T00:00:00.000Z' }),
      item({ announcement_id: 'a-gone', message: 'Last week only.', ends_at: '2020-01-01T00:00:00.000Z' }),
      item({ announcement_id: 'a-retired', message: 'Pulled down.', active: false }),
    ]),
  );

  const posted = screen.getByRole('heading', { name: 'Recently Posted' }).parentElement as HTMLElement;
  expect(within(posted).getByText('LIVE')).toBeTruthy();
  expect(within(posted).getByText('SCHEDULED')).toBeTruthy();
  expect(within(posted).getByText('EXPIRED')).toBeTruthy();
  expect(within(posted).getByText('RETIRED')).toBeTruthy();
});

// The register is a CAPPED read presented in full: the request asks for 25 and
// announcements.ts clamps the authoring read to 25 (clampLimit) ordered
// `created_at desc`, and this page has no pager. So the 26th-newest notice a
// gym ever posted is not reachable here, and the heading and caption may not
// call these rows everything the gym has posted -- an admin looking for an old
// notice would read its absence as "it was never posted".
//
// WATCHED TO FAIL: restore either "Everything Posted" or "Everything posted
// for this gym" and the first assertion below goes red naming the word;
// delete the read-window line and the second does.
test('the register never calls a capped read the whole record', async () => {
  await renderPage(listFetch([item({ announcement_id: 'a-live' })]));

  // Located by the window line rather than by the heading, so restoring the
  // old heading fails on the WORD rather than on a missing element.
  const register = screen
    .getByText(/reads the 25 most recent notices/i)
    .closest('section') as HTMLElement;
  // Not vacuous: this really is the register, rows and all.
  expect(within(register).getByRole('table')).toBeTruthy();
  expect(within(register).queryByText(/everything/i)).toBeNull();
});

// The window line is a statement about rows, so it belongs to rows. An empty
// board has none, and a "25 most recent" caveat over the "nothing on the
// board" invite would be furniture explaining an absence.
test('an empty board states the absence without the read-window line', async () => {
  await renderPage(listFetch([]));

  expect(screen.getByText('Nothing has been posted for this gym yet.')).toBeTruthy();
  expect(screen.queryByText(/reads the 25 most recent notices/i)).toBeNull();
});

test('the live-right-now summary carries only what a member can read today', async () => {
  await renderPage(
    listFetch([
      item({ announcement_id: 'a-live', message: 'Gloves on at 5.' }),
      item({ announcement_id: 'a-sched', message: 'Tournament sign-ups open Monday.', starts_at: '2099-01-01T00:00:00.000Z' }),
    ]),
  );

  const live = screen.getByRole('heading', { name: 'Live Right Now' }).parentElement as HTMLElement;
  expect(within(live).getByText(/Gloves on at 5\./)).toBeTruthy();
  expect(within(live).queryByText(/Tournament sign-ups open Monday\./)).toBeNull();
  expect(within(live).getAllByText(/Nothing live\./).length).toBeGreaterThan(0);
});

test('publishing sends the placement, kind and window the author chose', async () => {
  const fetchMock = jest.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url).includes('/api/pilot/announcements/post')) {
      return jsonResponse({ ok: true, announcement: item() });
    }
    if (String(url).includes('/api/pilot/announcements/get')) {
      return jsonResponse({ ok: true, announcements: [] });
    }
    throw new Error(`Unexpected fetch: ${String(url)} ${String(init?.method)}`);
  });

  await renderPage(fetchMock);

  fireEvent.change(screen.getByPlaceholderText('What should this surface say?'), {
    target: { value: 'Hands up, chin down.' },
  });
  fireEvent.change(screen.getByPlaceholderText('Your name, as members will see it'), {
    target: { value: 'Coach M.' },
  });
  fireEvent.change(screen.getByLabelText(/Placement/), { target: { value: 'athlete_workspace' } });
  fireEvent.change(screen.getByLabelText(/Kind/), { target: { value: 'motivation' } });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
  });

  const postCall = fetchMock.mock.calls.find((call) => String(call[0]).includes('/announcements/post'));
  expect(postCall).toBeDefined();
  expect(JSON.parse(String((postCall?.[1] as RequestInit).body))).toMatchObject({
    message: 'Hands up, chin down.',
    author_name: 'Coach M.',
    placement: 'athlete_workspace',
    kind: 'motivation',
    starts_at: null,
    ends_at: null,
  });
});

test('a window that closes before it opens is refused before it reaches the server', async () => {
  const fetchMock = await renderPage(listFetch([]));

  fireEvent.change(screen.getByPlaceholderText('What should this surface say?'), { target: { value: 'Hello' } });
  fireEvent.change(screen.getByPlaceholderText('Your name, as members will see it'), { target: { value: 'Coach' } });
  fireEvent.change(screen.getByLabelText(/Starts \(optional\)/), { target: { value: '2026-08-08T10:00' } });
  fireEvent.change(screen.getByLabelText(/Ends \(optional\)/), { target: { value: '2026-08-01T10:00' } });

  expect(screen.getByText('The end time must be after the start time.')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement).disabled).toBe(true);
  expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes('/announcements/post'))).toHaveLength(0);
});

// A datetime-local value has no zone and means the gym's clock. The posted
// body carries the absolute instant, so the author's device zone cannot move it.
test('a typed window is posted as the gym-zone instants, summer and winter', async () => {
  const fetchMock = jest.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url).includes('/api/pilot/announcements/post')) {
      return jsonResponse({ ok: true, announcement: item() });
    }
    if (String(url).includes('/api/pilot/announcements/get')) {
      return jsonResponse({ ok: true, announcements: [] });
    }
    throw new Error(`Unexpected fetch: ${String(url)} ${String(init?.method)}`);
  });
  await renderPage(fetchMock);

  fireEvent.change(screen.getByPlaceholderText('What should this surface say?'), { target: { value: 'Hello' } });
  fireEvent.change(screen.getByPlaceholderText('Your name, as members will see it'), { target: { value: 'Coach' } });
  // 6:00 pm in July is EDT (22:00Z); 6:00 pm in January is EST (23:00Z).
  fireEvent.change(screen.getByLabelText(/Starts \(optional\)/), { target: { value: '2099-07-15T18:00' } });
  fireEvent.change(screen.getByLabelText(/Ends \(optional\)/), { target: { value: '2100-01-15T18:00' } });

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
  });

  const postCall = fetchMock.mock.calls.find((call) => String(call[0]).includes('/announcements/post'));
  expect(JSON.parse(String((postCall?.[1] as RequestInit).body))).toMatchObject({
    starts_at: '2099-07-15T22:00:00.000Z',
    ends_at: '2100-01-15T23:00:00.000Z',
  });
});

test('retiring an item marks it retired in place', async () => {
  const fetchMock = jest.fn(async (url: unknown) => {
    if (String(url).includes('/api/pilot/announcements/update')) {
      return jsonResponse({ ok: true, announcement: item({ active: false }) });
    }
    if (String(url).includes('/api/pilot/announcements/get')) {
      return jsonResponse({ ok: true, announcements: [item()] });
    }
    throw new Error(`Unexpected fetch: ${String(url)}`);
  });

  await renderPage(fetchMock);

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Retire' }));
  });

  expect(screen.getByText('Retired. It no longer renders anywhere.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Restore' })).toBeTruthy();
  const live = screen.getByRole('heading', { name: 'Live Right Now' }).parentElement as HTMLElement;
  expect(within(live).queryByText(/Gloves on at 5\./)).toBeNull();
});

test('a failed load is not presented as an empty notice board', async () => {
  await renderPage(jest.fn(async () => jsonResponse({}, false)));

  expect(screen.getByText(/Nothing below is the full list/i)).toBeTruthy();
  expect(screen.queryByText('Nothing has been posted for this gym yet.')).toBeNull();
});

test('while the read is pending no surface is called empty', async () => {
  await renderPage(jest.fn(() => new Promise<Response>(() => {})));

  expect(screen.queryByText('Nothing live. This surface shows no banner.')).toBeNull();
  expect(screen.getAllByText('Reading notices...').length).toBeGreaterThan(0);
});

test('a read that never came back does not tell the author every surface shows no banner', async () => {
  await renderPage(jest.fn(async () => {
    throw new TypeError('Failed to fetch');
  }));

  expect(screen.queryByText('Nothing live. This surface shows no banner.')).toBeNull();
  expect(screen.getAllByText('Could not be read. Whether this surface shows a banner is unknown.').length).toBeGreaterThan(0);
});

/* ============================================================== the room ==

   /notices was roomless while being named in the Front Office's own Purpose
   line, and the reason on file was the ink: a staff-gated page standing on
   .on-canvas with --hide-800 and --hide-950 hard-coded into its header, which
   is correct on cream and invisible on a plank wall. These pin the conversion
   and the room together, because either one alone is the failure mode.

   MUTATION-CHECKED. Dropping `room`, dropping `room--office`, putting a
   `min-h-screen bg-[...]` child back inside the room, restoring one
   `text-[color:var(--hide-800)]`, and swapping .btn--lever back to
   .btn--ghost each turn one of these red by name. */

/** class="..." / className="..." / className={`...`} -- attributes only. */
const CLASS_ATTR = /class(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/g;

/**
 * Ink authored for the family canvas. Every one of these resolves to a colour
 * the light ground needs and the plank wall cannot use: --canvas-tan is
 * --canvas-warm, --black is --hide-950 (#14100D), --gray-dark is --hide-800
 * (#2A1F18). The hide rungs are banned as INK only -- `bg-[var(--hide-950)]`
 * on the room element itself is the no-stylesheet fallback every sibling
 * office route states, and is not what goes dark-on-dark.
 */
const CANVAS_INK = [
  'var(--canvas-tan',
  'var(--black)',
  'var(--gray-dark)',
  'text-[color:var(--hide-800)]',
  'text-[color:var(--hide-950)]',
  'text-[var(--hide-800)]',
  'text-[var(--hide-950)]',
];

/** A ground tall enough to cover the wall, the light and the plate at once. */
const FULL_VIEWPORT = /^(?:[a-z]+:)?(?:min-)?h-(?:screen|full|\[100vh\]|\[100dvh\])$/;
const A_GROUND = /^(?:[a-z]+:)?bg-/;

function classAttributeValues(source: string): string[] {
  return [...source.matchAll(CLASS_ATTR)].map((m) => m[1] ?? m[2] ?? m[3] ?? '');
}

test('stands in the front office wearing the base class, not the modifier alone', async () => {
  await renderPage(listFetch([]));

  const main = document.querySelector('main');
  expect(main).not.toBeNull();
  const tokens = (main as HTMLElement).className.split(/\s+/).filter(Boolean);

  // Both, on the same element. `.room--office` DECLARES --plate and never
  // consumes it -- `.room::after` paints the plate and `.room::before` is the
  // light -- so a surface carrying only the modifier gets the plank texture
  // and no room at all. That was defect #498, across 76 surfaces.
  expect(tokens).toContain('room');
  expect(tokens).toContain('room--office');
});

test('lets no descendant paint a full-viewport ground over the room', async () => {
  await renderPage(listFetch([item()]));

  const room = document.querySelector('main.room') as HTMLElement;
  // ppbf.css is unlayered and Tailwind's utilities sit in @layer utilities, so
  // .room--office outranks a bg-[...] on the SAME element -- but not on a
  // child. A child stating `min-h-screen bg-[...]` paints a full-viewport
  // rectangle over the wall AND over the plate and silently negates the room.
  // Found live at coach/sports-medicine/page.tsx and fixed there.
  const offenders = [...room.querySelectorAll('*')]
    .filter((el) => typeof el.className === 'string')
    .map((el) => ({ el, tokens: el.className.split(/\s+/).filter(Boolean) }))
    .filter(({ tokens }) => tokens.some((t) => FULL_VIEWPORT.test(t)) && tokens.some((t) => A_GROUND.test(t)))
    .map(({ el }) => `${el.tagName.toLowerCase()}: ${el.className}`);

  expect(offenders).toEqual([]);
});

test('states no canvas ink in any class it writes', () => {
  // Read off the source rather than the DOM: a branch that only renders on a
  // failed load or a board session still ships its ink. Class ATTRIBUTES only,
  // so the comments above -- which name these tokens to explain them -- are
  // prose and not markup.
  const source = readFileSync(join(__dirname, 'page.tsx'), 'utf8');
  const offenders = classAttributeValues(source)
    .filter((value) => CANVAS_INK.some((token) => value.includes(token)));

  expect(offenders).toEqual([]);

  // Most classes are now handed to hang() and cell() as plain strings, which that scan does not see: so the
  // whole page is read as well, without its comments.
  const markup = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  expect(markup).toContain('hang(');
  expect(CANVAS_INK.filter((token) => markup.includes(token))).toEqual([]);
});

// How the page is drawn on a device that keeps the old look. The cork board is noticesNewLook.test.tsx.
test('carries the office furniture and not only the office wall', async () => {
  wearTheOldLook();
  await renderPage(listFetch([item()]));

  const room = document.querySelector('main.room') as HTMLElement;
  // ROOM-PURPOSE-DNA, Feel: "Plank wall, desk lamp, paper forms". Motion:
  // "Forms, tables". The wall was never the missing half.
  expect(room.querySelector('.lamp')).not.toBeNull();
  expect(room.querySelector('.mat-paper')).not.toBeNull();
  expect(room.querySelector('table.ledger')).not.toBeNull();
});

test('names its empty board instead of leaving one bare sentence', async () => {
  await renderPage(listFetch([]));

  const empty = document.querySelector('.empty');
  expect(empty).not.toBeNull();
  // The DNA names the invite as well as the empty state. An empty board that
  // only tells you nothing is there is not a front desk.
  expect(empty?.querySelector('.empty-action')).not.toBeNull();
  expect(screen.getByText('Nothing has been posted for this gym yet.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Write the first one' })).toBeTruthy();
});

test('puts no ghost button on the paper', async () => {
  wearTheOldLook();
  await renderPage(listFetch([item()]));

  // ppbf.css documents .btn--ghost as grey-on-grey the moment it lands on a
  // light ground: it is bone text on a translucent black wash, tuned for
  // leather. .btn--lever carries its own dark surface and reads on the sheet.
  const ghostsOnPaper = [...document.querySelectorAll('.mat-paper .btn--ghost')]
    .map((el) => el.textContent?.trim());
  expect(ghostsOnPaper).toEqual([]);
  expect(document.querySelector('.mat-paper .btn--lever')).not.toBeNull();
});

/*
 * CL-A8. The post route accepts only a seat the board member holds, and the
 * update route only the notice's author or an organization admin. The page
 * offers exactly that, from what /get says this caller may do, so nobody is
 * handed a default that the server then refuses.
 */
describe('offers only what the server will accept', () => {
  afterEach(() => {
    mockSessionRole = 'coach';
  });

  function capabilityFetch(body: Record<string, unknown>): jest.Mock {
    return jest.fn(async (url: unknown) => {
      if (String(url).includes('/api/pilot/announcements/post')) {
        return jsonResponse({ ok: true, announcement: item() });
      }
      if (String(url).includes('/api/pilot/announcements/get')) {
        return jsonResponse({ ok: true, announcements: [], ...body });
      }
      throw new Error(`Unexpected fetch: ${String(url)}`);
    });
  }

  test('a board member picks only from the seats they hold, and the first is the default', async () => {
    mockSessionRole = 'board';
    const fetchMock = await renderPage(capabilityFetch({ author_seats: ['board-treasurer', 'board-secretary'] }));

    const picker = screen.getByLabelText('Board seat') as HTMLSelectElement;
    expect(Array.from(picker.options).map((option) => option.value)).toEqual(['board-treasurer', 'board-secretary']);
    expect(picker.value).toBe('board-treasurer');

    fireEvent.change(screen.getByPlaceholderText('What should this surface say?'), { target: { value: 'Dues due.' } });
    fireEvent.change(screen.getByPlaceholderText('Your name, as members will see it'), { target: { value: 'T.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
    });

    const postCall = fetchMock.mock.calls.find((call) => String(call[0]).includes('/announcements/post'));
    expect(JSON.parse(String((postCall?.[1] as RequestInit).body)).author_role).toBe('board-treasurer');
  });

  test('a board member who holds no seat is told so and cannot publish', async () => {
    mockSessionRole = 'board';
    await renderPage(capabilityFetch({ author_seats: [] }));

    expect(screen.queryByLabelText('Board seat')).toBeNull();
    expect(screen.getByText(/hold no board seat/i)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('What should this surface say?'), { target: { value: 'Hi' } });
    fireEvent.change(screen.getByPlaceholderText('Your name, as members will see it'), { target: { value: 'B.' } });
    expect((screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('Retire and Restore appear only on notices this caller may change', async () => {
    await renderPage(jest.fn(async (url: unknown) => {
      if (String(url).includes('/api/pilot/announcements/get')) {
        return jsonResponse({
          ok: true,
          announcements: [
            item({ announcement_id: 'mine', message: 'Mine.' }),
            item({ announcement_id: 'theirs', message: 'Theirs.', active: false }),
          ],
          editable_announcement_ids: ['mine'],
          author_seats: [],
        });
      }
      throw new Error(`Unexpected fetch: ${String(url)}`);
    }));

    const mine = screen.getByText('Mine.', { selector: 'td' }).closest('tr') as HTMLElement;
    const theirs = screen.getByText('Theirs.', { selector: 'td' }).closest('tr') as HTMLElement;
    expect(within(mine).getByRole('button', { name: 'Retire' })).toBeTruthy();
    expect(within(theirs).queryByRole('button')).toBeNull();
  });

  test('a board member whose list failed to load can still try, and the server decides', async () => {
    mockSessionRole = 'board';
    await renderPage(jest.fn(async () => jsonResponse({}, false)));

    expect(screen.queryByText(/hold no board seat/i)).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('What should this surface say?'), { target: { value: 'Hi' } });
    fireEvent.change(screen.getByPlaceholderText('Your name, as members will see it'), { target: { value: 'B.' } });
    expect((screen.getByRole('button', { name: 'Publish' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

// D25 (LISTWORDS-1): the server sends a board principal no message and no
// author name, so the register leaves those two columns out and says so.
describe('the register for a board principal', () => {
  afterEach(() => {
    mockSessionRole = 'coach';
  });

  test('shows neither column and states why, in neutral words', async () => {
    mockSessionRole = 'board';
    await renderPage(listFetch([item({ message: undefined as unknown as string, author_name: undefined as unknown as string })]));

    const table = screen.getByRole('table');
    expect(within(table).queryByText('What it says')).toBeNull();
    expect(within(table).queryByText('Written by')).toBeNull();
    expect(screen.getByText('Notice text and author names are not shown to the board role.')).toBeTruthy();
  });

  test('the Live Right Now panel does not leave a blank where the text would be', async () => {
    mockSessionRole = 'board';
    await renderPage(listFetch([item({ message: undefined as unknown as string })]));

    const live = screen.getByRole('heading', { name: 'Live Right Now' }).parentElement as HTMLElement;
    expect(within(live).getByText('Text not shown to the board role.')).toBeTruthy();
  });

  test('a coach still sees both columns and no such line', async () => {
    mockSessionRole = 'coach';
    await renderPage(listFetch([item()]));

    const table = screen.getByRole('table');
    expect(within(table).getByText('What it says')).toBeTruthy();
    expect(within(table).getByText('Written by')).toBeTruthy();
    expect(within(table).getByText('Gloves on at 5.')).toBeTruthy();
    expect(screen.queryByText(/not shown to the board role/)).toBeNull();
  });
});
