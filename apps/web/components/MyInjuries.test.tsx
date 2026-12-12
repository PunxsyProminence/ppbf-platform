/**
 * @jest-environment jsdom
 */

import '@testing-library/jest-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import MyInjuries from './MyInjuries';

const ROW = {
  injury_id: 'inj-1',
  injury_date: '2026-09-01',
  body_area: 'lower_leg',
  injury_type: 'sprain_strain',
  context: 'competition',
  reported_by: 'clinician',
  expected_return_date: '2026-09-20',
  returned_on: null,
  // Not something the route sends; present so the test pins that the view
  // renders only the fields it knows.
  staff_note: 'Staff only.',
};

function mockFetch(reply: { ok: boolean; body: unknown }) {
  global.fetch = jest.fn(async () => ({ ok: reply.ok, json: async () => reply.body })) as unknown as typeof fetch;
}

test("an athlete's own record: no athlete_id is sent, and only the family fields render", async () => {
  mockFetch({ ok: true, body: { ok: true, injuries: [ROW] } });
  render(<MyInjuries />);
  expect(await screen.findByText(/Lower leg · Sprain \/ strain · Competition/)).toBeTruthy();
  expect(screen.getByText(/Stated by a clinician · Expected back/)).toBeTruthy();
  expect(screen.queryByText(/Staff only/)).toBeNull();
  expect((global.fetch as jest.Mock).mock.calls[0][0]).toMatch(/\/api\/pilot\/athlete\/injuries$/);
});

test("a guardian's view names the child", async () => {
  mockFetch({ ok: true, body: { ok: true, injuries: [{ ...ROW, returned_on: '2026-09-18' }] } });
  render(<MyInjuries athleteId="ath 7" />);
  expect(await screen.findByText(/Back /)).toBeTruthy();
  expect((global.fetch as jest.Mock).mock.calls[0][0]).toMatch(/\/api\/pilot\/athlete\/injuries\?athlete_id=ath%207$/);
});

test('no injuries says so', async () => {
  mockFetch({ ok: true, body: { ok: true, injuries: [] } });
  render(<MyInjuries />);
  expect(await screen.findByText('No injuries on record.')).toBeTruthy();
});

test('a refused or failed read says it could not be read, never "no injuries"', async () => {
  mockFetch({ ok: false, body: { error: 'Forbidden' } });
  render(<MyInjuries athleteId="ath-1" />);
  expect(await screen.findByText(/could not be read right now/)).toBeTruthy();
  await waitFor(() => expect(screen.queryByText('No injuries on record.')).toBeNull());
});

test('a 200 without an injuries list is a failed read, not "no injuries"', async () => {
  mockFetch({ ok: true, body: { ok: true } });
  render(<MyInjuries />);
  expect(await screen.findByText(/could not be read right now/)).toBeTruthy();
  expect(screen.queryByText('No injuries on record.')).toBeNull();
});

/* THE ROWS SPEAK IN THE DESIGN SYSTEM'S VOICES (AS9-5, Overwatch Q-D = A).
   The "who reported it · expected back" line carried a raw --bone-400, an ink
   written for leather: on the parent Safety page's paper it read 2.11:1 to
   1.74:1. As .t-muted it is restated in ink on paper and canvas and stays bone
   on the athlete's dark floor; the row is .t-body, so on the two kiosk pages
   that draw this list both lines take the --t-md floor together. */
test('each row is the body voice and its second line the muted voice, with no raw colour or size', async () => {
  mockFetch({ ok: true, body: { ok: true, injuries: [ROW] } });
  const { container } = render(<MyInjuries athleteId="ath-1" />);
  const second = await screen.findByText(/Stated by a clinician · Expected back/);
  expect(second).toHaveClass('t-muted');
  const row = second.closest('li') as HTMLElement;
  expect(row).toHaveClass('t-body');
  /* An allowlist, not a blocklist: every row and line carries exactly the
     voice it should and nothing else, and no inline style. A blocklist of raw
     forms missed the ones that do paint over an unlayered voice (an inline
     colour; an `!important` utility). */
  const list = container.querySelector('ul') as HTMLElement;
  for (const li of Array.from(list.querySelectorAll('li'))) {
    expect(li.className).toBe('t-body');
    const [what, who] = Array.from(li.querySelectorAll('p'));
    expect(what.className).toBe('');
    expect(who.className).toBe('t-muted');
  }
  for (const element of Array.from(list.querySelectorAll('*'))) {
    expect(element.hasAttribute('style')).toBe(false);
  }
});

