/**
 * @jest-environment jsdom
 */

// The clearance board replaced a scaffold that showed org-wide SHADOW
// projections under a sports-medicine heading. What these pin: the board
// reads clearance + holds per roster athlete and NOTHING clinical; "no
// record" and a failed read are rendered as action states, never as quiet or
// as cleared; and the loading state withholds every claim.
//
// The second group pins the WRITE surface. Before it existed, POST
// /api/pilot/training-holds had zero client callers: a coach could read that a
// child was held and had no way to hold a child. These tests pin the payload
// the form sends, that a refused write lands as a Law 7 stamp rather than a
// crash or a toast, that a lift goes through, and -- deliberately -- that the
// board still learns the hold's state from the same GET it always used, not
// from the write's own response.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { armOnly, pressArmed } from '@/src/testing/pressArmed';
import type { ReactNode } from 'react';

import SportsMedicinePage from './page';
import { gymDayIso } from '@/src/lib/gymTime';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';
import {
  ATHLETE_SAFETY_PAGE,
  CLEARANCE_BOARD_PAGE,
  DECISION_LOOP_PAGE,
  handOffArrivalAthlete,
  takeArrivalAthlete,
} from '@/components/decisionLoopArrival';

jest.mock('@/components/RoleStandaloneView', () => ({
  __esModule: true,
  default: ({ children }: { readonly children: ReactNode }) => <div>{children}</div>,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href, onClick }: { readonly children: ReactNode; readonly href: string; readonly onClick?: (event: MouseEvent) => void }) => (
    <a href={href} onClick={(event) => { event.preventDefault(); onClick?.(event.nativeEvent); }}>{children}</a>
  ),
}));

const ATHLETE = { athlete_id: 'ath-1', full_name: 'Jordan Doe' };

const CLEARED_STATUS = {
  status_id: 'status-1',
  athlete_id: 'ath-1',
  status: 'cleared',
  effective_at: '2026-08-01T10:00:00.000Z',
  // Fields the surface must never display, present in the payload on purpose
  // so the tests can pin their absence from the DOM.
  restriction_flags: { no_sparring: true },
  source_reference: 'physician-note-123',
};

// A staff read returns whole rows: this athlete's, active.
const HOLD = {
  hold_id: 'hold-7',
  athlete_id: 'ath-1',
  status: 'active',
  scope: 'sparring',
  athlete_explanation: 'Taking a week off contact while your headache settles.',
  lift_condition_text: 'A symptom-free week and a coach check-in.',
};

// The route requires the athlete's sentence and does NOT require a lift
// condition, so this row is a real shape the board has to render, not a
// hypothetical one.
const HOLD_NO_LIFT = {
  hold_id: 'hold-11',
  athlete_id: 'ath-1',
  status: 'active',
  scope: 'all_training',
  athlete_explanation: 'Sitting out this week while your ankle settles.',
  lift_condition_text: '',
};

function mockFetch(overrides: Record<string, () => Response | Promise<Response>> = {}) {
  return jest.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [fragment, responder] of Object.entries(overrides)) {
      if (url.includes(fragment)) return responder();
    }
    if (url.includes('/athletes/list')) {
      return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
    }
    if (url.includes('/shadow/medical-status')) {
      return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
    }
    if (url.includes('/training-holds')) {
      return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  jest.restoreAllMocks();
});

test('the empty state is withheld while the roster is still loading', async () => {
  global.fetch = mockFetch({ '/athletes/list': () => new Promise<Response>(() => {}) });

  render(<SportsMedicinePage />);

  await screen.findByText(/Loading clearance board/);
  expect(screen.queryByText('No athletes on your roster')).toBeNull();
});

test('a cleared athlete shows the badge and date, and no clinical detail leaks', async () => {
  global.fetch = mockFetch();

  render(<SportsMedicinePage />);

  await screen.findByText('Jordan Doe');
  expect(screen.getByText('cleared')).toBeTruthy();
  expect(screen.getByText(/since/)).toBeTruthy();

  // The payload carried restriction flags and a source reference; the surface
  // must not.
  expect(screen.queryByText(/no_sparring/)).toBeNull();
  expect(screen.queryByText(/physician-note-123/)).toBeNull();
});

test('sparring caps are linked from the board, never shown on it (2026-08-15 rule: clearance and holds only)', async () => {
  const fetchMock = mockFetch();
  global.fetch = fetchMock;

  render(<SportsMedicinePage />);

  await screen.findByText('Jordan Doe');
  expect(screen.getByRole('link', { name: 'Sparring and Limits' }).getAttribute('href')).toBe('/coach/sparring-exposure#sparring-caps');
  expect(screen.queryByRole('button', { name: 'Sparring cap' })).toBeNull();
  const urls = (fetchMock as unknown as jest.Mock).mock.calls.map(([input]) => String(input));
  expect(urls.some((url) => url.includes('athlete-contact-caps'))).toBe(false);
});

test('no clearance record reads as an action state, not as quiet', async () => {
  global.fetch = mockFetch({
    '/shadow/medical-status': () => ({ ok: true, json: async () => ({ ok: true, status: null, effectiveStatus: 'no_record' }) }) as Response,
  });

  render(<SportsMedicinePage />);

  await screen.findByText('no record');
  expect(screen.getByText('No clearance record on file. A coach or the office sets one below.')).toBeTruthy();
  // Recommendations and decisions are not refused for it (issue #1474).
  expect(screen.queryByText(/gate blocks/)).toBeNull();
});

test('a failed clearance read says unknown is not cleared', async () => {
  global.fetch = mockFetch({
    '/shadow/medical-status': () => ({ ok: false, json: async () => ({}) }) as Response,
  });

  render(<SportsMedicinePage />);

  await screen.findByText('unavailable');
  expect(screen.getByText(/Unknown is not cleared/)).toBeTruthy();
  expect(screen.queryByText('cleared')).toBeNull();
});

test('an active hold shows its athlete-safe explanation and lift condition', async () => {
  global.fetch = mockFetch({
    '/training-holds': () => ({ ok: true, json: async () => ({ ok: true, holds: [HOLD] }) }) as Response,
  });

  render(<SportsMedicinePage />);

  await screen.findByText(/Active Training Hold — sparring/);
  expect(screen.getByText(HOLD.athlete_explanation)).toBeTruthy();
  expect(screen.getByText(/A symptom-free week and a coach check-in/)).toBeTruthy();

  await waitFor(() => expect(screen.queryByText(/Loading clearance board/)).toBeNull());
});

test('a hold with no lift condition still tells the coach what the athlete is told', async () => {
  // The whole point: this line used to render only when a condition had been
  // written, so a hold could show a stamp, a scope, an explanation and a Lift
  // button while saying nothing about what ends it. RefusalStamp throws rather
  // than render that; TrainingHoldBanner substitutes an honest fallback. This
  // board now does the latter -- throwing here would take a held child off the
  // coach's screen entirely.
  global.fetch = mockFetch({
    '/training-holds': () => ({ ok: true, json: async () => ({ ok: true, holds: [HOLD_NO_LIFT] }) }) as Response,
  });

  render(<SportsMedicinePage />);

  await screen.findByText(/Active Training Hold — all training/);
  expect(screen.getByText(/^Lifts when:/)).toBeTruthy();
  expect(screen.getByText(/ask whoever placed the hold/)).toBeTruthy();
  expect(screen.getByText(/Tell them what ends it/)).toBeTruthy();
});

test('a real lift condition is printed as written, never replaced by the fallback', async () => {
  global.fetch = mockFetch({
    '/training-holds': () => ({ ok: true, json: async () => ({ ok: true, holds: [HOLD] }) }) as Response,
  });

  render(<SportsMedicinePage />);

  await screen.findByText(/Active Training Hold — sparring/);
  expect(screen.getByText(/A symptom-free week and a coach check-in/)).toBeTruthy();
  expect(screen.queryByText(/ask whoever placed the hold/)).toBeNull();
});

/* ---------------------------------------------------------------------------
   Room DNA: --locked means a child is in danger, and nothing else. (Red
   itself is not reserved, OD-2026-09-29-001.)
   ------------------------------------------------------------------------- */

test('no clearance record on file does not wear the medical red', async () => {
  global.fetch = mockFetch({
    '/shadow/medical-status': () => ({ ok: true, json: async () => ({ ok: true, status: null, effectiveStatus: 'no_record' }) }) as Response,
  });

  render(<SportsMedicinePage />);

  const badge = await screen.findByText('no record');
  // Clerical gap, not a clinician's refusal. Still an action state -- one rung
  // down, never cleared.
  expect(badge.className).toContain('badge--restricted');
  expect(badge.className).not.toContain('badge--locked');
});

test('a clinician saying no keeps the medical red', async () => {
  global.fetch = mockFetch({
    '/shadow/medical-status': () =>
      ({
        ok: true,
        json: async () => ({ ok: true, status: { status: 'not_cleared', athlete_id: 'ath-1', effective_at: '2026-08-01T10:00:00.000Z' }, effectiveStatus: 'not_cleared' }),
      }) as Response,
  });

  render(<SportsMedicinePage />);

  const badge = await screen.findByText('not cleared');
  expect(badge.className).toContain('badge--locked');
});

test('a board that would not load is not stamped as a medical emergency', async () => {
  global.fetch = mockFetch({ '/athletes/list': () => ({ ok: false, json: async () => ({}) }) as Response });

  render(<SportsMedicinePage />);

  const alert = await screen.findByRole('alert');
  expect(alert.className).toContain('alert--warning');
  expect(alert.className).not.toContain('alert--critical');
  // Law 3: the glyph and the uppercase label carry it, not the colour.
  expect(within(alert).getByText('Attention')).toBeTruthy();
  expect(screen.getByText(/Unable to load your roster/)).toBeTruthy();
});

/* ---------------------------------------------------------------------------
   Room DNA: the clinic is a room, and this page stands in it.
   ------------------------------------------------------------------------- */

test('the flagship does not paint the Night room over its own wall', async () => {
  global.fetch = mockFetch();

  const { container } = render(<SportsMedicinePage />);
  await screen.findByText('Jordan Doe');

  // This page's content is a CHILD of RoleStandaloneView's .room--clinic
  // element, and nothing on a child is outranked by its ancestor: a
  // full-viewport `bg-[var(--hide-950)]` here painted night ink over the
  // cabinetry AND over the plate layer (.room::after sits at z-index:-1),
  // so the clinic's flagship rendered as the Night room with a green tint.
  // Nothing about that is visible from a unit test, which is exactly why it
  // survived two PRs -- so the class itself is what gets held.
  expect(container.querySelector('[class*="hide-950"]')).toBeNull();
});

test("the masthead stands on the room's own furniture", async () => {
  global.fetch = mockFetch();

  const { container } = render(<SportsMedicinePage />);

  // Feel line: varnished cabinetry, cooler green light. Both were declared in
  // the design system and used by nothing -- nine clinic surfaces, 29 panels,
  // every one of them the same leather every other room is made of.
  const heading = await screen.findByRole('heading', { name: 'Clearance Board' });
  expect(heading.className).toContain('t-gothic');
  expect(container.querySelector('.mat-wood')).toBeTruthy();
  expect(container.querySelector('.lamp.lamp--green')).toBeTruthy();
});

/* ---------------------------------------------------------------------------
   The write surface: placing and lifting a hold.
   ------------------------------------------------------------------------- */

// The route answers a place with the whole row: this athlete's, active.
const PLACED = {
  hold_id: 'hold-9',
  athlete_id: 'ath-1',
  status: 'active',
  scope: 'contact_only',
  athlete_explanation: 'No contact for now while your wrist settles.',
  lift_condition_text: 'A pain-free grip and a coach check-in.',
};

interface WriteHarness {
  posted: Array<Record<string, unknown>>;
  holdReads: () => number;
}

/**
 * A fetch double that distinguishes the hold GET from the hold POST -- they are
 * the same URL -- and lets each test decide what the GET returns on the first
 * read versus every read after it, which is how "the board re-read it" is
 * observable at all.
 */
function mockWriteFetch(options: {
  holdsBefore?: Array<Record<string, unknown>>;
  holdsAfter?: Array<Record<string, unknown>>;
  post?: () => Response;
}): WriteHarness {
  const posted: Array<Record<string, unknown>> = [];
  let holdReads = 0;

  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      if (options.post) return options.post();
      return { ok: true, json: async () => ({ ok: true, hold: PLACED }) } as Response;
    }
    if (url.includes('/athletes/list')) {
      return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
    }
    if (url.includes('/shadow/medical-status')) {
      return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
    }
    if (url.includes('/training-holds')) {
      holdReads += 1;
      const holds = holdReads === 1 ? (options.holdsBefore ?? []) : (options.holdsAfter ?? []);
      return { ok: true, json: async () => ({ ok: true, holds }) } as Response;
    }
    return { ok: true, json: async () => ({ items: [] }) } as Response;
  }) as unknown as typeof fetch;

  return { posted, holdReads: () => holdReads };
}

async function openPlaceForm() {
  await screen.findByText('Jordan Doe');
  fireEvent.click(screen.getByRole('button', { name: 'Place a training hold' }));
  await screen.findByLabelText(/What this athlete reads/);
}

// The rung list offers only what the platform enforces. conditioning_only
// stays display-vocabulary for historical rows, but a coach must not be able
// to promise a pause that nothing stops -- the server refuses it too
// (training-holds route, OPERATIONAL_TRAINING_HOLD_SCOPES).
test('the "What stops" select offers only enforced rungs -- conditioning_only is not among them', async () => {
  mockWriteFetch({ holdsBefore: [], holdsAfter: [] });

  render(<SportsMedicinePage />);
  await openPlaceForm();

  const select = screen.getByLabelText('What stops') as HTMLSelectElement;
  const offered = Array.from(select.options).map((option) => option.value);
  expect(offered).toEqual(['all_training', 'contact_only']);
});

test('the place form sends the payload the route requires, and the board re-reads the hold', async () => {
  const harness = mockWriteFetch({ holdsBefore: [], holdsAfter: [PLACED] });

  render(<SportsMedicinePage />);
  await openPlaceForm();

  fireEvent.change(screen.getByLabelText('What stops'), { target: { value: 'contact_only' } });
  fireEvent.change(screen.getByLabelText(/Why \(category\)/), { target: { value: 'medical' } });
  fireEvent.change(screen.getByLabelText(/What this athlete reads/), {
    target: { value: PLACED.athlete_explanation },
  });
  fireEvent.change(screen.getByLabelText(/What lifts it/), {
    target: { value: PLACED.lift_condition_text },
  });
  fireEvent.change(screen.getByLabelText(/Staff note/), { target: { value: 'Right wrist, seen 08/16.' } });

  const readsBeforeWrite = harness.holdReads();
  fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

  await screen.findByText(/Active Training Hold — contact only/);

  expect(harness.posted).toEqual([
    {
      action: 'place',
      athlete_id: 'ath-1',
      scope: 'contact_only',
      reason_category: 'medical',
      athlete_explanation: PLACED.athlete_explanation,
      lift_condition_text: PLACED.lift_condition_text,
      reason_text: 'Right wrist, seen 08/16.',
    },
  ]);

  // The hold on screen came from a fresh GET, not from the POST response --
  // the read path stays the single source of truth for what is displayed.
  expect(harness.holdReads()).toBeGreaterThan(readsBeforeWrite);
  expect(screen.getByText(PLACED.athlete_explanation)).toBeTruthy();
});

test('a refused placement lands as a stamp carrying the server’s reason, and the page survives', async () => {
  const harness = mockWriteFetch({
    holdsBefore: [],
    holdsAfter: [],
    post: () =>
      ({
        ok: false,
        status: 409,
        json: async () => ({ error: 'Hold already exists: hold-3 is active for this athlete -- lift it first' }),
      }) as Response,
  });

  render(<SportsMedicinePage />);
  await openPlaceForm();

  fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'Resting your wrist.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

  const stamp = await screen.findByText('Hold Not Placed');
  expect(stamp.className).toContain('stamp');
  // Brass, never the bare .stamp: --stamp-red is the same ink as --locked, and
  // RefusalStamp's locked art policy gives red to MEDICALLY_NOT_ALLOWED alone.
  // A write the server bounced is not a medical refusal.
  expect(stamp.className).toContain('stamp--brass');
  expect(screen.getByText(/lift it first/)).toBeTruthy();

  // A refusal is not a crash and not a false claim of protection.
  expect(screen.getByText('Jordan Doe')).toBeTruthy();
  expect(screen.queryByText(/Active Training Hold/)).toBeNull();
  expect(harness.posted).toHaveLength(1);
});

test('a dropped connection on place shows the plain line, never the browser text', async () => {
  mockWriteFetch({
    holdsBefore: [],
    holdsAfter: [],
    post: () => {
      throw new TypeError('Failed to fetch');
    },
  });

  render(<SportsMedicinePage />);
  await openPlaceForm();
  fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'Resting your wrist.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

  await screen.findByText('Hold Not Placed');
  expect(screen.getByText(/The connection dropped, and the screen checked again: the hold did not save\. Your sentences are kept\. Place it again\./)).toBeTruthy();
  expect(screen.queryByText(/Failed to fetch/)).toBeNull();
  // The form is still open with what the coach typed.
  expect((screen.getByLabelText(/What this athlete reads/) as HTMLTextAreaElement).value).toBe('Resting your wrist.');
});

