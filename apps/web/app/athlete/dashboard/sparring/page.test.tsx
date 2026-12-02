/**
 * @jest-environment jsdom
 */

// The submit path reports to the athlete whether their session was kept.
// Telling someone some of their work saved -- and stamping a save time -- when
// the server accepted nothing is the one failure they cannot recover from,
// because the message tells them not to put it in again.
//
// The strings matched below are the athlete-facing ones and they are matched
// loosely on purpose: what is pinned is that the three outcomes stay three
// distinguishable messages, not the exact wording of any of them.

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import { FORMULA_UNITS, OBSERVATION_KINDS } from '@/src/server/pilot/formulas/types';
import SparringTelemetryPage from './page';

// This page gained a role gate it previously lacked (every sibling athlete
// route already had one; this was the one place a signed-out visitor could
// load the full form). RoleStandaloneView pulls in RoleSessionGate, which
// calls next/navigation's useRouter -- not mounted in this test's render
// tree -- so it's stubbed to a pass-through the same way
// progression-intelligence/page.test.tsx already does for the same reason.
jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

// The member's medical restriction notice (lane P22c) reads its own route;
// it has its own suite (components/MedicalRestrictionNotice.test.tsx). Here it
// is a marker, so this suite's fetch counts stay the page's own, and the tests
// below can see who it is mounted for.
jest.mock('@/components/MedicalRestrictionNotice', () => ({
  __esModule: true,
  default: () => <div data-testid="medical-restriction-notice-mount" />,
}));

const SESSION_PATH = '/api/pilot/auth/session';

const submittedObservations: Array<Record<string, unknown>> = [];

function mockFetch(
  observationOk: (index: number) => boolean,
  // What the observations API answers with. Defaults to the empty object the
  // ordinary path sees; a test that drives the safety-review branch passes a
  // payload carrying safetyReview -- without this hook, no test could ever
  // make safetyReviewRaised true, and the safety branch sat unguarded (found
  // by mutation audit 2026-08-25: the whole branch could be deleted with the
  // suite green).
  observationPayload: (index: number) => Record<string, unknown> = () => ({}),
  // The HTTP status per observation; omitted = none set, as before.
  observationStatus?: (index: number) => number,
) {
  let index = 0;
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith(SESSION_PATH)) {
      // `role` is what the real route sends (app/api/pilot/auth/session) and
      // what the page now reads to decide whether the person filling this in
      // IS the subject or has to name one. The stub omitted it while nothing
      // looked at it, which made every test here silently an athlete.
      return {
        ok: true,
        json: async () => ({ authenticated: true, role: 'athlete', account_id: 'acct-athlete-001', athlete_id: 'athlete-001' }),
      } as Response;
    }

    if (typeof init?.body === 'string') {
      submittedObservations.push(JSON.parse(init.body) as Record<string, unknown>);
    }

    const at = index++;
    return {
      ok: observationOk(at),
      ...(observationStatus ? { status: observationStatus(at) } : {}),
      json: async () => observationPayload(at),
    } as Response;
  });
}

async function renderAndSubmit(
  observationOk: (index: number) => boolean,
  observationPayload?: (index: number) => Record<string, unknown>,
  observationStatus?: (index: number) => number,
) {
  submittedObservations.length = 0;
  global.fetch = mockFetch(observationOk, observationPayload, observationStatus) as unknown as typeof fetch;
  const { container } = render(<SparringTelemetryPage />);

  const submit = await screen.findByRole('button', { name: 'Log This Session' });
  await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));

  fireEvent.submit(container.querySelector('form') as HTMLFormElement);
}

