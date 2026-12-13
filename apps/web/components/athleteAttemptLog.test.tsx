/**
 * @jest-environment jsdom
 */

// BASE-05 Slice 1. The athlete's own attempt log over the existing
// training-attempts ledger. Two things are held here: every request is bound
// to the athlete_id the session handed the component (there is no way to aim
// at another athlete from this surface), and nothing is described as
// recorded that the canonical API did not accept. Cross-athlete refusal is
// the API route's job and is proven there, not by client filtering.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';

import AthleteAttemptLog from './AthleteAttemptLog';

type Call = { url: string; method: string; body: Record<string, unknown> | null };

let fetchCalls: Call[] = [];
let storedAttempts: Array<Record<string, unknown>> = [];
let listFails = false;
let recordFails = false;
// When set, the list read waits on it: the initial GET stays unresolved
// until the test releases it.
let listGate: Promise<void> | null = null;
// When set, a record waits on it, so a test can type while a save is in flight.
let postGate: Promise<void> | null = null;

function parseBody(init?: RequestInit): Record<string, unknown> | null {
  if (!init?.body || typeof init.body !== 'string') return null;
  try {
    return JSON.parse(init.body) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function jsonResponse(payload: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 403,
    json: async () => payload,
  } as Response;
}

function attempt(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    organization_id: 'org-1',
    attempt_id: 'att-1',
    athlete_id: 'ath_test',
    athlete_name: 'Test Athlete',
    context_type: 'open_floor',
    context_id: null,
    metric_kind: 'reps',
    direction: 'at_least',
    target_value: '10',
    achieved_value: '8',
    made: false,
    note: 'gassed on the last two',
    attempted_at: '2026-09-07T18:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  fetchCalls = [];
  storedAttempts = [];
  listFails = false;
  recordFails = false;
  listGate = null;
  postGate = null;

  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    fetchCalls.push({ url, method, body: parseBody(init) });

    if (!url.includes('/api/pilot/training-attempts')) {
      throw new Error(`unexpected request: ${method} ${url}`);
    }
    if (method === 'POST') {
      if (postGate) await postGate;
      if (recordFails) return jsonResponse({ error: 'Forbidden: athlete cannot access another athlete record' }, false);
      const body = parseBody(init) ?? {};
      const row = attempt({
        attempt_id: `att-${storedAttempts.length + 1}`,
        metric_kind: body.metric_kind,
        target_value: body.target_value == null ? null : String(body.target_value),
        achieved_value: String(body.achieved_value),
        // The verdict is the server's. The stub mimics the module's rule only
        // so the list can show something truthful after a save.
        made: body.target_value == null ? null : Number(body.achieved_value) >= Number(body.target_value),
        note: typeof body.note === 'string' ? body.note : '',
      });
      storedAttempts = [row, ...storedAttempts];
      return jsonResponse({ item: row });
    }
    if (listGate) await listGate;
    if (listFails) return jsonResponse({ error: 'Internal server error' }, false);
    return jsonResponse({ items: storedAttempts });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  jest.resetAllMocks();
});

function listCalls() {
  return fetchCalls.filter((call) => call.method === 'GET');
}

function postCalls() {
  return fetchCalls.filter((call) => call.method === 'POST');
}

async function recordOne(values: { achieved: string; target?: string; note?: string; metric?: string }) {
  if (values.metric) {
    fireEvent.change(screen.getByLabelText(/what you measured/i), { target: { value: values.metric } });
  }
  fireEvent.change(screen.getByLabelText(/what you got/i), { target: { value: values.achieved } });
  if (values.target !== undefined) {
    fireEvent.change(screen.getByLabelText(/target/i), { target: { value: values.target } });
  }
  if (values.note !== undefined) {
    fireEvent.change(screen.getByLabelText(/note/i), { target: { value: values.note } });
  }
  fireEvent.click(screen.getByRole('button', { name: /record attempt/i }));
}

