/**
 * @jest-environment jsdom
 */

// Athlete Safety (lane AS-5) is the injury page grown into one athlete's page:
// the Injury Record section below is that page, moved unchanged, and the cases
// at the foot pin what was added. The Medical Restrictions panel and the
// family's notes are stubbed here; their own suites pin what they show.
//
// The coach injury page sends the form and shows what the route says back;
// authorization is the route's. These pin: the vocabularies match the server
// module; the list shows who it came from, the plan's return date when a plan
// is linked, and days lost; record and update send the FULL record (an update
// replaces it); a refusal is shown as the server worded it; marking entered in
// error asks first; each injury carries its Return plan block (the block's own
// states are pinned in components/ReturnPlanBlock.test.tsx); a re-read of the
// same athlete keeps the list mounted, and a re-read that fails takes it down.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { formatGymDateNumeric, gymDayIso } from '@/src/lib/gymTime';

import CoachInjuriesPage from './page';
import {
  ATHLETE_SAFETY_PAGE,
  CLEARANCE_BOARD_PAGE,
  DECISION_LOOP_PAGE,
  handOffArrivalAthlete,
  takeArrivalAthlete,
} from '@/components/decisionLoopArrival';
import {
  INJURY_BODY_AREAS,
  INJURY_CONTEXTS,
  INJURY_REPORTED_BY,
  INJURY_TYPES,
} from '@/src/server/pilot/athleteInjuries';

jest.mock('@/src/server/pilot/db', () => ({}));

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

jest.mock('@/components/MedicalRestrictionsPanel', () => ({
  __esModule: true,
  default: ({ athleteId, onBusy }: { readonly athleteId?: string; readonly onBusy?: (busy: boolean) => void }) => (
    <div data-testid="restrictions-panel" data-athlete={athleteId}>
      <button type="button" onClick={() => onBusy?.(true)}>panel write out</button>
      <button type="button" onClick={() => onBusy?.(false)}>panel write back</button>
    </div>
  ),
}));

jest.mock('@/components/FamilyNotesPosted', () => ({
  __esModule: true,
  default: ({ athleteId }: { readonly athleteId: string }) => <div data-testid="family-notes" data-athlete={athleteId} />,
}));

const PLAN_INJURY = {
  injury_id: 'inj-1', injury_date: '2026-09-01', body_area: 'head', injury_type: 'head_injury', context: 'competition',
  reported_by: 'clinician', staff_note: 'Ringside doctor stopped the bout.', expected_return_date: null,
  returned_on: '2026-09-29', linked_rtt_plan_id: 'plan-1', linked_hold_id: null, linked_clearance_status_id: null,
  linked_pain_report_id: null, plan_earliest_return_date: '2026-09-22',
};
const WRIST = {
  ...PLAN_INJURY, injury_id: 'inj-2', injury_date: '2026-08-01', body_area: 'wrist', injury_type: 'sprain_strain',
  context: 'training', reported_by: 'athlete', staff_note: '', expected_return_date: '2026-08-10', returned_on: null,
  linked_rtt_plan_id: null, plan_earliest_return_date: null,
};
const CANDIDATES = {
  // 01:30 UTC on 9/2 is the evening of 9/1 at the gym (America/New_York).
  holds: [{ hold_id: 'hold-1', scope: 'contact_only', status: 'active', placed_at: '2026-09-02 01:30:00+00' }],
  plans: [{ plan_id: 'plan-1', triggering_event: 'confirmed_concussion', event_date: '2026-09-01', earliest_return_date: '2026-09-22', status: 'active' }],
  clearances: [],
  painReports: [],
};
// The return-to-training route's reply for this athlete (route.ts GET): plans with steps and current_step_id.
const RTT_PLANS = [{
  plan_id: 'plan-1', athlete_id: 'ath-1', status: 'active', triggering_event: 'confirmed_concussion',
  event_date: '2026-09-01', authority_source: 'USA Boxing rulebook', rest_period_days: null, earliest_return_date: '2026-09-22',
  medical_clearance_on_file: false, note: '', entered_at: '2026-09-01T15:00:00.000Z',
  steps: [{
    step_id: 'step-1', plan_id: 'plan-1', week_number: 1, intensity_label: 'Bag work only', permitted_contact: 'none',
    permitted_scale_level: null, planned_note: '', advanced_by_account_id: null, advanced_at: null, advancement_note: null,
  }],
  current_step_id: 'step-1',
}];

const NO_PLANS = { holds: [], plans: [], clearances: [], painReports: [] };
const NEW_PLAN = { ...RTT_PLANS[0], plan_id: 'plan-2', triggering_event: 'injury', steps: [], current_step_id: null };

let posts: Array<Record<string, unknown>>;
let planPosts: Array<Record<string, unknown>>;
let plansReply: unknown[];
let injuriesFail: boolean;
let candidatesReply: unknown;
/** Null: create_plan succeeds and links. Otherwise the reply to give, with the injuries as they are then. */
let planPostReply: { status: number; body: unknown; injuries?: unknown[] } | null;
let postReply: { status: number; body: unknown };
let injuriesReply: unknown[];
let accessibleReply: string[];
/** What the training-holds route answers for ath-1's active holds. */
let holdsReply: unknown;
let holdsStatus: number;
/** What the medical-status route answers for ath-1's clearance (route.ts GET: status row and effectiveStatus). */
let clearanceReply: unknown;
let clearanceStatus: number;

const CLEARED = {
  ok: true,
  status: { athlete_id: 'ath-1', status: 'cleared', effective_at: '2026-09-01T14:00:00.000Z', expires_at: null },
  effectiveStatus: 'cleared',
};

/** The database's time on a clearance answer, as the route sends it: six decimals. */
const serverTime = (ms: number) => new Date(ms).toISOString().replace('Z', '000Z');
/** A clearance answer evaluated by the server now, that is, at the moment it was asked (or at `ms`). */
const evaluated = (body: unknown, ms = Date.now()): unknown => ({ evaluatedAt: serverTime(ms), ...(body as Record<string, unknown>) });

const HOLD = {
  hold_id: 'hold-1', athlete_id: 'ath-1', status: 'active', placed_by_role: 'coach', scope: 'all_training',
  athlete_explanation: 'Rest until the doctor has seen your wrist.', lift_condition_text: 'A note from the doctor.',
};
/** What the staff read of a hold also carries, and this page must never show. */
const STAFF_ONLY = {
  reason_text: 'STAFF-ONLY reason text', reason_category: 'STAFF-ONLY-category', lift_note: 'STAFF-ONLY lift note',
  placed_by_account_id: 'STAFF-ONLY-account', lifted_by_account_id: 'STAFF-ONLY-lifter',
};

beforeEach(() => {
  posts = [];
  planPosts = [];
  plansReply = RTT_PLANS;
  injuriesFail = false;
  candidatesReply = CANDIDATES;
  planPostReply = null;
  postReply = { status: 200, body: { ok: true } };
  injuriesReply = [PLAN_INJURY, WRIST];
  accessibleReply = ['ath-1'];
  holdsReply = { ok: true, holds: [] };
  holdsStatus = 200;
  clearanceReply = CLEARED;
  clearanceStatus = 200;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/api/pilot/shadow/medical-status?athleteId=ath-1') && init?.method === 'GET') {
      const body = evaluated(clearanceReply);
      return { ok: clearanceStatus < 300, status: clearanceStatus, json: async () => body };
    }
    if (u.includes('/api/pilot/training-holds?athlete_id=ath-1&status=active') && init?.method === 'GET') {
      return { ok: holdsStatus < 300, status: holdsStatus, json: async () => holdsReply };
    }
    if (u.includes('/api/pilot/athletes/list')) {
      return {
        ok: true,
        json: async () => ({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan Doe' }, { athlete_id: 'ath-x', full_name: 'Not Mine' }] }),
      };
    }
    if (u.includes('/api/pilot/coach/injuries') && init?.method === 'POST') {
      const sent = JSON.parse(String(init.body));
      if (sent.action === 'accessible_athletes') {
        return { ok: true, status: 200, json: async () => ({ ok: true, athlete_ids: accessibleReply.filter((id) => sent.athlete_ids.includes(id)) }) };
      }
      posts.push(sent);
      return { ok: postReply.status < 300, status: postReply.status, json: async () => postReply.body };
    }
    if (u.includes('/api/pilot/coach/injuries?athlete_id=ath-1')) {
      if (injuriesFail) return { ok: false, status: 502, json: async () => { throw new Error('not json'); } };
      const injuries = injuriesReply;
      return { ok: true, json: async () => ({ ok: true, injuries, candidates: candidatesReply }) };
    }
    if (u.includes('/api/pilot/coach/return-to-training?athlete_id=ath-1') && init?.method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ ok: true, plans: plansReply }) };
    }
    if (u.endsWith('/api/pilot/coach/return-to-training') && init?.method === 'POST') {
      // create_plan (route.ts): the plan is made and the injury linked to it.
      planPosts.push(JSON.parse(String(init.body)));
      if (planPostReply) {
        const reply = planPostReply;
        if (reply.injuries) injuriesReply = reply.injuries;
        return { ok: reply.status < 300, status: reply.status, json: async () => reply.body };
      }
      injuriesReply = [PLAN_INJURY, { ...WRIST, linked_rtt_plan_id: 'plan-2', expected_return_date: null, plan_earliest_return_date: '2026-08-10' }];
      plansReply = [...RTT_PLANS, NEW_PLAN];
      return { ok: true, status: 200, json: async () => ({ ok: true, plan: NEW_PLAN, injury: { injury_id: 'inj-2', linked_rtt_plan_id: 'plan-2' } }) };
    }
    throw new Error(`unexpected fetch ${u}`);
  }) as unknown as typeof fetch;
});

async function openAthlete() {
  render(<CoachInjuriesPage />);
  const select = await screen.findByLabelText('Athlete');
  await waitFor(() => expect((select as HTMLSelectElement).disabled).toBe(false));
  await act(async () => {
    fireEvent.change(select, { target: { value: 'ath-1' } });
  });
  return screen.findByRole('region', { name: 'Injuries' });
}

function options(label: string): string[] {
  return within(screen.getByLabelText(label)).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
}

test('the form offers exactly the server vocabularies', async () => {
  await openAthlete();
  expect(options('Body area')).toEqual([...INJURY_BODY_AREAS]);
  expect(options('Type')).toEqual([...INJURY_TYPES]);
  expect(options('When')).toEqual([...INJURY_CONTEXTS]);
  expect(options('Who it came from')).toEqual([...INJURY_REPORTED_BY]);
});

test("the list says who it came from, reads a linked plan's return date, and counts days lost", async () => {
  const list = await openAthlete();
  expect(within(list).getByText('A clinician stated it')).toBeTruthy();
  expect(within(list).getByText(/\(from the return-to-training plan\)/)).toBeTruthy();
  expect(within(list).getByText(/28 days lost/)).toBeTruthy();
  expect(within(list).getByText('Staff note: Ringside doctor stopped the bout.')).toBeTruthy();
  expect(within(list).getByText('The athlete told us')).toBeTruthy();
});

test("each injury carries its own Return plan block: the linked plan's steps read for this athlete, or that there is none", async () => {
  const list = await openAthlete();
  const blocks = within(list).getAllByRole('region', { name: 'Return plan' });
  expect(blocks).toHaveLength(2);
  expect(await within(blocks[0]).findByText('Week 1 · Bag work only · ▸ Current step')).toBeTruthy();
  expect(within(blocks[0]).getByRole('button', { name: 'Advance' })).toBeTruthy();
  expect(within(blocks[1]).getByText('No return plan on this injury.')).toBeTruthy();
  expect(within(blocks[1]).getAllByRole('button').map((b) => b.textContent)).toEqual(['Start a return plan']);
  // One read, for the linked injury only, naming the athlete on screen.
  const reads = (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url)).filter((url) => url.includes('return-to-training'));
  expect(reads).toEqual(['/api/pilot/coach/return-to-training?athlete_id=ath-1']);
});

test('a half-typed Advance note survives saving another injury: the list stays mounted across the re-read', async () => {
  const list = await openAthlete();
  const note = await within(list).findByLabelText('Your note on this decision (required)');
  fireEvent.change(note, { target: { value: 'Bag work went fine, no sym' } });
  // Save a change to the OTHER injury; the page reads the injuries again.
  fireEvent.click(within(list).getAllByRole('button', { name: 'Edit' })[1]);
  fireEvent.change(screen.getByLabelText('Returned on'), { target: { value: '2026-08-12' } });
  injuriesReply = [PLAN_INJURY, { ...WRIST, returned_on: '2026-08-12' }];
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
  expect(await screen.findByText('Injury updated.')).toBeTruthy();
  // The re-read landed (the other injury now shows its return), and the note is still there, in the same field.
  expect(within(list).getByText(/Returned 8\/12\/2026/)).toBeTruthy();
  expect(list.isConnected).toBe(true);
  expect(note.isConnected).toBe(true);
  expect((note as HTMLTextAreaElement).value).toBe('Bag work went fine, no sym');
  // The block was not re-read either: one read of the plan, from before the save.
  const planReads = (global.fetch as jest.Mock).mock.calls.filter(([url, init]) => String(url).includes('return-to-training') && init?.method === 'GET');
  expect(planReads).toHaveLength(1);
});