describe('sparring log submission status', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('a submission the server rejected entirely is not reported as saved', async () => {
    await renderAndSubmit(() => false);

    await screen.findByText(/Nothing saved/);
    expect(screen.queryByText(/Some of it saved/)).toBeNull();
    // The stamp is the athlete's only evidence a record exists, so it must not
    // move when no record was created.
    expect(screen.getByText('Nothing logged yet')).toBeTruthy();
  });

  test('a submission the server partly accepted is reported as partial and stamped', async () => {
    await renderAndSubmit((index) => index > 0);

    await screen.findByText(/Some of it saved, some did not/);
    expect(screen.queryByText('Nothing logged yet')).toBeNull();
  });

  test('a fully accepted submission is reported as saved and stamped', async () => {
    await renderAndSubmit(() => true);

    await screen.findByText('Saved to your training record.');
    expect(screen.queryByText('Nothing logged yet')).toBeNull();
  });

  // Lane P22b (Overwatch Q2/Q8). A USA Boxing medical restriction refuses the
  // contact numbers and the rest saves: the athlete is told that, in the
  // server's words, and not told to check their connection.
  test('contact numbers refused for a medical restriction are named as such; the rest is kept', async () => {
    const refusal = 'Not saved: A USA Boxing medical restriction is on file for this member. No sparring until the minimum end date (2026-12-01) has passed.';
    await renderAndSubmit(
      (index) => index !== 0,
      (index) => (index === 0 ? { code: 'MEDICAL_RESTRICTION', error: refusal } : {}),
      (index) => (index === 0 ? 403 : 200),
    );
    const status = await screen.findByText(/The contact numbers were not saved/);
    expect(status.textContent).toContain('do not put it in again');
    expect(status.textContent).toContain('2026-12-01');
    expect(status.textContent).not.toContain('Not saved:');
    expect(screen.queryByText(/check your connection/)).toBeNull();
  });

  test('a save that carries the restriction note shows it after the saved line', async () => {
    const message = 'A USA Boxing medical restriction is on file for this member.';
    await renderAndSubmit(() => true, (index) => (index === 0 ? { medical_restriction_note: { message } } : {}));
    const status = await screen.findByText(/Saved to your training record\./);
    expect(status.textContent).toContain(message);
  });

  // Nothing reads ordinary sparring observations back out: the results
  // endpoint has no client caller, and no coach surface or SHADOW context
  // queries shadow_formula_observations. Until one exists, no athlete-facing
  // text on this page may tell a child a coach sees or reads what they
  // logged. The one legitimate exception is the safety-review branch ("your
  // coach has been asked to look at it"), which a flagged near miss really
  // does back -- and it renders only when the safety gate raised it, not on
  // an ordinary save.
  test('a raised safety review tells the athlete a coach has been asked to look', async () => {
    // The one coach claim this page is allowed to make, because it is backed:
    // missing clearance or contact-during-hold files a flagged near miss a
    // coach really receives. This drives the branch with a real payload --
    // the harness default of {} means no other test can reach it, so without
    // this pin the entire safety message was deletable with the suite green.
    await renderAndSubmit(() => true, (index) => (index === 0 ? { safetyReview: { raised: true } } : {}));

    const status = await screen.findByText(/your coach has been asked to look at it/);
    expect(status.textContent).toContain('no current medical clearance');
    expect(status.textContent).toContain('do not put it in again');
    // And it must not fall through to the ordinary wording.
    expect(screen.queryByText('Saved to your training record.')).toBeNull();
  });

  test('a safety-review lesson from the server is shown to the athlete verbatim', async () => {
    await renderAndSubmit(() => true, () => ({ safetyReview: { raised: true, lesson: 'Contact stays off until a coach clears it.' } }));

    const status = await screen.findByText(/your coach has been asked to look at it/);
    expect(status.textContent).toContain('Contact stays off until a coach clears it.');
  });

  test('an ordinary save claims no coach visibility anywhere on the page', async () => {
    await renderAndSubmit(() => true);

    await screen.findByText('Saved to your training record.');
    expect(screen.queryByText(/coach sees/i)).toBeNull();
    expect(screen.queryByText(/coach reads/i)).toBeNull();
    expect(screen.queryByText(/hand your coach/i)).toBeNull();
    expect(screen.queryByText(/coach should know/i)).toBeNull();
    expect(screen.queryByText(/coach may not see/i)).toBeNull();
  });

  // The rounds field is TOTAL session rounds. Sending it as 'contact_rounds'
  // for a contact level of 0 ('None') told the safety gate that a bag-work
  // session was six rounds of contact -- filing a contact-without-clearance
  // flag against an athlete who honestly reported that no contact occurred.
  test('a zero-contact session submits neither contact_level nor contact_rounds', async () => {
    global.fetch = mockFetch(() => true) as unknown as typeof fetch;
    submittedObservations.length = 0;
    const { container } = render(<SparringTelemetryPage />);

    const submit = await screen.findByRole('button', { name: 'Log This Session' });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));

    fireEvent.change(screen.getByLabelText('Rounds you finished'), { target: { value: '6' } });
    fireEvent.click(screen.getByLabelText('None'));
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);

    await waitFor(() => expect(submittedObservations.length).toBeGreaterThan(0));
    const kinds = submittedObservations.map((observation) => observation.kind);
    expect(kinds).not.toContain('contact_level');
    expect(kinds).not.toContain('contact_rounds');
    // The non-contact observations still go through -- the session itself is
    // still a record worth keeping.
    expect(kinds).toContain('punch_attempted');
    expect(kinds).toContain('focus_achieved');
  });

  test('a contact session still submits the contact pair, with the rounds', async () => {
    global.fetch = mockFetch(() => true) as unknown as typeof fetch;
    submittedObservations.length = 0;
    const { container } = render(<SparringTelemetryPage />);

    const submit = await screen.findByRole('button', { name: 'Log This Session' });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));

    fireEvent.change(screen.getByLabelText('Rounds you finished'), { target: { value: '4' } });
    fireEvent.click(screen.getByLabelText('Light'));
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);

    await waitFor(() => expect(submittedObservations.length).toBeGreaterThan(0));
    expect(submittedObservations.find((observation) => observation.kind === 'contact_level')?.value).toBe(1);
    expect(submittedObservations.find((observation) => observation.kind === 'contact_rounds')?.value).toBe(4);
  });

  test('a contact level with the rounds box blank sends the level, and contact rounds blank (null)', async () => {
    global.fetch = mockFetch(() => true) as unknown as typeof fetch;
    submittedObservations.length = 0;
    const { container } = render(<SparringTelemetryPage />);

    const submit = await screen.findByRole('button', { name: 'Log This Session' });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(screen.getByLabelText('Moderate'));
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);

    await waitFor(() => expect(submittedObservations.length).toBeGreaterThan(0));
    expect(submittedObservations.filter((observation) => observation.kind === 'contact_level')
      .map((observation) => observation.value)).toEqual([2]);
    expect(submittedObservations.filter((observation) => observation.kind === 'contact_rounds')
      .map((observation) => observation.value)).toEqual([null]);
  });

  /* OD-2026-12-02-005 item 7: an untouched box is unknown, not zero. Before
     this, an untouched form saved 6 rounds of Light contact and 0 thrown,
     landed and taken -- numbers the athlete never gave. */
  describe('an untouched box is sent blank (null), never as a number (OD-2026-12-02-005 item 7)', () => {
    async function renderAndSubmitWith(fill: (container: HTMLElement) => void = () => {}) {
      global.fetch = mockFetch(() => true) as unknown as typeof fetch;
      submittedObservations.length = 0;
      const { container } = render(<SparringTelemetryPage />);
      const submit = await screen.findByRole('button', { name: 'Log This Session' });
      await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
      fill(container);
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await waitFor(() => expect(submittedObservations.length).toBeGreaterThan(0));
    }
    const sent = (kind: string) => submittedObservations.filter((observation) => observation.kind === kind
      && (observation.dimensions as Record<string, unknown>).scope !== 'session_total'
      && (observation.dimensions as Record<string, unknown>).fieldKey === undefined);

    test('untouched, the per-type counts, rounds and contact are each sent once, as null', async () => {
      await renderAndSubmitWith();

      for (const kind of ['punch_attempted', 'punch_absorbed', 'contact_level', 'contact_rounds']) {
        expect(sent(kind).map((observation) => observation.value)).toEqual([null]);
      }
      // The per-type landed count, not the whole-session one beside it.
      const perTypeLanded = submittedObservations.filter((observation) => observation.kind === 'punch_landed'
        && (observation.dimensions as Record<string, unknown>).punchType !== undefined);
      expect(perTypeLanded.map((observation) => observation.value)).toEqual([null]);
      expect(submittedObservations.filter((observation) => observation.kind === 'round_count')
        .map((observation) => observation.value)).toEqual([null]);
      // Nothing submitted carries a number the athlete did not give.
      expect(submittedObservations
        .filter((observation) => observation.value !== null)).toEqual([]);
    });

    test('the focus box, untouched, sends null', async () => {
      await renderAndSubmitWith();
      expect(sent('focus_achieved').map((observation) => observation.value)).toEqual([null]);
    });

    test('the focus box, ticked, sends 1', async () => {
      await renderAndSubmitWith(() => {
        fireEvent.click(screen.getByLabelText('I did the thing we were working on'));
      });
      expect(sent('focus_achieved').map((observation) => observation.value)).toEqual([1]);
    });

    test('untouched, the side panel says "Not set" for rounds and contact', async () => {
      await renderAndSubmitWith();
      expect(screen.getAllByText('Not set')).toHaveLength(2);
    });

    test('a typed 0 is sent as 0', async () => {
      await renderAndSubmitWith(() => {
        fireEvent.change(screen.getByLabelText('Thrown'), { target: { value: '0' } });
        fireEvent.change(screen.getByLabelText('Landed'), { target: { value: '0' } });
        fireEvent.change(screen.getByLabelText('Punches you took'), { target: { value: '0' } });
      });

      expect(sent('punch_attempted').map((observation) => observation.value)).toEqual([0]);
      expect(sent('punch_absorbed').map((observation) => observation.value)).toEqual([0]);
      const perTypeLanded = submittedObservations.filter((observation) => observation.kind === 'punch_landed'
        && (observation.dimensions as Record<string, unknown>).punchType !== undefined);
      expect(perTypeLanded.map((observation) => observation.value)).toEqual([0]);
    });

    test('a blank never stops a save; checks run only on numbers entered', async () => {
      // Landed typed, thrown left blank: no "land more than you threw".
      await renderAndSubmitWith(() => {
        fireEvent.change(screen.getByLabelText('Landed'), { target: { value: '5' } });
      });
      expect(screen.queryByText(/cannot land more than you threw/)).toBeNull();
    });

    test('landing more than thrown is still refused when both are typed', async () => {
      global.fetch = mockFetch(() => true) as unknown as typeof fetch;
      submittedObservations.length = 0;
      const { container } = render(<SparringTelemetryPage />);
      const submit = await screen.findByRole('button', { name: 'Log This Session' });
      await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
      fireEvent.change(screen.getByLabelText('Thrown'), { target: { value: '3' } });
      fireEvent.change(screen.getByLabelText('Landed'), { target: { value: '5' } });
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);

      expect(await screen.findByText(/cannot land more than you threw/)).toBeTruthy();
      expect(submittedObservations).toEqual([]);
    });

    test('a typed count that is not a whole number is refused, a typed rounds outside 1-12 too', async () => {
      global.fetch = mockFetch(() => true) as unknown as typeof fetch;
      submittedObservations.length = 0;
      const { container } = render(<SparringTelemetryPage />);
      const submit = await screen.findByRole('button', { name: 'Log This Session' });
      await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));

      fireEvent.change(screen.getByLabelText('Punches you took'), { target: { value: '2.5' } });
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      expect(await screen.findByText('Counts are whole numbers, 0 or more.')).toBeTruthy();

      // A negative count used to be clamped to 0 as it was typed; it is now
      // refused rather than turned into a 0 nobody gave.
      fireEvent.change(screen.getByLabelText('Punches you took'), { target: { value: '' } });
      fireEvent.change(screen.getByLabelText('Thrown'), { target: { value: '-1' } });
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      expect(await screen.findByText('Counts are whole numbers, 0 or more.')).toBeTruthy();

      fireEvent.change(screen.getByLabelText('Thrown'), { target: { value: '' } });
      fireEvent.change(screen.getByLabelText('Rounds you finished'), { target: { value: '13' } });
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      expect(await screen.findByText('Rounds you finished has to be between 1 and 12.')).toBeTruthy();
      expect(submittedObservations).toEqual([]);
    });

    test('"Punches you took" says what counts, on screen and tied to the box', async () => {
      await renderAndSubmitWith();
      const line = screen.getByText('Every punch that touched you, blocked and glancing ones included.');
      expect(screen.getByLabelText('Punches you took').getAttribute('aria-describedby')).toBe(line.id);
    });

    test('the four contact choices start with none picked', async () => {
      await renderAndSubmitWith();
      for (const label of ['None', 'Light', 'Moderate', 'Heavy']) {
        expect((screen.getByLabelText(label) as HTMLInputElement).checked).toBe(false);
      }
    });
  });

  // Every field on this form is submitted as a typed observation, and the API
  // rejects an unknown kind or unit outright -- so a term the server does not
  // share is a whole field silently lost, not a degraded one.
  test('every observation submitted uses vocabulary the observations API accepts', async () => {
    global.fetch = mockFetch(() => true) as unknown as typeof fetch;
    submittedObservations.length = 0;
    const { container } = render(<SparringTelemetryPage />);

    const submit = await screen.findByRole('button', { name: 'Log This Session' });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));

    fireEvent.change(screen.getByLabelText('Your weight (kg, if you want)'), { target: { value: '61.5' } });
    fireEvent.change(screen.getByLabelText('Notes on how it went'), { target: { value: 'Right wrist sore.' } });
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);

    await waitFor(() => expect(submittedObservations.length).toBeGreaterThan(0));
    expect(submittedObservations.map((observation) => observation.kind)).toContain('recovery_notes');
    for (const observation of submittedObservations) {
      expect(OBSERVATION_KINDS).toContain(observation.kind);
      expect(FORMULA_UNITS).toContain(observation.unit);
      const notes = (observation.dimensions as { notes?: string } | undefined)?.notes;
      if (typeof notes === 'string') {
        expect(notes.length).toBeLessThanOrEqual(300);
      }
    }
  });
});


