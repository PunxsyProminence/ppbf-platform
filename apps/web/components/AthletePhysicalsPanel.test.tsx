/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';

import AthletePhysicalsPanel from './AthletePhysicalsPanel';
import { clearRoleSession, createPersistentRoleSession } from '@/components/roleSession';
import { OUTCOMES_BY_KIND as SERVER_OUTCOMES, physicalReading } from '@/src/server/pilot/athletePhysicals';

jest.mock('@/src/server/pilot/db', () => ({}));

/*
 * The staff panel for a member's physicals (P12, BB2-11). The route decides
 * every rule (athletePhysicals.pg.test.ts, athletePhysicalsStore.pg.test.ts);
 * its tables and words alone are pinned in athletePhysicalsWords.test.ts. This
 * asserts what the SURFACE promises: the reading per kind in words (no
 * record is "No physical on file", never "not cleared"; a commission physical
 * is never cleared); a history row gives its state before "Outcome as
 * printed", so none reads as a clearance; the form offers what each form
 * allows; rescind only on a live current clearance; void for a gym admin only;
 * outcomes in place, one write at a time across the page; a failed read is
 * never "none".
 */

const TODAY = '2026-12-02';
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const P3 = '33333333-3333-4333-8333-333333333333';
const P4 = '44444444-4444-4444-8444-444444444444';
const P5 = '55555555-5555-4555-8555-555555555555';

function physical(overrides: Record<string, unknown> = {}) {
  return {
    physical_id: P1, athlete_id: 'ath-1', form_kind: 'usab_athlete', exam_date: '2026-03-10', signer_credential: 'NP',
    outcome: 'cleared_without_restriction', eye_exam_on: null, ekg_result: null, ekg_on: null, note: '', rescinded_on: null,
    rescinded_by_account_id: null, rescinded_at: null, recorded_by_account_id: 'acct-1', recorded_by_role: 'coach',
    recorded_at: '2026-03-10T15:00:00.000000Z', voided_at: null, voided_by_account_id: null, voided_by_role: null, void_reason: null,
    expires_on: '2027-03-10', eye_exam_expires_on: null, ...overrides,
  };
}

let calls: Array<{ url: string; method: string; body?: Record<string, unknown> }>;
type Answer = { status: number; body?: unknown };
type Reply = Answer | 'throw' | 'hold' | 'defer';
let gets: Reply[];
let postReplies: Reply[];
// Replies a test answers later, in the order they were asked; json() calls counted.
let deferred: Array<(answer: Answer) => void>;
let jsonReads: number;
const respond = (r: Answer) => ({ ok: r.status < 300, status: r.status, json: async () => { jsonReads += 1; return r.body; } }) as Response;

/** The route's GET answer for these rows: its own reading of them on TODAY. */
const answer = (rows: ReturnType<typeof physical>[], today = TODAY) =>
  ({ status: 200, body: { ok: true, today, physicals: rows, reading: physicalReading(rows as never, today) } });

function serve(first: Reply, post: Reply[] = [], later: Reply[] = []) {
  calls = [];
  deferred = [];
  jsonReads = 0;
  gets = [first, ...later];
  postReplies = [...post];
  global.fetch = jest.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const next = (method === 'POST' ? postReplies.shift() : (gets.length > 1 ? gets.shift() : gets[0])) ?? { status: 201, body: { ok: true } };
    if (next === 'hold') return new Promise<Response>(() => {});
    if (next === 'throw') return Promise.reject(new TypeError('Failed to fetch'));
    if (next === 'defer') return new Promise<Response>((resolve) => { deferred.push((answer) => resolve(respond(answer))); });
    return Promise.resolve(respond(next));
  }) as unknown as typeof fetch;
}

let busy: boolean[];
type Props = Partial<ComponentProps<typeof AthletePhysicalsPanel>>;
async function show(first: Reply, post: Reply[] = [], later: Reply[] = [], props: Props = {}) {
  serve(first, post, later);
  busy = [];
  const onBusy = (b: boolean) => { busy.push(b); };
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<AthletePhysicalsPanel athleteId="ath-1" athleteName="Ada Boxer" onBusy={onBusy} {...props} />);
  });
  return { ...view, again: (next: Props) => view.rerender(<AthletePhysicalsPanel athleteId="ath-1" athleteName="Ada Boxer" onBusy={onBusy} {...next} />) };
}
const land = async (i: number, reply: Answer) => {
  await act(async () => { deferred[i](reply); });
};

