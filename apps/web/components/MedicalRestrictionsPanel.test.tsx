/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import MedicalRestrictionsPanel from './MedicalRestrictionsPanel';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';

/*
 * The staff panel for USA Boxing medical restrictions (P22a), on its own page,
 * /coach/medical-restrictions. The route decides everything; this asserts what
 * the SURFACE promises: the staff who may write a restriction see the whole
 * record, a coach is not offered the void the route would refuse, and each form
 * sends what it was given.
 */

const ATHLETES = [{ athlete_id: 'ath-1', full_name: 'Test Member' }];

const ROW = {
  restriction_id: '0b6b6c4e-6f43-4b8e-9b51-3c2f6d1e9a10',
  athlete_id: 'ath-1',
  source: 'training_knockout_or_concussion',
  loss_of_consciousness: 'over_1_min',
  note: 'Staff-only test note',
  start_date: '2026-10-01',
  minimum_end_date: '2026-10-30',
  release_signed_on: null,
  lbc_informed_on: null,
  voided_at: null,
  state: 'release_needed',
};

type Call = { url: string; init?: RequestInit };
let calls: Call[];

function respondWith(restrictions: unknown[]) {
  calls = [];
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    if (init?.method === 'POST') {
      return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
    }
    return { ok: true, status: 200, json: async () => ({ ok: true, restrictions }) } as Response;
  }) as unknown as typeof fetch;
}

async function openFor(name: string) {
  fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
  await screen.findByText(name);
}

afterEach(() => {
  clearRoleSession();
  jest.restoreAllMocks();
});