/*
 * THE COACH PATH, WHICH DID NOT WORK.
 * -----------------------------------
 *
 * The page has admitted 'coach' and 'admin' since it gained its role gate, the
 * observations route has accepted a coach submission for an authorized athlete
 * for just as long, and the page's own comment calls a coach logging on a
 * shared tablet "a real path, not a leftover". It was not one: the subject came
 * from payload.athlete_id, a coach's session carries none, so the submit button
 * was disabled forever with nothing on screen saying why.
 *
 * Reproduced before the fix (a coach session, button never enabled), which is
 * what these now hold shut. The server side is unchanged and is NOT what these
 * test: assertActorCanAccessAthlete was always correct, and the route tests in
 * app/api/pilot/coach/athletes cover which athletes reach the picker at all.
 * What is pinned here is that the page never composes an athlete id of its own.
 */
const COACH_ROSTER_PATH = '/api/pilot/coach/athletes';

interface StaffMocks {
  readonly role?: string;
  readonly rosterOk?: boolean;
  readonly roster?: Array<{ athlete_id: string; full_name: string }>;
}

function mockStaffFetch(options: StaffMocks = {}) {
  const roster = options.roster ?? [{ athlete_id: 'ath-rosa', full_name: 'Rosa Delgado' }];
  return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith(SESSION_PATH)) {
      // Exactly what the real route sends a coach: authenticated, a role, and
      // athlete_id null, because a coach is not an athlete.
      return {
        ok: true,
        json: async () => ({
          authenticated: true,
          role: options.role ?? 'coach',
          account_id: 'acct-coach-a',
          athlete_id: null,
        }),
      } as Response;
    }
    if (url.includes(COACH_ROSTER_PATH)) {
      return {
        ok: options.rosterOk ?? true,
        json: async () => ({ ok: true, items: roster }),
      } as Response;
    }
    if (typeof init?.body === 'string') {
      submittedObservations.push(JSON.parse(init.body) as Record<string, unknown>);
    }
    return { ok: true, json: async () => ({}) } as Response;
  });
}