test('a dropped connection on place where the re-read finds a different hold keeps the typed sentence for when it is lifted', async () => {
  mockWriteFetch({
    holdsBefore: [],
    holdsAfter: [HOLD],
    post: () => {
      throw new TypeError('Failed to fetch');
    },
  });

  render(<SportsMedicinePage />);
  await openPlaceForm();
  fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'Resting your wrist.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

  await screen.findByText(/a different hold is already active for this athlete\. It is the one shown\. Your sentences are kept for when it is lifted\./);
  expect(screen.queryByLabelText(/What this athlete reads/)).toBeNull();
});

test('a dropped connection on place, then a read that also fails, says it is not known and keeps the typed sentence', async () => {
  let posted = false;
  let readsFail = true;
  const harness = mockWriteFetch({
    holdsBefore: [],
    holdsAfter: [],
    post: () => {
      throw new TypeError('Failed to fetch');
    },
  });
  const base = global.fetch as jest.Mock;
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') posted = true;
    else if (posted && readsFail && String(input).includes('/training-holds')) throw new TypeError('Failed to fetch');
    return base(input, init);
  }) as unknown as typeof fetch;

  render(<SportsMedicinePage />);
  await openPlaceForm();
  fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'Resting your wrist.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

  await screen.findByText(/It is not known whether the hold was placed, and the screen could not check\./);
  expect(harness.posted).toHaveLength(1);

  // Once a read succeeds the form is back with what the coach typed.
  readsFail = false;
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  const box = await screen.findByLabelText(/What this athlete reads/);
  expect((box as HTMLTextAreaElement).value).toBe('Resting your wrist.');
});

test('a hold with no athlete sentence is refused before the request is sent', async () => {
  const harness = mockWriteFetch({ holdsBefore: [], holdsAfter: [] });

  render(<SportsMedicinePage />);
  await openPlaceForm();
  fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

  const stamp = await screen.findByText('Hold Not Placed');
  // A client-side required-field message is the furthest thing from a medical
  // fact, and it was carrying the room's medical red.
  expect(stamp.className).toContain('stamp--brass');
  expect(screen.getByText(/Write the sentence this athlete reads/)).toBeTruthy();
  expect(harness.posted).toHaveLength(0);
});

describe('a hold an admin placed (OD-2026-10-05-024 ruling 1)', () => {
  // Unmount first: clearing the session while the page is mounted re-renders
  // its Clinic line outside act().
  afterEach(() => {
    cleanup();
    clearRoleSession();
  });

  test('a coach is not offered Lift, and is told only an organization admin can lift it', async () => {
    createPersistentRoleSession('coach');
    mockWriteFetch({ holdsBefore: [{ ...HOLD, placed_by_role: 'organization_admin' }] });

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);

    expect(screen.queryByRole('button', { name: 'Lift this hold' })).toBeNull();
    expect(screen.getByText(/only an organization admin can lift it/)).toBeTruthy();
  });

  test('a coach is still offered Lift on a hold a coach placed', async () => {
    createPersistentRoleSession('coach');
    mockWriteFetch({ holdsBefore: [{ ...HOLD, placed_by_role: 'coach' }] });

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);

    expect(screen.getByRole('button', { name: 'Lift this hold' })).toBeTruthy();
  });

  test('an admin is offered Lift on a hold an admin placed', async () => {
    createPersistentRoleSession('admin');
    mockWriteFetch({ holdsBefore: [{ ...HOLD, placed_by_role: 'admin' }] });

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);

    expect(screen.getByRole('button', { name: 'Lift this hold' })).toBeTruthy();
  });
});

test('lifting an active hold posts the hold id and the board stops showing it', async () => {
  const harness = mockWriteFetch({
    holdsBefore: [HOLD],
    holdsAfter: [],
    post: () => ({ ok: true, json: async () => ({ ok: true, hold: { ...HOLD, athlete_id: 'ath-1', status: 'lifted' } }) }) as Response,
  });

  render(<SportsMedicinePage />);
  await screen.findByText(/Active Training Hold — sparring/);

  fireEvent.change(screen.getByLabelText(/Lift note/), { target: { value: 'Symptom-free week, cleared by the office.' } });
  pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

  await waitFor(() => expect(screen.queryByText(/Active Training Hold/)).toBeNull());

  expect(harness.posted).toEqual([
    { action: 'lift', hold_id: 'hold-7', lift_note: 'Symptom-free week, cleared by the office.' },
  ]);
  // The place control is back, because this athlete is no longer held.
  expect(screen.getByRole('button', { name: 'Place a training hold' })).toBeTruthy();
});

test('one press on Lift this hold lifts nothing; it says whose hold the next press lifts (UXB-03)', async () => {
  const harness = mockWriteFetch({ holdsBefore: [HOLD], holdsAfter: [] });

  render(<SportsMedicinePage />);
  await screen.findByText(/Active Training Hold — sparring/);

  armOnly(screen.getByRole('button', { name: 'Lift this hold' }));
  await act(async () => {});

  expect(harness.posted).toEqual([]);
  expect(screen.getByRole('button', { name: 'Press again: lift Jordan Doe’s hold' })).toBeTruthy();
  expect(screen.getByText(/Active Training Hold — sparring/)).toBeTruthy();
});

test('a dropped connection on lift shows the plain line, never the browser text, and keeps the hold on screen', async () => {
  // The re-read after the drop finds the same hold still active: that is what
  // the record shows, so that is what the row says (HOLDFORM-1, 6A-F2).
  mockWriteFetch({
    holdsBefore: [HOLD],
    holdsAfter: [HOLD],
    post: () => {
      throw new TypeError('Failed to fetch');
    },
  });

  render(<SportsMedicinePage />);
  await screen.findByText(/Active Training Hold — sparring/);
  pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

  await screen.findByText('Hold Not Lifted');
  expect(screen.getByText(/The connection dropped, and the screen checked again: the hold is still active\./)).toBeTruthy();
  expect(screen.queryByText(/Failed to fetch/)).toBeNull();
  expect(screen.getByText(/Active Training Hold — sparring/)).toBeTruthy();
});

/* ---------------------------------------------------------------------------
   HOLDFORM-1 a: the hold form after a lost reply (6A-F2, 6A-F3, 6A-F4).
   ------------------------------------------------------------------------- */
describe('HOLDFORM-1 a: hold form after a lost reply', () => {
  const dropped = () => {
    throw new TypeError('Failed to fetch');
  };

  function liftNoteBox(): HTMLInputElement {
    return screen.getByLabelText('Lift note (optional)') as HTMLInputElement;
  }

  async function liftWithNoteThatDrops(holdsAfter: Array<Record<string, unknown>>, readsFail = false) {
    let posted = false;
    mockWriteFetch({ holdsBefore: [HOLD], holdsAfter, post: dropped });
    if (readsFail) {
      const base = global.fetch as jest.Mock;
      global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') posted = true;
        else if (posted && String(input).includes('/training-holds')) throw new TypeError('Failed to fetch');
        return base(input, init);
      }) as unknown as typeof fetch;
    }
    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);
    fireEvent.change(liftNoteBox(), { target: { value: 'Cleared by the physio.' } });
    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));
  }

  test('6A-F2: lift drop, the re-read finds no hold: no "Hold Not Lifted" stamp and the lift note is cleared', async () => {
    await liftWithNoteThatDrops([]);
    await waitFor(() => expect(screen.queryByText(/Active Training Hold — sparring/)).toBeNull());
    expect(screen.queryByText('Hold Not Lifted')).toBeNull();
    expect(screen.queryByText(/It is not known whether the hold was lifted/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Place a training hold' })).toBeTruthy();
  });

  test('6A-F2: lift drop, the re-read finds a DIFFERENT hold: it is shown, no "Not Lifted" stamp, and its own lift note box starts empty', async () => {
    const OTHER = { ...HOLD, hold_id: 'hold-8', athlete_explanation: 'A different hold, placed meanwhile.' };
    await liftWithNoteThatDrops([OTHER]);
    await screen.findByText(OTHER.athlete_explanation);
    expect(screen.queryByText(HOLD.athlete_explanation)).toBeNull();
    expect(screen.queryByText('Hold Not Lifted')).toBeNull();
    expect(screen.queryByText(/It is not known whether the hold was lifted/)).toBeNull();
    expect(liftNoteBox().value).toBe('');
  });

  test('6A-F2: lift drop, the re-read finds the SAME hold: stamp kept, the note kept', async () => {
    await liftWithNoteThatDrops([HOLD]);
    await screen.findByText(/the screen checked again: the hold is still active\. Your note is kept/);
    expect(screen.getByText('Hold Not Lifted')).toBeTruthy();
    expect(liftNoteBox().value).toBe('Cleared by the physio.');
  });

  test('6A-F2: lift drop and a re-read that fails: not known, hold and note kept', async () => {
    await liftWithNoteThatDrops([], true);
    await screen.findByText(/The connection dropped\. It is not known whether the hold was lifted\./);
    expect(screen.getByText('Hold Not Lifted')).toBeTruthy();
    expect(screen.getByText(/Active Training Hold — sparring/)).toBeTruthy();
    expect(liftNoteBox().value).toBe('Cleared by the physio.');
  });

  // 6A-F4: "it saved" needs every field that was sent, not the sentence alone.
  const TYPED = {
    scope: 'contact_only',
    reason_category: 'medical',
    athlete_explanation: 'Resting your wrist.',
    lift_condition_text: 'A pain-free grip.',
    reason_text: '',
  };
  const SAME_AS_SENT = {
    hold_id: 'hold-20',
    athlete_id: 'ath-1',
    status: 'active',
    ...TYPED,
  };

  async function placeTypedThatDrops(holdsAfter: Array<Record<string, unknown>>) {
    mockWriteFetch({ holdsBefore: [], holdsAfter, post: dropped });
    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText('What stops'), { target: { value: TYPED.scope } });
    fireEvent.change(screen.getByLabelText(/Why \(category\)/), { target: { value: TYPED.reason_category } });
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: `  ${TYPED.athlete_explanation} ` } });
    fireEvent.change(screen.getByLabelText(/What lifts it/), { target: { value: TYPED.lift_condition_text } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));
  }

  test('6A-F4: place drop, the re-read finds a hold with every sent field: it saved, no stamp', async () => {
    await placeTypedThatDrops([SAME_AS_SENT]);
    await screen.findByText(/Active Training Hold — contact only/);
    expect(screen.queryByText('Hold Not Placed')).toBeNull();
  });

  test.each([
    ['scope', { scope: 'all_training' }],
    ['reason category', { reason_category: 'behavioral' }],
    ['lift condition', { lift_condition_text: 'Something else.' }],
    ['staff note', { reason_text: 'Another coach’s note.' }],
  ])('6A-F4: place drop, the re-read finds a hold with the same sentence but a different %s: a different hold, not "saved"', async (_label, change) => {
    await placeTypedThatDrops([{ ...SAME_AS_SENT, ...change }]);
    await screen.findByText(/a different hold is already active for this athlete\. It is the one shown\. Your sentences are kept for when it is lifted\./);
    expect(screen.getByText('Hold Not Placed')).toBeTruthy();
  });

  test('a placement the server did not confirm, whose re-read finds a DIFFERENT hold, keeps the sentences for when that hold is lifted', async () => {
    let holds: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        if (body.action === 'place') {
          holds = [HOLD]; // someone else's hold landed; this answer confirms nothing
          return { ok: true, json: async () => ({ ok: true }) } as Response;
        }
        holds = [];
        return { ok: true, json: async () => ({ ok: true, hold: { ...HOLD, status: 'lifted' } }) } as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) return { ok: true, json: async () => ({ ok: true, holds }) } as Response;
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'Resting your wrist.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));
    await screen.findByText(/Active Training Hold — sparring/);

    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));
    await waitFor(() => expect(screen.queryByText(/Active Training Hold — sparring/)).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Place a training hold' }));
    expect((screen.getByLabelText(/What this athlete reads/) as HTMLTextAreaElement).value).toBe('Resting your wrist.');
  });

  // 6A-F3: the kept sentences stay under the athlete they were typed for.
  const SECOND = { athlete_id: 'ath-2', full_name: 'Riley Poe' };

  function rowOf(name: string): HTMLElement {
    return screen.getByText(name).closest('li') as HTMLElement;
  }

  function twoRowDropFetch(firstPost?: Promise<void>) {
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (firstPost) await firstPost;
        throw new TypeError('Failed to fetch');
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE, SECOND] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;
  }

  function explanationIn(name: string): HTMLTextAreaElement {
    return within(rowOf(name)).getByLabelText(/What this athlete reads/) as HTMLTextAreaElement;
  }

  async function failPlacementForJordan() {
    await screen.findByText('Riley Poe');
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    fireEvent.change(await screen.findByLabelText(/What this athlete reads/), { target: { value: 'Sentence for Jordan.' } });
    fireEvent.change(screen.getByLabelText(/What lifts it/), { target: { value: 'Jordan’s path back.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));
  }

  test('6A-F3: after a failed placement, another athlete’s form opens empty, and the first athlete’s sentences come back on their own row', async () => {
    twoRowDropFetch();
    render(<SportsMedicinePage />);
    await failPlacementForJordan();
    await within(rowOf('Jordan Doe')).findByText(/Your sentences are kept\. Place it again\./);

    fireEvent.click(within(rowOf('Riley Poe')).getByRole('button', { name: 'Place a training hold' }));
    expect(explanationIn('Riley Poe').value).toBe('');
    expect(screen.queryByDisplayValue('Sentence for Jordan.')).toBeNull();
    expect(screen.queryByDisplayValue('Jordan’s path back.')).toBeNull();

    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    expect(explanationIn('Jordan Doe').value).toBe('Sentence for Jordan.');
    expect((within(rowOf('Jordan Doe')).getByLabelText(/What lifts it/) as HTMLInputElement).value).toBe('Jordan’s path back.');
  });

  test('6A-F3: a placement that fails after the coach opened another athlete’s form keeps the sentences under the first athlete only', async () => {
    let release: (() => void) | undefined;
    twoRowDropFetch(new Promise<void>((resolve) => { release = resolve; }));
    render(<SportsMedicinePage />);
    await failPlacementForJordan();
    await within(rowOf('Jordan Doe')).findByRole('button', { name: 'Placing…' });

    fireEvent.click(within(rowOf('Riley Poe')).getByRole('button', { name: 'Place a training hold' }));
    fireEvent.change(explanationIn('Riley Poe'), { target: { value: 'Riley, half written' } });
    await act(async () => { release?.(); });
    await within(rowOf('Jordan Doe')).findByText('Hold Not Placed');
    expect(explanationIn('Riley Poe').value).toBe('Riley, half written');

    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    expect(explanationIn('Jordan Doe').value).toBe('Sentence for Jordan.');
    // Riley's ordinary half-typed form had no failed placement: discarded, as before.
    fireEvent.click(within(rowOf('Riley Poe')).getByRole('button', { name: 'Place a training hold' }));
    expect(explanationIn('Riley Poe').value).toBe('');
  });

  test('6A-F3: an ordinary half-typed form with no failed placement is still discarded when another row opens', async () => {
    twoRowDropFetch();
    render(<SportsMedicinePage />);
    await screen.findByText('Riley Poe');
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    fireEvent.change(explanationIn('Jordan Doe'), { target: { value: 'Never sent.' } });
    fireEvent.click(within(rowOf('Riley Poe')).getByRole('button', { name: 'Place a training hold' }));
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    expect(explanationIn('Jordan Doe').value).toBe('');
  });

  test('6A-F3: sentences brought back once are still kept when the coach moves to another row again', async () => {
    twoRowDropFetch();
    render(<SportsMedicinePage />);
    await failPlacementForJordan();
    await within(rowOf('Jordan Doe')).findByText('Hold Not Placed');
    fireEvent.click(within(rowOf('Riley Poe')).getByRole('button', { name: 'Place a training hold' }));
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    expect(explanationIn('Jordan Doe').value).toBe('Sentence for Jordan.');
    fireEvent.change(explanationIn('Jordan Doe'), { target: { value: 'Sentence for Jordan, edited.' } });

    fireEvent.click(within(rowOf('Riley Poe')).getByRole('button', { name: 'Place a training hold' }));
    expect(explanationIn('Riley Poe').value).toBe('');
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    expect(explanationIn('Jordan Doe').value).toBe('Sentence for Jordan, edited.');
  });

  test('6A-F3: kept sentences that turn out to have saved (found by Check again) are not offered again after that hold is lifted', async () => {
    let holds: Array<Record<string, unknown>> = [];
    let readsFail = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        if (body.action === 'place') {
          holds = [SAME_AS_SENT]; // it saved; the answer is lost and so is the next read
          readsFail = true;
          throw new TypeError('Failed to fetch');
        }
        holds = [];
        return { ok: true, json: async () => ({ ok: true, hold: { ...SAME_AS_SENT, status: 'lifted' } }) } as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        if (readsFail) throw new TypeError('Failed to fetch');
        return { ok: true, json: async () => ({ ok: true, holds }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText('What stops'), { target: { value: TYPED.scope } });
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: TYPED.athlete_explanation } });
    fireEvent.change(screen.getByLabelText(/What lifts it/), { target: { value: TYPED.lift_condition_text } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));
    await screen.findByText(/It is not known whether the hold was placed, and the screen could not check\./);

    readsFail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await screen.findByText(/Active Training Hold — contact only/);
    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));
    await waitFor(() => expect(screen.queryByText(/Active Training Hold — contact only/)).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Place a training hold' }));
    expect((screen.getByLabelText(/What this athlete reads/) as HTMLTextAreaElement).value).toBe('');
  });

  test('6A-F3: Cancel discards the kept sentences', async () => {
    twoRowDropFetch();
    render(<SportsMedicinePage />);
    await failPlacementForJordan();
    await within(rowOf('Jordan Doe')).findByText('Hold Not Placed');
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    expect(explanationIn('Jordan Doe').value).toBe('');
  });

  test('6A-F3: kept sentences live in this page’s memory only: a fresh page (as after a sign-out) never shows them', async () => {
    twoRowDropFetch();
    const first = render(<SportsMedicinePage />);
    await failPlacementForJordan();
    await within(rowOf('Jordan Doe')).findByText('Hold Not Placed');
    first.unmount();

    render(<SportsMedicinePage />);
    await screen.findByText('Riley Poe');
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    expect(explanationIn('Jordan Doe').value).toBe('');
  });
});

