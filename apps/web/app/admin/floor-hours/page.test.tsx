/**
 * @jest-environment jsdom
 */

/**
 * The correction desk for the floor-hours ledger.
 *
 * GET and POST /api/pilot/admin/floor-hours have existed since the ledger
 * shipped and nothing called either. That mattered more than a usual missing
 * door: the numbers this corrects are already PUBLISHED — hours accumulate
 * from live application code, and /api/pilot/floor-hours/public exposes the
 * organization totals on an unauthenticated endpoint. An operator who spotted
 * a wrong figure there had nowhere to go.
 *
 * These cases are about the ways a correction desk lies. It can net a
 * recorded figure and a correction into one number, which is how a gym's
 * record stops being auditable. It can compute the effective minutes itself
 * and drift from the view the public page publishes. It can hide half of
 * somebody's sessions behind a silent cap. Or it can report a correction that
 * was refused.
 */

import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import AdminFloorHoursPage from './page';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => children,
}));

const originalFetch = global.fetch;

function totalsRow(overrides: Record<string, unknown> = {}) {
  return {
    person_account_id: 'coach-1',
    athlete_id: null,
    activity_domain: 'boxing',
    period_year: 2026,
    period_quarter: 3,
    hours: '5.5',
    recorded_minutes: '360',
    adjustment_minutes: '-30',
    sessions_recorded: '6',
    first_recorded: '2026-07-01',
    last_recorded: '2026-08-01',
    ...overrides,
  };
}

function activityRow(overrides: Record<string, unknown> = {}) {
  return {
    activity_id: 'act-1',
    person_account_id: 'coach-1',
    activity_domain: 'boxing',
    activity_type: 'session',
    occurred_on: '2026-08-01',
    recorded_minutes: 90,
    adjustment_minutes: 0,
    effective_minutes: 90,
    ...overrides,
  };
}

interface Routes {
  totals?: () => { ok: boolean; body: unknown };
  person?: () => { ok: boolean; body: unknown };
  post?: (body: Record<string, unknown>) => { ok: boolean; status?: number; body: unknown };
  /** The directory the name column reads (/api/pilot/admin/staff). */
  staff?: unknown;
}

function installFetch(routes: Routes = {}): jest.Mock {
  const mock = jest.fn(async (url: string, init?: RequestInit) => {
    if (routes.staff !== undefined && String(url).includes('/api/pilot/admin/staff')) {
      return { ok: true, status: 200, json: async () => routes.staff } as Response;
    }
    if (!String(url).includes('/api/pilot/admin/floor-hours')) {
      throw new Error(`Unexpected fetch: ${url}`);
    }
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      const outcome = routes.post?.(body) ?? {
        ok: true,
        body: {
          adjustment: {
            adjustment_id: 'adj-1',
            activity_id: body.activity_id,
            delta_minutes: body.delta_minutes,
            reason: body.reason,
            adjusted_by_account_id: 'admin-1',
            adjusted_by_role: 'organization_admin',
            adjusted_at: '2026-08-28T23:00:00.000Z',
          },
        },
      };
      return {
        ok: outcome.ok,
        status: outcome.status ?? (outcome.ok ? 201 : 400),
        json: async () => outcome.body,
      } as Response;
    }
    if (String(url).includes('person_account_id=')) {
      const outcome = routes.person?.() ?? {
        ok: true,
        body: {
          floor_hours: [totalsRow()],
          activities: { rows: [activityRow()], total: 1, limit: 200 },
          adjustments: [],
        },
      };
      return { ok: outcome.ok, status: outcome.ok ? 200 : 500, json: async () => outcome.body } as Response;
    }
    const outcome = routes.totals?.() ?? {
      ok: true,
      body: { floor_hours: [totalsRow()], activities: null, adjustments: null },
    };
    return { ok: outcome.ok, status: outcome.ok ? 200 : 500, json: async () => outcome.body } as Response;
  });
  global.fetch = mock as never;
  return mock;
}

async function renderPage(routes: Routes = {}): Promise<jest.Mock> {
  const mock = installFetch(routes);
  await act(async () => {
    render(<AdminFloorHoursPage />);
  });
  return mock;
}

async function openSessions(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Open the sessions behind/ }));
  });
}