test('nothing is read until an athlete is chosen', () => {
  respondWith([]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  expect(calls).toHaveLength(0);
});

test('staff see the whole record; a coach is not offered the void', async () => {
  createPersistentRoleSession('coach');
  respondWith([ROW, { ...ROW, restriction_id: 'f1d5c1aa-0000-4000-8000-000000000002', voided_at: '2026-10-02T00:00:00Z', void_reason: 'Wrong member', state: 'voided' }]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  await openFor('In force — release needed');
  expect(screen.getAllByText('From 10/1/2026; minimum end date 10/30/2026.')).toHaveLength(2);
  expect(screen.getAllByText('Source: Training knockout or concussion. Loss of consciousness: Over 1 minute.')).toHaveLength(2);
  expect(screen.getAllByText('Staff note: Staff-only test note')).toHaveLength(2);
  expect(screen.getAllByText(/Physician's release: not on file\./)).toHaveLength(2);
  expect(screen.getByText('Marked entered in error: Wrong member.')).toBeTruthy();
  // A coach is not offered the void the route would refuse.
  expect(screen.queryByRole('button', { name: 'Mark entered in error' })).toBeNull();
  expect(calls[0].url).toContain('/api/pilot/coach/medical-restrictions?athlete_id=ath-1');
});

// OD-2026-11-17-009 ruling 5 (OW25-38 A): a restriction in force carries the
// Restricted mark (the restricted rung, ▲ and the word), never the
// medical-stop mark; other states are words only.
test('a restriction in force carries the Restricted mark; a lifted or voided one does not', async () => {
  createPersistentRoleSession('coach');
  respondWith([
    ROW,
    { ...ROW, restriction_id: 'f1d5c1aa-0000-4000-8000-000000000003', state: 'lifted', release_signed_on: '2026-11-01' },
    { ...ROW, restriction_id: 'f1d5c1aa-0000-4000-8000-000000000004', state: 'voided', voided_at: '2026-10-02T00:00:00Z', void_reason: 'Wrong member' },
  ]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  await openFor('In force — release needed');
  const marks = screen.getAllByTestId('restricted-mark');
  expect(marks).toHaveLength(1);
  expect(marks[0].className).toBe('badge badge--restricted');
  expect(marks[0].parentElement?.textContent).toBe('▲RestrictedIn force — release needed');
  expect(screen.getByText('Lifted — release on file').parentElement?.querySelector('[data-testid="restricted-mark"]')).toBeNull();
  expect(document.body.innerHTML).not.toMatch(/--locked|badge--locked|✕/);
});

// OD-2026-11-17-009 ruling 4 (OW25-37 A): every text control wears the kiosk
// size, and nothing asks for less than the kiosk text floor.
test('every control on the record form and the rows wears the kiosk size', async () => {
  createPersistentRoleSession('admin');
  respondWith([ROW]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  await openFor('In force — release needed');
  fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
  const controls = document.querySelectorAll('input, select, textarea');
  expect(controls.length).toBeGreaterThanOrEqual(10);
  for (const control of controls) expect(control.className).toContain('input--kiosk');
  expect(document.body.innerHTML).not.toMatch(/var\(--t-(sm|xs)\)/);
});

test.each([
  ['in_force', 'In force', true],
  ['release_needed', 'In force — release needed', true],
  ['not_started', 'Starts later', false],
  ['lifted', 'Lifted — release on file', false],
  ['voided', 'Marked entered in error', false],
])('state %s: the Restricted mark is %s', async (state, words, marked) => {
  createPersistentRoleSession('coach');
  respondWith([{ ...ROW, state, ...(state === 'voided' ? { voided_at: '2026-10-02T00:00:00Z', void_reason: 'Wrong member' } : {}) }]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
  const line = (await screen.findByText(words, { selector: 'span' })).parentElement!;
  expect(line.querySelector('[data-testid="restricted-mark"]') !== null).toBe(marked);
});

/* RESTRICT-1 (REVIEW-3P 4D-F6): a panel left open across a start date or a
   minimum end date must not keep the state of the day it was read. It reads
   the list again once the gym day is past the server's `today`, and on focus;
   the state shown is always the one the server sent. */
describe('a panel left open reads the list again when the gym day moves on', () => {
  function respondByDay(byDay: (call: number) => { today: string; state: string }) {
    calls = [];
    let gets = 0;
    global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      const { today, state } = byDay(gets++);
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, today, restrictions: [{ ...ROW, state, start_date: '2026-10-20', minimum_end_date: '2026-11-20' }] }),
      } as Response;
    }) as unknown as typeof fetch;
  }

  beforeEach(() => {
    // 11 PM at the gym (America/New_York) on 2026-10-19.
    jest.useFakeTimers({ advanceTimers: true, now: new Date('2026-10-20T03:00:00Z') });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test('"Starts later" turns to "In force" with the Restricted mark once the start date arrives (4D-F6)', async () => {
    // No stored role: moving the clock would expire it mid-test. The state line is the same for every staff role.
    respondByDay((call) => (call === 0 ? { today: '2026-10-19', state: 'not_started' } : { today: '2026-10-20', state: 'in_force' }));
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    await screen.findByText('Starts later', { selector: 'span' });
    expect(screen.queryByTestId('restricted-mark')).toBeNull();

    // Half an hour on, still 10-19 at the gym: nothing is read.
    act(() => {
      jest.advanceTimersByTime(30 * 60_000);
    });
    expect(calls).toHaveLength(1);

    // Past midnight at the gym: the list is read again and shows the server's state, the old one kept until then.
    act(() => {
      jest.advanceTimersByTime(31 * 60_000);
    });
    const line = (await screen.findByText('In force', { selector: 'span' })).parentElement!;
    expect(line.querySelector('[data-testid="restricted-mark"]')).not.toBeNull();
    expect(screen.queryByText('Starts later')).toBeNull();
    expect(calls).toHaveLength(2);
  });

  test('a device clock ahead of the server re-reads at most once every ten minutes and draws only what the server sent', async () => {
    respondByDay(() => ({ today: '2026-10-19', state: 'not_started' }));
    jest.setSystemTime(new Date('2026-10-20T05:00:00Z')); // 1 AM on 10-20 at the gym by this device; the server still says 10-19
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    await screen.findByText('Starts later', { selector: 'span' });
    act(() => {
      jest.advanceTimersByTime(20 * 60_000);
    });
    await act(async () => {});
    expect(calls.length).toBeLessThanOrEqual(3);
    expect(screen.getByText('Starts later', { selector: 'span' })).toBeTruthy();
    expect(screen.queryByTestId('restricted-mark')).toBeNull();
  });

  test('the window brought back into focus reads the list again', async () => {
    respondByDay((call) => (call === 0 ? { today: '2026-10-19', state: 'not_started' } : { today: '2026-10-20', state: 'in_force' }));
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    await screen.findByText('Starts later', { selector: 'span' });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await screen.findByText('In force', { selector: 'span' });
  });

  test('a re-read that fails keeps the list and says when it was last read; the next good read takes the line away (31B-F7)', async () => {
    let gets = 0;
    calls = [];
    global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      const call = gets++;
      if (call === 0) {
        return { ok: true, status: 200, json: async () => ({ ok: true, today: '2026-10-19', restrictions: [{ ...ROW, state: 'not_started' }] }) } as Response;
      }
      if (call === 1) return { ok: false, status: 500, json: async () => ({ error: 'boom' }) } as Response;
      return { ok: true, status: 200, json: async () => ({ ok: true, today: '2026-10-20', restrictions: [{ ...ROW, state: 'in_force' }] }) } as Response;
    }) as unknown as typeof fetch;
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    await screen.findByText('Starts later', { selector: 'span' });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    // 11 PM on 2026-10-19 at the gym (the fake clock), through gymTime.
    const stale = await screen.findByTestId('medical-restrictions-stale');
    expect(stale.textContent).toBe('The list could not be read again. This is the list as last read on October 19, 2026 at 11:00 PM.');
    expect(stale.getAttribute('role')).toBe('status');
    expect(stale.getAttribute('style')).toContain('font-size: var(--t-md)');
    expect(screen.getByText('Starts later', { selector: 'span' })).toBeTruthy();
    expect(screen.queryByText('Not read')).toBeNull();
    expect(screen.queryByText('No medical restriction on file for this athlete.')).toBeNull();

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await screen.findByText('In force', { selector: 'span' });
    expect(screen.queryByTestId('medical-restrictions-stale')).toBeNull();
  });
});

test('the read failure, the reading line and a refusal are at the kiosk text size', async () => {
  createPersistentRoleSession('coach');
  let answer: (response: Response) => void = () => {};
  global.fetch = jest.fn(() => new Promise<Response>((resolve) => { answer = resolve; })) as unknown as typeof fetch;
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
  expect(screen.getByText('Reading medical restrictions...').getAttribute('style')).toContain('font-size: var(--t-md)');
  answer({ ok: false, status: 500, json: async () => ({}) } as Response);
  const title = await screen.findByText('Not read');
  expect(title.getAttribute('style')).toContain('font-size: var(--t-md)');
  expect(title.nextElementSibling?.getAttribute('style')).toContain('font-size: var(--t-md)');
});

/* AS-13 CS-18e (Jason, 2026-11-28, option A "Athlete"): the page names the person
   an athlete everywhere it speaks to the coach: the picker, its prompt, the empty
   state and the staff-note label. */
test('the picker, its prompt and the staff-note label say "athlete", never "member"', async () => {
  createPersistentRoleSession('coach');
  respondWith([]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  expect(screen.getByLabelText('Athlete')).toBeTruthy();
  expect(screen.getByRole('option', { name: 'Choose an athlete' })).toBeTruthy();
  await openFor('No medical restriction on file for this athlete.');
  fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
  expect(screen.getByText('Staff note (optional \u2014 the athlete and their parent never see this)')).toBeTruthy();
  expect(screen.queryByLabelText('Member')).toBeNull();
  expect(screen.queryByText(/Choose a member|for this member|the member and their parent/)).toBeNull();
});

test('a refusal wears the kiosk stamp and no 15px size', async () => {
  createPersistentRoleSession('coach');
  respondWith([]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  await openFor('No medical restriction on file for this athlete.');
  fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
  const alert = await screen.findByRole('alert');
  expect(alert.querySelector('.stamp')?.className).toContain('stamp--kiosk');
  expect(alert.innerHTML).not.toMatch(/--t-sm/);
});

/*
 * FOUND IN PASSING (Overwatch: a data-integrity bug). A save's re-read used
 * the member captured when the save began, so a coach who picked another
 * member mid-save could see the first member's list under the second's name,
 * and record a release on the wrong row. The picker is now locked while a
 * save runs, and the re-read happens only for the member still shown.
 */
test('switching member mid-save never shows one member\'s records under another\'s name', async () => {
  createPersistentRoleSession('coach');
  const second = { ...ROW, restriction_id: 'f1d5c1aa-0000-4000-8000-0000000000b2', athlete_id: 'ath-2', note: 'Second member note' };
  let finishSave: (response: Response) => void = () => {};
  const gets: string[] = [];
  global.fetch = jest.fn((url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') return new Promise<Response>((resolve) => { finishSave = resolve; });
    gets.push(String(url));
    const rows = String(url).includes('athlete_id=ath-2') ? [second] : [ROW];
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true, restrictions: rows }) } as Response);
  }) as unknown as typeof fetch;
  render(<MedicalRestrictionsPanel athletes={[...ATHLETES, { athlete_id: 'ath-2', full_name: 'Second Member' }]} />);
  await openFor('In force — release needed');
  fireEvent.change(screen.getByLabelText('Date the release was signed'), { target: { value: '2026-11-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Record release' }));

  // Locked while the save is in flight.
  const picker = screen.getByLabelText('Athlete') as HTMLSelectElement;
  await waitFor(() => expect(picker.disabled).toBe(true));

  // Even if a change gets through, the save's answer must not repaint the list.
  fireEvent.change(picker, { target: { value: 'ath-2' } });
  finishSave({ ok: true, status: 200, json: async () => ({ ok: true }) } as Response);
  await waitFor(() => expect(picker.disabled).toBe(false));
  await new Promise((resolve) => setTimeout(resolve, 0));

  const shown = picker.value;
  const notes = screen.queryAllByText(/^Staff note: /).map((node) => node.textContent);
  expect(notes).toEqual([shown === 'ath-2' ? 'Staff note: Second member note' : 'Staff note: Staff-only test note']);
  // The last read is for the member on screen.
  expect(gets.at(-1)).toContain(`athlete_id=${shown}`);
});

