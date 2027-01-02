/**
 * @jest-environment jsdom
 */

// Forty hand-typed records make a mistyped date of birth a certainty, and this
// console is the only thing standing between that and direct SQL. What is
// covered here is what makes it safe to hand an admin: a correction sends the
// whole record with the stored created_at, an offboarding is a status change
// rather than a delete, a coach is never reassigned as a side effect, and a
// roster that could not be read never renders as a gym with no athletes.

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import AthleteRecordsPage from './page';
import { usePilotSession, type PilotSessionState } from '@/components/usePilotSession';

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

jest.mock('@/components/usePilotSession', () => ({
  ...jest.requireActual('@/components/usePilotSession'),
  usePilotSession: jest.fn(),
}));

const mockUsePilotSession = usePilotSession as jest.Mock;
const originalFetch = global.fetch;

function session(role: PilotSessionState['role'] = 'organization_admin'): PilotSessionState {
  return {
    role,
    organizationId: 'org-ppbf',
    authProvider: 'microsoft',
    accountId: 'admin@punxsyprominence.org',
    mustChangePin: false,
    loading: false,
  };
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as Response;
}

// dob and created_at arrive as timestamps: they are `date` and `timestamptz`
// columns, and node-postgres hands both to JSON as full ISO strings.
const rosterBody = {
  items: [
    {
      athlete_id: 'ath-001',
      full_name: 'Dawn Kellerman',
      dob: '2012-04-07T00:00:00.000Z',
      weight_class: '106',
      gym_status: 'training',
      emergency_contact: 'Ruth Kellerman 814-555-0143',
      active_flag: true,
      coach_id: 'coach-1',
      created_at: '2026-07-01T12:00:00.000Z',
      updated_at: '2026-07-01T12:00:00.000Z',
    },
  ],
};

const staffBody = {
  ok: true,
  members: [
    { account_id: 'coach-1', login_email: 'jason@example.org', role: 'coach', active_flag: true, membership_active: true },
    { account_id: 'coach-2', login_email: 'rosa@example.org', role: 'coach', active_flag: true, membership_active: true },
  ],
};

function consoleFetch(handler?: (url: string, init?: RequestInit) => Response | undefined) {
  return jest.fn(async (url: string, init?: RequestInit) => {
    const handled = handler?.(String(url), init);
    if (handled) {
      return handled;
    }

    if (String(url).includes('/api/pilot/athletes/list')) {
      return jsonResponse(rosterBody);
    }
    if (String(url).includes('/api/pilot/admin/staff')) {
      return jsonResponse(staffBody);
    }
    // Who Trains On What (lane AS-10, AS10-4): the stored track map.
    if (String(url).includes('/api/pilot/admin/track-assignments')) {
      return jsonResponse({ ok: true, assignments: {} });
    }
    if (String(url).includes('/api/pilot/athletes/update')) {
      return jsonResponse({ ok: true, athlete_id: 'ath-001' });
    }
    if (String(url).includes('/api/pilot/scheduler/attendance-summary')) {
      return jsonResponse({ ok: true, athletes: [] });
    }
    // CT-15's default: no structured emergency contact on file, unless a test
    // overrides this branch via `handler` to exercise the populated case.
    if (String(url).includes('/api/pilot/intake/domain-get')) {
      return jsonResponse({ ok: true, athlete_id: 'ath-001', emergency_contacts: [] });
    }

    throw new Error(`Unexpected fetch: ${url}`);
  });
}

function bodyOf(call: [string, RequestInit]): Record<string, unknown> {
  return JSON.parse(String(call[1].body)) as Record<string, unknown>;
}

beforeEach(() => {
  mockUsePilotSession.mockReturnValue(session());
});

afterEach(() => {
  jest.clearAllMocks();
  global.fetch = originalFetch;
});