async function openCorrection(): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Correct the session on/ }));
  });
}

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('an unreadable ledger is never shown as an empty one', () => {
  it('says the read failed rather than "no recorded hours"', async () => {
    await renderPage({ totals: () => ({ ok: false, body: {} }) });

    expect(screen.getByText(/could not be read/)).not.toBeNull();
    expect(screen.queryByText(/No hours are recorded/)).toBeNull();
  });

  it('says the gym is empty only when it actually read an empty ledger', async () => {
    await renderPage({ totals: () => ({ ok: true, body: { floor_hours: [] } }) });

    expect(screen.getByText('No hours are recorded for this gym yet.')).not.toBeNull();
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });
});

describe('recorded and corrected are shown apart, never netted', () => {
  it('shows both figures on the totals row', async () => {
    // THE CASE THIS FILE EXISTS FOR. "5.5 hours" and "360 minutes recorded,
    // 30 corrected away" are different facts about a gym's record, and only
    // one of them survives being collapsed into a single number.
    await renderPage();

    expect(screen.getByText('360 min')).not.toBeNull();
    expect(screen.getByText('-30 min')).not.toBeNull();
    expect(screen.getByText('5.5')).not.toBeNull();
  });

  it('shows a corrected session as recorded, corrected and counted', async () => {
    await renderPage({
      person: () => ({
        ok: true,
        body: {
          floor_hours: [totalsRow()],
          activities: {
            rows: [activityRow({ recorded_minutes: 90, adjustment_minutes: -30, effective_minutes: 60 })],
            total: 1,
            limit: 200,
          },
          adjustments: [],
        },
      }),
    });
    await openSessions();

    const line = await screen.findByText(/90 min recorded/);
    expect(document.body.textContent).toContain('First recorded Jul 1, 2026.'); // the day that was stored, not the day before
    expect(line.textContent).toContain('-30 corrected');
    expect(line.textContent).toContain('60 min counted');
  });
});

describe('the cap is stated', () => {
  it('says how many sessions are shown of the total, and offers the older ones', async () => {
    // Silently showing the newest 200 of 400 would hide the older half, which
    // is exactly where a stale mistake sits. CAPS-2: it can be reached.
    await renderPage({
      person: () => ({
        ok: true,
        body: {
          floor_hours: [totalsRow()],
          activities: {
            rows: [activityRow()],
            total: 400,
            limit: 200,
            next: { occurred_on: '2026-08-01', activity_id: 'act-1' },
          },
          adjustments: [],
        },
      }),
    });
    await openSessions();

    const notice = await screen.findByText(/Showing 1 of 400 sessions/);
    expect(notice.textContent).not.toContain('cannot be corrected from this screen');
    expect(screen.getByRole('button', { name: 'Show older' })).not.toBeNull();
  });

  it('says nothing about a cap when everything is listed', async () => {
    await renderPage();
    await openSessions();

    await screen.findByText(/90 min recorded/);
    expect(screen.queryByText(/Showing \d+ of/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  });
});

describe('filing a correction', () => {
  it('refuses a zero delta before sending anything', async () => {
    const mock = await renderPage();
    await openSessions();
    await openCorrection();

    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), {
      target: { value: 'Timer was left running after the session' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });

    expect(screen.getByText(/not zero/)).not.toBeNull();
    expect(mock.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'POST')).toHaveLength(0);
  });

  it('refuses a reason under ten characters, and says why that rule exists', async () => {
    // pilot_activity_adj_reason enforces it too. Both refusals exist: the
    // server's arrives after a round trip, this one while the operator is
    // still looking at the box.
    const mock = await renderPage();
    await openSessions();
    await openCorrection();

    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-30' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), { target: { value: 'typo' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });

    expect(screen.getByText(/cannot be told apart from tampering/)).not.toBeNull();
    expect(mock.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'POST')).toHaveLength(0);
  });

  it('sends the activity id, the delta and the reason', async () => {
    const mock = await renderPage();
    await openSessions();
    await openCorrection();

    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-30' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), {
      target: { value: 'Timer was left running after the session' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });

    const posted = mock.mock.calls.find(([, init]) => (init as RequestInit)?.method === 'POST');
    expect(JSON.parse(String((posted?.[1] as RequestInit).body))).toEqual({
      activity_id: 'act-1',
      // The person the session was listed under (WRONGREC-1 PR b, 9A-F1).
      person_account_id: 'coach-1',
      delta_minutes: -30,
      reason: 'Timer was left running after the session',
    });
  });

  it('says the original entry is unchanged', async () => {
    // The ledger is append-only. An operator who thought this edited the
    // session would file a second correction to "undo" the first.
    await renderPage();
    await openSessions();
    await openCorrection();

    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-30' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), {
      target: { value: 'Timer was left running after the session' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });

    const notice = await screen.findByRole('status');
    expect(notice.textContent).toContain('The original entry is unchanged');
  });

  it('re-reads instead of doing the arithmetic itself', async () => {
    // The effective minutes are computed by the view from the recorded row
    // plus every adjustment. A screen that added the delta locally would be a
    // second definition of the figure the public clock publishes.
    const mock = await renderPage();
    await openSessions();
    await openCorrection();

    const before = mock.mock.calls.filter(([, init]) => (init as RequestInit)?.method !== 'POST').length;

    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-30' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), {
      target: { value: 'Timer was left running after the session' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });

    await waitFor(() => {
      const after = mock.mock.calls.filter(([, init]) => (init as RequestInit)?.method !== 'POST').length;
      // Both the person's sessions and the totals are re-read.
      expect(after).toBeGreaterThanOrEqual(before + 2);
    });
  });

  it('shows the corrections already filed against a session', async () => {
    // Filing a second correction for a mistake a colleague fixed an hour ago
    // is the obvious way an append-only ledger goes wrong.
    await renderPage({
      person: () => ({
        ok: true,
        body: {
          floor_hours: [totalsRow()],
          activities: { rows: [activityRow()], total: 1, limit: 200 },
          adjustments: [{
            adjustment_id: 'adj-0',
            activity_id: 'act-1',
            delta_minutes: -15,
            reason: 'Session ended early, timer kept running',
            adjusted_by_account_id: 'admin-2',
            adjusted_by_role: 'organization_admin',
            adjusted_at: '2026-08-27T10:00:00.000Z',
          }],
        },
      }),
    });
    await openSessions();
    await openCorrection();

    expect(await screen.findByText(/Session ended early, timer kept running/)).not.toBeNull();
    // Who filed it is named, never by account id (UXB-12); this fixture has no name source.
    expect(screen.getByText(/Person \(name not loaded\) \(organization_admin\)/)).not.toBeNull();
    expect(screen.queryByText(/admin-2/)).toBeNull();
  });
});

