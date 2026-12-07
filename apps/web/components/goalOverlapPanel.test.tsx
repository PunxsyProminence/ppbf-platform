/**
 * @jest-environment jsdom
 */
// GOAL-1c: the coach's goal-overlap panel (docs/current/GOAL1_PLAN.md section 3).
// Nothing is sent without a tap; a failed read says unavailable, never "no overlaps".
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import GoalOverlapPanel from './GoalOverlapPanel';

const FAM = '11111111-1111-4111-8111-111111111111';
const LINK = '33333333-3333-4333-8333-333333333333';

const OVERLAPS = {
  ok: true,
  suggested: [{
    goals: [
      { source: 'athlete', goal_id: 'g1', title: 'Faster jab and footwork', category: 'Boxing', set_by: 'The athlete' },
      { source: 'family', goal_id: FAM, title: 'Footwork drills for the jab', category: null, set_by: 'A guardian' },
    ],
    pairs: [{ a: 'athlete:g1', b: `family:${FAM}`, reasons: [{ rule: 'shared_words', words: ['jab', 'footwork'] }] }],
  }],
  linked: [{
    link_id: LINK,
    members: [
      { source: 'athlete', goal_id: 'g2', is_lead: true, goal: { source: 'athlete', goal_id: 'g2', title: 'Make weight', category: 'Fitness', set_by: 'The athlete', open: true } },
      { source: 'athlete', goal_id: 'g3', is_lead: false, goal: { source: 'athlete', goal_id: 'g3', title: 'Cut sugar', category: 'Fitness', set_by: 'The athlete', open: false } },
      { source: 'family', goal_id: 'gone', is_lead: false, goal: null },
    ],
  }],
};

function respond(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

let gets: string[];
let posts: Array<Record<string, unknown>>;

function serve(get: () => Response | Promise<Response>, post: () => Response = () => respond({ ok: true })) {
  gets = [];
  posts = [];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return post();
    }
    gets.push(String(input));
    return get();
  }) as typeof fetch;
}

async function openPanel() {
  render(<GoalOverlapPanel athleteId="ath-1" athleteName="Sam" />);
  fireEvent.click(screen.getByRole('button', { name: 'Goals that overlap' }));
}