test('a gym admin is offered the void, and it sends the reason', async () => {
  createPersistentRoleSession('admin');
  respondWith([ROW]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  await openFor('In force — release needed');
  fireEvent.change(screen.getByLabelText(/Entered in error\? Say why/), { target: { value: 'Wrong member' } });
  fireEvent.click(screen.getByRole('button', { name: 'Mark entered in error' }));
  await waitFor(() => expect(calls.some((c) => c.init?.method === 'POST')).toBe(true));
  const sent = calls.find((c) => c.init?.method === 'POST');
  expect(JSON.parse(String(sent?.init?.body))).toEqual({ action: 'void', restriction_id: ROW.restriction_id, reason: 'Wrong member' });
});

test('records a release date for the row it was typed on', async () => {
  createPersistentRoleSession('coach');
  respondWith([ROW]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  await openFor('In force — release needed');
  fireEvent.change(screen.getByLabelText('Date the release was signed'), { target: { value: '2026-11-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Record release' }));
  await waitFor(() => expect(calls.some((c) => c.init?.method === 'POST')).toBe(true));
  const sent = calls.find((c) => c.init?.method === 'POST');
  expect(JSON.parse(String(sent?.init?.body))).toEqual({
    action: 'release', restriction_id: ROW.restriction_id, release_signed_on: '2026-11-01',
  });
});

test('records a new restriction with the fields entered', async () => {
  createPersistentRoleSession('coach');
  respondWith([]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  await openFor('No medical restriction on file for this athlete.');
  fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
  fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'ringside_affidavit' } });
  fireEvent.change(screen.getByLabelText('Loss of consciousness'), { target: { value: 'unknown' } });
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-10' } });
  fireEvent.change(screen.getByLabelText('Minimum end date'), { target: { value: '2026-12-10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
  await waitFor(() => expect(calls.some((c) => c.init?.method === 'POST')).toBe(true));
  const sent = calls.find((c) => c.init?.method === 'POST');
  expect(JSON.parse(String(sent?.init?.body))).toEqual({
    action: 'record', athlete_id: 'ath-1', source: 'ringside_affidavit', loss_of_consciousness: 'unknown',
    start_date: '2026-11-10', minimum_end_date: '2026-12-10', request_key: expect.any(String),
  });
});

describe('one restriction entry, one key (P3, lane SAVEFAIL-P3)', () => {
  const NEW_ROW = { ...ROW, restriction_id: 'f1d5c1aa-0000-4000-8000-0000000000bb', source: 'ringside_affidavit', start_date: '2026-11-10', minimum_end_date: '2026-12-10' };
  const SAVED = { status: 201, body: { ok: true, restriction: NEW_ROW } };
  const REUSED = { status: 409, body: { error: 'This request was already used to record a different restriction.', code: 'MEDICAL_RESTRICTION_REQUEST_KEY_REUSED' } };
  /** What a Save by fillAndSave() records, as the list reads it back. */
  const LANDED = { ...NEW_ROW, loss_of_consciousness: 'unknown', note: '', linked_incident_id: null, state: 'in_force' };
  const SAVED_LINE = 'The connection dropped, and the screen checked again: the restriction record saved.';
  const SAVED_NOT_CHANGE = 'The connection dropped, and the screen checked again: the restriction record saved as an earlier Save sent it. The change made after that was not saved.';

  const WITHOUT_INCIDENT = 'The restriction saved without the incident id: no incident in this gym has that id.';
  const LISTED_WITHOUT = 'The list shows this new restriction, without an incident id.';

  /** Every record POST the panel sends, the dropped ones too; `answer` decides each one's reply. A body of undefined cannot be read. */
  type Reply = 'drop' | { status: number; body: unknown };
  function serve(
    answer: (n: number) => Reply | Promise<Reply>,
    listAfter: (n: number) => unknown[] = () => [],
    readFails: (n: number) => boolean = () => false,
  ) {
    const sent: Array<Record<string, unknown>> = [];
    calls = [];
    global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (init?.method === 'POST') {
        sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        const reply = await answer(sent.length);
        if (reply === 'drop') throw new TypeError('Failed to fetch');
        const json = async () => { if (reply.body === undefined) throw new SyntaxError('Unexpected end of JSON input'); return reply.body; };
        return { ok: reply.status < 300, status: reply.status, json } as Response;
      }
      if (readFails(sent.length)) throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, json: async () => ({ ok: true, restrictions: listAfter(sent.length) }) } as Response;
    }) as unknown as typeof fetch;
    return sent;
  }

  function fillAndSave(startDate = '2026-11-10') {
    if (!screen.queryByLabelText('Start date')) fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'ringside_affidavit' } });
    fireEvent.change(screen.getByLabelText('Loss of consciousness'), { target: { value: 'unknown' } });
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: startDate } });
    fireEvent.change(screen.getByLabelText('Minimum end date'), { target: { value: '2026-12-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
  }

  async function start() {
    createPersistentRoleSession('coach');
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    await openFor('No medical restriction on file for this athlete.');
  }

  test('a Save after a lost answer sends the same key, also with a field changed; the next entry gets a new key', async () => {
    const sent = serve((n) => (n === 1 ? 'drop' : SAVED));
    await start();
    fillAndSave();
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    // Saved again after changing a field: still the same entry, so the same key.
    fillAndSave('2026-11-11');
    await waitFor(() => expect(screen.queryByLabelText('Start date')).toBeNull());
    // Confirmed saved: the form closed, and the next record is a new entry.
    fillAndSave('2026-11-12');
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(typeof sent[0].request_key).toBe('string');
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(sent[1].start_date).toBe('2026-11-11');
    expect(typeof sent[2].request_key).toBe('string');
    expect(sent[2].request_key).not.toBe(sent[0].request_key);
  });

  test.each([
    ['left out', { dropped: ['linked_incident_id'] }, true],
    ['kept', {}, false],
  ])('an incident id the server %s: the form closes, and the panel says so only when it was left out', async (_what, extra, said) => {
    const sent = serve(() => ({ status: 201, body: { ok: true, restriction: LANDED, ...extra } }), (n) => (n >= 1 ? [LANDED] : []));
    await start();
    fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
    fireEvent.change(screen.getByLabelText('Incident id (optional)'), { target: { value: 'typed by hand' } });
    fillAndSave();
    await waitFor(() => expect(screen.queryByLabelText('Start date')).toBeNull());
    expect(sent[0].linked_incident_id).toBe('typed by hand');
    expect(screen.queryAllByText(WITHOUT_INCIDENT)).toHaveLength(said ? 1 : 0);
    expect(screen.queryByText(/Not saved/)).toBeNull();
  });

  function typeIncident(id = 'typed by hand') {
    fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
    fireEvent.change(screen.getByLabelText('Incident id (optional)'), { target: { value: id } });
  }

  const WITH_INCIDENT = { ...LANDED, linked_incident_id: 'typed by hand' };
  /** The same entry as someone else recorded it meanwhile, with no incident id. */
  const ANOTHERS = { ...LANDED, restriction_id: 'f1d5c1aa-0000-4000-8000-0000000000cc' };
  const UNREADABLE = { status: 201, body: undefined };
  test.each<[string, string, Reply, unknown[], string | null]>([
    ['is lost', 'without its incident id: that is said, and no reason', 'drop', [LANDED], LISTED_WITHOUT],
    ['is lost', "with it, after another's without: said as saved", 'drop', [ANOTHERS, WITH_INCIDENT], SAVED_LINE],
    ['arrives but cannot be read', 'without its incident id: that is said, and no reason', UNREADABLE, [LANDED], LISTED_WITHOUT],
    ['arrives but cannot be read', "with it, after another's without: nothing said", UNREADABLE, [ANOTHERS, WITH_INCIDENT], null],
  ])('a save whose answer %s, and the list shows the restriction %s; the form closes and the next record gets a new key', async (_answer, _shown, reply, listed, line) => {
    const sent = serve((n) => (n === 1 ? reply : SAVED), (n) => (n >= 1 ? listed : []));
    await start();
    typeIncident();
    fillAndSave();
    await waitFor(() => expect(screen.queryByLabelText('Start date')).toBeNull());
    if (line) expect(screen.getByText(line)).toBeTruthy();
    else expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(WITHOUT_INCIDENT)).toBeNull();
    expect(screen.queryByText(/Not saved/)).toBeNull();
    fillAndSave('2026-11-12');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
  });

  test('a lost answer and a list without the restriction: an incident id typed changes nothing, it did not save, and the next Save sends the same key', async () => {
    const sent = serve((n) => (n === 1 ? 'drop' : SAVED));
    await start();
    typeIncident();
    fillAndSave();
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    expect(screen.queryByText(LISTED_WITHOUT)).toBeNull();
    fillAndSave();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].request_key).toBe(sent[0].request_key);
  });

  test('a lost answer, an incident id typed in capitals, and the list shows it in lower case: it is the same id, and the restriction saved', async () => {
    serve(() => 'drop', (n) => (n >= 1 ? [{ ...LANDED, linked_incident_id: '5a6f0000-0000-4000-8000-00000000000a' }] : []));
    await start();
    typeIncident('5A6F0000-0000-4000-8000-00000000000A');
    fillAndSave();
    expect(await screen.findByText(SAVED_LINE)).toBeTruthy();
    expect(screen.queryByLabelText('Start date')).toBeNull();
  });

  test("this entry's key was already used, and the list shows the earlier Save without the incident id it was sent with: that is said too", async () => {
    serve((n) => (n === 1 ? 'drop' : REUSED), (n) => (n >= 2 ? [LANDED] : []));
    await start();
    typeIncident();
    fillAndSave();
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    fillAndSave('2026-11-11');
    expect(await screen.findByText(`${SAVED_NOT_CHANGE} ${LISTED_WITHOUT}`)).toBeTruthy();
    expect(screen.queryAllByText(/Not saved/)).toHaveLength(1);
    expect(screen.queryByLabelText('Start date')).toBeNull();
  });

  test('a lost answer that the re-read shows saved ends the entry: the next record gets a new key', async () => {
    const sent = serve((n) => (n === 1 ? 'drop' : SAVED), (n) => (n >= 1 ? [LANDED] : []));
    createPersistentRoleSession('coach');
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    await screen.findByRole('button', { name: 'Record a restriction' });
    fillAndSave();
    expect(await screen.findByText(/the restriction record saved\./)).toBeTruthy();
    fillAndSave('2026-11-12');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
  });

  test('a lost answer the screen could not check keeps the entry: the next Save sends the same key', async () => {
    const sent = serve((n) => (n === 1 ? 'drop' : SAVED), () => [], (n) => n === 1);
    await start();
    fillAndSave();
    expect(await screen.findByText(/It is not known whether the restriction record saved, and the screen could not check\./)).toBeTruthy();
    fillAndSave();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(typeof sent[0].request_key).toBe('string');
    expect(sent[1].request_key).toBe(sent[0].request_key);
  });

  test('another athlete picked in the panel ends the entry: back on the first athlete, the next record gets a new key', async () => {
    const sent = serve((n) => (n === 1 ? 'drop' : SAVED));
    createPersistentRoleSession('coach');
    render(<MedicalRestrictionsPanel athletes={[...ATHLETES, { athlete_id: 'ath-2', full_name: 'Second Member' }]} />);
    const picker = screen.getByLabelText('Athlete');
    fireEvent.change(picker, { target: { value: 'ath-1' } });
    await screen.findByRole('button', { name: 'Record a restriction' });
    fillAndSave();
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    fireEvent.change(picker, { target: { value: 'ath-2' } });
    await waitFor(() => expect(calls.at(-1)?.url).toContain('athlete_id=ath-2'));
    fireEvent.change(picker, { target: { value: 'ath-1' } });
    await waitFor(() => expect(calls.at(-1)?.url).toContain('athlete_id=ath-1'));
    await screen.findByRole('button', { name: 'Record a restriction' });
    fillAndSave();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].athlete_id).toBe('ath-1');
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
  });

  test('Cancel ends the entry: the next record gets a new key', async () => {
    const sent = serve((n) => (n === 1 ? 'drop' : SAVED));
    await start();
    fillAndSave();
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fillAndSave();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
  });

  test('another athlete ends the entry: back on the first athlete, the next record gets a new key', async () => {
    const sent = serve((n) => (n === 1 ? 'drop' : SAVED));
    createPersistentRoleSession('coach');
    const { rerender } = render(<MedicalRestrictionsPanel athleteId="ath-1" />);
    await screen.findByText('No medical restriction on file for this athlete.');
    fillAndSave();
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    rerender(<MedicalRestrictionsPanel athleteId="ath-2" />);
    await waitFor(() => expect(calls.at(-1)?.url).toContain('athlete_id=ath-2'));
    rerender(<MedicalRestrictionsPanel athleteId="ath-1" />);
    await waitFor(() => expect(calls.at(-1)?.url).toContain('athlete_id=ath-1'));
    await screen.findByText('No medical restriction on file for this athlete.');
    fillAndSave();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].athlete_id).toBe('ath-1');
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
  });

  test("the server says this entry's own key already recorded a restriction after a field was changed: saved as the earlier Save sent it, the change not saved; the entry ends and the list is read again", async () => {
    const sent = serve((n) => (n === 1 ? 'drop' : n === 2 ? REUSED : SAVED));
    await start();
    fillAndSave();
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    const readsOf = () => calls.filter((c) => c.init?.method === 'GET').length;
    const readsBefore = readsOf();
    // The first Save had landed; the coach changed a field and saved again.
    fillAndSave('2026-11-11');
    expect(await screen.findByText(SAVED_NOT_CHANGE)).toBeTruthy();
    expect(screen.queryByText(SAVED_LINE)).toBeNull();
    expect(screen.queryByText('This request was already used to record a different restriction.')).toBeNull();
    await waitFor(() => expect(readsOf()).toBe(readsBefore + 1));
    // The entry ended: the form closed, so that entry is never sent again under a new key.
    expect(screen.queryByLabelText('Start date')).toBeNull();
    fillAndSave('2026-11-12');
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(sent[2].request_key).not.toBe(sent[0].request_key);
    expect(sent[2].start_date).toBe('2026-11-12');
  });

  test('the same answer with the form unchanged since every earlier Save keeps the line it had: the restriction record saved', async () => {
    serve((n) => (n === 1 ? 'drop' : REUSED), () => [], (n) => n === 1);
    await start();
    fillAndSave();
    expect(await screen.findByText(/It is not known whether the restriction record saved, and the screen could not check\./)).toBeTruthy();
    fillAndSave();
    expect(await screen.findByText(SAVED_LINE)).toBeTruthy();
    expect(screen.queryByText(SAVED_NOT_CHANGE)).toBeNull();
    expect(screen.queryByLabelText('Start date')).toBeNull();
  });

  test('a change made and then undone is still a change: the form matches the first Save, yet what saved is the changed one', async () => {
    // Saves 1 and 2 got no answer; 2 (start 11-11) is the one that landed, so 3 (back to 11-10) is not a replay.
    const sent = serve((n) => (n <= 2 ? 'drop' : REUSED));
    await start();
    fillAndSave();
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    const readsOf = () => calls.filter((c) => c.init?.method === 'GET').length;
    const readsBefore = readsOf();
    fillAndSave('2026-11-11');
    // Wait for the second Save's own re-read to land before the third Save.
    await waitFor(() => expect(readsOf()).toBe(readsBefore + 1));
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    fillAndSave('2026-11-10');
    expect(await screen.findByText(SAVED_NOT_CHANGE)).toBeTruthy();
    expect(sent[2].request_key).toBe(sent[0].request_key);
  });

  /** The list holds ROW; the first Save gets no answer and the re-read ran before it landed. */
  async function keptWithRowShown(answer: (n: number) => Reply | Promise<Reply>, listed = (n: number): unknown[] => (n >= 2 ? [ROW, LANDED] : [ROW]), incident = false) {
    const sent = serve(answer, listed);
    createPersistentRoleSession('coach');
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    await screen.findByRole('button', { name: 'Record a restriction' });
    if (incident) typeIncident();
    fillAndSave();
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    expect(screen.getByLabelText('Start date')).toBeTruthy();
    return sent;
  }

  function recordReleaseOnRow() {
    fireEvent.change(screen.getByLabelText('Date the release was signed'), { target: { value: '2026-11-20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record release' }));
  }

  function recordLbcOnRow() {
    fireEvent.change(screen.getByLabelText('Date the LBC was informed'), { target: { value: '2026-11-20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record LBC date' }));
  }

  test('a later read that lists the entry, after a release on another row, is a confirmed save: the form closes and the next record gets a new key', async () => {
    const sent = await keptWithRowShown((n) => (n === 1 ? 'drop' : n === 2 ? { status: 200, body: { ok: true } } : SAVED));
    recordReleaseOnRow();
    expect(await screen.findByText(SAVED_LINE)).toBeTruthy();
    // The release saved and the entry saved: no "Not saved" stamp over that.
    expect(screen.queryAllByText(/Not saved/)).toHaveLength(0);
    expect(screen.queryByLabelText('Start date')).toBeNull();
    fillAndSave('2026-11-12');
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[1].action).toBe('release');
    expect(typeof sent[2].request_key).toBe('string');
    expect(sent[2].request_key).not.toBe(sent[0].request_key);
  });

  test('a later read that lists the entry, after an LBC date on another row, while the form holds a change: the form closes, and the change is said not saved', async () => {
    await keptWithRowShown((n) => (n === 1 ? 'drop' : { status: 200, body: { ok: true } }));
    fireEvent.change(screen.getByLabelText('Minimum end date'), { target: { value: '2026-12-20' } });
    recordLbcOnRow();
    expect(await screen.findByText(SAVED_NOT_CHANGE)).toBeTruthy();
    expect(screen.queryByText(SAVED_LINE)).toBeNull();
    expect(screen.queryAllByText(/Not saved/).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Start date')).toBeNull();
  });

  test.each([
    ['unchanged: both are said as saved, with no stamp', false],
    ['changed since: the change is said not saved too', true],
  ])('a later read lists the entry without its incident id, after a release whose answer was lost, with the form %s', async (_what, changed) => {
    const released = { ...ROW, release_signed_on: '2026-11-20' };
    await keptWithRowShown(() => 'drop', (n) => (n >= 2 ? [released, LANDED] : [ROW]), true);
    if (changed) fireEvent.change(screen.getByLabelText('Minimum end date'), { target: { value: '2026-12-20' } });
    recordReleaseOnRow();
    const lines = ['The connection dropped, and the screen checked again: the release date saved.', ...(changed ? [SAVED_NOT_CHANGE] : []), LISTED_WITHOUT];
    expect(await screen.findByText(lines.join(' '))).toBeTruthy();
    expect(screen.queryAllByText(/Not saved/)).toHaveLength(changed ? 1 : 0);
    expect(screen.queryByLabelText('Start date')).toBeNull();
  });

  test('a release that did not save, read with the entry: each line names its own write, and the stamp stays', async () => {
    await keptWithRowShown(() => 'drop');
    recordReleaseOnRow();
    expect(await screen.findByText(`The connection dropped, and the screen checked again: the release date did not save. Try again. ${SAVED_LINE}`)).toBeTruthy();
    expect(screen.queryAllByText(/Not saved/).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Start date')).toBeNull();
  });

  test("the record's own re-read finds an earlier Save of the entry, not this one: saved as that Save sent it, the change not saved", async () => {
    // Save 1 landed after its own re-read; Save 2 changed only Loss of consciousness and got no answer either.
    serve(() => 'drop', (n) => (n >= 2 ? [LANDED] : []));
    await start();
    fillAndSave();
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Loss of consciousness'), { target: { value: 'over_1_min' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
    expect(await screen.findByText(SAVED_NOT_CHANGE)).toBeTruthy();
    expect(screen.queryByText(SAVED_LINE)).toBeNull();
    expect(screen.queryByLabelText('Start date')).toBeNull();
  });

  test('a new row that shares only the dates and source is not this Save: not known, and the form stays', async () => {
    // Recorded meanwhile by someone else: the same days and source, another loss-of-consciousness answer.
    const OTHER = { ...LANDED, restriction_id: 'f1d5c1aa-0000-4000-8000-0000000000cc', loss_of_consciousness: 'over_1_min' };
    serve(() => 'drop', (n) => (n >= 1 ? [OTHER] : []));
    await start();
    fillAndSave();
    expect(await screen.findByText(/It is not known whether the restriction record saved, and the screen could not check\./)).toBeTruthy();
    expect(screen.queryByText(SAVED_LINE)).toBeNull();
    expect(screen.getByLabelText('Start date')).toBeTruthy();
  });

  test('while a Save and its re-read are out, Save and the form are locked: an earlier re-read cannot answer for a later Save', async () => {
    let letGo = () => {};
    const held = new Promise<void>((resolve) => { letGo = resolve; });
    let posts = 0;
    calls = [];
    global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (init?.method === 'POST') {
        posts += 1;
        throw new TypeError('Failed to fetch');
      }
      if (posts > 0) await held;
      return { ok: true, status: 200, json: async () => ({ ok: true, restrictions: [] }) } as Response;
    }) as unknown as typeof fetch;
    await start();
    fillAndSave();
    await waitFor(() => expect(calls.filter((c) => c.init?.method === 'GET').length).toBe(2));
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('Minimum end date') as HTMLInputElement).disabled).toBe(true);
    letGo();
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save restriction' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByLabelText('Minimum end date') as HTMLInputElement).disabled).toBe(false);
  });

  test('a restriction already on file with the same fields is not taken for the entry: the form stays and the next Save sends the same key', async () => {
    const ON_FILE = { ...LANDED, restriction_id: '0b6b6c4e-6f43-4b8e-9b51-3c2f6d1e9a11' };
    const sent = await keptWithRowShown((n) => (n === 1 ? 'drop' : { status: 200, body: { ok: true } }), () => [ON_FILE]);
    recordReleaseOnRow();
    await waitFor(() => expect(sent).toHaveLength(2));
    await waitFor(() => expect(calls.filter((c) => c.init?.method === 'GET').length).toBe(3));
    expect(screen.getByLabelText('Start date')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2].request_key).toBe(sent[0].request_key);
  });
});