describe('/admin/athletes', () => {
  test('a corrected date of birth is sent with the rest of the record and the stored created_at', async () => {
    const fetchMock = consoleFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    // The date of birth reaches the date input at all: an unparsed timestamp
    // is discarded by <input type="date"> and would read as a blank one.
    const openButton = await screen.findByRole('button', { name: /correct record/i });
    fireEvent.click(openButton);

    const dobField = screen.getByLabelText(/date of birth/i) as HTMLInputElement;
    expect(dobField.value).toBe('2012-04-07');

    fireEvent.change(dobField, { target: { value: '2012-04-17' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/athletes/update'))).toBe(true);
    });

    const updateCall = fetchMock.mock.calls.find((call) => String(call[0]).includes('/athletes/update'));
    expect(bodyOf(updateCall as [string, RequestInit])).toEqual({
      athlete_id: 'ath-001',
      full_name: 'Dawn Kellerman',
      dob: '2012-04-17',
      weight_class: '106',
      gym_status: 'training',
      emergency_contact: 'Ruth Kellerman 814-555-0143',
      active_flag: true,
      coach_id: 'coach-1',
      // What the form showed, so a save from a stale screen is refused. The
      // timestamps are the server's clock now and are not sent.
      opened: {
        full_name: 'Dawn Kellerman',
        dob: '2012-04-07',
        weight_class: '106',
        gym_status: 'training',
        emergency_contact: 'Ruth Kellerman 814-555-0143',
        active_flag: true,
        coach_id: 'coach-1',
      },
    });
  });

  /* OFF-16. Gym Office now has the switch for an athlete login (Jason
     2026-11-19, OD-2026-11-19-025; lane SW, Overwatch Q3 A), so the
     left-the-gym block names it by its own words: the page is "Gym Office"
     (its title and menu name) and the buttons are "Deactivate" and
     "Reactivate". "Mark as left the gym" itself still switches nothing off. */
  test('the left-the-gym block names the sign-in switch on Gym Office, by its own words', async () => {
    global.fetch = consoleFetch() as unknown as typeof fetch;

    render(<AthleteRecordsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));

    const page = (document.body.textContent ?? '').replace(/\s+/g, ' ');
    expect(page).toContain(
      "Two things it does not do: it does not switch off their sign-in, and it does not take them off their coach's lists, "
      + 'though some lists, such as Stopped Coming and Attendance, leave out anyone marked as left. '
      + 'To switch their sign-in off, use Deactivate on Gym Office; Reactivate there turns it back on.',
    );
    // The sentence that stopped being true, and the older wording before it.
    expect(page).not.toMatch(/There is no switch that turns an athlete.s sign-in off/);
    expect(page).not.toMatch(/People screen/);
    expect(page).not.toMatch(/Turn the sign-in off/);
    // One name for the page: the link to it says what its title says.
    expect(screen.getByRole('link', { name: 'Gym Office' }).getAttribute('href')).toBe('/admin/people');
    expect(screen.queryByRole('link', { name: 'People' })).toBeNull();
  });

  test('offboarding writes active_flag false and leaves the rest of the record standing', async () => {
    const fetchMock = consoleFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));
    // Not "Deactivate": on People that word switches a sign-in off (UXB-26).
    fireEvent.click(screen.getByRole('button', { name: /mark as left the gym/i }));

    // The confirm step exists so a mis-tap on a gym tablet does not offboard a
    // child; nothing is sent until it is answered.
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/athletes/update'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /yes, mark as left/i }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/athletes/update'))).toBe(true);
    });

    const updateCall = fetchMock.mock.calls.find((call) => String(call[0]).includes('/athletes/update'));
    const body = bodyOf(updateCall as [string, RequestInit]);
    expect(body.active_flag).toBe(false);
    expect(body.full_name).toBe('Dawn Kellerman');
    expect(body.athlete_id).toBe('ath-001');
  });

  test('a roster that could not be read says so instead of showing an empty gym', async () => {
    const fetchMock = consoleFetch((url) =>
      url.includes('/api/pilot/athletes/list') ? jsonResponse({ error: 'Internal server error' }, false, 500) : undefined);
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    expect(await screen.findByText(/could not be read/i)).toBeDefined();
    expect(screen.queryByText(/no athlete records in your gym yet/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /correct record/i })).toBeNull();
  });

  test('an athlete with attendance data shows the rate alongside the roster row', async () => {
    const fetchMock = consoleFetch((url) =>
      url.includes('/api/pilot/scheduler/attendance-summary')
        ? jsonResponse({ ok: true, athletes: [{ athlete_id: 'ath-001', attendance_rate: 0.857 }] })
        : undefined);
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    await screen.findByText(/attendance 86%/i);
  });

  // F-058. The row printed "coach coach-1": the account id behind the coach.
  test('the roster row names the coach, not the account id', async () => {
    const fetchMock = consoleFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    await screen.findByText(/Coach Jason/);
    expect(screen.queryByText(/coach-1/)).toBeNull();
  });

  test('a coach who is not on the staff list is said plainly, never printed as an id', async () => {
    const fetchMock = consoleFetch((url) => (url.includes('/api/pilot/admin/staff')
      ? jsonResponse({ ok: true, members: [] })
      : undefined));
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    await screen.findByText(/coach not on the staff list/);
    expect(screen.queryByText(/coach-1/)).toBeNull();
  });

  test('a coach who left the active list is still named, and a staff list that could not be read is not read as "not on it"', async () => {
    global.fetch = consoleFetch((url) => (url.includes('/api/pilot/admin/staff')
      ? jsonResponse({
        ok: true,
        members: [{ account_id: 'coach-1', login_email: 'jason@example.org', role: 'coach', active_flag: false, membership_active: true }],
      })
      : undefined)) as unknown as typeof fetch;
    const { unmount } = render(<AthleteRecordsPage />);

    await screen.findByText(/Coach Jason/);
    expect(screen.queryByText(/not on the staff list/)).toBeNull();
    unmount();

    global.fetch = consoleFetch((url) => (url.includes('/api/pilot/admin/staff')
      ? jsonResponse({ error: 'Forbidden' }, false, 403)
      : undefined)) as unknown as typeof fetch;
    render(<AthleteRecordsPage />);

    await screen.findByText(/coach name not available/);
    expect(screen.queryByText(/not on the staff list/)).toBeNull();
  });

  test('a coach who is listed without a login address is not said to be missing from the list', async () => {
    global.fetch = consoleFetch((url) => (url.includes('/api/pilot/admin/staff')
      ? jsonResponse({
        ok: true,
        members: [{ account_id: 'coach-1', login_email: null, role: 'coach', active_flag: true, membership_active: true }],
      })
      : undefined)) as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    await screen.findByText(/coach name not available/);
    expect(screen.queryByText(/not on the staff list/)).toBeNull();
  });

  // The row printed the stored date text and the picker listed coaches by email.
  test('the row writes the date of birth as a date, and the coach picker names coaches', async () => {
    global.fetch = consoleFetch() as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    expect(await screen.findByText(/born Apr 7, 2012/)).toBeTruthy();
    expect(screen.queryByText(/2012-04-07/)).toBeNull();

    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));
    const picker = await screen.findByLabelText(/coach/i, { selector: '#correct-coach' });
    const options = [...picker.querySelectorAll('option')].map((option) => option.textContent);
    expect(options).toEqual(['Coach Jason', 'Coach Rosa']);
    expect(options.join(' ')).not.toMatch(/@/);
  });

  test('the name the gym typed for a coach (Q1 part B) names them on the row and in the picker', async () => {
    global.fetch = consoleFetch((url) => (url.includes('/api/pilot/admin/staff')
      ? jsonResponse({
        ok: true,
        members: [
          { ...staffBody.members[0], staff_display_name: 'Jordan Rivera' },
          { ...staffBody.members[1], staff_display_name: null },
        ],
      })
      : undefined)) as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    await screen.findByText(/Coach Jordan Rivera/);
    expect(screen.queryByText(/Coach Jason/)).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));
    const picker = await screen.findByLabelText(/coach/i, { selector: '#correct-coach' });
    expect([...picker.querySelectorAll('option')].map((option) => option.textContent))
      .toEqual(['Coach Jordan Rivera', 'Coach Rosa']);
  });

  test('a coach who has left is named from the login, not by the name the gym typed while they were here', async () => {
    global.fetch = consoleFetch((url) => (url.includes('/api/pilot/admin/staff')
      ? jsonResponse({
        ok: true,
        members: [{ ...staffBody.members[0], membership_active: false, staff_display_name: 'Jordan Rivera' }],
      })
      : undefined)) as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    await screen.findByText(/Coach Jason/);
    expect(screen.queryByText(/Jordan Rivera/)).toBeNull();
  });

  // OD-2026-10-06-025: numbered and dated as on /admin/people, never by sign-in.
  test('two coaches who would read the same are numbered, never told apart by their sign-in', async () => {
    global.fetch = consoleFetch((url) => (url.includes('/api/pilot/admin/staff')
      ? jsonResponse({
        ok: true,
        members: [
          { account_id: 'coach-1', login_email: 'sam@one.example.test', role: 'coach', active_flag: true, membership_active: true, created_at: '2026-01-12T17:00:00Z' },
          { account_id: 'coach-2', login_email: 'sam@two.example.test', role: 'coach', active_flag: true, membership_active: true, created_at: '2026-03-02T17:00:00Z' },
        ],
      })
      : undefined)) as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));
    const picker = await screen.findByLabelText(/coach/i, { selector: '#correct-coach' });
    expect([...picker.querySelectorAll('option')].map((option) => option.textContent))
      .toEqual(['Coach Sam (1 of 2, added Jan 12, 2026)', 'Coach Sam (2 of 2, added Mar 2, 2026)']);
  });

  test.each(['coach-1', 'sam@two.example.test'])('a stored staff name "%s" is not printed on the row or in the picker', async (stored) => {
    global.fetch = consoleFetch((url) => (url.includes('/api/pilot/admin/staff')
      ? jsonResponse({
        ok: true,
        members: [
          { account_id: 'coach-1', login_email: 'dana@example.test', staff_display_name: stored, role: 'coach', active_flag: true, membership_active: true },
          { account_id: 'coach-2', login_email: null, staff_display_name: 'coach-2', role: 'coach', active_flag: true, membership_active: true },
        ],
      })
      : undefined)) as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));
    const picker = await screen.findByLabelText(/coach/i, { selector: '#correct-coach' });
    expect([...picker.querySelectorAll('option')].map((option) => option.textContent))
      .toEqual(['Coach Dana', 'coach name not available']);
    expect(document.body.textContent).not.toMatch(/coach-[12]|@two|@example/);
  });

  test('coaches with no login address on file are still told apart in the picker', async () => {
    global.fetch = consoleFetch((url) => (url.includes('/api/pilot/admin/staff')
      ? jsonResponse({
        ok: true,
        members: [
          { account_id: 'coach-1', login_email: null, role: 'coach', active_flag: true, membership_active: true },
          { account_id: 'coach-2', login_email: null, role: 'coach', active_flag: true, membership_active: true },
        ],
      })
      : undefined)) as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));
    const picker = await screen.findByLabelText(/coach/i, { selector: '#correct-coach' });
    const labels = [...picker.querySelectorAll('option')].map((option) => option.textContent);
    expect(labels).toHaveLength(2);
    expect(new Set(labels).size).toBe(2);
    expect(labels.join(' ')).not.toMatch(/coach-1|coach-2/);
  });

  test('an athlete with no attendance data yet shows the roster row with no rate, not a fabricated one', async () => {
    const fetchMock = consoleFetch((url) =>
      url.includes('/api/pilot/scheduler/attendance-summary')
        ? jsonResponse({ ok: true, athletes: [{ athlete_id: 'ath-001', attendance_rate: null }] })
        : undefined);
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    // The roster row, not the name's option in Who Trains On What's picker (AS10-4).
    await screen.findByText('Dawn Kellerman', { selector: 'p' });
    expect(screen.queryByText(/attendance \d/i)).toBeNull();
  });

  // The roster is the reason this page exists; a reporting-layer failure
  // (a coach without a class, or attendance-summary being unreachable) must
  // never blank or break it.
  test('a failed attendance fetch leaves the roster itself fully intact', async () => {
    const fetchMock = consoleFetch((url) =>
      url.includes('/api/pilot/scheduler/attendance-summary')
        ? jsonResponse({ error: 'Forbidden' }, false, 403)
        : undefined);
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    expect(await screen.findByRole('button', { name: /correct record/i })).toBeDefined();
    expect(screen.getByText('Dawn Kellerman', { selector: 'p' })).toBeDefined();
    expect(screen.queryByText(/attendance \d/i)).toBeNull();
  });

  test('links to the attendance dashboard', async () => {
    const fetchMock = consoleFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    await screen.findByRole('button', { name: /correct record/i });
    expect((screen.getByRole('link', { name: 'Attendance' }) as HTMLAnchorElement).getAttribute('href')).toBe('/admin/attendance');
  });

  test('a coach directory that could not be read never reassigns the athlete', async () => {
    const fetchMock = consoleFetch((url) =>
      url.includes('/api/pilot/admin/staff') ? jsonResponse({ error: 'Forbidden' }, false, 403) : undefined);
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));

    const coachField = screen.getByLabelText(/^coach$/i) as HTMLSelectElement;
    expect(coachField.value).toBe('coach-1');
    expect(coachField.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/athletes/update'))).toBe(true);
    });

    const updateCall = fetchMock.mock.calls.find((call) => String(call[0]).includes('/athletes/update'));
    expect(bodyOf(updateCall as [string, RequestInit]).coach_id).toBe('coach-1');
  });

  // A 5xx is a lost answer: not known, never "not saved". The record is read
  // again and the page says what it shows.
  test('a failed save says so and does not claim the correction landed', async () => {
    const fetchMock = consoleFetch((url) =>
      url.includes('/api/pilot/athletes/update') ? jsonResponse({ error: 'Internal server error' }, false, 500) : undefined);
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));
    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: 'Dawn Kellermann' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));

    expect(await screen.findByText(/It is not known whether this saved\. The record does not show your change yet\./)).toBeDefined();
    expect(screen.queryByText(/Dawn Kellermann is saved\./i)).toBeNull();
    // The edit is still on screen, so the admin can retry rather than retype.
    expect((screen.getByLabelText(/full name/i) as HTMLInputElement).value).toBe('Dawn Kellermann');
  });

  test('a platform owner is sent to the console that does their job', async () => {
    mockUsePilotSession.mockReturnValue(session('platform_owner'));
    const fetchMock = consoleFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    expect(await screen.findByText(/athlete records are managed per gym/i)).toBeDefined();
    expect(fetchMock).not.toHaveBeenCalled();
    // /admin shows the platform owner a notice too; the way back is its own desk.
    expect(screen.getByRole('link', { name: 'Omega' }).getAttribute('href')).toBe('/admin/platform');
    expect(screen.queryAllByRole('link').some((link) => link.getAttribute('href') === '/admin')).toBe(false);
  });
});