const posts = () => calls.filter((c) => c.method === 'POST').map((c) => c.body);
const reads = () => calls.filter((c) => c.method === 'GET').length;
const reading = () => screen.getByTestId('physicals-reading').textContent ?? '';
const row = () => screen.getByTestId('physical');
const choose = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = async (name: string | RegExp, within_: HTMLElement = document.body) => {
  await act(async () => {
    fireEvent.click(within(within_).getByRole('button', { name }));
  });
};
const optionsOf = (label: string) => [...(screen.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.value);
const off = (element: HTMLElement) => element.matches(':disabled');
/** Two taps inside one act: the DOM has not redrawn between them, so only the panel's own guard stops the second. */
const tapTwice = async (button: HTMLElement) => {
  await act(async () => {
    fireEvent.click(button);
    expect(off(button)).toBe(false);
    fireEvent.click(button);
  });
};

afterEach(() => {
  cleanup();
  clearRoleSession();
  jest.restoreAllMocks();
});

describe('the reading, in words', () => {
  test('no record at all is one line, "No physical on file.", never "not cleared"; the 12-month reading is labelled', async () => {
    await show(answer([]));
    expect(calls[0].url).toContain('/api/pilot/coach/athlete-physicals?athlete_id=ath-1');
    expect(screen.getByRole('region', { name: 'Physicals: Ada Boxer' })).toBeTruthy();
    expect(reading()).toBe('No physical on file.');
    expect(screen.getByTestId('physicals').textContent).toContain(
      'A USA Boxing physical is current for 12 months from its exam date: the reading of the Medical Handbook’s “repeated annually according to the date” (3.1).');
    expect(screen.queryByText('No physical recorded for this member.')).toBeNull();
  });

  test('with rows, a line only for each kind that has them', async () => {
    await show(answer([physical()]));
    expect(reading()).toContain('USA Boxing athlete physical:');
    expect(reading()).not.toMatch(/Masters|Commission|No physical on file/);
  });

  test('a clearance reads current through the day before expiry; not cleared carries no expiry words', async () => {
    await show(answer([physical()]));
    expect(reading()).toContain('USA Boxing athlete physical: Cleared for all sports without restriction (physical dated Mar 10, 2026; current through Mar 9, 2027).');
    cleanup();
    await show(answer([physical({ outcome: 'not_cleared_until_evaluation' })]));
    expect(reading()).toBe('USA Boxing athlete physical: Not cleared until further evaluation (physical dated Mar 10, 2026).');
  });

  test('expired and rescinded', async () => {
    await show(answer([physical({ exam_date: '2025-10-01', expires_on: '2026-10-01' })]));
    expect(reading()).toContain('No current physical: the last one, dated Oct 1, 2025, was current through Sep 30, 2026.');
    cleanup();
    await show(answer([physical({ rescinded_on: '2026-11-20' })]));
    expect(reading()).toContain('USA Boxing athlete physical: Clearance rescinded on Nov 20, 2026');
    expect(reading()).not.toContain('Cleared for all sports');
  });

  test('Masters shows the eye exam with its expiry and the EKG', async () => {
    await show(answer([physical({ form_kind: 'usab_masters', signer_credential: 'MD', outcome: 'fit_to_box', eye_exam_on: '2022-01-15',
      eye_exam_expires_on: '2027-01-15', ekg_result: 'passed', ekg_on: '2025-06-01' })]));
    expect(reading()).toContain('USA Boxing Masters physical: Fit to box (physical dated Mar 10, 2026; current through Mar 9, 2027).');
    expect(reading()).toContain('Eye exam dated Jan 15, 2022; current through Jan 14, 2027. Exercise EKG: Passed on Jun 1, 2025.');
    expect(row().textContent).toContain('Exercise EKG: Passed on Jun 1, 2025.');
    cleanup();
    await show(answer([physical({ form_kind: 'usab_masters', signer_credential: 'MD', outcome: 'not_fit_to_box', eye_exam_on: '2020-01-15',
      eye_exam_expires_on: '2025-01-15' })]));
    expect(reading()).toContain('Eye exam dated Jan 15, 2020; expired: current through Jan 14, 2025. Exercise EKG: not recorded.');
  });

  test('a Masters reading with no eye exam date says "Eye exam: not recorded."', async () => {
    await show(answer([physical({ form_kind: 'usab_masters', signer_credential: 'MD', outcome: 'fit_to_box', ekg_result: 'passed', ekg_on: '2025-06-01' })]));
    expect(reading()).toContain('Eye exam: not recorded. Exercise EKG: Passed on Jun 1, 2025.');
  });

  test('a commission physical row says it has no outcome, and nothing says "no clearance"', async () => {
    await show(answer([physical({ form_kind: 'commission_annual', outcome: null })]));
    expect(row().textContent).toContain('No outcome: a commission physical records its date and signer.');
    expect(screen.getByTestId('physicals').textContent).not.toMatch(/no clearance/i);
  });

  test('the list keeps voided rows, marked entered in error with what was entered', async () => {
    await show(answer([physical({ voided_at: '2026-04-01T10:00:00.000000Z', void_reason: 'Wrong member' })]));
    expect(row().textContent).toContain('Entered in error: Wrong member. What was entered is kept below.');
    expect(row().textContent).toContain('USA Boxing athlete physical · dated Mar 10, 2026 · signed by NP');
    expect(reading()).toContain('USA Boxing athlete physical: No physical on file.');
  });

  test('no history row reads as a clearance: each gives its state, then the outcome as printed', async () => {
    createPersistentRoleSession('admin');
    await show(answer([
      physical({ physical_id: P1, exam_date: '2026-11-01', expires_on: '2027-11-01' }),
      physical({ physical_id: P2 }),
      physical({ physical_id: P4, exam_date: '2025-12-01', expires_on: '2026-12-01', rescinded_on: '2026-01-05' }),
      physical({ physical_id: P3, exam_date: '2025-10-01', expires_on: '2026-10-01' }),
      physical({ physical_id: P5, exam_date: '2025-06-01', expires_on: '2026-06-01', voided_at: '2025-06-02T10:00:00.000000Z', void_reason: 'Typo' }),
    ]));
    const rows = screen.getAllByTestId('physical').map((r) => r.textContent ?? '');
    const states = [
      'Current through Oct 31, 2027.',
      'Replaced by the physical dated Nov 1, 2026.',
      'Rescinded on Jan 5, 2026.',
      'Expired: current through Sep 30, 2026.',
      'Entered in error: Typo. What was entered is kept below.',
    ];
    rows.forEach((text, i) => {
      expect(text).toContain(states[i]);
      expect(text.indexOf(states[i])).toBeLessThan(text.indexOf('Outcome as printed: Cleared for all sports without restriction'));
      expect(text.replace('Outcome as printed: Cleared', '')).not.toContain('Cleared');
    });
    // Rescission only on the live current clearance; each row's controls are named for the form, date and signer.
    expect(screen.getAllByRole('button', { name: 'Record rescission' })).toHaveLength(1);
    expect(within(screen.getByRole('group', { name: 'USA Boxing athlete physical dated Nov 1, 2026, signed by NP' }))
      .getByRole('button', { name: 'Record rescission' })).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'USA Boxing athlete physical dated Mar 10, 2026, signed by NP' }))
      .queryByRole('button', { name: 'Record rescission' })).toBeNull();
  });
});