async function renderAsStaff(options: StaffMocks = {}) {
  submittedObservations.length = 0;
  const fetchMock = mockStaffFetch(options);
  global.fetch = fetchMock as unknown as typeof fetch;
  const view = render(<SparringTelemetryPage />);
  // The picker is the signal that the staff branch resolved.
  await screen.findByLabelText('Which athlete is this for');
  return { ...view, fetchMock };
}

describe('the medical restriction notice (P22c)', () => {
  test('is mounted for the boxer whose log it is', async () => {
    global.fetch = mockFetch(() => true) as unknown as typeof fetch;
    render(<SparringTelemetryPage />);
    expect(await screen.findByTestId('medical-restriction-notice-mount')).toBeTruthy();
  });

  test('is not mounted for a coach entering for an athlete', async () => {
    await renderAsStaff();
    expect(screen.queryByTestId('medical-restriction-notice-mount')).toBeNull();
  });
});

describe('a coach logging a session for an athlete', () => {
  test('can open the log and is offered the athletes they are authorized for', async () => {
    await renderAsStaff({
      roster: [
        { athlete_id: 'ath-rosa', full_name: 'Rosa Delgado' },
        { athlete_id: 'ath-marcus', full_name: 'Marcus Webb' },
      ],
    });

    const picker = screen.getByLabelText('Which athlete is this for') as HTMLSelectElement;
    const options = Array.from(picker.options).map((option) => option.value).filter(Boolean);
    expect(options).toEqual(['ath-rosa', 'ath-marcus']);
  });

  test('the picker is populated from the access contract, not from the whole-gym roster', async () => {
    // /api/pilot/athletes/list answers a coach with EVERY athlete in the
    // organization (a display projection with field redaction). If this page
    // ever reads it for the picker, the coach is offered children the server
    // will refuse and the refusal arrives after the session is typed in.
    const { fetchMock } = await renderAsStaff();

    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.includes(COACH_ROSTER_PATH))).toBe(true);
    expect(urls.some((url) => url.includes('/api/pilot/athletes/list'))).toBe(false);
  });

  test('cannot submit until an athlete is chosen, and is told which is missing', async () => {
    const { container } = await renderAsStaff();

    const submit = screen.getByRole('button', { name: 'Log This Session' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(screen.getByRole('status').textContent)
      .toMatch(/Choose which athlete this session is for/i));
    // The old copy sent a coach who had simply not picked anybody to the login
    // screen to fix a dropdown.
    expect(screen.getByRole('status').textContent).not.toMatch(/not signed in/i);
    expect(submittedObservations).toHaveLength(0);
  });

  test('submits for the chosen athlete, and for no other', async () => {
    const { container } = await renderAsStaff({
      roster: [
        { athlete_id: 'ath-rosa', full_name: 'Rosa Delgado' },
        { athlete_id: 'ath-marcus', full_name: 'Marcus Webb' },
      ],
    });

    fireEvent.change(screen.getByLabelText('Which athlete is this for'), { target: { value: 'ath-marcus' } });
    const submit = screen.getByRole('button', { name: 'Log This Session' }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));

    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(submittedObservations.length).toBeGreaterThan(0));

    const subjects = new Set(submittedObservations.map((observation) => observation.athleteId));
    expect(subjects).toEqual(new Set(['ath-marcus']));
  });

  test('no athlete id the server did not offer can be submitted', async () => {
    // The control is a <select> over server-returned options, so there is no
    // free-text path for an arbitrary id. Setting a value that is not an
    // option leaves the selection empty rather than adopting it.
    const { container } = await renderAsStaff({ roster: [{ athlete_id: 'ath-rosa', full_name: 'Rosa Delgado' }] });

    const picker = screen.getByLabelText('Which athlete is this for') as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: 'ath-not-mine' } });

    expect(picker.value).not.toBe('ath-not-mine');
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(screen.getByRole('status').textContent)
      .toMatch(/Choose which athlete this session is for/i));
    expect(submittedObservations).toHaveLength(0);
  });

  test('no organization id is sent with the observation, ever', async () => {
    // Organization scope is resolved server-side from the session. A client
    // that offered one would be offering a scope to widen.
    const { container } = await renderAsStaff();

    fireEvent.change(screen.getByLabelText('Which athlete is this for'), { target: { value: 'ath-rosa' } });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Log This Session' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(submittedObservations.length).toBeGreaterThan(0));

    for (const observation of submittedObservations) {
      expect(Object.keys(observation)).not.toContain('organizationId');
      expect(Object.keys(observation)).not.toContain('organization_id');
    }
  });

  test('a failed roster read is not rendered as "you have no athletes"', async () => {
    await renderAsStaff({ rosterOk: false });

    expect(screen.getByText(/could not be loaded/i)).toBeTruthy();
    expect(screen.queryByText(/no active athletes in your gym/i)).toBeNull();
    expect((screen.getByRole('button', { name: 'Log This Session' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('a coach with genuinely no assigned athletes is told that, distinctly', async () => {
    await renderAsStaff({ roster: [] });

    expect(screen.getByText(/no active athletes in your gym/i)).toBeTruthy();
    expect(screen.queryByText(/could not be loaded/i)).toBeNull();
  });

  test('the safety-review branch still reaches a coach, in the coach\'s own words', async () => {
    // Contact logged for an athlete with no current medical clearance raises a
    // review server-side. The record is kept deliberately; the person who
    // typed it must be told, whoever they are.
    submittedObservations.length = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, role: 'coach', account_id: 'acct-coach-a', athlete_id: null }) } as Response;
      }
      if (url.includes(COACH_ROSTER_PATH)) {
        return { ok: true, json: async () => ({ ok: true, items: [{ athlete_id: 'ath-rosa', full_name: 'Rosa Delgado' }] }) } as Response;
      }
      if (typeof init?.body === 'string') {
        submittedObservations.push(JSON.parse(init.body) as Record<string, unknown>);
      }
      return {
        ok: true,
        json: async () => ({ safetyReview: { raised: true, lesson: 'A current clearance is filed at the front desk.' } }),
      } as Response;
    }) as unknown as typeof fetch;

    const { container } = render(<SparringTelemetryPage />);
    await screen.findByLabelText('Which athlete is this for');
    fireEvent.change(screen.getByLabelText('Which athlete is this for'), { target: { value: 'ath-rosa' } });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Log This Session' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);

    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/no current medical clearance/i));
    expect(screen.getByRole('status').textContent).toMatch(/A current clearance is filed at the front desk\./);
  });

  test('a saved session is not described to a coach as their own record', async () => {
    const { container } = await renderAsStaff({ roster: [{ athlete_id: 'ath-rosa', full_name: 'Rosa Delgado' }] });

    fireEvent.change(screen.getByLabelText('Which athlete is this for'), { target: { value: 'ath-rosa' } });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Log This Session' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);

    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Saved to Rosa Delgado's training record/i));
    expect(screen.getByRole('status').textContent).not.toMatch(/Saved to your training record/i);
  });

  test('an organization admin gets the same picker', async () => {
    // The role gate and the observations route both admit this role, and
    // /api/pilot/coach/athletes answers it with the organization's athletes.
    await renderAsStaff({ role: 'organization_admin' });

    expect(screen.getByLabelText('Which athlete is this for')).toBeTruthy();
  });

  test('an athlete still logs their own session, with no picker at all', async () => {
    global.fetch = mockFetch(() => true);
    render(<SparringTelemetryPage />);

    const submit = await screen.findByRole('button', { name: 'Log This Session' });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByLabelText('Which athlete is this for')).toBeNull();
  });

  test('a session read that fails leaves the page inert rather than guessing a role', async () => {
    // Neither an athlete's own log nor a coach's picker: nothing is known
    // about who is holding the page, so nothing is offered.
    global.fetch = jest.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch;
    render(<SparringTelemetryPage />);

    const submit = await screen.findByRole('button', { name: 'Log This Session' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByLabelText('Which athlete is this for')).toBeNull();
  });
});