// CT-15: pilot.athletes.emergency_contact is a free-text note; pilot.emergency_contacts
// (structured: name, relationship, phone, email, is_primary) is the authoritative
// record. This console used to show and edit only the note, with nothing on
// screen distinguishing it from the verified record -- an admin correcting a
// phone number here was editing a note nothing treats as authoritative. These
// pin the fix: the structured record is shown as authoritative when it exists,
// its absence is stated rather than left silent, and the note field says
// plainly what it is.
describe('CT-15: the structured emergency contact record is shown as authoritative, not the note', () => {
  test('the section says where a contact comes from, and sends nobody to intake review for one', async () => {
    global.fetch = consoleFetch() as unknown as typeof fetch;
    render(<AthleteRecordsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));

    expect(await screen.findByText('Name, relationship and phone number, when one was brought in by an import. Otherwise there is only the note below.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/entered through intake\s+review|what an emergency read should trust/);
  });

  test('the coach picker says every coach sees every athlete, and what changing it moves', async () => {
    global.fetch = consoleFetch() as unknown as typeof fetch;
    render(<AthleteRecordsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));

    expect(await screen.findByText('Every coach in your gym can see every athlete. Changing the coach here puts this athlete on the new coach’s own lists and alerts.')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/only sees the athletes assigned|what their old coach can read/);
  });

  test('a structured contact renders with its verified details, marked primary', async () => {
    const fetchMock = consoleFetch((url) =>
      url.includes('/api/pilot/intake/domain-get')
        ? jsonResponse({
          ok: true,
          athlete_id: 'ath-001',
          emergency_contacts: [
            {
              contact_id: 'contact-1',
              organization_id: 'org-ppbf',
              athlete_id: 'ath-001',
              full_name: 'Rosa Quinteros',
              relationship_to_athlete: 'aunt',
              phone: '814-555-0142',
              email: 'rosa@example.org',
              is_primary: true,
              notes: '',
              created_at: '2026-06-01T00:00:00.000Z',
              updated_at: '2026-06-01T00:00:00.000Z',
            },
          ],
        })
        : undefined);
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));

    expect(await screen.findByText('Rosa Quinteros')).toBeDefined();
    expect(screen.getByText(/814-555-0142/)).toBeDefined();
    expect(screen.getByText(/Primary/)).toBeDefined();
    expect(screen.queryByText(/No structured emergency contact on file/i)).toBeNull();
  });

  test('no structured contact on file is stated as a warning, not left blank', async () => {
    // consoleFetch's default already returns an empty emergency_contacts list;
    // the point under test is that the empty case is a stated warning rather
    // than a silently absent section.
    const fetchMock = consoleFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));

    const warning = await screen.findByText(/No structured emergency contact on file/i);
    expect(warning).toBeDefined();
    // Names the athlete, and says the note is the only thing on file --
    // exactly the state a reader must not mistake for "verified and fine".
    expect(screen.getByText(/is the only emergency contact information recorded for/i)).toBeDefined();
  });

  test('a domain-get failure is reported rather than read as "no contact on file"', async () => {
    const fetchMock = consoleFetch((url) =>
      url.includes('/api/pilot/intake/domain-get') ? jsonResponse({ error: 'Forbidden' }, false, 403) : undefined);
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));

    expect(await screen.findByText(/could not be read right now/i)).toBeDefined();
    // The distinct "none on file" copy must not also appear -- a reader must
    // not confuse "we could not check" with "we checked and there is none".
    expect(screen.queryByText(/No structured emergency contact on file/i)).toBeNull();
  });

  test('the free-text field is labeled and captioned as a note, not the contact record', async () => {
    const fetchMock = consoleFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));

    expect(screen.getByLabelText(/emergency contact note/i)).toBeDefined();
    expect(screen.getByText(/not the emergency contact record/i)).toBeDefined();
  });

  test('closing a record and opening a different one does not carry over the first athlete\'s contacts', async () => {
    const secondAthlete = {
      ...rosterBody.items[0],
      athlete_id: 'ath-002',
      full_name: 'Second Athlete',
    };
    const fetchMock = consoleFetch((url, init) => {
      if (url.includes('/api/pilot/athletes/list')) {
        return jsonResponse({ items: [rosterBody.items[0], secondAthlete] });
      }
      if (url.includes('/api/pilot/intake/domain-get')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { athlete_id?: string };
        return body.athlete_id === 'ath-001'
          ? jsonResponse({
            ok: true,
            emergency_contacts: [
              {
                contact_id: 'contact-1',
                full_name: 'Rosa Quinteros',
                relationship_to_athlete: 'aunt',
                phone: '814-555-0142',
                is_primary: true,
              },
            ],
          })
          : jsonResponse({ ok: true, emergency_contacts: [] });
      }
      return undefined;
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    const openButtons = await screen.findAllByRole('button', { name: /correct record/i });
    fireEvent.click(openButtons[0]);
    await screen.findByText('Rosa Quinteros');

    fireEvent.click(openButtons[1]);
    await screen.findByText(/No structured emergency contact on file/i);
    expect(screen.queryByText('Rosa Quinteros')).toBeNull();
  });
});

