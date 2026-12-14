/**
 * @jest-environment jsdom
 */

// The screen that records a guardian signed.
//
// pilot.waivers and POST /api/pilot/intake/domain-upsert both existed for
// months; what did not exist was any screen calling them, so consent could be
// recorded by an API call and by nobody standing in the gym. These tests hold
// the two things that make this screen worth having: it sends the shape the
// route actually accepts, and it never reports "nothing on file" for a child
// whose record merely failed to load.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

import ConsentPage from './page';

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

function jsonResponse(body: unknown, ok = true) {
  return { ok, json: async () => body } as Response;
}

const ROSTER = [
  { athlete_id: 'ath-001', full_name: 'Sample Athlete One', active_flag: true },
  { athlete_id: 'ath-002', full_name: 'Sample Athlete Two', active_flag: false },
];

/** One row of pilot.waivers, shared by the register checks below. */
const WAIVER_ON_FILE = {
  waiver_id: 'w-1',
  athlete_id: 'ath-001',
  waiver_type: 'general',
  signed_by_name: 'A Guardian',
  signed_by_role: 'guardian',
  signed_at: '2026-07-04T12:00:00.000Z',
  consent_version: 'v1',
  status: 'signed',
  notes: 'Paper in the blue folder',
};

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

/** Roster from athletes/list, waivers from domain-get, writes to domain-upsert. */
function mockApi(options: {
  waivers?: unknown[];
  domainGetOk?: boolean;
  upsertOk?: boolean;
} = {}) {
  const { waivers = [], domainGetOk = true, upsertOk = true } = options;
  return jest.fn(async (url: string, init?: RequestInit) => {
    const target = String(url);
    if (target.includes('/athletes/list')) {
      // The route exports GET and nothing else, so Next answers any other
      // method with 405. Matching on the URL alone is what let this page
      // POST to it and ship "ROSTER UNAVAILABLE" to production (F-001).
      if ((init?.method ?? 'GET').toUpperCase() !== 'GET') {
        return { ok: false, status: 405, json: async () => ({}) } as Response;
      }
      // The route answers with `items` on every branch.
      return jsonResponse({ items: ROSTER });
    }
    if (target.includes('/domain-get')) {
      return domainGetOk
        ? jsonResponse({ ok: true, waivers })
        : jsonResponse({ error: 'Database unavailable' }, false);
    }
    if (target.includes('/domain-upsert')) {
      return upsertOk
        ? jsonResponse({ ok: true, entity_id: 'waiver-1' })
        : jsonResponse({ error: 'Forbidden: role not allowed' }, false);
    }
    void init;
    return jsonResponse({}, false);
  });
}

async function renderAndPickAthlete(fetchMock: jest.Mock) {
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<ConsentPage />);
  await screen.findByText('Sample Athlete One');
  fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-001' } });
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/domain-get'))).toBe(true),
  );
}

it('asks for the roster with GET, the only method the route exports', async () => {
  const fetchMock = mockApi();
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<ConsentPage />);

  expect(await screen.findByText('Sample Athlete One')).toBeTruthy();
  const rosterCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('/athletes/list'));
  expect(rosterCalls.length).toBeGreaterThan(0);
  for (const [, init] of rosterCalls) {
    expect((init?.method ?? 'GET').toUpperCase()).toBe('GET');
  }
});

it('reads the roster from `items`, the key the route actually sends', async () => {
  const fetchMock = mockApi();
  global.fetch = fetchMock as unknown as typeof fetch;
  render(<ConsentPage />);

  // Both athletes offered, the inactive one marked rather than hidden -- a
  // consent record may need adding for someone who has stopped attending.
  expect(await screen.findByText('Sample Athlete One')).toBeTruthy();
  expect(screen.getByText('Sample Athlete Two (inactive)')).toBeTruthy();
});