describe('AthleteAttemptLog', () => {
  test('loads the athlete\'s own attempts from the canonical API on mount and renders them', async () => {
    storedAttempts = [attempt()];

    render(<AthleteAttemptLog athleteId="ath_test" />);

    await screen.findByText(/gassed on the last two/);
    expect(listCalls()).toHaveLength(1);
    expect(listCalls()[0].url).toContain('/api/pilot/training-attempts?athlete_id=ath_test');
    expect(screen.getByText(/Missed/)).toBeTruthy();
    expect(screen.getByText(/8 \/ 10 reps/)).toBeTruthy();
  });

  test('renders a truthful empty state when nothing has been recorded', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);

    await screen.findByText(/No attempts recorded yet/);
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });

  test('records an attempt bound to the session athlete_id and never sends a verdict', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(/No attempts recorded yet/);

    await recordOne({ achieved: '8', target: '10', note: 'gassed on the last two' });

    await waitFor(() => expect(postCalls()).toHaveLength(1));
    const body = postCalls()[0].body ?? {};
    expect(body.athlete_id).toBe('ath_test');
    expect(body.metric_kind).toBe('reps');
    expect(body.context_type).toBe('open_floor');
    expect(body.achieved_value).toBe(8);
    expect(body.target_value).toBe(10);
    expect(body.note).toBe('gassed on the last two');
    expect(Object.keys(body)).not.toContain('made');
  });

  test('after a successful record the canonical list is re-read and the attempt appears', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(/No attempts recorded yet/);

    await recordOne({ achieved: '12', target: '10' });

    await screen.findByText(/Made/);
    // One read on mount, one after the save: the list is the server's, not a
    // client-side ledger appended to.
    expect(listCalls()).toHaveLength(2);
    expect(screen.queryByText(/No attempts recorded yet/)).toBeNull();
  });

  test('a target-less attempt is shown as a measurement, not a make or a miss', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(/No attempts recorded yet/);

    await recordOne({ achieved: '45', metric: 'time_seconds' });

    await screen.findByText(/Measurement/);
    const body = postCalls()[0].body ?? {};
    expect(body.target_value).toBeNull();
    expect(body.metric_kind).toBe('time_seconds');
  });

  test('a failed read is stated, not hidden behind an empty list', async () => {
    listFails = true;

    render(<AthleteAttemptLog athleteId="ath_test" />);

    await screen.findByText(/Could not load your attempts/);
    expect(screen.queryByText(/No attempts recorded yet/)).toBeNull();
  });

  test('a refused record is stated with the server\'s reason and nothing is described as saved', async () => {
    recordFails = true;

    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(/No attempts recorded yet/);

    await recordOne({ achieved: '8' });

    await screen.findByText(/athlete cannot access another athlete record/);
    expect(screen.queryByText(/Attempt saved/)).toBeNull();
    expect(listCalls()).toHaveLength(1);
  });

  test('refuses to submit without a usable achieved value and sends nothing', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(/No attempts recorded yet/);

    fireEvent.click(screen.getByRole('button', { name: /record attempt/i }));

    await screen.findByText(/Enter what you got/);
    expect(postCalls()).toHaveLength(0);
  });

  test('without a session athlete record it neither reads nor offers to record', async () => {
    render(<AthleteAttemptLog athleteId={null} />);

    await screen.findByText(/not linked to an athlete record/i);
    expect(fetchCalls).toHaveLength(0);
    expect((screen.getByRole('button', { name: /record attempt/i }) as HTMLButtonElement).disabled).toBe(true);
  });

  // D003: the fixed context this surface records in (open_floor) is visible
  // product meaning, not a hidden tag. The athlete can tell what it is for.
  test('tells the athlete this surface records open-floor attempts', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);

    await screen.findByText(/No attempts recorded yet/);
    expect(screen.getByText(/open-floor attempts/i)).toBeTruthy();
  });

  // D004: while the initial canonical read is still unresolved, recording is
  // not offered. Otherwise a save's re-read and the delayed mount read race,
  // and whichever lands last is what the athlete sees.
  // BASE-06: the coach's review is shown to the athlete read-only -- the
  // athlete has no review controls, and a correction never hides their own
  // numbers.
  test('a coach correction is shown beside the athlete\'s own numbers, not over them', async () => {
    storedAttempts = [attempt({
      made: false,
      review_state: 'corrected',
      corrected_target_value: '10',
      corrected_achieved_value: '10',
      corrected_made: true,
      review_reason: 'miscount confirmed on film',
    })];

    render(<AthleteAttemptLog athleteId="ath_test" />);

    await screen.findByText(/Coach correction:/);
    // The athlete's source row (8 / 10, Missed) is still there.
    expect(screen.getByText(/8 \/ 10 reps/)).toBeTruthy();
    expect(screen.getByText('Missed')).toBeTruthy();
    // No review control is offered to the athlete.
    expect(screen.queryByRole('button', { name: /confirm|correct|dispute/i })).toBeNull();
  });

  // FAIL-1b (CAP-G-002; OVERWATCH on #2495, Q3 A): the athlete sees a staff
  // member's partly-done mark on their own attempt, read-only.
  test('a partly-done attempt reads Partly done with what held and what did not, and offers no marking', async () => {
    storedAttempts = [
      attempt({ attempt_id: 'att-2', made: true, achieved_value: '12', partial_held: 'Feet held', partial_did_not_hold: 'Hands dropped' }),
      attempt(),
    ];

    render(<AthleteAttemptLog athleteId="ath_test" />);

    await screen.findByText('Partly done');
    expect(screen.getByText('Held: Feet held · Did not hold: Hands dropped')).toBeTruthy();
    // Not shown as a clean make; the unmarked attempt keeps its miss.
    expect(screen.queryByText('Made')).toBeNull();
    expect(screen.getByText('Missed')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /partly done/i })).toBeNull();
    expect(screen.queryByLabelText(/what held/i)).toBeNull();
  });

  test('an unmarked attempt with null partial fields reads exactly as before', async () => {
    storedAttempts = [attempt({ made: true, achieved_value: '12', partial_held: null, partial_did_not_hold: null })];

    render(<AthleteAttemptLog athleteId="ath_test" />);

    await screen.findByText('Made');
    expect(screen.queryByText('Partly done')).toBeNull();
    expect(screen.queryByText(/^Held: /)).toBeNull();
  });

  test('the athlete\'s own record never sends a partly-done mark', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(/No attempts recorded yet/);
    await recordOne({ achieved: '9', target: '10' });
    expect(postCalls()).toHaveLength(1);
    expect(postCalls()[0].body).not.toHaveProperty('partial');
  });

  test('a coach dispute is shown to the athlete as a dispute, not a verdict', async () => {
    storedAttempts = [attempt({ review_state: 'disputed', review_reason: 'logged against the wrong athlete' })];

    render(<AthleteAttemptLog athleteId="ath_test" />);

    await screen.findByText(/Coach disputed this attempt/);
    expect(screen.getByText(/logged against the wrong athlete/)).toBeTruthy();
  });

  test('while the initial list read is unresolved, recording is unavailable and no POST can be sent', async () => {
    let releaseList: () => void = () => {};
    listGate = new Promise<void>((resolve) => { releaseList = resolve; });

    render(<AthleteAttemptLog athleteId="ath_test" />);

    await screen.findByText(/Loading your attempts/);
    expect(listCalls()).toHaveLength(1);
    const button = screen.getByRole('button', { name: /record attempt/i }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect((screen.getByLabelText(/what you got/i) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(button);
    expect(postCalls()).toHaveLength(0);

    releaseList();
    await screen.findByText(/No attempts recorded yet/);
    await waitFor(() => expect(button.disabled).toBe(false));

    await recordOne({ achieved: '8', target: '10' });
    await waitFor(() => expect(postCalls()).toHaveLength(1));
    expect(postCalls()[0].body?.context_type).toBe('open_floor');
  });
});

describe('ATTEMPTLINK-1 one id per press, only what was sent is cleared', () => {
  test('a retry of the same values after a failed save sends the same attempt_id', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(/No attempts recorded yet/);
    recordFails = true;
    await recordOne({ achieved: '8', target: '10' });
    await waitFor(() => expect(postCalls()).toHaveLength(1));
    await screen.findByText(/Forbidden/);
    recordFails = false;
    fireEvent.click(screen.getByRole('button', { name: /record attempt/i }));
    await waitFor(() => expect(postCalls()).toHaveLength(2));
    const ids = postCalls().map((c) => c.body?.attempt_id);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[1]).toBe(ids[0]);
  });

  test('two real attempts with the same numbers, one after the other, are sent with different ids', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(/No attempts recorded yet/);
    await recordOne({ achieved: '8', target: '10' });
    await waitFor(() => expect(postCalls()).toHaveLength(1));
    await waitFor(() => expect((screen.getByLabelText(/what you got/i) as HTMLInputElement).value).toBe(''));
    await recordOne({ achieved: '8', target: '10' });
    await waitFor(() => expect(postCalls()).toHaveLength(2));
    expect(postCalls()[1].body?.attempt_id).not.toBe(postCalls()[0].body?.attempt_id);
  });

  test('text typed while a save runs is kept when the save succeeds', async () => {
    let release: () => void = () => {};
    postGate = new Promise<void>((resolve) => { release = resolve; });
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(/No attempts recorded yet/);
    await recordOne({ achieved: '8', target: '10', note: 'first' });
    await waitFor(() => expect(postCalls()).toHaveLength(1));
    fireEvent.change(screen.getByLabelText(/note/i), { target: { value: 'first, then more' } });
    await act(async () => { release(); });
    await waitFor(() => expect((screen.getByLabelText(/what you got/i) as HTMLInputElement).value).toBe(''));
    expect((screen.getByLabelText(/note/i) as HTMLTextAreaElement).value).toBe('first, then more');
  });
});