describe('a correction that did not happen', () => {
  it('surfaces the refusal and claims nothing', async () => {
    await renderPage({
      post: () => ({ ok: false, status: 400, body: { error: 'ACTIVITY_ADJUSTMENT_REASON_TOO_SHORT' } }),
    });
    await openSessions();
    await openCorrection();

    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-30' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), {
      target: { value: 'Timer was left running after the session' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });

    expect(await screen.findByText('ACTIVITY_ADJUSTMENT_REASON_TOO_SHORT')).not.toBeNull();
    expect(screen.queryByText(/Correction recorded/)).toBeNull();
  });

  it('says it is not known when the reply never arrived, and keeps what was typed', async () => {
    await renderPage({
      post: () => {
        throw new Error('offline');
      },
    });
    await openSessions();
    await openCorrection();

    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-30' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), {
      target: { value: 'Timer was left running after the session' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });

    expect(await screen.findByText(/It is not known whether the correction was recorded/)).not.toBeNull();
    expect(screen.queryByText(/nothing was recorded/)).toBeNull();
    expect((screen.getByLabelText('Minutes to add or subtract') as HTMLInputElement).value).toBe('-30');
  });
});

describe('LN2: an adult is named, never addressed', () => {
  async function renderWithStaff(members: unknown[]): Promise<void> {
    await renderPage({ staff: { ok: true, members } });
    await waitFor(() => expect(screen.queryByText(/name not loaded/)).toBeNull());
  }

  it('prints the name the gym typed in the totals row', async () => {
    await renderWithStaff([
      { account_id: 'coach-1', login_email: 'c.rivera@example.org', staff_display_name: 'Sam Rivera', role: 'coach', membership_active: true },
    ]);

    expect(screen.getByText('Sam Rivera')).not.toBeNull();
    expect(document.body.textContent ?? '').not.toContain('@example.org');
  });

  it('names a coach with no typed name from the login, and a role-word login as the gym office', async () => {
    await renderWithStaff([
      { account_id: 'coach-1', login_email: 'info@example.org', role: 'coach', membership_active: true },
    ]);

    expect(screen.getByText('Gym office')).not.toBeNull();
    expect(document.body.textContent ?? '').not.toContain('info@');
  });

  it('numbers two adults who read the same, and leaves an athlete out of that numbering', async () => {
    await renderPage({
      staff: {
        ok: true,
        members: [
          { account_id: 'coach-1', login_email: 'sam@example.org', role: 'coach', membership_active: true },
          { account_id: 'coach-2', login_email: 'sam@other.example.org', role: 'coach', membership_active: true },
          { account_id: 'ath-login', login_email: 'sam@kids.example.org', role: 'athlete', membership_active: true },
        ],
      },
      totals: () => ({
        ok: true,
        body: { floor_hours: [totalsRow(), totalsRow({ person_account_id: 'coach-2' })], activities: null, adjustments: null },
      }),
    });
    await waitFor(() => expect(screen.queryByText(/name not loaded/)).toBeNull());

    expect(screen.getByText('Sam (1 of 2)')).not.toBeNull();
    expect(screen.getByText('Sam (2 of 2)')).not.toBeNull();
    expect(document.body.textContent ?? '').not.toContain('@');
  });
});

