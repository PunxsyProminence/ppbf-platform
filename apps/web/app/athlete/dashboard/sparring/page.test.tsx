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

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import { formatGymDateTimeShort } from '@/src/lib/gymTime';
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

/* SPAR-3 PR b: an athlete's page reads partner_note_allowed once on load
   (GET observations, limit=1). The mocks answer that read here, "not allowed"
   unless a test says otherwise, so they keep counting only the reads and saves
   they were written for. */
function isPartnerFlagRead(input: RequestInfo | URL): boolean {
  const url = String(input);
  return url.includes('/api/pilot/shadow/formulas/observations?') && url.endsWith('&limit=1');
}
function partnerFlagAnswer(allowed = false): Response {
  return { ok: true, json: async () => ({ ok: true, partner_note_allowed: allowed, entries: [] }) } as Response;
}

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

    if (isPartnerFlagRead(input)) return partnerFlagAnswer();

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
    expect(screen.getByText('None found')).toBeTruthy();
    expect(screen.queryByText('Last saved')).toBeNull();
  });

  test('a submission the server partly accepted is reported as partial and stamped', async () => {
    await renderAndSubmit((index) => index > 0);

    await screen.findByText(/Some of it saved, some did not/);
    expect(screen.queryByText('None found')).toBeNull();
    expect(screen.getByText('Last saved')).toBeTruthy();
  });

  test('a fully accepted submission is reported as saved and stamped', async () => {
    await renderAndSubmit(() => true);

    await screen.findByText('Saved to your training record.');
    expect(screen.queryByText('None found')).toBeNull();
    expect(screen.getByText('Last saved')).toBeTruthy();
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

/* What the route adds for staff when there is nothing to warn about. */
const NO_CAP_WARNING = { cap_check: { warnings: [] } };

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
    return { ok: true, json: async () => NO_CAP_WARNING } as Response;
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
        json: async () => ({ ...NO_CAP_WARNING, safetyReview: { raised: true, lesson: 'A current clearance is filed at the front desk.' } }),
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
      if (isPartnerFlagRead(input)) return partnerFlagAnswer();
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

// SPAR-2 (REVIEW-3P round 20, walk 20; Overwatch GO on #2552). A coach can
// never file one athlete's numbers on another (20H-F3); a retry after a partial
// save stores each number once (20H-F2); an open recent-entries list shows what
// was just saved (20H-F4); a rounds fix replaces contact rounds too (20H-F1);
// the coach's form speaks about the athlete (walk 20 "New 2").
describe('SPAR-2', () => {
  const ROSTER = [
    { athlete_id: 'ath-rosa', full_name: 'Rosa Delgado' },
    { athlete_id: 'ath-marcus', full_name: 'Marcus Webb' },
  ];
  let posts: Array<Record<string, unknown>>;
  let gets: string[];

  /** The answer to one POST: by default ok. `hold` is awaited first. */
  type Answer = { ok?: boolean; status?: number; payload?: Record<string, unknown>; hold?: Promise<void> };

  function install(options: {
    role?: 'athlete' | 'coach';
    answer?: (body: Record<string, unknown>, index: number) => Answer;
    entries?: unknown[];
    /* SPAR-3 PR b: what the load-time read says of the partner box. */
    partnerAllowed?: boolean;
  } = {}) {
    posts = [];
    gets = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return {
          ok: true,
          json: async () => (options.role === 'coach'
            ? { authenticated: true, role: 'coach', athlete_id: null }
            : { authenticated: true, role: 'athlete', athlete_id: 'athlete-001' }),
        } as Response;
      }
      if (url.includes('/api/pilot/coach/athletes')) {
        return { ok: true, json: async () => ({ ok: true, items: ROSTER }) } as Response;
      }
      if (isPartnerFlagRead(input)) return partnerFlagAnswer(options.partnerAllowed);
      if (init?.method === 'GET') {
        gets.push(url);
        return { ok: true, json: async () => ({ ok: true, entries: options.entries ?? [] }) } as Response;
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const index = posts.length;
      posts.push(body);
      const answer = options.answer?.(body, index) ?? {};
      if (answer.hold) await answer.hold;
      return {
        ok: answer.ok ?? true,
        status: answer.status ?? (answer.ok === false ? 500 : 200),
        json: async () => ({ ...NO_CAP_WARNING, ...(answer.payload ?? { ok: true }) }),
      } as Response;
    }) as unknown as typeof fetch;
    return render(<SparringTelemetryPage />);
  }

  const logButton = () => screen.getByRole('button', { name: /Log This Session|Saving/ }) as HTMLButtonElement;
  const picker = () => screen.getByLabelText('Which athlete is this for') as HTMLSelectElement;
  const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
  const status = () => screen.getByText((_, node) => node?.getAttribute('role') === 'status' && node.tagName === 'P'
    && node.closest('aside') !== null);

  async function ready() {
    await waitFor(() => expect(logButton().disabled).toBe(false));
  }

  async function pickAthlete(id: string) {
    fireEvent.change(picker(), { target: { value: id } });
    await ready();
  }

  function fillCoachBoxes() {
    fireEvent.change(box('Rounds they finished'), { target: { value: '6' } });
    fireEvent.change(box('Thrown'), { target: { value: '40' } });
    fireEvent.change(box('Landed'), { target: { value: '12' } });
    fireEvent.change(box('Punches they took'), { target: { value: '9' } });
    fireEvent.change(box('Their weight (kg, if you want)'), { target: { value: '61' } });
    fireEvent.change(screen.getByLabelText('Notes on how it went'), { target: { value: 'Sore left hand' } });
    fireEvent.click(screen.getByLabelText('Moderate'));
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('20H-F3: one athlete\'s numbers are never filed on another', () => {
    test('changing the athlete clears every box', async () => {
      install({ role: 'coach' });
      await screen.findByLabelText('Which athlete is this for');
      await pickAthlete('ath-rosa');
      fillCoachBoxes();
      await pickAthlete('ath-marcus');

      for (const label of ['Rounds they finished', 'Thrown', 'Landed', 'Punches they took', 'Their weight (kg, if you want)', 'Notes on how it went']) {
        expect(box(label).value).toBe('');
      }
      expect((screen.getByLabelText('Moderate') as HTMLInputElement).checked).toBe(false);
    });

    test('after saving for one athlete, picking another and pressing Log sends none of the first one\'s numbers', async () => {
      const { container } = install({ role: 'coach' });
      await screen.findByLabelText('Which athlete is this for');
      await pickAthlete('ath-rosa');
      fillCoachBoxes();
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await waitFor(() => expect(status().textContent).toMatch(/Saved to Rosa Delgado's training record/));
      // A finished save clears the numbers.
      expect(box('Thrown').value).toBe('');
      expect(box('Rounds they finished').value).toBe('');
      const forRosa = posts.length;

      await pickAthlete('ath-marcus');
      // The line about the last athlete does not stand over the next one.
      expect(status().textContent).not.toMatch(/Rosa/);
      expect(await screen.findByText('None found')).toBeTruthy();

      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await waitFor(() => expect(status().textContent).toMatch(/Saved to Marcus Webb's training record/));
      const forMarcus = posts.slice(forRosa);
      expect(new Set(forMarcus.map((post) => post.athleteId))).toEqual(new Set(['ath-marcus']));
      expect(forMarcus.filter((post) => post.value !== null && post.kind !== 'focus_achieved')).toEqual([]);
      expect(forMarcus.map((post) => post.kind)).not.toEqual(expect.arrayContaining(['body_weight']));
      expect(forMarcus.map((post) => post.kind)).not.toEqual(expect.arrayContaining(['recovery_notes']));
    });

    test('the picker is locked while a save runs, and the save lands on the athlete it started for', async () => {
      let release: () => void = () => {};
      const hold = new Promise<void>((resolve) => { release = resolve; });
      const { container } = install({ role: 'coach', answer: () => ({ hold }) });
      await screen.findByLabelText('Which athlete is this for');
      await pickAthlete('ath-rosa');
      fireEvent.change(box('Thrown'), { target: { value: '40' } });
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);

      await waitFor(() => expect(picker().disabled).toBe(true));
      fireEvent.change(picker(), { target: { value: 'ath-marcus' } });
      expect(picker().value).toBe('ath-rosa');

      release();
      await waitFor(() => expect(status().textContent).toMatch(/Saved to Rosa Delgado's training record/));
      expect(new Set(posts.map((post) => post.athleteId))).toEqual(new Set(['ath-rosa']));
      expect(picker().disabled).toBe(false);
    });

    test('an athlete\'s own finished save keeps the numbers, as before', async () => {
      const { container } = install();
      await ready();
      fireEvent.change(box('Thrown'), { target: { value: '40' } });
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await screen.findByText('Saved to your training record.');
      expect(box('Thrown').value).toBe('40');
    });
  });

  describe('20H-F2: a retry after a partial save stores each number once', () => {
    test('the retry continues the same entry and sends only what was not stored', async () => {
      let firstTry = true;
      const { container } = install({
        answer: (body) => ({ ok: !(firstTry && (body.kind === 'punch_landed' || body.kind === 'active_time')) }),
      });
      await ready();
      fireEvent.change(box('Thrown'), { target: { value: '40' } });
      fireEvent.change(box('Landed'), { target: { value: '12' } });
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await screen.findByText(/Some of it saved, some did not/);
      const first = [...posts];
      const failedKeys = first
        .filter((post) => post.kind === 'punch_landed' || post.kind === 'active_time')
        .map((post) => post.idempotencyKey);

      firstTry = false;
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await screen.findByText('Saved to your training record.');
      const second = posts.slice(first.length);

      expect(second.map((post) => post.idempotencyKey).sort()).toEqual([...failedKeys].sort());
      expect(new Set(second.map((post) => post.contextId))).toEqual(new Set([first[0].contextId]));
      expect(new Set(second.map((post) => post.observedAt))).toEqual(new Set([first[0].observedAt]));
      // Across both presses, every key went out until it was stored, and no stored key twice.
      const storedKeys = [...first.filter((post) => !failedKeys.includes(post.idempotencyKey)), ...second]
        .map((post) => post.idempotencyKey);
      expect(new Set(storedKeys).size).toBe(storedKeys.length);
    });

    test('the partial line says how to send the rest', async () => {
      const { container } = install({ answer: (body) => ({ ok: body.kind !== 'punch_landed' }) });
      await ready();
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await waitFor(() => expect(status().textContent)
        .toMatch(/Press Log This Session again without changing anything to send the rest\./));
    });

    test('a changed box after a partial save is a new entry: stored numbers are never mixed with edited ones', async () => {
      let firstTry = true;
      const { container } = install({
        answer: (body) => ({ ok: !(firstTry && body.kind === 'punch_landed') }),
      });
      await ready();
      fireEvent.change(box('Thrown'), { target: { value: '10' } });
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await screen.findByText(/Some of it saved, some did not/);
      const first = [...posts];

      firstTry = false;
      fireEvent.change(box('Thrown'), { target: { value: '20' } });
      fireEvent.change(box('Landed'), { target: { value: '15' } });
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await screen.findByText('Saved to your training record.');
      const second = posts.slice(first.length);
      // The whole entry goes, under its own context: 15 landed is never filed beside the stored 10 thrown.
      expect(second).toHaveLength(first.length);
      expect(new Set(second.map((post) => post.contextId)).has(first[0].contextId)).toBe(false);
      expect(second.find((post) => post.kind === 'punch_attempted')?.value).toBe(20);
    });

    test('an unfinished try from another gym day is not continued', async () => {
      jest.useFakeTimers({ doNotFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'nextTick', 'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'performance', 'hrtime'] });
      try {
        jest.setSystemTime(new Date('2026-10-17T16:00:00.000Z'));
        let firstTry = true;
        const { container } = install({ answer: (body) => ({ ok: !(firstTry && body.kind === 'punch_landed') }) });
        await ready();
        fireEvent.submit(container.querySelector('form') as HTMLFormElement);
        await screen.findByText(/Some of it saved, some did not/);
        const first = [...posts];

        firstTry = false;
        jest.setSystemTime(new Date('2026-10-18T16:00:00.000Z'));
        fireEvent.submit(container.querySelector('form') as HTMLFormElement);
        await screen.findByText('Saved to your training record.');
        const second = posts.slice(first.length);
        expect(second).toHaveLength(first.length);
        expect(second[0].observedAt).toBe('2026-10-18T16:00:00.000Z');
      } finally {
        jest.useRealTimers();
      }
    });

    test('after nothing saved, the retry keeps the entry, so an answer lost in transit is not stored twice', async () => {
      let firstTry = true;
      const { container } = install({ answer: () => ({ ok: !firstTry }) });
      await ready();
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await screen.findByText(/Nothing saved/);
      const first = [...posts];

      firstTry = false;
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await screen.findByText('Saved to your training record.');
      expect(posts.slice(first.length).map((post) => post.idempotencyKey).sort())
        .toEqual(first.map((post) => post.idempotencyKey).sort());
    });

    test('a finished save starts the next press as a new entry', async () => {
      const { container } = install();
      await ready();
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await screen.findByText('Saved to your training record.');
      const first = posts[0].contextId;
      const firstCount = posts.length;
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await waitFor(() => expect(posts.length).toBe(firstCount * 2));
      expect(new Set(posts.slice(firstCount).map((post) => post.contextId)).has(first)).toBe(false);
    });
  });

  test('20H-F4: an open recent-entries list is read again after a save', async () => {
    const { container } = install();
    const show = () => screen.getByRole('button', { name: 'Show recent entries' }) as HTMLButtonElement;
    await waitFor(() => expect(show().disabled).toBe(false));
    fireEvent.click(show());
    await waitFor(() => expect(gets).toHaveLength(1));

    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await screen.findByText('Saved to your training record.');
    await waitFor(() => expect(gets).toHaveLength(2));
  });

  test('20H-F4: a save that lands while the list is loading is read in once that read is done', async () => {
    let releaseFirstRead: () => void = () => {};
    const firstRead = new Promise<void>((resolve) => { releaseFirstRead = resolve; });
    const { container } = install();
    const realFetch = global.fetch;
    let reads = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET' && !isPartnerFlagRead(input) && reads++ === 0) await firstRead;
      return realFetch(input, init);
    }) as unknown as typeof fetch;
    const show = () => screen.getByRole('button', { name: /Show recent entries|Loading/ }) as HTMLButtonElement;
    await waitFor(() => expect(show().disabled).toBe(false));
    fireEvent.click(show());
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await screen.findByText('Saved to your training record.');
    expect(gets).toHaveLength(0);
    releaseFirstRead();
    await waitFor(() => expect(gets).toHaveLength(2));
  });

  test('20H-F4: a closed list is not read by a save', async () => {
    const { container } = install();
    await ready();
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await screen.findByText('Saved to your training record.');
    expect(gets).toHaveLength(0);
  });

  describe('20H-F1: fixing the rounds replaces contact rounds too', () => {
    const at = '2026-10-17T15:00:00.000Z';
    const entryWith = (contactRounds: number | null) => ({
      contextId: 'sparring_1000',
      observedAt: at,
      observations: [
        { observationId: 'obs-contact-rounds', kind: 'contact_rounds', value: contactRounds, unit: 'count', dimensions: { opponentStance: 'Orthodox' }, observedAt: at },
        { observationId: 'obs-rounds', kind: 'round_count', value: 6, unit: 'count', dimensions: { scope: 'session_total' }, observedAt: at },
        { observationId: 'obs-thrown', kind: 'punch_attempted', value: 10, unit: 'count', dimensions: { punchType: 'Jab' }, observedAt: at },
      ],
    });

    async function fixRounds(value: string, options: Parameters<typeof install>[0]) {
      install(options);
      const show = () => screen.getByRole('button', { name: 'Show recent entries' }) as HTMLButtonElement;
      await waitFor(() => expect(show().disabled).toBe(false));
      fireEvent.click(show());
      const section = screen.getByRole('region', { name: 'Fix a number' });
      fireEvent.click(await within(section).findByRole('button', { name: 'Fix' }));
      // SPAR-2b 21H-F1: contact rounds has a box of its own, beside the rounds.
      expect(within(section).getAllByRole('spinbutton')).toHaveLength(3);
      expect(within(section).getByLabelText('Rounds with contact')).toBeTruthy();
      fireEvent.change(within(section).getByLabelText('Rounds you finished'), { target: { value } });
      fireEvent.click(within(section).getByRole('button', { name: 'Save fix' }));
      return section;
    }

    test('contact rounds equal to the old rounds is replaced first, then the rounds', async () => {
      const section = await fixRounds('4', { entries: [entryWith(6)] });
      await within(section).findByText(/Fixed\./);
      expect(posts).toEqual([
        expect.objectContaining({ kind: 'contact_rounds', value: 4, supersedesObservationId: 'obs-contact-rounds', dimensions: { opponentStance: 'Orthodox' } }),
        expect.objectContaining({ kind: 'round_count', value: 4, supersedesObservationId: 'obs-rounds' }),
      ]);
    });

    test('a blank contact rounds (contact not answered, or rounds blank) stays as it is', async () => {
      const section = await fixRounds('4', { entries: [entryWith(null)] });
      await within(section).findByText(/Fixed\./);
      expect(posts.map((post) => post.kind)).toEqual(['round_count']);
    });

    test('a contact rounds the route refuses for a medical restriction is named, and the rounds still change', async () => {
      const section = await fixRounds('8', {
        entries: [entryWith(6)],
        answer: (body) => (body.kind === 'contact_rounds'
          ? { ok: false, status: 403, payload: { ok: false, code: 'MEDICAL_RESTRICTION', error: 'Not saved: restriction.' } }
          : {}),
      });
      await within(section).findByText(/Fixed\. .*Contact rounds stay as they were: a USA Boxing medical restriction is on file/);
      expect(posts.map((post) => post.kind)).toEqual(['contact_rounds', 'round_count']);
    });

    test('a lost connection on contact rounds stops before the rounds change', async () => {
      const section = await fixRounds('4', {
        entries: [entryWith(6)],
        answer: (body) => (body.kind === 'contact_rounds' ? { ok: false, status: 500 } : {}),
      });
      await within(section).findByText(/That fix did not save/);
      expect(posts.map((post) => post.kind)).toEqual(['contact_rounds']);
    });
  });

  describe('walk 20 "New 2": the coach\'s form speaks about the athlete', () => {
    test('staff mode labels the boxes in the third person', async () => {
      install({ role: 'coach' });
      await screen.findByLabelText('Which athlete is this for');
      for (const label of ['Rounds they finished', 'Punch they threw most', 'Punches they took', 'Their weight (kg, if you want)', 'They did the thing we were working on']) {
        expect(screen.getByLabelText(label)).toBeTruthy();
      }
      expect(screen.getByText('Every punch that touched them, blocked and glancing ones included.')).toBeTruthy();
      for (const label of ['Rounds you finished', 'Punch you threw most', 'Punches you took', 'Your weight (kg, if you want)', 'I did the thing we were working on']) {
        expect(screen.queryByLabelText(label)).toBeNull();
      }
    });

    test('staff mode checks speak about the athlete too', async () => {
      const { container } = install({ role: 'coach' });
      await screen.findByLabelText('Which athlete is this for');
      await pickAthlete('ath-rosa');
      fireEvent.change(box('Thrown'), { target: { value: '3' } });
      fireEvent.change(box('Landed'), { target: { value: '5' } });
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await waitFor(() => expect(status().textContent).toBe('They cannot land more than they threw. Check those two numbers.'));
      expect(posts).toEqual([]);
    });

    test('the athlete\'s own view keeps "you"', async () => {
      install();
      await ready();
      for (const label of ['Rounds you finished', 'Punch you threw most', 'Punches you took', 'Your weight (kg, if you want)', 'I did the thing we were working on']) {
        expect(screen.getByLabelText(label)).toBeTruthy();
      }
    });
  });
});

describe('SPAR-2b', () => {
  const ROSTER = [{ athlete_id: 'ath-rosa', full_name: 'Rosa Delgado' }];
  const at = '2026-10-17T15:00:00.000Z';
  const HOLD_ATHLETE = 'A training hold that covers contact is on for you, so a coach has been asked to look at why there was contact.';
  const HOLD_STAFF = 'A training hold that covers contact is on for this athlete, so a coach has been asked to look at why there was contact.';
  const NOT_RUN = 'The numbers are on record, but the results from them were not worked out this time.';
  const RECALC_NOT_RUN = 'Results the old number fed were not worked out again.';
  let posts: Array<Record<string, unknown>>;
  let gets: string[];

  /** One POST's answer. `lost`: the server got it, the answer never came back. */
  type Answer = { ok?: boolean; status?: number; payload?: Record<string, unknown>; lost?: boolean };

  function install(options: {
    role?: 'athlete' | 'coach';
    answer?: (body: Record<string, unknown>) => Answer;
    /* What the GET lists, given the POSTs that stored so far; null fails it. */
    entries?: (stored: Array<Record<string, unknown>>) => unknown[] | null;
  } = {}) {
    posts = [];
    gets = [];
    const stored: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(SESSION_PATH)) {
        return {
          ok: true,
          json: async () => (options.role === 'coach'
            ? { authenticated: true, role: 'coach', athlete_id: null }
            : { authenticated: true, role: 'athlete', athlete_id: 'athlete-001' }),
        } as Response;
      }
      if (url.includes('/api/pilot/coach/athletes')) {
        return { ok: true, json: async () => ({ ok: true, items: ROSTER }) } as Response;
      }
      if (isPartnerFlagRead(input)) return partnerFlagAnswer();
      if (init?.method === 'GET') {
        gets.push(url);
        const listed = options.entries ? options.entries(stored) : [];
        if (listed === null) return { ok: false, status: 503, json: async () => ({ ok: false }) } as Response;
        return { ok: true, json: async () => ({ ok: true, entries: listed }) } as Response;
      }
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      posts.push(body);
      const answer = options.answer?.(body) ?? {};
      // As the route stores: one row per idempotency key; the same key again answers with it (repository.test.ts).
      if (answer.ok !== false && !stored.some((row) => row.idempotencyKey === body.idempotencyKey)) stored.push(body);
      if (answer.lost) throw new TypeError('Failed to fetch');
      return {
        ok: answer.ok ?? true,
        status: answer.status ?? (answer.ok === false ? 500 : 200),
        json: async () => ({ ...NO_CAP_WARNING, ...(answer.payload ?? { ok: true }) }),
      } as Response;
    }) as unknown as typeof fetch;
    return render(<SparringTelemetryPage />);
  }

  /* The GET's view of what stored: the correctable kinds of each entry. */
  function listFrom(stored: Array<Record<string, unknown>>) {
    const listable = ['punch_attempted', 'punch_landed', 'punch_absorbed', 'punch_count', 'round_count', 'contact_rounds', 'active_time'];
    const byContext = new Map<string, unknown[]>();
    stored.filter((body) => listable.includes(String(body.kind))).forEach((body, index) => {
      const context = String(body.contextId);
      byContext.set(context, [...(byContext.get(context) ?? []), {
        observationId: `obs-${index}`, kind: body.kind, value: body.value, unit: body.unit, dimensions: body.dimensions, observedAt: body.observedAt,
      }]);
    });
    return [...byContext.entries()].map(([contextId, observations]) => ({ contextId, observedAt: at, observations }));
  }

  const logButton = () => screen.getByRole('button', { name: /Log This Session|Saving/ }) as HTMLButtonElement;
  const status = () => screen.getByText((_, node) => node?.getAttribute('role') === 'status' && node.tagName === 'P'
    && node.closest('aside') !== null);
  const section = () => screen.getByRole('region', { name: 'Fix a number' });

  async function ready() {
    await waitFor(() => expect(logButton().disabled).toBe(false));
  }

  async function submit(container: HTMLElement) {
    await ready();
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await waitFor(() => expect(logButton().disabled).toBe(false));
  }

  async function openList() {
    const show = () => within(section()).getByRole('button', { name: /Show recent entries|Loading/ }) as HTMLButtonElement;
    await waitFor(() => expect(show().disabled).toBe(false));
    fireEvent.click(show());
    await waitFor(() => expect(show().disabled).toBe(false));
  }

  const entry = (rounds: number | null, contactRounds: number | null) => ({
    contextId: 'sparring_1000',
    observedAt: at,
    observations: [
      { observationId: 'obs-contact-rounds', kind: 'contact_rounds', value: contactRounds, unit: 'count', dimensions: { opponentStance: 'Orthodox' }, observedAt: at },
      { observationId: 'obs-rounds', kind: 'round_count', value: rounds, unit: 'count', dimensions: { scope: 'session_total' }, observedAt: at },
    ],
  });

  async function fix(values: Record<string, string>, options: Parameters<typeof install>[0]) {
    install(options);
    await openList();
    fireEvent.click(await within(section()).findByRole('button', { name: 'Fix' }));
    for (const [label, value] of Object.entries(values)) {
      fireEvent.change(within(section()).getByLabelText(label), { target: { value } });
    }
    fireEvent.click(within(section()).getByRole('button', { name: 'Save fix' }));
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('20H-F6: the person logging is told about a hold review', () => {
    test('SPAR-2b: the athlete reads that a coach was asked to look, and that the entry is kept', async () => {
      const { container } = install({
        answer: (body) => (body.kind === 'contact_rounds'
          ? { payload: { ok: true, holdReview: { raised: true, reason: 'contact_during_training_hold', scope: 'contact_only' } } }
          : {}),
      });
      await submit(container);
      expect(status().textContent).toBe(`Saved. ${HOLD_ATHLETE} What you wrote is kept -- do not put it in again.`);
    });

    test('SPAR-2b: a coach logging reads it about the athlete, after the clearance line when both were raised', async () => {
      const { container } = install({
        role: 'coach',
        answer: () => ({ payload: { ok: true, holdReview: { raised: true }, safetyReview: { raised: true, lesson: 'Upload a physical.' } } }),
      });
      await screen.findByLabelText('Which athlete is this for');
      fireEvent.change(screen.getByLabelText('Which athlete is this for'), { target: { value: 'ath-rosa' } });
      await submit(container);
      expect(status().textContent).toBe('Saved. There is no current medical clearance on file for this athlete, so your coach has been '
        + `asked to look at it. ${HOLD_STAFF} What you wrote is kept -- do not put it in again. Upload a physical.`);
    });

    test('SPAR-2b: a save that did not finish still says it', async () => {
      const { container } = install({
        answer: (body) => (body.kind === 'focus_achieved'
          ? { ok: false, status: 500 }
          : { payload: { ok: true, holdReview: { raised: true } } }),
      });
      await submit(container);
      expect(status().textContent).toMatch(/^Some of it saved, some did not/);
      expect(status().textContent).toContain(HOLD_ATHLETE);
    });

    test('SPAR-2b: a coach fixing a number reads it about the athlete', async () => {
      install({ role: 'coach', entries: () => [entry(6, null)], answer: () => ({ payload: { ok: true, holdReview: { raised: true } } }) });
      fireEvent.change(await screen.findByLabelText('Which athlete is this for'), { target: { value: 'ath-rosa' } });
      await openList();
      fireEvent.click(await within(section()).findByRole('button', { name: 'Fix' }));
      fireEvent.change(within(section()).getByLabelText('Rounds with contact'), { target: { value: '5' } });
      fireEvent.click(within(section()).getByRole('button', { name: 'Save fix' }));
      await within(section()).findByText(`Fixed. The old number stays on record as replaced. ${HOLD_STAFF}`);
    });

    test('SPAR-2b: Fix a number says it after a correction that raised it', async () => {
      await fix({ 'Rounds with contact': '5' }, {
        entries: () => [entry(6, null)],
        answer: () => ({ payload: { ok: true, holdReview: { raised: true } } }),
      });
      await within(section()).findByText(`Fixed. The old number stays on record as replaced. ${HOLD_ATHLETE}`);
    });

    test('SPAR-2b: no holdReview, no hold line', async () => {
      const { container } = install();
      await submit(container);
      expect(status().textContent).toBe('Saved to your training record.');
    });
  });

  describe('OBS-1 calculation.failed is shown', () => {
    test('SPAR-2b: a log whose results did not run says so', async () => {
      const { container } = install({
        answer: (body) => (body.kind === 'round_count'
          ? { payload: { ok: true, calculation: { failed: true, steps: ['auto_calculation'], message: 'The entry saved. Its calculations did not run.' } } }
          : {}),
      });
      await submit(container);
      expect(status().textContent).toBe(`Saved to your training record. ${NOT_RUN}`);
    });

    test('SPAR-2b: a fix names the step that failed', async () => {
      await fix({ 'Rounds you finished': '4' }, {
        entries: () => [entry(6, null)],
        answer: () => ({ payload: { ok: true, calculation: { failed: true, steps: ['recalculation'] } } }),
      });
      await within(section()).findByText(`Fixed. The old number stays on record as replaced. ${RECALC_NOT_RUN}`);
    });

    test('SPAR-2b: a fix whose new calculations did not run says that', async () => {
      await fix({ 'Rounds you finished': '4' }, {
        entries: () => [entry(6, null)],
        answer: () => ({ payload: { ok: true, calculation: { failed: true, steps: ['recalculation', 'auto_calculation'] } } }),
      });
      await within(section()).findByText(`Fixed. The old number stays on record as replaced. ${RECALC_NOT_RUN} ${NOT_RUN}`);
    });
  });

  describe('21H-F1: contact rounds can be put back', () => {
    test('SPAR-2b: after rounds were cleared and restored, contact rounds is filled in its own box', async () => {
      await fix({ 'Rounds with contact': '6' }, { entries: () => [entry(6, null)] });
      await within(section()).findByText(/^Fixed\./);
      expect(posts).toEqual([
        expect.objectContaining({ kind: 'contact_rounds', value: 6, supersedesObservationId: 'obs-contact-rounds', dimensions: { opponentStance: 'Orthodox' } }),
      ]);
    });

    test('SPAR-2b: typed with the rounds, contact rounds goes first and the typed number wins', async () => {
      await fix({ 'Rounds you finished': '4', 'Rounds with contact': '3' }, { entries: () => [entry(6, 6)] });
      await within(section()).findByText(/^Fixed\./);
      expect(posts.map((post) => [post.kind, post.value])).toEqual([['contact_rounds', 3], ['round_count', 4]]);
    });

    test('SPAR-2b: lowering the rounds with contact untouched follows it down and is not refused', async () => {
      await fix({ 'Rounds you finished': '4' }, { entries: () => [entry(6, 6)] });
      await within(section()).findByText(/^Fixed\./);
      expect(posts.map((post) => [post.kind, post.value])).toEqual([['contact_rounds', 4], ['round_count', 4]]);
    });

    test('SPAR-2b: a contact rounds fixed by hand to differ is not overwritten by a later rounds fix', async () => {
      await fix({ 'Rounds you finished': '8' }, { entries: () => [entry(6, 3)] });
      await within(section()).findByText(/^Fixed\./);
      expect(posts.map((post) => [post.kind, post.value])).toEqual([['round_count', 8]]);
    });

    test('SPAR-2b: contact rounds above the rounds, or outside 1-12, is refused before anything is sent', async () => {
      await fix({ 'Rounds with contact': '7' }, { entries: () => [entry(6, null)] });
      await within(section()).findByText("Rounds with contact can't be more than the rounds you finished. Check those two numbers.");
      fireEvent.change(within(section()).getByLabelText('Rounds with contact'), { target: { value: '13' } });
      fireEvent.click(within(section()).getByRole('button', { name: 'Save fix' }));
      await within(section()).findByText('Rounds with contact has to be between 1 and 12.');
      expect(posts).toEqual([]);
    });

    test('SPAR-2b: a restricted athlete\'s raise is named and nothing else is lost', async () => {
      await fix({ 'Rounds with contact': '6' }, {
        entries: () => [entry(6, null)],
        answer: () => ({ ok: false, status: 403, payload: { ok: false, code: 'MEDICAL_RESTRICTION' } }),
      });
      await within(section()).findByText(/^Nothing changed\. Contact rounds stay as they were: a USA Boxing medical restriction is on file/);
    });

    test('SPAR-2b: an entry with no contact rounds record shows no contact box', async () => {
      install({ entries: () => [{ ...entry(6, null), observations: [entry(6, null).observations[1]] }] });
      await openList();
      fireEvent.click(await within(section()).findByRole('button', { name: 'Fix' }));
      expect(within(section()).queryByLabelText('Rounds with contact')).toBeNull();
    });
  });

  describe('21H-F3: a lost answer is read back before anything is said', () => {
    /* The first answer for each key is lost; the same key again is answered (24D-F3: a found number is sent once more). */
    const firstLost = (lose: (body: Record<string, unknown>) => boolean, then: Answer = {}) => {
      const seen = new Set<unknown>();
      return (body: Record<string, unknown>): Answer => {
        if (!lose(body)) return {};
        if (seen.has(body.idempotencyKey)) return then;
        seen.add(body.idempotencyKey);
        return { lost: true };
      };
    };

    test('SPAR-2b: a lost answer the read-back finds on record counts as saved', async () => {
      const { container } = install({
        answer: firstLost((body) => body.kind === 'punch_attempted'),
        entries: listFrom,
      });
      await submit(container);
      expect(status().textContent).toBe('Saved to your training record.');
      expect(gets).toHaveLength(1);
    });

    test('24D-F3: a found number is sent again under its key, and its calculation-failed answer is said', async () => {
      let rows: Array<Record<string, unknown>> = [];
      const { container } = install({
        answer: firstLost((body) => body.kind === 'punch_attempted',
          { payload: { ok: true, calculation: { failed: true, steps: ['auto_calculation'] } } }),
        entries: (stored) => { rows = stored; return listFrom(stored); },
      });
      await submit(container);
      expect(status().textContent).toBe('Saved to your training record. The numbers are on record, but the results from '
        + 'them were not worked out this time.');
      const sent = posts.filter((post) => post.kind === 'punch_attempted');
      expect(sent).toHaveLength(2);
      expect(sent[1].idempotencyKey).toBe(sent[0].idempotencyKey);
      // One stored row for that key: sending it again made no second record.
      expect(rows.filter((row) => row.kind === 'punch_attempted')).toHaveLength(1);
      expect(new Set(posts.map((post) => post.idempotencyKey)).size).toBe(posts.length - 1);
    });

    test('24D-F3: a found number whose second answer is lost too is not counted, and goes again on the next press', async () => {
      const { container } = install({
        answer: (body) => (body.kind === 'punch_attempted' ? { lost: true } : {}),
        entries: listFrom,
      });
      await submit(container);
      expect(status().textContent).toMatch(/^Some of it saved, some did not/);
      const key = posts.find((post) => post.kind === 'punch_attempted')?.idempotencyKey;
      const firstTry = posts.length;
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await waitFor(() => expect(posts.length).toBeGreaterThan(firstTry));
      await waitFor(() => expect(logButton().disabled).toBe(false));
      expect(posts.slice(firstTry).filter((post) => post.kind === 'punch_attempted')[0]?.idempotencyKey).toBe(key);
    });

    test('SPAR-2b: all answers lost, some found: what is on record is said, and an open list is read again', async () => {
      const { container } = install({ answer: firstLost(() => true), entries: listFrom });
      await openList();
      const before = gets.length;
      await submit(container);
      expect(status().textContent).toMatch(/^Some of it saved, some did not -- check your connection\. What went through is on your record\. Press Log This Session again/);
      // The read-back, then the open list.
      await waitFor(() => expect(gets.length).toBe(before + 2));
      await within(section()).findByRole('button', { name: 'Fix' });
      // The retry sends only what was not confirmed: the kinds the read cannot
      // list, and the contact numbers, whose answer carries any review.
      const firstTry = posts.length;
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await waitFor(() => expect(posts.length).toBeGreaterThan(firstTry));
      await waitFor(() => expect(logButton().disabled).toBe(false));
      const listable = ['punch_attempted', 'punch_landed', 'punch_count', 'round_count', 'active_time'];
      expect(posts.slice(firstTry).filter((post) => listable.includes(String(post.kind)))).toEqual([]);
      expect(new Set(posts.slice(firstTry).map((post) => post.contextId))).toEqual(new Set([posts[0].contextId]));
    });

    test('SPAR-2b: a whole-session landed count on record does not stand for a lost per-type one', async () => {
      const { container } = install({
        // The per-type landed count never reached the server; the whole-session one did.
        answer: (body) => (body.kind === 'punch_landed' && body.idempotencyKey === `${body.contextId}-punch_landed`
          ? { lost: true, ok: false }
          : {}),
        entries: listFrom,
      });
      await submit(container);
      expect(status().textContent).toMatch(/^Some of it saved, some did not/);
      const firstTry = posts.length;
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await waitFor(() => expect(logButton().disabled).toBe(false));
      await waitFor(() => expect(posts.length).toBe(firstTry + 1));
      expect(posts[firstTry]).toEqual(expect.objectContaining({ kind: 'punch_landed', idempotencyKey: `${posts[0].contextId}-punch_landed` }));
    });

    test('SPAR-2b: nothing found never claims nothing saved, and the retry is the same entry', async () => {
      const { container } = install({ answer: () => ({ lost: true, ok: false }), entries: () => [] });
      await submit(container);
      expect(status().textContent).toBe('No answer came back, and the record does not confirm any of it yet. Press Log This Session '
        + 'again without changing anything: a number that did save is not saved twice.');
      const firstTry = posts.length;
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await waitFor(() => expect(posts.length).toBe(firstTry * 2));
      expect(posts.slice(firstTry).map((post) => post.idempotencyKey)).toEqual(posts.slice(0, firstTry).map((post) => post.idempotencyKey));
    });

    test('SPAR-2b: answered failures with nothing lost are still "Nothing saved"', async () => {
      const { container } = install({ answer: () => ({ ok: false, status: 500 }) });
      await submit(container);
      expect(status().textContent).toBe('Nothing saved. None of this got through -- check your connection and put it in again.');
      expect(gets).toHaveLength(0);
    });

    test('SPAR-2b: a contact number on record whose answer was lost is sent again, and its review is told', async () => {
      let resent = false;
      const { container } = install({
        answer: (body) => {
          if (body.kind !== 'punch_absorbed') return {};
          if (!resent) { resent = true; return { lost: true }; }
          return { payload: { ok: true, holdReview: { raised: true } } };
        },
        entries: listFrom,
      });
      fireEvent.change(await screen.findByLabelText('Punches you took'), { target: { value: '5' } });
      await submit(container);
      expect(status().textContent).toMatch(/^Some of it saved, some did not/);
      const firstTry = posts.length;
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await waitFor(() => expect(posts.length).toBe(firstTry + 1));
      expect(posts[firstTry]).toEqual(expect.objectContaining({ kind: 'punch_absorbed', idempotencyKey: posts.find((post) => post.kind === 'punch_absorbed')?.idempotencyKey }));
      await waitFor(() => expect(status().textContent).toBe(`Saved. ${HOLD_ATHLETE} What you wrote is kept -- do not put it in again.`));
    });

    test('SPAR-2b: a restriction refusal is named even when every other answer was lost', async () => {
      const { container } = install({
        answer: (body) => (['contact_level', 'contact_rounds'].includes(String(body.kind))
          ? { ok: false, status: 403, payload: { ok: false, code: 'MEDICAL_RESTRICTION', error: 'Not saved: restricted until 2026-11-01.' } }
          : { lost: true, ok: false }),
        entries: () => null,
      });
      fireEvent.click(await screen.findByLabelText('Moderate'));
      await submit(container);
      expect(status().textContent).toMatch(/^No answer came back, and the record could not be checked\..* The contact numbers were not saved: a USA Boxing medical restriction is on file\. restricted until 2026-11-01\.$/);
    });

    test('SPAR-2b: a read-back that fails says it could not be checked, and the retry is the same entry', async () => {
      const { container } = install({ answer: () => ({ lost: true }), entries: () => null });
      await submit(container);
      expect(status().textContent).toBe('No answer came back, and the record could not be checked. Press Log This Session again '
        + 'without changing anything: a number that did save is not saved twice.');
      const firstTry = posts.length;
      fireEvent.submit(container.querySelector('form') as HTMLFormElement);
      await waitFor(() => expect(posts.length).toBe(firstTry * 2));
      expect(posts.slice(firstTry).map((post) => post.idempotencyKey)).toEqual(posts.slice(0, firstTry).map((post) => post.idempotencyKey));
    });

    test('SPAR-2b: a fix whose answer was lost says to check the list, which is read again', async () => {
      await fix({ 'Rounds you finished': '4' }, { entries: () => [entry(6, null)], answer: () => ({ lost: true }) });
      await within(section()).findByText('No answer came back for that fix. The numbers below are what is on record now; check them before fixing again.');
      expect(gets).toHaveLength(2);
    });
  });
});

// SPAR-3 PR b (22F-F2; OVERWATCH GO A on #2596): an adult athlete can say who
// they sparred with, as free text on their own entry, without seeing anybody's
// name. The box shows only when the server says this is an adult athlete on
// their own log; blank sends nothing; no roster is read.
describe('SPAR-3 PR b: the adult names a sparring partner', () => {
  const LABEL = 'Who you sparred with (optional)';

  function installPartner(options: {
    role?: 'athlete' | 'coach';
    allowed?: boolean;
    flagFails?: boolean;
    entries?: unknown[];
  } = {}) {
    const calls: string[] = [];
    const posted: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith(SESSION_PATH)) {
        return {
          ok: true,
          json: async () => (options.role === 'coach'
            ? { authenticated: true, role: 'coach', athlete_id: null }
            : { authenticated: true, role: 'athlete', athlete_id: 'athlete-001' }),
        } as Response;
      }
      if (url.includes('/api/pilot/coach/athletes')) {
        return { ok: true, json: async () => ({ ok: true, items: [] }) } as Response;
      }
      if (isPartnerFlagRead(input)) {
        return options.flagFails
          ? { ok: false, status: 500, json: async () => ({ ok: false }) } as Response
          : partnerFlagAnswer(options.allowed ?? true);
      }
      if (init?.method === 'GET') {
        return { ok: true, json: async () => ({ ok: true, entries: options.entries ?? [] }) } as Response;
      }
      posted.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return { ok: true, json: async () => ({ ok: true }) } as Response;
    }) as unknown as typeof fetch;
    return { calls, posted };
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('an adult sees the box beside the stance, capped at 80 characters, and no roster is read', async () => {
    const { calls } = installPartner();
    render(<SparringTelemetryPage />);
    const box = await screen.findByLabelText(LABEL) as HTMLInputElement;
    expect(box.maxLength).toBe(80);
    expect(calls.filter(isPartnerFlagRead)).toEqual([expect.stringContaining('athlete_id=athlete-001')]);
    expect(calls.some((url) => url.includes('/api/pilot/coach/athletes') || url.includes('/api/pilot/athletes/list'))).toBe(false);
  });

  test('a name is sent once, trimmed, as its own partner note, and shown back', async () => {
    const { posted } = installPartner();
    const { container } = render(<SparringTelemetryPage />);
    fireEvent.change(await screen.findByLabelText(LABEL), { target: { value: '  Sam from Tuesdays  ' } });
    expect(screen.getByText('Sparred with')).toBeTruthy();
    const submit = screen.getByRole('button', { name: 'Log This Session' }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await screen.findByText('Saved to your training record.');

    const notes = posted.filter((body) => body.kind === 'sparring_partner_note');
    expect(notes).toEqual([expect.objectContaining({
      athleteId: 'athlete-001', value: 1, unit: 'text_present_0_1', dimensions: { partner: 'Sam from Tuesdays' },
    })]);
    // The name rides on nothing else.
    for (const body of posted.filter((item) => item.kind !== 'sparring_partner_note')) {
      expect(JSON.stringify(body)).not.toContain('Sam from Tuesdays');
    }
  });

  test('a blank box sends no partner note at all', async () => {
    const { posted } = installPartner();
    const { container } = render(<SparringTelemetryPage />);
    fireEvent.change(await screen.findByLabelText(LABEL), { target: { value: '   ' } });
    const submit = screen.getByRole('button', { name: 'Log This Session' }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
    await screen.findByText('Saved to your training record.');
    expect(posted.length).toBeGreaterThan(0);
    expect(posted.some((body) => body.kind === 'sparring_partner_note')).toBe(false);
  });

  test('not offered when the server says no (a minor, an unknown age) or the read fails', async () => {
    for (const options of [{ allowed: false }, { flagFails: true }]) {
      const { calls } = installPartner(options);
      const { unmount } = render(<SparringTelemetryPage />);
      await screen.findByRole('button', { name: 'Log This Session' });
      await waitFor(() => expect(calls.some(isPartnerFlagRead)).toBe(true));
      expect(screen.queryByLabelText(LABEL)).toBeNull();
      expect(screen.queryByText('Sparred with')).toBeNull();
      unmount();
    }
  });

  test('staff holding the page are never offered it, and the flag is not read for them', async () => {
    const { calls } = installPartner({ role: 'coach' });
    render(<SparringTelemetryPage />);
    await screen.findByLabelText('Which athlete is this for');
    expect(screen.queryByLabelText(LABEL)).toBeNull();
    expect(calls.some(isPartnerFlagRead)).toBe(false);
  });

  test('a recent entry shows who the adult sparred with, and the name is never a number to fix', async () => {
    installPartner({
      entries: [{
        contextId: 'sparring_1000',
        observedAt: '2026-10-17T15:00:00.000Z',
        observations: [
          { observationId: 'obs-taken', kind: 'punch_absorbed', value: 3, unit: 'count', dimensions: { opponentStance: 'Orthodox' }, observedAt: '2026-10-17T15:00:00.000Z' },
          { observationId: 'obs-partner', kind: 'sparring_partner_note', value: 1, unit: 'text_present_0_1', dimensions: { partner: 'Sam' }, observedAt: '2026-10-17T15:00:00.000Z' },
        ],
      }],
    });
    render(<SparringTelemetryPage />);
    const show = () => screen.getByRole('button', { name: 'Show recent entries' }) as HTMLButtonElement;
    await waitFor(() => expect(show().disabled).toBe(false));
    fireEvent.click(show());
    const section = screen.getByRole('region', { name: 'Fix a number' });
    expect(await within(section).findByText('Sparred with: Sam')).toBeTruthy();
    fireEvent.click(within(section).getByRole('button', { name: 'Fix' }));
    expect(within(section).queryByDisplayValue('Sam')).toBeNull();
    expect(within(section).getByLabelText('Punches taken')).toBeTruthy();
  });
});

// Entries already on the record, and the coach-set cap on a staff save.
describe('what the page says before and after a save', () => {
  const AT = '2026-10-17T19:05:00.000Z';
  const WHEN = formatGymDateTimeShort(AT) as string;
  const ROSTER = [
    { athlete_id: 'ath-rosa', full_name: 'Rosa Delgado' },
    { athlete_id: 'ath-marcus', full_name: 'Marcus Webb' },
  ];
  const OVER = { kind: 'stage_above_cap', message: "Above this athlete's cap: contact was recorded; the coach-set highest stage is No contact. Saved. The coach decides." };
  const UNCHECKED = { kind: 'stage_not_recorded', message: 'No contact stage was recorded, so this entry cannot be checked against the cap (highest stage: Light technical contact). Saved. The coach decides.' };

  /* `onRecord`: the limit=1 read per athlete; an Error is a failed read. */
  function install(options: {
    role?: 'athlete' | 'coach';
    onRecord?: (athleteId: string) => unknown;
    answer?: (body: Record<string, unknown>) => { ok: boolean; payload?: unknown };
  }) {
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith(SESSION_PATH)) {
        return { ok: true, json: async () => ({ authenticated: true, role: options.role ?? 'athlete', athlete_id: options.role === 'coach' ? null : 'athlete-001' }) } as Response;
      }
      if (url.pathname.endsWith(COACH_ROSTER_PATH)) return { ok: true, json: async () => ({ ok: true, items: ROSTER }) } as Response;
      if (init?.method === 'GET') {
        const entries = options.onRecord ? await options.onRecord(url.searchParams.get('athlete_id') as string) : [];
        return entries instanceof Error
          ? { ok: false, status: 503, json: async () => ({ ok: false }) } as Response
          : { ok: true, json: async () => ({ ok: true, partner_note_allowed: false, entries }) } as Response;
      }
      const answer = options.answer?.(JSON.parse(String(init?.body))) ?? { ok: true };
      return { ok: answer.ok, status: answer.ok ? 200 : 500, json: async () => answer.payload ?? { ok: true } } as Response;
    }) as unknown as typeof fetch;
    return render(<SparringTelemetryPage />);
  }

  const entry = (observedAt: string) => ({ contextId: 'sparring_1', observedAt, observations: [] });
  const withCheck = (warnings: unknown) => (body: Record<string, unknown>) => ({
    ok: true, payload: body.kind === 'contact_level' ? { ok: true, cap_check: { warnings } } : { ok: true },
  });
  const pick = (id: string) => fireEvent.change(screen.getByLabelText('Which athlete is this for'), { target: { value: id } });

  async function log(container: HTMLElement) {
    await waitFor(() => expect((screen.getByRole('button', { name: 'Log This Session' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.submit(container.querySelector('form') as HTMLFormElement);
  }

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('after a reload the last entry is on screen with its time, and nothing says there is none', async () => {
    install({ onRecord: () => [entry(AT)] });
    expect(await screen.findByText(`Last entry here: ${WHEN}. Fill this in after you spar.`)).toBeTruthy();
    expect(screen.getByText(WHEN)).toBeTruthy();
    expect(screen.queryByText(/No entry found|None found/)).toBeNull();
  });

  test('"No entry found" is said once the read says so, not before, and never that nothing was logged', async () => {
    let answer: (entries: unknown) => void = () => {};
    install({ onRecord: () => new Promise((resolve) => { answer = resolve; }) });
    await screen.findByText('Loading…');
    expect(screen.queryByText(/No entry found|None found/)).toBeNull();
    answer([]);
    expect(await screen.findByText('No entry found here yet. Fill this in after you spar.')).toBeTruthy();
    expect(screen.getByText('None found')).toBeTruthy();
    // An entry whose counts all failed to save is not in the read, so the page cannot know there is none.
    expect(screen.queryByText(/Nothing logged/)).toBeNull();
  });

  test.each<[string, () => unknown]>([
    ['the server failed', () => new Error('down')],
    ['the connection dropped', () => Promise.reject(new Error('offline'))],
    ['an answer without a list', () => undefined],
  ])('a failed read says so, never "No entry found": %s', async (_why, onRecord) => {
    install({ onRecord });
    expect(await screen.findByText('Recent entries could not be loaded. Fill this in after you spar.')).toBeTruthy();
    expect(screen.getByText('Could not be loaded')).toBeTruthy();
    expect(screen.queryByText(/No entry found|None found/)).toBeNull();
  });

  test('a coach reads it about the athlete picked; the last athlete\'s late answer never stands over the next one', async () => {
    let rosa: (entries: unknown) => void = () => {};
    install({ role: 'coach', onRecord: (id) => (id === 'ath-rosa' ? new Promise((resolve) => { rosa = resolve; }) : []) });
    await screen.findByLabelText('Which athlete is this for');
    expect(screen.queryByText(/No entry found|None found/)).toBeNull();
    pick('ath-rosa');
    pick('ath-marcus');
    await screen.findByText('No entry found here yet. Fill this in after they spar.');
    await act(async () => { rosa([entry(AT)]); });
    expect(screen.queryByText(/Last entry here/)).toBeNull();
    pick('ath-rosa');
    await act(async () => { rosa([entry(AT)]); });
    expect(await screen.findByText(`Last entry here: ${WHEN}. Fill this in after they spar.`)).toBeTruthy();
  });

  test('a coach\'s save over the cap: saved, and the warning announced beside it until the next entry', async () => {
    const { container } = install({ role: 'coach', answer: withCheck([OVER, UNCHECKED]) });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    await log(container);
    expect(await screen.findByText("Saved to Rosa Delgado's training record.")).toBeTruthy();
    const over = screen.getByTestId('spar-cap-warnings');
    expect(over.getAttribute('role')).toBe('alert');
    expect(over.textContent).toContain(`Over the coach-set cap${OVER.message}`);
    const unchecked = screen.getByTestId('spar-cap-unchecked');
    expect(unchecked.getAttribute('role')).toBe('status');
    expect(unchecked.textContent).toContain(`Not fully checked against the cap${UNCHECKED.message}`);

    // The next entry has no contact, so it brings no check of its own.
    fireEvent.click(screen.getByLabelText('None'));
    await log(container);
    await waitFor(() => expect(screen.queryByTestId('spar-cap-warnings')).toBeNull());
    expect(screen.queryByTestId('spar-cap-unchecked')).toBeNull();
    expect(screen.queryByText(/not checked against a cap/)).toBeNull();
  });

  test('picking another athlete takes the warning away', async () => {
    const { container } = install({ role: 'coach', answer: withCheck([OVER]) });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    await log(container);
    await screen.findByTestId('spar-cap-warnings');
    pick('ath-marcus');
    expect(screen.queryByTestId('spar-cap-warnings')).toBeNull();
  });

  test('a retry that sends only the rest keeps the entry\'s warning', async () => {
    let first = true;
    const { container } = install({
      role: 'coach',
      answer: (body) => (body.kind === 'round_count' && first ? { ok: false } : withCheck([OVER])(body)),
    });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    await log(container);
    await screen.findByText(/Some of it saved, some did not/);
    expect(screen.getByTestId('spar-cap-warnings')).toBeTruthy();
    first = false;
    await log(container);
    await screen.findByText("Saved to Rosa Delgado's training record.");
    expect(screen.getByTestId('spar-cap-warnings')).toBeTruthy();
  });

  test('an unfinished entry, then other numbers: a new entry, and the old warning is not its', async () => {
    let over = true;
    const { container } = install({
      role: 'coach',
      answer: (body) => (body.kind === 'round_count' && over ? { ok: false } : withCheck(over ? [OVER] : [])(body)),
    });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    await log(container);
    await screen.findByText(/Some of it saved, some did not/);
    expect(screen.getByTestId('spar-cap-warnings')).toBeTruthy();
    over = false;
    fireEvent.change(screen.getByLabelText('Punches they took'), { target: { value: '0' } });
    await log(container);
    await screen.findByText("Saved to Rosa Delgado's training record.");
    expect(screen.queryByTestId('spar-cap-warnings')).toBeNull();
  });

  test('a staff save whose cap check did not come back says it was not checked; an athlete is told nothing of a cap', async () => {
    const staff = install({ role: 'coach' });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    await log(staff.container);
    expect(await screen.findByText('The cap check did not come back, so this entry was not checked against a cap.')).toBeTruthy();
    staff.unmount();

    const own = install({});
    await log(own.container);
    await screen.findByText('Saved to your training record.');
    expect(screen.queryByText(/\bcap\b/)).toBeNull();
  });

  // The contact slider on None sends no contact level; the punches taken still are contact.
  const byKind = (answers: Record<string, unknown>) => (body: Record<string, unknown>) => ({
    ok: true, payload: String(body.kind) in answers ? { ok: true, cap_check: { warnings: answers[String(body.kind)] } } : { ok: true },
  });
  const taken = (value: string) => fireEvent.change(screen.getByLabelText('Punches they took'), { target: { value } });

  test('contact "None" with punches taken: the warning those punches bring is shown', async () => {
    const { container } = install({ role: 'coach', answer: byKind({ punch_absorbed: [OVER] }) });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    fireEvent.click(screen.getByLabelText('None'));
    taken('4');
    await log(container);
    expect((await screen.findByTestId('spar-cap-warnings')).textContent).toContain(OVER.message);
  });

  test.each([
    ['not answered', { contact_level: [UNCHECKED], punch_absorbed: [OVER] }],
    ['the punches bring none that came back', { contact_level: [OVER] }],
  ])('"over" is what is said, and nothing beside it: contact %s', async (_why, answers) => {
    const { container } = install({ role: 'coach', answer: byKind(answers) });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    taken('4');
    await log(container);
    expect(await screen.findByTestId('spar-cap-warnings')).toBeTruthy();
    expect(screen.queryByTestId('spar-cap-unchecked')).toBeNull();
    expect(screen.queryByText(/The cap check did not come back/)).toBeNull();
  });

  test('a retry whose own check is weaker does not take the "over" away', async () => {
    let first = true;
    const { container } = install({
      role: 'coach',
      answer: (body) => (body.kind === 'contact_level' && first ? { ok: false } : byKind({ contact_level: [UNCHECKED], punch_absorbed: [OVER] })(body)),
    });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    taken('4');
    await log(container);
    await screen.findByText(/Some of it saved, some did not/);
    first = false;
    await log(container);
    await screen.findByText("Saved to Rosa Delgado's training record.");
    expect(screen.getByTestId('spar-cap-warnings')).toBeTruthy();
    expect(screen.queryByTestId('spar-cap-unchecked')).toBeNull();
  });

  test('no contact and no punches taken: nothing is said of a check, for none was due', async () => {
    const { container } = install({ role: 'coach' });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    fireEvent.click(screen.getByLabelText('None'));
    taken('0');
    await log(container);
    await screen.findByText("Saved to Rosa Delgado's training record.");
    expect(screen.queryByText(/The cap check did not come back/)).toBeNull();
  });

  test('a refused second entry never stands beside the last entry\'s "Saved." warning', async () => {
    const { container } = install({ role: 'coach', answer: withCheck([OVER]) });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    await log(container);
    await screen.findByTestId('spar-cap-warnings');
    taken('-1');
    await log(container);
    await screen.findByText('Counts are whole numbers, 0 or more.');
    expect(screen.queryByTestId('spar-cap-warnings')).toBeNull();
  });

  test('the same athlete picked twice: the first, slower read never stands over the second', async () => {
    const reads: Array<(entries: unknown) => void> = [];
    install({ role: 'coach', onRecord: (id) => (id === 'ath-rosa' ? new Promise((resolve) => { reads.push(resolve); }) : []) });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    pick('ath-marcus');
    pick('ath-rosa');
    await waitFor(() => expect(reads).toHaveLength(2));
    await act(async () => { reads[1]([entry(AT)]); });
    await act(async () => { reads[0]([]); });
    expect(screen.getByText(`Last entry here: ${WHEN}. Fill this in after they spar.`)).toBeTruthy();
  });

  test('Fix a number: a fix whose answer was lost says the cap was not checked; a number that is no contact says nothing of it', async () => {
    const number = (observationId: string, kind: string) => ({ observationId, kind, value: 2, unit: 'count', dimensions: {}, observedAt: AT });
    const entries = [{ contextId: 'sparring_1', observedAt: AT, observations: [number('ob-1', 'punch_absorbed'), number('ob-2', 'punch_attempted')] }];
    install({ role: 'coach', onRecord: () => entries, answer: (body) => {
      if (body.kind === 'punch_absorbed') throw new Error('offline');
      return { ok: true };
    } });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    fireEvent.click(await screen.findByRole('button', { name: 'Show recent entries' }));
    const fix = async (label: string) => {
      fireEvent.click(await screen.findByRole('button', { name: 'Fix' }));
      // Opening a fix takes the last one's line away.
      expect(screen.queryByText(/The cap check did not come back/)).toBeNull();
      fireEvent.change(within(screen.getByRole('region', { name: 'Fix a number' })).getByLabelText(label), { target: { value: '5' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save fix' }));
    };
    await fix('Punches taken');
    expect(await screen.findByText('The cap check did not come back, so this entry was not checked against a cap.')).toBeTruthy();
    await fix('Thrown');
    await screen.findByText(/^Fixed\./);
    expect(screen.queryByText(/The cap check did not come back/)).toBeNull();
  });

  test.each([['punch_absorbed', 'Punches taken'], ['contact_rounds', 'Rounds with contact']])(
    'Fix a number: staff who raise %s are warned; an athlete is told nothing of a cap', async (kind, label) => {
    const counted = {
      contextId: 'sparring_1', observedAt: AT,
      observations: [{ observationId: 'ob-1', kind, value: null, unit: 'count', dimensions: {}, observedAt: AT }],
    };
    const fix = async () => {
      await waitFor(() => expect((screen.getByRole('button', { name: 'Show recent entries' }) as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(screen.getByRole('button', { name: 'Show recent entries' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Fix' }));
      fireEvent.change(screen.getByLabelText(label), { target: { value: '5' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save fix' }));
      await screen.findByText(/^Fixed\./);
    };
    const staff = install({ role: 'coach', onRecord: () => [counted], answer: byKind({ [kind]: [OVER] }) });
    await screen.findByLabelText('Which athlete is this for');
    pick('ath-rosa');
    await fix();
    expect(screen.getByTestId('spar-cap-warnings').textContent).toContain(OVER.message);
    staff.unmount();
    install({ onRecord: () => [counted] });
    await fix();
    expect(screen.queryByText(/\bcap\b/)).toBeNull();
  });
});