it('sends the entity_type and payload domain-upsert expects', async () => {
  const fetchMock = mockApi();
  await renderAndPickAthlete(fetchMock);

  fireEvent.change(screen.getByLabelText('Who signed'), { target: { value: 'A Guardian' } });
  fireEvent.change(screen.getByLabelText('Date signed'), { target: { value: '2026-08-15' } });
  fireEvent.change(screen.getByLabelText('What was signed'), { target: { value: 'medical_release' } });
  fireEvent.click(screen.getByRole('button', { name: /record consent/i }));

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/domain-upsert'))).toBe(true),
  );

  const call = fetchMock.mock.calls.find(([u]) => String(u).includes('/domain-upsert'));
  const sent = JSON.parse(String((call?.[1] as RequestInit).body));

  expect(sent.entity_type).toBe('waiver');
  expect(sent.athlete_id).toBe('ath-001');
  expect(sent.payload.signed_by_name).toBe('A Guardian');
  expect(sent.payload.waiver_type).toBe('medical_release');
  expect(sent.payload.status).toBe('signed');
});

// pilot.waivers.signed_at is timestamptz and the input gives a calendar day.
// Sending midnight would store the day before the one that was typed for every
// reader west of Greenwich -- the same off-by-one that made an athlete's drill
// due date render a day early.
it('stores the day that was typed, not the day before it', async () => {
  const fetchMock = mockApi();
  await renderAndPickAthlete(fetchMock);

  fireEvent.change(screen.getByLabelText('Who signed'), { target: { value: 'A Guardian' } });
  fireEvent.change(screen.getByLabelText('Date signed'), { target: { value: '2026-01-01' } });
  fireEvent.click(screen.getByRole('button', { name: /record consent/i }));

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/domain-upsert'))).toBe(true),
  );

  const call = fetchMock.mock.calls.find(([u]) => String(u).includes('/domain-upsert'));
  const sent = JSON.parse(String((call?.[1] as RequestInit).body));

  // Midday, so the stored instant lands on 2026-01-01 in every timezone rather
  // than 2025-12-31 -- a consent dated to the wrong YEAR.
  expect(sent.payload.signed_at).toBe('2026-01-01T12:00:00.000Z');
  expect(new Date(sent.payload.signed_at).toISOString().slice(0, 10)).toBe('2026-01-01');
});

it('will not submit without a name and a date', async () => {
  const fetchMock = mockApi();
  await renderAndPickAthlete(fetchMock);

  // Name empty by default, so the control is refused rather than sending a
  // consent record attributed to nobody.
  expect(screen.getByRole('button', { name: /record consent/i }).hasAttribute('disabled')).toBe(true);
});

it('shows what is already on file', async () => {
  const fetchMock = mockApi({
    waivers: [
      {
        waiver_id: 'w-1',
        athlete_id: 'ath-001',
        waiver_type: 'general',
        signed_by_name: 'A Guardian',
        signed_by_role: 'guardian',
        signed_at: '2026-07-04T12:00:00.000Z',
        consent_version: 'v1',
        status: 'signed',
        notes: 'Paper in the blue folder',
      },
    ],
  });
  await renderAndPickAthlete(fetchMock);

  expect(await screen.findByText(/A Guardian/)).toBeTruthy();
  expect(screen.getByText('Paper in the blue folder')).toBeTruthy();
  // Rendered from the calendar day rather than through new Date().
  expect(screen.getByText('Jul 4, 2026')).toBeTruthy();
});

// The worst error this screen could make. "Nothing on file" for a child whose
// guardian did sign, because a request failed, would send somebody to ask a
// family for paperwork they already provided -- or worse, read as consent never
// having been given.
it('never reports nothing on file when the record failed to load', async () => {
  const fetchMock = mockApi({ domainGetOk: false });
  await renderAndPickAthlete(fetchMock);

  // The server's own reason, not a generic one -- the person standing at the
  // desk can tell "the database is down" from "this athlete has no record".
  expect(await screen.findByText(/Database unavailable/i)).toBeTruthy();
  expect(screen.queryByText(/Nothing recorded for this athlete yet/i)).toBeNull();
});