test('a re-read that fails takes the list down, so a stale list is never left on screen as current', async () => {
  const list = await openAthlete();
  fireEvent.click(within(list).getAllByRole('button', { name: 'Edit' })[1]);
  injuriesFail = true;
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
  expect(within(await screen.findByRole('alert')).getByText('Injuries could not be loaded.')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Injuries' })).toBeNull();
  expect(screen.queryByText('No injuries recorded for this athlete.')).toBeNull();
});

test('starting a return plan on an injury re-reads the injuries, and the injury then shows its plan', async () => {
  const list = await openAthlete();
  let blocks = within(list).getAllByRole('region', { name: 'Return plan' });
  fireEvent.click(within(blocks[1]).getByRole('button', { name: 'Start a return plan' }));
  const form = within(blocks[1]).getByRole('form', { name: 'Start a return plan' });
  // The injury's own date and Expected back, as recorded, are stated; neither is typed again.
  expect(within(form).getByText("Event date: the injury's date, 8/1/2026.")).toBeTruthy();
  expect(within(form).getByText(/Expected back date \(8\/10\/2026\)/)).toBeTruthy();
  fireEvent.change(within(form).getByLabelText('Triggering event'), { target: { value: 'injury' } });
  fireEvent.change(within(form).getByLabelText('Medical clearance on file'), { target: { value: 'no' } });
  fireEvent.change(within(form).getByLabelText('Who set the rest period (rulebook, physician)'), { target: { value: 'Dr. Reyes' } });
  await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save plan' })); });
  expect(planPosts).toEqual([{
    action: 'create_plan', injury_id: 'inj-2', triggering_event: 'injury', medical_clearance_on_file: false,
    authority_source: 'Dr. Reyes', rest_period_days: null, earliest_return_date: null, note: '',
  }]);
  // The page read the injuries again and the same injury now carries the new plan, ready for its first step.
  await waitFor(() => expect(within(list).queryByText('No return plan on this injury.')).toBeNull());
  blocks = within(list).getAllByRole('region', { name: 'Return plan' });
  expect(await within(blocks[1]).findByText('No steps on this plan yet.')).toBeTruthy();
  expect(within(blocks[1]).getByRole('button', { name: 'Add step' })).toBeTruthy();
  expect(within(blocks[1]).queryByRole('button', { name: 'Start a return plan' })).toBeNull();
  // Nothing went to the injury route: starting a plan is the plan route's write.
  expect(posts).toEqual([]);
});

/** Open the athlete, open Start on the injury with no plan (the wrist), and fill what is required. */
async function openStartOnWrist() {
  const list = await openAthlete();
  const block = within(list).getAllByRole('region', { name: 'Return plan' })[1];
  fireEvent.click(within(block).getByRole('button', { name: 'Start a return plan' }));
  const form = within(block).getByRole('form', { name: 'Start a return plan' });
  fireEvent.change(within(form).getByLabelText('Triggering event'), { target: { value: 'injury' } });
  fireEvent.change(within(form).getByLabelText('Medical clearance on file'), { target: { value: 'no' } });
  fireEvent.change(within(form).getByLabelText('Who set the rest period (rulebook, physician)'), { target: { value: 'Dr. Reyes' } });
  return { list, block, form };
}

const WRIST_LINKED_ELSEWHERE = { ...WRIST, linked_rtt_plan_id: 'plan-1', expected_return_date: null, plan_earliest_return_date: '2026-09-22' };

test('a refused start whose injury then shows another plan is still said on the page: the refusal is not erased by the plan appearing', async () => {
  planPostReply = {
    status: 409, body: { error: 'This injury already has a return-to-training plan.', code: 'RTT_PLAN_ALREADY_LINKED' },
    injuries: [PLAN_INJURY, WRIST_LINKED_ELSEWHERE],
  };
  const { list, form } = await openStartOnWrist();
  await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save plan' })); });
  // The injury now carries a plan the coach did not make; its block shows that plan.
  await waitFor(() => expect(within(list).queryByText('No return plan on this injury.')).toBeNull());
  const alert = await screen.findByRole('alert');
  expect(within(alert).getByText('Not done')).toBeTruthy();
  expect(within(alert).getByText('This injury already has a return-to-training plan.')).toBeTruthy();
});

// HOLDFORM-1 PR c (20G-F6): the second coach is told a plan was already
// started and is shown it; what they typed stays until they leave it.
describe('a start refused because another plan was linked first keeps what was typed', () => {
  async function refusedOnWrist() {
    planPostReply = {
      status: 409, body: { error: 'This injury already has a return-to-training plan.', code: 'RTT_PLAN_ALREADY_LINKED' },
      injuries: [PLAN_INJURY, WRIST_LINKED_ELSEWHERE],
    };
    const { list, form } = await openStartOnWrist();
    fireEvent.change(within(form).getByLabelText('Plan note (optional)'), { target: { value: 'Ice after each session' } });
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save plan' })); });
    await waitFor(() => expect(within(list).queryByText('No return plan on this injury.')).toBeNull());
    const block = within(list).getAllByRole('region', { name: 'Return plan' })[1];
    return { list, block };
  }

  test('the plan that won is shown, and the typing is kept beside it, unsaved and without a Save button', async () => {
    const { block } = await refusedOnWrist();
    expect(await within(block).findByText('Who set the rest period: USA Boxing rulebook')).toBeTruthy();
    const kept = within(block).getByRole('form', { name: 'What you typed for a return plan' });
    expect(within(kept).getByText(/It was not saved: this injury already has the plan above\./)).toBeTruthy();
    expect((within(kept).getByLabelText('Triggering event') as HTMLSelectElement).value).toBe('injury');
    expect((within(kept).getByLabelText('Medical clearance on file') as HTMLSelectElement).value).toBe('no');
    expect((within(kept).getByLabelText('Who set the rest period (rulebook, physician)') as HTMLInputElement).value).toBe('Dr. Reyes');
    expect((within(kept).getByLabelText('Plan note (optional)') as HTMLTextAreaElement).value).toBe('Ice after each session');
    expect(within(block).queryByRole('button', { name: 'Save plan' })).toBeNull();
    expect(screen.getAllByRole('alert').some((a) => (a.textContent ?? '').includes('This injury already has a return-to-training plan.'))).toBe(true);
    expect(planPosts).toHaveLength(1);
  });

  test('Clear what I typed removes it', async () => {
    const { block } = await refusedOnWrist();
    const kept = await within(block).findByRole('form', { name: 'What you typed for a return plan' });
    fireEvent.click(within(kept).getByRole('button', { name: 'Clear what I typed' }));
    expect(within(block).queryByRole('form', { name: 'What you typed for a return plan' })).toBeNull();
  });

  test('typing in the kept fields is what stays', async () => {
    const { block } = await refusedOnWrist();
    const kept = await within(block).findByRole('form', { name: 'What you typed for a return plan' });
    fireEvent.change(within(kept).getByLabelText('Plan note (optional)'), { target: { value: 'Ice twice a day' } });
    expect((within(kept).getByLabelText('Plan note (optional)') as HTMLTextAreaElement).value).toBe('Ice twice a day');
  });

  test('only that refusal keeps it: after another refusal, a start with no clear answer whose plan is then on the injury shows no "not saved" typing', async () => {
    planPostReply = { status: 400, body: { error: "earliest_return_date is before this injury's date." } };
    const { list, form } = await openStartOnWrist();
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save plan' })); });
    expect(await screen.findByText("earliest_return_date is before this injury's date.")).toBeTruthy();
    // The press that follows lands, but its answer is lost; the re-read finds this coach's own plan on the injury.
    planPostReply = {
      status: 500, body: { error: 'Internal server error' },
      injuries: [PLAN_INJURY, { ...WRIST, linked_rtt_plan_id: 'plan-2', expected_return_date: null }],
    };
    plansReply = [...RTT_PLANS, NEW_PLAN];
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save plan' })); });
    await waitFor(() => expect(within(list).queryByText('No return plan on this injury.')).toBeNull());
    await waitFor(() => expect(screen.queryByText('Reading the injuries again\u2026')).toBeNull());
    expect(within(list).queryByRole('form', { name: 'What you typed for a return plan' })).toBeNull();
    expect(screen.queryByText(/It was not saved/)).toBeNull();
    // What the page shows is the record: the plan on the injury.
    const block = within(list).getAllByRole('region', { name: 'Return plan' })[1];
    expect(await within(block).findByText('Who set the rest period: USA Boxing rulebook')).toBeTruthy();
  });

  test('leaving the athlete drops it', async () => {
    await refusedOnWrist();
    const select = screen.getByLabelText('Athlete');
    await act(async () => { fireEvent.change(select, { target: { value: '' } }); });
    await act(async () => { fireEvent.change(select, { target: { value: 'ath-1' } }); });
    const list = await screen.findByRole('region', { name: 'Injuries' });
    await waitFor(() => expect(within(list).getAllByRole('region', { name: 'Return plan' })).toHaveLength(2));
    expect(within(list).queryByRole('form', { name: 'What you typed for a return plan' })).toBeNull();
  });
});

test('a refused start still names a return plan of this athlete that is linked to nothing', async () => {
  // The route now makes and links a plan in one transaction, so a refused start leaves none; a loose plan can still be there from before that, and the refusal must still name it.
  planPostReply = {
    status: 409, body: { error: 'This injury already has a return-to-training plan.', code: 'RTT_PLAN_ALREADY_LINKED' },
    injuries: [PLAN_INJURY, WRIST_LINKED_ELSEWHERE],
  };
  const { form } = await openStartOnWrist();
  candidatesReply = { ...CANDIDATES, plans: [...CANDIDATES.plans, { plan_id: 'plan-2', triggering_event: 'injury', event_date: '2026-08-01', earliest_return_date: '2026-08-10', status: 'active' }] };
  await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save plan' })); });
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('This injury already has a return-to-training plan. Return plans for this athlete not linked to an injury listed here: Injury 8/1/2026.');
});

test.each([
  ['refused', { status: 400, body: { error: "earliest_return_date is before this injury's date." } }, "earliest_return_date is before this injury's date."],
  ['unknown', { status: 500, body: { error: 'Internal server error' } }, 'it is not known whether the plan was saved'],
])('a %s start whose block is still on screen is said once, beside its form, not repeated on the page', async (_kind, reply, said) => {
  planPostReply = reply;
  const { block, form } = await openStartOnWrist();
  await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save plan' })); });
  await waitFor(() => expect(screen.queryByText('Reading the injuries again\u2026')).toBeNull());
  const alerts = screen.getAllByRole('alert');
  expect(alerts).toHaveLength(1);
  expect(block.contains(alerts[0])).toBe(true);
  expect(alerts[0].textContent).toContain(said);
  // What was typed is still there for the coach to correct.
  expect((within(block).getByLabelText('Who set the rest period (rulebook, physician)') as HTMLInputElement).value).toBe('Dr. Reyes');
});

test('a saved plan followed by a failed re-read is said as saved, not as "Not done"', async () => {
  const { form } = await openStartOnWrist();
  injuriesFail = true;
  await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save plan' })); });
  const alert = await screen.findByRole('alert');
  expect(within(alert).getByText('Saved')).toBeTruthy();
  expect(alert.textContent).toContain('Return plan started. After that, the injuries could not be read again: Injuries could not be loaded.');
  expect(within(alert).queryByText('Not done')).toBeNull();
});

test('while a plan is being saved the athlete cannot be switched and no injury can be edited or saved', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const original = (global.fetch as jest.Mock).getMockImplementation()!;
  const { list, form } = await openStartOnWrist();
  (global.fetch as jest.Mock).mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/api/pilot/coach/return-to-training') && init?.method === 'POST') await gate;
    return original(url, init);
  });
  fireEvent.click(within(form).getByRole('button', { name: 'Save plan' }));
  // The answer must come back to this athlete and this list; an edit opened now would be saved without the plan.
  await waitFor(() => expect((screen.getByLabelText('Athlete') as HTMLSelectElement).disabled).toBe(true));
  for (const name of ['Edit', 'Entered in error']) {
    for (const button of within(list).getAllByRole('button', { name })) expect((button as HTMLButtonElement).disabled).toBe(true);
  }
  expect((screen.getByRole('button', { name: 'Record injury' }) as HTMLButtonElement).disabled).toBe(true);
  expect((within(list).getByRole('button', { name: 'Advance' }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { release(); await gate; });
  await waitFor(() => expect((screen.getByLabelText('Athlete') as HTMLSelectElement).disabled).toBe(false));
  expect((within(list).getAllByRole('button', { name: 'Edit' })[0] as HTMLButtonElement).disabled).toBe(false);
  expect(posts).toEqual([]);
});

