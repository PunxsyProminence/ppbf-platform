/**
 * @jest-environment jsdom
 */

/*
 * The coach screen over sparring exposure. The route owns authorization and
 * validation (route.test.ts); what this page must hold:
 *
 *   1. It posts what the coach entered, in the route's field names, and never
 *      an organization, supervising account, device field or segment number.
 *   2. It shows only stored values and the route's raw counts: no score,
 *      percentage, limit or clearance language.
 *   3. A failed read is never rendered as "no sparring".
 *   4. A refused save shows the route's own reason and is not reported as saved.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import CoachSparringExposurePage, { CONTACT_STAGES } from './page';
import { ATHLETE_SAFETY_PAGE, takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';
import { gymDayIso } from '@/src/lib/gymTime';
import { NOT_SURE } from '@/src/lib/serverRefusalWords';
// The shared ladder (vocabularies.ts imports nothing server-side, so jsdom can load it).
import { VOCABULARIES } from '@/src/server/pilot/contentImport/vocabularies';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

const NO_CAP = { cap_state: 'none', cap: null, hard_open_days_in_7: 0, through_day: '2026-10-03' };
const CAP = { highest_allowed_stage: 'controlled_sparring', max_hard_open_sessions_per_7_days: 1, set_by_name: 'Coach J' };

const ROSTER = [
  { athlete_id: 'ath-1', full_name: 'Rosa Delgado' },
  { athlete_id: 'ath-2', full_name: 'Marcus Webb' },
];
/** The gym list the two limits sections cut to their own routes' athletes (lane AS-5). */
const GYM = [...ROSTER, { athlete_id: 'ath-3', full_name: 'Lee Okafor' }];

function entry(overrides: Record<string, unknown> = {}) {
  return {
    exposure_id: 'e1',
    sparring_day: '2026-10-02',
    segment_number: 1,
    sparring_type: 'technical',
    time_under_impact_sec: 75,
    round_equivalent: '2.00',
    headgear_worn: true,
    glove_oz: 16,
    coach_observed_intensity: 'light',
    coach_observed_head_contact: 'incidental',
    athlete_presentation: 'normal',
    coach_note: 'Kept hands up.',
    stopped_early: false,
    stop_reason: null,
    ...overrides,
  };
}

