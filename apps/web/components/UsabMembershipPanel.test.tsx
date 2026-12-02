/**
 * @jest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';

import UsabMembershipPanel, { PASSBOOK_WORDS, PROFESSIONAL_WORDS, STATUS_WORDS, TYPE_WORDS, expiryWords } from './UsabMembershipPanel';

/*
 * The staff panel for a member's USA Boxing membership (P12, BB2-11). The route
 * decides every rule (usabMembership.pg.test.ts); this asserts what the SURFACE
 * promises: not recorded is never none, no or active; every save sends the
 * whole record with the usab_recorded_at it read, then the one the save
 * answered; a stale save is said, read again and keeps the coach's edits; one
 * write at a time across the page; a failed read is never "nothing recorded";
 * a row only the roster import made is not a recorded membership.
 */

const T1 = '2026-11-01T12:00:00.000000Z';
const T2 = '2026-12-02T15:30:00.000000Z';
const T3 = '2026-12-02T15:31:00.000000Z';

function membership(overrides: Record<string, unknown> = {}) {
  return {
    athlete_id: 'ath-1', member_id: 'ath-1', membership_type: 'athlete', also_masters: null, usab_member_id: 'A123',
    usab_status: 'active', usab_expires_on: '2026-12-31', passbook_status: 'with_member', competed_as_professional: 'no',
    usab_recorded_by_account_id: 'acct-1', usab_recorded_at: T1, ...overrides,
  };
}

let calls: Array<{ url: string; method: string; body?: Record<string, unknown> }>;
type Answer = { status: number; body?: unknown };
type Reply = Answer | 'throw' | 'hold' | 'defer';
let gets: Reply[];
let postsReply: Reply[];
// Replies a test answers later, in the order they were asked; json() calls counted.
let deferred: Array<(answer: Answer) => void>;
let jsonReads: number;
const respond = (r: Answer) => ({ ok: r.status < 300, status: r.status, json: async () => { jsonReads += 1; return r.body; } }) as Response;

function serve(firstGet: Reply, post: Reply[] = [], later: Reply[] = []) {
  calls = [];
  deferred = [];
  jsonReads = 0;
  gets = [firstGet, ...later];
  postsReply = [...post];
  global.fetch = jest.fn((url: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const next = (method === 'POST' ? postsReply.shift() : (gets.length > 1 ? gets.shift() : gets[0])) ?? { status: 200, body: {} };
    if (next === 'hold') return new Promise<Response>(() => {});
    if (next === 'throw') return Promise.reject(new TypeError('Failed to fetch'));
    if (next === 'defer') return new Promise<Response>((resolve) => { deferred.push((answer) => resolve(respond(answer))); });
    return Promise.resolve(respond(next));
  }) as unknown as typeof fetch;
}

const ok = (m: unknown, today = '2026-12-02') => ({ status: 200, body: { ok: true, today, membership: m } });
let busy: boolean[];

type Props = Partial<ComponentProps<typeof UsabMembershipPanel>>;
async function show(firstGet: Reply, post: Reply[] = [], later: Reply[] = [], props: Props = {}) {
  serve(firstGet, post, later);
  busy = [];
  const onBusy = (b: boolean) => { busy.push(b); };
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<UsabMembershipPanel athleteId="ath-1" athleteName="Ada Boxer" onBusy={onBusy} {...props} />);
  });
  return { ...view, again: (next: Props) => view.rerender(<UsabMembershipPanel athleteId="ath-1" athleteName="Ada Boxer" onBusy={onBusy} {...next} />) };
}
const answer = async (i: number, reply: Answer) => {
  await act(async () => { deferred[i](reply); });
};

const posts = () => calls.filter((c) => c.method === 'POST').map((c) => c.body);
const reads = () => calls.filter((c) => c.method === 'GET').length;
const choose = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};
const optionsOf = (label: string | RegExp) => [...(screen.getByLabelText(label) as HTMLSelectElement).options].map((o) => o.textContent);
const PRO = /^Competed as a professional in any combat sport \(boxing, MMA, kickboxing…\)$/;
const panelText = () => screen.getByTestId('usab-membership').textContent ?? '';

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