test('an unknown start followed by a failed re-read stays "not known": it is never replaced by "Not done"', async () => {
  planPostReply = { status: 500, body: { error: 'Internal server error' } };
  const { form } = await openStartOnWrist();
  injuriesFail = true;
  await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save plan' })); });
  const alert = await screen.findByRole('alert');
  expect(within(alert).getByText('Not known')).toBeTruthy();
  expect(alert.textContent).toContain('it is not known whether the plan was saved');
  expect(alert.textContent).toContain('After that, the injuries could not be read again: Injuries could not be loaded.');
  expect(within(alert).queryByText('Not done')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Injuries' })).toBeNull();
});

test('Start is not offered on the injury whose edit is open, so a stale edit cannot be saved over a new plan', async () => {
  const list = await openAthlete();
  fireEvent.click(within(list).getAllByRole('button', { name: 'Edit' })[1]);
  const block = within(list).getAllByRole('region', { name: 'Return plan' })[1];
  expect(within(block).getByText('Save or cancel the edit of this injury before starting a return plan.')).toBeTruthy();
  expect(within(block).queryByRole('button', { name: 'Start a return plan' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(within(block).getByRole('button', { name: 'Start a return plan' })).toBeTruthy();
});

test('an active plan no listed injury links to is named on the injury with no plan', async () => {
  candidatesReply = { ...CANDIDATES, plans: [...CANDIDATES.plans, { plan_id: 'plan-9', triggering_event: 'knockout', event_date: '2026-07-04', earliest_return_date: null, status: 'active' }, { plan_id: 'plan-8', triggering_event: 'illness', event_date: '2026-06-01', earliest_return_date: null, status: 'cancelled' }] };
  const list = await openAthlete();
  const block = within(list).getAllByRole('region', { name: 'Return plan' })[1];
  // plan-1 is linked to the other injury and plan-8 is cancelled: only plan-9 is named.
  expect(within(block).getByText(/not linked to an injury listed here: Knockout 7\/4\/2026\. To use one/)).toBeTruthy();
});

test("switching athlete takes the first athlete's list down at once, and that athlete's late failure does not touch the second", async () => {
  let failA: () => void = () => {};
  const gateA = new Promise<void>((resolve) => { failA = resolve; });
  let releaseB: () => void = () => {};
  const gateB = new Promise<void>((resolve) => { releaseB = resolve; });
  let readsOfA = 0;
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/api/pilot/athletes/list')) {
      return { ok: true, json: async () => ({ items: [{ athlete_id: 'ath-1', full_name: 'A' }, { athlete_id: 'ath-2', full_name: 'B' }] }) };
    }
    if (init?.method === 'POST') return { ok: true, status: 200, json: async () => ({ ok: true, athlete_ids: ['ath-1', 'ath-2'] }) };
    if (u.includes('return-to-training')) return { ok: true, status: 200, json: async () => ({ ok: true, plans: RTT_PLANS }) };
    if (u.includes('athlete_id=ath-1')) {
      readsOfA += 1;
      if (readsOfA === 1) return { ok: true, json: async () => ({ ok: true, injuries: [PLAN_INJURY], candidates: CANDIDATES }) };
      await gateA;
      return { ok: false, status: 502, json: async () => { throw new Error('not json'); } };
    }
    if (u.includes('athlete_id=ath-2')) {
      await gateB;
      return { ok: true, json: async () => ({ ok: true, injuries: [], candidates: NO_PLANS }) };
    }
    throw new Error(`unexpected fetch ${u}`);
  }) as unknown as typeof fetch;

  render(<CoachInjuriesPage />);
  const select = await screen.findByLabelText('Athlete');
  await waitFor(() => expect((select as HTMLSelectElement).disabled).toBe(false));
  await act(async () => { fireEvent.change(select, { target: { value: 'ath-1' } }); });
  expect(await screen.findByText('Staff note: Ringside doctor stopped the bout.')).toBeTruthy();
  // Back to "choose", then A again (its second read hangs), then B.
  await act(async () => { fireEvent.change(select, { target: { value: 'ath-2' } }); });
  // B has not answered yet, and nothing of A's is on screen while we wait.
  expect(screen.queryByText('Staff note: Ringside doctor stopped the bout.')).toBeNull();
  expect(screen.queryByRole('region', { name: 'Injuries' })).toBeNull();
  await act(async () => { fireEvent.change(select, { target: { value: 'ath-1' } }); });
  await act(async () => { fireEvent.change(select, { target: { value: 'ath-2' } }); });
  await act(async () => { releaseB(); await gateB; });
  const list = await screen.findByRole('region', { name: 'Injuries' });
  expect(within(list).getByText('No injuries recorded for this athlete.')).toBeTruthy();
  // A's second read now fails. B is on screen: no alert, and B's list stays.
  await act(async () => { failA(); await gateA; });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(within(list).getByText('No injuries recorded for this athlete.')).toBeTruthy();
});

test('recording sends the full record with empty fields as null, then reloads', async () => {
  await openAthlete();
  fireEvent.change(screen.getByLabelText('Date of injury'), { target: { value: '2026-10-01' } });
  fireEvent.change(screen.getByLabelText('Body area'), { target: { value: 'knee' } });
  fireEvent.change(screen.getByLabelText('Training hold'), { target: { value: 'hold-1' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record injury' }));
  });
  expect(posts).toEqual([{
    action: 'record', athlete_id: 'ath-1', injury_date: '2026-10-01', body_area: 'knee', injury_type: 'other',
    context: 'training', reported_by: 'athlete', staff_note: null, expected_return_date: null, returned_on: null,
    linked_rtt_plan_id: null, linked_hold_id: 'hold-1', linked_clearance_status_id: null, linked_pain_report_id: null,
    request_key: expect.any(String),
  }]);
  expect(await screen.findByText('Injury recorded.')).toBeTruthy();
});

/** The line for an entry whose earlier press saved, after the form was changed (OVERWATCH: GO on #2457). */
const SAVED_NOT_CHANGE = 'The connection dropped, and the screen checked again: the injury record saved as an earlier Record injury press sent it. The change made after that was not saved.';

/** A newly listed injury holding exactly what the Record injury form sends for 2026-10-01 with defaults. */
function newRow(over: Record<string, unknown>) {
  return {
    injury_id: 'inj-new', injury_date: '2026-10-01', body_area: 'knee', injury_type: 'other', context: 'training',
    reported_by: 'athlete', staff_note: '', expected_return_date: null, returned_on: null, linked_rtt_plan_id: null,
    linked_hold_id: null, linked_clearance_status_id: null, linked_pain_report_id: null, plan_earliest_return_date: null,
    ...over,
  };
}

describe('one Record injury entry, one key (P3, lane SAVEFAIL-P3)', () => {
  /** Every record POST the page sends, the dropped ones too; `drop` decides which get no answer. */
  function watchRecords(drop: (n: number) => boolean, reply?: (n: number) => { status: number; body: unknown } | null) {
    const base = global.fetch as jest.Mock;
    const sent: Array<Record<string, unknown>> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/api/pilot/coach/injuries') && init?.method === 'POST' && JSON.parse(String(init.body)).action === 'record') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        sent.push(body);
        if (drop(sent.length)) throw new TypeError('Failed to fetch');
        const answer = reply?.(sent.length);
        if (answer) return { ok: answer.status < 300, status: answer.status, json: async () => answer.body };
      }
      return base(url, init);
    }) as unknown as typeof fetch;
    return sent;
  }

  async function fillAndRecord(day: string, area = 'knee') {
    fireEvent.change(screen.getByLabelText('Date of injury'), { target: { value: day } });
    fireEvent.change(screen.getByLabelText('Body area'), { target: { value: area } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record injury' }));
    });
  }

  /** The next read of the injury list fails (the screen cannot check); later reads answer. */
  function failNextInjuryRead() {
    const state = { armed: false };
    const watched = global.fetch as jest.Mock;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (state.armed && String(url).includes('/api/pilot/coach/injuries?athlete_id=ath-1')) {
        state.armed = false;
        throw new TypeError('Failed to fetch');
      }
      return watched(url, init);
    }) as unknown as typeof fetch;
    return state;
  }

  /** Start a return plan on the wrist; the plan route answers `reply`, and the list read after it is `injuries`. */
  async function startPlanOnWrist(list: HTMLElement, injuries: unknown[], reply: { status: number; body: unknown } = {
    status: 200, body: { ok: true, plan: NEW_PLAN, injury: { injury_id: 'inj-2', linked_rtt_plan_id: 'plan-2' } },
  }) {
    planPostReply = { ...reply, injuries };
    const block = within(list).getAllByRole('region', { name: 'Return plan' })[1];
    fireEvent.click(within(block).getByRole('button', { name: 'Start a return plan' }));
    const form = within(block).getByRole('form', { name: 'Start a return plan' });
    fireEvent.change(within(form).getByLabelText('Triggering event'), { target: { value: 'injury' } });
    fireEvent.change(within(form).getByLabelText('Medical clearance on file'), { target: { value: 'no' } });
    fireEvent.change(within(form).getByLabelText('Who set the rest period (rulebook, physician)'), { target: { value: 'Dr. Reyes' } });
    await act(async () => { fireEvent.click(within(form).getByRole('button', { name: 'Save plan' })); });
  }

  const WRIST_PLANNED = { ...WRIST, linked_rtt_plan_id: 'plan-2', expected_return_date: null };

  test('a press after a lost answer sends the same key, also with a field changed; the next entry gets a new key', async () => {
    await openAthlete();
    const sent = watchRecords((n) => n === 1);
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/the injury record did not save\. Try again\./)).toBeTruthy();
    // Pressed again, after changing a field: still the same entry, so the same key.
    await fillAndRecord('2026-10-01', 'wrist');
    expect(await screen.findByText('Injury recorded.')).toBeTruthy();
    // Confirmed saved: the form is empty again, and the next record is a new entry.
    await fillAndRecord('2026-10-02');
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(typeof sent[0].request_key).toBe('string');
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(sent[2].request_key).not.toBe(sent[0].request_key);
    expect(typeof sent[2].request_key).toBe('string');
  });

  test('a lost answer that the re-read shows saved ends the entry: the next record gets a new key', async () => {
    await openAthlete();
    const sent = watchRecords((n) => {
      if (n === 1) {
        injuriesReply = [...injuriesReply, {
          ...WRIST, injury_id: 'inj-new', injury_date: '2026-10-01', body_area: 'knee', injury_type: 'other',
          context: 'training', reported_by: 'athlete', staff_note: '',
        }];
        return true;
      }
      return false;
    });
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/the injury record saved\./)).toBeTruthy();
    await fillAndRecord('2026-10-03');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
  });

  test('starting an Edit, then Cancel, starts a new entry with a new key', async () => {
    const list = await openAthlete();
    const sent = watchRecords((n) => n === 1);
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/the injury record did not save\. Try again\./)).toBeTruthy();
    fireEvent.click(within(list).getAllByRole('button', { name: 'Edit' })[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await fillAndRecord('2026-10-01');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
  });

  test("the server says this entry's own key already recorded an injury, and the form was changed since: the earlier press is what saved, and the change is said not saved; the entry ends and the list is read again", async () => {
    await openAthlete();
    const reused = { status: 409, body: { error: 'This request was already used to record a different injury.', code: 'ATHLETE_INJURY_REQUEST_KEY_REUSED' } };
    const sent = watchRecords((n) => n === 1, (n) => (n === 2 ? reused : null));
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/the injury record did not save\. Try again\./)).toBeTruthy();
    const readsOf = () => (global.fetch as jest.Mock).mock.calls
      .filter(([url]) => String(url).includes('/api/pilot/coach/injuries?athlete_id=ath-1')).length;
    const readsBefore = readsOf();
    // The first press had landed; the coach changed a field and pressed again.
    await fillAndRecord('2026-10-01', 'wrist');
    expect(await screen.findByText(SAVED_NOT_CHANGE)).toBeTruthy();
    expect(screen.queryByText(/the injury record saved\./)).toBeNull();
    expect(screen.queryByText('This request was already used to record a different injury.')).toBeNull();
    await waitFor(() => expect(readsOf()).toBe(readsBefore + 1));
    // The entry ended: the form is empty, so that entry is never sent again under a new key.
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('');
    await fillAndRecord('2026-10-02');
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(sent[2].request_key).not.toBe(sent[0].request_key);
    expect(sent[2].injury_date).toBe('2026-10-02');
  });

  test("the server says this entry's own key already recorded an injury, with the form unchanged: it is said as saved, plainly", async () => {
    await openAthlete();
    const reused = { status: 409, body: { error: 'This request was already used to record a different injury.', code: 'ATHLETE_INJURY_REQUEST_KEY_REUSED' } };
    watchRecords((n) => n === 1, (n) => (n === 2 ? reused : null));
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/the injury record did not save\. Try again\./)).toBeTruthy();
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText('The connection dropped, and the screen checked again: the injury record saved.')).toBeTruthy();
    expect(screen.queryByText(SAVED_NOT_CHANGE)).toBeNull();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('');
  });

  test('two lost presses, the form changed between them: a re-read listing the FIRST press is a confirmed save, with the change said not saved', async () => {
    await openAthlete();
    const sent = watchRecords((n) => {
      // The first press landed, though its answer was lost and the list was not read yet.
      if (n === 2) injuriesReply = [...injuriesReply, newRow({ body_area: 'knee' })];
      return n <= 2;
    });
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/the injury record did not save\. Try again\./)).toBeTruthy();
    await fillAndRecord('2026-10-01', 'wrist');
    expect(await screen.findByText(SAVED_NOT_CHANGE)).toBeTruthy();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('');
    // The entry ended: the next record is a new entry with a new key.
    await fillAndRecord('2026-10-02');
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[1].request_key).toBe(sent[0].request_key);
    expect(sent[2].request_key).not.toBe(sent[0].request_key);
  });

  test('two lost presses, the form changed between them: a re-read listing the press just made says saved, plainly', async () => {
    await openAthlete();
    watchRecords((n) => {
      if (n === 2) injuriesReply = [...injuriesReply, newRow({ body_area: 'wrist' })];
      return n <= 2;
    });
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/the injury record did not save\. Try again\./)).toBeTruthy();
    await fillAndRecord('2026-10-01', 'wrist');
    expect(await screen.findByText('The connection dropped, and the screen checked again: the injury record saved.')).toBeTruthy();
    expect(screen.queryByText(SAVED_NOT_CHANGE)).toBeNull();
  });

  test('a new injury the entry cannot account for stays "not known" on every later press: it is never read as "did not save"', async () => {
    await openAthlete();
    const readsOf = () => (global.fetch as jest.Mock).mock.calls
      .filter(([url]) => String(url).includes('/api/pilot/coach/injuries?athlete_id=ath-1')).length;
    const sent = watchRecords((n) => {
      // Something new is listed that is not this entry's press as sent (another device, or a changed word).
      if (n === 1) injuriesReply = [...injuriesReply, newRow({ body_area: 'knee', staff_note: 'Written elsewhere.' })];
      return true;
    });
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/It is not known whether the injury record saved/)).toBeTruthy();
    const readsBefore = readsOf();
    await fillAndRecord('2026-10-01');
    await waitFor(() => expect(sent).toHaveLength(2));
    // The second press's own re-read has landed before the line is judged.
    await waitFor(() => expect(readsOf()).toBe(readsBefore + 1));
    await waitFor(() => expect(screen.getAllByText(/It is not known whether the injury record saved/)).toHaveLength(1));
    expect(screen.queryByText(/the injury record did not save/)).toBeNull();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('2026-10-01');
  });

  test('a lost press the screen could not check, then a Return plan save whose re-read lists it: the entry ends there, said as saved', async () => {
    const list = await openAthlete();
    const sent = watchRecords((n) => n === 1);
    failNextInjuryRead().armed = true;
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/It is not known whether the injury record saved, and the screen could not check\./)).toBeTruthy();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('2026-10-01');
    // A Return plan save on the wrist; the list read after it shows the knee entry recorded.
    await startPlanOnWrist(list, [PLAN_INJURY, WRIST_PLANNED, newRow({ body_area: 'knee' })]);
    expect(await screen.findByText('The connection dropped, and the screen checked again: the injury record saved.')).toBeTruthy();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('');
    await fillAndRecord('2026-10-02');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].request_key).not.toBe(sent[0].request_key);
  });

  test('a lost press the screen could not check, the form changed after it, then a Return plan re-read lists the press: the change is said not saved', async () => {
    const list = await openAthlete();
    watchRecords((n) => n === 1);
    failNextInjuryRead().armed = true;
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/It is not known whether the injury record saved, and the screen could not check\./)).toBeTruthy();
    // Changed, not pressed again.
    fireEvent.change(screen.getByLabelText('Body area'), { target: { value: 'wrist' } });
    await startPlanOnWrist(list, [PLAN_INJURY, WRIST_PLANNED, newRow({ body_area: 'knee' })]);
    expect(await screen.findByText(SAVED_NOT_CHANGE)).toBeTruthy();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('');
  });

  test('a later read does not take an injury listed before the first press as the entry, even one with the same fields', async () => {
    // Already on the list before the press: the same day, area and words as the press will send.
    injuriesReply = [PLAN_INJURY, WRIST, newRow({ injury_id: 'inj-old', body_area: 'knee' })];
    const list = await openAthlete();
    watchRecords((n) => n === 1);
    failNextInjuryRead().armed = true;
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/It is not known whether the injury record saved, and the screen could not check\./)).toBeTruthy();
    const readsOf = () => (global.fetch as jest.Mock).mock.calls
      .filter(([url]) => String(url).includes('/api/pilot/coach/injuries?athlete_id=ath-1')).length;
    const readsBefore = readsOf();
    await startPlanOnWrist(list, [PLAN_INJURY, WRIST_PLANNED, newRow({ injury_id: 'inj-old', body_area: 'knee' })]);
    await waitFor(() => expect(planPosts).toHaveLength(1));
    // The read after the plan save has landed, and the page has settled on it.
    await waitFor(() => expect(readsOf()).toBe(readsBefore + 1));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Record injury' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText('The connection dropped, and the screen checked again: the injury record saved.')).toBeNull();
    expect(screen.queryByText(SAVED_NOT_CHANGE)).toBeNull();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('2026-10-01');
  });

  test("a Return plan block's own refusal and the entry's confirmed save, from one read, are both said", async () => {
    const list = await openAthlete();
    watchRecords((n) => n === 1);
    failNextInjuryRead().armed = true;
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/It is not known whether the injury record saved, and the screen could not check\./)).toBeTruthy();
    await startPlanOnWrist(
      list,
      [PLAN_INJURY, { ...WRIST, linked_rtt_plan_id: 'plan-9', expected_return_date: null }, newRow({ body_area: 'knee' })],
      { status: 409, body: { error: 'This injury already has a return-to-training plan.', code: 'RTT_PLAN_ALREADY_LINKED' } },
    );
    // The page's own line carries both: the block's refusal, then the entry's save.
    await waitFor(() => expect(screen.getAllByRole('alert').some((a) => (a.textContent ?? '').includes('This injury already has a return-to-training plan.')
      && (a.textContent ?? '').includes('The connection dropped, and the screen checked again: the injury record saved.'))).toBe(true));
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('');
  });

  test('presses that differ only outside the six listed fields still count as a change: REUSED says the change was not saved', async () => {
    await openAthlete();
    const reused = { status: 409, body: { error: 'This request was already used to record a different injury.', code: 'ATHLETE_INJURY_REQUEST_KEY_REUSED' } };
    watchRecords((n) => n === 1, (n) => (n === 2 ? reused : null));
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/the injury record did not save\. Try again\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Expected back'), { target: { value: '2026-10-20' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record injury' }));
    });
    expect(await screen.findByText(SAVED_NOT_CHANGE)).toBeTruthy();
  });

  test('two lost presses that differ only in Expected back: a re-read listing the first says the change was not saved', async () => {
    await openAthlete();
    watchRecords((n) => {
      if (n === 2) injuriesReply = [...injuriesReply, newRow({ body_area: 'knee' })];
      return n <= 2;
    });
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/the injury record did not save\. Try again\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Expected back'), { target: { value: '2026-10-20' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record injury' }));
    });
    expect(await screen.findByText(SAVED_NOT_CHANGE)).toBeTruthy();
  });

  test('a staff note that differs only in spaces around it is not a change (the route trims it): REUSED is said as saved, plainly', async () => {
    await openAthlete();
    const reused = { status: 409, body: { error: 'This request was already used to record a different injury.', code: 'ATHLETE_INJURY_REQUEST_KEY_REUSED' } };
    watchRecords((n) => n === 1, (n) => (n === 2 ? reused : null));
    fireEvent.change(screen.getByLabelText('Staff note (what was reported or stated; staff only)'), { target: { value: 'Fell on it.' } });
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/the injury record did not save\. Try again\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Staff note (what was reported or stated; staff only)'), { target: { value: '  Fell on it.  ' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record injury' }));
    });
    expect(await screen.findByText('The connection dropped, and the screen checked again: the injury record saved.')).toBeTruthy();
    expect(screen.queryByText(SAVED_NOT_CHANGE)).toBeNull();
  });

  test('with no request key (no randomUUID), each press can record its own injury: only the press just made is looked for, and it is said as saved, plainly', async () => {
    const realUuid = globalThis.crypto.randomUUID;
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      await openAthlete();
      const sent = watchRecords((n) => {
        // Without a key both presses recorded their own injury.
        if (n === 2) injuriesReply = [...injuriesReply, newRow({ injury_id: 'inj-a', body_area: 'knee' }), newRow({ injury_id: 'inj-b', body_area: 'wrist' })];
        return true;
      });
      failNextInjuryRead().armed = true;
      await fillAndRecord('2026-10-01');
      expect(await screen.findByText(/It is not known whether the injury record saved, and the screen could not check\./)).toBeTruthy();
      await fillAndRecord('2026-10-01', 'wrist');
      expect(await screen.findByText('The connection dropped, and the screen checked again: the injury record saved.')).toBeTruthy();
      expect(screen.queryByText(SAVED_NOT_CHANGE)).toBeNull();
      expect(sent[0]).not.toHaveProperty('request_key');
    } finally {
      Object.defineProperty(globalThis.crypto, 'randomUUID', { value: realUuid, configurable: true });
    }
  });

  test('with no request key, a re-read that lists only an earlier, different press is "not known": the press just made may not have saved', async () => {
    const realUuid = globalThis.crypto.randomUUID;
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      await openAthlete();
      watchRecords((n) => {
        // Only the first press (knee) recorded an injury; the second (wrist) is not on the list.
        if (n === 2) injuriesReply = [...injuriesReply, newRow({ injury_id: 'inj-a', body_area: 'knee' })];
        return true;
      });
      failNextInjuryRead().armed = true;
      await fillAndRecord('2026-10-01');
      expect(await screen.findByText(/It is not known whether the injury record saved, and the screen could not check\./)).toBeTruthy();
      await fillAndRecord('2026-10-01', 'wrist');
      await waitFor(() => expect((screen.getByRole('button', { name: 'Record injury' }) as HTMLButtonElement).disabled).toBe(false));
      expect(screen.getByText(/It is not known whether the injury record saved/)).toBeTruthy();
      expect(screen.queryByText('The connection dropped, and the screen checked again: the injury record saved.')).toBeNull();
      expect(screen.queryByText(SAVED_NOT_CHANGE)).toBeNull();
      expect((screen.getByLabelText('Body area') as HTMLSelectElement).value).toBe('wrist');
    } finally {
      Object.defineProperty(globalThis.crypto, 'randomUUID', { value: realUuid, configurable: true });
    }
  });

  test('a field typed while a press is out is judged too: REUSED then says the change was not saved', async () => {
    await openAthlete();
    const reused = { status: 409, body: { error: 'This request was already used to record a different injury.', code: 'ATHLETE_INJURY_REQUEST_KEY_REUSED' } };
    watchRecords((n) => n === 1, (n) => {
      if (n !== 2) return null;
      // The fields stay open while the press is out: the coach changes one before the answer.
      fireEvent.change(screen.getByLabelText('Body area'), { target: { value: 'wrist' } });
      return reused;
    });
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/the injury record did not save\. Try again\./)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record injury' }));
    });
    expect(await screen.findByText(SAVED_NOT_CHANGE)).toBeTruthy();
  });

  test('a field typed while a press is out is judged too: a re-read listing the press says the change was not saved', async () => {
    await openAthlete();
    watchRecords((n) => {
      if (n === 1) {
        injuriesReply = [...injuriesReply, newRow({ body_area: 'knee' })];
        fireEvent.change(screen.getByLabelText('Body area'), { target: { value: 'wrist' } });
      }
      return n === 1;
    });
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(SAVED_NOT_CHANGE)).toBeTruthy();
  });

  test('with no request key, a later read listing two presses that each recorded an injury does not say the change was not saved', async () => {
    const realUuid = globalThis.crypto.randomUUID;
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
    try {
      const list = await openAthlete();
      watchRecords(() => true);
      const reads = failNextInjuryRead();
      reads.armed = true;
      await fillAndRecord('2026-10-01');
      expect(await screen.findByText(/It is not known whether the injury record saved, and the screen could not check\./)).toBeTruthy();
      reads.armed = true;
      await fillAndRecord('2026-10-01', 'wrist');
      await waitFor(() => expect(reads.armed).toBe(false));
      // Both presses recorded their own injury, and a Return plan save's read lists them.
      await startPlanOnWrist(list, [
        PLAN_INJURY, WRIST_PLANNED, newRow({ injury_id: 'inj-a', body_area: 'knee' }), newRow({ injury_id: 'inj-b', body_area: 'wrist' }),
      ]);
      await waitFor(() => expect(planPosts).toHaveLength(1));
      await waitFor(() => expect((screen.getByRole('button', { name: 'Record injury' }) as HTMLButtonElement).disabled).toBe(false));
      expect(screen.queryByText(SAVED_NOT_CHANGE)).toBeNull();
    } finally {
      Object.defineProperty(globalThis.crypto, 'randomUUID', { value: realUuid, configurable: true });
    }
  });

  test('Entered in error on a listed injury does not end the open Record entry: its form and its key stay (HOLDFORM-1, 4D-F2)', async () => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
    const list = await openAthlete();
    const sent = watchRecords((n) => n === 1);
    await fillAndRecord('2026-10-01');
    expect(await screen.findByText(/the injury record did not save\. Try again\./)).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(list).getAllByRole('button', { name: 'Entered in error' })[0]);
    });
    expect(await screen.findByText('Marked as entered in error.')).toBeTruthy();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('2026-10-01');
    // The retry is the same entry: an earlier press of it may have landed.
    await fillAndRecord('2026-10-01');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].request_key).toBe(sent[0].request_key);
    confirm.mockRestore();
  });

  test('an Edit sends no key: an update cannot make a second row', async () => {
    const list = await openAthlete();
    fireEvent.click(within(list).getAllByRole('button', { name: 'Edit' })[1]);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    });
    expect(posts).toHaveLength(1);
    expect(posts[0]).not.toHaveProperty('request_key');
  });
});

describe('a save that gets no answer reads again before it invites a retry (SAVEFAIL-2 P2)', () => {
  async function dropRecord(after: 'same' | 'saved' | 'fails') {
    await openAthlete();
    const base = global.fetch as jest.Mock;
    let dropped = false;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/api/pilot/coach/injuries') && init?.method === 'POST' && JSON.parse(String(init.body)).action === 'record') {
        dropped = true;
        if (after === 'saved') {
          injuriesReply = [...injuriesReply, {
            ...WRIST, injury_id: 'inj-new', injury_date: '2026-10-01', body_area: 'knee', injury_type: 'other',
            context: 'training', reported_by: 'athlete', staff_note: '',
          }];
        }
        throw new TypeError('Failed to fetch');
      }
      if (dropped && after === 'fails' && u.includes('/api/pilot/coach/injuries?athlete_id=ath-1')) throw new TypeError('Failed to fetch');
      return base(url, init);
    }) as unknown as typeof fetch;
    fireEvent.change(screen.getByLabelText('Date of injury'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('Body area'), { target: { value: 'knee' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Record injury' }));
    });
  }

  test('nothing new on the list: it did not save, try again, and the form is kept', async () => {
    await dropRecord('same');
    expect(await screen.findByText(/the injury record did not save\. Try again\./)).toBeTruthy();
    expect(screen.queryByText(/connection failed/)).toBeNull();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('2026-10-01');
  });

  test('the record is on the list: it saved', async () => {
    await dropRecord('saved');
    expect(await screen.findByText(/the injury record saved\./)).toBeTruthy();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('');
  });

  test('the list cannot be read again: could not check, and the form is kept', async () => {
    await dropRecord('fails');
    expect(await screen.findByText(/It is not known whether the injury record saved, and the screen could not check\./)).toBeTruthy();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('2026-10-01');
  });
});

test("a refusal is shown in the server's words", async () => {
  postReply = { status: 400, body: { error: 'returnedOn cannot be before injuryDate.' } };
  await openAthlete();
  fireEvent.change(screen.getByLabelText('Date of injury'), { target: { value: '2026-10-01' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Record injury' }));
  });
  expect(await screen.findByText('returnedOn cannot be before injuryDate.')).toBeTruthy();
});

test('editing loads the injury and sends the whole record as an update', async () => {
  const list = await openAthlete();
  fireEvent.click(within(list).getAllByRole('button', { name: 'Edit' })[1]);
  fireEvent.change(screen.getByLabelText('Returned on'), { target: { value: '2026-08-12' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  });
  expect(posts).toEqual([{
    action: 'update', injury_id: 'inj-2', injury_date: '2026-08-01', body_area: 'wrist', injury_type: 'sprain_strain',
    context: 'training', reported_by: 'athlete', staff_note: null, expected_return_date: '2026-08-10',
    returned_on: '2026-08-12', linked_rtt_plan_id: null, linked_hold_id: null, linked_clearance_status_id: null,
    linked_pain_report_id: null,
  }]);
});

test('linking a plan empties and disables the expected-return date', async () => {
  await openAthlete();
  fireEvent.change(screen.getByLabelText('Expected back'), { target: { value: '2026-10-20' } });
  fireEvent.change(screen.getByLabelText('Return-to-training plan'), { target: { value: 'plan-1' } });
  expect((screen.getByLabelText('Expected back') as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByLabelText('Expected back') as HTMLInputElement).value).toBe('');
});

test('entered in error asks first, and sends nothing when declined', async () => {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  const list = await openAthlete();
  fireEvent.click(within(list).getAllByRole('button', { name: 'Entered in error' })[0]);
  expect(posts).toEqual([]);
  await act(async () => {
    fireEvent.click(within(list).getAllByRole('button', { name: 'Entered in error' })[0]);
  });
  expect(posts).toEqual([{ action: 'mark_entered_in_error', injury_id: 'inj-1' }]);
  confirm.mockRestore();
});

test('an athlete with no injuries says so', async () => {
  injuriesReply = [];
  const list = await openAthlete();
  expect(within(list).getByText('No injuries recorded for this athlete.')).toBeTruthy();
});

test("a reply for an athlete no longer selected is dropped, so one child's injuries never show under another's name", async () => {
  let releaseA: () => void = () => {};
  const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/api/pilot/athletes/list')) {
      return { ok: true, json: async () => ({ items: [{ athlete_id: 'ath-1', full_name: 'A' }, { athlete_id: 'ath-2', full_name: 'B' }] }) };
    }
    if (init?.method === 'POST') {
      return { ok: true, status: 200, json: async () => ({ ok: true, athlete_ids: ['ath-1', 'ath-2'] }) };
    }
    if (u.includes('athlete_id=ath-1')) {
      await gateA;
      return { ok: true, json: async () => ({ ok: true, injuries: [PLAN_INJURY], candidates: CANDIDATES }) };
    }
    if (u.includes('athlete_id=ath-2')) {
      return { ok: true, json: async () => ({ ok: true, injuries: [], candidates: CANDIDATES }) };
    }
    throw new Error(`unexpected fetch ${u}`);
  }) as unknown as typeof fetch;

  render(<CoachInjuriesPage />);
  const select = await screen.findByLabelText('Athlete');
  await waitFor(() => expect((select as HTMLSelectElement).disabled).toBe(false));
  await act(async () => { fireEvent.change(select, { target: { value: 'ath-1' } }); });
  await act(async () => { fireEvent.change(select, { target: { value: 'ath-2' } }); });
  const list = await screen.findByRole('region', { name: 'Injuries' });
  await act(async () => { releaseA(); await gateA; });
  expect(within(list).getByText('No injuries recorded for this athlete.')).toBeTruthy();
  expect(within(list).queryByText('A clinician stated it')).toBeNull();
});