it('says nothing is on file only when the record loaded and was empty', async () => {
  const fetchMock = mockApi({ waivers: [] });
  await renderAndPickAthlete(fetchMock);

  expect(await screen.findByText(/Nothing recorded for this athlete yet/i)).toBeTruthy();
});

it('reports a refused write instead of claiming it saved', async () => {
  const fetchMock = mockApi({ upsertOk: false });
  await renderAndPickAthlete(fetchMock);

  fireEvent.change(screen.getByLabelText('Who signed'), { target: { value: 'A Guardian' } });
  fireEvent.click(screen.getByRole('button', { name: /record consent/i }));

  expect(await screen.findByText(/Forbidden: role not allowed/i)).toBeTruthy();
  expect(screen.queryByText('Recorded.')).toBeNull();
});

/* ============================================================== the room ==

   This screen was roomless on the legacy canvas-tan palette with roughly forty
   inline restatements of it, and its cards set no ink of their own -- so
   hanging the office wall behind it without converting the ink first would
   have recoloured every one of them at once and left dark type on a dark
   plank. These pin the conversion and the room together, because either one
   alone is the failure mode.

   MUTATION-CHECKED. Dropping `room`, dropping `room--office`, putting a
   `min-h-screen bg-[...]` child back inside the room, restoring one
   `bg-[var(--canvas-tan)]`, and printing a raw waiver_type back into the
   register each turn one of these red by name. */

/** class="..." / className="..." / className={`...`} -- attributes only. */
const CLASS_ATTR = /class(?:Name)?\s*=\s*(?:"([^"]*)"|'([^']*)'|\{`([^`]*)`\})/g;

/**
 * The legacy palette this page wore. globals.css aliases every one of them to
 * a room token -- --canvas-tan is --canvas-warm, --black is --hide-950
 * (#14100D), --gray-dark is --hide-800 (#2A1F18) -- so each is a light-ground
 * ink, and each lands dark-on-dark the moment a plank wall goes up behind it.
 */
const LEGACY_PALETTE = [
  'var(--canvas-tan',
  'var(--black)',
  'var(--gray-dark)',
  'var(--white)',
  'text-[color:var(--hide-800)]',
  'text-[color:var(--hide-950)]',
];

/** A ground tall enough to cover the wall, the light and the plate at once. */
const FULL_VIEWPORT = /^(?:[a-z]+:)?(?:min-)?h-(?:screen|full|\[100vh\]|\[100dvh\])$/;
const A_GROUND = /^(?:[a-z]+:)?bg-/;

it('stands in the front office wearing the base class, not the modifier alone', async () => {
  await renderAndPickAthlete(mockApi());

  const main = document.querySelector('main');
  expect(main).not.toBeNull();
  const tokens = (main as HTMLElement).className.split(/\s+/).filter(Boolean);

  // Both, on the same element. `.room--office` DECLARES --plate and never
  // consumes it -- `.room::after` paints the plate and `.room::before` is the
  // light -- so the modifier alone is a plank texture with no room behind it.
  // That was defect #498.
  expect(tokens).toContain('room');
  expect(tokens).toContain('room--office');
});

it('lets no descendant paint a full-viewport ground over the room', async () => {
  await renderAndPickAthlete(mockApi({ waivers: [WAIVER_ON_FILE] }));

  const room = document.querySelector('main.room') as HTMLElement;
  // ppbf.css is unlayered and Tailwind's utilities sit in @layer utilities, so
  // .room--office outranks a bg-[...] on the SAME element -- but not on a
  // child. A child stating `min-h-screen bg-[...]` paints over the wall AND
  // the plate and silently negates the room, which is what this page's own
  // <main> used to do with bg-[var(--canvas-tan)].
  const offenders = [...room.querySelectorAll('*')]
    .filter((el) => typeof el.className === 'string')
    .map((el) => ({ el, tokens: el.className.split(/\s+/).filter(Boolean) }))
    .filter(({ tokens }) => tokens.some((t) => FULL_VIEWPORT.test(t)) && tokens.some((t) => A_GROUND.test(t)))
    .map(({ el }) => `${el.tagName.toLowerCase()}: ${el.className}`);

  expect(offenders).toEqual([]);
});