describe('GoalOverlapPanel', () => {
  test('reads nothing until opened, then reads this athlete', async () => {
    serve(() => respond(OVERLAPS));
    render(<GoalOverlapPanel athleteId="ath-1" athleteName="Sam" />);
    expect(global.fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Goals that overlap' }));
    await screen.findByText('Faster jab and footwork');
    expect(gets).toEqual(['/api/pilot/coach/goal-overlap?athlete_id=ath-1']);
  });

  test('shows each group with who set each goal and why, and sends nothing without a tap', async () => {
    serve(() => respond(OVERLAPS));
    await openPanel();
    await screen.findByText('Faster jab and footwork');
    expect(screen.getByText('Footwork drills for the jab')).toBeTruthy();
    expect(screen.getByText('· A guardian')).toBeTruthy();
    expect(screen.getByText('Why: Both say: jab, footwork')).toBeTruthy();
    expect(posts).toEqual([]);
  });

  test('Link these sends that group, then reads again', async () => {
    serve(() => respond(OVERLAPS));
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: /^Link these/ }));
    await waitFor(() => expect(gets).toHaveLength(2));
    expect(posts).toEqual([{
      athlete_id: 'ath-1', action: 'link',
      goals: [{ source: 'athlete', goal_id: 'g1' }, { source: 'family', goal_id: FAM }],
    }]);
  });

  test('a link shows its lead first and marked; Make lead and Unlink send only on a tap', async () => {
    serve(() => respond(OVERLAPS));
    await openPanel();
    await screen.findByText('Make weight');
    expect(screen.getByText('· Lead goal')).toBeTruthy();
    expect(screen.getByText('· The athlete · done')).toBeTruthy();
    expect(screen.getByText('A goal no longer listed')).toBeTruthy();
    // One Make lead: not on the lead, not on a goal no longer listed.
    expect(screen.getAllByRole('button', { name: /^Make lead/ })).toHaveLength(1);
    expect(posts).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Make lead: “Cut sugar”' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({ athlete_id: 'ath-1', action: 'lead', link_id: LINK, goal: { source: 'athlete', goal_id: 'g3' } });

    await waitFor(() => expect(screen.getByRole('button', { name: /^Unlink/ }).hasAttribute('disabled')).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: /^Unlink/ }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toEqual({ athlete_id: 'ath-1', action: 'unlink', link_id: LINK });
  });

  test('a failed read says unavailable, never "no overlaps", and offers no action', async () => {
    serve(() => respond({ error: 'boom' }, 500));
    await openPanel();
    expect(await screen.findByText(/Overlaps unavailable/)).toBeTruthy();
    expect(screen.queryByText(/overlap right now/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Link these/ })).toBeNull();
  });

  test('an unreadable answer is unavailable too', async () => {
    serve(() => respond({ ok: true, suggested: 'nope' }));
    await openPanel();
    expect(await screen.findByText(/Overlaps unavailable/)).toBeTruthy();
  });

  test('no overlaps is said only when the read succeeded with none', async () => {
    serve(() => respond({ ok: true, suggested: [], linked: [] }));
    await openPanel();
    expect(await screen.findByText('No open goals of Sam overlap right now.')).toBeTruthy();
  });

  test('one malformed element is unavailable, not a crash', async () => {
    serve(() => respond({ ok: true, suggested: [{}], linked: [] }));
    await openPanel();
    expect(await screen.findByText(/Overlaps unavailable just now/)).toBeTruthy();
    serve(() => respond({ ok: true, suggested: [], linked: [{ link_id: LINK, members: [{ source: 'athlete', goal_id: 'g1', is_lead: 'yes', goal: null }] }] }));
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText(/Overlaps unavailable just now/)).toBeTruthy();
  });

  test.each([
    ['a shared_words reason with no words', { rule: 'shared_words' }],
    ['a shared_words reason whose words are not text', { rule: 'shared_words', words: [1, 2] }],
    ['a same_area reason with no category', { rule: 'same_area' }],
    ['a reason with an unknown rule', { rule: 'merged' }],
  ])('%s is unavailable, not a crash (Codex on #2493)', async (_label, reason) => {
    const bad = JSON.parse(JSON.stringify(OVERLAPS));
    bad.suggested[0].pairs[0].reasons = [reason];
    serve(() => respond(bad));
    await openPanel();
    expect(await screen.findByText(/Overlaps unavailable just now/)).toBeTruthy();
  });

  test('a refused read says why, and does not invite a retry', async () => {
    serve(() => respond({ error: 'Forbidden: role not allowed' }, 403));
    await openPanel();
    expect(await screen.findByText('Overlaps unavailable: Forbidden: role not allowed')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
  });

  test('fields the plan does not name are never shown, even if sent', async () => {
    const leaky = JSON.parse(JSON.stringify(OVERLAPS));
    Object.assign(leaky.suggested[0].goals[0], { why_it_matters: 'SECRET-WHY', support_action: 'SECRET-SUPPORT', created_by_account_id: 'acct-9' });
    serve(() => respond(leaky));
    await openPanel();
    await screen.findByText('Faster jab and footwork');
    expect(document.body.textContent).not.toMatch(/SECRET|acct-9/);
  });

  test('a double tap sends one link', async () => {
    let release: () => void = () => {};
    serve(() => respond(OVERLAPS), () => respond({ ok: true }));
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        await new Promise<void>((resolve) => { release = resolve; });
        return respond({ ok: true });
      }
      gets.push(String(input));
      return respond(OVERLAPS);
    }) as typeof fetch;
    await openPanel();
    const button = await screen.findByRole('button', { name: /^Link these/ });
    fireEvent.click(button);
    fireEvent.click(button);
    release();
    await waitFor(() => expect(gets).toHaveLength(2));
    expect(posts).toHaveLength(1);
  });

  test('closing the panel while a link is in flight keeps it closed', async () => {
    let release: () => void = () => {};
    serve(() => respond(OVERLAPS));
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        await new Promise<void>((resolve) => { release = resolve; });
        return respond({ ok: true });
      }
      gets.push(String(input));
      return respond(OVERLAPS);
    }) as typeof fetch;
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: /^Link these/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide goals that overlap' }));
    release();
    await waitFor(() => expect(posts).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(gets).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Goals that overlap' })).toBeTruthy();
  });

  test('a dropped connection does not claim nothing changed, and reads the list again', async () => {
    serve(() => respond(OVERLAPS), () => { throw new Error('network'); });
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: /^Link these/ }));
    expect(await screen.findByText('Not linked: the connection failed. Check the list below.')).toBeTruthy();
    await waitFor(() => expect(gets).toHaveLength(2));
  });

  test('with links but nothing new to suggest, it says no new overlaps', async () => {
    serve(() => respond({ ...OVERLAPS, suggested: [] }));
    await openPanel();
    expect(await screen.findByText('No new overlaps to link right now.')).toBeTruthy();
  });

  test('a refusal shows the server\'s words', async () => {
    serve(() => respond(OVERLAPS), () => respond({ error: 'Some of these goals are already in two different links. Unlink one first.' }, 409));
    await openPanel();
    fireEvent.click(await screen.findByRole('button', { name: /^Link these/ }));
    expect(await screen.findByText('Some of these goals are already in two different links. Unlink one first.')).toBeTruthy();
  });
});