test('the athlete cannot be switched while a save is in flight', async () => {
  let releasePost: () => void = () => {};
  const gate = new Promise<void>((resolve) => { releasePost = resolve; });
  const original = (global.fetch as jest.Mock).getMockImplementation()!;
  await openAthlete();
  (global.fetch as jest.Mock).mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { await gate; return { ok: true, status: 200, json: async () => ({ ok: true }) }; }
    return original(url, init);
  });
  fireEvent.change(screen.getByLabelText('Date of injury'), { target: { value: '2026-10-01' } });
  fireEvent.click(screen.getByRole('button', { name: 'Record injury' }));
  await waitFor(() => expect((screen.getByLabelText('Athlete') as HTMLSelectElement).disabled).toBe(true));
  await act(async () => { releasePost(); await gate; });
  await waitFor(() => expect((screen.getByLabelText('Athlete') as HTMLSelectElement).disabled).toBe(false));
});

test('a linked record older than the offered choices still shows as linked, and stays linked on save', async () => {
  injuriesReply = [{ ...WRIST, linked_hold_id: 'hold-old', linked_pain_report_id: 'pain-old' }];
  const list = await openAthlete();
  fireEvent.click(within(list).getByRole('button', { name: 'Edit' }));
  const hold = screen.getByLabelText('Training hold') as HTMLSelectElement;
  expect(hold.value).toBe('hold-old');
  expect(hold.selectedOptions[0].textContent).toBe('Linked record (older)');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
  expect(posts[0]).toMatchObject({ linked_hold_id: 'hold-old', linked_pain_report_id: 'pain-old' });
});

test('a failed save is shown as an alert, not in the same voice as a success', async () => {
  postReply = { status: 403, body: { error: 'Forbidden: coach is not assigned to athlete' } };
  await openAthlete();
  fireEvent.change(screen.getByLabelText('Date of injury'), { target: { value: '2026-10-01' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record injury' })); });
  expect(within(await screen.findByRole('alert')).getByText('Forbidden: coach is not assigned to athlete')).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
});

test('a load that fails is an alert, never "No injuries recorded"', async () => {
  const original = (global.fetch as jest.Mock).getMockImplementation()!;
  (global.fetch as jest.Mock).mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).includes('athlete_id=')) return { ok: true, json: async () => { throw new Error('not json'); } };
    return original(url, init);
  });
  render(<CoachInjuriesPage />);
  const select = await screen.findByLabelText('Athlete');
  await waitFor(() => expect((select as HTMLSelectElement).disabled).toBe(false));
  await act(async () => { fireEvent.change(select, { target: { value: 'ath-1' } }); });
  expect(within(await screen.findByRole('alert')).getByText('Injuries could not be loaded.')).toBeTruthy();
  expect(screen.queryByText('No injuries recorded for this athlete.')).toBeNull();
  expect(screen.queryByText('Loading injuries...')).toBeNull();
});

test("a hold's time stamp is shown as the gym's day, not UTC's", async () => {
  await openAthlete();
  const hold = within(screen.getByLabelText('Training hold')).getByRole('option', { name: /Contact only/ });
  expect(hold.textContent).toBe('Contact only 9/1/2026 (active)');
});

test('the picker offers only athletes the injury route will open for this coach', async () => {
  render(<CoachInjuriesPage />);
  const select = await screen.findByLabelText('Athlete');
  await waitFor(() => expect((select as HTMLSelectElement).disabled).toBe(false));
  expect(options('Athlete')).toEqual(['', 'ath-1']);
});

test('a coach who coaches or covers nobody is told so, and the roster ids were sent to be checked', async () => {
  accessibleReply = [];
  render(<CoachInjuriesPage />);
  expect(await screen.findByRole('option', { name: 'No athletes in your gym' })).toBeTruthy();
  const check = (global.fetch as jest.Mock).mock.calls.find(([, init]) => init?.method === 'POST');
  expect(JSON.parse(String(check?.[1].body))).toEqual({ action: 'accessible_athletes', athlete_ids: ['ath-1', 'ath-x'] });
});

test("a pain report is offered by its score only, with no severity word (#1528)", async () => {
  candidatesReply = {
    ...CANDIDATES,
    painReports: [
      // 01:30 UTC on 9/3 is the evening of 9/2 at the gym.
      { near_miss_id: 'pain-1', severity: 'high', pain_score: 6, created_at: '2026-09-03 01:30:00+00' },
      { near_miss_id: 'pain-2', severity: 'moderate', pain_score: null, created_at: '2026-09-04 14:00:00+00' },
    ],
  };
  await openAthlete();

  const picker = screen.getByLabelText("Athlete's pain report");
  const labels = within(picker).getAllByRole('option').map((o) => o.textContent);
  expect(labels).toEqual(['None', '6/10 9/2/2026', 'No score 9/4/2026']);
  for (const label of labels) expect(label).not.toMatch(/\b(low|moderate|high|critical)\b/i);
  expect((within(picker).getByRole('option', { name: '6/10 9/2/2026' }) as HTMLOptionElement).value).toBe('pain-1');

  // Control: a record that is not a pain report still reads by its word.
  expect(within(screen.getByLabelText('Training hold')).getByRole('option', { name: /Contact only/ }).textContent)
    .toBe('Contact only 9/1/2026 (active)');
});