// FIX A NUMBER (lane L50). A mistyped count could only be corrected by an API
// call with hand-copied observation ids; nothing on this page sent the
// correction the observations route has always accepted. These pin that the
// page now does, one correction per changed number, each replacing the exact
// observation it showed, in order.
describe('fix a number', () => {
  const ENTRY = {
    contextId: 'sparring_1000',
    observedAt: '2026-10-17T15:00:00.000Z',
    observations: [
      { observationId: 'obs-taken', kind: 'punch_absorbed', value: 3, unit: 'count', dimensions: { opponentStance: 'Orthodox' }, observedAt: '2026-10-17T15:00:00.000Z' },
      { observationId: 'obs-thrown', kind: 'punch_attempted', value: 10, unit: 'count', dimensions: { punchType: 'Jab' }, observedAt: '2026-10-17T15:00:00.000Z' },
      { observationId: 'obs-landed', kind: 'punch_landed', value: 5, unit: 'count', dimensions: { punchType: 'Jab' }, observedAt: '2026-10-17T15:00:00.000Z' },
    ],
  };

  const gets: string[] = [];
  const posts: Array<Record<string, unknown>> = [];

  function mockFixFetch() {
    gets.length = 0;
    posts.length = 0;
    return jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(SESSION_PATH)) {
        return {
          ok: true,
          json: async () => ({ authenticated: true, role: 'athlete', account_id: 'acct-athlete-001', athlete_id: 'athlete-001' }),
        } as Response;
      }
      if (init?.method === 'GET') {
        gets.push(String(input));
        return { ok: true, json: async () => ({ ok: true, entries: [ENTRY] }) } as Response;
      }
      posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return { ok: true, json: async () => ({ ok: true }) } as Response;
    });
  }

  async function openFix() {
    global.fetch = mockFixFetch() as unknown as typeof fetch;
    render(<SparringTelemetryPage />);
    // Re-queried: the section remounts once the athlete is known (it is keyed
    // by athlete), so a node found before that is not the one on screen.
    const show = () => screen.getByRole('button', { name: 'Show recent entries' }) as HTMLButtonElement;
    await waitFor(() => expect(show().disabled).toBe(false));
    fireEvent.click(show());
    const section = screen.getByRole('region', { name: 'Fix a number' });
    fireEvent.click(await within(section).findByRole('button', { name: 'Fix' }));
    return section;
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('lists the athlete\'s own recent entries from the observations route', async () => {
    await openFix();
    expect(gets).toEqual([expect.stringContaining('/api/pilot/shadow/formulas/observations?athlete_id=athlete-001')]);
  });

  test('two changed numbers post two corrections, in order, each superseding what was shown', async () => {
    const section = await openFix();
    fireEvent.change(within(section).getByLabelText('Thrown'), { target: { value: '8' } });
    fireEvent.change(within(section).getByLabelText('Landed'), { target: { value: '4' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Save fix' }));

    await within(section).findByText(/Fixed\./);
    expect(posts).toEqual([
      expect.objectContaining({
        athleteId: 'athlete-001',
        contextId: 'sparring_1000',
        kind: 'punch_attempted',
        value: 8,
        unit: 'count',
        dimensions: { punchType: 'Jab' },
        observedAt: '2026-10-17T15:00:00.000Z',
        supersedesObservationId: 'obs-thrown',
        idempotencyKey: 'sparring_1000-punch_attempted-fix-obs-thrown',
      }),
      expect.objectContaining({
        kind: 'punch_landed',
        value: 4,
        supersedesObservationId: 'obs-landed',
      }),
    ]);
    // The list is read again, so what is shown is what is on record.
    expect(gets).toHaveLength(2);
  });

  test('a coach who switches athletes never sees the previous athlete late-arriving entries', async () => {
    let releaseEntries: () => void = () => {};
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, role: 'coach', account_id: 'acct-coach-001' }) } as Response;
      }
      if (url.includes('/api/pilot/coach/athletes')) {
        return {
          ok: true,
          json: async () => ({ items: [
            { athlete_id: 'ath-a', full_name: 'Athlete A' },
            { athlete_id: 'ath-b', full_name: 'Athlete B' },
          ] }),
        } as Response;
      }
      if (init?.method === 'GET' && url.includes('athlete_id=ath-a')) {
        await new Promise<void>((resolve) => { releaseEntries = resolve; });
        return { ok: true, json: async () => ({ ok: true, entries: [ENTRY] }) } as Response;
      }
      return { ok: true, json: async () => ({ ok: true, entries: [] }) } as Response;
    }) as unknown as typeof fetch;
    render(<SparringTelemetryPage />);

    const picker = await screen.findByLabelText('Which athlete is this for');
    await waitFor(() => expect((picker as HTMLSelectElement).disabled).toBe(false));
    fireEvent.change(picker, { target: { value: 'ath-a' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show recent entries' }));
    fireEvent.change(picker, { target: { value: 'ath-b' } });
    releaseEntries();

    const section = screen.getByRole('region', { name: 'Fix a number' });
    await waitFor(() => expect(within(section).queryByText('Loading…')).toBeNull());
    expect(within(section).queryByRole('button', { name: 'Fix' })).toBeNull();
  });

  test('a correction that raises a safety review says so', async () => {
    const section = await openFix();
    (global.fetch as jest.Mock).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') return { ok: true, json: async () => ({ ok: true, entries: [ENTRY] }) } as Response;
      return { ok: true, json: async () => ({ ok: true, safetyReview: { raised: true, lesson: 'Clearance first.' } }) } as Response;
    });
    fireEvent.change(within(section).getByLabelText('Punches taken'), { target: { value: '4' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Save fix' }));

    const status = await within(section).findByText(/your coach has been asked to look at it/);
    expect(status.textContent).toContain('Fixed.');
    expect(status.textContent).toContain('Clearance first.');
  });

  test('landing more than thrown is refused before anything is sent', async () => {
    const section = await openFix();
    fireEvent.change(within(section).getByLabelText('Landed'), { target: { value: '11' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Save fix' }));

    await within(section).findByText(/cannot land more than you threw/);
    expect(posts).toEqual([]);
  });
});

// WHOLE SESSION (Jason 2026-10-17, "B: Longer sparring form"; copy accepted by
// Overwatch). Optional boxes: blank sends nothing, filled sends the counts the
// MVP-02/04/05 detectors read, tagged as whole-session so they never collide
// with the per-type numbers above.
describe('whole session boxes', () => {
  async function renderFillAndSubmit(fill: Record<string, string>) {
    submittedObservations.length = 0;
    global.fetch = mockFetch(() => true) as unknown as typeof fetch;
    const { container } = render(<SparringTelemetryPage />);
    const submit = await screen.findByRole('button', { name: 'Log This Session' });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
    for (const [label, value] of Object.entries(fill)) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
  }

  const kinds = () => submittedObservations.map((item) => item.kind);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('left blank, each box is sent empty (null) with its fieldKey; rounds still go', async () => {
    // A blank is a gap data completeness (MVP-10) counts (Overwatch QD3); the
    // detector never reads a null as a value for MVP-02/04/05.
    await renderFillAndSubmit({});
    await screen.findByText('Saved to your training record.');
    const boxes = submittedObservations
      .filter((item) => typeof (item.dimensions as Record<string, unknown>)?.fieldKey === 'string')
      .map((item) => [item.kind, item.value, (item.dimensions as Record<string, unknown>).fieldKey]);
    expect(boxes.sort()).toEqual([
      ['active_time', null, 'minutes_worked'],
      ['punch_count', null, 'all_thrown'],
      ['punch_landed', null, 'all_landed'],
    ]);
    expect(kinds()).toContain('round_count');
  });

  test('filled in, each box is sent tagged as the whole session, with rounds beside all thrown', async () => {
    await renderFillAndSubmit({
      'Rounds you finished': '6',
      'All punches thrown': '90',
      'All punches landed': '30',
      'Minutes of actual work': '12',
    });
    await screen.findByText('Saved to your training record.');
    const whole = submittedObservations.filter((item) => (
      (item.dimensions as Record<string, unknown>)?.scope === 'session_total'
    ));
    expect(whole.map((item) => [item.kind, item.value, item.unit]).sort()).toEqual([
      ['active_time', 12, 'minutes'],
      ['punch_count', 90, 'count'],
      ['punch_landed', 30, 'count'],
      ['round_count', 6, 'count'],
    ]);
    // Two punch_landed in one context need two idempotency keys.
    const landedKeys = submittedObservations
      .filter((item) => item.kind === 'punch_landed')
      .map((item) => item.idempotencyKey);
    expect(new Set(landedKeys).size).toBe(2);
  });

  test.each([
    [{ 'All punches thrown': '10', 'All punches landed': '11' }, "All punches landed can't be more than all punches thrown"],
    [{ 'Thrown': '20', 'All punches thrown': '10' }, "All punches thrown can't be fewer than the jabs you threw above"],
    [{ 'Thrown': '10', 'Landed': '5', 'All punches landed': '4' }, "All punches landed can't be fewer than the jabs you landed above"],
    [{ 'Minutes of actual work': '0' }, 'Minutes of actual work has to be between 1 and 120'],
    [{ 'Minutes of actual work': '121' }, 'Minutes of actual work has to be between 1 and 120'],
  ])('refuses %j before anything is sent', async (fill, message) => {
    await renderFillAndSubmit(fill as Record<string, string>);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain(message));
    expect(submittedObservations).toEqual([]);
  });
});

describe('fix a number, whole-session counts', () => {
  test('an entry with both landed counts offers both, and fixing the total replaces the total', async () => {
    const entry = {
      contextId: 'sparring_1000',
      observedAt: '2026-10-17T15:00:00.000Z',
      observations: [
        { observationId: 'obs-thrown', kind: 'punch_attempted', value: 10, unit: 'count', dimensions: { punchType: 'Jab' }, observedAt: '2026-10-17T15:00:00.000Z' },
        { observationId: 'obs-landed', kind: 'punch_landed', value: 5, unit: 'count', dimensions: { punchType: 'Jab' }, observedAt: '2026-10-17T15:00:00.000Z' },
        { observationId: 'obs-all-landed', kind: 'punch_landed', value: 12, unit: 'count', dimensions: { scope: 'session_total' }, observedAt: '2026-10-17T15:00:00.000Z' },
        { observationId: 'obs-all-thrown', kind: 'punch_count', value: 40, unit: 'count', dimensions: { scope: 'session_total' }, observedAt: '2026-10-17T15:00:00.000Z' },
      ],
    };
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, role: 'athlete', athlete_id: 'athlete-001' }) } as Response;
      }
      if (init?.method === 'GET') return { ok: true, json: async () => ({ ok: true, entries: [entry] }) } as Response;
      posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return { ok: true, json: async () => ({ ok: true }) } as Response;
    }) as unknown as typeof fetch;
    render(<SparringTelemetryPage />);
    const show = () => screen.getByRole('button', { name: 'Show recent entries' }) as HTMLButtonElement;
    await waitFor(() => expect(show().disabled).toBe(false));
    fireEvent.click(show());
    const section = screen.getByRole('region', { name: 'Fix a number' });
    fireEvent.click(await within(section).findByRole('button', { name: 'Fix' }));

    expect((within(section).getByLabelText('Landed') as HTMLInputElement).value).toBe('5');
    expect((within(section).getByLabelText('All punches landed') as HTMLInputElement).value).toBe('12');
    fireEvent.change(within(section).getByLabelText('All punches landed'), { target: { value: '14' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Save fix' }));

    await within(section).findByText(/Fixed\./);
    expect(posts).toEqual([expect.objectContaining({
      kind: 'punch_landed',
      value: 14,
      dimensions: { scope: 'session_total' },
      supersedesObservationId: 'obs-all-landed',
    })]);
  });
});