describe('reading failures', () => {
  test.each([
    ['a 500', { status: 500, body: {} }],
    ['no reading', { status: 200, body: { ok: true, today: TODAY, physicals: [] } }],
    ['a broken reading', { status: 200, body: { ok: true, today: TODAY, physicals: [], reading: { usab_athlete: { status: 'cleared' } } } }],
    ['no reply', 'throw'],
  ] as const)('%s is "could not be read", never "No physical on file"', async (_why, reply) => {
    await show(reply, [], [answer([])]);
    expect(screen.getByRole('alert').textContent).toBe('The physicals could not be read. This does not mean there are none.');
    expect(screen.queryByText(/No physical on file/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record a physical' })).toBeNull();
    await click('Try again');
    expect(reading()).toContain('No physical on file');
  });

  test('a row it cannot draw is counted', async () => {
    const rows = [physical(), { physical_id: P2 }];
    await show({ status: 200, body: { ok: true, today: TODAY, physicals: rows, reading: physicalReading([physical()] as never, TODAY) } });
    expect(screen.getByTestId('physicals-hidden').textContent).toBe('1 physical could not be shown, so this list is not complete.');
  });

  test('a refusal says who sees it', async () => {
    await show({ status: 403, body: { error: 'Forbidden' } });
    expect(screen.getByRole('alert').textContent).toContain('You don’t have access to this member’s physicals.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a read that finishes after the panel is gone is dropped unread', async () => {
    const { unmount } = await show('defer');
    unmount();
    await land(0, answer([physical()]));
    expect(jsonReads).toBe(0);
  });

  test('an older read landing after a newer one is dropped', async () => {
    await show({ status: 500, body: {} }, [], ['defer', answer([physical({ signer_credential: 'PA' })])]);
    await click('Try again');
    await click('Try again');
    expect(row().textContent).toContain('signed by PA');
    await land(0, answer([physical({ signer_credential: 'DO' })]));
    expect(row().textContent).toContain('signed by PA');
  });
});

describe('recording', () => {
  const open = () => click('Record a physical');

  test('each form offers only its signers and outcomes; Masters-only fields only on Masters; the NP/PA note on the athlete form', async () => {
    await show(answer([]));
    await open();
    expect(optionsOf('Signed by')).toEqual(['']);
    expect((screen.getByLabelText('Signed by') as HTMLSelectElement).options[0].textContent).toBe('Choose the form first');
    choose('Form', 'usab_athlete');
    expect(optionsOf('Signed by')).toEqual(['', 'MD', 'DO', 'NP', 'PA']);
    expect((screen.getByLabelText('Signed by') as HTMLSelectElement).options[0].textContent).toBe('Choose who signed');
    expect(optionsOf('Outcome, as the form prints it')).toEqual(['', ...SERVER_OUTCOMES.usab_athlete]);
    expect(screen.getByText(/accepts an MD, DO, NP or PA\. The Medical Handbook \(rev\. 15 May 2026, 1\.6\) names an MD or DO\./)).toBeTruthy();
    expect(screen.queryByLabelText('Eye exam date (every 5 years)')).toBeNull();
    choose('Signed by', 'NP');
    choose('Form', 'usab_masters');
    expect(optionsOf('Signed by')).toEqual(['', 'MD', 'DO']);
    expect((screen.getByLabelText('Signed by') as HTMLSelectElement).value).toBe('');
    expect(optionsOf('Outcome, as the form prints it')).toEqual(['', 'fit_to_box', 'not_fit_to_box']);
    expect(screen.queryByText(/accepts an MD, DO, NP or PA/)).toBeNull();
    expect(screen.getByLabelText('Eye exam date (every 5 years)')).toBeTruthy();
    expect(optionsOf('Exercise EKG result')).toEqual(['', 'passed', 'failed']);
    choose('Form', 'commission_annual');
    expect(optionsOf('Signed by')).toEqual(['', 'MD', 'DO', 'NP', 'PA']);
    expect(screen.queryByLabelText('Outcome, as the form prints it')).toBeNull();
    expect(screen.queryByLabelText('Exercise EKG result')).toBeNull();
  });

  test('a Masters physical sends what was entered', async () => {
    await show(answer([]), [{ status: 201, body: { ok: true } }]);
    await open();
    choose('Form', 'usab_masters');
    choose('Exam date', '2026-11-30');
    choose('Signed by', 'DO');
    choose('Outcome, as the form prints it', 'fit_to_box');
    choose('Eye exam date (every 5 years)', '2024-05-01');
    choose('Exercise EKG result', 'passed');
    choose('Exercise EKG date', '2025-05-01');
    choose('Note', '  Seen at the clinic.  ');
    await click('Save physical');
    expect(posts()).toEqual([{
      action: 'record', athlete_id: 'ath-1', form_kind: 'usab_masters', exam_date: '2026-11-30', signer_credential: 'DO',
      outcome: 'fit_to_box', eye_exam_on: '2024-05-01', ekg_result: 'passed', ekg_on: '2025-05-01', note: 'Seen at the clinic.',
    }]);
    expect(screen.getByRole('status').textContent).toBe('Physical saved.');
    expect(screen.queryByLabelText('Form')).toBeNull();
    expect(reads()).toBe(2);
    expect(document.activeElement).toBe(screen.getByRole('status').parentElement);
    expect(document.activeElement?.textContent).toContain('Physical saved.');
  });

  test('every status region is always there; only the words change', async () => {
    await show(answer([physical()]), [{ status: 201, body: { ok: true } }]);
    const regions = screen.getAllByRole('status');
    expect(regions).toHaveLength(2);
    expect(regions.map((r) => r.textContent)).toEqual(['', '']);
    await open();
    choose('Form', 'commission_annual');
    choose('Exam date', '2026-11-30');
    choose('Signed by', 'MD');
    await click('Save physical');
    expect(screen.getAllByRole('status').map((r, i) => r === regions[i])).toEqual([true, true]);
    expect(regions.map((r) => r.textContent)).toEqual(['', 'Physical saved.']);
  });

  test('a commission physical sends no outcome and no Masters fields; leaving Masters clears them', async () => {
    await show(answer([]), [{ status: 201, body: { ok: true } }]);
    await open();
    choose('Form', 'usab_masters');
    choose('Eye exam date (every 5 years)', '2024-05-01');
    choose('Form', 'commission_annual');
    choose('Exam date', '2026-11-30');
    choose('Signed by', 'PA');
    await click('Save physical');
    expect(posts()).toEqual([{
      action: 'record', athlete_id: 'ath-1', form_kind: 'commission_annual', exam_date: '2026-11-30', signer_credential: 'PA',
      outcome: null, eye_exam_on: null, ekg_result: null, ekg_on: null, note: '',
    }]);
  });

  test('what Save needs, the EKG with its date, and no date after today: said, nothing sent', async () => {
    await show(answer([]));
    await open();
    choose('Form', 'usab_athlete');
    choose('Exam date', '2026-11-30');
    choose('Signed by', 'MD');
    await click('Save physical');
    expect(screen.getByRole('alert').textContent).toContain('Choose the form, the exam date and who signed, and the outcome as printed; Save needs all four.');
    choose('Outcome, as the form prints it', 'not_cleared');
    choose('Exam date', '2026-12-03');
    await click('Save physical');
    expect(screen.getByRole('alert').textContent).toContain('A date cannot be after today.');
    choose('Form', 'usab_masters');
    choose('Exam date', '2026-12-01');
    choose('Signed by', 'MD');
    choose('Outcome, as the form prints it', 'fit_to_box');
    choose('Exercise EKG result', 'failed');
    await click('Save physical');
    expect(screen.getByRole('alert').textContent).toContain('Enter the EKG result with its date.');
    expect(posts()).toEqual([]);
  });

  test('a refusal keeps the form and says it in words; a 5xx is not known and closes it', async () => {
    await show(answer([]), [{ status: 400, body: { error: 'Missing outcome: the athlete form prints cleared_without_restriction' } }, { status: 500, body: {} }]);
    await open();
    choose('Form', 'commission_annual');
    choose('Exam date', '2026-11-30');
    choose('Signed by', 'MD');
    await click('Save physical');
    expect(screen.getByRole('alert').textContent).toContain('Not saved');
    expect(screen.getByLabelText('Form')).toBeTruthy();
    await click('Save physical');
    expect(screen.getByRole('alert').textContent).toContain('Not known if saved');
    expect(screen.getByRole('alert').textContent).toContain('may or may not have saved. The list was read again: check it before trying again.');
    expect(screen.queryByLabelText('Form')).toBeNull();
    expect(reads()).toBe(3);
  });

  test('not known, and the list could not be read again: said so, never "read again"', async () => {
    await show(answer([]), [{ status: 500, body: {} }], [{ status: 500, body: {} }]);
    await open();
    choose('Form', 'commission_annual');
    choose('Exam date', '2026-11-30');
    choose('Signed by', 'MD');
    await click('Save physical');
    const alerts = screen.getAllByRole('alert').map((a) => a.textContent).join(' ');
    expect(alerts).toContain('may or may not have saved. The list could not be read again: use Try again at the top and check it before trying again.');
    expect(alerts).not.toContain('The list was read again');
  });

  test('one write at a time, and the page is told while it is out', async () => {
    await show(answer([]), ['hold']);
    await open();
    choose('Form', 'commission_annual');
    choose('Exam date', '2026-11-30');
    choose('Signed by', 'MD');
    await click('Save physical');
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy();
    expect(busy).toEqual([false, true]);
    expect(posts()).toHaveLength(1);
  });

  test('two taps in one frame send one record', async () => {
    await show(answer([]), ['hold']);
    await open();
    choose('Form', 'commission_annual');
    choose('Exam date', '2026-11-30');
    choose('Signed by', 'MD');
    await tapTwice(screen.getByRole('button', { name: 'Save physical' }));
    expect(posts()).toHaveLength(1);
  });

  test('a signer the new form does not allow is dropped, never sent; one it allows is kept', async () => {
    await show(answer([]), [{ status: 201, body: { ok: true } }, { status: 201, body: { ok: true } }]);
    await open();
    choose('Form', 'usab_athlete');
    choose('Signed by', 'NP');
    choose('Form', 'usab_masters');
    choose('Exam date', '2026-11-30');
    choose('Outcome, as the form prints it', 'fit_to_box');
    await click('Save physical');
    expect(posts()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('Choose the form, the exam date and who signed, and the outcome as printed; Save needs all four.');
    choose('Signed by', 'MD');
    await click('Save physical');
    expect(posts()[0]).toMatchObject({ form_kind: 'usab_masters', signer_credential: 'MD' });
    await open();
    choose('Form', 'usab_athlete');
    choose('Signed by', 'NP');
    choose('Form', 'commission_annual');
    choose('Exam date', '2026-11-30');
    await click('Save physical');
    expect(posts()[1]).toMatchObject({ form_kind: 'commission_annual', signer_credential: 'NP' });
  });

  test('Try again is off while a write is out', async () => {
    await show(answer([]), [{ status: 400, body: { error: 'Missing outcome' } }, 'hold'], [{ status: 500, body: {} }]);
    await open();
    choose('Form', 'commission_annual');
    choose('Exam date', '2026-11-30');
    choose('Signed by', 'MD');
    await click('Save physical');
    const again = screen.getByRole('button', { name: 'Try again' });
    expect(off(again)).toBe(false);
    await click('Save physical');
    expect(off(again)).toBe(true);
  });

  test('a panel gone with a write out leaves the page not busy', async () => {
    const { unmount } = await show(answer([]), ['hold']);
    await open();
    choose('Form', 'commission_annual');
    choose('Exam date', '2026-11-30');
    choose('Signed by', 'MD');
    await click('Save physical');
    expect(busy[busy.length - 1]).toBe(true);
    unmount();
    expect(busy[busy.length - 1]).toBe(false);
  });

  test('a refusal does not move focus', async () => {
    await show(answer([]), [{ status: 400, body: { error: 'Missing outcome' } }]);
    await open();
    choose('Form', 'commission_annual');
    choose('Exam date', '2026-11-30');
    choose('Signed by', 'MD');
    const save = screen.getByRole('button', { name: 'Save physical' });
    save.focus();
    await click('Save physical');
    expect(screen.getByRole('alert').textContent).toContain('Not saved');
    expect(document.activeElement).toBe(save);
  });

  test('while locked, a click that reaches Save physical through the disabled form sends nothing', async () => {
    const view = await show(answer([]), [{ status: 201, body: { ok: true } }]);
    await open();
    choose('Form', 'commission_annual');
    choose('Exam date', '2026-11-30');
    choose('Signed by', 'MD');
    view.again({ locked: true });
    await click('Save physical');
    expect(posts()).toEqual([]);
    // The click does reach the form: its Cancel still closes it.
    await click('Cancel');
    expect(screen.queryByLabelText('Form')).toBeNull();
  });

  test('while the other panel writes, nothing here starts one', async () => {
    createPersistentRoleSession('admin');
    const view = await show(answer([physical()]), [], [], { locked: true });
    expect(off(screen.getByRole('button', { name: 'Record a physical' }))).toBe(true);
    expect(off(within(row()).getByRole('button', { name: 'Record rescission' }))).toBe(true);
    expect(off(within(row()).getByRole('button', { name: 'Mark entered in error' }))).toBe(true);
    view.again({ locked: false });
    expect(off(within(row()).getByRole('button', { name: 'Record rescission' }))).toBe(false);
    await open();
    view.again({ locked: true });
    expect(off(screen.getByRole('button', { name: 'Save physical' }))).toBe(true);
    expect(off(screen.getByLabelText('Form'))).toBe(true);
  });
});

describe('rescind and void', () => {
  test.each([
    ['not cleared', { outcome: 'not_cleared' }],
    ['expired', { exam_date: '2025-10-01', expires_on: '2026-10-01' }],
    ['already rescinded', { rescinded_on: '2026-11-01' }],
    ['replaced by a newer one', { physical_id: P2 }],
    ['voided', { voided_at: '2026-04-01T10:00:00.000000Z' }],
    ['a commission physical', { form_kind: 'commission_annual', outcome: null }],
  ])('a physical %s offers no rescission', async (why, overrides) => {
    const newer = why.startsWith('replaced') ? [physical({ exam_date: '2026-11-01', expires_on: '2027-11-01' })] : [];
    await show(answer([...newer, physical(overrides)]));
    const rows = screen.getAllByTestId('physical');
    expect(within(rows[rows.length - 1]).queryByRole('button', { name: 'Record rescission' })).toBeNull();
  });

  test('a live current clearance is rescinded with one tap and the date; the outcome shows in its row', async () => {
    await show(answer([physical()]), [{ status: 200, body: { ok: true } }]);
    await click('Record rescission', row());
    expect(posts()).toEqual([]);
    expect(within(row()).getByRole('alert').textContent).toContain('Enter the date the physician rescinded the clearance first.');
    const date = within(row()).getByLabelText('Date a physician rescinded this clearance') as HTMLInputElement;
    expect([date.min, date.max]).toEqual(['2026-03-10', TODAY]);
    fireEvent.change(date, { target: { value: '2026-11-20' } });
    await click('Record rescission', row());
    expect(posts()).toEqual([{ action: 'rescind', physical_id: P1, rescinded_on: '2026-11-20' }]);
    expect(within(row()).getByRole('status').textContent).toBe('Rescission saved.');
    expect(document.activeElement).toBe(within(row()).getByRole('status').parentElement);
    expect(document.activeElement?.textContent).toContain('Rescission saved.');
  });

  test.each([
    ['before the exam', '2026-03-09'],
    ['after today', '2026-12-03'],
  ])('a rescission date %s is said in plain words, and nothing is sent', async (_why, on) => {
    await show(answer([physical()]));
    fireEvent.change(within(row()).getByLabelText('Date a physician rescinded this clearance'), { target: { value: on } });
    await click('Record rescission', row());
    expect(posts()).toEqual([]);
    expect(within(row()).getByRole('alert').textContent)
      .toContain('The rescission date must be on or after the exam date (Mar 10, 2026) and not after today.');
  });

  test('two taps in one frame send one rescission', async () => {
    await show(answer([physical()]), ['hold']);
    fireEvent.change(within(row()).getByLabelText('Date a physician rescinded this clearance'), { target: { value: '2026-11-20' } });
    await tapTwice(within(row()).getByRole('button', { name: 'Record rescission' }));
    expect(posts()).toHaveLength(1);
  });

  test('two taps in one frame send one void', async () => {
    createPersistentRoleSession('admin');
    await show(answer([physical()]), ['hold']);
    await click('Mark entered in error', row());
    fireEvent.change(within(row()).getByLabelText('Entered in error? Say why (gym admin only)'), { target: { value: 'Wrong member' } });
    await tapTwice(within(row()).getAllByRole('button', { name: 'Mark entered in error' })[0]);
    expect(posts()).toHaveLength(1);
  });

  test('a coach is not offered the void; a gym admin marks it entered in error with a reason', async () => {
    createPersistentRoleSession('coach');
    await show(answer([physical()]));
    expect(within(row()).queryByRole('button', { name: 'Mark entered in error' })).toBeNull();
    cleanup();
    clearRoleSession();
    createPersistentRoleSession('admin');
    await show(answer([physical()]), [{ status: 200, body: { ok: true } }]);
    await click('Mark entered in error', row());
    await click('Mark entered in error', row());
    expect(posts()).toEqual([]);
    expect(within(row()).getByRole('alert').textContent).toContain('Say why this record was entered in error.');
    fireEvent.change(within(row()).getByLabelText('Entered in error? Say why (gym admin only)'), { target: { value: '  Wrong member  ' } });
    await click('Mark entered in error', row());
    expect(posts()).toEqual([{ action: 'void', physical_id: P1, reason: 'Wrong member' }]);
    expect(within(row()).getByRole('status').textContent).toBe('Marked entered in error.');
    expect(document.activeElement).toBe(within(row()).getByRole('status').parentElement);
    expect(document.activeElement?.textContent).toContain('Marked entered in error.');
  });

  test('while locked, clicks that reach Record rescission and Mark entered in error send nothing', async () => {
    createPersistentRoleSession('admin');
    const view = await show(answer([physical()]), [{ status: 200, body: { ok: true } }]);
    fireEvent.change(within(row()).getByLabelText('Date a physician rescinded this clearance'), { target: { value: '2026-11-20' } });
    await click('Mark entered in error', row());
    fireEvent.change(within(row()).getByLabelText('Entered in error? Say why (gym admin only)'), { target: { value: 'Wrong member' } });
    view.again({ locked: true });
    await click('Record rescission', row());
    await click('Mark entered in error', row());
    expect(posts()).toEqual([]);
    // The clicks do reach the row: its Cancel still closes the void.
    await click('Cancel', row());
    expect(within(row()).queryByLabelText('Entered in error? Say why (gym admin only)')).toBeNull();
  });

  test('a row action whose list could not be read again shows its outcome below the list', async () => {
    createPersistentRoleSession('admin');
    await show(answer([physical()]), [{ status: 200, body: { ok: true } }], [{ status: 500, body: {} }]);
    await click('Mark entered in error', row());
    fireEvent.change(within(row()).getByLabelText('Entered in error? Say why (gym admin only)'), { target: { value: 'Wrong member' } });
    await click('Mark entered in error', row());
    expect(screen.queryByTestId('physical')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Marked entered in error.');
  });

  test('a row action whose row is gone from the list read again shows its outcome below the list', async () => {
    await show(answer([physical()]), [{ status: 200, body: { ok: true } }], [answer([])]);
    fireEvent.change(within(row()).getByLabelText('Date a physician rescinded this clearance'), { target: { value: '2026-11-20' } });
    await click('Record rescission', row());
    expect(screen.queryByTestId('physical')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('Rescission saved.');
  });

  test('a voided physical takes nothing, even from a gym admin', async () => {
    createPersistentRoleSession('admin');
    await show(answer([physical({ voided_at: '2026-04-01T10:00:00.000000Z' })]));
    expect(within(row()).queryAllByRole('button')).toHaveLength(0);
  });
});

test('every select and input on this floor panel is a kiosk control, and no text is below the floor', () => {
  const source = readFileSync(path.join(__dirname, 'AthletePhysicalsPanel.tsx'), 'utf8');
  const fields = [...source.matchAll(/className="([^"]*\b(?:input|select|textarea)\b[^"]*)"/g)].map((m) => m[1]);
  expect(fields.length).toBeGreaterThan(0);
  expect(fields.filter((f) => !f.includes('input--kiosk'))).toEqual([]);
  expect(source).not.toMatch(/--t-(?:sm|xs)\b|\btext-(?:xs|sm|base)\b|--locked/);
});