test('a refused lift keeps the hold on screen — a child stays held until the server says otherwise', async () => {
  mockWriteFetch({
    holdsBefore: [HOLD],
    holdsAfter: [HOLD],
    post: () =>
      ({
        ok: false,
        status: 400,
        json: async () => ({ error: "Unsupported transition: hold is 'expired' and cannot be lifted" }),
      }) as Response,
  });

  render(<SportsMedicinePage />);
  await screen.findByText(/Active Training Hold — sparring/);

  pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

  await screen.findByText('Hold Not Lifted');
  expect(screen.getByText(/cannot be lifted/)).toBeTruthy();
  expect(screen.getByText(/Active Training Hold — sparring/)).toBeTruthy();
});

/* ---------------------------------------------------------------------------
   A board nobody could read is not an empty board.
   ------------------------------------------------------------------------- */

/*
 * This screen answers one question -- "who is medically cleared" -- and its
 * empty state answers it with "No athletes on your roster", which on this page
 * a coach reads as "nothing to check, everyone may train". A whole-board read
 * failure used to render exactly that sentence. The per-row failure was
 * already fail-closed (the 'unavailable' badge two tests above); only the
 * failure that takes out the whole board escaped, and it escaped into the most
 * reassuring sentence on the page.
 */
describe('a clearance board nobody could read never reads as a clear roster', () => {
  test('a roster the server refused says the board could not be read, and does not say the roster is empty', async () => {
    global.fetch = mockFetch({ '/athletes/list': () => ({ ok: false, json: async () => ({}) }) as Response });

    render(<SportsMedicinePage />);

    expect(await screen.findByText('The clearance board could not be read')).toBeTruthy();
    // This half is the defect itself. A page that adds the honest banner and
    // keeps the reassuring sentence underneath has fixed nothing -- the coach
    // still reads "no athletes to check" and walks onto the floor.
    expect(screen.queryByText('No athletes on your roster')).toBeNull();
  });

  test('a roster read that throws is treated the same as one the server refused', async () => {
    // A dropped connection reaches this page as a rejection rather than a
    // status, and lands in the same catch. A coach must not learn a different
    // fact from a dead network than from a 503.
    global.fetch = mockFetch({
      '/athletes/list': () => Promise.reject(new Error('Network request failed')),
    });

    render(<SportsMedicinePage />);

    expect(await screen.findByText('The clearance board could not be read')).toBeTruthy();
    expect(screen.queryByText('No athletes on your roster')).toBeNull();
  });

  test('a coach who genuinely has nobody is told that, and is not told a read failed', async () => {
    // The other direction, and it is not decoration: without it the tests
    // above pass just as well against a board that claims failure every time
    // it loads, which teaches a coach to read past the one banner that means
    // something.
    global.fetch = mockFetch({ '/athletes/list': () => ({ ok: true, json: async () => ({ items: [] }) }) as Response });

    render(<SportsMedicinePage />);

    expect(await screen.findByText('No athletes on your roster')).toBeTruthy();
    expect(screen.queryByText('The clearance board could not be read')).toBeNull();
  });
});

/* ---------------------------------------------------------------------------
   A hold nobody could read is not "no hold".
   ------------------------------------------------------------------------- */

/*
 * The clearance half of each row was already three-valued (cleared / no record
 * / unavailable). The hold half was two-valued: a failed hold read collapsed to
 * null, and null is the row a child with no hold gets -- name, clearance badge,
 * and a "Place a training hold" button, with nothing saying nobody could look.
 * A coach reading that row before contact work concludes the child is not held.
 */
describe('a hold nobody could read never reads as "no hold"', () => {
  const UNREAD = /Training hold could not be read/;

  function holdRow(): HTMLElement {
    return screen.getByText('Jordan Doe').closest('li') as HTMLElement;
  }

  // Owner decision 2026-10-01 (Jason, "3 B"): on an unread hold the place
  // control is disabled -- present, with its reason beside it, not hidden.
  function expectPlaceDisabledWithReason() {
    const place = within(holdRow()).getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement;
    expect(place.disabled).toBe(true);
    const reason = document.getElementById(place.getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent).toMatch(/Training hold could not be read/);
    expect(reason?.textContent).toMatch(/cannot be placed from this row until it has been read/);
    // Disabled means disabled: a click opens no form.
    fireEvent.click(place);
    expect(screen.queryByLabelText(/What this athlete reads/)).toBeNull();
  }

  test('a hold read the server refused says the hold is unknown on that row', async () => {
    // The refused body is a well-formed "no holds": it is the STATUS that says
    // nobody looked, and the status has to be what the page believes.
    global.fetch = mockFetch({
      '/training-holds': () => ({ ok: false, status: 503, json: async () => ({ ok: true, holds: [] }) }) as Response,
    });

    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');

    expect(within(holdRow()).getByText(UNREAD)).toBeTruthy();
    expect(within(holdRow()).getByText(/Unknown is not “no hold”/)).toBeTruthy();
    expectPlaceDisabledWithReason();
    // And it still does not claim a hold it could not read.
    expect(screen.queryByText(/Active Training Hold/)).toBeNull();
    // The clearance that WAS read is still shown: one failed read does not
    // take the other off the row.
    expect(within(holdRow()).getByText('cleared')).toBeTruthy();
  });

  test('a hold read that throws is treated the same as one the server refused', async () => {
    global.fetch = mockFetch({ '/training-holds': () => Promise.reject(new Error('Network request failed')) });

    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');

    expect(within(holdRow()).getByText(UNREAD)).toBeTruthy();
    expect(screen.queryByText(/Active Training Hold/)).toBeNull();
    expectPlaceDisabledWithReason();
  });

  test('a hold read whose body will not parse is unknown too', async () => {
    global.fetch = mockFetch({
      '/training-holds': () =>
        ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as unknown as Response,
    });

    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');

    expect(within(holdRow()).getByText(UNREAD)).toBeTruthy();
    expectPlaceDisabledWithReason();
  });

  test('a clearance read that throws does not take a hold that was read off the row', async () => {
    global.fetch = mockFetch({
      '/shadow/medical-status': () => Promise.reject(new Error('Network request failed')),
      '/training-holds': () => ({ ok: true, json: async () => ({ ok: true, holds: [HOLD] }) }) as Response,
    });

    render(<SportsMedicinePage />);

    await screen.findByText(/Active Training Hold — sparring/);
    expect(screen.getByText('unavailable')).toBeTruthy();
    expect(screen.queryByText(UNREAD)).toBeNull();
  });

  test('a clearance body that will not parse does not take a hold that was read off the row', async () => {
    global.fetch = mockFetch({
      '/shadow/medical-status': () =>
        ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as unknown as Response,
      '/training-holds': () => ({ ok: true, json: async () => ({ ok: true, holds: [HOLD] }) }) as Response,
    });

    render(<SportsMedicinePage />);

    await screen.findByText(/Active Training Hold — sparring/);
    expect(screen.getByText('unavailable')).toBeTruthy();
    expect(screen.queryByText(UNREAD)).toBeNull();
  });

  test('a 200 that carries no `holds` list is unknown, not "no hold"', async () => {
    // The route always sends a `holds` array to staff. An empty object, an
    // error body or a different shape served with 200 says nothing about holds
    // -- and one of these bodies is carrying a real hold under another key.
    for (const body of [
      {},
      { error: 'upstream' },
      { ok: true, hold: HOLD },
      { ok: true, holds: null },
      { ok: true, holds: { 0: HOLD } },
      // A well-formed "no holds" that does not say ok is not a read.
      { ok: false, holds: [] },
      { holds: [] },
      { ok: 'true', holds: [] },
      { ok: false, holds: [HOLD] },
    ]) {
      global.fetch = mockFetch({ '/training-holds': () => ({ ok: true, json: async () => body }) as Response });

      const { unmount } = render(<SportsMedicinePage />);
      await screen.findByText('Jordan Doe');

      expect(within(holdRow()).getByText(UNREAD)).toBeTruthy();
      expectPlaceDisabledWithReason();
      unmount();
    }
  });

  test('an EMPTY list is the only list that means no hold: an entry that is not a hold is unknown', async () => {
    // `[null]` and `[false]` used to read as "no hold" (first entry falsy);
    // `[{}]` used to render a hold with no sentence and no way to lift it.
    const entries: unknown[] = [
      null,
      false,
      {},
      'hold',
      { ...HOLD, hold_id: undefined },
      { ...HOLD, hold_id: '' },
      { ...HOLD, scope: undefined },
      { ...HOLD, scope: '' },
      { ...HOLD, scope: ' ' },
      { ...HOLD, athlete_explanation: '   ' },
      { ...HOLD, athlete_explanation: 7 },
      { ...HOLD, lift_condition_text: null },
      // A whole, well-formed hold that is not the answer to "this athlete's
      // active hold": someone else's, lifted, or not saying.
      { ...HOLD, athlete_id: 'ath-b', athlete_explanation: 'A SENTENCE WRITTEN FOR ANOTHER CHILD.' },
      { ...HOLD, athlete_id: undefined },
      { ...HOLD, status: 'lifted' },
      { ...HOLD, status: 'expired' },
      { ...HOLD, status: undefined },
    ];
    for (const entry of entries) {
      global.fetch = mockFetch({
        '/training-holds': () => ({ ok: true, json: async () => ({ ok: true, holds: [entry] }) }) as Response,
      });

      const { unmount } = render(<SportsMedicinePage />);
      await screen.findByText('Jordan Doe');

      expect(within(holdRow()).getByText(UNREAD)).toBeTruthy();
      expect(screen.queryByText(/Active Training Hold/)).toBeNull();
      expect(screen.queryByText(/A SENTENCE WRITTEN FOR ANOTHER CHILD/)).toBeNull();
      expectPlaceDisabledWithReason();
      unmount();
    }
    // And a real hold behind a malformed one is not shown as a clean read.
    global.fetch = mockFetch({
      '/training-holds': () => ({ ok: true, json: async () => ({ ok: true, holds: [HOLD, null] }) }) as Response,
    });
    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');
    expect(within(holdRow()).getByText(UNREAD)).toBeTruthy();
  });

  test('an athlete who genuinely has no hold is not told a read failed', async () => {
    // The other direction: a board that says "could not be read" on every row
    // teaches a coach to read past the one line that means something.
    global.fetch = mockFetch();

    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');
    const place = (await screen.findByRole('button', { name: 'Place a training hold' })) as HTMLButtonElement;

    expect(screen.queryByText(UNREAD)).toBeNull();
    expect(place.disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });

  test('a placed hold whose response and re-read both carry nothing is unknown, not "no hold"', async () => {
    // The write committed. The POST body came back unparseable and the re-read
    // failed, so the board has nothing it can show -- and "no hold" is the one
    // thing it knows to be false.
    let holdReads = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        return { ok: true, json: async () => { throw new SyntaxError('Unexpected end of JSON'); } } as unknown as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        holdReads += 1;
        if (holdReads === 1) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
        return { ok: false, status: 503, json: async () => ({}) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await openPlaceForm();
    expect(screen.queryByText(UNREAD)).toBeNull();

    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'Resting your wrist.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

    expect(await screen.findByText(UNREAD)).toBeTruthy();
    expectPlaceDisabledWithReason();
  });

  /** First `failures` hold reads are refused; every read after returns `then`. */
  function mockRecheckFetch(failures: number, then: Array<Record<string, unknown>>) {
    let holdReads = 0;
    const posted: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { ok: true, json: async () => ({ ok: true, hold: PLACED }) } as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        holdReads += 1;
        if (holdReads <= failures) return { ok: false, status: 503, json: async () => ({}) } as Response;
        return { ok: true, json: async () => ({ ok: true, holds: then }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;
    return { posted, holdReads: () => holdReads };
  }

  test('after a successful re-read that finds no hold, the place control is enabled again and works', async () => {
    const harness = mockRecheckFetch(1, []);

    render(<SportsMedicinePage />);
    await screen.findByText(UNREAD);
    expectPlaceDisabledWithReason();

    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));

    await waitFor(() => expect(screen.queryByText(UNREAD)).toBeNull());
    expect(harness.holdReads()).toBe(2);
    const place = screen.getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement;
    expect(place.disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();

    fireEvent.click(place);
    expect(await screen.findByLabelText(/What this athlete reads/)).toBeTruthy();
  });

  test('after a successful re-read that finds a hold, the row shows the hold', async () => {
    mockRecheckFetch(1, [HOLD]);

    render(<SportsMedicinePage />);
    await screen.findByText(UNREAD);

    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));

    await screen.findByText(/Active Training Hold — sparring/);
    expect(screen.queryByText(UNREAD)).toBeNull();
  });

  test('a re-read that fails again leaves the hold unknown and the place control disabled', async () => {
    const harness = mockRecheckFetch(2, []);

    render(<SportsMedicinePage />);
    await screen.findByText(UNREAD);

    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));

    await waitFor(() => expect(harness.holdReads()).toBe(2));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Check again' }) as HTMLButtonElement).disabled).toBe(false),
    );
    expect(within(holdRow()).getByText(UNREAD)).toBeTruthy();
    expectPlaceDisabledWithReason();
    expect(harness.posted).toHaveLength(0);
  });
});

/*
 * After a write, the two directions are not symmetric, and each is pinned.
 */