describe('whole session review fixes', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  // A blank rounds box is unknown, sent as null like every blank box
  // (OD-2026-12-02-005 item 7), so Fix a number can fill it in later. Before
  // that, a cleared box read as 0 and no round count was sent at all.
  test('a cleared rounds box sends the round count blank (null)', async () => {
    submittedObservations.length = 0;
    global.fetch = mockFetch(() => true) as unknown as typeof fetch;
    const { container } = render(<SparringTelemetryPage />);
    const submit = await screen.findByRole('button', { name: 'Log This Session' });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('Rounds you finished'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Rounds you finished'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('All punches thrown'), { target: { value: '40' } });
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);

    await screen.findByText('Saved to your training record.');
    const kinds = submittedObservations.map((item) => item.kind);
    expect(kinds).toContain('punch_count');
    expect(submittedObservations.filter((item) => item.kind === 'round_count').map((item) => item.value)).toEqual([null]);
  });

  test('a fix makes the same whole-session checks the log does, and rounds can be fixed', async () => {
    const entry = {
      contextId: 'sparring_1000',
      observedAt: '2026-10-17T15:00:00.000Z',
      observations: [
        { observationId: 'obs-thrown', kind: 'punch_attempted', value: 10, unit: 'count', dimensions: { punchType: 'Jab' }, observedAt: '2026-10-17T15:00:00.000Z' },
        { observationId: 'obs-landed', kind: 'punch_landed', value: 5, unit: 'count', dimensions: { punchType: 'Jab' }, observedAt: '2026-10-17T15:00:00.000Z' },
        { observationId: 'obs-all-landed', kind: 'punch_landed', value: 12, unit: 'count', dimensions: { scope: 'session_total' }, observedAt: '2026-10-17T15:00:00.000Z' },
        { observationId: 'obs-all-thrown', kind: 'punch_count', value: 40, unit: 'count', dimensions: { scope: 'session_total' }, observedAt: '2026-10-17T15:00:00.000Z' },
        { observationId: 'obs-rounds', kind: 'round_count', value: 6, unit: 'count', dimensions: { scope: 'session_total' }, observedAt: '2026-10-17T15:00:00.000Z' },
      ],
    };
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, role: 'athlete', athlete_id: 'athlete-001' }) } as Response;
      }
      if (init?.method === 'GET') return { ok: true, json: async () => ({ ok: true, entries: [entry] }) } as Response;
      posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return { ok: true, json: async () => ({ ok: true }) } as Response;
    }) as unknown as typeof fetch;
    render(<SparringTelemetryPage />);
    const show = () => screen.getByRole('button', { name: 'Show recent entries' }) as HTMLButtonElement;
    await waitFor(() => expect(show().disabled).toBe(false));
    fireEvent.click(show());
    const section = screen.getByRole('region', { name: 'Fix a number' });
    fireEvent.click(await within(section).findByRole('button', { name: 'Fix' }));

    fireEvent.change(within(section).getByLabelText('All punches landed'), { target: { value: '3' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Save fix' }));
    await within(section).findByText(/All punches landed can't be fewer than the jabs you landed above/);
    expect(posts).toEqual([]);

    fireEvent.change(within(section).getByLabelText('All punches landed'), { target: { value: '12' } });
    fireEvent.change(within(section).getByLabelText('Rounds you finished'), { target: { value: '13' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Save fix' }));
    await within(section).findByText(/Rounds you finished has to be between 1 and 12/);
    expect(posts).toEqual([]);

    fireEvent.change(within(section).getByLabelText('Rounds you finished'), { target: { value: '5' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Save fix' }));
    await within(section).findByText(/Fixed\./);
    expect(posts).toEqual([expect.objectContaining({ kind: 'round_count', value: 5, supersedesObservationId: 'obs-rounds' })]);
  });
});

describe('fix a number, clearing a box (Codex review on #1729; OD-2026-12-02-005 item 7)', () => {
  // A cleared box is "not counted" on Fix a number as on the log. The per-type
  // counts used to keep their number when cleared; a blank is now unknown for
  // every box, so a cleared per-type box is replaced by null as well.
  test('a cleared whole-session box and a cleared per-type box are each replaced by null', async () => {
    const entry = {
      contextId: 'sparring_1000',
      observedAt: '2026-10-17T15:00:00.000Z',
      observations: [
        { observationId: 'obs-thrown', kind: 'punch_attempted', value: 10, unit: 'count', dimensions: { punchType: 'Jab' }, observedAt: '2026-10-17T15:00:00.000Z' },
        { observationId: 'obs-all-landed', kind: 'punch_landed', value: 12, unit: 'count', dimensions: { scope: 'session_total' }, observedAt: '2026-10-17T15:00:00.000Z' },
      ],
    };
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, role: 'athlete', athlete_id: 'athlete-001' }) } as Response;
      }
      if (init?.method === 'GET') return { ok: true, json: async () => ({ ok: true, entries: [entry] }) } as Response;
      posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return { ok: true, json: async () => ({ ok: true }) } as Response;
    }) as unknown as typeof fetch;
    render(<SparringTelemetryPage />);
    const show = () => screen.getByRole('button', { name: 'Show recent entries' }) as HTMLButtonElement;
    await waitFor(() => expect(show().disabled).toBe(false));
    fireEvent.click(show());
    const section = screen.getByRole('region', { name: 'Fix a number' });
    fireEvent.click(await within(section).findByRole('button', { name: 'Fix' }));

    fireEvent.change(within(section).getByLabelText('Thrown'), { target: { value: '' } });
    fireEvent.change(within(section).getByLabelText('All punches landed'), { target: { value: '' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Save fix' }));

    await within(section).findByText(/Fixed\./);
    expect(posts).toEqual([
      expect.objectContaining({
        kind: 'punch_attempted',
        value: null,
        dimensions: { punchType: 'Jab' },
        supersedesObservationId: 'obs-thrown',
      }),
      expect.objectContaining({
        kind: 'punch_landed',
        value: null,
        dimensions: { scope: 'session_total' },
        supersedesObservationId: 'obs-all-landed',
      }),
    ]);
  });

  test('"Punches taken" left blank on the log can be filled in later, and cleared again', async () => {
    const entry = {
      contextId: 'sparring_1000',
      observedAt: '2026-10-17T15:00:00.000Z',
      observations: [
        { observationId: 'obs-taken', kind: 'punch_absorbed', value: null, unit: 'count', dimensions: { opponentStance: 'Orthodox' }, observedAt: '2026-10-17T15:00:00.000Z' },
      ],
    };
    const posts: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, role: 'athlete', athlete_id: 'athlete-001' }) } as Response;
      }
      if (init?.method === 'GET') return { ok: true, json: async () => ({ ok: true, entries: [entry] }) } as Response;
      posts.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return { ok: true, json: async () => ({ ok: true }) } as Response;
    }) as unknown as typeof fetch;
    render(<SparringTelemetryPage />);
    const show = () => screen.getByRole('button', { name: 'Show recent entries' }) as HTMLButtonElement;
    await waitFor(() => expect(show().disabled).toBe(false));
    fireEvent.click(show());
    const section = screen.getByRole('region', { name: 'Fix a number' });
    // A blank reads as a dash, never as 0.
    expect(await within(section).findByText('Punches taken —')).toBeTruthy();
    fireEvent.click(within(section).getByRole('button', { name: 'Fix' }));

    expect((within(section).getByLabelText('Punches taken') as HTMLInputElement).value).toBe('');
    // Saving the blank as it was changes nothing.
    fireEvent.click(within(section).getByRole('button', { name: 'Save fix' }));
    await within(section).findByText('Nothing changed.');
    expect(posts).toEqual([]);

    fireEvent.change(within(section).getByLabelText('Punches taken'), { target: { value: '0' } });
    fireEvent.click(within(section).getByRole('button', { name: 'Save fix' }));
    await within(section).findByText(/Fixed\./);
    expect(posts).toEqual([expect.objectContaining({ kind: 'punch_absorbed', value: 0, supersedesObservationId: 'obs-taken' })]);
  });
});