// Lane FU2 (OD-2026-10-10-004 ruling 4): the organization admin reads what the
// gym's coaches wrote about an athlete from a block on this page. The block's
// own behaviour is covered in AdminAthleteCoachNotes.test.tsx; these pin where
// it is mounted, for whom, and for which athlete.
describe('the coach-notes block', () => {
  const notesUrl = '/api/pilot/coach/athlete-capacity-notes';

  test('is under the selected athlete, reads nothing until opened, and then reads THAT athlete', async () => {
    const fetchMock = consoleFetch((url) => (
      url.includes(notesUrl) ? jsonResponse({ ok: true, note_max: 2000, notes: [], older_notes: false }) : undefined
    ));
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    // No athlete chosen: no block.
    await screen.findByRole('button', { name: /correct record/i });
    expect(screen.queryByRole('heading', { name: 'Coach notes' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /correct record/i }));
    expect(screen.getByRole('heading', { name: 'Coach notes' })).toBeDefined();
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes(notesUrl))).toBe(false);
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/pilot/sessions/list'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Capacity notes' }));
    await screen.findByText('No capacity notes yet for this athlete.');
    const reads = fetchMock.mock.calls.filter((call) => String(call[0]).includes(notesUrl));
    expect(reads).toHaveLength(1);
    expect(String(reads[0][0])).toContain('athlete_id=ath-001');
  });

  test('opening another athlete takes the first athlete\'s notes off the screen', async () => {
    const second = { ...rosterBody.items[0], athlete_id: 'ath-002', full_name: 'Second Athlete' };
    const noteFor = (athleteId: string) => ({
      note_id: `note-${athleteId}`,
      note: `A note about ${athleteId}`,
      author_name: 'Coach Jason',
      created_at: '2026-10-08T12:00:00.000Z',
      own: false,
      can_withdraw: false,
    });
    const fetchMock = consoleFetch((url) => {
      if (url.includes('/api/pilot/athletes/list')) {
        return jsonResponse({ items: [rosterBody.items[0], second] });
      }
      if (url.includes(notesUrl)) {
        const athleteId = url.includes('athlete_id=ath-002') ? 'ath-002' : 'ath-001';
        return jsonResponse({ ok: true, note_max: 2000, notes: [noteFor(athleteId)], older_notes: false });
      }
      return undefined;
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    const openButtons = await screen.findAllByRole('button', { name: /correct record/i });
    fireEvent.click(openButtons[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Capacity notes' }));
    await screen.findByText('A note about ath-001');

    // The second athlete's block starts closed: nothing of the first remains,
    // and nothing is read for the second until it is opened.
    fireEvent.click(openButtons[1]);
    expect(screen.queryByText('A note about ath-001')).toBeNull();
    expect(screen.getByRole('button', { name: 'Capacity notes' })).toBeDefined();
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes(notesUrl))).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Capacity notes' }));
    await screen.findByText('A note about ath-002');
    expect(screen.queryByText('A note about ath-001')).toBeNull();
    expect(screen.getByText(/Capacity notes — Second Athlete/)).toBeDefined();
  });

  test('a platform owner gets no block and no note is read', async () => {
    mockUsePilotSession.mockReturnValue(session('platform_owner'));
    const fetchMock = consoleFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    await screen.findByText(/athlete records are managed per gym/i);
    expect(screen.queryByRole('heading', { name: 'Coach notes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Capacity notes' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// Issue #1527 (OD-2026-10-12-011, "A: Coach and parent (Recommended)"): an
// athlete's goals show to the coach and the parent, and the "why it matters"
// line to the coach only. The organization admin is neither, so this page
// shows no goals block and reads no goal.
describe('no goals block for the organization admin', () => {
  test('a selected athlete\'s record shows no goals and reads none', async () => {
    const fetchMock = consoleFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));
    await screen.findByRole('heading', { name: 'Coach notes' });

    expect(screen.queryByTestId('athlete-goals')).toBeNull();
    expect(screen.queryByText(/Goals they have set/)).toBeNull();
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/api/pilot/goals/'))).toBe(false);
  });
});

// Lane AS-10, PR AS10-4 (app scrub OFF-13; Overwatch Q8 A): Who Trains On What
// moved here from the foot of the Capabilities Overview tab. The control's own
// behaviour is tested in components/trackAssignmentControl.test.tsx; these hold
// where it is and who reaches it.
describe('Who Trains On What on Athlete Records', () => {
  const trackCalls = (fetchMock: jest.Mock) =>
    fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/pilot/admin/track-assignments'));

  test('the gym admin sees it, with the gym\'s athletes to choose from and nothing written on load', async () => {
    mockUsePilotSession.mockReturnValue(session('organization_admin'));
    const fetchMock = consoleFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    expect(await screen.findByRole('heading', { name: 'Who Trains On What' })).toBeTruthy();
    const picker = (await screen.findByLabelText('Athlete')) as HTMLSelectElement;
    expect(picker.options.length).toBeGreaterThan(1);
    expect(screen.getByRole('button', { name: 'Save tracks' })).toBeTruthy();
    expect(trackCalls(fetchMock).map(([, init]) => (init as RequestInit | undefined)?.method ?? 'GET')).toEqual(['GET']);
  });

  test('a platform owner is shown the per-gym notice: no control, no track call', async () => {
    mockUsePilotSession.mockReturnValue(session('platform_owner'));
    const fetchMock = consoleFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    expect(await screen.findByText(/athlete records are managed per gym/i)).toBeDefined();
    expect(screen.queryByRole('heading', { name: 'Who Trains On What' })).toBeNull();
    expect(trackCalls(fetchMock)).toHaveLength(0);
  });

  test('while the sign-in is still being read, nothing is asked', async () => {
    mockUsePilotSession.mockReturnValue({ ...session(null), loading: true });
    const fetchMock = consoleFetch();
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    expect(await screen.findByText('Loading...')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Who Trains On What' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// OFFICE-1 items 1, 2 and 8 to 14: a save carries what the form showed; a 409
// or a lost answer reads the record again and takes it into the form in one way.
describe('/admin/athletes: a save from a screen that no longer shows the record', () => {
  const stored = rosterBody.items[0];

  function withUpdate(changes: Record<string, unknown>, update: () => Promise<Response>) {
    let updateSent = false;
    return jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/athletes/update')) {
        updateSent = true;
        return update();
      }
      if (String(url).includes('/api/pilot/athletes/list') && updateSent) {
        return jsonResponse({ items: [{ ...stored, ...changes }] });
      }
      return consoleFetch()(url, init);
    });
  }

  async function openRecord() {
    render(<AthleteRecordsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));
  }

  test('item 1: a 409 keeps what was typed, takes the new value where nothing was typed, and names what changed', async () => {
    global.fetch = withUpdate(
      { emergency_contact: 'Contact changed elsewhere' },
      async () => jsonResponse({ error: 'Someone changed this record since you opened it. Nothing was saved.', code: 'ATHLETE_RECORD_CHANGED' }, false, 409),
    ) as unknown as typeof fetch;
    await openRecord();

    fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));

    expect(await screen.findByText(/Someone changed this record since you opened it: emergency contact\. Nothing was saved\./)).toBeDefined();
    expect((screen.getByLabelText(/weight class/i) as HTMLInputElement).value).toBe('112');
    expect((screen.getByLabelText(/emergency contact/i, { selector: 'textarea, input' }) as HTMLInputElement).value).toBe('Contact changed elsewhere');
  });

  test('item 12: a field both people changed keeps the typing, and the notice says what the record holds', async () => {
    global.fetch = withUpdate(
      { weight_class: '119' },
      async () => jsonResponse({ code: 'ATHLETE_RECORD_CHANGED' }, false, 409),
    ) as unknown as typeof fetch;
    await openRecord();

    fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));

    expect(await screen.findByText(/weight class now holds "119"/)).toBeDefined();
    expect((screen.getByLabelText(/weight class/i) as HTMLInputElement).value).toBe('112');
  });

  test('item 8: after a 409, the new record is not counted as the person\'s edit, and Discard goes back to it', async () => {
    const fetchMock = withUpdate(
      { emergency_contact: 'Contact changed elsewhere' },
      async () => jsonResponse({ code: 'ATHLETE_RECORD_CHANGED' }, false, 409),
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    await openRecord();

    fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));
    await screen.findByText(/Someone changed this record/);

    fireEvent.click(screen.getByRole('button', { name: /discard changes/i }));

    expect((screen.getByLabelText(/weight class/i) as HTMLInputElement).value).toBe('106');
    expect((screen.getByLabelText(/emergency contact/i, { selector: 'textarea, input' }) as HTMLInputElement).value).toBe('Contact changed elsewhere');
    expect(screen.getByRole('button', { name: /nothing to save/i })).toBeDefined();

    // The next save carries the record it now shows as `opened`.
    fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes('/athletes/update'))).toHaveLength(2);
    });
    const second = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/athletes/update'))[1];
    expect((bodyOf(second as [string, RequestInit]).opened as Record<string, unknown>).emergency_contact).toBe('Contact changed elsewhere');
  });

  test('item 10: "Left the gym" refused 409 closes the question, and the block reads what the record says now', async () => {
    global.fetch = withUpdate(
      { active_flag: false },
      async () => jsonResponse({ code: 'ATHLETE_RECORD_CHANGED' }, false, 409),
    ) as unknown as typeof fetch;
    await openRecord();

    fireEvent.click(screen.getByRole('button', { name: /mark as left the gym/i }));
    fireEvent.click(screen.getByRole('button', { name: /yes, mark as left/i }));

    expect(await screen.findByText(/Someone changed this record since you opened it: left the gym or back\./)).toBeDefined();
    expect(screen.queryByRole('button', { name: /yes, mark as/i })).toBeNull();
    expect(screen.getByRole('button', { name: /^mark as back$/i })).toBeDefined();
  });

  test('item 10: a lost answer on "Left the gym" closes the question too', async () => {
    global.fetch = withUpdate({}, async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await openRecord();

    fireEvent.click(screen.getByRole('button', { name: /mark as left the gym/i }));
    fireEvent.click(screen.getByRole('button', { name: /yes, mark as left/i }));

    expect(await screen.findByText(/It is not known whether this saved\./)).toBeDefined();
    expect(screen.queryByRole('button', { name: /yes, mark as/i })).toBeNull();
  });

  test('item 11: a lost answer compares only the fields this save changed', async () => {
    // The weight class landed; someone else also changed the emergency
    // contact. The record shows this person's change.
    global.fetch = withUpdate(
      { weight_class: '112', emergency_contact: 'Contact changed elsewhere' },
      async () => { throw new TypeError('Failed to fetch'); },
    ) as unknown as typeof fetch;
    await openRecord();

    fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));

    expect(await screen.findByText(/the record now shows your change/)).toBeDefined();
    expect(screen.getByRole('button', { name: /nothing to save/i })).toBeDefined();
  });

  test('item 11: a lost answer the record does not show keeps the typing and says saving again is safe', async () => {
    global.fetch = withUpdate({}, async () => jsonResponse({ error: 'Internal server error' }, false, 503)) as unknown as typeof fetch;
    await openRecord();

    fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));

    expect(await screen.findByText('It is not known whether this saved. The record does not show your change yet. Your typing is kept; saving again is safe.')).toBeDefined();
    expect((screen.getByLabelText(/weight class/i) as HTMLInputElement).value).toBe('112');
  });

  test('item 11: a lost answer over a field someone else also changed names it, and does not say saving again is safe', async () => {
    global.fetch = withUpdate({ weight_class: '119' }, async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await openRecord();

    fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));

    expect(await screen.findByText(/someone else also changed a field you changed\. You and they both changed some fields; saving again replaces what the record holds: weight class now holds "119"\./)).toBeDefined();
    expect(screen.queryByText(/saving again is safe/)).toBeNull();
    expect((screen.getByLabelText(/weight class/i) as HTMLInputElement).value).toBe('112');
  });

  test('Overwatch 1: a lost answer over a contact someone else changed says what the record holds, not that saving is safe', async () => {
    global.fetch = withUpdate({ emergency_contact: '888' }, async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await openRecord();
    const contact = () => screen.getByLabelText(/emergency contact/i, { selector: 'textarea, input' }) as HTMLInputElement;

    fireEvent.change(contact(), { target: { value: '777' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));

    expect(await screen.findByText(/saving again replaces what the record holds: emergency contact now holds "888"\./)).toBeDefined();
    expect(screen.queryByText(/saving again is safe/)).toBeNull();
    expect(contact().value).toBe('777');
  });

  test('Overwatch 1: after a save that landed, a field typed in since and changed by someone else is named', async () => {
    let release: (() => void) | undefined;
    let updateSent = false;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/athletes/update')) {
        updateSent = true;
        return new Promise<Response>((resolve) => { release = () => resolve(jsonResponse({ ok: true })); });
      }
      if (String(url).includes('/api/pilot/athletes/list') && updateSent) {
        return jsonResponse({ items: [{ ...stored, weight_class: '112', emergency_contact: '888' }] });
      }
      return consoleFetch()(url, init);
    }) as unknown as typeof fetch;
    await openRecord();
    const contact = () => screen.getByLabelText(/emergency contact/i, { selector: 'textarea, input' }) as HTMLInputElement;

    fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));
    await waitFor(() => expect(release).toBeDefined());
    fireEvent.change(contact(), { target: { value: '777' } });
    await act(async () => { release?.(); });

    expect(await screen.findByText(/Someone else has changed this record since\. You and they both changed some fields; saving again replaces what the record holds: emergency contact now holds "888"\./)).toBeDefined();
    expect(contact().value).toBe('777');
  });

  test('Overwatch 3: a trailing space is trimmed in the send and in the box, so nothing is left to save', async () => {
    let updateSent = false;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/athletes/update')) {
        updateSent = true;
        return jsonResponse({ ok: true });
      }
      if (String(url).includes('/api/pilot/athletes/list') && updateSent) {
        return jsonResponse({ items: [{ ...stored, full_name: 'Ann' }] });
      }
      return consoleFetch()(url, init);
    }) as unknown as typeof fetch;
    await openRecord();

    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: 'Ann ' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));

    expect(await screen.findByText(/Ann is saved\./)).toBeDefined();
    expect((screen.getByLabelText(/full name/i) as HTMLInputElement).value).toBe('Ann');
    expect(screen.getByRole('button', { name: /nothing to save/i })).toBeDefined();
  });

  // Leftover 1 (PR b): a lost answer whose save did land, with a trailing
  // space typed. The record holds the trimmed text: that is not a field both
  // people changed, and the form takes the record's value.
  test('leftover 1: a lost answer that landed "Ann " names no field as changed by both, and leaves nothing to save', async () => {
    global.fetch = withUpdate({ full_name: 'Ann' }, async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    await openRecord();

    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: 'Ann ' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));

    expect(await screen.findByText(/the record now shows your change/)).toBeDefined();
    expect(screen.queryByText(/both changed/)).toBeNull();
    expect((screen.getByLabelText(/full name/i) as HTMLInputElement).value).toBe('Ann');
    expect(screen.getByRole('button', { name: /nothing to save/i })).toBeDefined();
  });

  test('Overwatch 2: a refusal of one athlete\'s save, after another was opened, is said with the name and leaves the open form alone', async () => {
    const other = { ...stored, athlete_id: 'ath-002', full_name: 'Lee Ortiz', weight_class: '120' };
    let release: (() => void) | undefined;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/athletes/list')) return jsonResponse({ items: [stored, other] });
      if (String(url).includes('/api/pilot/athletes/update')) {
        return new Promise<Response>((resolve) => {
          release = () => resolve(jsonResponse({ error: 'Forbidden: not allowed here' }, false, 403));
        });
      }
      return consoleFetch()(url, init);
    }) as unknown as typeof fetch;
    render(<AthleteRecordsPage />);
    fireEvent.click((await screen.findAllByRole('button', { name: /correct record/i }))[0]);

    fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));
    await waitFor(() => expect(release).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: /correct record/i }));
    fireEvent.click(await screen.findByRole('button', { name: /discard and open lee ortiz/i }));
    expect((screen.getByLabelText(/full name/i) as HTMLInputElement).value).toBe('Lee Ortiz');
    await act(async () => { release?.(); });

    expect(await screen.findByText('The change to Dawn Kellerman was not saved: Forbidden: not allowed here')).toBeDefined();
    expect((screen.getByLabelText(/full name/i) as HTMLInputElement).value).toBe('Lee Ortiz');
    expect((screen.getByLabelText(/weight class/i) as HTMLInputElement).value).toBe('120');
  });

  test('a roster re-read that hangs after a save ends at its deadline and frees the form', async () => {
    let updateSent = false;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/athletes/update')) {
        updateSent = true;
        return jsonResponse({ ok: true });
      }
      if (String(url).includes('/api/pilot/athletes/list') && updateSent) {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      }
      return consoleFetch()(url, init);
    }) as unknown as typeof fetch;
    await openRecord();

    jest.useFakeTimers({ advanceTimers: true });
    try {
      fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
      fireEvent.click(screen.getByRole('button', { name: /save correction/i }));
      expect(await screen.findByRole('button', { name: /saving/i })).toBeDefined();
      await act(async () => { jest.advanceTimersByTime(15_000); });
      expect(await screen.findByText(/The record could not be read again/)).toBeDefined();
      expect(screen.queryByRole('button', { name: /saving/i })).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('item 9: a save that landed is not refused next time when the re-read fails', async () => {
    let updates = 0;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/athletes/update')) {
        updates += 1;
        return jsonResponse({ ok: true });
      }
      if (String(url).includes('/api/pilot/athletes/list') && updates > 0) {
        return jsonResponse({ error: 'down' }, false, 503);
      }
      return consoleFetch()(url, init);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    await openRecord();

    fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));
    expect(await screen.findByText(/The record could not be read again/)).toBeDefined();
    expect(screen.getByText(/The athlete list could not be read again/)).toBeDefined();

    fireEvent.change(screen.getByLabelText(/full name/i), { target: { value: 'Dawn Kellermann' } });
    fireEvent.click(screen.getByRole('button', { name: /save correction/i }));
    await waitFor(() => expect(updates).toBe(2));
    const second = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/athletes/update'))[1];
    expect((bodyOf(second as [string, RequestInit]).opened as Record<string, unknown>).weight_class).toBe('112');
  });

  test('item 14: Save keeps the focus through a save: aria-disabled, never disabled', async () => {
    global.fetch = consoleFetch() as unknown as typeof fetch;
    await openRecord();

    fireEvent.change(screen.getByLabelText(/weight class/i), { target: { value: '112' } });
    const save = screen.getByRole('button', { name: /save correction/i });
    fireEvent.click(save);

    expect(await screen.findByText(/is saved\. Their sessions/)).toBeDefined();
    const after = screen.getByRole('button', { name: /nothing to save/i });
    expect(after.hasAttribute('disabled')).toBe(false);
    expect(after.getAttribute('aria-disabled')).toBe('true');
  });

  test('a 2xx roster whose body is not a list is unavailable, not an empty gym', async () => {
    global.fetch = consoleFetch((url) => (url.includes('/api/pilot/athletes/list') ? jsonResponse({ ok: true }) : undefined)) as unknown as typeof fetch;

    render(<AthleteRecordsPage />);

    expect(await screen.findByText(/Your athlete records could not be read/)).toBeDefined();
  });
});