describe('a save that gets no answer reads again before it invites a retry (SAVEFAIL-2 P2)', () => {
  // As the server stores what the form below sends: every field the same (P3 matches on all six).
  const NEW_ROW = { ...ROW, restriction_id: 'f1d5c1aa-0000-4000-8000-0000000000aa', source: 'ringside_affidavit', loss_of_consciousness: 'unknown', note: '', linked_incident_id: null, start_date: '2026-11-10', minimum_end_date: '2026-12-10' };

  async function fillAndSave(readsAfter: 'same' | 'saved' | 'fails') {
    createPersistentRoleSession('coach');
    let posted = false;
    global.fetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted = true;
        throw new TypeError('Failed to fetch');
      }
      if (posted && readsAfter === 'fails') throw new TypeError('Failed to fetch');
      return { ok: true, status: 200, json: async () => ({ ok: true, restrictions: posted && readsAfter === 'saved' ? [NEW_ROW] : [] }) } as Response;
    }) as unknown as typeof fetch;
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    await openFor('No medical restriction on file for this athlete.');
    fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'ringside_affidavit' } });
    fireEvent.change(screen.getByLabelText('Loss of consciousness'), { target: { value: 'unknown' } });
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-10' } });
    fireEvent.change(screen.getByLabelText('Minimum end date'), { target: { value: '2026-12-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
  }

  test('the re-read finds nothing new: it did not save, try again, and the form stays', async () => {
    await fillAndSave('same');
    expect(await screen.findByText(/the restriction record did not save\. Try again\./)).toBeTruthy();
    expect(screen.queryByText(/Nothing was saved/)).toBeNull();
    expect((screen.getByLabelText('Start date') as HTMLInputElement).value).toBe('2026-11-10');
  });

  test('the re-read finds the record: it saved', async () => {
    await fillAndSave('saved');
    expect(await screen.findByText(/the restriction record saved\./)).toBeTruthy();
    expect(screen.queryByLabelText('Start date')).toBeNull();
  });

  test('the re-read fails too: could not check, look before entering it again, and the form stays', async () => {
    await fillAndSave('fails');
    expect(await screen.findByText(/It is not known whether the restriction record saved, and the screen could not check\. Look at the list before you enter it again\./)).toBeTruthy();
    expect((screen.getByLabelText('Start date') as HTMLInputElement).value).toBe('2026-11-10');
  });
});