test('"No injuries on record." is the body voice and nothing else', async () => {
  mockFetch({ ok: true, body: { ok: true, injuries: [] } });
  render(<MyInjuries athleteId="ath-1" />);
  const line = await screen.findByText('No injuries on record.');
  expect(line.className).toBe('t-body mt-[var(--s2)]');
  expect(line.hasAttribute('style')).toBe(false);
});

/* RETURN-1 PR b (25E-F1, 25E-F5; Overwatch ruling in the lane brief, Q1 A and
   Q2 A on #2664). The route sends return_plans / return_plans_unavailable to an
   adult athlete only; this screen shows the weeks and mounts past holds only on
   such an answer, so a parent's and a minor's screens are what they were. */

const ADULT_PLANS = [
  {
    triggering_event: 'confirmed_concussion', event_date: '2026-09-01', status: 'active',
    stages: [
      { week_number: 1, intensity_label: 'Walking and light bike', permitted_contact: 'none', permitted_scale_level: null, done_on: '2026-09-08', current: false },
      { week_number: 2, intensity_label: 'Bag work only', permitted_contact: 'light_technical', permitted_scale_level: 'B', done_on: null, current: true },
      { week_number: 3, intensity_label: 'Pads', permitted_contact: 'conditioned', permitted_scale_level: null, done_on: null, current: false },
    ],
  },
  {
    triggering_event: 'injury', event_date: '2026-05-01', status: 'cancelled',
    stages: [{ week_number: 1, intensity_label: 'Rest', permitted_contact: 'none', permitted_scale_level: null, done_on: null, current: false }],
  },
];
const PAST = [
  {
    scope: 'contact_only', athlete_explanation: 'Your shoulder needs a rest from contact.',
    lift_condition_text: 'Two pain-free weeks.', placed_at: '2026-06-01 16:00:00+00', status: 'lifted', ended_at: '2026-06-20 15:00:00+00',
  },
  {
    scope: 'all_training', athlete_explanation: '', lift_condition_text: '',
    placed_at: '2026-03-01 16:00:00+00', status: 'expired', ended_at: '2026-03-15 16:00:00+00',
  },
];

type Reply = { ok: boolean; body: unknown } | Error;

/** The injuries route and the holds route answer separately; every URL asked for is recorded. */
function serveBoth(injuries: Reply, holds: Reply = { ok: true, body: { ok: true, hold: null, past_holds: [] } }) {
  const answer = (reply: Reply) => (reply instanceof Error
    ? Promise.reject(reply)
    : Promise.resolve({ ok: reply.ok, json: async () => reply.body }));
  global.fetch = jest.fn(async (url: string) => (String(url).includes('/api/pilot/training-holds') ? answer(holds) : answer(injuries))) as unknown as typeof fetch;
}
const urls = () => (global.fetch as jest.Mock).mock.calls.map((call) => String(call[0]));

test('an adult sees their return-to-training weeks in plain words: done, this week, coming up; a cancelled plan says not reached', async () => {
  serveBoth({ ok: true, body: { ok: true, injuries: [ROW], return_plans: ADULT_PLANS } });
  render(<MyInjuries />);
  const part = await screen.findByLabelText('Return to training');
  expect(part).toHaveTextContent('Confirmed concussion, 9/1/2026 · In progress');
  expect(part).toHaveTextContent('Week 1: Walking and light bike');
  expect(part).toHaveTextContent('Done 9/8/2026');
  expect(part).toHaveTextContent('Week 2: Bag work only');
  expect(part).toHaveTextContent('Scale B · This week');
  expect(part).toHaveTextContent('Week 3: Pads');
  expect(part).toHaveTextContent('Coming up');
  expect(part).toHaveTextContent('Injury, 5/1/2026 · Cancelled');
  expect(part).toHaveTextContent('Not reached');
  const current = part.querySelectorAll('[aria-current="step"]');
  expect(current).toHaveLength(1);
  expect(current[0]).toHaveTextContent('Week 2');
  // The past-holds read lands before the test ends.
  expect(await screen.findByText('You have no lifted or expired holds.')).toBeTruthy();
});