// Lane AS-5 (S2-3 A): what Athlete Safety adds around the Injury Record.
describe('Athlete Safety (lane AS-5)', () => {
  const scrolled: Element[] = [];
  const original = Element.prototype.scrollIntoView;

  beforeEach(() => {
    scrolled.length = 0;
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolled.push(this);
    };
  });

  afterEach(() => {
    Element.prototype.scrollIntoView = original;
    window.history.replaceState(null, '', '/');
    takeArrivalAthlete(ATHLETE_SAFETY_PAGE);
    takeArrivalAthlete(CLEARANCE_BOARD_PAGE);
    takeArrivalAthlete(DECISION_LOOP_PAGE);
  });

  test('the page is Athlete Safety; its three sections show once an athlete is chosen, each for that athlete', async () => {
    render(<CoachInjuriesPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Athlete Safety' })).toBeTruthy();
    await screen.findByLabelText('Athlete');
    expect(screen.queryByRole('heading', { name: 'Injury Record' })).toBeNull();
    expect(screen.queryByTestId('restrictions-panel')).toBeNull();
    cleanup();

    await openAthlete();
    for (const [name, id] of [['Injury Record', 'injury-record'], ['Medical Restrictions', 'medical-restrictions'], ["Post to the Family's Page", 'post-to-family']]) {
      expect(screen.getByRole('heading', { level: 2, name }).closest('section')?.id).toBe(id);
    }
    expect(screen.getByTestId('restrictions-panel').getAttribute('data-athlete')).toBe('ath-1');
    expect(screen.getByTestId('family-notes').getAttribute('data-athlete')).toBe('ath-1');
  });

  test('"Find an athlete" narrows the pick and says how many match; the athlete already chosen stays offered', async () => {
    accessibleReply = ['ath-1', 'ath-x'];
    render(<CoachInjuriesPage />);
    const find = (await screen.findByLabelText('Find an athlete')) as HTMLInputElement;
    expect(find.classList.contains('input--kiosk')).toBe(true);
    // `.select` alone is floored at 46px unlayered, under the kiosk 55px.
    expect(screen.getByLabelText('Athlete').classList.contains('input--kiosk')).toBe(true);
    expect(screen.getByText('2 athletes.')).toBeTruthy();

    fireEvent.change(find, { target: { value: 'jord' } });
    expect(options('Athlete')).toEqual(['', 'ath-1']);
    expect(screen.getByText('1 of 2 athletes match.').getAttribute('aria-live')).toBe('polite');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    });
    fireEvent.change(find, { target: { value: 'nobody' } });
    expect(options('Athlete')).toEqual(['', 'ath-1']);
    expect(screen.getByText('0 of 2 athletes match.')).toBeTruthy();
  });

  test('an athlete handed over is chosen when the list holds them; otherwise, or for another page, nobody is', async () => {
    handOffArrivalAthlete('ath-1', ATHLETE_SAFETY_PAGE);
    render(<CoachInjuriesPage />);
    await screen.findByRole('region', { name: 'Injuries' });
    expect((screen.getByLabelText('Athlete') as HTMLSelectElement).value).toBe('ath-1');
    cleanup();

    // ath-x is in the gym roster but not in the list this person may open.
    handOffArrivalAthlete('ath-x', ATHLETE_SAFETY_PAGE);
    render(<CoachInjuriesPage />);
    const select = (await screen.findByLabelText('Athlete')) as HTMLSelectElement;
    await waitFor(() => expect(select.disabled).toBe(false));
    await act(async () => {
      await Promise.resolve();
    });
    expect(select.value).toBe('');
    // Nothing is read or shown for an athlete the list does not hold.
    expect(screen.queryByRole('heading', { name: 'Injury Record' })).toBeNull();
    const urls = (global.fetch as unknown as jest.Mock).mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes('ath-x') && !u.includes('/athletes/list'))).toBe(false);
    cleanup();

    handOffArrivalAthlete('ath-1');
    render(<CoachInjuriesPage />);
    const again = (await screen.findByLabelText('Athlete')) as HTMLSelectElement;
    await waitFor(() => expect(again.disabled).toBe(false));
    expect(again.value).toBe('');
  });

  test('the family link and the Clearance Board link hand this athlete to their page, on a plain click only, with no id in an address', async () => {
    await openAthlete();
    const family = screen.getByRole('link', { name: "Post to the Family's Page" });
    expect(family.getAttribute('href')).toBe('/coach/decision-loop#post-to-family');
    fireEvent.click(family, { ctrlKey: true });
    expect(takeArrivalAthlete(DECISION_LOOP_PAGE)).toBeNull();
    fireEvent.click(family);
    expect(takeArrivalAthlete(DECISION_LOOP_PAGE)).toBe('ath-1');

    const board = screen.getByRole('link', { name: 'Clearance Board' });
    expect(board.getAttribute('href')).toBe('/coach/sports-medicine');
    fireEvent.click(board);
    expect(takeArrivalAthlete(CLEARANCE_BOARD_PAGE)).toBe('ath-1');

    for (const link of screen.getAllByRole('link')) {
      expect(link.getAttribute('href')).not.toContain('ath-1');
    }
  });

  test('an old address opens its section: once the athlete is chosen and the injuries are read, the page scrolls there once', async () => {
    window.history.replaceState(null, '', '/coach/athlete-safety#medical-restrictions');
    await openAthlete();
    await waitFor(() => expect(scrolled).toHaveLength(1));
    expect(scrolled[0].id).toBe('medical-restrictions');

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: '' } });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-1' } });
    });
    await screen.findByRole('region', { name: 'Injuries' });
    expect(scrolled).toHaveLength(1);
  });

  test('the scroll to an old address\'s section waits until the injuries are read, so the list above is in place', async () => {
    window.history.replaceState(null, '', '/coach/athlete-safety#medical-restrictions');
    const base = global.fetch;
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/coach/injuries?athlete_id=ath-1')) await held;
      return (base as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
    }) as unknown as typeof fetch;
    render(<CoachInjuriesPage />);
    const select = (await screen.findByLabelText('Athlete')) as HTMLSelectElement;
    await waitFor(() => expect(select.disabled).toBe(false));
    await act(async () => {
      fireEvent.change(select, { target: { value: 'ath-1' } });
    });
    expect(screen.getByTestId('restrictions-panel')).toBeTruthy();
    expect(scrolled).toEqual([]);
    await act(async () => {
      release();
      await held;
    });
    await waitFor(() => expect(scrolled).toHaveLength(1));
    expect(scrolled[0].id).toBe('medical-restrictions');
  });

  test('the Injury Record\'s old address opens the page at the pick: the page is not scrolled to it', async () => {
    window.history.replaceState(null, '', '/coach/athlete-safety#injury-record');
    await openAthlete();
    await act(async () => {
      await Promise.resolve();
    });
    expect(scrolled).toEqual([]);
  });

  test('each section names the athlete under its heading, so the athlete is named wherever the page opens', async () => {
    await openAthlete();
    for (const id of ['injury-record', 'medical-restrictions', 'post-to-family']) {
      const heading = document.getElementById(id)?.querySelector('h2');
      expect(heading?.nextElementSibling?.textContent).toBe('Jordan Doe');
    }
  });

  // Tablet review: text straight on the clinic wall photo does not read.
  test('the pick and each section\'s heading and intro sit on a mat, not on the wall', async () => {
    await openAthlete();
    const onMat = (element: Element) => element.closest('.mat-leather') !== null;
    expect(onMat(screen.getByLabelText('Find an athlete'))).toBe(true);
    expect(onMat(screen.getByText('1 athlete.'))).toBe(true);
    expect(onMat(screen.getByLabelText('Athlete'))).toBe(true);
    for (const name of ['Injury Record', 'Medical Restrictions', "Post to the Family's Page"]) {
      expect(onMat(screen.getByRole('heading', { level: 2, name }))).toBe(true);
    }
    expect(onMat(screen.getByText(/^Record what the athlete, a parent/))).toBe(true);
    expect(onMat(screen.getByText(/^USA Boxing medical restrictions:/))).toBe(true);
    // The form's heading sits under the Injury Record's.
    expect(screen.getByRole('heading', { level: 3, name: 'Record an injury' })).toBeTruthy();
  });

  // The Medical Restrictions page's roster failure, kept (its page test on main).
  test('a roster that will not load says "Not loaded" at the gym-floor size, and offers no pick', async () => {
    const base = global.fetch;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/athletes/list')) return { ok: false, status: 500, json: async () => ({}) };
      return (base as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
    }) as unknown as typeof fetch;
    render(<CoachInjuriesPage />);
    const message = await screen.findByText('Your roster could not be loaded. Reload to try again.');
    // Gym-floor size (OD-2026-11-17-009 ruling 4): .alert-* are fixed sizes the kiosk floor does not reach.
    expect(message.getAttribute('style')).toContain('font-size: var(--t-md)');
    expect(screen.getByText('Not loaded').getAttribute('style')).toContain('font-size: var(--t-md)');
    expect(screen.queryByLabelText('Athlete')).toBeNull();
    expect(screen.queryByLabelText('Find an athlete')).toBeNull();
    expect(screen.queryByText('Loading roster...')).toBeNull();
  });

  test('a failed injury read is said at the gym-floor size too, as "Not done"', async () => {
    injuriesFail = true;
    render(<CoachInjuriesPage />);
    const select = (await screen.findByLabelText('Athlete')) as HTMLSelectElement;
    await waitFor(() => expect(select.disabled).toBe(false));
    await act(async () => {
      fireEvent.change(select, { target: { value: 'ath-1' } });
    });
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('Not done').getAttribute('style')).toContain('font-size: var(--t-md)');
    expect(within(alert).getByText('Injuries could not be loaded.').getAttribute('style')).toContain('font-size: var(--t-md)');
  });

  // AS5-2b (Overwatch Q-3 = A on #2030; Q-B2 and Q-B4 = A on #2041).
  describe('the Training Hold section', () => {
    const section = () => document.getElementById('training-hold') as HTMLElement;
    const UNREAD = 'Training hold could not be read just now. Unknown is not “no hold” — check again before making a call that depends on it.';

    test('it is the first section after the pick, names the athlete, and shows nothing for an athlete with no hold', async () => {
      await openAthlete();
      expect([...document.querySelectorAll('section[id]')].map((s) => s.id))
        .toEqual(['training-hold', 'injury-record', 'medical-restrictions', 'post-to-family']);
      await waitFor(() => expect(section().getAttribute('aria-busy')).toBe('false'));
      expect(within(section()).getByRole('heading', { level: 2, name: 'Training Hold' }).nextElementSibling?.textContent).toBe('Jordan Doe');
      expect(section().closest('.mat-leather')).not.toBeNull();
      expect(section().querySelector('[data-refusal-stamp]')).toBeNull();
      expect(within(section()).queryByText(UNREAD)).toBeNull();
    });

    test('an active hold is shown in the board\'s words, read only: nothing here places or lifts', async () => {
      holdsReply = { ok: true, holds: [HOLD] };
      await openAthlete();
      const stamp = await within(section()).findByText('TRAINING HOLD');
      expect(stamp.closest('[data-refusal-stamp="training_hold"]')).not.toBeNull();
      expect(within(section()).getByText('Active Training Hold — all training')).toBeTruthy();
      expect(within(section()).getByText('Rest until the doctor has seen your wrist.')).toBeTruthy();
      expect(within(section()).getByText('Lifts when: A note from the doctor.')).toBeTruthy();
      // The hold's brass mark, never the medical-stop mark (OW25-48 A): a hold is not a medical stop.
      expect(stamp.closest('.stamp')?.className).toBe('stamp stamp--brass stamp--flat stamp--kiosk');
      expect(section().outerHTML).not.toMatch(/locked|critical|danger/);
      // Placing and lifting are the Clearance Board's.
      expect(within(section()).queryAllByRole('button')).toEqual([]);
      expect(within(section()).queryAllByRole('textbox')).toEqual([]);
      expect(section().textContent).not.toMatch(/Lift this hold|Lift note|Place hold|only an organization admin can lift/);
      const sent = (global.fetch as unknown as jest.Mock).mock.calls
        .filter(([u]) => String(u).includes('/api/pilot/training-holds'));
      expect(sent.map(([u, init]) => [String(u).split('/api/pilot/')[1], init?.method]))
        .toEqual([['training-holds?athlete_id=ath-1&status=active', 'GET']]);
    });

    // REREAD-1 (20G-F5): the section reads again when the screen comes back into view.
    describe('re-reads on return', () => {
      async function comeBack() {
        jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        await act(async () => {
          document.dispatchEvent(new Event('visibilitychange'));
        });
      }
      afterEach(() => jest.restoreAllMocks());

      test.each([401, 403])('a refused clearance (%s) for one athlete, then another athlete: no late answer or refusal for the first is shown', async (status) => {
        accessibleReply = ['ath-1', 'ath-x'];
        const base = global.fetch;
        // Each clearance read, in the order sent, with the way to answer it.
        const asked: Array<{ athlete: string; answer: (code: number, effective?: string) => Promise<void> }> = [];
        global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
          const u = String(url);
          const athlete = /medical-status\?athleteId=(.+)$/.exec(u)?.[1];
          if (athlete) {
            return new Promise((resolve) => {
              asked.push({ athlete, answer: (code, effective) => act(async () => resolve({
                ok: code === 200, status: code, json: async () => evaluated({
                  ok: true, status: { athlete_id: athlete, status: effective, effective_at: '2026-09-01T14:00:00.000Z', expires_at: null }, effectiveStatus: effective,
                }),
              })) });
            });
          }
          if (u.includes('/training-holds?athlete_id=ath-x')) return { ok: true, status: 200, json: async () => ({ ok: true, holds: [] }) };
          if (u.includes('ath-x') && !u.includes('/athletes/list')) return { ok: false, status: 502, json: async () => ({}) };
          return (base as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
        }) as unknown as typeof fetch;
        const badge = () => section().querySelector('[data-clearance] .badge')?.textContent;
        const pick = (athlete: string) => act(async () => {
          fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: athlete } });
        });
        const refusal = /Your session has ended|Your account cannot read/;

        await openAthlete();
        await comeBack();
        await comeBack();
        await asked[2].answer(200, 'cleared');
        expect(badge()).toContain('cleared');
        // Three more, inside the 15 seconds after which an unanswered read changes the words by itself.
        for (let i = 0; i < 3; i += 1) await comeBack();
        expect(asked.map((read) => read.athlete)).toEqual(Array(6).fill('ath-1'));
        await asked[3].answer(status);
        expect(section().textContent).toMatch(refusal);

        await pick('ath-x');
        expect(asked[6].athlete).toBe('ath-x');
        expect(section().textContent).not.toMatch(refusal);
        // Before the second athlete's own answer: the first one's late "cleared" is not shown under this name.
        await asked[0].answer(200, 'cleared');
        expect(badge() ?? '').not.toContain('cleared');
        await asked[6].answer(200, 'pending');
        const shown = section().textContent;
        expect(badge()).toContain('pending');
        // After it: a late "cleared" and a late refusal for the first athlete change nothing, and ask nothing.
        await asked[1].answer(200, 'cleared');
        expect(section().textContent).toBe(shown);
        await asked[4].answer(status);
        expect(section().textContent).toBe(shown);
        expect(asked).toHaveLength(7);

        // Back on the first athlete: only the read sent now counts, not one still out from before.
        await pick('ath-1');
        expect(asked[7].athlete).toBe('ath-1');
        await asked[5].answer(200, 'cleared');
        expect(badge() ?? '').not.toContain('cleared');
        await asked[7].answer(200, 'not_cleared');
        expect(badge()).toContain('not cleared');
        expect(asked).toHaveLength(8);
      });

      test('a hold lifted or expired by someone else leaves the open section', async () => {
        holdsReply = { ok: true, holds: [HOLD] };
        await openAthlete();
        await within(section()).findByText('TRAINING HOLD');
        holdsReply = { ok: true, holds: [] };
        await comeBack();
        await waitFor(() => expect(within(section()).queryByText('TRAINING HOLD')).toBeNull());
      });

      test('a hold placed meanwhile appears on the open section', async () => {
        await openAthlete();
        await waitFor(() => expect(section().getAttribute('aria-busy')).toBe('false'));
        expect(within(section()).queryByText('TRAINING HOLD')).toBeNull();
        holdsReply = { ok: true, holds: [HOLD] };
        await comeBack();
        expect(await within(section()).findByText('TRAINING HOLD')).toBeTruthy();
      });

      test('a re-read that fails says unread, never "no hold"', async () => {
        holdsReply = { ok: true, holds: [HOLD] };
        await openAthlete();
        await within(section()).findByText('TRAINING HOLD');
        holdsStatus = 500;
        await comeBack();
        expect(await within(section()).findByText(UNREAD)).toBeTruthy();
      });
    });

    // REREAD-6 (21E-F4): a re-read with no answer never leaves the old hold or clearance up as current.
    describe('a re-read on return that gets no answer', () => {
      const CLEARED_NOW = { ok: true, status: { athlete_id: 'ath-1', status: 'cleared', effective_at: '2026-09-01T14:00:00.000Z', expires_at: null }, effectiveStatus: 'cleared' };
      const HOLD_SINCE = 'Training hold not checked since Oct 1, 2026, 11:00 AM.';
      const CLEARANCE_SINCE = 'Clearance not checked since Oct 1, 2026, 11:00 AM.';
      const badgeText = () => section().querySelector('.badge')?.textContent;
      const advance = async (ms: number) => {
        await act(async () => { jest.advanceTimersByTime(ms); });
        await act(async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); });
      };
      const comeBack = async () => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        await advance(0);
      };
      let answering: typeof fetch;
      /** From here on, reads whose address holds one of `parts` never answer, as on a dead network. */
      const silence = (...parts: string[]) => {
        global.fetch = jest.fn((url: string, init?: RequestInit) => (parts.some((part) => String(url).includes(part))
          ? new Promise<Response>((_resolve, reject) => { init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))); })
          : (answering as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init))) as unknown as typeof fetch;
      };

      beforeEach(async () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-10-01T15:00:00.000Z'));
        holdsReply = { ok: true, holds: [HOLD] };
        clearanceReply = CLEARED_NOW;
        answering = global.fetch;
        await openAthlete();
        await within(section()).findByText('TRAINING HOLD');
        expect(badgeText()).toBe('✓cleared');
        expect(section().textContent).not.toContain('not checked since');
        jest.setSystemTime(new Date('2026-10-01T17:00:00.000Z'));
      });
      afterEach(() => { jest.useRealTimers(); });

      test('both are said as unread after 15 seconds, with the time each was last answered; the next answer clears that', async () => {
        silence('/training-holds', '/medical-status');
        await comeBack();
        await advance(14_000);
        expect(badgeText()).toBe('✓cleared');
        await advance(1_000);
        expect(badgeText()).toBe('▲unavailable');
        expect(within(section()).queryByText('TRAINING HOLD')).toBeNull();
        expect(within(section()).getByText(UNREAD)).toBeTruthy();
        expect(within(section()).getByText(HOLD_SINCE)).toBeTruthy();
        expect(within(section()).getByText(CLEARANCE_SINCE)).toBeTruthy();

        global.fetch = answering;
        await comeBack();
        expect(within(section()).getByText('TRAINING HOLD')).toBeTruthy();
        expect(badgeText()).toBe('✓cleared');
        expect(section().textContent).not.toContain('not checked since');
      });

      test('one answered and one not: only the silent one is said as unread', async () => {
        silence('/medical-status');
        await comeBack();
        await advance(15_000);
        expect(badgeText()).toBe('▲unavailable');
        expect(within(section()).getByText(CLEARANCE_SINCE)).toBeTruthy();
        expect(within(section()).getByText('TRAINING HOLD')).toBeTruthy();
        expect(within(section()).queryByText(HOLD_SINCE)).toBeNull();
      });

      test('coming back again and again does not start the wait over', async () => {
        silence('/training-holds', '/medical-status');
        await comeBack();
        await advance(10_000);
        await comeBack();
        await advance(5_000);
        expect(badgeText()).toBe('▲unavailable');
        expect(within(section()).getByText(HOLD_SINCE)).toBeTruthy();
      });

      test('the time is the newest answer\'s, and a second silence gets its own 15 seconds', async () => {
        await comeBack(); // answered at 1:00 PM
        jest.setSystemTime(new Date('2026-10-01T18:00:00.000Z'));
        silence('/training-holds', '/medical-status');
        await comeBack();
        await advance(14_000);
        expect(badgeText()).toBe('✓cleared');
        expect(within(section()).getByText('TRAINING HOLD')).toBeTruthy();
        await advance(1_000);
        expect(within(section()).getByText('Training hold not checked since Oct 1, 2026, 1:00 PM.')).toBeTruthy();
        expect(within(section()).getByText('Clearance not checked since Oct 1, 2026, 1:00 PM.')).toBeTruthy();
      });

      test('a clock set back while a read is out does not restart the wait on each return', async () => {
        silence('/training-holds', '/medical-status');
        await comeBack();
        await advance(5_000);
        jest.setSystemTime(Date.now() - 3_000);
        await comeBack();
        await advance(5_000);
        jest.setSystemTime(Date.now() - 3_000);
        await comeBack();
        await advance(4_000);
        expect(badgeText()).toBe('✓cleared');
        await advance(1_000);
        expect(badgeText()).toBe('▲unavailable');
        expect(within(section()).queryByText('TRAINING HOLD')).toBeNull();
      });

      test('time the tablet slept with a read out counts toward the wait', async () => {
        silence('/training-holds', '/medical-status');
        await comeBack();
        jest.setSystemTime(Date.now() + 60_000); // only the wall clock moves on
        await comeBack();
        await advance(0);
        expect(badgeText()).toBe('▲unavailable');
        expect(within(section()).queryByText('TRAINING HOLD')).toBeNull();
      });

      test('an answer held while the tablet slept is dated from when it was asked, not from when the tablet woke', async () => {
        const releases: Array<() => void> = [];
        global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
          await new Promise<void>((resolve) => { releases.push(resolve); });
          return (answering as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
        }) as unknown as typeof fetch;
        await comeBack(); // asked at 1:00 PM
        jest.setSystemTime(new Date('2026-10-02T12:00:00.000Z'));
        releases.forEach((release) => release());
        await advance(0);
        silence('/training-holds', '/medical-status');
        await comeBack();
        await advance(15_000);
        expect(within(section()).getByText('Training hold not checked since Oct 1, 2026, 1:00 PM.')).toBeTruthy();
        expect(within(section()).getByText('Clearance not checked since Oct 1, 2026, 1:00 PM.')).toBeTruthy();
      });

      describe('with an end date passing', () => {
        const until = (expires: string) => ({ ...CLEARED_NOW, status: { ...CLEARED_NOW.status, expires_at: expires } });
        /** Replies to each clearance read in turn after `ms` (null: never); past the list, never. */
        const clearanceReplies = (...replies: Array<[number | null, unknown]>) => {
          let n = 0;
          global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
            if (!String(url).includes('/medical-status')) return (answering as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
            const [ms, body] = replies[n] ?? [null, null];
            n += 1;
            if (ms === null) return new Promise<Response>(() => undefined);
            const answer = evaluated(body);
            await new Promise<void>((resolve) => { setTimeout(resolve, ms); });
            return { ok: true, status: 200, json: async () => answer } as Response;
          }) as unknown as typeof fetch;
        };
        // 1:01 PM and 1:02 PM at the gym.
        const FIRST_END = '2026-10-01 17:01:00+00';
        const NEXT_END = '2026-10-01 17:02:00+00';
        beforeEach(async () => {
          clearanceReply = until(FIRST_END);
          await comeBack();
        });

        test('an end-date answer moves the time on, and the next silence says it', async () => {
          clearanceReplies([1_000, until(NEXT_END)]);
          await advance(60_000);
          await advance(1_000);
          expect(badgeText()).toBe('✓cleared');
          // Its own end date is asked about next, a minute on, with no answer.
          await advance(60_000);
          await advance(15_000);
          expect(badgeText()).toBe('▲unavailable');
          expect(within(section()).getByText('Clearance not checked since Oct 1, 2026, 1:01 PM.')).toBeTruthy();
        });

        test('a silent return read does not take down a newer end-date answer', async () => {
          await advance(55_000);
          clearanceReplies([null, null], [1_000, until('2026-12-01 17:00:00+00')]);
          await comeBack();
          await advance(5_000);
          await advance(1_000);
          await advance(15_000);
          expect(badgeText()).toBe('✓cleared');
        });

        test('a return read sent before the end date, answering late, does not put "cleared" back once the end-date read is overdue', async () => {
          await advance(55_000);
          clearanceReplies([25_000, until(FIRST_END)]);
          await comeBack(); // 5 seconds before the end date; answers 20 seconds after it
          await advance(5_000); // the end-date read goes out, and is never answered
          await advance(15_000);
          expect(badgeText()).toBe('▲unavailable');
          await advance(5_000);
          expect(badgeText()).toBe('▲unavailable');
          expect(within(section()).getByText('Clearance not checked since Oct 1, 2026, 1:00 PM.')).toBeTruthy();
        });

        test('nor when that late "cleared" carries a new end date; the end-date read then answers', async () => {
          await advance(55_000);
          clearanceReplies(
            [25_000, until('2026-12-01 17:00:00+00')],
            [30_000, { ...CLEARED_NOW, status: { ...CLEARED_NOW.status, status: 'not_cleared' }, effectiveStatus: 'not_cleared' }],
          );
          await comeBack();
          await advance(5_000);
          await advance(20_000);
          expect(badgeText()).toBe('▲unavailable');
          await advance(10_000);
          expect(badgeText()).toBe('✕not cleared');
        });

        const notCleared = { ...CLEARED_NOW, status: { ...CLEARED_NOW.status, status: 'not_cleared' }, effectiveStatus: 'not_cleared' };
        const noEnd = { ...CLEARED_NOW, status: { ...CLEARED_NOW.status, expires_at: null } };
        test.each([
          ['a later end date', until('2026-12-01 17:00:00+00')],
          ['no end date', noEnd],
        ])('an older "cleared" with %s does not cancel the end-date read already out: its "not cleared" is shown', async (_what, older) => {
          await advance(55_000);
          clearanceReplies([8_000, older], [10_000, notCleared]);
          await comeBack(); // answers 3 seconds after the end date
          await advance(5_000); // the end-date read goes out
          await advance(3_000);
          expect(badgeText()).toBe('✓cleared');
          await advance(7_000);
          expect(badgeText()).toBe('✕not cleared');
        });

        test.each([
          ['a later end date', until('2026-12-01 17:00:00+00')],
          ['no end date', noEnd],
        ])('nor its wait: with %s and that read silent, "cleared" is said as unread and asked about again', async (_what, older) => {
          await advance(55_000);
          clearanceReplies([8_000, older], [null, null], [1_000, notCleared]);
          await comeBack();
          await advance(5_000);
          await advance(3_000);
          expect(badgeText()).toBe('✓cleared');
          await advance(12_000);
          expect(badgeText()).toBe('▲unavailable');
          expect(within(section()).getByText('Clearance not checked since Oct 1, 2026, 1:00 PM.')).toBeTruthy();
          await advance(30_000);
          await advance(1_000);
          expect(badgeText()).toBe('✕not cleared');
        });

        test('an answer that is not "cleared" is not taken down by the silence of an end-date read already out', async () => {
          const lapsed = { ...until(FIRST_END), effectiveStatus: 'cleared_expired' };
          clearanceReplies([35_000, lapsed]);
          await advance(60_000);
          await advance(30_000); // a second end-date read goes out, and is never answered
          await advance(5_000);
          expect(badgeText()).toBe('▲clearance expired');
          await advance(60_000);
          expect(badgeText()).toBe('▲clearance expired');
        });

        test('nor by its failure', async () => {
          await advance(55_000);
          clearanceReplies([8_000, notCleared], [5_000, { ok: false }]);
          await comeBack();
          await advance(5_000); // the end-date read goes out
          await advance(3_000);
          expect(badgeText()).toBe('✕not cleared');
          await advance(2_000);
          expect(badgeText()).toBe('✕not cleared');
        });

        test('nor when that read fails after a minute', async () => {
          const lapsed = { ...until(FIRST_END), effectiveStatus: 'cleared_expired' };
          clearanceReplies([35_000, lapsed], [60_000, { ok: false }]);
          await advance(60_000);
          await advance(30_000);
          await advance(5_000);
          expect(badgeText()).toBe('▲clearance expired');
          await advance(60_000);
          expect(badgeText()).toBe('▲clearance expired');
        });

        test('but a newer answer from a read already out is shown: "expired", then "not cleared"', async () => {
          clearanceReplies([35_000, { ...until(FIRST_END), effectiveStatus: 'cleared_expired' }], [20_000, notCleared]);
          await advance(60_000);
          await advance(30_000);
          await advance(5_000);
          expect(badgeText()).toBe('▲clearance expired');
          await advance(15_000);
          expect(badgeText()).toBe('✕not cleared');
        });

        test.each([
          ['silence', null, null],
          ['failure', 5_000, { ok: false }],
        ])('that %s still counts against an older return read: it does not put "cleared" back', async (_what, ms, last) => {
          clearanceReplies([4_000, until('2026-10-01 17:01:10+00')], [11_000, notCleared], [25_000, noEnd], [ms, last]);
          await advance(58_000);
          await comeBack(); // answers at 62 with an end date of 70
          await advance(2_000); // the end-date read of 60 goes out; answers "not cleared" at 71
          await advance(2_000);
          await advance(3_000);
          await comeBack(); // at 65; answers "cleared" at 90
          await advance(5_000); // the end-date read of 70 goes out
          await advance(1_000);
          expect(badgeText()).toBe('✕not cleared');
          await advance(5_000);
          await advance(15_000);
          expect(badgeText()).not.toBe('✓cleared');
        });

        test('an older end-date read failing late does not lift what a newer silent one holds back', async () => {
          clearanceReplies([6_000, until('2026-10-01 17:01:10+00')], [26_000, { ok: false }], [31_000, until('2026-12-01 17:00:00+00')], [null, null]);
          await advance(56_000);
          await comeBack(); // answers at 62 with an end date of 70
          await advance(4_000); // the end-date read of 60 goes out; fails at 86
          await advance(2_000);
          await advance(4_000);
          await comeBack(); // at 66; answers "cleared" at 97
          await advance(4_000); // the end-date read of 70 goes out, and is never answered
          await advance(15_000);
          await advance(12_000);
          expect(badgeText()).toBe('▲unavailable');
        });

        // REREAD-6c: that "cleared" used to show for 13 seconds. It is now asked about once more first.
        test('after "expired" then a newer "cleared", a silent confirming read is said as unread, and "cleared" never shows', async () => {
          const lapsed = { ...until(FIRST_END), effectiveStatus: 'cleared_expired' };
          clearanceReplies([31_000, lapsed], [12_000, until('2026-12-01 17:00:00+00')]);
          await advance(60_000);
          await advance(20_000);
          await comeBack(); // answers at 32 seconds, after "expired" at 31 and the silent read sent at 30
          await advance(11_000);
          expect(badgeText()).toBe('▲clearance expired');
          await advance(1_000); // it lands, and the confirming read goes out, and is never answered
          expect(badgeText()).toBe('▲clearance expired');
          await advance(14_000);
          expect(badgeText()).toBe('▲clearance expired');
          await advance(1_000);
          expect(badgeText()).toBe('▲unavailable');
        });

        test('a tablet clock that ran ahead and is put right does not lock "cleared" out', async () => {
          clearanceReplies([null, null], [1_000, until(FIRST_END)]);
          await advance(60_000);
          await advance(15_000);
          expect(badgeText()).toBe('▲unavailable');
          jest.setSystemTime(new Date('2026-10-01T17:00:20.000Z')); // back to before the end date
          await comeBack();
          await advance(1_000);
          expect(badgeText()).toBe('✓cleared');
        });

        test('nor on a tablet whose clock runs ahead, where that read looks sent after the end date', async () => {
          await advance(62_000); // 2 seconds past the end date on this clock; the server's has not got there
          clearanceReplies([45_000, until(FIRST_END)]);
          await comeBack();
          await advance(28_000); // the next end-date read goes out, and is never answered
          await advance(15_000);
          expect(badgeText()).toBe('▲unavailable');
          await advance(2_000);
          expect(badgeText()).toBe('▲unavailable');
        });

        test('a clearance really extended is shown after a return on a slow network', async () => {
          clearanceReplies(...Array.from({ length: 40 }, (): [number, unknown] => [45_000, until('2026-12-01 17:00:00+00')]));
          await advance(60_000);
          await advance(10_000);
          await comeBack();
          // REREAD-6c: the return read answers at 55 seconds, while the end-date read sent at 30 is silent (limit 3 of
          // #3028), so it is that one's own answer, at 75, that shows.
          for (let step = 0; step < 12; step += 1) await advance(5_000);
          expect(badgeText()).toBe('▲unavailable');
          await advance(5_000);
          expect(badgeText()).toBe('✓cleared');
          for (let step = 0; step < 12; step += 1) await advance(5_000);
          expect(badgeText()).toBe('✓cleared');
        });

        test('that late return read still shows an answer that is not "cleared"', async () => {
          await advance(55_000);
          clearanceReplies([25_000, { ...CLEARED_NOW, status: { ...CLEARED_NOW.status, status: 'not_cleared' }, effectiveStatus: 'not_cleared' }]);
          await comeBack();
          await advance(20_000);
          expect(badgeText()).toBe('▲unavailable');
          await advance(5_000);
          expect(badgeText()).toBe('✕not cleared');
        });

        test('a "cleared" whose end date the page had not seen, answered after that date, is unread, and is asked about again', async () => {
          clearanceReply = CLEARED_NOW;
          await advance(1_000);
          await comeBack(); // no end date on screen now
          await advance(54_000);
          clearanceReplies([9_000, until(FIRST_END)], [1_000, { ...until(FIRST_END), effectiveStatus: 'cleared_expired' }]);
          await comeBack();
          await advance(9_000);
          expect(badgeText()).toBe('▲unavailable');
          await advance(30_000);
          await advance(1_000);
          expect(badgeText()).toBe('▲clearance expired');
        });

        test('reads that take 45 seconds are shown when the coach comes back every 60 seconds', async () => {
          const lapsed = { ...until(FIRST_END), effectiveStatus: 'cleared_expired' };
          clearanceReplies(...Array.from({ length: 40 }, (): [number, unknown] => [45_000, lapsed]));
          await advance(60_000);
          await advance(10_000);
          for (let i = 0; i < 3; i += 1) {
            await comeBack();
            for (let step = 0; step < 12; step += 1) await advance(5_000);
          }
          expect(badgeText()).toBe('▲clearance expired');
        });

        test('an older end-date read answering late over an overdue return read is shown when it is not "cleared"', async () => {
          clearanceReplies([25_000, { ...until(FIRST_END), effectiveStatus: 'cleared_expired' }]);
          await advance(60_000);
          await advance(5_000);
          await comeBack();
          await advance(15_000);
          expect(badgeText()).toBe('▲unavailable');
          await advance(5_000);
          expect(badgeText()).toBe('▲clearance expired');
        });

        test('a tablet whose clock runs ahead still shows the "cleared" the server gives when asked after the end date', async () => {
          clearanceReplies([1_000, until(FIRST_END)]);
          await advance(60_000);
          await advance(1_000);
          expect(badgeText()).toBe('✓cleared');
          expect(section().textContent).not.toContain('not checked since');
        });

        test('so is a "cleared" with a new end date from the newest end-date read, after its wait', async () => {
          clearanceReplies([25_000, until('2026-12-01 17:00:00+00')]);
          await advance(60_000);
          await advance(15_000);
          expect(badgeText()).toBe('▲unavailable');
          await advance(10_000);
          expect(badgeText()).toBe('✓cleared');
        });

        test.each([
          ['a later end date', until('2026-12-01 17:00:00+00')],
          ['no end date', noEnd],
        ])('an older end-date read answering "cleared" with %s, after a newer one has gone 15 seconds silent, is not shown', async (_what, older) => {
          clearanceReplies([50_000, older], [null, null], [1_000, notCleared]);
          await advance(60_000);
          await advance(30_000); // the second end-date read goes out, and is never answered
          await advance(15_000);
          await advance(5_000);
          expect(badgeText()).toBe('▲unavailable');
          await advance(9_000);
          expect(badgeText()).toBe('▲unavailable');
          // REREAD-6c: the second is given as long as the first took (50 seconds, to 80) before a third would overtake
          // it, so the third goes out at 90 and not at 60: the page went on asking.
          await advance(30_000);
          expect(badgeText()).toBe('▲unavailable');
          await advance(1_000);
          await advance(1_000);
          expect(badgeText()).toBe('✕not cleared');
        });

        test('end-date reads that each take 50 seconds, longer than their repeat, are still shown', async () => {
          const lapsed = { ...until(FIRST_END), effectiveStatus: 'cleared_expired' };
          clearanceReplies([50_000, lapsed], [50_000, lapsed], [50_000, lapsed]);
          await advance(60_000);
          await advance(30_000);
          await advance(15_000);
          expect(badgeText()).toBe('▲unavailable');
          await advance(5_000);
          expect(badgeText()).toBe('▲clearance expired');
        });

        test('an older end-date read answering late does not put "cleared" back once a newer return read is overdue', async () => {
          clearanceReplies([25_000, until('2026-12-01 17:00:00+00')]);
          await advance(60_000);
          await advance(5_000);
          await comeBack();
          await advance(15_000);
          expect(badgeText()).toBe('▲unavailable');
          await advance(5_000);
          await advance(0);
          expect(badgeText()).toBe('▲unavailable');
        });
      });

      test('a re-read that fails says since when, too', async () => {
        holdsStatus = 500;
        clearanceStatus = 500;
        await comeBack();
        expect(within(section()).getByText(HOLD_SINCE)).toBeTruthy();
        expect(within(section()).getByText(CLEARANCE_SINCE)).toBeTruthy();
      });
    });

    // The board's surface rule (owner decision 2026-08-15): what the athlete reads, and nothing else.
    test('only what the athlete reads is shown: no staff reason, category, lift note, account or hold id reaches the page', async () => {
      holdsReply = { ok: true, holds: [{ ...HOLD, ...STAFF_ONLY, hold_id: 'STAFF-ONLY-hold-id' }] };
      await openAthlete();
      await within(section()).findByText('TRAINING HOLD');
      // Text and attributes alike: nothing of the staff row is anywhere in the page.
      expect(document.body.innerHTML).not.toMatch(/STAFF-ONLY/);
    });

    test('a hold read still out never looks like no hold: no link is drawn until it settles, and after the wait it is said as unread', async () => {
      const base = global.fetch;
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        if (String(url).includes('/api/pilot/training-holds?athlete_id=ath-1')) {
          await held;
          return { ok: true, status: 200, json: async () => ({ ok: true, holds: [HOLD] }) };
        }
        return (base as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
      }) as unknown as typeof fetch;
      jest.useFakeTimers();
      try {
        await openAthlete();
        // Still out: the heading and the name, and nothing that a settled "no hold" shows --
        // not even the clearance, which has answered: a badge over an unread hold reads as "no hold".
        expect(section().getAttribute('aria-busy')).toBe('true');
        expect(section().querySelector('.badge')).toBeNull();
        expect(within(section()).queryByRole('link')).toBeNull();
        expect(within(section()).queryByText(UNREAD)).toBeNull();
        expect(screen.queryByRole('link', { name: 'Clearance Board' })).toBeNull();

        await act(async () => {
          jest.advanceTimersByTime(14_000);
        });
        expect(within(section()).queryByText(UNREAD)).toBeNull();
        await act(async () => {
          jest.advanceTimersByTime(1_000);
        });
        expect(within(section()).getByText(UNREAD)).toBeTruthy();
        expect(section().getAttribute('aria-busy')).toBe('false');
        expect(within(section()).getByRole('link', { name: 'Clearance Board' })).toBeTruthy();
        expect(section().querySelector('[data-refusal-stamp]')).toBeNull();

        // An answer that comes late is still this athlete's, and is shown.
        await act(async () => {
          release();
          await held;
        });
        expect(await within(section()).findByText('TRAINING HOLD')).toBeTruthy();
        expect(within(section()).queryByText(UNREAD)).toBeNull();
      } finally {
        jest.useRealTimers();
      }
    });

    test('a hold with no lift condition says so, in the board\'s words', async () => {
      holdsReply = { ok: true, holds: [{ ...HOLD, lift_condition_text: '' }] };
      await openAthlete();
      expect(await within(section()).findByText(
        'Lifts when: Not written down — all this athlete is told is to ask whoever placed the hold. Tell them what ends it.',
      )).toBeTruthy();
    });

    test.each<[string, () => void]>([
      ['the route refuses', () => { holdsStatus = 500; }],
      ['the answer does not say ok', () => { holdsReply = { holds: [] }; }],
      ['the answer carries another athlete\'s hold', () => { holdsReply = { ok: true, holds: [{ ...HOLD, athlete_id: 'ath-2' }] }; }],
      ['the answer carries a hold already lifted', () => { holdsReply = { ok: true, holds: [{ ...HOLD, status: 'lifted' }] }; }],
      ['the answer carries a hold with no sentence for the athlete', () => { holdsReply = { ok: true, holds: [{ ...HOLD, athlete_explanation: ' ' }] }; }],
    ])('a hold nobody could read is said as unread, never shown as no hold or as a hold: %s', async (_name, arrange) => {
      arrange();
      await openAthlete();
      expect(await within(section()).findByText(UNREAD)).toBeTruthy();
      expect(section().querySelector('[data-refusal-stamp]')).toBeNull();
      expect(section().textContent).not.toContain('Rest until the doctor');
      // The board's sentence, cut before the part about the board's own row (Q-B4 = A).
      expect(section().textContent).not.toMatch(/cannot be placed from this row/);
    });

    test('the Clearance Board link sits with the hold and opens the board on this athlete; with nobody chosen it is at the foot and hands nobody over', async () => {
      render(<CoachInjuriesPage />);
      await screen.findByLabelText('Athlete');
      const foot = screen.getByRole('link', { name: 'Clearance Board' });
      expect(foot.closest('section')).toBeNull();
      expect(foot.getAttribute('href')).toBe('/coach/sports-medicine');
      fireEvent.click(foot);
      expect(takeArrivalAthlete(CLEARANCE_BOARD_PAGE)).toBeNull();
      cleanup();

      await openAthlete();
      const links = screen.getAllByRole('link', { name: 'Clearance Board' });
      expect(links).toHaveLength(1);
      expect(links[0].closest('section')?.id).toBe('training-hold');
      expect(links[0].getAttribute('href')).toBe('/coach/sports-medicine');
      fireEvent.click(links[0], { ctrlKey: true });
      expect(takeArrivalAthlete(CLEARANCE_BOARD_PAGE)).toBeNull();
      fireEvent.click(links[0]);
      expect(takeArrivalAthlete(CLEARANCE_BOARD_PAGE)).toBe('ath-1');
    });

    test('one athlete\'s hold is never on screen under another\'s name: it is taken down the moment the pick changes', async () => {
      accessibleReply = ['ath-1', 'ath-x'];
      holdsReply = { ok: true, holds: [HOLD] };
      const base = global.fetch;
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.includes('/api/pilot/training-holds?athlete_id=ath-x')) {
          await held;
          return { ok: true, status: 200, json: async () => ({ ok: true, holds: [] }) };
        }
        if (u.includes('ath-x') && !u.includes('/athletes/list')) return { ok: false, status: 502, json: async () => ({}) };
        return (base as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
      }) as unknown as typeof fetch;

      await openAthlete();
      await within(section()).findByText('TRAINING HOLD');
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-x' } });
      });
      // ath-x's hold has not been read yet, and nothing of ath-1's is left up.
      expect(within(section()).getByRole('heading', { name: 'Training Hold' }).nextElementSibling?.textContent).toBe('Not Mine');
      expect(section().getAttribute('aria-busy')).toBe('true');
      expect(screen.queryByText('TRAINING HOLD')).toBeNull();
      expect(document.body.textContent).not.toContain('Rest until the doctor');
      // ath-1's clearance is taken down too.
      expect(section().querySelector('.badge')).toBeNull();
      await act(async () => {
        release();
        await held;
      });
      await waitFor(() => expect(section().getAttribute('aria-busy')).toBe('false'));
      expect(screen.queryByText('TRAINING HOLD')).toBeNull();
      // ath-x's own clearance read failed: it is said as unread, never as ath-1's "cleared".
      expect(section().querySelector('[data-clearance] .badge')?.textContent).toBe('▲unavailable');
    });

    test('nothing in the section is set below the gym-floor type size', async () => {
      holdsReply = { ok: true, holds: [HOLD] };
      await openAthlete();
      await within(section()).findByText('TRAINING HOLD');
      expect(section().querySelectorAll('[style*="font-size"]')).toHaveLength(0);
      expect(section().querySelector('.stamp')?.classList.contains('stamp--kiosk')).toBe(true);
    });

    // AS5-2b's last commit (Q-B1 = A on #2041): the clearance, read with the board's
    // read (components/clearanceReading.ts) and drawn with the board's badge and words
    // (Q-B4 = A), each cut before the part about the board's own form.
    describe('the clearance', () => {
      const CLEARANCE_UNREAD = 'Clearance could not be read just now. Unknown is not cleared — check again before making a call that depends on it.';
      const clearancePart = () => section().querySelector('[data-clearance]') as HTMLElement | null;
      const badge = () => clearancePart()?.querySelector('.badge') as HTMLElement | null;
      const row = (status: string) => ({ athlete_id: 'ath-1', status, effective_at: '2026-09-01T14:00:00.000Z', expires_at: null });

      test.each<[string, unknown, string, string, string | null]>([
        ['cleared', CLEARED, 'badge badge--cleared', '✓cleared', null],
        ['restricted', { ok: true, status: row('restricted'), effectiveStatus: 'restricted' }, 'badge badge--restricted', '▲restricted', null],
        ['pending', { ok: true, status: row('pending'), effectiveStatus: 'pending' }, 'badge badge--restricted', '▲pending', null],
        ['not cleared', { ok: true, status: row('not_cleared'), effectiveStatus: 'not_cleared' }, 'badge badge--locked', '✕not cleared', null],
      ])('a clearance on file shows the board\'s badge and the date it took effect: %s', async (_name, reply, className, text) => {
        clearanceReply = reply;
        await openAthlete();
        await waitFor(() => expect(badge()).not.toBeNull());
        expect(badge()?.className).toBe(className);
        expect(badge()?.textContent).toBe(text);
        expect(badge()?.querySelector('i')?.getAttribute('aria-hidden')).toBe('true');
        expect(clearancePart()?.textContent).toContain(`since ${formatGymDateNumeric('2026-09-01T14:00:00.000Z')}`);
        expect(clearancePart()?.textContent).not.toMatch(/No clearance record|passed its end date|could not be read/);
        // Read only: setting a clearance is the board's.
        expect(within(section()).queryAllByRole('button')).toEqual([]);
        expect(section().textContent).not.toMatch(/Set clearance status/);
      });

      test('no record on file is the board\'s "no record", one rung down from the medical stop, in the board\'s sentence cut before its form', async () => {
        clearanceReply = { ok: true, status: null, effectiveStatus: 'no_record' };
        await openAthlete();
        await waitFor(() => expect(badge()).not.toBeNull());
        expect(badge()?.className).toBe('badge badge--restricted');
        expect(badge()?.textContent).toBe('▲no record');
        expect(within(clearancePart() as HTMLElement).getByText('No clearance record on file.')).toBeTruthy();
        expect(section().textContent).not.toMatch(/A coach or the office sets one below/);
        expect(clearancePart()?.textContent).not.toMatch(/since/);
      });

      test('a clearance past its end date says so, with the date it ended, and is never "cleared"', async () => {
        clearanceReply = {
          ok: true,
          status: { athlete_id: 'ath-1', status: 'cleared', effective_at: '2026-06-01T14:00:00.000Z', expires_at: '2026-10-01 16:00:00+00' },
          effectiveStatus: 'cleared_expired',
        };
        await openAthlete();
        await waitFor(() => expect(badge()).not.toBeNull());
        expect(badge()?.className).toBe('badge badge--restricted');
        expect(badge()?.textContent).toBe('▲clearance expired');
        expect(clearancePart()?.textContent).toContain(`expired ${formatGymDateNumeric('2026-10-01T16:00:00+00:00')}`);
        expect(clearancePart()?.textContent).not.toMatch(/since/);
        expect(within(clearancePart() as HTMLElement).getByText('This clearance passed its end date, so it no longer counts.')).toBeTruthy();
      });

      test.each<[string, () => void]>([
        ['the route refuses', () => { clearanceStatus = 500; }],
        ['the answer does not say ok', () => { clearanceReply = { status: CLEARED.status, effectiveStatus: 'cleared' }; }],
        ['the row is another athlete\'s', () => { clearanceReply = { ...CLEARED, status: { ...CLEARED.status, athlete_id: 'ath-2' } }; }],
        ['the reading contradicts its own row', () => { clearanceReply = { ...CLEARED, effectiveStatus: 'not_cleared' }; }],
        ['the answer carries no reading', () => { clearanceReply = { ok: true, status: CLEARED.status }; }],
      ])('a clearance nobody could read is said as unread, never as cleared: %s', async (_name, arrange) => {
        arrange();
        await openAthlete();
        await waitFor(() => expect(badge()).not.toBeNull());
        expect(badge()?.className).toBe('badge badge--restricted');
        expect(badge()?.textContent).toBe('▲unavailable');
        expect(within(clearancePart() as HTMLElement).getByText(CLEARANCE_UNREAD)).toBeTruthy();
        expect(section().textContent).not.toMatch(/✓|\bsince\b/);
      });

      test('the medical-stop mark is the clearance badge\'s only: a hold beside a "not cleared" is still brass', async () => {
        clearanceReply = { ok: true, status: row('not_cleared'), effectiveStatus: 'not_cleared' };
        holdsReply = { ok: true, holds: [HOLD] };
        await openAthlete();
        await within(section()).findByText('TRAINING HOLD');
        expect(section().querySelectorAll('.badge--locked')).toHaveLength(1);
        expect(section().querySelector('.badge--locked')?.closest('[data-clearance]')).not.toBeNull();
        const holdPart = section().querySelector('[data-refusal-stamp="training_hold"]') as HTMLElement;
        expect(holdPart.outerHTML).not.toMatch(/locked|critical|danger/);
      });

      test('nothing is drawn until both reads have settled: a clearance still out holds back the hold, the badge and the link', async () => {
        holdsReply = { ok: true, holds: [HOLD] };
        const base = global.fetch;
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
          if (String(url).includes('/api/pilot/shadow/medical-status?athleteId=ath-1')) {
            const answer = evaluated(CLEARED);
            await held;
            return { ok: true, status: 200, json: async () => answer };
          }
          return (base as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
        }) as unknown as typeof fetch;
        await openAthlete();
        // Let the hold read answer: it has, and still nothing but the heading and the name is up.
        await act(async () => {
          await Promise.resolve();
        });
        const holdReads = (global.fetch as unknown as jest.Mock).mock.calls.filter(([u]) => String(u).includes('/api/pilot/training-holds'));
        expect(holdReads).toHaveLength(1);
        expect(section().getAttribute('aria-busy')).toBe('true');
        expect(section().querySelector('.badge')).toBeNull();
        expect(screen.queryByText('TRAINING HOLD')).toBeNull();
        expect(within(section()).queryByRole('link')).toBeNull();
        expect([...section().children].map((child) => child.textContent)).toEqual(['Training Hold', 'Jordan Doe']);
        await act(async () => {
          release();
          await held;
        });
        await waitFor(() => expect(section().getAttribute('aria-busy')).toBe('false'));
        expect(badge()?.textContent).toBe('✓cleared');
        expect(within(section()).getByText('TRAINING HOLD')).toBeTruthy();
        expect(within(section()).getByRole('link', { name: 'Clearance Board' })).toBeTruthy();
      });

      test('a clearance read still unanswered after the wait is said as unread; an answer that comes later is shown', async () => {
        const base = global.fetch;
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
          if (String(url).includes('/api/pilot/shadow/medical-status?athleteId=ath-1')) {
            const answer = evaluated(CLEARED);
            await held;
            return { ok: true, status: 200, json: async () => answer };
          }
          return (base as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
        }) as unknown as typeof fetch;
        jest.useFakeTimers();
        try {
          await openAthlete();
          await act(async () => {
            jest.advanceTimersByTime(14_000);
          });
          expect(section().getAttribute('aria-busy')).toBe('true');
          expect(section().querySelector('.badge')).toBeNull();
          await act(async () => {
            jest.advanceTimersByTime(1_000);
          });
          expect(section().getAttribute('aria-busy')).toBe('false');
          expect(badge()?.textContent).toBe('▲unavailable');
          expect(within(section()).getByText(CLEARANCE_UNREAD)).toBeTruthy();
          // The hold had answered (no hold): with both settled, the link is up.
          expect(within(section()).getByRole('link', { name: 'Clearance Board' })).toBeTruthy();
          await act(async () => {
            release();
            await held;
          });
          await waitFor(() => expect(badge()?.textContent).toBe('✓cleared'));
          expect(within(section()).queryByText(CLEARANCE_UNREAD)).toBeNull();
        } finally {
          jest.useRealTimers();
        }
      });

      test('a clearance that runs out while the page is open is read again at its end date, and a failed re-read keeps asking', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-10-01T15:55:00.000Z'));
        clearanceReply = {
          ok: true,
          status: { athlete_id: 'ath-1', status: 'cleared', effective_at: '2026-06-01T14:00:00.000Z', expires_at: '2026-10-01 16:00:00+00' },
          effectiveStatus: 'cleared',
        };
        const clearanceReads = () => (global.fetch as unknown as jest.Mock).mock.calls
          .filter(([u]) => String(u).includes('/api/pilot/shadow/medical-status')).length;
        try {
          await openAthlete();
          await waitFor(() => expect(badge()?.textContent).toBe('✓cleared'));
          expect(clearanceReads()).toBe(1);

          // Before the end date nothing is asked.
          await act(async () => {
            jest.advanceTimersByTime(4 * 60_000);
          });
          expect(clearanceReads()).toBe(1);

          // At the end date the route is asked again; this time it cannot answer.
          clearanceStatus = 500;
          await act(async () => {
            jest.advanceTimersByTime(60_000);
          });
          await waitFor(() => expect(badge()?.textContent).toBe('▲unavailable'));
          expect(clearanceReads()).toBe(2);
          expect(within(section()).getByText(CLEARANCE_UNREAD)).toBeTruthy();

          // It keeps asking, and shows what the route then says.
          clearanceStatus = 200;
          clearanceReply = { ...(clearanceReply as Record<string, unknown>), effectiveStatus: 'cleared_expired' };
          await act(async () => {
            jest.advanceTimersByTime(30_000);
          });
          await waitFor(() => expect(badge()?.textContent).toBe('▲clearance expired'));
          expect(clearanceReads()).toBe(3);
          expect(within(section()).getByText('This clearance passed its end date, so it no longer counts.')).toBeTruthy();

          // A lapsed clearance is not asked about again.
          await act(async () => {
            jest.advanceTimersByTime(5 * 60_000);
          });
          expect(clearanceReads()).toBe(3);
        } finally {
          jest.useRealTimers();
        }
      });

      test('at the end date only the newest re-read is shown: an older one that answers late does not paint over it', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-10-01T15:59:00.000Z'));
        const inForce = {
          ok: true,
          status: { athlete_id: 'ath-1', status: 'cleared', effective_at: '2026-06-01T14:00:00.000Z', expires_at: '2026-10-01 16:00:00+00' },
          effectiveStatus: 'cleared',
        };
        clearanceReply = inForce;
        const base = global.fetch;
        let reads = 0;
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
          if (String(url).includes('/api/pilot/shadow/medical-status?athleteId=ath-1')) {
            reads += 1;
            // The first re-read at the end date is slow, and answers with what was true when it was asked.
            if (reads === 2) {
              const answer = evaluated(inForce);
              await held;
              return { ok: true, status: 200, json: async () => answer };
            }
            // The next one cannot be answered.
            if (reads === 3) return { ok: false, status: 500, json: async () => ({}) };
          }
          return (base as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
        }) as unknown as typeof fetch;
        try {
          await openAthlete();
          await waitFor(() => expect(badge()?.textContent).toBe('✓cleared'));
          await act(async () => {
            jest.advanceTimersByTime(60_000);
          });
          expect(reads).toBe(2);
          await act(async () => {
            jest.advanceTimersByTime(30_000);
          });
          await waitFor(() => expect(badge()?.textContent).toBe('▲unavailable'));
          expect(reads).toBe(3);
          await act(async () => {
            release();
            await held;
          });
          await act(async () => {
            await Promise.resolve();
          });
          expect(badge()?.textContent).toBe('▲unavailable');
        } finally {
          jest.useRealTimers();
        }
      });

      // Safety review of 0e9a925c: re-reads go out every 30 seconds, so on a network slower
      // than that, keeping only the newest read SENT threw every answer away and left
      // "cleared" up past the end date for good; and a re-read that never answered left it up too.
      describe('at the end date on a slow or silent network', () => {
        const IN_FORCE = {
          ok: true,
          status: { athlete_id: 'ath-1', status: 'cleared', effective_at: '2026-06-01T14:00:00.000Z', expires_at: '2026-10-01 16:00:00+00' },
          effectiveStatus: 'cleared',
        };
        const LAPSED = { ...IN_FORCE, effectiveStatus: 'cleared_expired' };

        /** The first read answers at once; each re-read answers `reply()` after `delayMs`, or never if null. */
        function slowReReads(delayMs: number | null, reply: () => unknown): () => number {
          const base = global.fetch;
          let reads = 0;
          global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
            if (String(url).includes('/api/pilot/shadow/medical-status?athleteId=ath-1')) {
              reads += 1;
              const answer = evaluated(IN_FORCE);
              if (reads === 1) return { ok: true, status: 200, json: async () => answer };
              if (delayMs === null) return new Promise<Response>(() => undefined);
              const asked = Date.now();
              await new Promise<void>((resolve) => {
                setTimeout(resolve, delayMs);
              });
              const body = evaluated(reply(), asked);
              return { ok: true, status: 200, json: async () => body };
            }
            return (base as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
          }) as unknown as typeof fetch;
          return () => reads;
        }

        async function advance(ms: number) {
          await act(async () => {
            jest.advanceTimersByTime(ms);
          });
          await act(async () => {
            await Promise.resolve();
          });
        }

        test('re-reads slower than the 30 second repeat still bring the answer: "cleared" does not stay up', async () => {
          jest.useFakeTimers();
          jest.setSystemTime(new Date('2026-10-01T15:59:00.000Z'));
          const reads = slowReReads(45_000, () => LAPSED);
          try {
            await openAthlete();
            await waitFor(() => expect(badge()?.textContent).toBe('✓cleared'));
            await advance(60_000);
            expect(reads()).toBe(2);
            // Unanswered after the wait: unread, never still "cleared".
            await advance(15_000);
            expect(badge()?.textContent).toBe('▲unavailable');
            expect(within(section()).getByText(CLEARANCE_UNREAD)).toBeTruthy();
            await advance(15_000);
            expect(reads()).toBe(3);
            // The first re-read answers while the second is still out: it is newer than
            // anything on screen, so it is shown.
            await advance(15_000);
            await waitFor(() => expect(badge()?.textContent).toBe('▲clearance expired'));
            expect(within(section()).getByText('This clearance passed its end date, so it no longer counts.')).toBeTruthy();
          } finally {
            jest.useRealTimers();
          }
        });

        // Safety re-review of 24addc6e: answers may be shown out of the order the re-reads
        // were sent, so once one says the clearance has lapsed, a "cleared" from a re-read
        // already out must not bring "cleared" back when the server evaluated it first (REREAD-6c; it used to be
        // whenever it was already out). Evaluated later, it is asked about once more: clearanceTimelines.test.tsx.
        test('once a re-read says the clearance has lapsed, an earlier evaluated "cleared" from a re-read already out does not bring it back', async () => {
          jest.useFakeTimers();
          jest.setSystemTime(new Date('2026-10-01T15:59:00.000Z'));
          const base = global.fetch;
          let reads = 0;
          global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
            if (String(url).includes('/api/pilot/shadow/medical-status?athleteId=ath-1')) {
              reads += 1;
              const n = reads;
              const asked = Date.now();
              if (n === 1) return { ok: true, status: 200, json: async () => evaluated(IN_FORCE, asked) };
              // Re-read 1 (sent at the end date) answers "lapsed" after 35 s; re-read 2 (sent
              // 30 s later) answers "cleared" after 10 s, i.e. 5 s after re-read 1's answer.
              await new Promise<void>((resolve) => {
                setTimeout(resolve, n === 2 ? 35_000 : 10_000);
              });
              const body = n === 2 ? evaluated(LAPSED, asked + 34_000) : evaluated(IN_FORCE, asked);
              return { ok: true, status: 200, json: async () => body };
            }
            return (base as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
          }) as unknown as typeof fetch;
          try {
            await openAthlete();
            await waitFor(() => expect(badge()?.textContent).toBe('✓cleared'));
            await advance(60_000);
            expect(reads).toBe(2);
            await advance(30_000);
            expect(reads).toBe(3);
            await advance(5_000);
            await waitFor(() => expect(badge()?.textContent).toBe('▲clearance expired'));
            await advance(5_000);
            await advance(30_000);
            expect(badge()?.textContent).toBe('▲clearance expired');
            expect(reads).toBe(3);
          } finally {
            jest.useRealTimers();
          }
        });

        // REREAD-3 (21E-F3): the read on return is numbered with the end-date reads. An older
        // one that answers late never paints over a newer one, whichever way it was begun.
        test('REREAD-3 a slow return read that answered "cleared" does not bring it back after the end-date read said lapsed', async () => {
          jest.useFakeTimers();
          jest.setSystemTime(new Date('2026-10-01T15:59:00.000Z'));
          const base = global.fetch;
          let reads = 0;
          global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
            if (String(url).includes('/api/pilot/shadow/medical-status?athleteId=ath-1')) {
              reads += 1;
              const n = reads;
              const asked = Date.now();
              if (n === 1) return { ok: true, status: 200, json: async () => evaluated(IN_FORCE, asked) };
              if (n === 2) {
                // The return read: slow, and it was answered before the end date.
                await new Promise<void>((resolve) => { setTimeout(resolve, 40_000); });
                return { ok: true, status: 200, json: async () => evaluated(IN_FORCE, asked) };
              }
              return { ok: true, status: 200, json: async () => evaluated(LAPSED, asked) };
            }
            return (base as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
          }) as unknown as typeof fetch;
          try {
            await openAthlete();
            await waitFor(() => expect(badge()?.textContent).toBe('✓cleared'));
            await advance(30_000);
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
            await act(async () => {
              document.dispatchEvent(new Event('visibilitychange'));
            });
            expect(reads).toBe(2);
            // The end date passes: that read says lapsed while the return read is still out.
            await advance(31_000);
            await waitFor(() => expect(badge()?.textContent).toBe('▲clearance expired'));
            // The return read now answers its older "cleared": it must not replace the newer reading.
            await advance(40_000);
            expect(badge()?.textContent).toBe('▲clearance expired');
          } finally {
            jest.useRealTimers();
          }
        });

        test('a re-read that never answers is said as unread after the wait, and the date is still asked about', async () => {
          jest.useFakeTimers();
          jest.setSystemTime(new Date('2026-10-01T15:59:00.000Z'));
          let silent = true;
          const reads = slowReReads(null, () => LAPSED);
          try {
            await openAthlete();
            await waitFor(() => expect(badge()?.textContent).toBe('✓cleared'));
            await advance(60_000);
            expect(reads()).toBe(2);
            await advance(14_000);
            expect(badge()?.textContent).toBe('✓cleared');
            await advance(1_000);
            expect(badge()?.textContent).toBe('▲unavailable');
            expect(within(section()).getByText(CLEARANCE_UNREAD)).toBeTruthy();
            await advance(15_000);
            expect(reads()).toBe(3);
            // The network comes back: the next re-read answers, and the section shows it.
            silent = false;
            const base = global.fetch;
            global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
              if (!silent && String(url).includes('/api/pilot/shadow/medical-status?athleteId=ath-1')) {
                return { ok: true, status: 200, json: async () => LAPSED };
              }
              return (base as unknown as (u: string, i?: RequestInit) => Promise<Response>)(url, init);
            }) as unknown as typeof fetch;
            await advance(30_000);
            await waitFor(() => expect(badge()?.textContent).toBe('▲clearance expired'));
          } finally {
            jest.useRealTimers();
          }
        });
      });

      test('the section reads the clearance once, by GET, for the chosen athlete only, and nothing about a clearance is written', async () => {
        await openAthlete();
        await waitFor(() => expect(badge()).not.toBeNull());
        const sent = (global.fetch as unknown as jest.Mock).mock.calls
          .filter(([u]) => String(u).includes('/api/pilot/shadow/medical-status'));
        expect(sent.map(([u, init]) => [String(u).split('/api/pilot/')[1], init?.method]))
          .toEqual([['shadow/medical-status?athleteId=ath-1', 'GET']]);
      });
    });
  });

  test('while the Medical Restrictions panel has a write out, the athlete pick is locked', async () => {
    await openAthlete();
    const select = screen.getByLabelText('Athlete') as HTMLSelectElement;
    expect(select.disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'panel write out' }));
    expect(select.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'panel write back' }));
    expect(select.disabled).toBe(false);
  });

  // The page's gate is exactly the gate of the two pages it took in.
  test('the page admits exactly coach and admin', () => {
    const source = readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
    const gates = [...source.matchAll(/allowedRoles=\{\[([^\]]*)\]\}/g)].map((m) => m[1]);
    expect(gates).toEqual(["'coach', 'admin'"]);
  });

  // components/glossaryWords.test.ts reads app/coach/injuries/page.tsx, which is
  // a redirect now; the same guard, here, on the page that holds the words.
  test('the Injury Record names the Training Hold, not a pause', () => {
    const source = readFileSync(path.join(__dirname, 'page.tsx'), 'utf8');
    expect(source).not.toMatch(/does not pause training/);
    expect(source).toMatch(/place a Training Hold for that/);
  });
});