/* 31B-F7: only the newest read paints, and a failed read after a save is "Not
   read" -- never an older list standing as if current. */
describe('only the newest read of the list paints (31B-F7)', () => {
  const NEW_ROW = { ...ROW, restriction_id: 'f1d5c1aa-0000-4000-8000-0000000000bb', source: 'ringside_affidavit', loss_of_consciousness: 'unknown', note: '', linked_incident_id: null, start_date: '2026-11-10', minimum_end_date: '2026-12-10', state: 'in_force' };

  function fillRecord() {
    fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'ringside_affidavit' } });
    fireEvent.change(screen.getByLabelText('Loss of consciousness'), { target: { value: 'unknown' } });
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-10' } });
    fireEvent.change(screen.getByLabelText('Minimum end date'), { target: { value: '2026-12-10' } });
  }
  const listOf = (restrictions: unknown[]) => ({ ok: true, status: 200, json: async () => ({ ok: true, restrictions }) }) as Response;

  test('a background read begun before a save, landing after the save\'s own re-read, does not paint the older list over it', async () => {
    createPersistentRoleSession('coach');
    let gets = 0;
    let posted = false;
    let landOld: () => void = () => {};
    global.fetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted = true;
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
      }
      const call = gets++;
      if (call === 0) return listOf([]);
      // The background read: held until after the save, then answers with the list from before it.
      if (call === 1) return new Promise<Response>((resolve) => { landOld = () => resolve(listOf([])); });
      return listOf(posted ? [NEW_ROW] : []);
    }) as unknown as typeof fetch;
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    await openFor('No medical restriction on file for this athlete.');
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    fillRecord();
    fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
    await screen.findByText('In force', { selector: 'span' });
    await act(async () => {
      landOld();
    });
    await act(async () => {});
    expect(screen.getByText('In force', { selector: 'span' })).toBeTruthy();
    expect(screen.queryByText('No medical restriction on file for this athlete.')).toBeNull();
  });

  test('a background read that fails after a newer read began does not cover the newer list with an old error', async () => {
    createPersistentRoleSession('coach');
    let gets = 0;
    let failOld: () => void = () => {};
    global.fetch = jest.fn(async () => {
      const call = gets++;
      if (call === 0) return listOf([]);
      if (call === 1) return new Promise<Response>((_resolve, reject) => { failOld = () => reject(new TypeError('Failed to fetch')); });
      return listOf([NEW_ROW]);
    }) as unknown as typeof fetch;
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    await openFor('No medical restriction on file for this athlete.');
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await screen.findByText('In force', { selector: 'span' });
    await act(async () => {
      failOld();
    });
    await act(async () => {});
    expect(screen.getByText('In force', { selector: 'span' })).toBeTruthy();
    expect(screen.queryByTestId('medical-restrictions-stale')).toBeNull();
    expect(screen.queryByText('Not read')).toBeNull();
  });

  test('a save that succeeded and whose own re-read fails says "Not read", never the older list as if current (OVERWATCH GO condition 1)', async () => {
    createPersistentRoleSession('coach');
    let posted = false;
    global.fetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted = true;
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as Response;
      }
      if (posted) return { ok: false, status: 500, json: async () => ({ error: 'boom' }) } as Response;
      return listOf([]);
    }) as unknown as typeof fetch;
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    await openFor('No medical restriction on file for this athlete.');
    fillRecord();
    fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
    await screen.findByText('Not read');
    expect(screen.queryByText('No medical restriction on file for this athlete.')).toBeNull();
    expect(screen.queryByTestId('medical-restrictions-stale')).toBeNull();
  });

  test('an empty list kept after a failed background re-read is never said as "none on file" now', async () => {
    createPersistentRoleSession('coach');
    let gets = 0;
    global.fetch = jest.fn(async () => {
      if (gets++ === 0) return listOf([]);
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    await openFor('No medical restriction on file for this athlete.');
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await screen.findByTestId('medical-restrictions-stale');
    expect(screen.getByText('No medical restriction was on file when the list was last read.')).toBeTruthy();
    expect(screen.queryByText('No medical restriction on file for this athlete.')).toBeNull();
  });

  test('a background read that overtakes a first read still out, and fails, says "Not read", not "Reading" forever', async () => {
    createPersistentRoleSession('coach');
    let gets = 0;
    global.fetch = jest.fn(async () => {
      if (gets++ === 0) return new Promise<Response>(() => {});
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    expect(screen.getByText('Reading medical restrictions...')).toBeTruthy();
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await screen.findByText('Not read');
    expect(screen.queryByTestId('medical-restrictions-stale')).toBeNull();
    expect(screen.queryByText(/No medical restriction/)).toBeNull();
  });

  test.each([401, 403, 404])('a background re-read refused with %s clears the list: the viewer may no longer read it', async (status) => {
    createPersistentRoleSession('coach');
    let gets = 0;
    global.fetch = jest.fn(async () => {
      if (gets++ === 0) return listOf([NEW_ROW]);
      return { ok: false, status, json: async () => ({}) } as Response;
    }) as unknown as typeof fetch;
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    await screen.findByText('In force', { selector: 'span' });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    await screen.findByText('Not read');
    expect(screen.queryByText('In force', { selector: 'span' })).toBeNull();
    expect(screen.queryByTestId('medical-restrictions-stale')).toBeNull();
  });

  test('a first read that fails says "Not read", never "No medical restriction on file", and no last-read line', async () => {
    createPersistentRoleSession('coach');
    global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    await screen.findByText('Not read');
    expect(screen.queryByText('No medical restriction on file for this athlete.')).toBeNull();
    expect(screen.queryByTestId('medical-restrictions-stale')).toBeNull();
  });
});

/*
 * OW25-36 A: "'Choose…', Save asks for both (Recommended)". Nothing is
 * pre-picked, so a skipped field can never save as an answer nobody gave.
 */
async function openRecordForm() {
  createPersistentRoleSession('coach');
  respondWith([]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  await openFor('No medical restriction on file for this athlete.');
  fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
}

function selected(label: string): HTMLOptionElement {
  const select = screen.getByLabelText(label) as HTMLSelectElement;
  return select.options[select.selectedIndex];
}

test('Source and Loss of consciousness start at "Choose…" with nothing picked', async () => {
  await openRecordForm();
  for (const label of ['Source', 'Loss of consciousness']) {
    expect(selected(label).value).toBe('');
    expect(selected(label).textContent).toBe('Choose…');
    expect((screen.getByLabelText(label) as HTMLSelectElement).required).toBe(true);
  }
});

test.each([
  ['no Source', { 'Loss of consciousness': 'none' }],
  ['no Loss of consciousness answer', { Source: 'ringside_affidavit' }],
  ['neither', {}],
])('Save with %s is refused on screen and sends nothing', async (_label, chosen: Record<string, string>) => {
  await openRecordForm();
  for (const [label, value] of Object.entries(chosen)) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-10' } });
  fireEvent.change(screen.getByLabelText('Minimum end date'), { target: { value: '2026-12-10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
  expect(await screen.findByText('Choose a Source and a Loss of consciousness answer; Save needs both.')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('Not saved');
  expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
});

/*
 * THE ISSUER, NAMED (lane BB2-FU, PR FU-4; plan PR #2379, GO'd there). The
 * Source choice names who issued the restriction, from the one list the bout
 * records panel also reads. No source line is on the screen (the GO), and
 * nothing is chosen for the coach.
 */
describe('the Source words name the issuer (FU-4)', () => {
  const USAB = 'USA Boxing (unsanctioned event, 30-day medical suspension)';

  test('the choice offers the four sources in their words, "Choose…" first and still chosen', async () => {
    await openRecordForm();
    const options = [...(screen.getByLabelText('Source') as HTMLSelectElement).options].map((o) => [o.value, o.textContent]);
    expect(options).toEqual([
      ['', 'Choose…'],
      ['ringside_affidavit', 'Ringside physician (Restriction Affidavit)'],
      ['training_knockout_or_concussion', 'Training knockout or concussion'],
      ['usab_unsanctioned_event', USAB],
      ['other', 'Other'],
    ]);
    expect(selected('Source').value).toBe('');
  });

  /** No citation, no medical-stop mark, no new alert, and the kiosk size on every control. */
  function expectNothingAdded() {
    expect(document.body.textContent).not.toMatch(/sanction manual|rule ?book|page \d|p\.\s?\d/i);
    expect(document.body.innerHTML).not.toMatch(/--locked|✕/);
    expect(screen.queryByRole('alert')).toBeNull();
    const controls = document.querySelectorAll('input, select, textarea');
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) expect(control.className).toContain('input--kiosk');
  }

  test.each(['', 'usab_unsanctioned_event'])('with Source at "%s", the form gains no source line, warning or mark, and keeps the kiosk size', async (source) => {
    await openRecordForm();
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: source } });
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-10' } });
    expectNothingAdded();
  });

  test('choosing the USA Boxing suspension sends its key, and no end date is filled in for it', async () => {
    await openRecordForm();
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'usab_unsanctioned_event' } });
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-10' } });
    // Nothing is worked out from the 30 days, before or after the start date is typed.
    expect((screen.getByLabelText('Minimum end date') as HTMLInputElement).value).toBe('');
    fireEvent.change(screen.getByLabelText('Loss of consciousness'), { target: { value: 'none' } });
    fireEvent.change(screen.getByLabelText('Minimum end date'), { target: { value: '2026-11-24' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
    await waitFor(() => expect(calls.some((c) => c.init?.method === 'POST')).toBe(true));
    const sent = calls.find((c) => c.init?.method === 'POST');
    expect(JSON.parse(String(sent?.init?.body))).toMatchObject({
      action: 'record', source: 'usab_unsanctioned_event', start_date: '2026-11-10', minimum_end_date: '2026-11-24',
    });
  });

  test.each([
    ['usab_unsanctioned_event', USAB],
    ['ringside_affidavit', 'Ringside physician (Restriction Affidavit)'],
  ])('a record from %s reads its words, never its key', async (source, words) => {
    createPersistentRoleSession('coach');
    respondWith([{ ...ROW, source }]);
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    await openFor('In force — release needed');
    expect(screen.getByText(`Source: ${words}. Loss of consciousness: Over 1 minute.`)).toBeTruthy();
    expect(document.body.textContent).not.toContain(source);
  });

  test("a database that does not take the new source yet: the server's 400 reads as its words, and the form stays", async () => {
    createPersistentRoleSession('coach');
    calls = [];
    global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (init?.method === 'POST') {
        return { ok: false, status: 400, json: async () => ({ error: 'Unsupported source: this source cannot be recorded yet' }) } as Response;
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, restrictions: [] }) } as Response;
    }) as unknown as typeof fetch;
    render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
    await openFor('No medical restriction on file for this athlete.');
    fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'usab_unsanctioned_event' } });
    fireEvent.change(screen.getByLabelText('Loss of consciousness'), { target: { value: 'none' } });
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-10' } });
    fireEvent.change(screen.getByLabelText('Minimum end date'), { target: { value: '2026-12-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Not saved');
    expect(alert.textContent).toContain('Unsupported source: this source cannot be recorded yet');
    expect((screen.getByLabelText('Source') as HTMLSelectElement).value).toBe('usab_unsanctioned_event');
  });
});