it('states none of the legacy palette in any class it writes', () => {
  // Read off the source rather than the DOM: half this page renders only once
  // an athlete is chosen, and an unrendered branch still ships its ink. Class
  // ATTRIBUTES only, so the comments that name these tokens stay prose.
  const source = readFileSync(join(__dirname, 'page.tsx'), 'utf8');
  const offenders = [...source.matchAll(CLASS_ATTR)]
    .map((m) => m[1] ?? m[2] ?? m[3] ?? '')
    .filter((value) => LEGACY_PALETTE.some((token) => value.includes(token)));

  expect(offenders).toEqual([]);
});

it('carries the office furniture and not only the office wall', async () => {
  await renderAndPickAthlete(mockApi({ waivers: [WAIVER_ON_FILE] }));

  const room = document.querySelector('main.room') as HTMLElement;
  // ROOM-PURPOSE-DNA, Feel: "Plank wall, desk lamp, paper forms". Motion:
  // "Forms, tables". The wall was never the missing half.
  expect(room.querySelector('.lamp')).not.toBeNull();
  expect(room.querySelector('.mat-paper')).not.toBeNull();
  expect((await screen.findByRole('table')).classList.contains('ledger')).toBe(true);
});

it('reads a filed record back in the words it was filed in, keeping the key', async () => {
  await renderAndPickAthlete(mockApi({ waivers: [WAIVER_ON_FILE] }));

  // The register printed pilot.waivers' raw column values -- `general`,
  // `guardian`, `signed` -- which is a machine talking on a screen whose whole
  // job is answering "who signed, and what". The vocabulary the form already
  // offers is the clerk's wording for exactly those keys.
  // Scoped to the register: the same words are the <option> labels in the
  // form's own selects above it, which is the point -- one vocabulary, read
  // forwards when filing and backwards when reading back.
  const register = within(await screen.findByRole('table'));
  expect(register.getByText('General participation')).toBeTruthy();
  expect(register.getByText('Parent or legal guardian')).toBeTruthy();
  expect(register.getByText('Signed')).toBeTruthy();

  // And the keys are not deleted while looking like a cleanup: they move to
  // the mono "Filed under" column, which is what somebody searching the
  // cabinet a year later actually has to type.
  const filed = register.getByText(/general · signed · v1/);
  expect(filed.classList.contains('ledger-id')).toBe(true);
});

it('names its empty register instead of leaving one bare sentence', async () => {
  await renderAndPickAthlete(mockApi({ waivers: [] }));

  const empty = await screen.findByText('Nothing recorded for this athlete yet.');
  expect(empty.closest('.empty')).not.toBeNull();
  // The DNA names the invite as well as the empty state, and the invite has to
  // land on this page: the form it points at is directly above.
  expect(document.querySelector('.empty-action')).not.toBeNull();
  expect(screen.getByRole('button', { name: 'Record the first one' })).toBeTruthy();
});

it('puts no ghost button on the paper', async () => {
  await renderAndPickAthlete(mockApi({ waivers: [WAIVER_ON_FILE] }));

  // ppbf.css documents .btn--ghost as grey-on-grey the moment it lands on a
  // light ground. The one ghost on this page stands on the leather header,
  // which is what it was tuned for.
  const ghostsOnPaper = [...document.querySelectorAll('.mat-paper .btn--ghost')]
    .map((el) => el.textContent?.trim());
  expect(ghostsOnPaper).toEqual([]);

  // The ghosts this page states are the header's back link (BackHome) and, since
  // lane AS-10 (OFF-19), the header's Waiver Compliance link beside it; the
  // header is leather. Counted off the source because the next/link mock above
  // renders a bare <a href> and drops className, so a rendered check here
  // would pass on a page that had none. Each must sit inside the <header>.
  const source = readFileSync(join(__dirname, 'page.tsx'), 'utf8');
  const ghostsIn = (text: string) => [...text.matchAll(CLASS_ATTR)]
    .map((m) => m[1] ?? m[2] ?? m[3] ?? '')
    .filter((value) => value.split(/\s+/).includes('btn--ghost'));
  const header = source.slice(source.indexOf('<header'), source.indexOf('</header>'));
  expect(ghostsIn(source)).toEqual(['btn btn--ghost', 'btn btn--ghost']);
  expect(ghostsIn(header)).toEqual(ghostsIn(source));
});

