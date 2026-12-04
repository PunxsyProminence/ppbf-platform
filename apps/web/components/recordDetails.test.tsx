/**
 * @jest-environment jsdom
 */

/*
 * One record opened by its id (lane REC, REC-1; plan #2394). What is pinned:
 * each detail asks for exactly the one id it was given; it draws a named list
 * of fields, so an account id, session_type or enjoyment a staff row carries is
 * never on screen; "Why it matters" appears only when the server sent it (the
 * coach, OD-2026-10-12-011) and not for the gym admin's named fields (F-100);
 * not found, refused and failed each read as what they are, never as an empty
 * record; an answer about another id or athlete is not shown; the athlete's
 * detail never asks for a coach review (coach-reviews/get refuses an athlete).
 */

import { act, fireEvent, render, screen } from '@testing-library/react';

import { GoalDetail, SessionDetail } from './RecordDetails';

type Answer = { status: number; body: unknown };
type Call = { url: string; method: string; body: Record<string, unknown> };

let answers: Record<string, Answer>;
let calls: Call[];

const respond = ({ status, body }: Answer) => ({ ok: status < 400, status, json: async () => body }) as Response;

beforeEach(() => {
  calls = [];
  answers = {};
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ url, method: init?.method ?? 'GET', body });
    const key = Object.keys(answers).find((path) => url.includes(path));
    return respond(key ? answers[key] : { status: 404, body: {} });
  }) as unknown as typeof fetch;
});

const callsTo = (path: string) => calls.filter((call) => call.url.includes(path));
const pageText = () => document.body.textContent ?? '';

// A pilot.sessions row as staff receive it (select *): the athlete never is sent the last three.
function staffSessionRow(overrides: Record<string, unknown> = {}) {
  return {
    session_id: 's1',
    athlete_id: 'ath-1',
    organization_id: 'org-secret',
    date: '2026-10-01',
    rpe: 7,
    rpe_method: 'athlete_post_session_self_report',
    duration_minutes: 45,
    notes: 'Felt slow',
    completed_flag: true,
    created_at: '2026-10-01T22:00:00.000Z',
    updated_at: '2026-10-01T23:30:00.000Z',
    checked_out_at: '2026-10-01T23:30:00.000Z',
    close_method: 'athlete_check_out',
    last_activity_at: '2026-10-01T23:30:00.000Z',
    inactivity_minutes: null,
    session_type: 'sparring_day',
    enjoyment: 4,
    ...overrides,
  };
}

async function show(node: React.ReactElement) {
  render(node);
  await act(async () => {});
}