test('after a save the next record starts at "Choose…" again', async () => {
  await openRecordForm();
  fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'other' } });
  fireEvent.change(screen.getByLabelText('Loss of consciousness'), { target: { value: 'under_1_min' } });
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-10' } });
  fireEvent.change(screen.getByLabelText('Minimum end date'), { target: { value: '2026-12-10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Record a restriction' }));
  expect(selected('Source').value).toBe('');
  expect(selected('Loss of consciousness').value).toBe('');
});

test('Cancel, then reopening, starts at "Choose…" again', async () => {
  await openRecordForm();
  fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'other' } });
  fireEvent.change(screen.getByLabelText('Loss of consciousness'), { target: { value: 'none' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
  expect(selected('Source').value).toBe('');
  expect(selected('Loss of consciousness').value).toBe('');
});

test("one member's choices never carry into another member's form", async () => {
  createPersistentRoleSession('coach');
  respondWith([]);
  render(<MedicalRestrictionsPanel athletes={[...ATHLETES, { athlete_id: 'ath-2', full_name: 'Second Member' }]} />);
  await openFor('No medical restriction on file for this athlete.');
  fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
  fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'other' } });
  fireEvent.change(screen.getByLabelText('Loss of consciousness'), { target: { value: 'none' } });
  fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-2' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Record a restriction' }));
  expect(selected('Source').value).toBe('');
  expect(selected('Loss of consciousness').value).toBe('');
});