/* ---- Backbone P14 member agreements (lane BB-2, BB2-13; plan Q4 A: `release` is its own type) ---- */

it.each([
  ['release', 'Release of liability'],
  ['risk_acknowledgment', 'Risk acknowledgment'],
  ['research_consent', 'Research consent'],
  ['general', 'General participation'],
])('files %s under its own value, with the version signed', async (value, label) => {
  const fetchMock = mockApi();
  await renderAndPickAthlete(fetchMock);
  const what = screen.getByLabelText('What was signed') as HTMLSelectElement;
  expect(Array.from(what.options).find((option) => option.value === value)?.textContent).toBe(label);
  fireEvent.change(screen.getByLabelText('Who signed'), { target: { value: 'A Guardian' } });
  fireEvent.change(screen.getByLabelText('Date signed'), { target: { value: '2026-08-15' } });
  fireEvent.change(what, { target: { value } });
  fireEvent.change(screen.getByLabelText('Consent version'), { target: { value: `${value}-2026-11` } });
  fireEvent.click(screen.getByRole('button', { name: /record consent/i }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/domain-upsert'))).toBe(true));
  const call = fetchMock.mock.calls.find(([u]) => String(u).includes('/domain-upsert'));
  const sent = JSON.parse(String((call?.[1] as RequestInit).body));
  expect(sent.payload.waiver_type).toBe(value);
  expect(sent.payload.signed_by_role).toBe('guardian');
  expect(sent.payload.consent_version).toBe(`${value}-2026-11`);
});

it('adds no signer role and leaves the tracked types as they were', async () => {
  await renderAndPickAthlete(mockApi());
  const capacity = screen.getByLabelText('In what capacity') as HTMLSelectElement;
  expect(Array.from(capacity.options).map((option) => option.value)).toEqual(['guardian', 'athlete', 'organization_admin']);
  const tracked = readFileSync(join(__dirname, '../../../src/server/pilot/waiverCompliance.ts'), 'utf8')
    .match(/TRACKED_WAIVER_TYPES = \[([^\]]*)\]/)?.[1];
  expect(tracked).toBe("'general', 'medical_release', 'photo_media', 'travel'");
});

/* ---- Photo and media leaves the register (Jason 2026-10-07, OD-2026-10-07-009) ---- */

it('no longer offers "Photo and media" as something to record, and says where it is recorded', async () => {
  await renderAndPickAthlete(mockApi());

  const what = screen.getByLabelText('What was signed') as HTMLSelectElement;
  const offered = Array.from(what.options).map((option) => option.value);
  expect(offered).toEqual(['general', 'medical_release', 'travel', 'release', 'risk_acknowledgment', 'research_consent']);
  expect(offered).not.toContain('photo_media');

  // Named by its page's title (lane AS-10, AS10-6a, OFF-15).
  const pointer = screen.getByRole('link', { name: 'Media Consent Audit' });
  expect(pointer.getAttribute('href')).toBe('/admin/athlete-consent');
});

it('still names an old photo_media row in the register, marked as not counted', async () => {
  await renderAndPickAthlete(mockApi({
    waivers: [{ ...WAIVER_ON_FILE, waiver_type: 'photo_media', status: 'signed' }],
  }));

  expect(await screen.findByText('Photo and media')).toBeTruthy();
  expect(screen.getByText(/not counted/)).toBeTruthy();
  // The row's own pointer (the form's pointer above carries the same words).
  const note = screen.getByText(/not counted/).closest('span') as HTMLElement;
  expect(within(note).getByRole('link', { name: 'Media Consent Audit' }).getAttribute('href')).toBe('/admin/athlete-consent');
});

// CONSENTFIX-1 8C-F5: a photo_media row is labelled by whether the media gates
// count it (guardianConsent.ts), not "not counted" for every row.
it('labels a guardian\'s photo_media row as the consent the gates read, not as not counted', async () => {
  await renderAndPickAthlete(mockApi({
    waivers: [{ ...WAIVER_ON_FILE, waiver_type: 'photo_media', status: 'signed', parent_id: 'par-1' }],
  }));

  expect(await screen.findByText('Photo and media')).toBeTruthy();
  expect(screen.queryByText(/not counted/)).toBeNull();
  const note = screen.getByText(/guardian consent · for an athlete under 18 the media gates read each linked guardian's latest/).closest('span') as HTMLElement;
  expect(within(note).getByRole('link', { name: 'Media Consent Audit' }).getAttribute('href')).toBe('/admin/athlete-consent');
});

it('labels an adult athlete\'s own photo_media row as their own consent, not as not counted', async () => {
  await renderAndPickAthlete(mockApi({
    waivers: [{ ...WAIVER_ON_FILE, waiver_type: 'photo_media', status: 'signed', parent_id: null, signed_by_role: 'athlete_self' }],
  }));

  expect(await screen.findByText('Photo and media')).toBeTruthy();
  expect(screen.queryByText(/not counted/)).toBeNull();
  expect(screen.getByText(/the athlete's own consent · counts for an athlete 18 or older who recorded it themselves/)).toBeTruthy();
});

it('says a register-only photo_media row is not counted, and names the one exception it cannot rule out', async () => {
  await renderAndPickAthlete(mockApi({
    waivers: [{ ...WAIVER_ON_FILE, waiver_type: 'photo_media', status: 'signed', parent_id: null, signed_by_role: 'athlete' }],
  }));

  expect(await screen.findByText(/not counted, unless it is a deleted guardian's refusal the gates keep/)).toBeTruthy();
});

// Lane AS-10, AS10-5 (app scrub OFF-19): this page and Waiver Compliance write
// the same waiver record; the page says so, and links it for an admin (Waiver
// Compliance does not admit a coach).
describe('Waiver Compliance (lane AS-10)', () => {
  afterEach(() => {
    cleanup();
    clearRoleSession();
  });

  test('an admin is told both pages record the same waivers and offered the link', async () => {
    createPersistentRoleSession('admin');
    global.fetch = mockApi() as unknown as typeof fetch;
    render(<ConsentPage />);
    await screen.findByText('Sample Athlete One');
    expect(screen.getByText(/Waiver Compliance page records the same waivers/).textContent?.replace(/\s+/g, ' '))
      .toContain('shows every athlete against every tracked waiver type.');
    expect(screen.getByRole('link', { name: 'Waiver Compliance' }).getAttribute('href')).toBe('/admin/waiver-status');
  });

  test('a coach is not offered the link', async () => {
    createPersistentRoleSession('coach');
    global.fetch = mockApi() as unknown as typeof fetch;
    render(<ConsentPage />);
    await screen.findByText('Sample Athlete One');
    expect(screen.queryByRole('link', { name: 'Waiver Compliance' })).toBeNull();
  });
});

/* CONSENTFIX-1, 8C-F2 and 8C-F3: after a change of athlete, nothing typed or
   loaded for the previous athlete is saved or shown under the new one. */
describe('a change of athlete (CONSENTFIX-1)', () => {
  const B_WAIVER = { ...WAIVER_ON_FILE, waiver_id: 'w-b', athlete_id: 'ath-002', signed_by_name: 'B Guardian', notes: 'B folder' };
  const A_WAIVER = { ...WAIVER_ON_FILE, waiver_id: 'w-a', signed_by_name: 'A Signer', notes: 'A folder' };

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }

  test("a waiver typed for one athlete is cleared when another is picked, and nothing of it is sent", async () => {
    const fetchMock = mockApi();
    await renderAndPickAthlete(fetchMock);

    fireEvent.change(screen.getByLabelText('What was signed'), { target: { value: 'medical_release' } });
    fireEvent.change(screen.getByLabelText('Who signed'), { target: { value: 'A Signer' } });
    fireEvent.change(screen.getByLabelText('In what capacity'), { target: { value: 'athlete' } });
    fireEvent.change(screen.getByLabelText('Date signed'), { target: { value: '2026-07-04' } });
    fireEvent.change(screen.getByLabelText('Consent version'), { target: { value: 'v9' } });
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'withdrawn' } });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'A folder' } });

    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-002' } });

    expect((screen.getByLabelText('What was signed') as HTMLSelectElement).value).toBe('general');
    expect((screen.getByLabelText('Who signed') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('In what capacity') as HTMLSelectElement).value).toBe('guardian');
    expect((screen.getByLabelText('Date signed') as HTMLInputElement).value).not.toBe('2026-07-04');
    expect((screen.getByLabelText('Consent version') as HTMLInputElement).value).toBe('v1');
    expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe('signed');
    expect((screen.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('');
    // Nothing to send for the new athlete until a signer is typed.
    expect((screen.getByRole('button', { name: /record consent for sample athlete two/i }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/domain-upsert'))).toBe(false);
    // Let the newly picked athlete's register read answer inside the test.
    await screen.findByText('Nothing filed yet.');
  });

  test("one athlete's \"Recorded.\" does not show under another, even when the save answers after the change", async () => {
    const upsert = deferred<Response>();
    const base = mockApi();
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) =>
      String(url).includes('/domain-upsert') ? upsert.promise : base(url, init),
    );
    await renderAndPickAthlete(fetchMock);

    fireEvent.change(screen.getByLabelText('Who signed'), { target: { value: 'A Signer' } });
    fireEvent.click(screen.getByRole('button', { name: /record consent/i }));
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-002' } });
    await act(async () => {
      upsert.resolve(jsonResponse({ ok: true, entity_id: 'waiver-1' }));
    });

    await waitFor(() => expect(screen.getByRole('button', { name: /record consent for sample athlete two/i })).toBeTruthy());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText('Recorded.')).toBeNull();
    // The save went to the athlete it was typed for.
    const sent = fetchMock.mock.calls.filter(([u]) => String(u).includes('/domain-upsert'));
    expect(JSON.parse(String(sent[0][1]?.body)).athlete_id).toBe('ath-001');
    // Let the newly picked athlete's register read answer inside the test.
    await screen.findByText('Nothing filed yet.');
  });

  test("a save that fails after the desk moved on still says Not recorded when that athlete is picked again", async () => {
    const upsert = deferred<Response>();
    const base = mockApi();
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) =>
      String(url).includes('/domain-upsert') ? upsert.promise : base(url, init),
    );
    await renderAndPickAthlete(fetchMock);

    fireEvent.change(screen.getByLabelText('Who signed'), { target: { value: 'A Signer' } });
    fireEvent.click(screen.getByRole('button', { name: /record consent/i }));
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-002' } });
    await act(async () => {
      upsert.resolve(jsonResponse({ error: 'Refused for athlete one' }, false));
    });

    await waitFor(() =>
      expect((screen.getByRole('button', { name: /record consent for sample athlete two/i }) as HTMLButtonElement).disabled).toBe(true),
    );
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText('Refused for athlete one')).toBeNull();

    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-001' } });
    expect(screen.getByText('Refused for athlete one')).toBeTruthy();
    expect(screen.getByText('Not recorded')).toBeTruthy();
    // Let the newly picked athlete's register read answer inside the test.
    await screen.findByText('Nothing filed yet.');
  });

  test("a save for another athlete does not erase this athlete's refusal", async () => {
    const upsertA = deferred<Response>();
    const base = mockApi();
    let upserts = 0;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/domain-upsert')) {
        upserts += 1;
        return upserts === 1 ? upsertA.promise : jsonResponse({ ok: true, entity_id: 'waiver-2' });
      }
      return base(url, init);
    });
    await renderAndPickAthlete(fetchMock);

    fireEvent.change(screen.getByLabelText('Who signed'), { target: { value: 'A Signer' } });
    fireEvent.click(screen.getByRole('button', { name: /record consent/i }));
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-002' } });
    await act(async () => {
      upsertA.resolve(jsonResponse({ error: 'Refused for athlete one' }, false));
    });
    await waitFor(() =>
      expect((screen.getByRole('button', { name: /record consent for sample athlete two/i }) as HTMLButtonElement).disabled).toBe(true),
    );
    fireEvent.change(screen.getByLabelText('Who signed'), { target: { value: 'B Signer' } });
    await waitFor(() =>
      expect((screen.getByRole('button', { name: /record consent for sample athlete two/i }) as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: /record consent for sample athlete two/i }));
    await screen.findByText('Recorded.');

    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-001' } });
    expect(screen.getByText('Refused for athlete one')).toBeTruthy();
    // Let the newly picked athlete's register read answer inside the test.
    await screen.findByText('Nothing filed yet.');
  });

  test("a save that answers after the form was started again does not wipe the waiver typed since", async () => {
    const upsert = deferred<Response>();
    const base = mockApi();
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) =>
      String(url).includes('/domain-upsert') ? upsert.promise : base(url, init),
    );
    await renderAndPickAthlete(fetchMock);

    fireEvent.change(screen.getByLabelText('Who signed'), { target: { value: 'First Signer' } });
    fireEvent.click(screen.getByRole('button', { name: /record consent/i }));
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-002' } });
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-001' } });
    fireEvent.change(screen.getByLabelText('Who signed'), { target: { value: 'Second Signer' } });
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Second paper' } });

    await act(async () => {

      upsert.resolve(jsonResponse({ ok: true, entity_id: 'waiver-1' }));

    });
    await screen.findByText('Recorded.');
    expect((screen.getByLabelText('Who signed') as HTMLInputElement).value).toBe('Second Signer');
    expect((screen.getByLabelText('Notes') as HTMLTextAreaElement).value).toBe('Second paper');
  });

  test("one athlete's records never show under another's name, and a late read for the previous athlete is dropped", async () => {
    const reads: Record<string, ReturnType<typeof deferred<Response>>> = {
      'ath-001': deferred<Response>(),
      'ath-002': deferred<Response>(),
    };
    const base = mockApi();
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/domain-get')) {
        const id = JSON.parse(String(init?.body)).athlete_id as string;
        return reads[id].promise;
      }
      return base(url, init);
    });
    await renderAndPickAthlete(fetchMock);

    // A's read is still out; pick B, B answers first.
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-002' } });
    await act(async () => {
      reads['ath-002'].resolve(jsonResponse({ ok: true, waivers: [B_WAIVER] }));
    });
    await screen.findByText('B Guardian');
    expect(screen.getByText(/Consent records for Sample Athlete Two/)).toBeTruthy();

    // A's late read lands last: dropped.
    await act(async () => {
      reads['ath-001'].resolve(jsonResponse({ ok: true, waivers: [A_WAIVER] }));
    });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText('A Signer')).toBeNull();
    expect(screen.getByText('B Guardian')).toBeTruthy();
  });

  test("between the change and the new athlete's answer, the previous athlete's records are not shown", async () => {
    const bRead = deferred<Response>();
    const base = mockApi({ waivers: [A_WAIVER] });
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/domain-get') && JSON.parse(String(init?.body)).athlete_id === 'ath-002') {
        return bRead.promise;
      }
      return base(url, init);
    });
    await renderAndPickAthlete(fetchMock);
    await screen.findByText('A Signer');

    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-002' } });
    expect(screen.queryByText('A Signer')).toBeNull();
    expect(screen.queryByText(/Consent records for Sample Athlete Two/)).toBeNull();
    // Not loaded is not "nothing on file".
    expect(screen.queryByText('Nothing filed yet.')).toBeNull();

    await act(async () => {

      bRead.resolve(jsonResponse({ ok: true, waivers: [] }));

    });
    await screen.findByText('Nothing filed yet.');
  });
});