describe('SessionDetail', () => {
  test('staff: asks for exactly that session, draws the named fields and none of the withheld ones', async () => {
    answers['/api/pilot/sessions/get'] = { status: 200, body: { found: true, session: staffSessionRow() } };
    answers['/api/pilot/coach-reviews/list'] = { status: 200, body: { items: [] } };
    await show(<SessionDetail sessionId="s1" athleteId="ath-1" reader="staff" />);

    expect(callsTo('/api/pilot/sessions/get')).toEqual([
      expect.objectContaining({ method: 'POST', body: { session_id: 's1' } }),
    ]);
    const text = pageText();
    expect(text).toContain('RPE 7, the athlete’s own rating after the session');
    expect(text).toContain('45 minutes');
    expect(text).toContain('October 1, 2026');
    expect(text).toContain('The athlete checked out');
    expect(text).not.toContain('org-secret');
    expect(text).not.toContain('sparring');
    expect(text).not.toMatch(/enjoy/i);
  });

  test('an RPE from before the method was kept says how it was rated is not recorded; nulls are not recorded, not zero', async () => {
    answers['/api/pilot/sessions/get'] = {
      status: 200,
      body: { found: true, session: staffSessionRow({ rpe_method: 'UNKNOWN', duration_minutes: null, checked_out_at: null, close_method: null }) },
    };
    answers['/api/pilot/coach-reviews/list'] = { status: 200, body: { items: [] } };
    await show(<SessionDetail sessionId="s1" athleteId="ath-1" reader="staff" />);
    const text = pageText();
    expect(text).toContain('RPE 7. How it was rated was not recorded.');
    expect(text).toContain('Minutes trainedNot recorded');
    expect(text).toContain('Checked outTime not recorded');
    expect(text).toContain('How it closedNot recorded');
    expect(text).not.toContain('0 minutes');
  });

  test('staff: lists the session\'s coach reviews, and Open review asks for exactly that review', async () => {
    answers['/api/pilot/sessions/get'] = { status: 200, body: { found: true, session: staffSessionRow() } };
    answers['/api/pilot/coach-reviews/list'] = {
      status: 200,
      body: { items: [{ review_id: 'r1', session_id: 's1', coach_id: 'coach.login@example.org', decision: 'reduce_load', notes: 'Back off the bag work', approved_flag: true, created_at: '2026-10-02T12:00:00.000Z', updated_at: '2026-10-02T12:00:00.000Z' }] },
    };
    answers['/api/pilot/coach-reviews/get'] = {
      status: 200,
      body: { found: true, athlete_id: 'ath-1', review: { review_id: 'r1', session_id: 's1', coach_id: 'coach.login@example.org', decision: 'reduce_load', notes: 'Back off the bag work', approved_flag: true, created_at: '2026-10-02T12:00:00.000Z', updated_at: '2026-10-02T12:00:00.000Z' } },
    };
    await show(<SessionDetail sessionId="s1" athleteId="ath-1" reader="staff" />);

    expect(callsTo('/api/pilot/coach-reviews/list')).toHaveLength(1);
    expect(callsTo('/api/pilot/coach-reviews/list')[0].url).toMatch(/coach-reviews\/list\?session_id=s1$/);
    expect(pageText()).toContain('reduce load · October 2, 2026');
    expect(callsTo('/api/pilot/coach-reviews/get')).toHaveLength(0);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Open review/ }));
    });
    expect(callsTo('/api/pilot/coach-reviews/get')).toEqual([
      expect.objectContaining({ method: 'POST', body: { review_id: 'r1' } }),
    ]);
    const text = pageText();
    expect(text).toContain('Back off the bag work');
    expect(text).toContain('ApprovedYes');
    expect(text).not.toContain('coach.login@example.org');
  });

  test('a review answered for another athlete is not shown', async () => {
    answers['/api/pilot/sessions/get'] = { status: 200, body: { found: true, session: staffSessionRow() } };
    answers['/api/pilot/coach-reviews/list'] = {
      status: 200,
      body: { items: [{ review_id: 'r1', session_id: 's1', decision: 'continue', notes: '', approved_flag: false, created_at: '2026-10-02T12:00:00.000Z' }] },
    };
    answers['/api/pilot/coach-reviews/get'] = {
      status: 200,
      body: { found: true, athlete_id: 'ath-2', review: { review_id: 'r1', session_id: 's1', decision: 'continue', notes: 'Someone else', approved_flag: false } },
    };
    await show(<SessionDetail sessionId="s1" athleteId="ath-1" reader="staff" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Open review/ }));
    });
    expect(pageText()).not.toContain('Someone else');
    expect(pageText()).toContain('This review could not be loaded. Try again.');
  });

  test('athlete: named fields in their own words, and no coach review is asked for', async () => {
    answers['/api/pilot/sessions/get'] = {
      status: 200,
      body: { found: true, session: { ...staffSessionRow({ close_method: 'staff_check_out' }), organization_id: undefined, session_type: undefined, enjoyment: undefined } },
    };
    await show(<SessionDetail sessionId="s1" athleteId="ath-1" reader="athlete" />);
    const text = pageText();
    expect(text).toContain('RPE 7, your own rating after the session');
    expect(text).toContain('Staff checked you out');
    expect(callsTo('/api/pilot/coach-reviews')).toEqual([]);
  });

  test.each([
    ['found:false', { status: 200, body: { found: false } }, 'This session was not found.'],
    ['a refusal', { status: 403, body: { error: 'Forbidden' } }, 'You do not have access to this session.'],
    ['a failed read', { status: 500, body: { error: 'Internal server error' } }, 'This session could not be loaded. Try again.'],
    ['another session\'s row', { status: 200, body: { found: true, session: staffSessionRow({ session_id: 's9' }) } }, 'This session could not be loaded. Try again.'],
    ['another athlete\'s row', { status: 200, body: { found: true, session: staffSessionRow({ athlete_id: 'ath-2' }) } }, 'This session could not be loaded. Try again.'],
  ])('%s reads as what it is, never as an empty record', async (_label, answer, words) => {
    answers['/api/pilot/sessions/get'] = answer;
    await show(<SessionDetail sessionId="s1" athleteId="ath-1" reader="staff" />);
    expect(pageText()).toContain(words);
    expect(pageText()).not.toContain('Minutes trained');
    // No reviews are asked for a session that did not load.
    expect(callsTo('/api/pilot/coach-reviews')).toEqual([]);
  });

  test('a failed coach-review list says so; it is never "no reviews"', async () => {
    answers['/api/pilot/sessions/get'] = { status: 200, body: { found: true, session: staffSessionRow() } };
    answers['/api/pilot/coach-reviews/list'] = { status: 500, body: {} };
    await show(<SessionDetail sessionId="s1" athleteId="ath-1" reader="staff" />);
    expect(pageText()).toContain('Coach reviews could not be loaded. Try again.');
    expect(pageText()).not.toContain('No coach reviews of this session.');
  });
});