/** The gym day `days` before today. */
function daysBefore(days: number) {
  return new Date(Date.parse(`${gymDayIso()}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

/** A sent body as the list returns it once saved: trimmed text, the route's defaults, numeric(4,2) as text. */
function listedRow(body: Record<string, unknown>, exposureId: string) {
  const filled = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
  return entry({
    exposure_id: exposureId, sparring_day: body.session_date, sparring_type: body.sparring_type,
    contact_stage: body.contact_stage ?? null, time_under_impact_sec: body.time_under_impact_sec,
    round_equivalent: typeof body.round_equivalent === 'number' ? body.round_equivalent.toFixed(2) : null,
    partner_athlete_id: body.partner_athlete_id ?? null, headgear_worn: body.headgear_worn ?? null,
    mouthpiece_worn: body.mouthpiece_worn ?? 'unknown', glove_oz: body.glove_oz ?? null,
    coach_observed_intensity: body.coach_observed_intensity, coach_observed_head_contact: body.coach_observed_head_contact,
    athlete_presentation: body.athlete_presentation, coach_note: filled(body.coach_note) ?? '',
    stopped_early: body.stopped_early === true, stop_rule_id: body.stop_rule_id ?? null, stop_reason: filled(body.stop_reason),
  });
}

interface Stubs {
  rosterOk?: boolean;
  recentOk?: boolean;
  entries?: unknown[];
  truncated?: boolean;
  postStatus?: number;
  postError?: string;
  /** cap_check on the GET; 'omit' leaves the key out. */
  capCheck?: unknown;
  /** cap_check on the POST reply; 'omit' leaves the key out. */
  postCheck?: unknown;
  /** medical_restriction_note on the POST reply (lane P22b); absent when unset. */
  postNote?: unknown;
  /** app_notes on the POST reply (P14, BB2-13); default none and none unchecked, 'omit' leaves the key out. */
  postNotes?: unknown;
  /** The 201's body cannot be read as JSON (BB2-13). */
  postBodyFails?: boolean;
  /** GET athletes/list, read by the two limits sections (lane AS-5). */
  gymOk?: boolean;
  /** accessible_athletes answers of the cap and limits routes; default: the whole gym. */
  capsIds?: string[];
  limitsIds?: string[];
  /** The cap route's accessible_athletes post fails. */
  capsPostFails?: boolean;
  /** GET medical-restrictions (lane AS-5, AS5-3b): the rows, or a failed read. */
  restrictions?: unknown[] | 'fail';
  /** GET athlete-minor-limits fails (AS5-3b status block and the panel alike). */
  minorFails?: boolean;
  /** since_day on the GET counts back from the gym's today by the days asked, as the route does; default a fixed day. */
  sinceFromToday?: boolean;
  /** GET sparring-incidents (BB2-7): the rows; default none. */
  incidents?: unknown[];
  /** PATCH sparring-exposure (SPAR-3, a void): its status and error; default 200. */
  patchStatus?: number;
  patchError?: string;
  /** The PATCH answers only once this settles (SPAR-3, the lock while a void is out). */
  patchGate?: Promise<void>;
  /** The PATCH never answers: the network failed (SPAR-3). */
  patchThrows?: boolean;
  /** The entry on the POST reply; default {} (SPAR-3, a replayed voided segment). */
  postEntry?: unknown;
}

/** Voids sent (SPAR-3). */
let patches: Array<Record<string, unknown>> = [];

let posts: Array<Record<string, unknown>>;
let gets: string[];
/** accessible_athletes posts and the panels' own reads, by route. */
let limitPosts: Array<{ route: string; body: Record<string, unknown> }>;
let panelGets: string[];
/** Cap saves from the Sparring Caps section's panel. */
let capSavePosts: Array<Record<string, unknown>>;
let restrictionGets: string[];
/** The hard-incidents panel's reads and writes (BB2-7). */
let incidentCalls: Array<{ url: string; body?: Record<string, unknown> }>;

function installFetch(stubs: Stubs = {}) {
  posts = [];
  patches = [];
  gets = [];
  limitPosts = [];
  panelGets = [];
  capSavePosts = [];
  restrictionGets = [];
  incidentCalls = [];
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/pilot/coach/athletes')) {
      return { ok: stubs.rosterOk ?? true, status: 200, json: async () => ({ items: ROSTER }) } as Response;
    }
    if (url.includes('/api/pilot/coach/sparring-exposure')) {
      if (init?.method === 'PATCH') {
        patches.push(JSON.parse(String(init.body)));
        if (stubs.patchThrows) throw new TypeError('network');
        if (stubs.patchGate) await stubs.patchGate;
        const status = stubs.patchStatus ?? 200;
        return { ok: status < 300, status, json: async () => (status < 300 ? { entry: {} } : { error: stubs.patchError }) } as Response;
      }
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        const status = stubs.postStatus ?? 201;
        return {
          ok: status < 300,
          status,
          json: async () => (stubs.postBodyFails ? JSON.parse('{') : status < 300
            ? {
                entry: stubs.postEntry ?? {},
                ...(stubs.postCheck === 'omit' ? {} : { cap_check: stubs.postCheck ?? NO_CAP }),
                ...(stubs.postNote === undefined ? {} : { medical_restriction_note: stubs.postNote }),
                ...(stubs.postNotes === 'omit' ? {} : { app_notes: stubs.postNotes === undefined ? { notes: [], unchecked: [] } : stubs.postNotes }),
              }
            : { error: stubs.postError }),
        } as Response;
      }
      gets.push(url);
      return {
        ok: stubs.recentOk ?? true,
        status: stubs.recentOk === false ? 500 : 200,
        json: async () => ({
          window_days: 28,
          since_day: stubs.sinceFromToday
            ? daysBefore(Number(new URL(url, 'http://localhost').searchParams.get('days')) - 1) : '2026-09-06',
          entries: stubs.entries ?? [entry()],
          entries_truncated: stubs.truncated ?? false,
          counts: {
            total_segments: 3,
            total_time_under_impact_sec: 185,
            segments_by_type: { hard: 1, play: 0, technical: 2, game: 0, conditioned: 0 },
          },
          stop_rules: [{ universal_rule_id: 'ust_bleeding', ordinal: 1, condition_text: 'Bleeding', rule_kind: 'safety' }],
          ...(stubs.capCheck === 'omit' ? {} : { cap_check: stubs.capCheck ?? NO_CAP }),
        }),
      } as Response;
    }
    if (url.includes('/api/pilot/coach/sparring-incidents')) {
      incidentCalls.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
      if (init?.method === 'POST') return { ok: true, status: 201, json: async () => ({ ok: true }) } as Response;
      return { ok: true, status: 200, json: async () => ({ ok: true, today: '2026-10-03', incidents: stubs.incidents ?? [] }) } as Response;
    }
    if (url.includes('/api/pilot/coach/medical-restrictions')) {
      restrictionGets.push(url);
      if (stubs.restrictions === 'fail') return { ok: false, status: 500, json: async () => ({}) } as Response;
      return { ok: true, status: 200, json: async () => ({ restrictions: stubs.restrictions ?? [] }) } as Response;
    }
    if (url.includes('/api/pilot/athletes/list')) {
      return { ok: stubs.gymOk ?? true, status: stubs.gymOk === false ? 500 : 200, json: async () => ({ items: GYM }) } as Response;
    }
    const route = url.includes('/api/pilot/coach/athlete-contact-caps') ? 'caps'
      : url.includes('/api/pilot/coach/athlete-minor-limits') ? 'limits' : null;
    if (route && init?.method === 'POST' && JSON.parse(String(init.body)).action !== 'accessible_athletes') {
      capSavePosts.push(JSON.parse(String(init.body)));
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    }
    if (route && init?.method === 'POST') {
      limitPosts.push({ route, body: JSON.parse(String(init.body)) });
      if (route === 'caps' && stubs.capsPostFails) return { ok: false, status: 500, json: async () => ({}) } as Response;
      const ids = (route === 'caps' ? stubs.capsIds : stubs.limitsIds) ?? GYM.map((a) => a.athlete_id);
      return { ok: true, status: 200, json: async () => ({ athlete_ids: ids }) } as Response;
    }
    if (route) {
      panelGets.push(url);
      if (route === 'limits' && stubs.minorFails) return { ok: false, status: 500, json: async () => ({}) } as Response;
      // After a cap save, the cap route answers with the cap just set.
      const savedCap = capSavePosts.length > 0
        ? {
            cap_id: 'cap-new', set_at: '2026-11-23T08:00:00Z', set_by_name: 'Coach J', note: '',
            highest_allowed_stage: 'none', max_hard_open_sessions_per_7_days: null,
          }
        : null;
      const body = route === 'caps'
        ? { ok: true, cap: savedCap, history: savedCap ? [savedCap] : [] }
        : {
            ok: true,
            // Rosa is a minor, Marcus an adult: a re-pick must never keep one's label under the other.
            athlete_is_minor: !url.includes('athlete_id=ath-2'),
            limits: { heat_exposure_minutes_per_session: null, weight_cut_max_percent_body_weight: null, supervision: null },
            history: [],
          };
      return { ok: true, status: 200, json: async () => body } as Response;
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
}

async function renderAndPick(stubs: Stubs = {}) {
  installFetch(stubs);
  await act(async () => {
    render(<CoachSparringExposurePage />);
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
  });
}

function choose(labelText: string, value: string) {
  fireEvent.change(screen.getByLabelText(labelText), { target: { value } });
}

function fillRequired() {
  choose('Type of sparring', 'hard');
  fireEvent.change(screen.getByLabelText('Minutes'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('Seconds'), { target: { value: '5' } });
  choose('Intensity you saw', 'firm');
  choose('Head contact you saw', 'regular');
  choose('After sparring, the athlete looked', 'slowed');
}

describe('coach sparring record screen', () => {
  test('reads the chosen athlete through the route and shows raw counts and entries', async () => {
    await renderAndPick();
    expect(gets).toEqual([expect.stringContaining('/api/pilot/coach/sparring-exposure?athlete_id=ath-1&days=28')]);
    expect(screen.getByTestId('spar-counts').textContent).toContain('3 segments, 3:05 in live exchanges.');
    expect(screen.getByTestId('spar-counts').textContent).toContain('Technical: 2, Hard: 1');
    expect(screen.getByText(/segment 1 · Technical · 1:15 · 2 rounds/)).toBeTruthy();
    expect(screen.getByText('Kept hands up.')).toBeTruthy();
  });

  test('never shows score, percentage, limit or clearance language', async () => {
    await renderAndPick({ entries: [entry(), entry({ exposure_id: 'e2', stopped_early: true, stop_reason: 'Nose bleed' })] });
    // The data region only: the header's own "does not score it, set a limit,
    // or clear anyone" is the disclaimer, not a figure.
    const text = screen.getByText('Recent sparring').closest('section')?.textContent ?? '';
    expect(text).toContain('3 segments');
    expect(text).not.toMatch(/%|score|risk|recommended|clear|limit|safe to/i);
    expect(screen.getByText('Stopped early: Nose bleed')).toBeTruthy();
  });

  test('a failed read says it failed, not that there was no sparring', async () => {
    await renderAndPick({ recentOk: false });
    expect(screen.getByRole('alert').textContent).toContain('This does not mean there was none.');
    expect(screen.queryByText('No sparring recorded in this window.')).toBeNull();
  });

  test('switching athlete never leaves the previous athlete\'s entries on screen', async () => {
    await renderAndPick();
    expect(screen.getByText('Kept hands up.')).toBeTruthy();
    // Marcus's read is still in flight: until it lands, the screen must show
    // loading, not Rosa's record under Marcus's name.
    global.fetch = jest.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    expect(screen.queryByText('Kept hands up.')).toBeNull();
    expect(within(screen.getByText('Recent sparring').closest('section')!).getByText('Loading...')).toBeTruthy();
  });

  test('switching athlete clears what was observed, keeping only the day and gear', async () => {
    await renderAndPick();
    fillRequired();
    choose('Headgear (optional)', 'yes');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    expect((screen.getByLabelText('After sparring, the athlete looked') as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText('Minutes') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Headgear (optional)') as HTMLSelectElement).value).toBe('yes');
    expect((screen.getByRole('button', { name: 'Save segment' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('time over 30:00 or with seconds over 59 cannot be saved and says why', async () => {
    await renderAndPick();
    fillRequired();
    const save = screen.getByRole('button', { name: 'Save segment' }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText('Minutes'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Seconds'), { target: { value: '30' } });
    expect(save.disabled).toBe(true);
    expect(screen.getByText('Whole minutes and seconds, from 0:01 up to 30:00.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Seconds'), { target: { value: '0' } });
    expect(save.disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Minutes'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('Seconds'), { target: { value: '75' } });
    expect(save.disabled).toBe(true);
  });

  test('the athlete picker is locked while a save is in flight', async () => {
    await renderAndPick();
    fillRequired();
    let release: (value: Response) => void = () => {};
    const previous = global.fetch;
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => (init?.method === 'POST'
      ? new Promise<Response>((resolve) => { release = resolve; })
      : (previous as jest.Mock)(input, init))) as unknown as typeof fetch;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect((screen.getByLabelText('Which athlete') as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText('Window') as HTMLSelectElement).disabled).toBe(true);
    // The observation fields too: the reset after the save would discard
    // anything typed for the next segment while this one was in flight.
    expect(screen.getByLabelText('Intensity you saw').matches(':disabled')).toBe(true);
    expect(screen.getByLabelText('Note (optional)').matches(':disabled')).toBe(true);
    await act(async () => {
      release({ ok: true, status: 201, json: async () => ({ entry: {} }) } as Response);
    });
    expect((screen.getByLabelText('Which athlete') as HTMLSelectElement).disabled).toBe(false);
  });

  test('an older read still in flight cannot overwrite the refresh after a save', async () => {
    installFetch();
    const stubbed = global.fetch as jest.Mock;
    // The first entries read hangs until aborted; everything else is the stub.
    let firstRead = true;
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('sparring-exposure?') && firstRead) {
        firstRead = false;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
          // Resolves with a stale, empty list later -- unless it was aborted.
          setTimeout(() => _resolve({
            ok: true, status: 200,
            json: async () => ({ entries: [], entries_truncated: false, stop_rules: [],
              counts: { total_segments: 0, total_time_under_impact_sec: 0, segments_by_type: {} } }),
          } as Response), 0);
        });
      }
      return stubbed(input, init);
    }) as unknown as typeof fetch;

    await act(async () => {
      render(<CoachSparringExposurePage />);
    });
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    // The post-save read (the stub's list) stands; the stale empty one never lands.
    expect(screen.getByText('Kept hands up.')).toBeTruthy();
    expect(screen.queryByText('No sparring recorded in this window.')).toBeNull();
  });

  test('an empty successful read says none in this window', async () => {
    await renderAndPick({ entries: [] });
    expect(screen.getByText('No sparring recorded in this window.')).toBeTruthy();
  });

  test('a truncated list says so', async () => {
    await renderAndPick({ truncated: true });
    expect(screen.getByText('Showing the latest 1 entries.')).toBeTruthy();
  });

  test('changing the window re-reads with that many days', async () => {
    await renderAndPick();
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Window'), { target: { value: '7' } });
    });
    expect(gets[gets.length - 1]).toContain('days=7');
  });

  test('save stays disabled until the required observations are in', async () => {
    await renderAndPick();
    const save = screen.getByRole('button', { name: 'Save segment' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fillRequired();
    expect(save.disabled).toBe(false);
    fireEvent.click(screen.getByLabelText('Stopped early'));
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('What ended it'), { target: { value: 'Unsteady after a cross' } });
    expect(save.disabled).toBe(false);
  });

  test('posts the route\'s field names and nothing the server owns', async () => {
    await renderAndPick();
    fillRequired();
    fireEvent.change(screen.getByLabelText('Rounds (optional)'), { target: { value: '1.5' } });
    choose('Headgear (optional)', 'yes');
    fireEvent.change(screen.getByLabelText('Glove oz (optional)'), { target: { value: '16' } });
    fireEvent.click(screen.getByLabelText('Stopped early'));
    choose('Stop rule (optional)', 'ust_bleeding');
    fireEvent.change(screen.getByLabelText('What ended it'), { target: { value: 'Nose bleed' } });
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Stopped by me.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });

    expect(posts).toHaveLength(1);
    expect(posts[0]).toEqual({
      athlete_id: 'ath-1',
      session_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      sparring_type: 'hard',
      time_under_impact_sec: 65,
      coach_observed_intensity: 'firm',
      coach_observed_head_contact: 'regular',
      athlete_presentation: 'slowed',
      round_equivalent: 1.5,
      headgear_worn: true,
      glove_oz: 16,
      coach_note: 'Stopped by me.',
      stopped_early: true,
      stop_reason: 'Nose bleed',
      stop_rule_id: 'ust_bleeding',
      request_key: expect.any(String),
    });
    expect(screen.getByRole('status').textContent).toBe('Saved.');
    // The list was re-read after the save.
    expect(gets).toHaveLength(2);
  });

  describe('a save that gets no answer reads again before it invites a retry (SAVEFAIL-2 P2)', () => {
    async function dropThenSave(after: 'same' | 'saved' | 'fails', backdate?: string) {
      installFetch();
      const base = global.fetch as jest.Mock;
      let sent: Record<string, unknown> | null = null;
      global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/pilot/coach/sparring-exposure') && init?.method === 'POST') {
          sent = JSON.parse(String(init.body));
          throw new TypeError('Failed to fetch');
        }
        if (sent && url.includes('/api/pilot/coach/sparring-exposure')) {
          if (after === 'fails') throw new TypeError('Failed to fetch');
          if (after === 'saved') {
            const got = (await (await base(input, init)).json()) as { entries: unknown[] };
            const row = listedRow(sent, 'new-1');
            return { ok: true, status: 200, json: async () => ({ ...got, entries: [row, ...got.entries] }) } as Response;
          }
        }
        return base(input, init);
      }) as unknown as typeof fetch;
      await act(async () => {
        render(<CoachSparringExposurePage />);
      });
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
      });
      fillRequired();
      if (backdate) fireEvent.change(screen.getByLabelText('Day'), { target: { value: backdate } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
      });
    }

    test('a day outside the read window cannot prove it did not save: could not check', async () => {
      await dropThenSave('same', '2020-01-01');
      expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved, and the screen could not check\./);
      expect((screen.getByLabelText('Minutes') as HTMLInputElement).value).toBe('1');
    });

    test('the re-read finds nothing new: it did not save, try again, and the form is kept', async () => {
      await dropThenSave('same');
      expect(screen.getByRole('alert').textContent).toMatch(/the sparring segment did not save\. Try again\./);
      expect((screen.getByLabelText('Minutes') as HTMLInputElement).value).toBe('1');
    });

    test('the re-read finds the segment: it saved', async () => {
      await dropThenSave('saved');
      expect(screen.getByRole('status').textContent).toMatch(/the sparring segment saved\./);
      expect((screen.getByLabelText('Minutes') as HTMLInputElement).value).toBe('');
    });

    test('the re-read fails too: could not check, and the form is kept', async () => {
      await dropThenSave('fails');
      expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved, and the screen could not check\./);
      expect((screen.getByLabelText('Minutes') as HTMLInputElement).value).toBe('1');
    });
  });

  test('a refused save shows the route\'s reason and is not reported as saved', async () => {
    await renderAndPick({ postStatus: 400, postError: 'Unsupported session_date: cannot be after today' });
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(screen.getByRole('alert').textContent).toBe('Unsupported session_date: cannot be after today');
    expect(screen.queryByRole('status')).toBeNull();
  });

  // Lane P22b (Overwatch Q8): a segment below sparring for a restricted member
  // saves, and the screen says why sparring is held back, in the server's words.
  test('a saved segment for a restricted member shows the medical restriction note', async () => {
    const message = 'A USA Boxing medical restriction is on file for this member. No sparring until the minimum end date (2026-12-01) has passed.';
    await renderAndPick({ postNote: { on_file: true, minimum_end_date: '2026-12-01', release_needed: true, message } });
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(screen.getByTestId('spar-medical-restriction').textContent).toContain(message);
    const title = screen.getByText('Restricted: medical restriction on file');
    expect(title.getAttribute('style')).toContain('font-size: var(--t-md)');
    expect(screen.getByText(message).getAttribute('style')).toContain('font-size: var(--t-md)');
  });

  // OD-2026-11-17-009 ruling 5 (OW25-38 A): a refusal by the medical
  // restriction gate carries the Restricted mark, never the medical-stop mark.
  test('a save refused by the medical restriction gate shows the Restricted mark and the server\'s words', async () => {
    const refusal = 'Not saved: A USA Boxing medical restriction is on file for this member. No sparring until 12/1/2026 has passed. Training below sparring still saves.';
    installFetch();
    const base = global.fetch as jest.Mock;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/pilot/coach/sparring-exposure') && init?.method === 'POST') {
        return { ok: false, status: 403, json: async () => ({ error: refusal, code: 'MEDICAL_RESTRICTION' }) } as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<CoachSparringExposurePage />);
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
    });
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(`▲Restricted${refusal}`);
    const mark = within(alert).getByTestId('restricted-mark');
    expect(mark.className).toBe('badge badge--restricted');
    expect(alert.outerHTML).not.toMatch(/locked|✕/);
    expect(within(alert).getByText(refusal).getAttribute('style')).toContain('font-size: var(--t-md)');
  });

  test('a 403 without the MEDICAL_RESTRICTION code carries no Restricted mark', async () => {
    await renderAndPick({ postStatus: 403, postError: 'Forbidden: athlete is not on your roster' });
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(screen.getByRole('alert').textContent).toBe('Forbidden: athlete is not on your roster');
    expect(screen.queryByTestId('restricted-mark')).toBeNull();
  });

  test('any other refusal carries no Restricted mark, at the kiosk text size', async () => {
    await renderAndPick({ postStatus: 400, postError: 'Unsupported session_date: cannot be after today' });
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(screen.queryByTestId('restricted-mark')).toBeNull();
    expect(screen.getByRole('alert').getAttribute('style')).toContain('font-size: var(--t-md)');
  });

  test('no note, no restriction box', async () => {
    await renderAndPick();
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(screen.queryByTestId('spar-medical-restriction')).toBeNull();
  });

  test('a roster failure is said, not shown as an empty gym', async () => {
    installFetch({ rosterOk: false });
    await act(async () => {
      render(<CoachSparringExposurePage />);
    });
    expect(screen.getByRole('alert').textContent).toContain('could not be loaded');
    expect(screen.queryByText('No athletes are available to you.')).toBeNull();
  });
});

describe('contact stage and the coach-set cap (map item 15)', () => {
  test("the stage choices are the server's ladder, in order", () => {
    expect([...CONTACT_STAGES]).toEqual([...VOCABULARIES.contact_level.values]);
  });

  test('the stage is optional: "Not recorded" sends nothing, a chosen stage is sent and kept for the next round', async () => {
    await renderAndPick();
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect('contact_stage' in posts[0]).toBe(false);

    fillRequired();
    choose('Contact stage (optional)', 'open_sparring');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(posts[1].contact_stage).toBe('open_sparring');
    expect((screen.getByLabelText('Contact stage (optional)') as HTMLSelectElement).value).toBe('open_sparring');
  });

  test('a set cap is shown as the coach set it, with the raw gym-day count', async () => {
    await renderAndPick({ capCheck: { cap_state: 'set', cap: CAP, hard_open_days_in_7: 2, through_day: '2026-10-03' } });
    const section = screen.getByTestId('spar-cap').textContent ?? '';
    expect(section).toContain('Highest stage: Controlled sparring');
    expect(section).toContain('At most 1 hard or open sparring sessions in any 7 days (sessions = gym days).');
    expect(screen.getByTestId('spar-hard-open-days').textContent).toMatch(/: 2\.$/);
    expect(section).toContain('A cap never blocks a segment');
  });

  test('no cap set is said plainly', async () => {
    await renderAndPick();
    expect(screen.getByTestId('spar-cap').textContent).toContain('No cap set for this athlete.');
  });

  test.each([
    ['an unknown cap', { cap_state: 'unknown', cap: null, hard_open_days_in_7: 0, through_day: '2026-10-03' }],
    ['a reply without cap_check', 'omit'],
    // Malformed in ONE way only (a "set" cap with no cap), so only that guard can catch it.
    ['a "set" cap_check with no cap', { cap_state: 'set', cap: null, hard_open_days_in_7: 0, through_day: '2026-10-03' }],
    ['a cap_check with a non-numeric count', { cap_state: 'none', cap: null, hard_open_days_in_7: 'two', through_day: '2026-10-03' }],
  ])('%s is "could not be read" -- never "no cap"', async (_label, capCheck) => {
    await renderAndPick({ capCheck });
    const section = screen.getByTestId('spar-cap').textContent ?? '';
    expect(section).toContain('could not be read just now');
    expect(section).not.toContain('No cap set');
  });

  test('a count that could not be taken is said, never shown as 0', async () => {
    await renderAndPick({ capCheck: { cap_state: 'set', cap: CAP, hard_open_days_in_7: null, through_day: '2026-10-03' } });
    expect(screen.getByTestId('spar-hard-open-days').textContent).toContain('could not be counted');
  });

  test('an entry over the cap is SAVED, and the warnings are shown under it', async () => {
    const warnings = [
      { kind: 'stage_above_cap', message: "Above this athlete's cap: recorded at Open sparring. Saved. The coach decides." },
      { kind: 'hard_open_days_over_cap', message: 'Over this athlete\'s cap: 2 ... (sessions = gym days). Saved. The coach decides.' },
    ];
    await renderAndPick({
      postCheck: { cap_state: 'set', cap: CAP, hard_open_days_in_7: 2, through_day: '2026-10-03', warnings },
    });
    fillRequired();
    choose('Contact stage (optional)', 'open_sparring');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(screen.getByRole('status').textContent).toBe('Saved.');
    const shown = screen.getByTestId('spar-cap-warnings').textContent ?? '';
    expect(shown).toContain('Over the coach-set cap');
    expect(shown).toContain('recorded at Open sparring');
    expect(shown).toContain('sessions = gym days');
  });

  test('within the cap: saved, no warning block', async () => {
    await renderAndPick({
      postCheck: { cap_state: 'set', cap: CAP, hard_open_days_in_7: 1, through_day: '2026-10-03', warnings: [] },
    });
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(screen.getByRole('status').textContent).toBe('Saved.');
    expect(screen.queryByTestId('spar-cap-warnings')).toBeNull();
  });

  test('a save reply without a usable cap check says the segment was not checked', async () => {
    await renderAndPick({ postCheck: 'omit' });
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(screen.getByText(/was not checked against a cap/)).toBeTruthy();
  });

  test('a recorded stage shows on the entry; the recent section stays counts only', async () => {
    await renderAndPick({ entries: [entry({ contact_stage: 'open_sparring' })] });
    expect(screen.getByText(/segment 1 · Technical · Open sparring · 1:15/)).toBeTruthy();
    const text = screen.getByText('Recent sparring').closest('section')?.textContent ?? '';
    expect(text).not.toMatch(/%|score|risk|recommended|clear|limit|safe to/i);
  });
});

describe('cap warnings say what they are (review finding)', () => {
  async function saveWith(warnings: Array<{ kind: string; message: string }>) {
    await renderAndPick({
      postCheck: { cap_state: 'set', cap: CAP, hard_open_days_in_7: 1, through_day: '2026-10-03', warnings },
    });
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(screen.getByRole('status').textContent).toBe('Saved.');
  }

  test.each([
    ['stage_not_recorded', 'No contact stage was recorded, so this entry cannot be checked against the cap.'],
    ['cap_unknown', "This athlete's cap could not be read just now, so this entry was not checked against it."],
    ['days_not_counted', 'Hard or open sparring days could not be counted just now.'],
  ])('%s is "not fully checked", never "over the cap"', async (kind, message) => {
    await saveWith([{ kind, message }]);
    expect(screen.queryByTestId('spar-cap-warnings')).toBeNull();
    expect(screen.queryByText('Over the coach-set cap')).toBeNull();
    const shown = screen.getByTestId('spar-cap-unchecked').textContent ?? '';
    expect(shown).toContain('Not fully checked against the cap');
    expect(shown).toContain(message);
  });

  test('an overage and an unchecked limit together each get their own, true title', async () => {
    await saveWith([
      { kind: 'stage_above_cap', message: 'Above the stage cap.' },
      { kind: 'days_not_counted', message: 'Days not counted.' },
    ]);
    expect(screen.getByTestId('spar-cap-warnings').textContent).toContain('Above the stage cap.');
    expect(screen.getByTestId('spar-cap-warnings').textContent).not.toContain('Days not counted.');
    expect(screen.getByTestId('spar-cap-unchecked').textContent).toContain('Days not counted.');
  });

  test.each([
    ['warnings missing', { cap_state: 'set', cap: CAP, hard_open_days_in_7: 1, through_day: '2026-10-03' }],
    ['warnings not a list', { cap_state: 'set', cap: CAP, hard_open_days_in_7: 1, through_day: '2026-10-03', warnings: 'x' }],
    ['a warning without a message', { cap_state: 'set', cap: CAP, hard_open_days_in_7: 1, through_day: '2026-10-03', warnings: [{ kind: 'stage_above_cap' }] }],
  ])('a save reply with %s says the segment was not checked -- never silence', async (_label, postCheck) => {
    await renderAndPick({ postCheck });
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(screen.getByText(/was not checked against a cap/)).toBeTruthy();
  });

  test('a cap_check without its day is "could not be read"', async () => {
    await renderAndPick({ capCheck: { cap_state: 'set', cap: CAP, hard_open_days_in_7: 1 } });
    expect(screen.getByTestId('spar-cap').textContent).toContain('could not be read just now');
  });

  test("switching athlete clears the last athlete's warnings and shows only the new athlete's cap", async () => {
    await saveWith([{ kind: 'stage_above_cap', message: 'Rosa over.' }]);
    expect(screen.getByTestId('spar-cap-warnings')).toBeTruthy();

    installFetch({
      capCheck: {
        cap_state: 'set',
        cap: { highest_allowed_stage: 'none', max_hard_open_sessions_per_7_days: null },
        hard_open_days_in_7: 0,
        through_day: '2026-10-03',
      },
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    expect(screen.queryByTestId('spar-cap-warnings')).toBeNull();
    expect(screen.queryByText('Rosa over.')).toBeNull();
    const section = screen.getByTestId('spar-cap').textContent ?? '';
    expect(section).toContain('Highest stage: No contact');
    expect(section).not.toContain('Controlled sparring');
  });
});

// Lane AS-5, AS5-3a (S2-3 A; #2010 Q4-Q6, Q8, Q13 = B; #2131 QR1-QR4 = A):
// Sparring Caps and Athlete Limits are sections of this page now.
describe('Sparring and Limits', () => {
  async function renderOnly(stubs: Stubs = {}) {
    installFetch(stubs);
    await act(async () => {
      render(<CoachSparringExposurePage />);
    });
  }
  const limitsSection = () => within(document.getElementById('athlete-limits')!);
  const rowsOf = (id: string) => Array.from(document.getElementById(id)!.querySelectorAll('li'))
    .map((li) => li.querySelector('span')?.textContent);

  test('the page is titled Sparring and Limits, with the three sections by their old names', async () => {
    await renderAndPick();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sparring and Limits');
    expect(screen.getByRole('heading', { name: 'Sparring Record' })).toBeTruthy();
    expect(document.getElementById('sparring-caps')!.querySelector('h2')!.textContent).toBe('Sparring Caps');
    expect(document.getElementById('athlete-limits')!.querySelector('h2')!.textContent).toBe('Athlete Limits');
    // The cap section's link opens the section on this page, not the old address.
    expect(within(screen.getByTestId('spar-cap')).getByRole('link', { name: 'Sparring Caps' }).getAttribute('href')).toBe('#sparring-caps');
  });

  test('with no athlete picked each section lists every athlete its own route admits, panels closed', async () => {
    await renderOnly({ capsIds: ['ath-1', 'ath-3'] });
    expect(limitPosts.map((p) => [p.route, p.body])).toEqual([
      ['caps', { action: 'accessible_athletes', athlete_ids: ['ath-1', 'ath-2', 'ath-3'] }],
      ['limits', { action: 'accessible_athletes', athlete_ids: ['ath-1', 'ath-2', 'ath-3'] }],
    ]);
    expect(rowsOf('sparring-caps')).toEqual(['Rosa Delgado', 'Lee Okafor']);
    expect(rowsOf('athlete-limits')).toEqual(['Rosa Delgado', 'Marcus Webb', 'Lee Okafor']);
    // Closed rows read nothing (CS-05's per-row reads are unchanged without a pick).
    expect(panelGets).toEqual([]);
  });

  test('Find an athlete narrows the pick and both sections, in the board\'s words', async () => {
    await renderOnly({ capsIds: ['ath-1', 'ath-3'] });
    expect(screen.getByText('2 athletes.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Find an athlete'), { target: { value: 'WEB' } });
    expect(screen.getByText('1 of 2 athletes match.')).toBeTruthy();
    const options = within(screen.getByLabelText('Which athlete')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Choose an athlete', 'Marcus Webb']);
    expect(rowsOf('athlete-limits')).toEqual(['Marcus Webb']);
    expect(rowsOf('sparring-caps')).toEqual([]);
    expect(document.getElementById('sparring-caps')!.textContent).toContain('No athlete matches “web”. Clear the box to see them all.');
  });

  test('a pick narrows both sections to that athlete and opens their two panels; no one else is read', async () => {
    await renderAndPick();
    expect(rowsOf('sparring-caps')).toEqual(['Rosa Delgado']);
    expect(rowsOf('athlete-limits')).toEqual(['Rosa Delgado']);
    expect(panelGets.length).toBeGreaterThan(0);
    expect(panelGets.every((url) => url.includes('athlete_id=ath-1'))).toBe(true);
    expect(panelGets.some((url) => url.includes('/athlete-contact-caps?'))).toBe(true);
    expect(panelGets.some((url) => url.includes('/athlete-minor-limits?'))).toBe(true);
    expect(await limitsSection().findByText('Minor — these limits are the coach’s limits for a child.')).toBeTruthy();
  });

  test('a picked athlete the cap route does not admit is not listed under Sparring Caps', async () => {
    await renderAndPick({ capsIds: ['ath-2'] });
    expect(rowsOf('sparring-caps')).toEqual([]);
    // Said about the picked athlete, not as if the coach had no athletes at all.
    expect(document.getElementById('sparring-caps')!.textContent).toContain('Rosa Delgado is not one of the athletes you can set caps for.');
    expect(document.getElementById('sparring-caps')!.textContent).not.toContain('No athletes you can set caps for.');
    // Athlete Limits still lists Rosa, and its panel shows her cap read-only
    // (one home per limit), through the cap route, which keeps its own check.
    expect(rowsOf('athlete-limits')).toEqual(['Rosa Delgado']);
  });

  test('a gym list that could not be read is "Not loaded" in both sections, never "no athletes"', async () => {
    await renderOnly({ gymOk: false });
    for (const id of ['sparring-caps', 'athlete-limits']) {
      const text = document.getElementById(id)!.textContent ?? '';
      expect(text).toContain('Your roster could not be loaded. Reload to try again.');
      expect(text).not.toMatch(/No athletes you can set/);
    }
  });

  test('a failed accessible_athletes read is "Not loaded" in that section only, never "no athletes"', async () => {
    await renderOnly({ capsPostFails: true });
    const caps = document.getElementById('sparring-caps')!.textContent ?? '';
    expect(caps).toContain('Your roster could not be loaded. Reload to try again.');
    expect(caps).not.toContain('No athletes you can set caps for.');
    expect(rowsOf('athlete-limits')).toEqual(['Rosa Delgado', 'Marcus Webb', 'Lee Okafor']);
  });

  test('a re-pick shows only the new athlete with their own reading; clearing the pick closes every row', async () => {
    await renderAndPick();
    expect(await limitsSection().findByText('Minor — these limits are the coach’s limits for a child.')).toBeTruthy();
    panelGets = [];
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    expect(rowsOf('athlete-limits')).toEqual(['Marcus Webb']);
    expect(await limitsSection().findByText('Adult — limits are recorded the same way and labelled adult.')).toBeTruthy();
    expect(limitsSection().queryByText('Minor — these limits are the coach’s limits for a child.')).toBeNull();
    expect(panelGets.length).toBeGreaterThan(0);
    expect(panelGets.every((url) => url.includes('athlete_id=ath-2'))).toBe(true);
    panelGets = [];
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: '' } });
    });
    expect(rowsOf('athlete-limits')).toEqual(['Rosa Delgado', 'Marcus Webb', 'Lee Okafor']);
    expect(limitsSection().queryByText(/limits are recorded the same way|limits for a child/)).toBeNull();
    expect(panelGets).toEqual([]);
  });

  test('Find shows what it left in each section, in the board\'s words', async () => {
    await renderOnly({ capsIds: ['ath-1', 'ath-3'] });
    fireEvent.change(screen.getByLabelText('Find an athlete'), { target: { value: 'o' } });
    // Rosa Delgado and Lee Okafor in each list; Marcus Webb has no "o".
    expect(document.getElementById('sparring-caps')!.textContent).toContain('2 of 2 athletes match.');
    expect(document.getElementById('athlete-limits')!.textContent).toContain('2 of 3 athletes match.');
  });

  test('every line about a section\'s list sits on its mat, not on the wall photo', async () => {
    await renderOnly({ gymOk: false });
    for (const id of ['sparring-caps', 'athlete-limits']) {
      const alert = within(document.getElementById(id)!).getByRole('alert');
      expect(alert.closest('.mat-leather')).toBeTruthy();
    }
  });

  test('the header opens each section in one press, and the pick is a gym-floor control', async () => {
    await renderOnly();
    const header = screen.getByRole('heading', { level: 1 }).closest('header')!;
    expect(within(header).getByText('Sparring Caps').getAttribute('href')).toBe('#sparring-caps');
    expect(within(header).getByText('Athlete Limits').getAttribute('href')).toBe('#athlete-limits');
    expect(screen.getByLabelText('Which athlete').className).toContain('input--kiosk');
  });

  test('a cap saved below is read again by the Sparring Caps block and by Athlete Limits', async () => {
    await renderAndPick();
    await limitsSection().findByText('Minor \u2014 these limits are the coach\u2019s limits for a child.');
    const getsBefore = gets.length;
    const capReadsBefore = panelGets.filter((url) => url.includes('/athlete-contact-caps?athlete_id=ath-1')).length;
    const caps = within(document.getElementById('sparring-caps')!);
    fireEvent.change(caps.getByLabelText('Highest contact stage allowed'), { target: { value: 'none' } });
    await act(async () => {
      fireEvent.click(caps.getByRole('button', { name: 'Save cap' }));
    });
    expect(capSavePosts).toHaveLength(1);
    expect(capSavePosts[0].athlete_id).toBe('ath-1');
    // The Sparring Record's cap block re-reads through its route...
    expect(gets.length).toBeGreaterThan(getsBefore);
    // ...and the open Athlete Limits panel reads the cap again (the caps panel's own re-read is one more).
    const capReadsAfter = panelGets.filter((url) => url.includes('/athlete-contact-caps?athlete_id=ath-1')).length;
    expect(capReadsAfter - capReadsBefore).toBeGreaterThanOrEqual(2);
    // And Athlete Limits shows the cap just set, not the "no cap" it read before.
    const limits = within(document.getElementById('athlete-limits')!);
    expect(await limits.findByText(/Cap in force: highest stage No contact/)).toBeTruthy();
    expect(limits.queryByText('No sparring cap set.')).toBeNull();
  });

  test('an old address opens its section once that section\'s roster is read', async () => {
    const scrolled: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) { scrolled.push(this.id); };
    window.location.hash = '#athlete-limits';
    try {
      await renderOnly();
      expect(scrolled).toEqual(['athlete-limits']);
    } finally {
      Element.prototype.scrollIntoView = original;
      window.location.hash = '';
    }
  });
});

// Lane AS-5, AS5-3b (app scrub CS-07): before a segment is entered, the picked
// athlete's minor status, cap and medical restriction, each under its
// section's name, in the app's own words.
describe('before a segment: minor, cap, restriction', () => {
  function restriction(state: string, id = 'r1') {
    return {
      restriction_id: id, athlete_id: 'ath-1', start_date: '2026-11-01', minimum_end_date: '2026-12-01',
      source: 'training_knockout_or_concussion', loss_of_consciousness: 'none', state,
    };
  }
  const status = () => within(screen.getByTestId('spar-status'));

  test('all three are above the entry form, read for the picked athlete only', async () => {
    await renderAndPick({ capCheck: { cap_state: 'set', cap: CAP, hard_open_days_in_7: 0, through_day: '2026-10-03' } });
    const order = [screen.getByTestId('spar-status'), screen.getByTestId('spar-cap'), screen.getByText('One segment')];
    expect(order[0].compareDocumentPosition(order[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order[1].compareDocumentPosition(order[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(await status().findByText('Minor — these limits are the coach’s limits for a child.')).toBeTruthy();
    expect(status().getByText('No medical restriction on file for this member.')).toBeTruthy();
    expect(screen.getByTestId('spar-cap').textContent).toContain('Highest stage: Controlled sparring');
    expect(restrictionGets).toEqual([expect.stringContaining('/api/pilot/coach/medical-restrictions?athlete_id=ath-1')]);
    expect(status().getByRole('link', { name: 'Athlete Limits' }).getAttribute('href')).toBe('#athlete-limits');
  });

  test('a restriction in force carries the Restricted mark and the panel\'s words, before any Save', async () => {
    await renderAndPick({ restrictions: [restriction('lifted', 'r0'), restriction('release_needed')] });
    const restricted = await screen.findByTestId('spar-status-restricted');
    expect(restricted.textContent).toContain('In force \u2014 release needed');
    expect(restricted.textContent).toContain('Restricted');
    expect(posts).toEqual([]);
  });

  test('records on file but none in force each show their state and dates, never "no restriction"', async () => {
    await renderAndPick({ restrictions: [restriction('lifted'), restriction('not_started', 'r2')] });
    const records = await screen.findByTestId('spar-status-records');
    const lines = within(records).getAllByRole('listitem').map((li) => li.textContent);
    expect(lines).toEqual([
      'Lifted \u2014 release on fileFrom 11/1/2026; minimum end date 12/1/2026.',
      'Starts laterFrom 11/1/2026; minimum end date 12/1/2026.',
    ]);
    expect(status().queryByText('No medical restriction on file for this member.')).toBeNull();
    expect(screen.queryByTestId('spar-status-restricted')).toBeNull();
  });

  test('in force comes first, each in force record wears the Restricted mark, and a voided record never reads as in force', async () => {
    await renderAndPick({
      restrictions: [restriction('voided', 'r-void'), restriction('not_started', 'r-later'), restriction('release_needed', 'r-in')],
    });
    const records = await screen.findByTestId('spar-status-records');
    const items = within(records).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0].textContent).toContain('In force \u2014 release needed');
    expect(items[0].textContent).toContain('Restricted');
    expect(items[1].textContent?.startsWith('Starts later')).toBe(true);
    expect(items[2].textContent?.startsWith('Marked entered in error')).toBe(true);
    expect(screen.getAllByTestId('spar-status-restricted')).toHaveLength(1);
    expect(items[0].getAttribute('data-testid')).toBe('spar-status-restricted');
    expect(items[2].getAttribute('data-testid')).toBeNull();
    expect(items[2].textContent).not.toContain('Restricted');
  });

  test('a record the screen cannot show is counted, and the line never says none', async () => {
    await renderAndPick({ restrictions: [{ restriction_id: 'bad' }] });
    expect(await status().findByText('The medical restrictions could not be read. Nothing is shown as clear because of it.')).toBeTruthy();
    expect(status().queryByText('No medical restriction on file for this member.')).toBeNull();
  });

  test('failed reads say so; unknown is never shown as no limit or no restriction', async () => {
    await renderAndPick({ restrictions: 'fail', minorFails: true });
    expect(await status().findByText('The medical restrictions could not be read. Nothing is shown as clear because of it.')).toBeTruthy();
    expect(status().getByText(/This athlete\u2019s limits could not be read just now/)).toBeTruthy();
    expect(status().queryByText('No medical restriction on file for this member.')).toBeNull();
    expect(status().queryByText(/^(Minor|Adult) \u2014/)).toBeNull();
  });

  test('a re-pick never shows the last athlete\'s restriction under the next', async () => {
    await renderAndPick({ restrictions: [restriction('in_force')] });
    await screen.findByTestId('spar-status-restricted');
    // Marcus's reads hang: until they land, Rosa's restriction must already be gone.
    global.fetch = jest.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    expect(screen.queryByTestId('spar-status-restricted')).toBeNull();
    expect(status().getByText('Reading…')).toBeTruthy();
    expect(status().getByText('Reading medical restrictions...')).toBeTruthy();
    expect(within(screen.getByTestId('spar-cap')).getByText('Reading the sparring cap…')).toBeTruthy();
    // And when they land, Marcus's own answer shows.
    installFetch({ restrictions: [] });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: '' } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    expect(await status().findByText('No medical restriction on file for this member.')).toBeTruthy();
    expect(screen.queryByTestId('spar-status-restricted')).toBeNull();
    expect(restrictionGets).toEqual([expect.stringContaining('athlete_id=ath-2')]);
  });

  test('a restriction in force without a release need says just "In force"', async () => {
    await renderAndPick({ restrictions: [restriction('in_force')] });
    const restricted = await screen.findByTestId('spar-status-restricted');
    expect(restricted.textContent).toContain('In force');
    expect(restricted.textContent).not.toContain('release needed');
  });

  test('the cap is said before the form even when it could not be read', async () => {
    await renderAndPick({ recentOk: false });
    const cap = screen.getByTestId('spar-cap');
    expect(cap.textContent).toContain('This athlete\'s cap could not be read just now. Unknown is not');
    expect(cap.compareDocumentPosition(screen.getByText('One segment')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('a late answer for the last athlete never lands under the next one', async () => {
    installFetch();
    const late: Array<(r: Response) => void> = [];
    const served = global.fetch;
    // Rosa's two status reads hang until released; everything else is served.
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('athlete_id=ath-1') && (url.includes('/medical-restrictions') || url.includes('/athlete-minor-limits'))) {
        return new Promise<Response>((resolve) => { late.push(resolve); });
      }
      return served(input, init);
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<CoachSparringExposurePage />);
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
    });
    // Marcus's reads hang too, so only Rosa's late answers could fill the block.
    global.fetch = jest.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
    });
    await act(async () => {
      for (const resolve of late) {
        resolve({ ok: true, status: 200, json: async () => ({ ok: true, athlete_is_minor: true, restrictions: [restriction('in_force')] }) } as Response);
      }
    });
    expect(screen.queryByTestId('spar-status-restricted')).toBeNull();
    expect(status().queryByText('Minor \u2014 these limits are the coach\u2019s limits for a child.')).toBeNull();
    expect(status().getByText('Reading\u2026')).toBeTruthy();
    expect(status().getByText('Reading medical restrictions...')).toBeTruthy();
  });

  test('Athlete Safety opens on this athlete in page memory, never in the address', async () => {
    sessionStorage.clear();
    await renderAndPick();
    const link = status().getByRole('link', { name: 'Athlete Safety' });
    expect(link.getAttribute('href')).toBe('/coach/athlete-safety#medical-restrictions');
    expect(link.getAttribute('href')).not.toContain('ath-1');
    // A plain click hands Rosa to Athlete Safety (decisionLoopArrival.test.ts
    // holds that no other page can take it).
    fireEvent.click(link);
    expect(takeArrivalAthlete(ATHLETE_SAFETY_PAGE)).toBe('ath-1');
  });
});

describe('P14 notes on the save (BB2-13)', () => {
  const COVERED = {
    key: 'not_covered_usab', athlete_id: 'ath-1', text: 'Not covered by USA Boxing insurance: test text.', sources: ['EXT-USAB-INS'],
    lines: [{ text: 'No active USA Boxing membership on file.', sources: ['EXT-USAB-INS'] }], display: 'full',
    event_id: '44444444-4444-4444-8444-444444444444',
  };
  // Server-real: every sparring note carries the saved member's id, the pairing note too (appNotes.ts:221-226).
  const PAIRING = { ...COVERED, key: 'usab_pairing', athlete_id: 'ath-1', text: 'Pairing note: test text.', display: 'badge' };
  const UNCHECKED = { key: 'masters_check', athlete_id: 'ath-1', reason: 'could_not_read', detail: "Could not read this member's date of birth." };
  const save = async (stubs: Stubs) => {
    await renderAndPick(stubs);
    fillRequired();
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: 'Typed.' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save segment' })); });
  };

  test('the notes, a badge, and what could not be checked; save message and reset unchanged', async () => {
    await save({ postNotes: { notes: [COVERED, PAIRING], unchecked: [UNCHECKED] } });
    expect(screen.getByRole('status').textContent).toBe('Saved.');
    expect((screen.getByLabelText('Type of sparring') as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText('Note (optional)') as HTMLTextAreaElement).value).toBe('');
    const covered = screen.getByTestId('app-note-not_covered_usab');
    expect(covered.textContent).toContain('Not covered by USA Boxing insurance: test text.');
    expect(covered.textContent).not.toContain('About');
    const pairing = screen.getByTestId('app-note-usab_pairing');
    expect(pairing.textContent).not.toContain('About');
    expect(pairing.textContent).not.toContain('Pairing note: test text.');
    expect(screen.getByTestId('app-notes-unchecked').textContent)
      .toContain("Masters check: could not check, could not be read. Could not read this member's date of birth.");
    // Information, never a block: the next segment can be entered at once.
    fillRequired();
    expect((screen.getByRole('button', { name: 'Save segment' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test.each([['null', null], ['a missing answer', 'omit']])('app_notes %s says the notes could not be checked', async (_name, postNotes) => {
    await save({ postNotes });
    expect(screen.getByRole('status').textContent).toBe('Saved.');
    expect(screen.getByTestId('app-notes-not-checked').textContent)
      .toBe('The notes could not be checked for this save. That does not mean there are none.');
  });

  test('no notes and none unchecked shows nothing', async () => {
    await save({});
    expect(screen.getByRole('status').textContent).toBe('Saved.');
    expect(screen.queryByTestId('app-notes')).toBeNull();
    expect(screen.queryByTestId('app-notes-not-checked')).toBeNull();
  });

  // Q10 A on #2309 (App Overwatch): one optional partner pick, from the roster the page already reads.
  test('"Not named" is the default and sends no partner; its pairing note reads "could not check"', async () => {
    const noPartner = { key: 'usab_pairing', athlete_id: 'ath-1', reason: 'not_recorded', detail: 'No partner is named on this entry.' };
    await save({ postNotes: { notes: [], unchecked: [noPartner] } });
    expect(posts[0]).not.toHaveProperty('partner_athlete_id');
    expect(screen.getByTestId('app-notes-unchecked').textContent)
      .toContain('USA Boxing pairing: could not check, not recorded. No partner is named on this entry.');
    expect((screen.getByLabelText('Partner (optional)') as HTMLSelectElement).value).toBe('');
  });

  test('a picked partner is sent, the pairing note renders for them, and the pick clears for the next round', async () => {
    await renderAndPick({ postNotes: { notes: [{ ...PAIRING, display: 'full' }], unchecked: [] } });
    fillRequired();
    choose('Partner (optional)', 'ath-2');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save segment' })); });
    expect(posts[0].partner_athlete_id).toBe('ath-2');
    const pairing = screen.getByTestId('app-note-usab_pairing');
    expect(pairing.textContent).toContain('Pairing note: test text.');
    expect(pairing.textContent).not.toContain('About');
    expect((screen.getByLabelText('Partner (optional)') as HTMLSelectElement).value).toBe('');
  });

  test('only roster athletes are offered, by name, never the member being saved; a re-pick clears it', async () => {
    await renderAndPick();
    const partner = () => screen.getByLabelText('Partner (optional)') as HTMLSelectElement;
    expect(partner().className.split(' ')).toEqual(expect.arrayContaining(['select', 'input--kiosk']));
    // The coach roster (ath-1, ath-2), minus the member; the gym list's ath-3 is not on it.
    expect(Array.from(partner().options).map((o) => [o.value, o.textContent])).toEqual([['', 'Not named'], ['ath-2', 'Marcus Webb']]);
    choose('Partner (optional)', 'ath-2');
    await act(async () => { fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } }); });
    expect(partner().value).toBe('');
    expect(Array.from(partner().options).map((o) => o.value)).toEqual(['', 'ath-1']);
    expect(screen.queryByText('ath-1')).toBeNull();
  });

  // A guard, not a path today: the server stamps the saved member's id on every sparring note.
  test('a note about another member is named from the roster, never by id', async () => {
    await save({ postNotes: { notes: [{ ...PAIRING, athlete_id: 'ath-2', display: 'full' }], unchecked: [] } });
    const pairing = screen.getByTestId('app-note-usab_pairing');
    expect(pairing.textContent).toContain('About Marcus Webb.');
    expect(screen.getByTestId('app-notes').outerHTML).not.toContain('ath-2');
  });

  test('a note about a member not on the roster says "the partner", never the id', async () => {
    await save({ postNotes: { notes: [{ ...PAIRING, athlete_id: 'ath-off-roster', display: 'full' }], unchecked: [] } });
    expect(screen.getByTestId('app-note-usab_pairing').textContent).toContain('About the partner.');
    expect(screen.getByTestId('app-notes').outerHTML).not.toContain('ath-off-roster');
  });

  test('a 201 whose body cannot be read says the notes could not be checked', async () => {
    await save({ postBodyFails: true });
    expect(screen.getByRole('status').textContent).toBe('Saved.');
    expect(screen.getByTestId('app-notes-not-checked')).toBeTruthy();
  });

  test("a second save replaces the first save's notes; a refused save after one leaves none", async () => {
    const stubs: Stubs = { postNotes: { notes: [COVERED], unchecked: [] } };
    await save(stubs);
    expect(screen.getByTestId('app-note-not_covered_usab')).toBeTruthy();
    stubs.postNotes = { notes: [PAIRING], unchecked: [] };
    fillRequired();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save segment' })); });
    expect(screen.queryByTestId('app-note-not_covered_usab')).toBeNull();
    expect(screen.getByTestId('app-note-usab_pairing')).toBeTruthy();
    Object.assign(stubs, { postStatus: 400, postError: 'Unsupported session_date: cannot be after today' });
    fillRequired();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save segment' })); });
    expect(screen.getByRole('alert').textContent).toBe('Unsupported session_date: cannot be after today');
    expect(screen.queryByTestId('app-notes')).toBeNull();
  });

  test('a re-pick clears the last notes', async () => {
    await save({ postNotes: { notes: [COVERED], unchecked: [] } });
    expect(screen.getByTestId('app-note-not_covered_usab')).toBeTruthy();
    await act(async () => { fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } }); });
    expect(screen.queryByTestId('app-notes')).toBeNull();
  });
});

describe('mouthpiece and hard incidents (P20, BB2-7)', () => {
  test('a chosen mouthpiece answer is sent and kept for the next segment; one not chosen is not sent', async () => {
    await renderAndPick({ entries: [entry({ mouthpiece_worn: 'no' }), entry({ exposure_id: 'e2', mouthpiece_worn: 'unknown' })] });
    expect(screen.getByText(/headgear yes · mouthpiece no · 16 oz/)).toBeTruthy();
    // Unknown is shown as nothing, never as "no": only the first entry names a mouthpiece.
    expect(screen.getAllByText(/mouthpiece/)).toHaveLength(1);
    fillRequired();
    choose('Mouthpiece (optional)', 'yes');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(posts[0].mouthpiece_worn).toBe('yes');
    expect((screen.getByLabelText('Mouthpiece (optional)') as HTMLSelectElement).value).toBe('yes');
    fillRequired();
    choose('Mouthpiece (optional)', '');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(posts[1]).not.toHaveProperty('mouthpiece_worn');
  });

  test("the incidents panel reads the picked athlete and offers the segments read above", async () => {
    await renderAndPick({ entries: [entry(), entry({ exposure_id: 'e2', segment_number: 2 })] });
    expect(incidentCalls[0].url).toContain('/api/pilot/coach/sparring-incidents?athlete_id=ath-1');
    fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
    const options = within(screen.getByLabelText('Segment')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
    expect(options).toEqual(['', 'e1', 'e2']);
  });

  test('the athlete pick waits while an incident write is out', async () => {
    installFetch();
    const base = global.fetch as jest.Mock;
    global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => (
      String(input).includes('/api/pilot/coach/sparring-incidents') && init?.method === 'POST'
        ? new Promise<Response>(() => {})
        : base(input, init)
    )) as unknown as typeof fetch;
    await act(async () => {
      render(<CoachSparringExposurePage />);
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-1' } });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
    choose('Segment', 'e1');
    choose('What happened', 'H5_etiquette_breach');
    choose('Who was involved', 'athlete');
    expect((screen.getByLabelText('Which athlete') as HTMLSelectElement).disabled).toBe(false);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save incident' }));
    });
    expect((screen.getByLabelText('Which athlete') as HTMLSelectElement).disabled).toBe(true);
  });
});

test('a mouthpiece answer is not carried to the next athlete', async () => {
  await renderAndPick();
  choose('Mouthpiece (optional)', 'no');
  choose('Headgear (optional)', 'yes');
  await act(async () => {
    fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: 'ath-2' } });
  });
  expect((screen.getByLabelText('Mouthpiece (optional)') as HTMLSelectElement).value).toBe('');
  expect((screen.getByLabelText('Headgear (optional)') as HTMLSelectElement).value).toBe('yes');
});

test('the yes/no choices, Mouthpiece among them, meet the kiosk tap floor', async () => {
  await renderAndPick();
  for (const name of ['Mouthpiece (optional)', 'Headgear (optional)', 'Type of sparring']) {
    expect(screen.getByLabelText(name).className.split(' ')).toContain('input--kiosk');
  }
});

describe('one segment entry, one key (P3, lane SAVEFAIL-P3)', () => {
  type Answer = 'drop' | 'ok' | 'reused' | 'failed';
  const SAVED_LINE = 'The connection dropped, and the screen checked again: the sparring segment saved.';
  const SAVED_NOT_CHANGE = 'The connection dropped, and the screen checked again: the sparring segment saved as an earlier Save sent it. The change made after that was not saved.';
  /**
   * The screen on Rosa, with each Save answered by the next of `answers` (then
   * saved). After the first dropped answer, the list reads that follow take the
   * next of `rereads`, then stay as the last one left the list: the list as it
   * was, the list with the first dropped segment on it, with another coach's new
   * segment on it (`alike`: the same day, type and time, a different intensity;
   * `{ like }`: the dropped segment with those fields changed), or a failed read.
   * Returns every body posted, in order.
   */
  async function screenWith(
    answers: Answer[],
    rereads: Array<'same' | 'saved' | 'other' | 'alike' | 'fails' | { like: Record<string, unknown> }> = ['same'],
    stubs: Stubs = {},
  ) {
    installFetch(stubs);
    const base = global.fetch as jest.Mock;
    const sent: Array<Record<string, unknown>> = [];
    let dropped: Record<string, unknown> | null = null;
    let shown: unknown[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/pilot/coach/sparring-exposure') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        sent.push(body);
        const answer = answers.shift() ?? 'ok';
        if (answer === 'drop') {
          dropped ??= body;
          throw new TypeError('Failed to fetch');
        }
        if (answer === 'reused') {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: 'This request was already used to record a different sparring segment.',
              code: 'SPARRING_EXPOSURE_REQUEST_KEY_REUSED',
            }),
          } as Response;
        }
        if (answer === 'failed') {
          return { ok: false, status: 502, json: async () => ({ error: 'Bad gateway.' }) } as Response;
        }
        return base(input, init);
      }
      if (dropped && url.includes('/api/pilot/coach/sparring-exposure')) {
        const read = rereads.shift();
        if (read === 'fails') throw new TypeError('Failed to fetch');
        if (read === 'saved') shown = [listedRow(dropped, 'new-1')];
        if (read === 'other') shown = [entry({ exposure_id: 'other-1', sparring_day: dropped.session_date })];
        if (read === 'alike') shown = [listedRow({ ...dropped, coach_observed_intensity: 'light' }, 'other-2')];
        if (typeof read === 'object') shown = [{ ...listedRow(dropped, 'other-3'), ...read.like }];
        if (read === 'same') shown = [];
        const got = (await (await base(input, init)).json()) as { entries: unknown[] };
        return { ok: true, status: 200, json: async () => ({ ...got, entries: [...shown, ...got.entries] }) } as Response;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<CoachSparringExposurePage />);
    });
    await pick('ath-1');
    return sent;
  }
  async function pick(athleteId: string) {
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Which athlete'), { target: { value: athleteId } });
    });
  }
  async function save() {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
  }
  async function readAgain() {
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Window'), { target: { value: '7' } });
    });
  }
  const minutes = () => (screen.getByLabelText('Minutes') as HTMLInputElement).value;
  const setMinutes = (value: string) => fireEvent.change(screen.getByLabelText('Minutes'), { target: { value } });

  test('a Save after a lost answer sends the same key, also with a field changed; the next entry gets a new key', async () => {
    const sent = await screenWith(['drop', 'ok', 'ok']);
    fillRequired();
    await save();
    expect(screen.getByRole('alert').textContent).toMatch(/the sparring segment did not save\. Try again\./);
    setMinutes('2');
    await save();
    expect(screen.getByRole('status').textContent).toBe('Saved.');
    fillRequired();
    await save();
    expect(sent).toHaveLength(3);
    expect(typeof sent[0].request_key).toBe('string');
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(sent[1].time_under_impact_sec).toBe(125);
    expect(sent[2].request_key).not.toBe(sent[0].request_key);
  });

  test('a lost answer the screen could not check keeps the entry: the next Save sends the same key', async () => {
    const sent = await screenWith(['drop', 'ok'], ['fails']);
    fillRequired();
    await save();
    expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved/);
    await save();
    expect(sent).toHaveLength(2);
    expect(typeof sent[0].request_key).toBe('string');
    expect(sent[1].request_key).toBe(sent[0].request_key);
  });

  test('a refused or failed answer is not a confirmed save: the entry is kept, and the next Save sends the same key', async () => {
    const sent = await screenWith(['failed', 'ok']);
    fillRequired();
    await save();
    expect(screen.getByRole('alert').textContent).toBe('Bad gateway.');
    await save();
    expect(sent).toHaveLength(2);
    expect(typeof sent[0].request_key).toBe('string');
    expect(sent[1].request_key).toBe(sent[0].request_key);
  });

  test('a lost answer that the re-read shows saved ends the entry: the next segment gets a new key', async () => {
    const sent = await screenWith(['drop', 'ok'], ['saved']);
    fillRequired();
    await save();
    expect(screen.getByRole('status').textContent).toBe(SAVED_LINE);
    fillRequired();
    await save();
    expect(sent).toHaveLength(2);
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
  });

  test('a re-read that lists an earlier Save of the entry, not this one: saved, and the change made after it is said not saved', async () => {
    const sent = await screenWith(['drop', 'drop', 'ok'], ['fails', 'saved']);
    fillRequired();
    await save();
    setMinutes('2');
    await save();
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(screen.getByRole('status').textContent).toBe(SAVED_NOT_CHANGE);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(minutes()).toBe('');
    fillRequired();
    await save();
    expect(sent[2].request_key).not.toBe(sent[0].request_key);
  });

  /** Every field the screen can send, set. */
  function fillEvery() {
    fillRequired();
    choose('Contact stage (optional)', 'open_sparring');
    choose('Partner (optional)', 'ath-2');
    fireEvent.change(screen.getByLabelText('Rounds (optional)'), { target: { value: '1.5' } });
    choose('Headgear (optional)', 'yes');
    choose('Mouthpiece (optional)', 'yes');
    fireEvent.change(screen.getByLabelText('Glove oz (optional)'), { target: { value: '16' } });
    fireEvent.click(screen.getByLabelText('Stopped early'));
    choose('Stop rule (optional)', 'ust_bleeding');
    fireEvent.change(screen.getByLabelText('What ended it'), { target: { value: '  Nose bleed ' } });
    fireEvent.change(screen.getByLabelText('Note (optional)'), { target: { value: ' Stopped by me.  ' } });
  }

  test('every field as the route stores it: a re-read that lists the segment with its text trimmed and its rounds as "1.50" is this entry, saved', async () => {
    const sent = await screenWith(['drop'], ['saved']);
    fillEvery();
    await save();
    expect(sent[0]).toMatchObject({ partner_athlete_id: 'ath-2', round_equivalent: 1.5, coach_note: ' Stopped by me.  ' });
    expect(screen.getByRole('status').textContent).toBe(SAVED_LINE);
    expect(minutes()).toBe('');
  });

  test.each([
    ['day', { sparring_day: daysBefore(1) }],
    ['type', { sparring_type: 'technical' }],
    ['contact stage', { contact_stage: 'light_technical' }],
    ['time', { time_under_impact_sec: 66 }],
    ['rounds', { round_equivalent: '2.00' }],
    ['partner', { partner_athlete_id: null }],
    ['headgear', { headgear_worn: false }],
    ['mouthpiece', { mouthpiece_worn: 'no' }],
    ['glove', { glove_oz: 14 }],
    ['intensity', { coach_observed_intensity: 'light' }],
    ['head contact', { coach_observed_head_contact: 'incidental' }],
    ['presentation', { athlete_presentation: 'normal' }],
    ['note', { coach_note: 'Another note.' }],
    ['stopped early', { stopped_early: false }],
    ['stop rule', { stop_rule_id: null }],
    ['what ended it', { stop_reason: 'Another reason' }],
  ])('a new segment that differs from what was sent only in its %s is not this entry: not known', async (_field, like) => {
    await screenWith(['drop'], [{ like }]);
    fillEvery();
    await save();
    expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved/);
    expect(minutes()).toBe('1');
  });

  test('a new segment alike on day, type and time but not in what was seen is not this entry: not known', async () => {
    await screenWith(['drop'], ['alike']);
    fillRequired();
    await save();
    expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved/);
    expect(minutes()).toBe('1');
  });

  test("a new segment on the re-read that is not this entry's: not known, never 'did not save'", async () => {
    await screenWith(['drop'], ['other']);
    fillRequired();
    await save();
    expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved/);
    expect(minutes()).toBe('1');
  });

  test("the list could not be read before the entry's first Save: a segment like it on a later re-read is not known, never 'did not save', also on the next Save", async () => {
    const sent = await screenWith(['drop', 'drop'], ['saved', 'saved'], { recentOk: false });
    fillRequired();
    await save();
    expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved/);
    await save();
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved/);
    expect(minutes()).toBe('1');
  });

  test('a lost answer the screen could not check, then a later read lists it: a confirmed save, so the form clears for the next round and the next round gets a new key', async () => {
    const sent = await screenWith(['drop', 'ok'], ['fails', 'saved']);
    fillRequired();
    await save();
    expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved/);
    await readAgain();
    expect(screen.getByRole('status').textContent).toBe(SAVED_LINE);
    expect(minutes()).toBe('');
    fillRequired();
    setMinutes('2');
    await save();
    expect(sent).toHaveLength(2);
    expect(typeof sent[0].request_key).toBe('string');
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
  });

  test('the form changed since that lost answer, then a later read lists it: the form clears, and the change is said not saved', async () => {
    const sent = await screenWith(['drop', 'ok'], ['fails', 'saved']);
    fillRequired();
    await save();
    setMinutes('2');
    await readAgain();
    expect(screen.getByRole('status').textContent).toBe(SAVED_NOT_CHANGE);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(minutes()).toBe('');
    expect(sent).toHaveLength(1);
  });

  test('a later read that does not show it keeps the entry: the next Save sends the same key', async () => {
    const sent = await screenWith(['drop', 'ok'], ['fails', 'same']);
    fillRequired();
    await save();
    await readAgain();
    expect(minutes()).toBe('1');
    await save();
    expect(sent).toHaveLength(2);
    expect(typeof sent[0].request_key).toBe('string');
    expect(sent[1].request_key).toBe(sent[0].request_key);
  });

  test('a read over more days lists a segment like it from before the days the first list covered: not taken as this entry, which is kept', async () => {
    const sent = await screenWith(['drop', 'ok'], ['fails', 'saved']);
    fillRequired();
    // Before the first list's since_day (2026-09-06): that list could not show what was already there.
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: '2020-01-01' } });
    await save();
    await readAgain();
    expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved/);
    expect(minutes()).toBe('1');
    await save();
    expect(sent).toHaveLength(2);
    expect(typeof sent[0].request_key).toBe('string');
    expect(sent[1].request_key).toBe(sent[0].request_key);
  });

  test("a Save of a day before the days the first list covered, re-read over more days: not known, never 'did not save'", async () => {
    const sent = await screenWith(['drop', 'drop'], ['same', 'saved'], { sinceFromToday: true });
    fillRequired();
    // Outside the 28 days the first list covered, inside 90.
    fireEvent.change(screen.getByLabelText('Day'), { target: { value: daysBefore(40) } });
    await save();
    expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved/);
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Window'), { target: { value: '90' } });
    });
    // Listed now, but the first list could not have shown it: not taken as this entry.
    expect(minutes()).toBe('1');
    await save();
    expect(sent).toHaveLength(2);
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved/);
  });

  test('a Save made while the list is still read again after a save takes no list from before: the last round, alike, on its re-read is not known, never this entry', async () => {
    installFetch();
    const base = global.fetch as jest.Mock;
    const sent: Array<Record<string, unknown>> = [];
    let release: () => void = () => undefined;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/pilot/coach/sparring-exposure') && init?.method === 'POST') {
        sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        if (sent.length === 2) throw new TypeError('Failed to fetch');
        return base(input, init);
      }
      if (url.includes('/api/pilot/coach/sparring-exposure') && sent.length > 0) {
        const got = (await (await base(input, init)).json()) as { entries: unknown[] };
        const answer = { ok: true, status: 200, json: async () => ({ ...got, entries: [listedRow(sent[0], 'round-1'), ...got.entries] }) } as Response;
        // The read after the first round's save is held until the end.
        if (sent.length === 1) return new Promise<Response>((resolve) => { release = () => resolve(answer); });
        return answer;
      }
      return base(input, init);
    }) as unknown as typeof fetch;
    await act(async () => {
      render(<CoachSparringExposurePage />);
    });
    await pick('ath-1');
    fillRequired();
    await save();
    expect(screen.getByText('Saved.')).toBeTruthy();
    fillRequired();
    await save();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ time_under_impact_sec: sent[0].time_under_impact_sec, sparring_type: sent[0].sparring_type });
    expect(screen.getByRole('alert').textContent).toMatch(/It is not known whether the sparring segment saved/);
    expect(minutes()).toBe('1');
    await act(async () => release());
  });

  test('another athlete ends the entry: back on the first athlete, the next segment gets a new key', async () => {
    const sent = await screenWith(['drop', 'ok']);
    fillRequired();
    await save();
    await pick('ath-2');
    await pick('ath-1');
    fillRequired();
    await save();
    expect(sent).toHaveLength(2);
    expect(sent[1].athlete_id).toBe('ath-1');
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
  });

  test("the server says this entry's own key already recorded a segment, and the form is unchanged: said as saved, the form is ready for the next round and the list is read again", async () => {
    const sent = await screenWith(['drop', 'reused', 'ok']);
    fillRequired();
    await save();
    const readsBefore = gets.length;
    await save();
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(screen.getByRole('status').textContent).toBe(SAVED_LINE);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(minutes()).toBe('');
    expect(gets.length).toBeGreaterThan(readsBefore);
    fillRequired();
    await save();
    expect(sent).toHaveLength(3);
    expect(sent[2].request_key).not.toBe(sent[0].request_key);
  });

  test("the server says this entry's own key already recorded a segment, and the form changed since: the form clears, the list is read again, and the change is said not saved", async () => {
    const sent = await screenWith(['drop', 'reused']);
    fillRequired();
    await save();
    setMinutes('2');
    const readsBefore = gets.length;
    await save();
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(screen.getByRole('status').textContent).toBe(SAVED_NOT_CHANGE);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(minutes()).toBe('');
    expect(gets.length).toBeGreaterThan(readsBefore);
  });

  test('every earlier Save counts: a change made and then undone, answered by the key, is said not saved', async () => {
    const sent = await screenWith(['drop', 'drop', 'reused'], ['fails']);
    fillRequired();
    await save();
    setMinutes('2');
    await save();
    setMinutes('1');
    await save();
    expect(sent).toHaveLength(3);
    expect(sent[2].time_under_impact_sec).toBe(sent[0].time_under_impact_sec);
    expect(screen.getByRole('status').textContent).toBe(SAVED_NOT_CHANGE);
    expect(minutes()).toBe('');
  });
});

// SPAR-2 (20H-F7): the recent list shows the partner a segment was saved with,
// named from the roster the page already reads, and never by id.
describe('SPAR-2 the recent list names the saved partner', () => {
  test('a partner on the roster is named; one off it is "not on your list"; none adds nothing; never an id', async () => {
    await renderAndPick({
      entries: [
        entry({ exposure_id: 'e1', segment_number: 1, partner_athlete_id: 'ath-2' }),
        entry({ exposure_id: 'e2', segment_number: 2, partner_athlete_id: 'ath-gone' }),
        entry({ exposure_id: 'e3', segment_number: 3, partner_athlete_id: null }),
      ],
    });
    expect(screen.getByText(/segment 1 · Technical · 1:15 · 2 rounds · partner Marcus Webb/)).toBeTruthy();
    expect(screen.getByText(/segment 2 · Technical · 1:15 · 2 rounds · partner not on your list/)).toBeTruthy();
    const third = screen.getByText(/segment 3 · Technical/);
    expect(third.textContent).not.toMatch(/partner/);
    expect(document.body.textContent).not.toContain('ath-gone');
  });
});

// SPAR-3 PR a (22F-F5; plan PR #2587, OVERWATCH GO Q2.1 A): a gym admin marks a
// segment entered in error from the recent list; a voided segment stays listed,
// said in words, and counts nowhere (the route's counts; this page shows them).
describe('SPAR-3 a wrong segment can be marked entered in error', () => {
  afterEach(() => clearRoleSession());
  const item = (text: RegExp) => screen.getByText(text).closest('li') as HTMLElement;

  test('a coach is not offered the void; a voided segment reads entered in error, with its reason', async () => {
    createPersistentRoleSession('coach');
    await renderAndPick({
      entries: [
        entry({ exposure_id: 'e1', segment_number: 1 }),
        entry({ exposure_id: 'e2', segment_number: 2, voided_at: '2026-10-03 09:00:00+00', void_reason: 'Wrong member' }),
      ],
    });
    expect(within(item(/segment 1 · Technical/)).queryByRole('button', { name: 'Mark entered in error' })).toBeNull();
    expect(within(item(/segment 2 · Technical/)).getByTestId('spar-entry-voided').textContent)
      .toBe('Marked entered in error: Wrong member. Not counted in the totals or the cap.');
    expect(within(item(/segment 1 · Technical/)).queryByTestId('spar-entry-voided')).toBeNull();
  });

  test('a gym admin needs a reason; the void sends only the segment and the reason, then reads the list again', async () => {
    createPersistentRoleSession('admin');
    await renderAndPick({
      entries: [
        entry({ exposure_id: 'e1', segment_number: 1 }),
        entry({ exposure_id: 'e2', segment_number: 2, voided_at: '2026-10-03 09:00:00+00', void_reason: 'Wrong member' }),
      ],
    });
    // Not offered again on a segment already voided.
    expect(within(item(/segment 2 · Technical/)).queryByRole('button', { name: 'Mark entered in error' })).toBeNull();
    const row = item(/segment 1 · Technical/);
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: 'Mark entered in error' }));
    });
    expect(patches).toEqual([]);
    expect(within(row).getByRole('alert').textContent).toBe('Say why this segment was entered in error.');
    fireEvent.change(within(row).getByLabelText('Entered in error? Say why (gym admin only)'), { target: { value: '  Wrong day  ' } });
    const readsBefore = gets.length;
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: 'Mark entered in error' }));
    });
    expect(patches).toEqual([{ exposure_id: 'e1', reason: 'Wrong day' }]);
    expect(gets.length).toBe(readsBefore + 1);
    expect(within(item(/segment 1 · Technical/)).getByRole('status').textContent)
      .toBe('Marked entered in error. It no longer counts toward the totals or the cap.');
  });

  test("a refused void shows the server's reason, is not reported as done, and reads the list again", async () => {
    createPersistentRoleSession('admin');
    await renderAndPick({ patchStatus: 409, patchError: 'This sparring segment is already marked entered in error.' });
    const row = item(/segment 1 · Technical/);
    fireEvent.change(within(row).getByLabelText('Entered in error? Say why (gym admin only)'), { target: { value: 'Wrong day' } });
    const readsBefore = gets.length;
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: 'Mark entered in error' }));
    });
    expect(within(item(/segment 1 · Technical/)).getByRole('alert').textContent)
      .toBe('This sparring segment is already marked entered in error.');
    expect(screen.queryByText(/It no longer counts/)).toBeNull();
    expect(gets.length).toBe(readsBefore + 1);
  });

  test('a server error or a lost answer reads "not sure", never done, and the list is read again', async () => {
    createPersistentRoleSession('admin');
    for (const stubs of [{ patchStatus: 500, patchError: 'boom' }, { patchThrows: true }]) {
      cleanup();
      await renderAndPick(stubs);
      const row = item(/segment 1 · Technical/);
      fireEvent.change(within(row).getByLabelText('Entered in error? Say why (gym admin only)'), { target: { value: 'Wrong day' } });
      const readsBefore = gets.length;
      await act(async () => {
        fireEvent.click(within(row).getByRole('button', { name: 'Mark entered in error' }));
      });
      expect(within(item(/segment 1 · Technical/)).getByRole('alert').textContent).toBe(NOT_SURE);
      expect(screen.queryByText(/It no longer counts/)).toBeNull();
      expect(gets.length).toBe(readsBefore + 1);
    }
  });

  test('while a void is out, the athlete pick and the window wait', async () => {
    createPersistentRoleSession('admin');
    let release: () => void = () => {};
    await renderAndPick({ patchGate: new Promise<void>((resolve) => { release = resolve; }) });
    const row = item(/segment 1 · Technical/);
    fireEvent.change(within(row).getByLabelText('Entered in error? Say why (gym admin only)'), { target: { value: 'Wrong day' } });
    await act(async () => {
      fireEvent.click(within(row).getByRole('button', { name: 'Mark entered in error' }));
    });
    expect((screen.getByLabelText('Which athlete') as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText('Window') as HTMLSelectElement).disabled).toBe(true);
    await act(async () => { release(); });
    expect((screen.getByLabelText('Which athlete') as HTMLSelectElement).disabled).toBe(false);
    expect((screen.getByLabelText('Window') as HTMLSelectElement).disabled).toBe(false);
  });

  test('a voided segment is not offered for a new hard incident', async () => {
    createPersistentRoleSession('coach');
    await renderAndPick({
      entries: [
        entry({ exposure_id: 'e1', segment_number: 1 }),
        entry({ exposure_id: 'e2', segment_number: 2, voided_at: '2026-10-03 09:00:00+00', void_reason: 'Wrong member' }),
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
    const options = within(screen.getByLabelText('Segment')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
    expect(options).toEqual(['', 'e1']);
  });

  test('a Save answered with a segment since marked entered in error says so, not a bare "Saved."', async () => {
    createPersistentRoleSession('coach');
    await renderAndPick({ postEntry: { exposure_id: 'e9', voided_at: '2026-10-03 09:00:00+00' } });
    fillRequired();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save segment' }));
    });
    expect(screen.getByText('Saved earlier, and since marked entered in error. It does not count toward the totals or the cap.')).toBeTruthy();
    expect(screen.queryByText('Saved.')).toBeNull();
  });
});

describe('SPARREC-1 on the coach screen', () => {
  test('5B-F1: the stop rule chosen is shown in its own words, with any reason typed; never blank, never an id', async () => {
    await renderAndPick({ entries: [
      entry({ exposure_id: 'r1', segment_number: 1, stopped_early: true, stop_rule_id: 'ust_bleeding', stop_reason: null }),
      entry({ exposure_id: 'r2', segment_number: 2, stopped_early: true, stop_rule_id: 'ust_bleeding', stop_reason: 'Nose, round 2' }),
      entry({ exposure_id: 'r3', segment_number: 3, stopped_early: true, stop_rule_id: 'ust_retired', stop_reason: null }),
      entry({ exposure_id: 'r4', segment_number: 4, stopped_early: true, stop_rule_id: null, stop_reason: null }),
    ] });
    expect(screen.getByText('Stopped early: Bleeding')).toBeTruthy();
    expect(screen.getByText('Stopped early: Bleeding — Nose, round 2')).toBeTruthy();
    expect(screen.getByText("Stopped early: a stop rule no longer in the gym's list")).toBeTruthy();
    expect(screen.getByText('Stopped early.')).toBeTruthy();
    const text = screen.getByText('Recent sparring').closest('section')?.textContent ?? '';
    expect(text).not.toContain('ust_');
    expect(text).not.toMatch(/Stopped early: (?!\S)/);
  });

  test('5B-F2: a 365-day window, the oldest day a save accepts, reads the route with days=365', async () => {
    await renderAndPick();
    const windowPick = screen.getByLabelText('Window') as HTMLSelectElement;
    expect([...windowPick.options].map((o) => o.value)).toEqual(['7', '28', '90', '365']);
    await act(async () => {
      fireEvent.change(windowPick, { target: { value: '365' } });
    });
    expect(gets.at(-1)).toContain('athlete_id=ath-1&days=365');
  });

  test('5B-F2: a cut-off list tells the incident form so: it says to pick a day, not to widen the window', async () => {
    await renderAndPick({ entries: [entry()], truncated: true });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record a hard incident' }));
    });
    expect(screen.getByText('This list stops at the latest segments. For an older one, pick its day below.')).toBeTruthy();
    expect(screen.queryByText(/Widen the window/)).toBeNull();
  });
});