test('an adult also sees their past holds, read with ?past=1, naming nobody', async () => {
  serveBoth({ ok: true, body: { ok: true, injuries: [ROW], return_plans: [] } }, { ok: true, body: { ok: true, hold: null, past_holds: PAST } });
  render(<MyInjuries />);
  expect(await screen.findByText('No return-to-training plan on record.')).toBeTruthy();
  const holds = await screen.findByLabelText('Your past training holds, newest first');
  expect(holds).toHaveTextContent('Contact work · placed 6/1/2026 · Lifted 6/20/2026');
  expect(holds).toHaveTextContent('What you were told: Your shoulder needs a rest from contact.');
  expect(holds).toHaveTextContent('The path back was: Two pain-free weeks.');
  expect(holds).toHaveTextContent('All training · placed 3/1/2026 · Expired 3/15/2026');
  expect(holds).toHaveTextContent('What you were told: No sentence was written for you.');
  expect(holds).toHaveTextContent('The path back was: Not written down.');
  expect(urls()).toContain('/api/pilot/training-holds?past=1');
});

test('an adult with no past holds is told so', async () => {
  serveBoth({ ok: true, body: { ok: true, injuries: [], return_plans: [] } });
  render(<MyInjuries />);
  expect(await screen.findByText('You have no lifted or expired holds.')).toBeTruthy();
});

// Overwatch's check (1) on the screen side: today's answer, today's screen.
test('a minor\'s answer (neither key) shows nothing new and reads no past holds', async () => {
  serveBoth({ ok: true, body: { ok: true, injuries: [ROW] } });
  render(<MyInjuries />);
  expect(await screen.findByText(/Lower leg · Sprain \/ strain · Competition/)).toBeTruthy();
  await waitFor(() => expect(urls()).toHaveLength(1));
  expect(screen.queryByText(/Return to training/)).toBeNull();
  expect(screen.queryByText(/Past training holds/)).toBeNull();
  expect(urls().some((url) => url.includes('training-holds'))).toBe(false);
});

test('a guardian\'s view never shows weeks or past holds, even if an answer carried them', async () => {
  serveBoth({ ok: true, body: { ok: true, injuries: [ROW], return_plans: ADULT_PLANS, return_plans_unavailable: true } });
  render(<MyInjuries athleteId="ath-1" />);
  expect(await screen.findByText(/Lower leg · Sprain \/ strain · Competition/)).toBeTruthy();
  await waitFor(() => expect(urls()).toHaveLength(1));
  expect(screen.queryByText(/Return to training/)).toBeNull();
  expect(screen.queryByText(/Past training holds/)).toBeNull();
});

// Overwatch's check (2): unavailable is an adult-only answer, so it is said, never shown as "no plan".
test.each([
  ['the route could not read them', { return_plans_unavailable: true }],
  ['the list is malformed', { return_plans: [{ triggering_event: 'injury' }] }],
])('when %s, an adult is told the plan could not be read, never that there is none', async (_name, extra) => {
  serveBoth({ ok: true, body: { ok: true, injuries: [ROW], ...extra } });
  render(<MyInjuries />);
  expect(await screen.findByText('Your return-to-training plan could not be read right now. Ask your coach.')).toBeTruthy();
  expect(screen.queryByText('No return-to-training plan on record.')).toBeNull();
  expect(await screen.findByLabelText('Past training holds')).toBeTruthy();
  expect(await screen.findByText('You have no lifted or expired holds.')).toBeTruthy();
});

test.each([
  ['a refused read', { ok: false, body: { error: 'Not available.' } }],
  ['a connection failure', new Error('offline')],
  ['an answer without past_holds', { ok: true, body: { ok: true, hold: null } }],
  ['a malformed past hold', { ok: true, body: { ok: true, hold: null, past_holds: [{ scope: 'contact_only' }] } }],
])('after %s, past holds say they could not be read, never "no holds", and Check again reads again', async (_name, holds) => {
  serveBoth({ ok: true, body: { ok: true, injuries: [], return_plans: [] } }, holds as Reply);
  render(<MyInjuries />);
  expect(await screen.findByText('Past holds could not be read just now. This is not a statement that there were none.')).toBeTruthy();
  expect(screen.queryByText('You have no lifted or expired holds.')).toBeNull();
  const before = urls().filter((url) => url.includes('training-holds')).length;
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check again' })); });
  await waitFor(() => expect(urls().filter((url) => url.includes('training-holds')).length).toBe(before + 1));
  expect(await screen.findByText('Past holds could not be read just now. This is not a statement that there were none.')).toBeTruthy();
});