describe('one save per press (#1529)', () => {
  test('two presses in the same tick send exactly one attempt', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await waitFor(() => expect(listCalls()).toHaveLength(1));
    const button = screen.getByRole('button', { name: /record attempt/i });
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText(/what you got/i), { target: { value: '12' } });

    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });

    await waitFor(() => expect(listCalls()).toHaveLength(2));
    expect(postCalls()).toHaveLength(1);
  });
});

// CAPS-1: every attempt can be reached, and the log shows the other person's
// changes after a return.
describe('AthleteAttemptLog paging and return', () => {
  // The note renders after a dot, in its own span.
  const note = (text: string) => new RegExp(`· ${text}$`);
  const all = Array.from({ length: 120 }, (_, i) => attempt({
    attempt_id: `att-${String(i).padStart(3, '0')}`,
    note: `row ${i}`,
    // newest first: row 0 is the newest
    attempted_at: new Date(Date.UTC(2026, 8, 7, 18, 0, 0) - i * 60000).toISOString(),
  }));
  let server: Array<Record<string, unknown>> = all;
  let failNext = 0;

  function pagedFetch() {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://x');
      fetchCalls.push({ url: String(input), method: 'GET', body: null });
      if (failNext > 0) { failNext -= 1; return jsonResponse({ error: 'down' }, false); }
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const beforeAt = url.searchParams.get('before_at');
      const beforeId = url.searchParams.get('before_id');
      const eligible = server.filter((r) => !beforeAt
        || String(r.attempted_at) < beforeAt
        || (String(r.attempted_at) === beforeAt && String(r.attempt_id) < String(beforeId)));
      return jsonResponse({ items: eligible.slice(0, limit), has_more: eligible.length > limit });
    }) as unknown as typeof fetch;
  }

  beforeEach(() => { server = all; failNext = 0; pagedFetch(); });

  test('shows the newest 50, then Show older reaches the rest with none repeated', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(note('row 0'));
    expect(screen.queryByText(note('row 50'))).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    await screen.findByText(note('row 50'));
    fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    await screen.findByText(note('row 119'));

    expect(screen.getAllByRole('listitem')).toHaveLength(120);
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
    const cursorCall = listCalls().find((c) => c.url.includes('before_id='));
    expect(cursorCall?.url).toContain('before_id=att-049');
  });

  test('a failed Show older says so, keeps the rows, and Try again loads them', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(note('row 0'));
    failNext = 1;
    fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    await screen.findByText('Could not load older attempts');
    expect(screen.getByText(note('row 0'))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByText(note('row 50'));
  });

  test('on return it shows the coach\'s new review and a new attempt, and keeps the older rows loaded', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(note('row 0'));
    fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    await screen.findByText(note('row 60'));

    server = [
      attempt({ attempt_id: 'att-new', note: 'brand new', attempted_at: '2026-09-07T18:05:00.000Z' }),
      ...all.map((r) => (r.attempt_id === 'att-055' ? { ...r, review_state: 'confirmed' } : r)),
    ];
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });

    await screen.findByText(note('brand new'));
    expect(screen.getByText(note('row 60'))).toBeTruthy();
    expect(screen.getAllByText('Coach confirmed this attempt.')).toHaveLength(1);
  });

  test('a failed re-read on return leaves the list on screen with no error', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(note('row 0'));
    failNext = 5;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });
    expect(screen.getByText(note('row 0'))).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a Show older answer that lands after a re-read is dropped, never appended twice', async () => {
    render(<AthleteAttemptLog athleteId="ath_test" />);
    await screen.findByText(note('row 0'));

    // Hold the older-page answer, let a return re-read finish first.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const inner = global.fetch as unknown as (input: RequestInfo | URL) => Promise<Response>;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('before_id=')) await gate;
      return inner(input);
    }) as unknown as typeof fetch;

    fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 20)); });

    const ids = screen.getAllByRole('listitem').length;
    expect(ids).toBe(new Set(screen.getAllByRole('listitem').map((li) => li.textContent)).size);
  });
});