test("every list is the server's, in its order", () => {
  const source = readFileSync(path.join(__dirname, '../src/server/pilot/usabMembership.ts'), 'utf8');
  const list = (name: string) => [...(source.match(new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const`))?.[1] ?? '')
    .matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  expect(TYPE_WORDS.map(([key]) => key)).toEqual(list('USAB_MEMBERSHIP_TYPES'));
  expect(STATUS_WORDS.map(([key]) => key)).toEqual(list('USAB_STATUSES'));
  expect(PASSBOOK_WORDS.map(([key]) => key)).toEqual(list('PASSBOOK_STATUSES'));
  expect(PROFESSIONAL_WORDS.map(([key]) => key)).toEqual(list('PROFESSIONAL_ANSWERS'));
  expect(list('USAB_MEMBERSHIP_TYPES')).toHaveLength(5);
  expect(source).toContain('export const USAB_MEMBER_ID_MAX = 40;');
});

test('reads the member, names them, and shows the source line and both notes', async () => {
  await show(ok(membership()));
  expect(calls[0].url).toContain('/api/pilot/coach/usab-membership?athlete_id=ath-1');
  expect(screen.getByRole('region', { name: 'USA Boxing membership: Ada Boxer' })).toBeTruthy();
  const text = panelText();
  expect(text).toContain('Source: PPBF owner rule (RULES section 9, 2026-10-24); USA Boxing Rule 1.2 (2026).');
  expect(text).toContain('About status: USA Boxing Rule 2.2.1 (2026) lists administrative hold, medical suspension, in progress and suspended;');
  expect(text).toContain('not eligible for USA Boxing sanctioned competition. “Active” is PPBF’s word, not one of USA Boxing’s labels.');
  expect(text).not.toContain('The rule is about sanctioned competition.');
  expect(text).toContain('About the passbook: USA Boxing’s documents disagree. Rule 5.1(4) (2026) says athlete physicals are not to be stored in the passbook; the 2026 Revisions List gives the reason, to comply with federal regulations.');
  expect(text).toContain('says to attach its signature page to the passbook');
  expect(text).toContain('Rule Book App. H 8b and the Medical Handbook (10.4)');
  expect(text).toContain('the Handbook (3.2.5) has referral consult notes and test results documented in it.');
});

describe('words', () => {
  test('not recorded is never none, no or active', async () => {
    await show(ok(membership({ usab_member_id: null, usab_status: null, usab_expires_on: null, passbook_status: 'unknown',
      competed_as_professional: 'unknown' })));
    const text = screen.getByTestId('usab-membership').textContent ?? '';
    expect(text).toContain('Membership: Athlete; also Masters: not recorded');
    expect(text).toContain('USA Boxing member id: not recorded');
    expect(text).toContain('Status: not recorded');
    expect(text).not.toContain('Status: Active');
    expect(text).toContain('Expiry not recorded');
    expect(text).toContain('Passbook: not recorded');
    expect(text).toContain('Competed as a professional in any combat sport (boxing, MMA, kickboxing…): not recorded');
  });

  test('a recorded record in its own words; also Masters only on an athlete membership', async () => {
    await show(ok(membership({ also_masters: true, usab_status: 'administrative_hold', passbook_status: 'sent_to_lbc', competed_as_professional: 'yes' })));
    const text = screen.getByTestId('usab-membership').textContent ?? '';
    expect(text).toContain('Membership: Athlete; also Masters: yes');
    expect(text).toContain('Status: Administrative hold. Recorded Nov 1, 2026.');
    expect(text).toContain('Passbook: Sent to the LBC registration chair');
    expect(text).toContain('(boxing, MMA, kickboxing…): Yes');
    cleanup();
    await show(ok(membership({ membership_type: 'masters', also_masters: null })));
    expect(screen.getByTestId('usab-membership').textContent).not.toContain('also Masters');
  });

  test('the expiry against the gym’s today', () => {
    expect(expiryWords('2025-12-31', '2026-12-02')).toBe('Expired on Dec 31, 2025');
    expect(expiryWords('2026-12-31', '2026-12-02')).toBe('Expires on Dec 31, 2026');
    expect(expiryWords('2026-12-31', '2026-12-31')).toBe('Expires on Dec 31, 2026');
    expect(expiryWords(null, '2026-12-02')).toBe('Expiry not recorded');
  });

  test('no record is "not recorded yet", never "not a member"', async () => {
    await show(ok(null));
    expect(screen.getByText('No USA Boxing membership recorded for this member yet.')).toBeTruthy();
  });

  test('a row only the roster import made is its type, not yet recorded by staff, and is recorded, not changed', async () => {
    await show(ok(membership({ membership_type: 'masters', usab_member_id: null, usab_status: null, usab_expires_on: null,
      passbook_status: 'unknown', competed_as_professional: 'unknown', usab_recorded_by_account_id: null, usab_recorded_at: null })),
    [ok(membership({ usab_recorded_at: T2 }))]);
    expect(panelText()).toContain('Membership type from the roster import: Masters. Not yet recorded by staff.');
    expect(panelText()).not.toContain('Status:');
    expect(screen.queryByRole('button', { name: 'Change the USA Boxing record' })).toBeNull();
    await click('Record the USA Boxing record');
    expect((screen.getByLabelText('Membership type') as HTMLSelectElement).value).toBe('');
    choose('Membership type', 'athlete');
    await click('Save USA Boxing record');
    expect(posts()[0]).toMatchObject({ membership_type: 'athlete', expected_recorded_at: null });
  });

  test('the status label says nothing against “Active (PPBF’s word)”', async () => {
    await show(ok(membership()));
    expect(panelText()).toContain('Status: Active (PPBF’s word). Recorded Nov 1, 2026.');
    await click('Change the USA Boxing record');
    expect(optionsOf('Status')).toContain('Active (PPBF’s word)');
    expect(screen.queryByLabelText(/as USA Boxing reports it/)).toBeNull();
  });
});

describe('reading', () => {
  test.each([
    ['a 500', { status: 500, body: {} }],
    ['an unreadable record', ok({ membership_type: 'athlete' })],
    ['no today', { status: 200, body: { ok: true, membership: null } }],
  ] as const)('%s is "could not be read", never "none recorded", and offers to try again', async (_why, reply) => {
    await show(reply, [], [ok(null)]);
    expect(screen.getByRole('alert').textContent).toBe('The USA Boxing record could not be read. This does not mean there is none.');
    expect(screen.queryByText(/No USA Boxing membership recorded/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Record the USA Boxing/ })).toBeNull();
    await click('Try again');
    expect(screen.getByText('No USA Boxing membership recorded for this member yet.')).toBeTruthy();
  });

  test('a refusal says who sees it, with no retry', async () => {
    await show({ status: 403, body: { error: 'Forbidden' } });
    expect(screen.getByRole('alert').textContent).toContain('You don’t have access to this member’s USA Boxing record.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a read that finishes after the panel is gone is dropped unread', async () => {
    const { unmount } = await show('defer');
    unmount();
    await answer(0, ok(membership()));
    expect(jsonReads).toBe(0);
  });

  test('an older read landing after a newer one is dropped', async () => {
    await show({ status: 500, body: {} }, [], ['defer', ok(membership({ usab_member_id: 'NEW1' }))]);
    await click('Try again');
    await click('Try again');
    expect(panelText()).toContain('USA Boxing member id: NEW1');
    await answer(0, ok(membership({ usab_member_id: 'OLD9' })));
    expect(panelText()).toContain('USA Boxing member id: NEW1');
    expect(panelText()).not.toContain('OLD9');
  });
});

describe('recording', () => {
  test('on no record, no type is chosen, and Save without one sends nothing', async () => {
    await show(ok(null));
    await click('Record the USA Boxing record');
    expect((screen.getByLabelText('Membership type') as HTMLSelectElement).value).toBe('');
    await click('Save USA Boxing record');
    expect(posts()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('Choose the membership type; Save needs it.');
  });

  test('the three-way controls offer "Not recorded"; also Masters only on an athlete membership', async () => {
    await show(ok(null));
    await click('Record the USA Boxing record');
    expect(screen.queryByLabelText(/Also holds a Masters membership/)).toBeNull();
    choose('Membership type', 'athlete');
    expect(optionsOf(/Also holds a Masters membership/)).toEqual(['Not recorded', 'Yes', 'No']);
    expect(optionsOf('Passbook')).toEqual(['With the member', 'Sent to the LBC registration chair', 'Not issued', 'Not recorded']);
    expect(optionsOf(PRO)).toEqual(['Yes', 'No', 'Not recorded']);
    expect(optionsOf('Status')[0]).toBe('Not recorded');
    expect((screen.getByLabelText('Passbook') as HTMLSelectElement).value).toBe('unknown');
    expect((screen.getByLabelText(PRO) as HTMLSelectElement).value).toBe('unknown');
    expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText('USA Boxing member id') as HTMLInputElement).maxLength).toBe(40);
  });

  test('a first save sends every field, null as not recorded, and the expiry year as its 31 December', async () => {
    await show(ok(null), [ok(membership({ usab_recorded_at: T2 }))]);
    await click('Record the USA Boxing record');
    choose('Membership type', 'athlete');
    choose(/Also holds a Masters membership/, 'no');
    choose('USA Boxing member id', '  A123  ');
    choose('Expiry year (a membership ends on 31 December)', '2026');
    await click('Save USA Boxing record');
    expect(posts()).toEqual([{
      action: 'record', athlete_id: 'ath-1', membership_type: 'athlete', also_masters: false, usab_member_id: 'A123',
      usab_status: null, usab_expires_on: '2026-12-31', passbook_status: 'unknown', competed_as_professional: 'unknown',
      expected_recorded_at: null,
    }]);
    expect(screen.getByRole('status').textContent).toBe('USA Boxing record saved.');
    expect(screen.queryByLabelText('Membership type')).toBeNull();
    // Focus is on the outcome itself, the node that holds the status region.
    expect(document.activeElement).toBe(screen.getByRole('status').parentElement);
  });

  test('the status region is always there; only its words change', async () => {
    await show(ok(membership()), [ok(membership({ usab_recorded_at: T2 }))]);
    const region = screen.getByRole('status');
    expect(region.textContent).toBe('');
    await click('Change the USA Boxing record');
    await click('Save USA Boxing record');
    expect(screen.getByRole('status')).toBe(region);
    expect(region.textContent).toBe('USA Boxing record saved.');
  });

  test('the next save sends the usab_recorded_at the save answered, not the one first read', async () => {
    await show(ok(membership()), [ok(membership({ usab_status: 'suspended', usab_recorded_at: T2 })), ok(membership({ usab_recorded_at: T3 }))]);
    await click('Change the USA Boxing record');
    choose('Status', 'suspended');
    await click('Save USA Boxing record');
    expect(screen.getByTestId('usab-membership').textContent).toContain('Status: Suspended');
    await click('Change the USA Boxing record');
    expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe('suspended');
    await click('Save USA Boxing record');
    expect(posts().map((b) => b?.expected_recorded_at)).toEqual([T1, T2]);
    expect(reads()).toBe(1);
  });

  test('away from athlete, also Masters is null; back on athlete, the record’s own answer applies again', async () => {
    await show(ok(membership({ also_masters: true })), [ok(membership({ membership_type: 'masters', also_masters: null, usab_recorded_at: T2 }))]);
    await click('Change the USA Boxing record');
    choose(/Also holds a Masters membership/, 'no');
    choose('Membership type', 'masters');
    expect(screen.queryByLabelText(/Also holds a Masters membership/)).toBeNull();
    choose('Membership type', 'athlete');
    expect((screen.getByLabelText(/Also holds a Masters membership/) as HTMLSelectElement).value).toBe('yes');
    choose('Membership type', 'masters');
    await click('Save USA Boxing record');
    expect(posts()[0]).toMatchObject({ membership_type: 'masters', also_masters: null, expected_recorded_at: T1 });
  });

  test('an empty member id or expiry is not recorded; a year that is not four digits sends nothing', async () => {
    await show(ok(membership()), [ok(membership({ usab_member_id: null, usab_expires_on: null, usab_recorded_at: T2 }))]);
    await click('Change the USA Boxing record');
    choose('Expiry year (a membership ends on 31 December)', '26');
    await click('Save USA Boxing record');
    expect(posts()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('Enter the expiry year as four digits, for example 2026.');
    choose('Expiry year (a membership ends on 31 December)', '');
    choose('USA Boxing member id', '   ');
    await click('Save USA Boxing record');
    expect(posts()[0]).toMatchObject({ usab_member_id: null, usab_expires_on: null });
  });

  test('a stale save is said, read again, and keeps the coach’s edits over the record now on file', async () => {
    await show(ok(membership()), [
      { status: 409, body: { error: 'This member’s record changed.', code: 'USAB_MEMBERSHIP_STALE' } },
      ok(membership({ usab_status: 'suspended', usab_recorded_at: T3 })),
    ], [ok(membership({ usab_member_id: 'B999', usab_recorded_at: T2 }))]);
    await click('Change the USA Boxing record');
    choose('Status', 'suspended');
    await click('Save USA Boxing record');
    expect(screen.getByRole('alert').textContent).toContain('Not saved');
    expect(screen.getByRole('alert').textContent).toContain('changed since it was read. It was read again: what is on file now is listed at the top, and your changes are still in the form.');
    expect(reads()).toBe(2);
    // On file now: the other save's member id. The form: that id, and this coach's status.
    expect(screen.getByTestId('usab-membership').textContent).toContain('USA Boxing member id: B999');
    expect((screen.getByLabelText('USA Boxing member id') as HTMLInputElement).value).toBe('B999');
    expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe('suspended');
    await click('Save USA Boxing record');
    expect(posts().map((b) => [b?.expected_recorded_at, b?.usab_status, b?.usab_member_id])).toEqual([[T1, 'suspended', 'A123'], [T2, 'suspended', 'B999']]);
  });

  test('a plain refusal is said in words, keeps the form, and does not read again', async () => {
    await show(ok(membership()), [{ status: 400, body: { error: 'Unsupported usab_status: must be one of active' } }]);
    await click('Change the USA Boxing record');
    await click('Save USA Boxing record');
    expect(screen.getByRole('alert').textContent).toContain('Not saved');
    expect(screen.getByRole('alert').textContent).toContain('Nothing was changed.');
    expect(reads()).toBe(1);
    expect(screen.getByLabelText('Membership type')).toBeTruthy();
  });

  test.each([
    ['a 5xx', { status: 502, body: {} }],
    ['no reply', 'throw'],
  ] as const)('%s is "Not known if saved", reads again, and keeps the edits', async (_why, reply) => {
    await show(ok(membership()), [reply], [ok(membership({ usab_recorded_at: T2 }))]);
    await click('Change the USA Boxing record');
    choose('USA Boxing member id', 'C777');
    await click('Save USA Boxing record');
    expect(screen.getByRole('alert').textContent).toContain('Not known if saved');
    expect(screen.getByRole('alert').textContent).toContain('may or may not have saved');
    expect(reads()).toBe(2);
    expect((screen.getByLabelText('USA Boxing member id') as HTMLInputElement).value).toBe('C777');
  });

  test('when the read again fails, the message says so and never points at a record shown above', async () => {
    await show(ok(membership()), [{ status: 409, body: { code: 'USAB_MEMBERSHIP_STALE' } }, { status: 502, body: {} }], [{ status: 500, body: {} }]);
    await click('Change the USA Boxing record');
    await click('Save USA Boxing record');
    let alerts = screen.getAllByRole('alert').map((a) => a.textContent).join(' ');
    expect(alerts).toContain('changed since it was read. It could not be read again. Your changes are still in the form; use Try again at the top before saving.');
    expect(alerts).not.toMatch(/shown above|read again:/);
    await click('Save USA Boxing record');
    alerts = screen.getAllByRole('alert').map((a) => a.textContent).join(' ');
    expect(alerts).toContain('may or may not have saved. It could not be read again.');
    expect(alerts).not.toMatch(/shown above|read again:/);
  });

  test('a save’s answer overtakes a read still out, and clears the read error', async () => {
    await show(ok(membership()), [{ status: 502, body: {} }, ok(membership({ usab_member_id: 'SAVED', usab_recorded_at: T2 }))],
      [{ status: 500, body: {} }, 'defer']);
    await click('Change the USA Boxing record');
    await click('Save USA Boxing record');
    expect(screen.getByText('The USA Boxing record could not be read. This does not mean there is none.')).toBeTruthy();
    await click('Try again');
    expect(deferred).toHaveLength(1);
    await click('Save USA Boxing record');
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(panelText()).toContain('USA Boxing member id: SAVED');
    await answer(0, ok(membership({ usab_member_id: 'STALE' })));
    expect(panelText()).toContain('USA Boxing member id: SAVED');
  });

  test('Try again is off while a save is out', async () => {
    await show(ok(membership()), [{ status: 502, body: {} }, 'hold'], [{ status: 500, body: {} }]);
    await click('Change the USA Boxing record');
    await click('Save USA Boxing record');
    expect((screen.getByRole('button', { name: 'Try again' }) as HTMLButtonElement).disabled).toBe(false);
    await click('Save USA Boxing record');
    expect((screen.getByRole('button', { name: 'Try again' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('one write at a time, and the page is told while it is out', async () => {
    await show(ok(membership()), ['hold']);
    await click('Change the USA Boxing record');
    await click('Save USA Boxing record');
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy();
    await click('Saving…');
    expect(posts()).toHaveLength(1);
    expect(busy).toEqual([false, true]);
  });

  test('a panel that goes away with a save out tells the page it is no longer busy', async () => {
    const view = await show(ok(membership()), ['hold']);
    await click('Change the USA Boxing record');
    await click('Save USA Boxing record');
    expect(busy.at(-1)).toBe(true);
    view.unmount();
    expect(busy.at(-1)).toBe(false);
  });

  test('two taps in one frame send one save', async () => {
    await show(ok(membership()), ['hold']);
    await click('Change the USA Boxing record');
    const save = screen.getByRole('button', { name: 'Save USA Boxing record' }) as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(save);
      expect(save.disabled).toBe(false);
      fireEvent.click(save);
    });
    expect(posts()).toHaveLength(1);
  });

  test('while the other panel writes, nothing here starts one', async () => {
    const view = await show(ok(membership()), [], [], { locked: true });
    expect((screen.getByRole('button', { name: 'Change the USA Boxing record' }) as HTMLButtonElement).disabled).toBe(true);
    view.again({ locked: false });
    await click('Change the USA Boxing record');
    view.again({ locked: true });
    expect(screen.getByRole('button', { name: 'Save USA Boxing record' }).matches(':disabled')).toBe(true);
    expect(screen.getByLabelText('Membership type').matches(':disabled')).toBe(true);
    // jsdom delivers a click through a disabled fieldset; the save's own check still sends nothing.
    choose('Membership type', 'masters');
    await click('Save USA Boxing record');
    expect(posts()).toHaveLength(0);
  });

  test('Cancel drops the edits', async () => {
    await show(ok(membership()));
    await click('Change the USA Boxing record');
    choose('USA Boxing member id', 'ZZZ');
    await click('Cancel');
    await click('Change the USA Boxing record');
    expect((screen.getByLabelText('USA Boxing member id') as HTMLInputElement).value).toBe('A123');
  });
});

test('every select and input on this floor panel is a kiosk control, and no text is below the floor', () => {
  const source = readFileSync(path.join(__dirname, 'UsabMembershipPanel.tsx'), 'utf8');
  const fields = [...source.matchAll(/className="([^"]*\b(?:input|select|textarea)\b[^"]*)"/g)].map((m) => m[1]);
  expect(fields.length).toBeGreaterThan(0);
  expect(fields.filter((f) => !f.includes('input--kiosk'))).toEqual([]);
  expect(source).not.toMatch(/--t-(?:sm|xs)\b|\btext-(?:xs|sm|base)\b|--locked/);
});