/*
 * P2: a row the server sent that this screen cannot show is counted, never
 * dropped, so the screen never says "none on file" while one exists.
 */
test('a row that cannot be shown is counted, and "none on file" is not said', async () => {
  createPersistentRoleSession('coach');
  respondWith([{ restriction_id: 'x', state: 'not_a_state' }]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  await openFor('1 record could not be shown.');
  expect(screen.queryByText('No medical restriction on file for this athlete.')).toBeNull();
});

test('shown rows and a count of the rest appear together', async () => {
  createPersistentRoleSession('coach');
  respondWith([ROW, { restriction_id: 'x' }, null]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  await openFor('In force — release needed');
  const count = screen.getByTestId('medical-restrictions-hidden');
  expect(count.textContent).toBe('2 records could not be shown.');
  expect(screen.queryByText('No medical restriction on file for this athlete.')).toBeNull();
  // Read before the list, never below it where a long list would push it out of view.
  const list = screen.getByRole('list', { name: 'Medical restrictions on file' });
  expect(count.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test('"none on file" still shows when the server sent none', async () => {
  createPersistentRoleSession('coach');
  respondWith([]);
  render(<MedicalRestrictionsPanel athletes={ATHLETES} />);
  await openFor('No medical restriction on file for this athlete.');
  expect(screen.queryByTestId('medical-restrictions-hidden')).toBeNull();
});

// Lane AS-5: on Athlete Safety the page has already chosen the athlete, so the
// panel shows that one and offers no member picker of its own.
describe('given the athlete the page chose', () => {
  test('it reads that athlete once and offers no Athlete picker', async () => {
    respondWith([ROW]);
    render(<MedicalRestrictionsPanel athleteId="ath-1" />);
    await screen.findByText('In force — release needed');
    expect(screen.queryByLabelText('Athlete')).toBeNull();
    const reads = calls.filter((c) => !c.init?.method || c.init.method === 'GET');
    expect(reads.map((c) => c.url)).toEqual([expect.stringContaining('/api/pilot/coach/medical-restrictions?athlete_id=ath-1')]);
  });

  test('a read that fails says so, never "No medical restriction on file"', async () => {
    calls = [];
    global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }) as Response) as unknown as typeof fetch;
    render(<MedicalRestrictionsPanel athleteId="ath-1" />);
    await screen.findByRole('alert');
    expect(screen.queryByText('No medical restriction on file for this athlete.')).toBeNull();
  });
});

// Review follow-up (lane AS-5): the athlete read and the athlete written for
// are always the one the page gives, and the page is told while a write is out.
describe('given the athlete by the page, as it changes', () => {
  test('a new athlete closes a half-written form, is read, and is the one a save is for', async () => {
    createPersistentRoleSession('coach');
    respondWith([]);
    const { rerender } = render(<MedicalRestrictionsPanel athleteId="ath-1" />);
    await screen.findByText('No medical restriction on file for this athlete.');
    fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
    expect(screen.getByRole('button', { name: 'Save restriction' })).toBeTruthy();

    rerender(<MedicalRestrictionsPanel athleteId="ath-2" />);
    expect(screen.queryByRole('button', { name: 'Save restriction' })).toBeNull();
    await waitFor(() => expect(calls.at(-1)?.url).toContain('athlete_id=ath-2'));

    await screen.findByText('No medical restriction on file for this athlete.');
    fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'other' } });
    fireEvent.change(screen.getByLabelText('Loss of consciousness'), { target: { value: 'none' } });
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-10' } });
    fireEvent.change(screen.getByLabelText('Minimum end date'), { target: { value: '2026-12-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
    await waitFor(() => expect(calls.some((c) => c.init?.method === 'POST')).toBe(true));
    const posted = JSON.parse(String(calls.find((c) => c.init?.method === 'POST')!.init!.body));
    expect(posted.athlete_id).toBe('ath-2');
  });

  test('the page is told a write is out, and told again when it ends', async () => {
    createPersistentRoleSession('coach');
    respondWith([]);
    const onBusy = jest.fn();
    render(<MedicalRestrictionsPanel athleteId="ath-1" onBusy={onBusy} />);
    await screen.findByText('No medical restriction on file for this athlete.');
    fireEvent.click(screen.getByRole('button', { name: 'Record a restriction' }));
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'other' } });
    fireEvent.change(screen.getByLabelText('Loss of consciousness'), { target: { value: 'none' } });
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-10' } });
    fireEvent.change(screen.getByLabelText('Minimum end date'), { target: { value: '2026-12-10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save restriction' }));
    await waitFor(() => expect(onBusy).toHaveBeenCalledWith(true));
    await waitFor(() => expect(onBusy.mock.calls.at(-1)).toEqual([false]));
  });
});