// WORK ITEM FAMILY-NAME-1 PR b; Jason 2026-12-26: "prefilled First + last
// initial, which staff confirm once".
describe('the name other families see', () => {
  const nameBox = () => screen.getByRole('textbox', { name: 'Name other families see' }) as HTMLInputElement;
  const nameState = () => screen.getByTestId('name-for-families-state').textContent;
  const AT = '2026-12-26T15:00:00.000Z';
  let row: Record<string, unknown>;

  const nameOutcome = () => screen.getByTestId('name-for-families-outcome').textContent;

  async function open(answer: () => Response | Promise<Response>, listDown = () => false) {
    row = { ...rosterBody.items[0], full_name: 'Rowan Sampleton' };
    const fetchMock = consoleFetch((url) => {
      if (url.includes('/athletes/name-for-families')) return answer() as Response;
      return url.includes('/api/pilot/athletes/list') ? jsonResponse({ items: [row] }, !listDown(), listDown() ? 500 : 200) : undefined;
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    render(<AthleteRecordsPage />);
    fireEvent.click(await screen.findByRole('button', { name: /correct record/i }));
    return () => fetchMock.mock.calls.filter((call) => String(call[0]).includes('/athletes/name-for-families'));
  }

  test('the suggestion is only in the box: nothing is sent until staff confirm, then the page shows it confirmed', async () => {
    const sends = await open(() => {
      row = { ...row, name_for_families: 'Ro S.', name_for_families_confirmed_at: AT };
      return jsonResponse({ ok: true, confirmed_at: AT });
    });
    expect(nameBox().value).toBe('Rowan S.');
    expect(nameState()).toContain('Not confirmed');
    expect(sends()).toHaveLength(0);

    fireEvent.change(nameBox(), { target: { value: ' Ro S. ' } });
    const button = screen.getByRole('button', { name: 'Confirm this name' });
    button.focus();
    fireEvent.click(button);

    await waitFor(() => expect(nameState()).toContain('Other families see "Ro S."'));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Confirmed' }));
    expect(sends()).toHaveLength(1);
    expect(bodyOf(sends()[0] as [string, RequestInit])).toEqual({
      athlete_id: 'ath-001', name: 'Ro S.', recorded_name: 'Rowan Sampleton', shown_name: null,
    });
    expect(screen.getByText('Other families now see Rowan Sampleton as "Ro S."')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirmed' }));
    expect(sends()).toHaveLength(1);
  });

  test('correcting the recorded name afterwards takes the old "now see" line away', async () => {
    await open(() => {
      row = { ...row, name_for_families: 'Rowan S.', name_for_families_confirmed_at: AT };
      return jsonResponse({ ok: true, confirmed_at: AT });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm this name' }));
    await waitFor(() => expect(nameOutcome()).toContain('now see'));

    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Rowan Fixturely' } });
    row = { ...row, full_name: 'Rowan Fixturely', name_for_families: null, name_for_families_confirmed_at: null };
    fireEvent.click(screen.getByRole('button', { name: 'Save Correction' }));
    await waitFor(() => expect(nameState()).toContain('Not confirmed'));
    expect(nameOutcome()).toBe('');
    expect(nameBox().value).toBe('Rowan F.');
  });

  test('a refusal is said in its own words, and the athlete stays unconfirmed', async () => {
    const sends = await open(() => jsonResponse({ error: 'Someone changed the recorded name since you opened it. Nothing was saved.' }, false, 409));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm this name' }));
    await waitFor(() => expect(nameOutcome())
      .toBe('▲ The name other families see for Rowan Sampleton was not saved. Someone changed the recorded name since you opened it. Nothing was saved.'));
    expect(sends()).toHaveLength(1);
    expect(nameState()).toContain('Not confirmed');
  });

  test('more than a first name and an initial is refused on the screen, before anything is sent', async () => {
    const sends = await open(() => jsonResponse({ ok: true, confirmed_at: AT }));
    for (const [typed, why] of [
      ['Ro Kay', 'Other families see a first name and one last initial, like Sam K.'],
      ['Ro Sampleton', 'That shows the last name. Other families see a first name and last initial.'],
      ['Rowan Sampleton', 'That is the whole recorded name. Other families see a first name and last initial.'],
    ]) {
      fireEvent.change(nameBox(), { target: { value: typed } });
      fireEvent.click(screen.getByRole('button', { name: 'Confirm this name' }));
      await waitFor(() => expect(nameOutcome())
        .toBe(`▲ The name other families see for Rowan Sampleton was not saved. ${why}`));
      expect(nameBox().value).toBe(typed);
    }
    expect(sends()).toHaveLength(0);
  });

  test('a lost answer is said to be not known', async () => {
    await open(() => jsonResponse({}, false, 500));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm this name' }));
    await waitFor(() => expect(nameOutcome()).toContain('not known'));
  });

  test('saved, but the record cannot be read again: says so, and claims nothing the last read does not show', async () => {
    let listDown = false;
    await open(() => { listDown = true; return jsonResponse({ ok: true, confirmed_at: AT }); }, () => listDown);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm this name' }));
    await waitFor(() => expect(nameOutcome()).toContain('was saved, but the record could not be read again'));
    expect(nameOutcome()).not.toContain('now see');
    expect(nameState()).toContain('Not confirmed');
  });

  // Fix order 8100807850, item 3: overlapping saves.
  test('a confirm answer that lands after a correction cleared it brings nothing back', async () => {
    let answerConfirm: (response: Response) => void = () => {};
    await open(() => new Promise<Response>((resolve) => { answerConfirm = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm this name' }));

    // The confirm committed, then the correction cleared it; the correction answers first.
    row = { ...row, full_name: 'Rowan Fixturely' };
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Rowan Fixturely' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Correction' }));
    await screen.findByRole('heading', { name: 'Rowan Fixturely' });

    await act(async () => { answerConfirm(jsonResponse({ ok: true, confirmed_at: AT })); });
    await waitFor(() => expect(nameOutcome()).toBe('The record for Rowan Sampleton has changed since that name was saved.'));
    expect(nameState()).toContain('Not confirmed');
    expect(document.body.textContent).not.toContain('now see');
  });

  test('another member of staff confirmed a different name meanwhile: the newest read shows, with its own date', async () => {
    await open(() => {
      row = { ...row, name_for_families: 'Ro S.', name_for_families_confirmed_at: '2026-11-02T15:00:00.000Z' };
      return jsonResponse({ ok: true, confirmed_at: AT });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm this name' }));
    await waitFor(() => expect(nameOutcome()).toContain('has changed since that name was saved'));
    expect(nameState()).toContain('Confirmed Nov 2, 2026. Other families see "Ro S."');
    expect(document.body.textContent).not.toContain('now see');
  });

  test('the same name confirmed again by someone else: their date, and not "now see" for this save', async () => {
    await open(() => {
      row = { ...row, name_for_families: 'Rowan S.', name_for_families_confirmed_at: '2026-12-27T15:00:00.000Z' };
      return jsonResponse({ ok: true, confirmed_at: AT });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm this name' }));
    await waitFor(() => expect(nameOutcome()).toContain('has changed since that name was saved'));
    expect(nameState()).toContain('Confirmed Dec 27, 2026');
  });

  // Overlapping saves and a failed refresh together: the correction cleared the
  // name on the server, and only its own re-read, which fails, could have said so.
  test.each([
    ['the older read lands last', [1, 0]],
    ['the older read lands first', [0, 1]],
  ] as const)("the correction's re-read fails, %s: nothing says \"now see\", and the page says it is out of date", async (_order, order) => {
    const held: Array<(response: Response) => void> = [];
    let hold = false;
    await open(() => {
      row = { ...row, name_for_families: 'Rowan S.', name_for_families_confirmed_at: AT };
      return jsonResponse({ ok: true, confirmed_at: AT });
    });
    const base = global.fetch;
    global.fetch = ((url: string, init?: RequestInit) => (hold && String(url).includes('/athletes/list')
      ? new Promise<Response>((resolve) => { held.push(resolve); })
      : base(url, init))) as typeof fetch;

    hold = true;
    fireEvent.click(screen.getByRole('button', { name: 'Confirm this name' }));
    await waitFor(() => expect(held).toHaveLength(1));
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Rowan Fixturely' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Correction' }));
    await waitFor(() => expect(held).toHaveLength(2));

    const answers = [jsonResponse({ items: [row] }), jsonResponse({}, false, 500)];
    for (const read of order) await act(async () => { held[read](answers[read]); });

    await waitFor(() => expect(nameOutcome()).toContain('was saved, but the record could not be read again'));
    expect(document.body.textContent).not.toContain('now see');
    expect(screen.getByText(/The athlete list could not be read again/)).toBeTruthy();
  });

  test('a read that started before the newest one and lands after it is not taken', async () => {
    const held: Array<(response: Response) => void> = [];
    let hold = false;
    await open(() => {
      row = { ...row, name_for_families: 'Rowan S.', name_for_families_confirmed_at: AT };
      return jsonResponse({ ok: true, confirmed_at: AT });
    });
    const base = global.fetch;
    global.fetch = ((url: string, init?: RequestInit) => (hold && String(url).includes('/athletes/list')
      ? new Promise<Response>((resolve) => { held.push(resolve); })
      : base(url, init))) as typeof fetch;

    // The confirm's re-read (sees the name) is held; the correction's, later, is taken first.
    hold = true;
    fireEvent.click(screen.getByRole('button', { name: 'Confirm this name' }));
    await waitFor(() => expect(held).toHaveLength(1));
    const older = { ...row };
    row = { ...row, full_name: 'Rowan Fixturely', name_for_families: null, name_for_families_confirmed_at: null };
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Rowan Fixturely' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Correction' }));
    await waitFor(() => expect(held).toHaveLength(2));
    await act(async () => { held[1](jsonResponse({ items: [row] })); });
    await screen.findByRole('heading', { name: 'Rowan Fixturely' });

    await act(async () => { held[0](jsonResponse({ items: [older] })); });
    expect(screen.getByRole('heading', { name: 'Rowan Fixturely' })).toBeTruthy();
    expect(nameState()).toContain('Not confirmed');
    expect(document.body.textContent).not.toContain('now see');
  });
});