describe('what the board says when the re-read after a write does not agree', () => {
  const UNREAD = /Training hold could not be read/;

  test('a hold the server just confirmed, then a re-read that says there is none: unknown, not "no hold"', async () => {
    // One of the two is stale. Believing the read shows a held child as free.
    mockWriteFetch({ holdsBefore: [], holdsAfter: [] });

    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: PLACED.athlete_explanation } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

    expect(await screen.findByText(UNREAD)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('a hold the server just confirmed, then a re-read that fails: the confirmed hold is shown', async () => {
    let holdReads = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') return { ok: true, json: async () => ({ ok: true, hold: PLACED }) } as Response;
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        holdReads += 1;
        if (holdReads === 1) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
        return Promise.reject(new Error('Network request failed'));
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: PLACED.athlete_explanation } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

    await screen.findByText(/Active Training Hold — contact only/);
    expect(screen.queryByText(UNREAD)).toBeNull();
  });

  test('a lift the server confirmed, then a re-read that fails: no hold, and the place control is live', async () => {
    // One active hold per athlete, and the server has just said this one is
    // lifted: "no hold" is the committed outcome, not a guess.
    let holdReads = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        return { ok: true, json: async () => ({ ok: true, hold: { ...HOLD, athlete_id: 'ath-1', status: 'lifted' } }) } as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        holdReads += 1;
        if (holdReads === 1) return { ok: true, json: async () => ({ ok: true, holds: [HOLD] }) } as Response;
        return { ok: false, status: 503, json: async () => ({}) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);
    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

    await waitFor(() => expect(screen.queryByText(/Active Training Hold/)).toBeNull());
    expect(screen.queryByText(UNREAD)).toBeNull();
    expect((screen.getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

/*
 * Two rows. Every test above has one athlete, and one athlete cannot show a
 * button on one row being re-enabled by something finishing on another.
 */
describe('one row finishing does not release another row that is still out', () => {
  const SECOND = { athlete_id: 'ath-2', full_name: 'Riley Poe' };

  function rowOf(name: string): HTMLElement {
    return screen.getByText(name).closest('li') as HTMLElement;
  }

  test('a lift in flight on one row stays disabled while a re-check on another row completes', async () => {
    let releaseLift: (() => void) | undefined;
    const liftHeld = new Promise<Response>((resolve) => {
      releaseLift = () => resolve({ ok: true, json: async () => ({ ok: true, hold: { ...HOLD, athlete_id: 'ath-1', status: 'lifted' } }) } as Response);
    });
    const posts: string[] = [];
    let secondReads = 0;
    let firstLifted = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(String(init.body));
        const response = await liftHeld;
        firstLifted = true;
        return response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE, SECOND] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('athlete_id=ath-2')) {
        secondReads += 1;
        if (secondReads === 1) return { ok: false, status: 503, json: async () => ({}) } as Response;
        return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      }
      if (url.includes('/training-holds')) {
        return { ok: true, json: async () => ({ ok: true, holds: firstLifted ? [] : [HOLD] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);

    pressArmed(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Lift this hold' }));
    const lifting = (await within(rowOf('Jordan Doe')).findByRole('button', { name: 'Lifting…' })) as HTMLButtonElement;
    expect(lifting.disabled).toBe(true);

    fireEvent.click(within(rowOf('Riley Poe')).getByRole('button', { name: 'Check again' }));
    await waitFor(() =>
      expect(
        (within(rowOf('Riley Poe')).getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );

    // The other row finished. This one is still out, and still locked.
    const stillLifting = within(rowOf('Jordan Doe')).getByRole('button', { name: 'Lifting…' }) as HTMLButtonElement;
    expect(stillLifting.disabled).toBe(true);
    fireEvent.click(stillLifting);
    expect(posts).toHaveLength(1);

    releaseLift?.();
    await waitFor(() => expect(within(rowOf('Jordan Doe')).queryByText(/Active Training Hold/)).toBeNull());
    expect(posts).toHaveLength(1);
  });

  test('"Check again" is locked while its own read is out', async () => {
    let reads = 0;
    let release: (() => void) | undefined;
    const held = new Promise<Response>((resolve) => {
      release = () => resolve({ ok: true, json: async () => ({ ok: true, holds: [] }) } as Response);
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        reads += 1;
        if (reads === 1) return { ok: false, status: 503, json: async () => ({}) } as Response;
        return held;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));

    const checking = (await screen.findByRole('button', { name: 'Checking…' })) as HTMLButtonElement;
    expect(checking.disabled).toBe(true);
    fireEvent.click(checking);
    expect(reads).toBe(2);

    release?.();
    await waitFor(() => expect(screen.queryByText(/Training hold could not be read/)).toBeNull());
    expect(reads).toBe(2);
  });
});

describe('a refused placement is news about the row', () => {
  test('"already exists" makes the board read the hold it did not know about', async () => {
    // Loaded with no hold; someone else placed one since. The server refuses
    // the second, and the row must stop saying "no hold".
    const harness = mockWriteFetch({
      holdsBefore: [],
      holdsAfter: [HOLD],
      post: () =>
        ({
          ok: false,
          status: 409,
          json: async () => ({ error: 'Hold already exists: hold-7 is active for this athlete -- lift it first' }),
        }) as Response,
    });

    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'Resting your wrist.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

    await screen.findByText(/Active Training Hold — sparring/);
    expect(screen.getByText('Hold Not Placed')).toBeTruthy();
    expect(screen.getByText(/lift it first/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Place a training hold' })).toBeNull();
    expect(harness.holdReads()).toBe(2);
  });

  test('a refusal whose re-read FAILS leaves the hold unknown: the form closes, the place control is disabled, the refusal stays', async () => {
    let holdReads = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        return { ok: false, status: 400, json: async () => ({ error: 'Scope not supported.' }) } as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        holdReads += 1;
        if (holdReads === 1) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
        return { ok: false, status: 503, json: async () => ({}) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    // The server has just contradicted the board (it may be saying "Hold
    // already exists") and the board could not look again. Its last
    // successful read -- "no hold" -- is not something to keep showing.
    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'Resting your wrist.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

    await screen.findByText('Hold Not Placed');
    expect(screen.getByText('Scope not supported.')).toBeTruthy();
    expect(await screen.findByText(/Training hold could not be read/)).toBeTruthy();
    expect(holdReads).toBe(2);
    // The form is gone, and the only way forward is a read that succeeds.
    expect(screen.queryByLabelText(/What this athlete reads/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Place hold' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Check again' }) as HTMLButtonElement).disabled).toBe(false),
    );
    expect(screen.getByText('Hold Not Placed')).toBeTruthy();
  });

  test('after that, a "Check again" that finds no hold gives back the place control, not the old form by itself', async () => {
    // The form was CLOSED, not merely hidden behind the unknown state: a form
    // that pops back open with a sentence nobody is looking at is one click
    // from a hold nobody meant to place.
    let holdReads = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        return { ok: false, status: 400, json: async () => ({ error: 'Scope not supported.' }) } as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        holdReads += 1;
        if (holdReads === 2) return { ok: false, status: 503, json: async () => ({}) } as Response;
        return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'Resting your wrist.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));
    await screen.findByText(/Training hold could not be read/);

    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Check again' }) as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));

    await waitFor(() => expect(screen.queryByText(/Training hold could not be read/)).toBeNull());
    expect(screen.queryByLabelText(/What this athlete reads/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test('a placement whose response carries something that is not a hold, and whose re-read fails, is unknown', async () => {
    // The POST said ok and handed back `{}` under `hold`. That is not a hold
    // to paint on the board.
    let holdReads = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') return { ok: true, json: async () => ({ ok: true, hold: {} }) } as Response;
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        holdReads += 1;
        if (holdReads === 1) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
        return { ok: false, status: 503, json: async () => ({}) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'Resting your wrist.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

    expect(await screen.findByText(/Training hold could not be read/)).toBeTruthy();
    expect(screen.queryByText(/Active Training Hold/)).toBeNull();
  });

  test('a refusal whose re-read finds no hold keeps the form open with what was typed', async () => {
    // The other direction: an ordinary refusal with a board that CAN look
    // again must not cost the coach their sentence.
    const harness = mockWriteFetch({
      holdsBefore: [],
      holdsAfter: [],
      post: () => ({ ok: false, status: 400, json: async () => ({ error: 'Scope not supported.' }) }) as Response,
    });

    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'Resting your wrist.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

    await screen.findByText('Hold Not Placed');
    await waitFor(() => expect(harness.holdReads()).toBe(2));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Place hold' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(/Training hold could not be read/)).toBeNull();
    expect((screen.getByLabelText(/What this athlete reads/) as HTMLTextAreaElement).value).toBe('Resting your wrist.');
  });

});

/*
 * A 2xx is not a confirmation. "No hold" after a lift whose re-read failed is
 * only safe because the server CONFIRMED the lift -- so the confirmation has
 * to be one: ok, this hold, lifted.
 */
describe('a lift the server did not actually confirm never becomes "no hold" without a read', () => {
  const UNREAD = /Training hold could not be read/;
  const LIFTED = { ...HOLD, athlete_id: 'ath-1', status: 'lifted' };

  function liftBoard(post: () => Response, rereadHolds: 'fail' | Array<Record<string, unknown>>) {
    let holdReads = 0;
    const posted: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posted.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return post();
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        holdReads += 1;
        if (holdReads === 1) return { ok: true, json: async () => ({ ok: true, holds: [HOLD] }) } as Response;
        if (rereadHolds === 'fail') return { ok: false, status: 503, json: async () => ({}) } as Response;
        return { ok: true, json: async () => ({ ok: true, holds: rereadHolds }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;
    return { posted, holdReads: () => holdReads };
  }

  const NOT_A_CONFIRMATION: Array<[string, () => Response]> = [
    ['a body that will not parse', () => ({ ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } }) as unknown as Response],
    ['an empty object', () => ({ ok: true, json: async () => ({}) }) as Response],
    ['ok:false with a lifted hold', () => ({ ok: true, json: async () => ({ ok: false, hold: LIFTED }) }) as Response],
    ['ok:true with no hold', () => ({ ok: true, json: async () => ({ ok: true }) }) as Response],
    ['ok:true with a hold that is still active', () => ({ ok: true, json: async () => ({ ok: true, hold: { ...HOLD, status: 'active' } }) }) as Response],
    ['ok:true with a hold that has no status', () => ({ ok: true, json: async () => ({ ok: true, hold: HOLD }) }) as Response],
    ['ok:true with a DIFFERENT hold lifted', () => ({ ok: true, json: async () => ({ ok: true, hold: { ...LIFTED, hold_id: 'hold-other' } }) }) as Response],
    ['ok:true with another athlete’s hold lifted', () => ({ ok: true, json: async () => ({ ok: true, hold: { ...LIFTED, athlete_id: 'ath-other' } }) }) as Response],
    ['ok:true with a lifted hold that names no athlete', () => ({ ok: true, json: async () => ({ ok: true, hold: { ...HOLD, athlete_id: undefined, status: 'lifted' } }) }) as Response],
    ['ok:true with a malformed hold', () => ({ ok: true, json: async () => ({ ok: true, hold: { status: 'lifted' } }) }) as Response],
  ];

  test.each(NOT_A_CONFIRMATION)('%s, then a re-read that fails: the hold stays on screen and the coach is told', async (_name, post) => {
    const harness = liftBoard(post, 'fail');

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);
    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

    await screen.findByText('Hold Not Lifted');
    expect(screen.getByText(/did not confirm this lift/)).toBeTruthy();
    expect(harness.holdReads()).toBe(2);
    // Still held on screen; no live place control, no "could not be read".
    expect(screen.getByText(/Active Training Hold — sparring/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Place a training hold' })).toBeNull();
    expect(screen.queryByText(UNREAD)).toBeNull();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Lift this hold' }) as HTMLButtonElement).disabled).toBe(false));
  });

  test('truthy is not true: ok:1 or ok:"true" on a lift is not a confirmation', async () => {
    for (const ok of [1, 'true']) {
      liftBoard(() => ({ ok: true, json: async () => ({ ok, hold: LIFTED }) }) as Response, 'fail');

      const { unmount } = render(<SportsMedicinePage />);
      await screen.findByText(/Active Training Hold — sparring/);
      pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

      await screen.findByText('Hold Not Lifted');
      expect(screen.getByText(/Active Training Hold — sparring/)).toBeTruthy();
      unmount();
    }
  });

  test('an unconfirmed lift keeps the lift note the coach wrote', async () => {
    liftBoard(() => ({ ok: true, json: async () => ({}) }) as Response, 'fail');

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);
    fireEvent.change(screen.getByLabelText(/Lift note/), { target: { value: 'Symptom-free week.' } });
    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

    await screen.findByText('Hold Not Lifted');
    expect((screen.getByLabelText(/Lift note/) as HTMLInputElement).value).toBe('Symptom-free week.');
  });

  test('a CONFIRMED lift still re-reads: a new hold placed meanwhile is shown, not "no hold"', async () => {
    const NEWER = { ...HOLD, hold_id: 'hold-newer', scope: 'all_training', athlete_explanation: 'A newer hold.' };
    const harness = liftBoard(() => ({ ok: true, json: async () => ({ ok: true, hold: LIFTED }) }) as Response, [NEWER]);

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);
    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

    await screen.findByText(/Active Training Hold — all training/);
    expect(screen.getByText('A newer hold.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Place a training hold' })).toBeNull();
    expect(harness.holdReads()).toBe(2);
  });

  test('an unconfirmed lift whose re-read finds a DIFFERENT hold says so, and shows that hold', async () => {
    const OTHER = { ...HOLD, hold_id: 'hold-other', scope: 'all_training', athlete_explanation: 'A different hold.' };
    liftBoard(() => ({ ok: true, json: async () => ({}) }) as Response, [OTHER]);

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);
    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

    await screen.findByText(/a different hold is now active for this athlete/);
    expect(screen.getByText('A different hold.')).toBeTruthy();
    expect(screen.queryByText(/The hold is still shown/)).toBeNull();
  });

  test('a lift the server REFUSES re-reads the row: "already lifted" does not leave a lifted hold on screen', async () => {
    // The lift went through earlier and nobody heard. The retry is refused
    // with "hold is 'lifted' and cannot be lifted" -- and the row used to keep
    // showing it as active, with no place control, until a page reload.
    const harness = liftBoard(
      () => ({ ok: false, status: 400, json: async () => ({ error: "Unsupported transition: hold is 'lifted' and cannot be lifted" }) }) as Response,
      [],
    );

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);
    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

    await waitFor(() => expect(screen.queryByText(/Active Training Hold/)).toBeNull());
    expect(harness.holdReads()).toBe(2);
    expect(screen.getByText(/cannot be lifted/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test('a lift the server refuses, with a re-read that fails, keeps the hold on screen', async () => {
    liftBoard(
      () => ({ ok: false, status: 400, json: async () => ({ error: 'Not allowed.' }) }) as Response,
      'fail',
    );

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);
    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

    await screen.findByText('Not allowed.');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Lift this hold' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByText(/Active Training Hold — sparring/)).toBeTruthy();
    expect(screen.queryByText(UNREAD)).toBeNull();
  });

  test('not a confirmation, but the re-read finds no hold: the READ says no hold, and that is shown', async () => {
    liftBoard(() => ({ ok: true, json: async () => ({}) }) as Response, []);

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);
    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

    await waitFor(() => expect(screen.queryByText(/Active Training Hold/)).toBeNull());
    expect(screen.queryByText('Hold Not Lifted')).toBeNull();
    expect((screen.getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test('not a confirmation, and the re-read still finds the hold: held, and the coach is told', async () => {
    liftBoard(() => ({ ok: true, json: async () => ({ ok: true }) }) as Response, [HOLD]);

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);
    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

    await screen.findByText('Hold Not Lifted');
    expect(screen.getByText(/Active Training Hold — sparring/)).toBeTruthy();
  });

  test('a genuine confirmation with the athlete named, then a failed re-read: no hold', async () => {
    liftBoard(() => ({ ok: true, json: async () => ({ ok: true, hold: LIFTED }) }) as Response, 'fail');

    render(<SportsMedicinePage />);
    await screen.findByText(/Active Training Hold — sparring/);
    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));

    await waitFor(() => expect(screen.queryByText(/Active Training Hold/)).toBeNull());
    expect(screen.queryByText('Hold Not Lifted')).toBeNull();
    expect((screen.getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test('a placement answered with an ok that is not exactly true is not a confirmed hold either', async () => {
    let holdReads = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') return { ok: true, json: async () => ({ ok: 1, hold: PLACED }) } as Response;
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        holdReads += 1;
        if (holdReads === 1) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
        return { ok: false, status: 503, json: async () => ({}) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: PLACED.athlete_explanation } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));

    expect(await screen.findByText(UNREAD)).toBeTruthy();
    expect(screen.queryByText(/Active Training Hold/)).toBeNull();
  });
});

/*
 * A lapsed clearance is still STORED as 'cleared' -- the record of who cleared
 * this athlete must not vanish -- and the route says so beside it:
 * effectiveStatus 'cleared_expired', which is what the gates act on. This board
 * printed the stored word, so a coach scanning the roster before contact work
 * read a green "cleared" for a child the gate would refuse. Words, rung and
 * date: OD-2026-10-01-007 section 4.
 */
describe('a lapsed clearance beside a current one', () => {
  // Issue #1474: the sentence no longer claims recommendations are blocked.
  const LAPSED_SENTENCE = 'This clearance passed its end date, so it no longer counts.';
  const CURRENT = { athlete_id: 'ath-1', full_name: 'Jordan Doe' };
  const LAPSED = { athlete_id: 'ath-2', full_name: 'Sam Roe' };
  const LAPSED_STATUS = {
    ...CLEARED_STATUS,
    status_id: 'status-2',
    athlete_id: 'ath-2',
    effective_at: '2026-06-01T16:00:00.000Z',
    // As the route sends it: `expires_at::text`, Postgres text, not ISO.
    expires_at: '2026-09-01 16:00:00+00',
  };
  // A clearance still in force that HAS an end date, in the future.
  const CURRENT_STATUS = { ...CLEARED_STATUS, expires_at: '2099-01-01 16:00:00+00' };

  function rowOf(name: string): HTMLElement {
    return screen.getByText(name).closest('li') as HTMLElement;
  }

  function installRoster(lapsedBody: unknown) {
    global.fetch = mockFetch({
      '/athletes/list': () => ({ ok: true, json: async () => ({ items: [CURRENT, LAPSED] }) }) as Response,
      'medical-status?athleteId=ath-1': () =>
        ({ ok: true, json: async () => ({ ok: true, status: CURRENT_STATUS, effectiveStatus: 'cleared' }) }) as Response,
      'medical-status?athleteId=ath-2': () => ({ ok: true, json: async () => lapsedBody }) as Response,
    });
  }

  test('the current one reads "cleared since"; the lapsed one reads "clearance expired", amber, with its end date and the sentence', async () => {
    installRoster({ ok: true, status: LAPSED_STATUS, effectiveStatus: 'cleared_expired' });

    render(<SportsMedicinePage />);
    await screen.findByText('Sam Roe');

    const current = within(rowOf('Jordan Doe'));
    expect(current.getByText('cleared').className).toContain('badge--cleared');
    expect(current.getByText('since 8/1/2026')).toBeTruthy();
    expect(current.queryByText('clearance expired')).toBeNull();
    expect(current.queryByText(LAPSED_SENTENCE)).toBeNull();
    expect(current.queryByText(/expired/)).toBeNull();

    const lapsed = within(rowOf('Sam Roe'));
    const badge = lapsed.getByText('clearance expired');
    expect(badge.className).toContain('badge--restricted');
    expect(badge.className).not.toContain('badge--cleared');
    expect(badge.className).not.toContain('badge--locked');
    expect(lapsed.getByText(LAPSED_SENTENCE)).toBeTruthy();
    expect(lapsed.getByText('expired 9/1/2026')).toBeTruthy();
    // Neither the stored word, nor the raw enum, nor the date it was cleared
    // "since" is on the lapsed row.
    expect(lapsed.queryByText('cleared')).toBeNull();
    expect(lapsed.queryByText('cleared_expired')).toBeNull();
    expect(lapsed.queryByText(/since/)).toBeNull();
    expect(rowOf('Sam Roe').querySelector('.badge--cleared')).toBeNull();
    expect(lapsed.queryByText('unavailable')).toBeNull();
    // Still no clinical detail on the surface.
    expect(screen.queryByText(/physician-note-123/)).toBeNull();
  });

  test('the end date is read on a browser whose Date takes only ISO 8601, from the text form the database sends', async () => {
    const RealDate = Date;
    const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;
    class IsoOnlyDate extends RealDate {
      constructor(...args: unknown[]) {
        const refused = args.length === 1 && typeof args[0] === 'string' && !ISO.test(args[0]);
        super(...((refused ? [Number.NaN] : args) as [number]));
      }
    }
    // The stand-in refuses what it should and reads what it should.
    expect(Number.isNaN(new IsoOnlyDate(LAPSED_STATUS.expires_at).getTime())).toBe(true);
    expect(Number.isNaN(new IsoOnlyDate('2026-09-01T16:00:00+00:00').getTime())).toBe(false);

    global.Date = IsoOnlyDate as unknown as DateConstructor;
    try {
      installRoster({ ok: true, status: LAPSED_STATUS, effectiveStatus: 'cleared_expired' });

      render(<SportsMedicinePage />);
      await screen.findByText('Sam Roe');

      expect(within(rowOf('Sam Roe')).getByText('expired 9/1/2026')).toBeTruthy();
      expect(within(rowOf('Jordan Doe')).getByText('since 8/1/2026')).toBeTruthy();
    } finally {
      global.Date = RealDate;
    }
  });

  test.each([
    ['2026-09-01 16:00:00.123456+00', '9/1/2026'],
    ['2026-09-02 03:30:00+00', '9/1/2026'],
    ['2026-09-01 16:00:00-04', '9/1/2026'],
    ['2026-09-01T16:00:00.000Z', '9/1/2026'],
    ['2026-09-01T16:00:00+00:00', '9/1/2026'],
  ])('an end date sent as %s prints as the gym\'s day, %s', async (expiresAt, day) => {
    installRoster({ ok: true, status: { ...LAPSED_STATUS, expires_at: expiresAt }, effectiveStatus: 'cleared_expired' });

    render(<SportsMedicinePage />);
    await screen.findByText('Sam Roe');

    expect(within(rowOf('Sam Roe')).getByText(`expired ${day}`)).toBeTruthy();
  });

  test.each([
    ['no end date in the row', undefined],
    ['an end date that is not a date', 'not-a-date'],
    ['an end date that is not a string', 20260901],
  ])('lapsed with %s: still "clearance expired", with no date printed and never "since"', async (_name, expiresAt) => {
    installRoster({ ok: true, status: { ...LAPSED_STATUS, expires_at: expiresAt }, effectiveStatus: 'cleared_expired' });

    render(<SportsMedicinePage />);
    await screen.findByText('Sam Roe');

    const lapsed = within(rowOf('Sam Roe'));
    expect(lapsed.getByText('clearance expired')).toBeTruthy();
    expect(lapsed.getByText(LAPSED_SENTENCE)).toBeTruthy();
    expect(lapsed.queryByText(/^expired/)).toBeNull();
    expect(lapsed.queryByText(/since/)).toBeNull();
    expect(lapsed.queryByText('cleared')).toBeNull();
  });

  test.each(['restricted', 'not_cleared', 'pending'])('a stored "%s" is printed when effectiveStatus agrees with it', async (stored) => {
    installRoster({ ok: true, status: { ...LAPSED_STATUS, status: stored }, effectiveStatus: stored });

    render(<SportsMedicinePage />);
    await screen.findByText('Sam Roe');

    const row = within(rowOf('Sam Roe'));
    expect(row.getByText(stored.replace('_', ' '))).toBeTruthy();
    expect(row.queryByText('clearance expired')).toBeNull();
    expect(row.queryByText('unavailable')).toBeNull();
    expect(rowOf('Sam Roe').querySelector('.badge--cleared')).toBeNull();
  });

  // The board is read once, when it opens. A clearance that was in force then
  // and runs out an hour later went on reading "cleared" until somebody
  // reloaded: the same mismatch with the gate, arrived at by waiting. A row
  // whose clearance has an end date is now read again when that date arrives,
  // and shows what the route answers.
  describe('a clearance that runs out while the board is open', () => {
    const NOW = Date.parse('2026-09-01T15:59:30.000Z');
    // Thirty seconds after NOW, as the route sends it.
    const SOON_STATUS = { ...LAPSED_STATUS, expires_at: '2026-09-01 16:00:00+00' };
    const STILL_CLEARED = { ok: true, status: SOON_STATUS, effectiveStatus: 'cleared' };
    const NOW_LAPSED = { ok: true, status: SOON_STATUS, effectiveStatus: 'cleared_expired' };
    const asResponse = (body: unknown) => ({ ok: true, json: async () => body }) as Response;

    let answer: () => Response | Promise<Response>;
    let reads: { current: number; lapsing: number };

    function installOpenBoard(first: unknown) {
      reads = { current: 0, lapsing: 0 };
      answer = () => asResponse(first);
      global.fetch = mockFetch({
        '/athletes/list': () => asResponse({ items: [CURRENT, LAPSED] }),
        // In force until 2099: a timer that must wait, a minute at a time.
        'medical-status?athleteId=ath-1': () => {
          reads.current += 1;
          return asResponse({ ok: true, status: CURRENT_STATUS, effectiveStatus: 'cleared' });
        },
        'medical-status?athleteId=ath-2': () => {
          reads.lapsing += 1;
          return answer();
        },
      });
    }

    async function pass(ms: number) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });
    }

    async function openBoard(first: unknown = STILL_CLEARED) {
      installOpenBoard(first);
      const view = render(<SportsMedicinePage />);
      await screen.findByText('Sam Roe');
      return view;
    }

    function expectStillCleared() {
      const row = within(rowOf('Sam Roe'));
      expect(row.getByText('cleared').className).toContain('badge--cleared');
      expect(row.getByText('since 6/1/2026')).toBeTruthy();
      expect(row.queryByText('clearance expired')).toBeNull();
    }

    function expectLapsed() {
      const row = within(rowOf('Sam Roe'));
      expect(row.getByText('clearance expired').className).toContain('badge--restricted');
      expect(row.getByText(LAPSED_SENTENCE)).toBeTruthy();
      expect(row.getByText('expired 9/1/2026')).toBeTruthy();
      expect(row.queryByText('cleared')).toBeNull();
      expect(row.queryByText(/since/)).toBeNull();
      expect(rowOf('Sam Roe').querySelector('.badge--cleared')).toBeNull();
    }

    beforeEach(() => {
      jest.useFakeTimers({ now: NOW });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    test('with nothing pressed: green "cleared" until the end date, then "clearance expired", the sentence and "expired <date>"', async () => {
      await openBoard();
      expectStillCleared();
      expect(reads.lapsing).toBe(1);

      // Not before the end date: nothing is asked and nothing changes.
      await pass(25_000);
      expect(reads.lapsing).toBe(1);
      expectStillCleared();

      answer = () => asResponse(NOW_LAPSED);
      await pass(6_000);

      expect(reads.lapsing).toBe(2);
      expectLapsed();
      // The other athlete's row is not touched, and is not asked about.
      expect(within(rowOf('Jordan Doe')).getByText('cleared').className).toContain('badge--cleared');
      expect(within(rowOf('Jordan Doe')).getByText('since 8/1/2026')).toBeTruthy();
      expect(reads.current).toBe(1);

      // Once the route has said it lapsed, the row is not asked about again.
      await pass(120_000);
      expect(reads.lapsing).toBe(2);
    });

    test('the board does not decide it from the date: while the route still answers "cleared", the row stays cleared and is asked again', async () => {
      await openBoard();

      // This device's clock is ahead of the server's.
      await pass(31_000);
      expect(reads.lapsing).toBe(2);
      expectStillCleared();

      answer = () => asResponse(NOW_LAPSED);
      await pass(30_000);
      expect(reads.lapsing).toBe(3);
      expectLapsed();
    });

    test.each<[string, () => Response | Promise<Response>]>([
      ['is refused', () => ({ ok: false, json: async () => ({}) }) as Response],
      ['throws', () => Promise.reject(new Error('Network request failed'))],
      ['comes back with no effectiveStatus', () => asResponse({ ok: true, status: SOON_STATUS })],
    ])('a re-read that %s leaves the row unavailable, not cleared', async (_name, failing) => {
      await openBoard();

      answer = failing;
      await pass(31_000);

      const row = within(rowOf('Sam Roe'));
      expect(row.getByText('unavailable')).toBeTruthy();
      expect(row.getByText(/Unknown is not cleared/)).toBeTruthy();
      expect(row.queryByText('cleared')).toBeNull();
      expect(row.queryByText(/since/)).toBeNull();
      expect(rowOf('Sam Roe').querySelector('.badge--cleared')).toBeNull();
      // The other athlete's row is as it was.
      expect(within(rowOf('Jordan Doe')).getByText('cleared').className).toContain('badge--cleared');

      // And it is asked about again: when the route answers, the row has its
      // status back with nothing pressed.
      const before = reads.lapsing;
      answer = () => asResponse(NOW_LAPSED);
      await pass(30_000);
      expect(reads.lapsing).toBe(before + 1);
      expectLapsed();
      expect(within(rowOf('Sam Roe')).queryByText('unavailable')).toBeNull();
    });

    test('a row that could not be read when the board opened is not asked about on a timer', async () => {
      await openBoard({ ok: true, status: SOON_STATUS });

      expect(within(rowOf('Sam Roe')).getByText('unavailable')).toBeTruthy();
      await pass(5 * 60_000);
      expect(reads.lapsing).toBe(1);
    });

    test('a clearance renewed in the meantime stays cleared, and its new end date is waited for in turn', async () => {
      await openBoard();

      const renewed = { ...SOON_STATUS, status_id: 'status-3', effective_at: '2026-09-01T15:59:45.000Z', expires_at: '2026-09-01 16:03:00+00' };
      answer = () => asResponse({ ok: true, status: renewed, effectiveStatus: 'cleared' });
      await pass(31_000);
      expect(reads.lapsing).toBe(2);
      expect(within(rowOf('Sam Roe')).getByText('cleared').className).toContain('badge--cleared');

      // Nothing more until the new end date.
      await pass(2 * 60_000);
      expect(reads.lapsing).toBe(2);

      answer = () => asResponse({ ok: true, status: renewed, effectiveStatus: 'cleared_expired' });
      await pass(60_000);
      expect(reads.lapsing).toBe(3);
      expect(within(rowOf('Sam Roe')).getByText('clearance expired')).toBeTruthy();
    });

    test('an answer that arrives after a newer one does not paint over it', async () => {
      await openBoard();

      let releaseStale: (response: Response) => void = () => {};
      answer = () => new Promise<Response>((resolve) => { releaseStale = resolve; });
      await pass(31_000);
      expect(reads.lapsing).toBe(2);
      expectStillCleared();

      answer = () => asResponse(NOW_LAPSED);
      await pass(30_000);
      expect(reads.lapsing).toBe(3);
      expectLapsed();

      // The first re-read finally answers, with what was true when it was sent.
      await act(async () => {
        releaseStale(asResponse(STILL_CLEARED));
      });
      await pass(1_000);
      expectLapsed();
    });

    test('a far end date is waited for a minute at a time, never with one long delay, and asks nothing early', async () => {
      // Every delay the page asks the (fake) clock for. A wrapper, not a
      // spy: a spy on the fake setTimeout is put back by the file's own
      // restoreAllMocks after the real clock has returned.
      const fakeSetTimeout = global.setTimeout;
      const delays: number[] = [];
      const recording = Object.assign(
        ((handler: () => void, ms?: number) => {
          delays.push(Number(ms ?? 0));
          return fakeSetTimeout(handler, ms);
        }) as unknown as typeof setTimeout,
        fakeSetTimeout,
      );
      global.setTimeout = recording;
      try {
        await openBoard({ ok: true, status: { ...SOON_STATUS, expires_at: '2026-12-01 16:00:00+00' }, effectiveStatus: 'cleared' });

        await pass(5 * 60_000);

        expect(reads.lapsing).toBe(1);
        expect(reads.current).toBe(1);
        expectStillCleared();
        expect(delays).toContain(60_000);
        expect(Math.max(...delays)).toBeLessThanOrEqual(60_000);
      } finally {
        if (global.setTimeout === recording) global.setTimeout = fakeSetTimeout;
      }
    });

    test('a tablet that slept through the end date asks within a minute of waking, not when its long timer would have run out', async () => {
      // Ends in two hours.
      await openBoard({ ok: true, status: { ...SOON_STATUS, expires_at: '2026-09-01 18:00:00+00' }, effectiveStatus: 'cleared' });
      await pass(10_000);
      expect(reads.lapsing).toBe(1);

      // Asleep for three hours: the wall clock moves, no timer runs.
      jest.setSystemTime(Date.now() + 3 * 60 * 60 * 1000);
      answer = () => asResponse({ ok: true, status: { ...SOON_STATUS, expires_at: '2026-09-01 18:00:00+00' }, effectiveStatus: 'cleared_expired' });
      await pass(60_000);

      expect(reads.lapsing).toBe(2);
      expect(within(rowOf('Sam Roe')).getByText('clearance expired')).toBeTruthy();
      expect(rowOf('Sam Roe').querySelector('.badge--cleared')).toBeNull();
    });

    test.each([
      ['a clearance with no end date', { ok: true, status: { ...SOON_STATUS, expires_at: null }, effectiveStatus: 'cleared' }],
      ['a clearance whose end date is not a date', { ok: true, status: { ...SOON_STATUS, expires_at: 'not-a-date' }, effectiveStatus: 'cleared' }],
      ['a restricted row with an end date', { ok: true, status: { ...SOON_STATUS, status: 'restricted' }, effectiveStatus: 'restricted' }],
      ['a clearance already lapsed', NOW_LAPSED],
    ])('%s is never asked about again', async (_name, body) => {
      await openBoard(body);

      await pass(5 * 60_000);

      expect(reads.lapsing).toBe(1);
    });

    test('a board that has been closed asks nothing', async () => {
      const view = await openBoard();

      view.unmount();
      await pass(120_000);

      expect(reads.lapsing).toBe(1);
    });
  });
});

/*
 * "cleared" is printed only from a success envelope carrying this athlete's
 * status row. The hold half of the row was tightened first; the clearance
 * half had the same hole.
 */
describe('a clearance nobody actually read never reads as cleared, or as "no record"', () => {
  function clearanceRow(): HTMLElement {
    return screen.getByText('Jordan Doe').closest('li') as HTMLElement;
  }

  const NOT_A_CLEARANCE: Array<[string, unknown]> = [
    // Each keeps an effectiveStatus that agrees with its row, so it is refused
    // for the reason its name gives and not for a missing field.
    ['ok:false with a cleared row', { ok: false, status: CLEARED_STATUS, effectiveStatus: 'cleared' }],
    ['no ok at all with a cleared row', { status: CLEARED_STATUS, effectiveStatus: 'cleared' }],
    ['a cleared row for another athlete', { ok: true, status: { ...CLEARED_STATUS, athlete_id: 'SOMEONE-ELSE' }, effectiveStatus: 'cleared' }],
    ['a row that names no athlete', { ok: true, status: { status: 'cleared', effective_at: '2026-08-01T10:00:00.000Z' }, effectiveStatus: 'cleared' }],
    ['a row with a status that is not one of the four', { ok: true, status: { ...CLEARED_STATUS, status: 'fine' }, effectiveStatus: 'fine' }],
    ['a row with no date', { ok: true, status: { ...CLEARED_STATUS, effective_at: undefined }, effectiveStatus: 'cleared' }],
    ['an empty object', {}],
    ['ok:false with an error and a null status', { ok: false, error: 'upstream', status: null, effectiveStatus: 'no_record' }],
    ['ok:true with no status key', { ok: true, effectiveStatus: 'no_record' }],
    ['a status that is a bare string', { ok: true, status: 'cleared', effectiveStatus: 'cleared' }],
    // The word printed is the route's effectiveStatus, and only when it agrees
    // with the row it came with. Each of these is a whole, valid row (or a
    // valid "no row") beside an effectiveStatus that is absent or contradicts
    // it.
    ['a cleared row with NO effectiveStatus', { ok: true, status: CLEARED_STATUS }],
    ['no row with NO effectiveStatus', { ok: true, status: null }],
    ['no row beside effectiveStatus "cleared"', { ok: true, status: null, effectiveStatus: 'cleared' }],
    ['a cleared row beside effectiveStatus "no_record"', { ok: true, status: CLEARED_STATUS, effectiveStatus: 'no_record' }],
    ['a restricted row beside effectiveStatus "cleared"', { ok: true, status: { ...CLEARED_STATUS, status: 'restricted' }, effectiveStatus: 'cleared' }],
    ['a cleared row beside effectiveStatus "restricted"', { ok: true, status: CLEARED_STATUS, effectiveStatus: 'restricted' }],
    ['a pending row beside effectiveStatus "cleared_expired"', { ok: true, status: { ...CLEARED_STATUS, status: 'pending' }, effectiveStatus: 'cleared_expired' }],
    ['a not_cleared row beside effectiveStatus "cleared_expired"', { ok: true, status: { ...CLEARED_STATUS, status: 'not_cleared' }, effectiveStatus: 'cleared_expired' }],
    ['a restricted row beside effectiveStatus "cleared_expired"', { ok: true, status: { ...CLEARED_STATUS, status: 'restricted' }, effectiveStatus: 'cleared_expired' }],
    ['a cleared row beside an effectiveStatus that is no known word', { ok: true, status: CLEARED_STATUS, effectiveStatus: 'CLEARED' }],
    ['a cleared row beside an effectiveStatus that is not a string', { ok: true, status: CLEARED_STATUS, effectiveStatus: true }],
  ];

  test.each(NOT_A_CLEARANCE)('%s: the row says unavailable', async (_name, body) => {
    global.fetch = mockFetch({ '/shadow/medical-status': () => ({ ok: true, json: async () => body }) as Response });

    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');

    expect(within(clearanceRow()).getByText('unavailable')).toBeTruthy();
    expect(within(clearanceRow()).getByText(/Unknown is not cleared/)).toBeTruthy();
    expect(within(clearanceRow()).queryByText('cleared')).toBeNull();
    expect(within(clearanceRow()).queryByText('no record')).toBeNull();
    expect(within(clearanceRow()).queryByText('clearance expired')).toBeNull();
    expect(clearanceRow().querySelector('.badge--cleared')).toBeNull();
    expect(screen.queryByText(/No clearance record on file/)).toBeNull();
  });

  test('a refused read is unavailable whatever its body says, even a whole cleared row with a matching effectiveStatus', async () => {
    global.fetch = mockFetch({
      '/shadow/medical-status': () =>
        ({ ok: false, status: 500, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) }) as unknown as Response,
    });

    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');

    expect(within(clearanceRow()).getByText('unavailable')).toBeTruthy();
    expect(within(clearanceRow()).queryByText('cleared')).toBeNull();
    expect(clearanceRow().querySelector('.badge--cleared')).toBeNull();
  });

  test('a roster answered 200 without a list is a board that could not be read, not an empty roster', async () => {
    for (const body of [{}, { ok: false, error: 'upstream' }, { items: null }, { items: {} }]) {
      global.fetch = mockFetch({ '/athletes/list': () => ({ ok: true, json: async () => body }) as Response });

      const { unmount } = render(<SportsMedicinePage />);

      expect(await screen.findByText('The clearance board could not be read')).toBeTruthy();
      expect(screen.queryByText('No athletes on your roster')).toBeNull();
      unmount();
    }
  });
});

/*
 * A place form belongs to the athlete it was opened for.
 */
describe('a place that comes back late does not touch another athlete’s open form', () => {
  const SECOND = { athlete_id: 'ath-2', full_name: 'Riley Poe' };

  function rowOf(name: string): HTMLElement {
    return screen.getByText(name).closest('li') as HTMLElement;
  }

  function twoRowFetch(firstPlace: Promise<Response>) {
    const posted: Array<Record<string, unknown>> = [];
    let firstPlaced = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        posted.push(body);
        if (body.athlete_id === 'ath-1') {
          const response = await firstPlace;
          firstPlaced = response.ok;
          return response;
        }
        return { ok: true, json: async () => ({ ok: true, hold: { ...PLACED, hold_id: 'hold-for-2' } }) } as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE, SECOND] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('athlete_id=ath-1')) {
        return { ok: true, json: async () => ({ ok: true, holds: firstPlaced ? [PLACED] : [] }) } as Response;
      }
      if (url.includes('/training-holds')) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;
    return posted;
  }

  async function placeForFirstThenOpenSecond() {
    render(<SportsMedicinePage />);
    await screen.findByText('Riley Poe');
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    fireEvent.change(await screen.findByLabelText(/What this athlete reads/), { target: { value: 'Sentence for Jordan.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));
    await within(rowOf('Jordan Doe')).findByRole('button', { name: 'Placing…' });

    // Jordan's place is still out. The coach moves on to Riley.
    fireEvent.click(within(rowOf('Riley Poe')).getByRole('button', { name: 'Place a training hold' }));
    const riley = within(rowOf('Riley Poe'));
    // A fresh form, not Jordan's sentence.
    expect((riley.getByLabelText(/What this athlete reads/) as HTMLTextAreaElement).value).toBe('');
    fireEvent.change(riley.getByLabelText(/What this athlete reads/), { target: { value: 'Sentence for Riley, half written' } });
  }

  test('a late SUCCESS for the first athlete shows their hold and leaves the second athlete’s form open with its text', async () => {
    let release: ((response: Response) => void) | undefined;
    const posted = twoRowFetch(new Promise<Response>((resolve) => { release = resolve; }));
    await placeForFirstThenOpenSecond();

    release?.({ ok: true, json: async () => ({ ok: true, hold: PLACED }) } as Response);
    await within(rowOf('Jordan Doe')).findByText(/Active Training Hold — contact only/);

    const riley = within(rowOf('Riley Poe'));
    expect((riley.getByLabelText(/What this athlete reads/) as HTMLTextAreaElement).value).toBe('Sentence for Riley, half written');

    // And Riley's hold goes to Riley, with Riley's sentence.
    fireEvent.click(riley.getByRole('button', { name: 'Place hold' }));
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[0]).toMatchObject({ athlete_id: 'ath-1', athlete_explanation: 'Sentence for Jordan.' });
    expect(posted[1]).toMatchObject({ athlete_id: 'ath-2', athlete_explanation: 'Sentence for Riley, half written' });
  });

  test('a late REFUSAL for the first athlete lands on their row and leaves the second athlete’s form open with its text', async () => {
    let release: ((response: Response) => void) | undefined;
    twoRowFetch(new Promise<Response>((resolve) => { release = resolve; }));
    await placeForFirstThenOpenSecond();

    release?.({ ok: false, status: 409, json: async () => ({ error: 'Hold already exists -- lift it first' }) } as Response);
    await within(rowOf('Jordan Doe')).findByText('Hold Not Placed');

    const riley = within(rowOf('Riley Poe'));
    expect((riley.getByLabelText(/What this athlete reads/) as HTMLTextAreaElement).value).toBe('Sentence for Riley, half written');
    expect(riley.queryByText('Hold Not Placed')).toBeNull();
  });
});

describe('one row’s refusal is not erased by another row', () => {
  const SECOND = { athlete_id: 'ath-2', full_name: 'Riley Poe' };

  function rowOf(name: string): HTMLElement {
    return screen.getByText(name).closest('li') as HTMLElement;
  }

  test('"Hold Not Placed" stays on its row while the coach opens, places and is refused on another', async () => {
    // Jordan is NOT held. The stamp saying so used to vanish the moment the
    // coach touched Riley's row.
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { athlete_id: string };
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: `Refused for ${body.athlete_id}.` }),
        } as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE, SECOND] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await screen.findByText('Riley Poe');
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    fireEvent.change(await screen.findByLabelText(/What this athlete reads/), { target: { value: 'Sentence for Jordan.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));
    await within(rowOf('Jordan Doe')).findByText('Refused for ath-1.');

    fireEvent.click(within(rowOf('Riley Poe')).getByRole('button', { name: 'Place a training hold' }));
    expect(within(rowOf('Jordan Doe')).getByText('Hold Not Placed')).toBeTruthy();

    const riley = within(rowOf('Riley Poe'));
    fireEvent.change(riley.getByLabelText(/What this athlete reads/), { target: { value: 'Sentence for Riley.' } });
    fireEvent.click(riley.getByRole('button', { name: 'Place hold' }));
    await riley.findByText('Refused for ath-2.');

    expect(within(rowOf('Jordan Doe')).getByText('Refused for ath-1.')).toBeTruthy();
    expect(within(rowOf('Jordan Doe')).queryByText('Refused for ath-2.')).toBeNull();
  });

  test('a form closed because a hold turned up does not come back by itself when that hold is lifted', async () => {
    let lifted = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { action: string };
        if (body.action === 'lift') {
          lifted = true;
          return { ok: true, json: async () => ({ ok: true, hold: { ...HOLD, athlete_id: 'ath-1', status: 'lifted' } }) } as Response;
        }
        return { ok: false, status: 409, json: async () => ({ error: 'Hold already exists -- lift it first' }) } as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        // First read: none. After the refusal someone else's hold is there.
        const calls = (global.fetch as jest.Mock).mock.calls.filter((c) => String(c[0]).includes('/training-holds') && !(c[1] as RequestInit | undefined)?.body).length;
        const holds = calls === 1 || lifted ? [] : [HOLD];
        return { ok: true, json: async () => ({ ok: true, holds }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'An old sentence.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));
    await screen.findByText(/Active Training Hold — sparring/);

    pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));
    await waitFor(() => expect(screen.queryByText(/Active Training Hold/)).toBeNull());

    expect(screen.queryByLabelText(/What this athlete reads/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Place a training hold' })).toBeTruthy();
  });
});

describe('whose refusal is whose, and when it goes', () => {
  const SECOND = { athlete_id: 'ath-2', full_name: 'Riley Poe' };

  function rowOf(name: string): HTMLElement {
    return screen.getByText(name).closest('li') as HTMLElement;
  }

  /** Jordan has no hold and every place is refused; Riley has a hold. */
  function boardWithRefusals(options: { failRereadFor?: string } = {}) {
    const reads: Record<string, number> = {};
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { action: string; athlete_id?: string };
        if (body.action === 'lift') {
          return { ok: false, status: 400, json: async () => ({ error: 'Lift refused for Riley.' }) } as Response;
        }
        return { ok: false, status: 400, json: async () => ({ error: `Refused for ${body.athlete_id}.` }) } as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE, SECOND] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        const id = url.includes('athlete_id=ath-2') ? 'ath-2' : 'ath-1';
        reads[id] = (reads[id] ?? 0) + 1;
        if (options.failRereadFor === id && reads[id] > 1) {
          return { ok: false, status: 503, json: async () => ({}) } as Response;
        }
        return { ok: true, json: async () => ({ ok: true, holds: id === 'ath-2' ? [{ ...HOLD, athlete_id: 'ath-2' }] : [] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;
  }

  async function refuseJordan() {
    render(<SportsMedicinePage />);
    await screen.findByText('Riley Poe');
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    fireEvent.change(await screen.findByLabelText(/What this athlete reads/), { target: { value: 'Sentence for Jordan.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));
    await within(rowOf('Jordan Doe')).findByText('Refused for ath-1.');
  }

  test('lifting (and being refused) on another row leaves this row’s refusal in place', async () => {
    boardWithRefusals();
    await refuseJordan();

    pressArmed(within(rowOf('Riley Poe')).getByRole('button', { name: 'Lift this hold' }));
    await within(rowOf('Riley Poe')).findByText('Lift refused for Riley.');

    expect(within(rowOf('Jordan Doe')).getByText('Refused for ath-1.')).toBeTruthy();
    expect(within(rowOf('Riley Poe')).queryByText('Refused for ath-1.')).toBeNull();
  });

  test('a row’s own next action clears its own refusal: placing again, and cancelling', async () => {
    boardWithRefusals();
    await refuseJordan();
    const jordan = within(rowOf('Jordan Doe'));

    // Placing again: the old stamp goes while the new attempt is out, then
    // the new answer lands.
    fireEvent.change(jordan.getByLabelText(/What this athlete reads/), { target: { value: 'A second sentence.' } });
    fireEvent.click(jordan.getByRole('button', { name: 'Place hold' }));
    await jordan.findByText('Refused for ath-1.');

    fireEvent.click(jordan.getByRole('button', { name: 'Cancel' }));
    expect(jordan.queryByText('Hold Not Placed')).toBeNull();
    expect(within(rowOf('Riley Poe')).queryByText('Hold Not Placed')).toBeNull();
  });

  test('a row’s own refused lift is cleared when it lifts again', async () => {
    boardWithRefusals();
    render(<SportsMedicinePage />);
    await screen.findByText('Riley Poe');
    const riley = within(rowOf('Riley Poe'));
    pressArmed(riley.getByRole('button', { name: 'Lift this hold' }));
    await riley.findByText('Hold Not Lifted');

    let sawItGone = false;
    const observer = new MutationObserver(() => {
      if (!within(rowOf('Riley Poe')).queryByText('Hold Not Lifted')) sawItGone = true;
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    pressArmed(riley.getByRole('button', { name: 'Lift this hold' }));
    await riley.findByText('Hold Not Lifted');
    observer.disconnect();

    expect(sawItGone).toBe(true);
  });

  test('"write the sentence" is about the open form and goes when another row’s form replaces it', async () => {
    const THIRD = { athlete_id: 'ath-3', full_name: 'Sam Lee' };
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE, THIRD] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await screen.findByText('Sam Lee');
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Place hold' }));
    await within(rowOf('Jordan Doe')).findByText(/Write the sentence this athlete reads/);

    fireEvent.click(within(rowOf('Sam Lee')).getByRole('button', { name: 'Place a training hold' }));

    // Jordan's form is gone, and so is the prompt about it.
    expect(screen.queryByText(/Write the sentence this athlete reads/)).toBeNull();
    expect(within(rowOf('Jordan Doe')).queryByText('Hold Not Placed')).toBeNull();
  });

  test('a late refusal for one row whose re-read FAILS does not close another row’s open form', async () => {
    let release: ((response: Response) => void) | undefined;
    const held = new Promise<Response>((resolve) => { release = resolve; });
    const THIRD = { athlete_id: 'ath-3', full_name: 'Sam Lee' };
    let jordanReads = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') return held;
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE, THIRD] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('athlete_id=ath-1')) {
        jordanReads += 1;
        if (jordanReads > 1) return { ok: false, status: 503, json: async () => ({}) } as Response;
      }
      if (url.includes('/training-holds')) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    render(<SportsMedicinePage />);
    await screen.findByText('Sam Lee');
    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }));
    fireEvent.change(await screen.findByLabelText(/What this athlete reads/), { target: { value: 'Sentence for Jordan.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));
    await within(rowOf('Jordan Doe')).findByRole('button', { name: 'Placing…' });

    fireEvent.click(within(rowOf('Sam Lee')).getByRole('button', { name: 'Place a training hold' }));
    // Jordan's own open control is locked while Jordan's place is still out.
    expect((within(rowOf('Jordan Doe')).getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement).disabled).toBe(true);
    const sam = within(rowOf('Sam Lee'));
    fireEvent.change(sam.getByLabelText(/What this athlete reads/), { target: { value: 'Sentence for Sam, half written' } });

    release?.({ ok: false, status: 409, json: async () => ({ error: 'Hold already exists -- lift it first' }) } as Response);
    await within(rowOf('Jordan Doe')).findByText(/Training hold could not be read/);

    expect((sam.getByLabelText(/What this athlete reads/) as HTMLTextAreaElement).value).toBe('Sentence for Sam, half written');
    expect(within(rowOf('Jordan Doe')).getByText('Hold Not Placed')).toBeTruthy();
  });
});

/*
 * A placement's answer is painted on the row without a read only when it IS
 * this placement's answer: ok, an active hold, for this athlete.
 */
describe('a place response that is not this athlete’s active hold is never painted on this athlete', () => {
  const UNREAD = /Training hold could not be read/;
  const OTHERS = {
    hold_id: 'hold-of-b',
    athlete_id: 'ath-b',
    status: 'active',
    scope: 'all_training',
    athlete_explanation: 'A SENTENCE WRITTEN FOR ANOTHER CHILD.',
    lift_condition_text: 'Their path back.',
  };

  function placeBoard(placeAnswer: unknown) {
    let holdReads = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') return { ok: true, json: async () => placeAnswer } as Response;
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        holdReads += 1;
        if (holdReads === 1) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
        return { ok: false, status: 503, json: async () => ({}) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;
  }

  async function place() {
    render(<SportsMedicinePage />);
    await openPlaceForm();
    fireEvent.change(screen.getByLabelText(/What this athlete reads/), { target: { value: 'Resting your wrist.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));
  }

  test.each([
    ['a full active hold for ANOTHER athlete', { ok: true, hold: OTHERS }],
    ['this athlete’s hold, but lifted', { ok: true, hold: { ...PLACED, status: 'lifted' } }],
    ['this athlete’s hold with no status', { ok: true, hold: { ...PLACED, status: undefined } }],
    ['a hold that names no athlete', { ok: true, hold: { ...PLACED, athlete_id: undefined } }],
  ])('%s, then a re-read that fails: unknown, with nothing of that hold on screen', async (_name, answer) => {
    placeBoard(answer);
    await place();

    expect(await screen.findByText(UNREAD)).toBeTruthy();
    expect(screen.queryByText(/Active Training Hold/)).toBeNull();
    expect(screen.queryByText(/A SENTENCE WRITTEN FOR ANOTHER CHILD/)).toBeNull();
    expect(screen.queryByText(/Their path back/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('a full active hold for ANOTHER athlete, echoed by the re-read too: still nothing of it under this athlete', async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') return { ok: true, json: async () => ({ ok: true, hold: OTHERS }) } as Response;
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        const reads = (global.fetch as jest.Mock).mock.calls.filter(
          (c) => String(c[0]).includes('/training-holds') && (c[1] as RequestInit | undefined)?.method !== 'POST',
        ).length;
        return { ok: true, json: async () => ({ ok: true, holds: reads === 1 ? [] : [OTHERS] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;
    await place();

    expect(await screen.findByText(UNREAD)).toBeTruthy();
    expect(screen.queryByText(/Active Training Hold/)).toBeNull();
    expect(screen.queryByText(/A SENTENCE WRITTEN FOR ANOTHER CHILD/)).toBeNull();
  });

  test('a placement nobody confirmed, and no hold found by the read: the row says so instead of going quietly unknown', async () => {
    let holdReads = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') return { ok: true, json: async () => ({ ok: true }) } as Response;
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('/training-holds')) {
        holdReads += 1;
        return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;
    await place();

    expect(await screen.findByText(/did not confirm this hold/)).toBeTruthy();
    expect(screen.getByText('Hold Not Placed')).toBeTruthy();
    expect(screen.getByText(UNREAD)).toBeTruthy();

    // And the way out works: a read that finds no hold gives the control back.
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(screen.queryByText(UNREAD)).toBeNull());
    expect((screen.getByRole('button', { name: 'Place a training hold' }) as HTMLButtonElement).disabled).toBe(false);
    expect(holdReads).toBe(3);
  });

  test('a CONFIRMED placement says nothing of the kind', async () => {
    placeBoard({ ok: true, hold: PLACED });
    await place();

    await screen.findByText(/Active Training Hold — contact only/);
    expect(screen.queryByText(/did not confirm this hold/)).toBeNull();
    expect(screen.queryByText('Hold Not Placed')).toBeNull();
  });

  test('this athlete’s own active hold, then a re-read that fails: that hold is shown', async () => {
    placeBoard({ ok: true, hold: PLACED });
    await place();

    await screen.findByText(/Active Training Hold — contact only/);
    expect(screen.getByText(PLACED.athlete_explanation)).toBeTruthy();
    expect(screen.queryByText(UNREAD)).toBeNull();
  });
});

// LC-08. The intro said an athlete with no record "cannot receive
// recommendations until one exists", which has not been true since #1505.
test('the board no longer says no record means no recommendations', async () => {
  global.fetch = mockFetch();

  render(<SportsMedicinePage />);

  await screen.findByText('Jordan Doe');
  expect(screen.queryByText(/cannot receive recommendations/)).toBeNull();
  expect(screen.getByText(/nothing is held back from them because of it/)).toBeTruthy();
});

// The two scope sentences said what the app does not do: "contact events are
// refused" (a logged sparring segment saves) and "logged contact raises an
// alarm" (only a contact reading does). By code the only refusals are class
// registration under all training (schedulerDb) and match or competition
// entry under either scope (competitionSafetyGates).
test('the hold scopes say only what the app does', async () => {
  global.fetch = mockFetch();

  render(<SportsMedicinePage />);

  await screen.findByText('Jordan Doe');
  fireEvent.click(screen.getByRole('button', { name: 'Place a training hold' }));
  const allTraining = await screen.findByRole('option', { name: /^All training/ });
  const noContact = screen.getByRole('option', { name: /^No contact/ });

  expect(allTraining.textContent).toContain('will not register them for a class or add them to a match or competition');
  expect(noContact.textContent).toContain('classes stay open');
  expect(noContact.textContent).toContain('will not add them to a match or competition');
  expect(noContact.textContent).not.toMatch(/contact events are refused|raises an alarm/);
  expect(allTraining.textContent).not.toMatch(/STOP/);
});

describe('past holds are read back on the board, athlete-safe fields only (F-071)', () => {
  const LIFTED = {
    hold_id: 'hold-old',
    athlete_id: 'ath-1',
    status: 'lifted',
    scope: 'contact_only',
    reason_category: 'medical',
    reason_text: 'STAFF-ONLY reason that the board never shows',
    athlete_explanation: 'No contact while your wrist heals.',
    lift_condition_text: 'Grip strength back to normal.',
    placed_at: '2026-09-01 16:00:00+00',
    expires_at: null,
    lifted_by_account_id: 'coach-login@example.org',
    lifted_at: '2026-09-10 16:00:00+00',
    lift_note: 'STAFF-ONLY lift note',
  };

  test('each row offers Past holds; opening it reads every hold of that athlete and lists the ended ones', async () => {
    const fetchMock = mockFetch({
      'training-holds?athlete_id=ath-1&status=active': () =>
        ({ ok: true, json: async () => ({ ok: true, holds: [] }) }) as Response,
      'training-holds?athlete_id=ath-1': () =>
        ({ ok: true, json: async () => ({ ok: true, holds: [LIFTED] }) }) as Response,
    });
    global.fetch = fetchMock;

    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');
    fireEvent.click(screen.getByRole('button', { name: 'Past holds' }));

    const list = await screen.findByRole('list', { name: 'Past holds for Jordan Doe, newest first' });
    expect(within(list).getByText('No contact while your wrist heals.')).toBeTruthy();
    expect(within(list).getByText(/Grip strength back to normal\./)).toBeTruthy();
    expect(within(list).getByText(/Lifted 9\/10\/2026/)).toBeTruthy();

    const urls = (fetchMock as unknown as jest.Mock).mock.calls.map(([url]) => String(url));
    expect(urls).toContain('/api/pilot/training-holds?athlete_id=ath-1');
    expect(screen.queryByText(/STAFF-ONLY/)).toBeNull();
    expect(screen.queryByText(/coach-login@example\.org/)).toBeNull();
  });

  test('a lift made with the list open reads the list again, and the hold just lifted is in it', async () => {
    createPersistentRoleSession('coach');
    let lifted = false;
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        lifted = true;
        return { ok: true, json: async () => ({ ok: true, hold: { ...HOLD, status: 'lifted' } }) } as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
      if (url.includes('/shadow/medical-status')) {
        return { ok: true, json: async () => ({ ok: true, status: CLEARED_STATUS, effectiveStatus: 'cleared' }) } as Response;
      }
      if (url.includes('training-holds?athlete_id=ath-1&status=active')) {
        return { ok: true, json: async () => ({ ok: true, holds: lifted ? [] : [{ ...HOLD, placed_by_role: 'coach' }] }) } as Response;
      }
      if (url.includes('training-holds?athlete_id=ath-1')) {
        const holds = lifted
          ? [{ ...HOLD, status: 'lifted', placed_at: '2026-10-01 16:00:00+00', lifted_at: '2026-10-05 16:00:00+00' }]
          : [{ ...HOLD, placed_by_role: 'coach', placed_at: '2026-10-01 16:00:00+00' }];
        return { ok: true, json: async () => ({ ok: true, holds }) } as Response;
      }
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    }) as unknown as typeof fetch;

    try {
      render(<SportsMedicinePage />);
      await screen.findByText(/Active Training Hold — sparring/);
      fireEvent.click(screen.getByRole('button', { name: 'Past holds' }));
      await screen.findByText('Jordan Doe has no lifted or expired holds.');

      pressArmed(screen.getByRole('button', { name: 'Lift this hold' }));
      const list = await screen.findByRole('list', { name: 'Past holds for Jordan Doe, newest first' });
      expect(within(list).getByText(HOLD.athlete_explanation)).toBeTruthy();
      expect(within(list).getByText(/Lifted 10\/5\/2026/)).toBeTruthy();
    } finally {
      // Unmount first, as the afterEach hooks do: the Clinic line re-renders
      // on a session change.
      cleanup();
      clearRoleSession();
    }
  });
});


/* SETTING CLEARANCE ON THIS BOARD (Jason, card OW25-45 B, 2026-11-19:
   "Coaches and the office" -- both set it, on the Clearance Board, and the
   words say so). The control moved here from the Decision Loop. The write is
   POST /api/pilot/shadow/medical-status, whose role gate (coach and
   organization admin in, everyone else out) is pinned in that route's own
   test; here: what the board sends, what it shows after, and that it shows
   nothing it did not read back. */
describe('setting clearance on the board (OW25-45 B)', () => {
  // Unmount first: clearing the session while the page is mounted re-renders
  // its Clinic line outside act().
  afterEach(() => {
    cleanup();
    clearRoleSession();
  });

  const NOT_CLEARED_STATUS = {
    ...CLEARED_STATUS,
    status_id: 'status-2',
    status: 'not_cleared',
    effective_at: '2026-11-19T10:00:00.000Z',
    source_reference: 'clinic-letter-77',
  };

  /** GETs read `current`; a POST answers with `post()` and, if it says so, moves `current`. */
  function clearanceFetch(options: {
    post?: (body: Record<string, unknown>) => Response | Promise<Response>;
    after?: () => Response;
    roster?: Array<{ athlete_id: string; full_name: string }>;
  } = {}) {
    let afterPost = false;
    // What a read returns once something has been posted: the posted status,
    // on that athlete's row -- the record the route would now hold.
    const posted = new Map<string, string>();
    const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/shadow/medical-status') && init?.method === 'POST') {
        afterPost = true;
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        posted.set(String(body.athleteId), String(body.status));
        if (options.post) return options.post(body);
        return {
          ok: true,
          json: async () => ({ ok: true, status: { ...NOT_CLEARED_STATUS, status: body.status, athlete_id: body.athleteId } }),
        } as Response;
      }
      if (url.includes('/shadow/medical-status')) {
        if (afterPost && options.after) return options.after();
        const athleteId = new URL(url, 'http://x').searchParams.get('athleteId') ?? 'ath-1';
        const postedStatus = posted.get(athleteId);
        const status = postedStatus
          ? { ...NOT_CLEARED_STATUS, athlete_id: athleteId, status: postedStatus }
          : { ...CLEARED_STATUS, athlete_id: athleteId };
        return { ok: true, json: async () => ({ ok: true, status, effectiveStatus: status.status }) } as Response;
      }
      if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: options.roster ?? [ATHLETE] }) } as Response;
      if (url.includes('/training-holds')) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
      return { ok: true, json: async () => ({ items: [] }) } as Response;
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  const posts = (fetchMock: jest.Mock) =>
    fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');

  async function openForm() {
    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');
    fireEvent.click(screen.getByRole('button', { name: 'Set clearance status' }));
  }

  test('the board says who sets clearance, and where', async () => {
    clearanceFetch();
    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');
    expect(screen.getByText(/Clearance records are set here, by coaches and the office\./)).toBeTruthy();
    expect(screen.queryByText(/set by the office\./)).toBeNull();
  });

  test.each(['coach', 'admin'])('a %s session gets the control, and the form starts at Pending', async (role) => {
    createPersistentRoleSession(role as 'coach' | 'admin');
    clearanceFetch();
    await openForm();

    expect((screen.getByLabelText('New status') as HTMLSelectElement).value).toBe('pending');
    expect((screen.getByLabelText('Source reference (optional)') as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('button', { name: 'Set Status' })).toBeTruthy();
    expect(screen.getByText('Saved with the record for staff. This board does not show it.')).toBeTruthy();
  });

  test('setting a status sends that athlete, that status and the reference, then shows what is read back', async () => {
    const fetchMock = clearanceFetch();
    await openForm();

    fireEvent.change(screen.getByLabelText('New status'), { target: { value: 'not_cleared' } });
    fireEvent.change(screen.getByLabelText('Source reference (optional)'), { target: { value: '  clinic-letter-77  ' } });
    pressArmed(screen.getByRole('button', { name: 'Set Status' }));

    expect(await screen.findByText('Status set.')).toBeTruthy();
    const [call] = posts(fetchMock);
    expect(String(call[0])).toContain('/api/pilot/shadow/medical-status');
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({
      athleteId: 'ath-1',
      status: 'not_cleared',
      sourceReference: 'clinic-letter-77',
    });
    // The row shows the reading the route sent back, and never the reference.
    expect(screen.getByText('not cleared')).toBeTruthy();
    expect(screen.queryByText('cleared')).toBeNull();
    expect(screen.queryByText(/clinic-letter-77/)).toBeNull();
    // The form is closed; opening it again starts over.
    expect(screen.queryByLabelText('New status')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Set clearance status' }));
    expect((screen.getByLabelText('New status') as HTMLSelectElement).value).toBe('pending');
    expect((screen.getByLabelText('Source reference (optional)') as HTMLInputElement).value).toBe('');
  });

  test('a blank reference is not sent', async () => {
    const fetchMock = clearanceFetch();
    await openForm();
    fireEvent.change(screen.getByLabelText('Source reference (optional)'), { target: { value: '   ' } });
    pressArmed(screen.getByRole('button', { name: 'Set Status' }));
    await screen.findByText('Status set.');
    expect(JSON.parse(String((posts(fetchMock)[0][1] as RequestInit).body))).toEqual({ athleteId: 'ath-1', status: 'pending' });
  });

  test('one press sends nothing and says what the next press does (UXB-03)', async () => {
    const fetchMock = clearanceFetch();
    await openForm();
    fireEvent.change(screen.getByLabelText('New status'), { target: { value: 'cleared' } });
    armOnly(screen.getByRole('button', { name: 'Set Status' }));

    expect(screen.getByRole('button', { name: 'Press again: set Jordan Doe to Cleared' })).toBeTruthy();
    expect(posts(fetchMock)).toHaveLength(0);
  });

  test('picking another status disarms the armed button', async () => {
    const fetchMock = clearanceFetch();
    await openForm();
    armOnly(screen.getByRole('button', { name: 'Set Status' }));
    expect(screen.getByRole('button', { name: 'Press again: set Jordan Doe to Pending' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('New status'), { target: { value: 'cleared' } });
    expect(screen.getByRole('button', { name: 'Set Status' })).toBeTruthy();
    expect(posts(fetchMock)).toHaveLength(0);
  });

  test('Cancel closes the form and sends nothing', async () => {
    const fetchMock = clearanceFetch();
    await openForm();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('New status')).toBeNull();
    expect(posts(fetchMock)).toHaveLength(0);
  });

  test('a refusal is stamped on the row in plain words, and the row is read again', async () => {
    const fetchMock = clearanceFetch({
      post: () => ({ ok: false, status: 403, json: async () => ({ error: 'Forbidden: role not allowed' }) }) as Response,
    });
    await openForm();
    pressArmed(screen.getByRole('button', { name: 'Set Status' }));

    expect(await screen.findByText(/Status Not Set/)).toBeTruthy();
    expect(screen.queryByText('Status set.')).toBeNull();
    expect(screen.queryByText(/\b403\b/)).toBeNull();
    const reads = fetchMock.mock.calls.filter(([input, init]) =>
      String(input).includes('/shadow/medical-status') && (init as RequestInit | undefined)?.method !== 'POST');
    expect(reads.length).toBeGreaterThanOrEqual(2);
  });

  test.each([
    ['a body that will not parse', () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }) as unknown as Response],
    ['ok with no row', () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }) as Response],
    ['a row for another athlete', () => ({ ok: true, status: 200, json: async () => ({ ok: true, status: { ...NOT_CLEARED_STATUS, athlete_id: 'ath-2', status: 'pending' } }) }) as Response],
    ['a row with another status', () => ({ ok: true, status: 200, json: async () => ({ ok: true, status: { ...NOT_CLEARED_STATUS, status: 'cleared' } }) }) as Response],
    ['a row with no status id', () => ({ ok: true, status: 200, json: async () => ({ ok: true, status: { ...NOT_CLEARED_STATUS, status: 'pending', status_id: '' } }) }) as Response],
  ])('a 200 carrying %s is not a confirmation: no "Status set.", a stamp, and the row as read now', async (_name, post) => {
    clearanceFetch({ post });
    await openForm();
    pressArmed(screen.getByRole('button', { name: 'Set Status' }));

    expect(await screen.findByText(/Status Not Confirmed/)).toBeTruthy();
    expect(screen.queryByText('Status set.')).toBeNull();
    // The row shows the read, not the picker: here the record now reads pending.
    expect(screen.getByText('pending')).toBeTruthy();
  });

  test('a confirmed write whose read-back fails shows unavailable, never the status that was picked', async () => {
    clearanceFetch({ after: () => ({ ok: false, status: 503, json: async () => ({}) }) as Response });
    await openForm();
    fireEvent.change(screen.getByLabelText('New status'), { target: { value: 'not_cleared' } });
    pressArmed(screen.getByRole('button', { name: 'Set Status' }));

    expect(await screen.findByText(/Status Not Read Back/)).toBeTruthy();
    expect(screen.getByText('unavailable')).toBeTruthy();
    expect(screen.queryByText('not cleared')).toBeNull();
    expect(screen.queryByText('Status set.')).toBeNull();
  });

  test('a second press while the first is out sends nothing more', async () => {
    let release: (() => void) | undefined;
    const fetchMock = clearanceFetch({
      post: (body) => new Promise<Response>((resolve) => {
        release = () => resolve({
          ok: true,
          json: async () => ({ ok: true, status: { ...NOT_CLEARED_STATUS, status: body.status, athlete_id: body.athleteId } }),
        } as Response);
      }),
    });
    await openForm();
    pressArmed(screen.getByRole('button', { name: 'Set Status' }));
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(1));
    const busy = screen.getByRole('button', { name: /Setting/ });
    pressArmed(busy);
    expect(posts(fetchMock)).toHaveLength(1);
    await act(async () => {
      release?.();
    });
    expect(await screen.findByText('Status set.')).toBeTruthy();
  });

  test.each([
    ['a 5xx', () => ({ ok: false, status: 503, json: async () => ({ error: 'upstream' }) }) as Response],
    ['no response at all', () => { throw new TypeError('Failed to fetch'); }],
  ])('%s is not called a refusal: the write may have landed, and the form stays open', async (_name, post) => {
    clearanceFetch({ post });
    await openForm();
    pressArmed(screen.getByRole('button', { name: 'Set Status' }));

    expect(await screen.findByText(/Status Not Confirmed/)).toBeTruthy();
    expect(screen.getByText(/may or may not have been recorded/)).toBeTruthy();
    expect(screen.queryByText(/Status Not Set/)).toBeNull();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    expect(screen.getByLabelText('New status')).toBeTruthy();
  });

  test('a confirmed write whose read-back says something else is not "Status set."', async () => {
    clearanceFetch({
      after: () => ({ ok: true, json: async () => ({ ok: true, status: { ...CLEARED_STATUS }, effectiveStatus: 'cleared' }) }) as Response,
    });
    await openForm();
    fireEvent.change(screen.getByLabelText('New status'), { target: { value: 'not_cleared' } });
    pressArmed(screen.getByRole('button', { name: 'Set Status' }));

    expect(await screen.findByText(/Status Not Read Back/)).toBeTruthy();
    expect(screen.getByText(/now reads something else/)).toBeTruthy();
    expect(screen.queryByText('Status set.')).toBeNull();
    expect(screen.getByText('cleared')).toBeTruthy();
  });

  test('a write for one athlete that returns while another athlete’s form is open lands on its own row only', async () => {
    let release: (() => void) | undefined;
    const fetchMock = clearanceFetch({
      roster: [ATHLETE, { athlete_id: 'ath-2', full_name: 'Sam Roe' }],
      post: (body) => new Promise<Response>((resolve) => {
        release = () => resolve({
          ok: true,
          json: async () => ({ ok: true, status: { ...NOT_CLEARED_STATUS, status: body.status, athlete_id: body.athleteId } }),
        } as Response);
      }),
    });
    render(<SportsMedicinePage />);
    await screen.findByText('Sam Roe');
    const rowOf = (name: string) => screen.getByText(name).closest('li') as HTMLElement;

    fireEvent.click(within(rowOf('Jordan Doe')).getByRole('button', { name: 'Set clearance status' }));
    fireEvent.change(screen.getByLabelText('New status'), { target: { value: 'not_cleared' } });
    pressArmed(screen.getByRole('button', { name: 'Set Status' }));
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(1));

    // The coach moves on to Sam's row and starts a form there.
    fireEvent.click(within(rowOf('Sam Roe')).getByRole('button', { name: 'Set clearance status' }));
    fireEvent.change(within(rowOf('Sam Roe')).getByLabelText('New status'), { target: { value: 'restricted' } });
    await act(async () => {
      release?.();
    });

    await within(rowOf('Jordan Doe')).findByText('Status set.');
    expect(within(rowOf('Jordan Doe')).getByText('not cleared')).toBeTruthy();
    // Sam's form and draft are untouched, and nothing landed on Sam's row.
    expect((within(rowOf('Sam Roe')).getByLabelText('New status') as HTMLSelectElement).value).toBe('restricted');
    expect(within(rowOf('Sam Roe')).queryByText('Status set.')).toBeNull();
    expect(within(rowOf('Sam Roe')).getByText('cleared')).toBeTruthy();
    expect(JSON.parse(String((posts(fetchMock)[0][1] as RequestInit).body)).athleteId).toBe('ath-1');
  });

  test('a clearance refusal and a hold refusal on the same row do not erase each other', async () => {
    clearanceFetch({
      post: () => ({ ok: false, status: 403, json: async () => ({ error: 'Forbidden: role not allowed' }) }) as Response,
    });
    await openForm();
    pressArmed(screen.getByRole('button', { name: 'Set Status' }));
    expect(await screen.findByText(/Status Not Set/)).toBeTruthy();

    // A hold attempt on the same row with no sentence is refused on the page.
    fireEvent.click(screen.getByRole('button', { name: 'Place a training hold' }));
    fireEvent.click(screen.getByRole('button', { name: 'Place hold' }));
    expect(await screen.findByText(/Hold Not Placed/)).toBeTruthy();
    expect(screen.getByText(/Status Not Set/)).toBeTruthy();
  });

  test('only coach and admin (organization admin) sessions reach this board, the same roles the route admits', () => {
    // RoleStandaloneView is stubbed in this file, so the gate is pinned at its
    // source: the page's allowedRoles, and the session mapping that decides
    // which roles count as 'admin'. The route's own gate is pinned in
    // app/api/pilot/shadow/medical-status/route.test.ts.
    const page = readFileSync(path.resolve(__dirname, 'page.tsx'), 'utf8');
    const gates = page.match(/allowedRoles=\{\[[^\]]*\]\}/g) ?? [];
    expect(gates).toEqual(["allowedRoles={['coach', 'admin']}"]);

    const session = readFileSync(path.resolve(__dirname, '../../../components/roleSession.ts'), 'utf8');
    expect(session).toMatch(/role === 'organization_admin' \|\| role === 'admin'/);
  });

  test('an expiry re-read that started before the write cannot repaint the old status after it', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    try {
      const soon = new Date(Date.now() + 5_000).toISOString();
      let releaseStale: (() => void) | undefined;
      let posted = false;
      let staleStarted = false;
      const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/shadow/medical-status') && init?.method === 'POST') {
          posted = true;
          return { ok: true, json: async () => ({ ok: true, status: { ...NOT_CLEARED_STATUS } }) } as Response;
        }
        if (url.includes('/shadow/medical-status')) {
          if (posted) {
            return { ok: true, json: async () => ({ ok: true, status: NOT_CLEARED_STATUS, effectiveStatus: 'not_cleared' }) } as Response;
          }
          // The board's first read, before the end date: cleared.
          if (!staleStarted && Date.now() < Date.parse(soon)) {
            return { ok: true, json: async () => ({ ok: true, status: { ...CLEARED_STATUS, expires_at: soon }, effectiveStatus: 'cleared' }) } as Response;
          }
          // The expiry re-read: held until after the write, and still saying cleared.
          staleStarted = true;
          return new Promise<Response>((resolve) => {
            releaseStale = () => resolve({ ok: true, json: async () => ({ ok: true, status: { ...CLEARED_STATUS, expires_at: soon }, effectiveStatus: 'cleared' }) } as Response);
          });
        }
        if (url.includes('/athletes/list')) return { ok: true, json: async () => ({ items: [ATHLETE] }) } as Response;
        if (url.includes('/training-holds')) return { ok: true, json: async () => ({ ok: true, holds: [] }) } as Response;
        return { ok: true, json: async () => ({ items: [] }) } as Response;
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      render(<SportsMedicinePage />);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0);
      });
      await screen.findByText('Jordan Doe');
      expect(screen.getByText('cleared')).toBeTruthy();

      // The clearance's end date passes: the board asks again, and that read is held.
      await act(async () => {
        await jest.advanceTimersByTimeAsync(6_000);
      });
      expect(staleStarted).toBe(true);

      // Meanwhile a coach sets Not Cleared; the write and its read-back land.
      fireEvent.click(screen.getByRole('button', { name: 'Set clearance status' }));
      fireEvent.change(screen.getByLabelText('New status'), { target: { value: 'not_cleared' } });
      pressArmed(screen.getByRole('button', { name: 'Set Status' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('not cleared')).toBeTruthy();

      // The stale read, started before the write, finally answers "cleared".
      await act(async () => {
        releaseStale?.();
        await jest.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('not cleared')).toBeTruthy();
      expect(screen.queryByText('cleared')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

// Lane AS-5 (app scrub CS-03, CS-05, CS-08): find a name, the links above the
// roster, a row's way to the family post, and the athlete Escalations hands
// over. None of it changes what a row reads or shows.
describe('finding an athlete and the links out (lane AS-5)', () => {
  const SECOND = { athlete_id: 'ath-2', full_name: 'Sam Roe' };
  const twoAthletes = () =>
    mockFetch({ '/athletes/list': () => ({ ok: true, json: async () => ({ items: [ATHLETE, SECOND] }) }) as Response });
  const findBox = () => screen.getByLabelText('Find an athlete') as HTMLInputElement;

  afterEach(() => {
    takeArrivalAthlete(CLEARANCE_BOARD_PAGE);
    takeArrivalAthlete(DECISION_LOOP_PAGE);
    takeArrivalAthlete(ATHLETE_SAFETY_PAGE);
  });

  // Lane AS-5, AS5-2: Injury Record and Medical Restrictions are sections of
  // Athlete Safety; the board's links open them, and each row opens the page.
  test('the Injury Record and Medical Restrictions links open their sections of Athlete Safety', async () => {
    global.fetch = mockFetch();
    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');
    expect(screen.getByRole('link', { name: 'Injury Record' }).getAttribute('href')).toBe('/coach/athlete-safety#injury-record');
    expect(screen.getByRole('link', { name: 'Medical Restrictions' }).getAttribute('href')).toBe('/coach/athlete-safety#medical-restrictions');
  });

  // Lane BB-2, BB2-11: USA Boxing membership and physicals (P12) are a link
  // from the board, never on it; the link names no athlete.
  test('the USA Boxing and Physicals link opens its own page, with no athlete in the address', async () => {
    global.fetch = mockFetch();
    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');
    expect(screen.getByRole('link', { name: 'USA Boxing and Physicals' }).getAttribute('href')).toBe('/coach/usa-boxing');
  });

  test('each row opens Athlete Safety on that athlete, on a plain click only, with no athlete in the address', async () => {
    global.fetch = twoAthletes();
    render(<SportsMedicinePage />);
    await screen.findByText('Sam Roe');
    const samRow = screen.getByText('Sam Roe').closest('li') as HTMLElement;
    const link = within(samRow).getByRole('link', { name: 'Athlete Safety' });
    expect(link.getAttribute('href')).toBe('/coach/athlete-safety');
    fireEvent.click(link, { metaKey: true });
    expect(takeArrivalAthlete(ATHLETE_SAFETY_PAGE)).toBeNull();
    fireEvent.click(link);
    expect(takeArrivalAthlete(DECISION_LOOP_PAGE)).toBeNull();
    fireEvent.click(link);
    expect(takeArrivalAthlete(ATHLETE_SAFETY_PAGE)).toBe('ath-2');
  });

  test('a name in the box narrows the roster and says how many match; a miss says so; an empty box shows everyone', async () => {
    global.fetch = twoAthletes();
    render(<SportsMedicinePage />);
    await screen.findByText('Sam Roe');
    expect(screen.getByText('2 athletes.')).toBeTruthy();

    fireEvent.change(findBox(), { target: { value: 'sam' } });
    expect(screen.getByText('Sam Roe')).toBeTruthy();
    expect(screen.queryByText('Jordan Doe')).toBeNull();
    expect(screen.getByText('1 of 2 athletes match.').getAttribute('aria-live')).toBe('polite');

    fireEvent.change(findBox(), { target: { value: 'nobody here' } });
    expect(screen.getByText('0 of 2 athletes match.')).toBeTruthy();
    expect(screen.getByText('No athlete matches "nobody here". Clear the box to see them all.')).toBeTruthy();
    // A miss is not an empty roster.
    expect(screen.queryByText('No athletes on your roster')).toBeNull();

    fireEvent.change(findBox(), { target: { value: '' } });
    expect(screen.getByText('Jordan Doe')).toBeTruthy();
    expect(screen.getByText('Sam Roe')).toBeTruthy();
  });

  // Law 5: `.input` alone is 46px; the kiosk 55px comes from input--kiosk.
  test('the box is a gym-floor control', async () => {
    global.fetch = mockFetch();
    render(<SportsMedicinePage />);
    await screen.findByText('Jordan Doe');
    expect(findBox().classList.contains('input--kiosk')).toBe(true);
  });

  test('the box is not offered while the board could not be read, so a failed read never reads as a miss', async () => {
    global.fetch = mockFetch({ '/athletes/list': () => ({ ok: false, json: async () => ({}) }) as Response });
    render(<SportsMedicinePage />);
    await screen.findByText('The clearance board could not be read');
    expect(screen.queryByLabelText('Find an athlete')).toBeNull();
  });

  test('the board\'s links sit above the roster', async () => {
    global.fetch = mockFetch();
    render(<SportsMedicinePage />);
    const name = await screen.findByText('Jordan Doe');
    for (const label of ['Injury Record', 'Sparring and Limits', 'Medical Restrictions', 'USA Boxing and Physicals', 'Progression Intelligence', 'Who to See First']) {
      const link = screen.getByRole('link', { name: label });
      expect(link.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(findBox().compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('each row opens the Decision Loop at the family post on that athlete, with no athlete in the address', async () => {
    global.fetch = twoAthletes();
    render(<SportsMedicinePage />);
    await screen.findByText('Sam Roe');

    const links = screen.getAllByRole('link', { name: "Post to the Family's Page" });
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.getAttribute('href')).toBe('/coach/decision-loop#post-to-family');
    }
    const samRow = screen.getByText('Sam Roe').closest('li') as HTMLElement;
    fireEvent.click(within(samRow).getByRole('link', { name: "Post to the Family's Page" }));
    // Handed to the Decision Loop and to no other page.
    expect(takeArrivalAthlete(CLEARANCE_BOARD_PAGE)).toBeNull();
    fireEvent.click(within(samRow).getByRole('link', { name: "Post to the Family's Page" }));
    expect(takeArrivalAthlete(DECISION_LOOP_PAGE)).toBe('ath-2');
  });

  // ADULTWORDS-1 (walk 20 "New 3"; OD-2026-10-07-008): the family link is not offered for an adult row.
  describe('the family link and an adult athlete', () => {
    const todayIso = gymDayIso(new Date()) as string;
    const [yearNow, monthDay] = [Number(todayIso.slice(0, 4)), todayIso.slice(5)];
    const tomorrow = new Date(`${todayIso}T12:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const tomorrowMonthDay = tomorrow.toISOString().slice(5, 10);
    // The year comes from tomorrow's date, so 31 December still reads a minor.
    const tomorrowYear = Number(tomorrow.toISOString().slice(0, 4));
    const withDob = (row: Record<string, unknown>) =>
      mockFetch({ '/athletes/list': () => ({ ok: true, json: async () => ({ items: [{ ...ATHLETE, ...row }, SECOND] }) }) as Response });

    test.each([
      ['adult (30 years old)', { dob: `${yearNow - 30}-06-15` }],
      ['turns 18 today', { dob: `${yearNow - 18}-${monthDay}` }],
    ])('an adult row (%s) has no family link and the other row keeps its own', async (_n, row) => {
      global.fetch = withDob(row);
      render(<SportsMedicinePage />);
      await screen.findByText('Sam Roe');
      const adultRow = screen.getByText(ATHLETE.full_name as string).closest('li') as HTMLElement;
      expect(within(adultRow).queryByRole('link', { name: "Post to the Family's Page" })).toBeNull();
      const samRow = screen.getByText('Sam Roe').closest('li') as HTMLElement;
      expect(within(samRow).getByRole('link', { name: "Post to the Family's Page" })).toBeTruthy();
    });

    test.each([
      ['a minor (12 years old)', { dob: `${yearNow - 12}-06-15` }],
      ['turns 18 tomorrow', { dob: `${tomorrowYear - 18}-${tomorrowMonthDay}` }],
      ['an unknown age (no dob)', {}],
      ['an unknown age (null dob)', { dob: null }],
      ['an unknown age (unreadable dob)', { dob: 'not a date' }],
    ])('%s keeps the family link', async (_n, row) => {
      global.fetch = withDob(row);
      render(<SportsMedicinePage />);
      await screen.findByText('Sam Roe');
      expect(screen.getAllByRole('link', { name: "Post to the Family's Page" })).toHaveLength(2);
    });
  });

  test.each([
    ['ctrl', { ctrlKey: true }],
    ['cmd', { metaKey: true }],
    ['shift', { shiftKey: true }],
    ['alt', { altKey: true }],
    ['middle button', { button: 1 }],
  ])('a %s click on the family link, which opens another tab, hands nothing over', async (_name, init) => {
    global.fetch = twoAthletes();
    render(<SportsMedicinePage />);
    await screen.findByText('Sam Roe');
    const samRow = screen.getByText('Sam Roe').closest('li') as HTMLElement;
    fireEvent.click(within(samRow).getByRole('link', { name: "Post to the Family's Page" }), init);
    expect(takeArrivalAthlete(DECISION_LOOP_PAGE)).toBeNull();
  });

  test('an athlete handed over from Escalations is found by name when the roster lists them', async () => {
    global.fetch = twoAthletes();
    handOffArrivalAthlete('ath-2', CLEARANCE_BOARD_PAGE);
    render(<SportsMedicinePage />);

    await screen.findByText('Sam Roe');
    expect(findBox().value).toBe('Sam Roe');
    expect(screen.queryByText('Jordan Doe')).toBeNull();
    expect(screen.getByText('1 of 2 athletes match.')).toBeTruthy();
  });

  test('an athlete the roster does not list: the board opens as it always has', async () => {
    global.fetch = twoAthletes();
    handOffArrivalAthlete('ath-not-yours', CLEARANCE_BOARD_PAGE);
    render(<SportsMedicinePage />);

    await screen.findByText('Sam Roe');
    expect(findBox().value).toBe('');
    expect(screen.getByText('Jordan Doe')).toBeTruthy();
  });

  test('a hand-off meant for the Decision Loop does not narrow the board', async () => {
    global.fetch = twoAthletes();
    handOffArrivalAthlete('ath-2');
    render(<SportsMedicinePage />);

    await screen.findByText('Sam Roe');
    expect(findBox().value).toBe('');
    expect(screen.getByText('Jordan Doe')).toBeTruthy();
  });
});

// Lane AS-5, AS5-2b (Overwatch Q-3 = A on #2030; Q-B2 and Q-B3 = A on #2041):
// the clearance reading, the active-hold read and the end-date timer moved to
// components/clearanceReading.ts so Athlete Safety reads by the same rules.
// Moved, not copied: the board keeps no reading of its own.
test('the board reads a clearance and a hold through components/clearanceReading.ts, with no copy of its own', () => {
  const source = readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
  expect(source).toContain("from '@/components/clearanceReading'");
  expect(source).not.toMatch(/function (readClearance|isClearanceRow|isoInstant|isActiveHold|readActiveHold|whenPassed)\(/);
  expect(source).not.toMatch(/const (readActiveHold|whenPassed|isActiveHold) =/);
  expect(source).not.toContain('CLEARANCE_VALUES');
  expect(source).not.toContain('/api/pilot/shadow/medical-status?athleteId=');
  // The hold READ moved too (Q-B2 = A on #2041). Placing and lifting, the
  // POST, stay here: this is still the only page that writes a hold.
  expect(source).not.toContain('/api/pilot/training-holds?athlete_id=');
  expect(source).toContain('`${apiBase()}/api/pilot/training-holds`');
  // The clearance badge moved too (Q-B1 = A on #2041): the board draws each
  // row's clearance with the shared badge, and keeps no badge map of its own.
  expect(source).not.toMatch(/(const CLEARANCE_BADGE\b|function clearanceBadge\(|badge--locked|badge--cleared)/);
  expect(source).toContain('const badge = clearanceBadge(row);');
});