// ADULTWORDS-1 (walk 20 "New 3"; OD-2026-10-07-008: the guardian link goes dormant at 18, so a post to an
// adult's family page reaches no guardian). The family link is not offered for an adult athlete. The age is the
// roster row's own dob through isMinor(); a missing or unreadable dob counts as a minor (OD-2026-10-04-010).
describe('the family-page link and an adult athlete', () => {
  const todayIso = gymDayIso(new Date()) as string;
  const [yearNow, monthDay] = [Number(todayIso.slice(0, 4)), todayIso.slice(5)];
  const tomorrow = new Date(`${todayIso}T12:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const tomorrowMonthDay = tomorrow.toISOString().slice(5, 10);
  // The year comes from tomorrow's date, so 31 December still reads a minor.
  const tomorrowYear = Number(tomorrow.toISOString().slice(0, 4));

  function rosterWith(row: Record<string, unknown>) {
    const inner = global.fetch as unknown as (url: string, init?: RequestInit) => Promise<unknown>;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/athletes/list')) {
        return { ok: true, json: async () => ({ items: [{ athlete_id: 'ath-1', full_name: 'Jordan Doe', ...row }] }) };
      }
      return inner(url, init);
    }) as unknown as typeof fetch;
  }
  const familyLink = () => screen.queryByRole('link', { name: "Post to the Family's Page" });

  test.each([
    ['adult (30 years old)', { dob: `${yearNow - 30}-06-15` }],
    ['turns 18 today (an adult from local midnight)', { dob: `${yearNow - 18}-${monthDay}` }],
  ])('an adult athlete: %s is not offered the post link, and the section and its heading stay', async (_name, row) => {
    rosterWith(row);
    await openAthlete();
    expect(familyLink()).toBeNull();
    expect(screen.getByRole('heading', { name: "Post to the Family's Page" })).toBeTruthy();
  });

  test.each([
    ['a minor (12 years old)', { dob: `${yearNow - 12}-06-15` }],
    ['turns 18 tomorrow (still a minor)', { dob: `${tomorrowYear - 18}-${tomorrowMonthDay}` }],
    ['an unknown age (no dob)', {}],
    ['an unknown age (null dob)', { dob: null }],
    ['an unknown age (unreadable dob)', { dob: 'not a date' }],
  ])('%s is still offered the post link, exactly as before', async (_name, row) => {
    rosterWith(row);
    await openAthlete();
    expect(familyLink()?.getAttribute('href')).toBe('/coach/decision-loop#post-to-family');
  });
});

/* ---------------------------------------------------------------------------
   HOLDFORM-1 b: the injury form after a lost reply (4D-F1, 4D-F2, 4D-F8), and a
   dropped "Entered in error" (OVERWATCH on #2732, question A).
   ------------------------------------------------------------------------- */
describe('HOLDFORM-1 b: injury form after a lost reply', () => {

  /** POSTs of `action` get no answer; the list read after the drop is `after`, or fails. */
  function dropAction(action: string, after: unknown[] | 'fails') {
    const base = global.fetch as jest.Mock;
    let dropped = false;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/api/pilot/coach/injuries') && init?.method === 'POST' && JSON.parse(String(init.body)).action === action) {
        dropped = true;
        if (after !== 'fails') injuriesReply = after;
        throw new TypeError('Failed to fetch');
      }
      if (dropped && after === 'fails' && u.includes('/api/pilot/coach/injuries?athlete_id=ath-1')) throw new TypeError('Failed to fetch');
      return base(url, init);
    }) as unknown as typeof fetch;
  }

  /** POSTs of `action` wait until released, then answer `reply`; returns the release. */
  function holdAction(action: string, reply: { status: number; body: unknown }) {
    const base = global.fetch as jest.Mock;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/api/pilot/coach/injuries') && init?.method === 'POST' && JSON.parse(String(init.body)).action === action) {
        posts.push(JSON.parse(String(init.body)));
        await gate;
        return { ok: reply.status < 300, status: reply.status, json: async () => reply.body };
      }
      return base(url, init);
    }) as unknown as typeof fetch;
    return () => act(async () => { release(); });
  }

  async function press(name: string) {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  }

  async function editWristChanging(label: string, value: string) {
    const list = await openAthlete();
    fireEvent.click(within(list).getAllByRole('button', { name: 'Edit' })[1]);
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    return list;
  }

  // 4D-F1
  test.each([
    ['Expected back', 'expected_return_date', '2026-08-20'],
    ['Returned on', 'returned_on', '2026-08-12'],
  ])('4D-F1: an edit of only %s whose answer drops, and whose read shows the old value, is not called saved', async (label, _key, value) => {
    await editWristChanging(label, value);
    dropAction('update', [PLAN_INJURY, WRIST]);
    await press('Save changes');
    // 36-F11: the list was read and shows the old value: say that, not "could not check".
    expect(await screen.findByText('The connection dropped, and the screen checked again: the list does not show your change. Look at it before you save again.')).toBeTruthy();
    expect(screen.queryByText(/the injury record saved\./)).toBeNull();
    expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe(value);
  });

  test('4D-F1: an edit of only Returned on whose read shows the new value is saved', async () => {
    await editWristChanging('Returned on', '2026-08-12');
    dropAction('update', [PLAN_INJURY, { ...WRIST, returned_on: '2026-08-12' }]);
    await press('Save changes');
    expect(await screen.findByText(/the injury record saved\./)).toBeTruthy();
  });

  // 4D-F2
  test('4D-F2: a half-written new injury survives Entered in error on a listed injury', async () => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
    const list = await openAthlete();
    fireEvent.change(screen.getByLabelText('Date of injury'), { target: { value: '2026-10-05' } });
    fireEvent.change(screen.getByLabelText(/Staff note/), { target: { value: 'Half written.' } });
    await act(async () => { fireEvent.click(within(list).getAllByRole('button', { name: 'Entered in error' })[0]); });
    expect(await screen.findByText('Marked as entered in error.')).toBeTruthy();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('2026-10-05');
    expect((screen.getByLabelText(/Staff note/) as HTMLTextAreaElement).value).toBe('Half written.');
    confirm.mockRestore();
  });

  test('4D-F2: an open Edit of another injury survives; an Edit of the injury marked ends', async () => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
    const list = await editWristChanging('Returned on', '2026-08-12');
    await act(async () => { fireEvent.click(within(list).getAllByRole('button', { name: 'Entered in error' })[0]); });
    expect(await screen.findByText('Marked as entered in error.')).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Edit injury' })).toBeTruthy();
    expect((screen.getByLabelText('Returned on') as HTMLInputElement).value).toBe('2026-08-12');

    await act(async () => { fireEvent.click(within(list).getAllByRole('button', { name: 'Entered in error' })[1]); });
    await waitFor(() => expect(screen.getByRole('form', { name: 'Record an injury' })).toBeTruthy());
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('');
    confirm.mockRestore();
  });

  // A dropped "Entered in error": say what the list shows.
  test.each([
    ['gone from the list', () => [PLAN_INJURY], /the screen checked again: this injury is no longer listed\./],
    ['still listed', () => [PLAN_INJURY, WRIST], /the screen checked again: this injury is still listed\./],
    ['a read that fails', () => 'fails' as const, /It is not known whether this injury was marked as entered in error/],
  ])('a dropped Entered in error, then %s', async (_label, after, line) => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
    const list = await openAthlete();
    dropAction('mark_entered_in_error', after());
    await act(async () => { fireEvent.click(within(list).getAllByRole('button', { name: 'Entered in error' })[1]); });
    expect(await screen.findByText(line)).toBeTruthy();
    expect(screen.queryByText(/did not save/)).toBeNull();
    confirm.mockRestore();
  });

  test('4D-F8: a form unchanged since the press is emptied, as before', async () => {
    const release = holdAction('record', { status: 200, body: { ok: true, injury: newRow({ athlete_id: 'ath-1' }) } });
    await openAthlete();
    fireEvent.change(screen.getByLabelText('Date of injury'), { target: { value: '2026-10-01' } });
    await press('Record injury');
    await release();
    expect(await screen.findByText('Injury recorded.')).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Record an injury' })).toBeTruthy();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('');
  });

  /** POSTs of `action` wait until released, then get no answer; the list read after is `after`. */
  function holdThenDrop(action: string, after: unknown[]) {
    const base = global.fetch as jest.Mock;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/api/pilot/coach/injuries') && init?.method === 'POST' && JSON.parse(String(init.body)).action === action) {
        posts.push(JSON.parse(String(init.body)));
        await gate;
        injuriesReply = after;
        throw new TypeError('Failed to fetch');
      }
      return base(url, init);
    }) as unknown as typeof fetch;
    return () => act(async () => { release(); });
  }

  test('a dropped Entered in error whose read shows the injury gone ends an open Edit of that injury', async () => {
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
    const list = await editWristChanging('Returned on', '2026-08-12');
    dropAction('mark_entered_in_error', [PLAN_INJURY]);
    await act(async () => { fireEvent.click(within(list).getAllByRole('button', { name: 'Entered in error' })[1]); });
    expect(await screen.findByText(/this injury is no longer listed\./)).toBeTruthy();
    expect(screen.getByRole('form', { name: 'Record an injury' })).toBeTruthy();
    expect((screen.getByLabelText('Returned on') as HTMLInputElement).value).toBe('');
    confirm.mockRestore();
  });

  // 36-F6 (OVERWATCH on #2737): the form's fields are locked while its save is
  // out, so nothing is typed during a save and a new entry never becomes an
  // edit of the record just saved.
  describe('36-F6: the form is locked while its save is out', () => {
    const FIRST = newRow({ injury_id: 'inj-new', injury_date: '2026-10-01', body_area: 'other', athlete_id: 'ath-1' });

    test.each([
      ['a save that answers', 'answers', true],
      ['the tablet that cannot make a key, with a lost reply', 'drops', false],
      ['a lost reply with a key', 'drops', true],
    ])('%s: a change to the body area during the save is not taken, and the next press never updates the first record', async (_label, how, uuid) => {
      const realUuid = globalThis.crypto.randomUUID;
      if (!uuid) Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
      try {
        const release = how === 'answers'
          ? holdAction('record', { status: 200, body: { ok: true, injury: FIRST } })
          : holdThenDrop('record', [PLAN_INJURY, WRIST, FIRST]);
        await openAthlete();
        fireEvent.change(screen.getByLabelText('Date of injury'), { target: { value: '2026-10-01' } });
        fireEvent.change(screen.getByLabelText('Body area'), { target: { value: 'other' } });
        await press('Record injury');
        // While the save is out: every field is locked, and a change does not take.
        expect((screen.getByLabelText('Body area') as HTMLSelectElement).disabled).toBe(true);
        expect((screen.getByLabelText(/Staff note/) as HTMLTextAreaElement).disabled).toBe(true);
        fireEvent.change(screen.getByLabelText('Body area'), { target: { value: 'knee' } });
        expect((screen.getByLabelText('Body area') as HTMLSelectElement).value).toBe('other');
        if (how === 'answers') injuriesReply = [PLAN_INJURY, WRIST, FIRST];
        await release();
        await waitFor(() => expect(screen.getByRole('form', { name: 'Record an injury' })).toBeTruthy());
        await waitFor(() => expect((screen.getByLabelText('Body area') as HTMLSelectElement).disabled).toBe(false));
        expect(screen.queryByRole('form', { name: 'Edit injury' })).toBeNull();
        // The first injury is intact: the save answered, or the re-read found it as sent.
        expect(screen.getByText(how === 'answers' ? 'Injury recorded.' : 'The connection dropped, and the screen checked again: the injury record saved.')).toBeTruthy();
        // Pressed again: never an update of the first record.
        fireEvent.change(screen.getByLabelText('Date of injury'), { target: { value: '2026-10-02' } });
        fireEvent.change(screen.getByLabelText('Body area'), { target: { value: 'knee' } });
        await press('Record injury');
        await waitFor(() => expect(posts.length).toBeGreaterThanOrEqual(2));
        expect(posts.filter((p) => p.action === 'update')).toEqual([]);
        expect(posts[0]).toMatchObject({ action: 'record', body_area: 'other', injury_date: '2026-10-01' });
        expect(posts[1]).toMatchObject({ action: 'record', body_area: 'knee', injury_date: '2026-10-02' });
      } finally {
        Object.defineProperty(globalThis.crypto, 'randomUUID', { value: realUuid, configurable: true });
      }
    });

    test('Save changes: the fields are locked while it is out, and the form ends as before when it lands', async () => {
      await editWristChanging('Returned on', '2026-08-12');
      const release = holdAction('update', { status: 200, body: { ok: true, injury: { ...WRIST, returned_on: '2026-08-12', athlete_id: 'ath-1' } } });
      await press('Save changes');
      expect((screen.getByLabelText(/Staff note/) as HTMLTextAreaElement).disabled).toBe(true);
      fireEvent.change(screen.getByLabelText(/Staff note/), { target: { value: 'Typed during the save.' } });
      expect((screen.getByLabelText(/Staff note/) as HTMLTextAreaElement).value).not.toBe('Typed during the save.');
      await release();
      expect(await screen.findByText('Injury updated.')).toBeTruthy();
      expect(screen.getByRole('form', { name: 'Record an injury' })).toBeTruthy();
      expect(posts.filter((p) => p.action === 'update')).toHaveLength(1);
    });
  });

  test('another athlete chosen while the save was out: nothing is put into their form, and it is left alone', async () => {
    accessibleReply = ['ath-1', 'ath-x'];
    const release = holdAction('record', { status: 200, body: { ok: true, injury: newRow({ athlete_id: 'ath-1' }) } });
    const base = global.fetch as jest.Mock;
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/pilot/coach/injuries?athlete_id=ath-x')) {
        return { ok: true, json: async () => ({ ok: true, injuries: [], candidates: NO_PLANS }) };
      }
      return base(url, init);
    }) as unknown as typeof fetch;
    await openAthlete();
    fireEvent.change(screen.getByLabelText('Date of injury'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText(/Staff note/), { target: { value: 'For Jordan.' } });
    await press('Record injury');
    // The picker is locked while a save is out; the change is forced here to
    // prove the answer would still leave the other athlete's form alone.
    expect((screen.getByLabelText('Athlete') as HTMLSelectElement).disabled).toBe(true);
    await act(async () => { fireEvent.change(screen.getByLabelText('Athlete'), { target: { value: 'ath-x' } }); });
    const date = await screen.findByLabelText('Date of injury');
    // The form's fields are locked while the save is out (36-F6), for this athlete too.
    expect((date as HTMLInputElement).disabled).toBe(true);
    await release();
    await waitFor(() => expect(screen.queryByText('Injury recorded.')).toBeTruthy());
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/Staff note/) as HTMLTextAreaElement).value).toBe('');
    expect(screen.getByRole('form', { name: 'Record an injury' })).toBeTruthy();
  });
});

// INJWORDS-1: a 5xx is a lost reply, a re-read that shows the old values says
// so, and a save that stalls is given up on after 15 seconds.
describe('INJWORDS-1: lost replies on the injury form', () => {
  const NOT_SHOWN = 'The connection dropped, and the screen checked again: the list does not show your change. Look at it before you save again.';

  async function fillRecord() {
    await openAthlete();
    fireEvent.change(screen.getByLabelText('Date of injury'), { target: { value: '2026-10-01' } });
    fireEvent.change(screen.getByLabelText('Body area'), { target: { value: 'knee' } });
  }
  const pressRecord = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Record injury' })); });

  test.each([500, 502, 503])('36-F10: a %i on Record injury is a lost reply: read again, say what it shows, keep the form and the key', async (status) => {
    postReply = { status, body: { error: 'Bad gateway' } };
    await fillRecord();
    await pressRecord();
    expect(screen.queryByText('That was not saved.')).toBeNull();
    expect(await screen.findByText(/the screen checked again: the injury record did not save\. Try again\./)).toBeTruthy();
    expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('2026-10-01');
    await pressRecord();
    expect(posts).toHaveLength(2);
    expect(posts[1].request_key).toBe(posts[0].request_key);
  });

  test('36-F10: a 500 whose re-read lists the record says it saved', async () => {
    postReply = { status: 500, body: {} };
    await fillRecord();
    injuriesReply = [...injuriesReply, { ...WRIST, injury_id: 'inj-new', injury_date: '2026-10-01', body_area: 'knee', injury_type: 'other', context: 'training', reported_by: 'athlete', staff_note: '' }];
    await pressRecord();
    expect(await screen.findByText(/the injury record saved\./)).toBeTruthy();
  });

  test('36-F10: a 4xx is still a refusal in the server\'s words', async () => {
    postReply = { status: 422, body: { error: 'Nope.' } };
    await fillRecord();
    await pressRecord();
    expect(await screen.findByText('Nope.')).toBeTruthy();
  });

  async function editWrist(status: number) {
    postReply = { status, body: {} };
    const list = await openAthlete();
    fireEvent.click(within(list).getAllByRole('button', { name: 'Edit' })[1]);
    fireEvent.change(screen.getByLabelText('Returned on'), { target: { value: '2026-08-12' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
  }

  test('36-F11: a lost edit whose re-read shows the old values says what it found, not "could not check"', async () => {
    await editWrist(503);
    expect(await screen.findByText(NOT_SHOWN)).toBeTruthy();
    expect(screen.queryByText(/could not check/)).toBeNull();
    expect((screen.getByLabelText('Returned on') as HTMLInputElement).value).toBe('2026-08-12');
  });

  test('36-F11: a lost edit whose re-read cannot be read keeps "could not check"', async () => {
    const base = global.fetch as jest.Mock;
    const list = await openAthlete();
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (init?.method === 'POST' && JSON.parse(String(init.body)).action === 'update') throw new TypeError('Failed to fetch');
      if (u.includes('/api/pilot/coach/injuries?athlete_id=ath-1') && posts.length === 0 && (global as { __dropped?: boolean }).__dropped) throw new TypeError('x');
      return base(url, init);
    }) as unknown as typeof fetch;
    (global as { __dropped?: boolean }).__dropped = true;
    fireEvent.click(within(list).getAllByRole('button', { name: 'Edit' })[1]);
    fireEvent.change(screen.getByLabelText('Returned on'), { target: { value: '2026-08-12' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    expect(await screen.findByText(/the screen could not check\./)).toBeTruthy();
    delete (global as { __dropped?: boolean }).__dropped;
  });

  describe('the time limit', () => {
    afterEach(() => jest.useRealTimers());

    test('a save that never answers is given up on after 15 seconds, as a lost reply; fields unlock, the typing and the key stay', async () => {
      const base = global.fetch as jest.Mock;
      await fillRecord();
      let hang = true;
      global.fetch = jest.fn((url: string, init?: RequestInit) => {
        if (hang && init?.method === 'POST') {
          return new Promise<Response>((_, reject) => { init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); });
        }
        return base(url, init);
      }) as unknown as typeof fetch;
      jest.useFakeTimers();
      await pressRecord();
      expect((screen.getByLabelText('Date of injury') as HTMLInputElement).disabled).toBe(true);
      await act(async () => { jest.advanceTimersByTime(14_000); });
      expect((screen.getByLabelText('Date of injury') as HTMLInputElement).disabled).toBe(true);
      await act(async () => { jest.advanceTimersByTime(1_000); });
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByText(/the screen checked again: the injury record did not save\. Try again\./)).toBeTruthy();
      const date = screen.getByLabelText('Date of injury') as HTMLInputElement;
      expect(date.disabled).toBe(false);
      expect(date.value).toBe('2026-10-01');
      hang = false;
      await pressRecord();
      expect(posts).toHaveLength(1);
    });

    test('the read after a stalled save gets the same limit: said could not check', async () => {
      const base = global.fetch as jest.Mock;
      await fillRecord();
      const stall = (init?: RequestInit) => new Promise<Response>((_, reject) => { init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); });
      global.fetch = jest.fn((url: string, init?: RequestInit) => {
        if (init?.method === 'POST' || String(url).includes('/api/pilot/coach/injuries?athlete_id=ath-1')) return stall(init);
        return base(url, init);
      }) as unknown as typeof fetch;
      jest.useFakeTimers();
      await pressRecord();
      await act(async () => { jest.advanceTimersByTime(15_000); });
      expect((screen.getByLabelText('Date of injury') as HTMLInputElement).disabled).toBe(true);
      await act(async () => { jest.advanceTimersByTime(15_000); });
      await act(async () => { await Promise.resolve(); });
      expect(screen.getByText(/the screen could not check\./)).toBeTruthy();
      expect((screen.getByLabelText('Date of injury') as HTMLInputElement).disabled).toBe(false);
      expect((screen.getByLabelText('Date of injury') as HTMLInputElement).value).toBe('2026-10-01');
    });
  });
});