describe('GoalDetail', () => {
  const ownWordsRow = {
    goal_id: 'go2',
    athlete_id: 'ath-1',
    title: 'Keep my hands up',
    target_date: null,
    metric: '',
    status: 'active',
    category: null,
    progress_percent: null,
    goal_kind: 'own_words',
    own_words: 'I drop my right after the jab',
    why_it_matters: 'I want to box at the regional show',
    set_by_role: 'athlete',
    reached_at: null,
    created_at: '2026-09-01T12:00:00.000Z',
    updated_at: '2026-09-02T12:00:00.000Z',
  };

  test('coach: the whole row is sent, so own words and why it matters are drawn; null progress is not 0%', async () => {
    answers['/api/pilot/goals/get'] = { status: 200, body: { found: true, goal: ownWordsRow } };
    await show(<GoalDetail goalId="go2" athleteId="ath-1" />);
    expect(callsTo('/api/pilot/goals/get')).toEqual([
      expect.objectContaining({ method: 'POST', body: { goal_id: 'go2' } }),
    ]);
    const text = pageText();
    expect(text).toContain('In their own words');
    expect(text).toContain('I drop my right after the jab');
    expect(text).toContain('Why it matters');
    expect(text).toContain('I want to box at the regional show');
    expect(text).toContain('ProgressNot reported yet');
    expect(text).toContain('No target date');
    expect(text).not.toContain('0%');
  });

  test('gym admin: named fields only (F-100), so no "Why it matters" heading at all', async () => {
    // toFamilyGoal's own-words shape: no athlete_id, own words or reason line.
    answers['/api/pilot/goals/get'] = {
      status: 200,
      body: { found: true, goal: { goal_id: 'go2', title: 'Keep my hands up', target_date: null, reached_at: null, created_at: '2026-09-01T12:00:00.000Z' } },
    };
    await show(<GoalDetail goalId="go2" athleteId="ath-1" />);
    const text = pageText();
    expect(text).toContain('ReachedNot yet');
    expect(text).not.toContain('Why it matters');
    expect(text).not.toContain('In their own words');
  });

  test('a SMART goal shows its category, progress and measure', async () => {
    answers['/api/pilot/goals/get'] = {
      status: 200,
      body: { found: true, goal: { ...ownWordsRow, goal_id: 'go1', goal_kind: 'smart', title: 'Make weight', metric: 'kg', category: 'Conditioning', progress_percent: 40, own_words: '', why_it_matters: '', target_date: '2026-11-15' } },
    };
    await show(<GoalDetail goalId="go1" athleteId="ath-1" />);
    const text = pageText();
    expect(text).toContain('SMART goal');
    expect(text).toContain('Conditioning');
    expect(text).toContain('40%');
    expect(text).toContain('November 15, 2026');
    expect(text).not.toContain('Why it matters');
  });

  test.each([
    ['found:false', { status: 200, body: { found: false } }, 'This goal was not found.'],
    ['a refusal', { status: 403, body: {} }, 'You do not have access to this goal.'],
    ['a failed read', { status: 503, body: {} }, 'This goal could not be loaded. Try again.'],
  ])('%s reads as what it is', async (_label, answer, words) => {
    answers['/api/pilot/goals/get'] = answer;
    await show(<GoalDetail goalId="go2" athleteId="ath-1" />);
    expect(pageText()).toContain(words);
  });

  test('the toggles carry the tap class', async () => {
    answers['/api/pilot/sessions/get'] = { status: 200, body: { found: true, session: staffSessionRow() } };
    answers['/api/pilot/coach-reviews/list'] = {
      status: 200,
      body: { items: [{ review_id: 'r1', session_id: 's1', decision: 'continue', notes: '', approved_flag: false, created_at: '2026-10-02T12:00:00.000Z' }] },
    };
    await show(<SessionDetail sessionId="s1" athleteId="ath-1" reader="staff" />);
    expect(screen.getByRole('button', { name: /Open review/ }).className).toContain('btn--tap');
  });
});