// WRONGREC-1 (9A-F1 = 14F-F1): a read for one person never shows, and is
// never corrected, under another's name, and a correction names its person.
describe('WRONGREC-1 PR b one person\'s sessions never stand under another', () => {
  type Answer = { ok: boolean; body: unknown };
  function personBody(personId: string, activityId: string) {
    return {
      floor_hours: [totalsRow({ person_account_id: personId })],
      activities: { rows: [activityRow({ activity_id: activityId, person_account_id: personId })], total: 1, limit: 200 },
      adjustments: [],
    };
  }

  function installTwoPeople(options: { holdFirst?: boolean; holdPost?: boolean } = {}) {
    let releaseFirst: (answer: Answer) => void = () => undefined;
    const firstHeld = new Promise<Answer>((resolve) => { releaseFirst = resolve; });
    let releasePost: (answer: Answer) => void = () => undefined;
    const postHeld = new Promise<Answer>((resolve) => { releasePost = resolve; });
    const posts: Array<Record<string, unknown>> = [];
    const respond = (answer: Answer) =>
      ({ ok: answer.ok, status: answer.ok ? 200 : 500, json: async () => answer.body }) as Response;
    const mock = jest.fn(async (url: string, init?: RequestInit) => {
      const text = String(url);
      if (!text.includes('/api/pilot/admin/floor-hours')) throw new Error(`Unexpected fetch: ${url}`);
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        posts.push(body);
        const answer: Answer = {
          ok: true,
          body: { adjustment: { adjustment_id: 'adj-1', activity_id: body.activity_id, delta_minutes: body.delta_minutes } },
        };
        return respond(options.holdPost ? await postHeld : answer);
      }
      if (text.includes('person_account_id=coach-1')) {
        return respond(options.holdFirst ? await firstHeld : { ok: true, body: personBody('coach-1', 'act-a') });
      }
      if (text.includes('person_account_id=coach-2')) return respond({ ok: true, body: personBody('coach-2', 'act-b') });
      return respond({
        ok: true,
        body: { floor_hours: [totalsRow(), totalsRow({ person_account_id: 'coach-2' })], activities: null, adjustments: null },
      });
    });
    global.fetch = mock as never;
    return { posts, releaseFirst, releasePost };
  }

  const openButtons = () => screen.getAllByRole('button', { name: /Open the sessions behind/ }) as HTMLButtonElement[];

  it('WRONGREC-1 PR b a late read for the person before never shows under the one open now, and a correction names its person', async () => {
    const fetchPlan = installTwoPeople({ holdFirst: true });
    await act(async () => {
      render(<AdminFloorHoursPage />);
    });
    await act(async () => {
      fireEvent.click(openButtons()[0]); // coach-1: the read is held
    });
    await act(async () => {
      fireEvent.click(openButtons()[1]); // coach-2 answers at once
    });
    await screen.findByRole('button', { name: /Correct the session on/ });
    await act(async () => {
      fetchPlan.releaseFirst({ ok: true, body: personBody('coach-1', 'act-a') });
    });

    // Only coach-2's one session is listed, and a correction goes on it.
    expect(screen.getAllByRole('button', { name: /Correct the session on/ })).toHaveLength(1);
    await openCorrection();
    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-30' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), {
      target: { value: 'Recorded twice at the door terminal.' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });
    expect(fetchPlan.posts).toHaveLength(1);
    expect(fetchPlan.posts[0]).toMatchObject({ activity_id: 'act-b', person_account_id: 'coach-2' });
  });

  it('WRONGREC-1 PR b a late failed read for the person before is not shown under the one open now', async () => {
    const fetchPlan = installTwoPeople({ holdFirst: true });
    await act(async () => {
      render(<AdminFloorHoursPage />);
    });
    await act(async () => {
      fireEvent.click(openButtons()[0]);
    });
    await act(async () => {
      fireEvent.click(openButtons()[1]);
    });
    await screen.findByRole('button', { name: /Correct the session on/ });
    await act(async () => {
      fetchPlan.releaseFirst({ ok: false, body: {} });
    });

    expect(screen.queryByText(/Those sessions could not be read/)).toBeNull();
    expect(screen.getAllByRole('button', { name: /Correct the session on/ })).toHaveLength(1);
  });

  it('WRONGREC-1 PR b a correction names the person the screen has open, so the server can refuse a session that is not theirs', async () => {
    // Whatever the list holds, the person sent is the one named in the
    // heading: a row that came back carrying someone else is refused by the
    // server rather than corrected on them.
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const text = String(url);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>);
        return { ok: false, status: 409, json: async () => ({ error: 'That session is not on the record of the person you have open, so the correction was not recorded.' }) } as Response;
      }
      if (text.includes('person_account_id=coach-2')) {
        return { ok: true, status: 200, json: async () => personBody('coach-1', 'act-a') } as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ floor_hours: [totalsRow(), totalsRow({ person_account_id: 'coach-2' })], activities: null, adjustments: null }),
      } as Response;
    }) as never;
    await act(async () => {
      render(<AdminFloorHoursPage />);
    });
    await act(async () => {
      fireEvent.click(openButtons()[1]);
    });
    await openCorrection();
    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-30' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), {
      target: { value: 'Recorded twice at the door terminal.' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });

    expect(posts[0]).toMatchObject({ activity_id: 'act-a', person_account_id: 'coach-2' });
    expect(screen.getByText(/not on the record of the person you have open/)).not.toBeNull();
    expect(screen.queryByText(/Correction recorded/)).toBeNull();
  });

  it('WRONGREC-1 PR b another session cannot be opened while a correction is out, so the list never sticks on loading', async () => {
    let releasePost: (response: Response) => void = () => undefined;
    const postHeld = new Promise<Response>((resolve) => { releasePost = resolve; });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
      if (init?.method === 'POST') return postHeld;
      if (String(url).includes('person_account_id=coach-1')) {
        return ok({
          floor_hours: [totalsRow()],
          activities: {
            rows: [
              activityRow({ activity_id: 'act-a', occurred_on: '2026-08-01' }),
              activityRow({ activity_id: 'act-a2', occurred_on: '2026-08-02' }),
            ],
            total: 2,
            limit: 200,
          },
          adjustments: [],
        });
      }
      return ok({ floor_hours: [totalsRow()], activities: null, adjustments: null });
    }) as never;
    await act(async () => {
      render(<AdminFloorHoursPage />);
    });
    await act(async () => {
      fireEvent.click(openButtons()[0]);
    });
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /Correct the session on/ })[0]);
    });
    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-30' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), {
      target: { value: 'Recorded twice at the door terminal.' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });
    // The other session's button is there, and held.
    const others = screen.getAllByRole('button', { name: /Correct the session on/ }) as HTMLButtonElement[];
    expect(others).toHaveLength(1);
    expect(others[0].disabled).toBe(true);
    await act(async () => {
      fireEvent.click(others[0]);
    });
    await act(async () => {
      releasePost({ ok: true, status: 201, json: async () => ({ adjustment: { adjustment_id: 'adj-1', activity_id: 'act-a', delta_minutes: -30 } }) } as Response);
    });
    expect(screen.queryByText('Loading sessions...')).toBeNull();
    expect(screen.getByText(/Correction recorded/)).not.toBeNull();
  });

  it('WRONGREC-1 PR b another person cannot be opened while a correction is out', async () => {
    const fetchPlan = installTwoPeople({ holdPost: true });
    await act(async () => {
      render(<AdminFloorHoursPage />);
    });
    await act(async () => {
      fireEvent.click(openButtons()[0]);
    });
    await openCorrection();
    fireEvent.change(screen.getByLabelText('Minutes to add or subtract'), { target: { value: '-30' } });
    fireEvent.change(screen.getByLabelText('Why this correction is being made'), {
      target: { value: 'Recorded twice at the door terminal.' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'File the correction' }));
    });
    expect(fetchPlan.posts[0]).toMatchObject({ activity_id: 'act-a', person_account_id: 'coach-1' });
    expect(openButtons().every((button) => button.disabled)).toBe(true);

    await act(async () => {
      fetchPlan.releasePost({ ok: true, body: { adjustment: { adjustment_id: 'adj-1', activity_id: 'act-a', delta_minutes: -30 } } });
    });
    await waitFor(() => expect(openButtons().every((button) => !button.disabled)).toBe(true));
  });
});
