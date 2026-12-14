import { NextRequest } from 'next/server';

import { PATCH } from './route';
import { requirePrincipal } from '@/src/server/pilot/http';
import {
  SessionRunMovedError,
  SessionScriptRunError,
  finishSessionScriptRun,
  finishSessionScriptRunWith,
  keyedSessionScriptRunAction,
  moveSessionScriptRunCursor,
  pauseSessionScriptRun,
  resumeSessionScriptRun,
  setSessionScriptRunShowOnWall,
} from '@/src/server/pilot/sessionScriptRuns';
import { SessionRunClassError, markSessionNoShowsAbsent, setSessionRunClass } from '@/src/server/pilot/sessionRunClass';
import { contactLevelsOnFinish, PresentNotShownError, presentShownOnFinish } from '@/src/server/pilot/sessionRunAthletes';
import { sessionRunNotes } from '@/src/server/pilot/appNotes';

// requireRole and jsonError stay real; gating and error mapping are the point of this suite.
jest.mock('@/src/server/pilot/http', () => ({
  ...jest.requireActual('@/src/server/pilot/http'),
  requirePrincipal: jest.fn(),
}));
jest.mock('@/src/server/pilot/sessionRunClass', () => ({
  ...jest.requireActual('@/src/server/pilot/sessionRunClass'),
  setSessionRunClass: jest.fn(),
  markSessionNoShowsAbsent: jest.fn(),
}));
// The notes engine is appNotesSessionRun.pg.test.ts's; here only what the route hands it and answers.
jest.mock('@/src/server/pilot/appNotes', () => ({
  ...jest.requireActual('@/src/server/pilot/appNotes'),
  sessionRunNotes: jest.fn(),
}));
// Real, watched: who the levels are saved as is the route's to say.
jest.mock('@/src/server/pilot/sessionRunAthletes', () => {
  const actual = jest.requireActual('@/src/server/pilot/sessionRunAthletes');
  return {
    ...actual,
    contactLevelsOnFinish: jest.fn(actual.contactLevelsOnFinish),
    presentShownOnFinish: jest.fn(actual.presentShownOnFinish),
  };
});
jest.mock('@/src/server/pilot/sessionScriptRuns', () => ({
  ...jest.requireActual('@/src/server/pilot/sessionScriptRuns'),
  finishSessionScriptRun: jest.fn(),
  finishSessionScriptRunWith: jest.fn(),
  keyedSessionScriptRunAction: jest.fn(),
  moveSessionScriptRunCursor: jest.fn(),
  pauseSessionScriptRun: jest.fn(),
  resumeSessionScriptRun: jest.fn(),
  setSessionScriptRunShowOnWall: jest.fn(),
}));

const mockPrincipal = jest.mocked(requirePrincipal);
const mockAdvance = jest.mocked(moveSessionScriptRunCursor);
const mockPause = jest.mocked(pauseSessionScriptRun);
const mockResume = jest.mocked(resumeSessionScriptRun);
const mockFinish = jest.mocked(finishSessionScriptRun);
const mockShowOnWall = jest.mocked(setSessionScriptRunShowOnWall);
const mockTie = jest.mocked(setSessionRunClass);
const mockNoShows = jest.mocked(markSessionNoShowsAbsent);
const mockKeyed = jest.mocked(keyedSessionScriptRunAction);
const mockFinishWith = jest.mocked(finishSessionScriptRunWith);
const mockLevelsOnFinish = jest.mocked(contactLevelsOnFinish);
const mockNotes = jest.mocked(sessionRunNotes);

const RUN_ID = 'ssrun_1';

const liveRun = {
  organization_id: 'org-1',
  run_id: RUN_ID,
  script_id: 'scr-1',
  script_version: 1,
  activity_id: null,
  delivered_by_account_id: 'acct-coach',
  delivered_on: '2026-08-09',
  athletes_present: 9,
  blocks_completed: null,
  reset_protocol_used: false,
  deviation_note: '',
  what_worked: '',
  what_did_not: '',
  created_at: '2026-08-09T16:00:00.000Z',
  run_state: 'in_progress' as const,
  started_at: '2026-08-09T16:00:00.000Z',
  ended_at: null,
  current_block_id: 'blk-2',
  paused_at: null,
  paused_seconds: 0,
  show_on_wall: false,
  class_id: null,
  elapsed_seconds: 300,
  is_paused: false,
};

function asCoach(role = 'coach') {
  mockPrincipal.mockResolvedValue({
    accountId: 'acct-coach',
    organizationId: 'org-1',
    role,
  } as Awaited<ReturnType<typeof requirePrincipal>>);
}

function patch(body: unknown, runId = RUN_ID) {
  const request = new NextRequest(`http://localhost/api/pilot/session-scripts/runs/${runId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
  return PATCH(request, { params: Promise.resolve({ runId }) });
}

beforeEach(() => {
  jest.clearAllMocks();
  asCoach();
  mockAdvance.mockResolvedValue(liveRun);
  mockPause.mockResolvedValue(liveRun);
  mockResume.mockResolvedValue({ ...liveRun, is_paused: false });
  mockFinish.mockResolvedValue({ ...liveRun, run_state: 'completed', ended_at: 'x' } as never);
  mockShowOnWall.mockResolvedValue({ ...liveRun, show_on_wall: true });
});

describe('action dispatch', () => {
  it('requires a known action and names the allowed set', async () => {
    const response = await patch({});
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toContain('advance|pause|resume|finish|show_on_wall');
  });

  it.each(['complete', 'start', 'delete', ''])('refuses unknown action %s', async (action) => {
    const response = await patch({ action });
    expect(response.status).toBe(400);
    expect(mockAdvance).not.toHaveBeenCalled();
    expect(mockFinish).not.toHaveBeenCalled();
  });

  // A PATCH that took column values could set run_state to completed while leaving ended_at unset.
  // Naming the action is what keeps that decision on the server.
  it('refuses a body that tries to set columns directly', async () => {
    const response = await patch({ action: 'pause', run_state: 'completed' });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'UNEXPECTED_FIELD:run_state' });
    expect(mockPause).not.toHaveBeenCalled();
  });

  it.each(['athlete', 'parent', 'board'])('refuses role %s before touching the module', async (role) => {
    asCoach(role);
    const response = await patch({ action: 'pause' });
    expect(response.status).toBe(403);
    expect(mockPause).not.toHaveBeenCalled();
  });

  // Gym work, done from the gym's own accounts (OD-2026-10-08-003 PLAN-3 names this verb).
  it.each([
    [{ action: 'advance', to_block_id: 'blk-3' }],
    [{ action: 'pause' }],
    [{ action: 'resume' }],
    [{ action: 'show_on_wall', show: true }],
    [{ action: 'finish' }],
  ])('refuses platform_owner on %j before touching the module', async (body) => {
    asCoach('platform_owner');
    const response = await patch(body);
    expect(response.status).toBe(403);
    expect(mockAdvance).not.toHaveBeenCalled();
    expect(mockPause).not.toHaveBeenCalled();
    expect(mockResume).not.toHaveBeenCalled();
    expect(mockShowOnWall).not.toHaveBeenCalled();
    expect(mockFinish).not.toHaveBeenCalled();
  });

  it.each(['organization_admin', 'admin', 'coach'])('lets role %s move a run', async (role) => {
    asCoach(role);
    const response = await patch({ action: 'pause' });
    expect(response.status).toBe(200);
    expect(mockPause).toHaveBeenCalledTimes(1);
  });
});

describe('advance', () => {
  it('moves the cursor to the requested block', async () => {
    const response = await patch({ action: 'advance', to_block_id: 'blk-3' });
    expect(response.status).toBe(200);
    expect(mockAdvance).toHaveBeenCalledWith('org-1', 'acct-coach', RUN_ID, 'blk-3');
  });

  it('requires to_block_id, because the client does not own block order', async () => {
    const response = await patch({ action: 'advance' });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'to_block_id' });
    expect(mockAdvance).not.toHaveBeenCalled();
  });

  it.each([['an empty string', ''], ['whitespace', '   ']])(
    'rejects to_block_id given %s',
    async (_label, value) => {
      const response = await patch({ action: 'advance', to_block_id: value });
      expect(response.status).toBe(400);
      expect(mockAdvance).not.toHaveBeenCalled();
    },
  );

  it('trims the block id rather than passing padding through to SQL', async () => {
    await patch({ action: 'advance', to_block_id: '  blk-3  ' });
    expect(mockAdvance).toHaveBeenCalledWith('org-1', 'acct-coach', RUN_ID, 'blk-3');
  });

  it('refuses extra fields alongside advance', async () => {
    const response = await patch({ action: 'advance', to_block_id: 'blk-3', force: true });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'UNEXPECTED_FIELD:force' });
  });

  // WEEKONE-1 PR c: the step the screen was on at the tap. Missing is not null.
  it.each([
    ['a step', { from_block_id: ' blk-2 ' }, ['blk-2']],
    ['null ("no step yet")', { from_block_id: null }, [null]],
    ['the field missing (an older page): as today', {}, []],
  ])('passes from_block_id given %s', async (_label, extra, from) => {
    const response = await patch({ action: 'advance', to_block_id: 'blk-3', ...extra });
    expect(response.status).toBe(200);
    expect(mockAdvance).toHaveBeenCalledWith('org-1', 'acct-coach', RUN_ID, 'blk-3', ...from);
  });

  it.each([['an empty string', ''], ['whitespace', '  '], ['a number', 3], ['an object', {}]])(
    'refuses from_block_id given %s',
    async (_label, value) => {
      const response = await patch({ action: 'advance', to_block_id: 'blk-3', from_block_id: value });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: 'from_block_id' });
      expect(mockAdvance).not.toHaveBeenCalled();
    },
  );

  it('a move refused because the class is on another step answers 409 and names that step', async () => {
    mockAdvance.mockRejectedValue(new SessionRunMovedError('blk-5'));
    const response = await patch({ action: 'advance', to_block_id: 'blk-3', from_block_id: 'blk-2' });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: 'SESSION_RUN_MOVED_ELSEWHERE', current_block_id: 'blk-5' });
  });

  // The invariant the FK cannot hold: a block from another script exists, so only the module can
  // refuse it, and the refusal must reach the client with its own status.
  it('surfaces a cross-script cursor as 422 with its own code', async () => {
    mockAdvance.mockRejectedValue(
      new SessionScriptRunError('SESSION_RUN_BLOCK_NOT_IN_SCRIPT', 422),
    );
    const response = await patch({ action: 'advance', to_block_id: 'blk-other' });
    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toEqual({ error: 'SESSION_RUN_BLOCK_NOT_IN_SCRIPT' });
  });
});

describe('pause and resume', () => {
  it('pauses', async () => {
    expect((await patch({ action: 'pause' })).status).toBe(200);
    expect(mockPause).toHaveBeenCalledWith('org-1', 'acct-coach', RUN_ID);
  });

  it('resumes', async () => {
    expect((await patch({ action: 'resume' })).status).toBe(200);
    expect(mockResume).toHaveBeenCalledWith('org-1', 'acct-coach', RUN_ID);
  });

  it.each(['pause', 'resume'])('refuses extra fields alongside %s', async (action) => {
    const response = await patch({ action, paused_seconds: 999 });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'UNEXPECTED_FIELD:paused_seconds' });
  });

  it('reports a pause on an already-finished run as 409, not as success', async () => {
    mockPause.mockRejectedValue(new SessionScriptRunError('SESSION_RUN_NOT_LIVE', 409));
    const response = await patch({ action: 'pause' });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: 'SESSION_RUN_NOT_LIVE' });
  });
});

describe('finish', () => {
  it('defaults to completed when no outcome is given', async () => {
    expect((await patch({ action: 'finish' })).status).toBe(200);
    expect(mockFinish).toHaveBeenCalledWith(
      'org-1',
      'acct-coach',
      RUN_ID,
      expect.objectContaining({ runState: 'completed' }),
    );
  });

  // A session cut short by an injury or an empty room is not a completed delivery, and recording it
  // as one would enter it in history as if the plan had been taught.
  it('records abandoned as abandoned', async () => {
    await patch({ action: 'finish', run_state: 'abandoned', deviation_note: 'injury' });
    expect(mockFinish).toHaveBeenCalledWith(
      'org-1',
      'acct-coach',
      RUN_ID,
      expect.objectContaining({ runState: 'abandoned', deviationNote: 'injury' }),
    );
  });

  it.each(['in_progress', 'paused', 'done', ''])('rejects run_state %s', async (value) => {
    const response = await patch({ action: 'finish', run_state: value });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toContain('completed|abandoned');
    expect(mockFinish).not.toHaveBeenCalled();
  });

  it('carries the whole debrief through', async () => {
    await patch({
      action: 'finish',
      blocks_completed: 6,
      athletes_present: 12,
      reset_protocol_used: true,
      deviation_note: 'skipped conditioning',
      what_worked: 'slip drill',
      what_did_not: 'footwork ladder',
    });
    expect(mockFinish).toHaveBeenCalledWith('org-1', 'acct-coach', RUN_ID, {
      runState: 'completed',
      blocksCompleted: 6,
      athletesPresent: 12,
      resetProtocolUsed: true,
      deviationNote: 'skipped conditioning',
      whatWorked: 'slip drill',
      whatDidNot: 'footwork ladder',
    });
  });

  // Zero blocks completed is a real outcome -- a session that started and taught nothing -- and
  // must not be coerced into "unknown".
  it('accepts zero blocks completed', async () => {
    await patch({ action: 'finish', blocks_completed: 0 });
    expect(mockFinish).toHaveBeenCalledWith(
      'org-1',
      'acct-coach',
      RUN_ID,
      expect.objectContaining({ blocksCompleted: 0 }),
    );
  });

  // RUNS-1 (26C-F2): the blocks the coach left ticked reach the finish; the count is theirs.
  it('passes the ticked blocks through, an empty list included', async () => {
    await patch({ action: 'finish', blocks_done: ['blk-1', 'blk-3'] });
    expect(mockFinish).toHaveBeenCalledWith('org-1', 'acct-coach', RUN_ID, expect.objectContaining({
      blocksDone: ['blk-1', 'blk-3'],
      blocksCompleted: null,
    }));
    mockFinish.mockClear();
    await patch({ action: 'finish', blocks_done: [] });
    expect(mockFinish).toHaveBeenCalledWith('org-1', 'acct-coach', RUN_ID, expect.objectContaining({ blocksDone: [] }));
  });

  it('a finish without ticks sends no blocksDone at all (the typed count stands)', async () => {
    await patch({ action: 'finish', blocks_completed: 2 });
    expect(mockFinish.mock.calls[0][3]).not.toHaveProperty('blocksDone');
  });

  it.each([
    ['not a list', 'blk-1'],
    ['an empty id', ['blk-1', ' ']],
    ['a non-string id', ['blk-1', 7]],
    ['a repeated id', ['blk-1', 'blk-1']],
    ['too many ids', Array.from({ length: 201 }, (_, i) => `blk-${i}`)],
  ])('refuses blocks_done that is %s', async (_label, value) => {
    const response = await patch({ action: 'finish', blocks_done: value });
    expect(response.status).toBe(400);
    expect(mockFinish).not.toHaveBeenCalled();
  });

  it('refuses ticked blocks and a typed count together', async () => {
    const response = await patch({ action: 'finish', blocks_done: ['blk-1'], blocks_completed: 1 });
    expect(response.status).toBe(400);
    expect(mockFinish).not.toHaveBeenCalled();
  });

  it.each([
    ['blocks_completed', -1],
    ['blocks_completed', 1.5],
    ['athletes_present', -3],
    ['reset_protocol_used', 'yes'],
    ['deviation_note', 42],
    ['what_worked', {}],
  ])('rejects %s given an invalid value', async (field, value) => {
    const response = await patch({ action: 'finish', [field]: value });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: field });
    expect(mockFinish).not.toHaveBeenCalled();
  });

  it('refuses fields that are not part of the debrief', async () => {
    const response = await patch({ action: 'finish', started_at: 'now' });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'UNEXPECTED_FIELD:started_at' });
  });

  it('reports re-finishing a settled run as 409', async () => {
    mockFinish.mockRejectedValue(new SessionScriptRunError('SESSION_RUN_NOT_LIVE', 409));
    expect((await patch({ action: 'finish' })).status).toBe(409);
  });
});

describe('show_on_wall', () => {
  it.each([true, false])('sets the switch to %s for the delivering coach', async (show) => {
    const response = await patch({ action: 'show_on_wall', show });
    expect(response.status).toBe(200);
    expect(mockShowOnWall).toHaveBeenCalledWith('org-1', 'acct-coach', RUN_ID, show);
    await expect(response.json()).resolves.toEqual({ run: { ...liveRun, show_on_wall: true } });
  });

  // An explicit value, never a toggle, and never a string: "false" is truthy in most places it
  // could end up, and a retried "take it off the TV" must not put it back on.
  it.each([
    ['missing', undefined],
    ['the string "false"', 'false'],
    ['the string "true"', 'true'],
    ['1', 1],
    ['null', null],
  ])('rejects show given %s', async (_label, value) => {
    const response = await patch({ action: 'show_on_wall', show: value });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'show:expected true|false' });
    expect(mockShowOnWall).not.toHaveBeenCalled();
  });

  it('refuses extra fields alongside show_on_wall', async () => {
    const response = await patch({ action: 'show_on_wall', show: true, run_state: 'completed' });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'UNEXPECTED_FIELD:run_state' });
    expect(mockShowOnWall).not.toHaveBeenCalled();
  });

  it.each(['athlete', 'parent', 'board'])('refuses role %s before touching the module', async (role) => {
    asCoach(role);
    const response = await patch({ action: 'show_on_wall', show: true });
    expect(response.status).toBe(403);
    expect(mockShowOnWall).not.toHaveBeenCalled();
  });

  it('reports the switch on a settled run as 409', async () => {
    mockShowOnWall.mockRejectedValue(new SessionScriptRunError('SESSION_RUN_NOT_LIVE', 409));
    const response = await patch({ action: 'show_on_wall', show: true });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: 'SESSION_RUN_NOT_LIVE' });
  });
});

describe("another coach's run", () => {
  // Same code and status as a run that does not exist, so the route cannot be used to discover
  // which run ids are real.
  it.each(['advance', 'pause', 'resume', 'finish', 'show_on_wall'])(
    'is indistinguishable from a missing run on %s',
    async (action) => {
      const notFound = new SessionScriptRunError('SESSION_RUN_NOT_FOUND', 404);
      mockAdvance.mockRejectedValue(notFound);
      mockPause.mockRejectedValue(notFound);
      mockResume.mockRejectedValue(notFound);
      mockFinish.mockRejectedValue(notFound);
      mockShowOnWall.mockRejectedValue(notFound);

      const body =
        action === 'advance'
          ? { action, to_block_id: 'blk-3' }
          : action === 'show_on_wall'
            ? { action, show: true }
            : { action };
      const response = await patch(body);
      expect(response.status).toBe(404);
      await expect(response.json()).resolves.toEqual({ error: 'SESSION_RUN_NOT_FOUND' });
    },
  );
});

describe('run id', () => {
  it('rejects a blank run id in the path', async () => {
    const response = await patch({ action: 'pause' }, '   ');
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'run_id' });
    expect(mockPause).not.toHaveBeenCalled();
  });
});

// D4 (OD-2026-10-21-002; OD-2026-10-21-004 ruling 3).
describe('tie_class and mark_no_shows', () => {
  const ACTOR = { organizationId: 'org-1', accountId: 'acct-coach', role: 'coach', athleteId: undefined };

  it('ties to a class (trimmed) or unties with null, as the session\'s actor, and answers what was copied', async () => {
    mockTie.mockResolvedValue({ class_id: 'class-1', copied: [{ athlete_id: 'ath-1', effect: 'created' }], released: [] });
    const response = await patch({ action: 'tie_class', class_id: ' class-1 ' });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ class_id: 'class-1', copied: [{ athlete_id: 'ath-1', effect: 'created' }], released: [] });
    expect(mockTie).toHaveBeenCalledWith(ACTOR, RUN_ID, 'class-1', null);
    mockTie.mockResolvedValue({ class_id: null, copied: [], released: [] });
    await patch({ action: 'tie_class', class_id: null });
    expect(mockTie).toHaveBeenLastCalledWith(ACTOR, RUN_ID, null, null);
  });

  it('passes the tie\'s request key, and answers a resend of a recorded key as the module does', async () => {
    mockTie.mockResolvedValue({ class_id: 'class-2', copied: [], released: [], replayed: true, live: true });
    const response = await patch({ action: 'tie_class', class_id: 'class-1', request_key: 'key-tie' });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ class_id: 'class-2', copied: [], released: [], replayed: true, live: true });
    expect(mockTie).toHaveBeenCalledWith(ACTOR, RUN_ID, 'class-1', 'key-tie');
  });

  it.each([[{ action: 'tie_class' }], [{ action: 'tie_class', class_id: '' }], [{ action: 'tie_class', class_id: 7 }]])(
    'refuses %j: class_id must be a class id or null',
    async (body) => {
      const response = await patch(body);
      expect(response.status).toBe(400);
      expect(mockTie).not.toHaveBeenCalled();
    },
  );

  it('refuses extra fields on either action', async () => {
    for (const body of [{ action: 'tie_class', class_id: 'c', run_state: 'x' }, { action: 'mark_no_shows', athlete_ids: ['a'], class_id: 'c', tapped_ms_ago: 0 }]) {
      const response = await patch(body);
      expect(response.status).toBe(400);
    }
    expect(mockTie).not.toHaveBeenCalled();
    expect(mockNoShows).not.toHaveBeenCalled();
  });

  it('marks the no-shows only when asked, passing the names, class and key the screen sent, and answers who', async () => {
    mockNoShows.mockResolvedValue({ marked: ['ath-2'] });
    const response = await patch({ action: 'mark_no_shows', athlete_ids: ['ath-2', 'ath-3'], class_id: 'class-1', request_key: 'key-1' });
    await expect(response.json()).resolves.toEqual({ marked: ['ath-2'] });
    expect(mockNoShows).toHaveBeenCalledWith(ACTOR, RUN_ID, { athleteIds: ['ath-2', 'ath-3'], classId: 'class-1', requestKey: 'key-1', pageId: null });
    await patch({ action: 'mark_no_shows', athlete_ids: ['ath-2'], class_id: 'class-1' });
    expect(mockNoShows).toHaveBeenLastCalledWith(ACTOR, RUN_ID, { athleteIds: ['ath-2'], classId: 'class-1', requestKey: null, pageId: null });
  });

  // OVERWATCH 7160191377: a tap names its athletes; the server never works the set out itself.
  const NUL = String.fromCharCode(0);
  const LONE_HIGH = String.fromCharCode(0xd800);
  const LONE_LOW = String.fromCharCode(0xdc00);
  it.each([
    [{ action: 'mark_no_shows', class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: ['ath-1'] }],
    [{ action: 'mark_no_shows', athlete_ids: ['ath-1'], class_id: '' }],
    [{ action: 'mark_no_shows', athlete_ids: ['ath-1'], class_id: 7 }],
    [{ action: 'mark_no_shows', athlete_ids: ['ath-1'], class_id: `class${LONE_HIGH}` }],
    [{ action: 'mark_no_shows', athlete_ids: [`ath${LONE_HIGH}1`], class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: [`ath${LONE_LOW}1`], class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: ['ath-1'], class_id: 'class-1', request_key: `key${LONE_LOW}` }],
    [{ action: 'mark_no_shows', athlete_ids: [], class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: 'ath-1', class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: ['ath-1', ' '], class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: ['ath-1', 7], class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: [`ath${NUL}1`], class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: ['x'.repeat(201)], class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: Array.from({ length: 501 }, (_, i) => `ath-${i}`), class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: ['ath-1'], request_key: '', class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: ['ath-1'], request_key: null, class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: ['ath-1'], request_key: 'k'.repeat(201), class_id: 'class-1' }],
    [{ action: 'mark_no_shows', athlete_ids: ['ath-1'], request_key: `key${NUL}`, class_id: 'class-1' }],
  ])('refuses %j before touching the module', async (body) => {
    const response = await patch(body);
    expect(response.status).toBe(400);
    expect(mockNoShows).not.toHaveBeenCalled();
  });

  it('passes the page a kept tap was made on, or null without one', async () => {
    mockNoShows.mockResolvedValue({ marked: [] });
    await patch({ action: 'mark_no_shows', athlete_ids: ['ath-1'], class_id: 'class-1', request_key: 'key-1', page_id: 'page-1' });
    expect(mockNoShows).toHaveBeenLastCalledWith(ACTOR, RUN_ID, { athleteIds: ['ath-1'], classId: 'class-1', requestKey: 'key-1', pageId: 'page-1' });
    await patch({ action: 'mark_no_shows', athlete_ids: ['ath-1'], class_id: 'class-1' });
    expect(mockNoShows).toHaveBeenLastCalledWith(ACTOR, RUN_ID, { athleteIds: ['ath-1'], classId: 'class-1', requestKey: null, pageId: null });
  });

  it.each([[''], [7], [null], ['p'.repeat(201)], [`p${String.fromCharCode(0)}`], [`p${String.fromCharCode(0xdc00)}`]])(
    'refuses a page_id of %j before touching the module',
    async (pageId) => {
      const response = await patch({ action: 'mark_no_shows', athlete_ids: ['ath-1'], class_id: 'class-1', page_id: pageId });
      expect(response.status).toBe(400);
      expect(mockNoShows).not.toHaveBeenCalled();
    },
  );

  it('takes a surrogate pair, which jsonb can store', async () => {
    mockNoShows.mockResolvedValue({ marked: [] });
    const pair = String.fromCharCode(0xd83e, 0xdd4a);
    expect((await patch({ action: 'mark_no_shows', athlete_ids: [`ath-${pair}`], class_id: 'class-1', request_key: `key-${pair}` })).status).toBe(200);
  });

  it('takes up to 500 names of up to 200 characters each, and a key of up to 200', async () => {
    mockNoShows.mockResolvedValue({ marked: [] });
    const names = Array.from({ length: 500 }, (_, i) => `ath-${i}`.padEnd(200, 'x'));
    expect((await patch({ action: 'mark_no_shows', athlete_ids: names, class_id: 'c'.repeat(200), request_key: 'k'.repeat(200) })).status).toBe(200);
    expect(mockNoShows).toHaveBeenCalledWith(ACTOR, RUN_ID, { athleteIds: names, classId: 'c'.repeat(200), requestKey: 'k'.repeat(200), pageId: null });
  });

  it('answers a class refusal with its status, code and plain message', async () => {
    mockTie.mockRejectedValueOnce(new SessionRunClassError('SESSION_CLASS_ALREADY_LIVE', 409));
    const tie = await patch({ action: 'tie_class', class_id: 'class-1' });
    expect(tie.status).toBe(409);
    expect(await tie.json()).toEqual({ error: 'SESSION_CLASS_ALREADY_LIVE', message: expect.stringMatching(/already running this class/) });
    mockNoShows.mockRejectedValueOnce(new SessionRunClassError('SESSION_RUN_NOT_TIED', 409));
    const noShows = await patch({ action: 'mark_no_shows', athlete_ids: ['ath-1'], class_id: 'class-1' });
    expect(noShows.status).toBe(409);
    expect(await noShows.json()).toEqual({ error: 'SESSION_RUN_NOT_TIED', message: expect.any(String) });
  });

  it.each(['platform_owner', 'athlete', 'parent'])('refuses %s before touching the module', async (role) => {
    asCoach(role);
    for (const body of [{ action: 'tie_class', class_id: 'class-1' }, { action: 'mark_no_shows', athlete_ids: ['ath-1'], class_id: 'class-1' }]) {
      expect((await patch(body)).status).toBe(403);
    }
    expect(mockTie).not.toHaveBeenCalled();
    expect(mockNoShows).not.toHaveBeenCalled();
  });
});

// OVERWATCH 7170099938 on #2178: every run action may carry the kept save's request key, and with one
// goes through the keyed module call, which decides a resend by that key alone.
describe('a run action with a request key', () => {
  const KEYED_ACTOR = { organizationId: 'org-1', accountId: 'acct-coach', role: 'coach' };

  beforeEach(() => {
    mockKeyed.mockResolvedValue({ run: liveRun, replayed: false });
  });

  it.each([
    [{ action: 'advance', to_block_id: ' blk-3 ' }, { action: 'advance', toBlockId: 'blk-3' }],
    [{ action: 'advance', to_block_id: 'blk-3', from_block_id: ' blk-2 ' }, { action: 'advance', toBlockId: 'blk-3', fromBlockId: 'blk-2' }],
    [{ action: 'advance', to_block_id: 'blk-3', from_block_id: null }, { action: 'advance', toBlockId: 'blk-3', fromBlockId: null }],
    [{ action: 'pause' }, { action: 'pause' }],
    [{ action: 'resume' }, { action: 'resume' }],
    [{ action: 'show_on_wall', show: false }, { action: 'show_on_wall', show: false }],
    [
      { action: 'finish', run_state: 'abandoned', blocks_completed: 2, deviation_note: 'cut short' },
      {
        action: 'finish',
        input: {
          runState: 'abandoned', blocksCompleted: 2, athletesPresent: null, resetProtocolUsed: undefined,
          deviationNote: 'cut short', whatWorked: undefined, whatDidNot: undefined,
        },
      },
    ],
  ])('%j goes through the keyed call with its key and what it asked, never the plain one', async (body, asked) => {
    const response = await patch({ ...body, request_key: 'key-1' });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ run: liveRun });
    expect(mockKeyed).toHaveBeenCalledWith(KEYED_ACTOR, RUN_ID, 'key-1', asked);
    for (const plain of [mockAdvance, mockPause, mockResume, mockShowOnWall, mockFinish]) expect(plain).not.toHaveBeenCalled();
  });

  it('answers a resend of a recorded key as replayed, with the run as it is now or none', async () => {
    mockKeyed.mockResolvedValueOnce({ run: liveRun, replayed: true });
    await expect((await patch({ action: 'pause', request_key: 'key-1' })).json()).resolves.toEqual({ run: liveRun, replayed: true });
    mockKeyed.mockResolvedValueOnce({ run: null, replayed: true });
    const ended = await patch({ action: 'resume', request_key: 'key-2' });
    expect(ended.status).toBe(200);
    await expect(ended.json()).resolves.toEqual({ run: null, replayed: true });
  });

  it('without a key, goes through the plain call as before', async () => {
    await patch({ action: 'pause' });
    expect(mockPause).toHaveBeenCalledWith('org-1', 'acct-coach', RUN_ID);
    expect(mockKeyed).not.toHaveBeenCalled();
  });

  const NUL = String.fromCharCode(0);
  const LONE_HIGH = String.fromCharCode(0xd800);
  it.each([
    ['', 'empty'],
    [' ', 'blank'],
    [null, 'null'],
    [7, 'a number'],
    ['k'.repeat(201), 'over 200 characters'],
    [`key${NUL}`, 'with a NUL'],
    [`key${LONE_HIGH}`, 'with an unpaired surrogate'],
  ] as Array<[unknown, string]>)('refuses a key %j (%s) on every action before touching the module', async (key) => {
    for (const body of [
      { action: 'advance', to_block_id: 'blk-3' },
      { action: 'pause' },
      { action: 'resume' },
      { action: 'show_on_wall', show: true },
      { action: 'finish' },
      { action: 'tie_class', class_id: 'class-1' },
    ]) {
      const response = await patch({ ...body, request_key: key });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: 'request_key:expected text of 1 to 200 characters' });
    }
    expect(mockKeyed).not.toHaveBeenCalled();
    expect(mockTie).not.toHaveBeenCalled();
    for (const plain of [mockAdvance, mockPause, mockResume, mockShowOnWall, mockFinish]) expect(plain).not.toHaveBeenCalled();
  });

  it('takes a key of 200 characters, and a surrogate pair', async () => {
    expect((await patch({ action: 'pause', request_key: 'k'.repeat(200) })).status).toBe(200);
    expect((await patch({ action: 'pause', request_key: `key-${String.fromCharCode(0xd83e, 0xdd4a)}` })).status).toBe(200);
    expect(mockKeyed).toHaveBeenCalledTimes(2);
  });

  it('answers the same key sent for another change with 409, its code and plain message', async () => {
    mockKeyed.mockRejectedValueOnce(new SessionScriptRunError('SESSION_RUN_KEY_REUSED', 409));
    const response = await patch({ action: 'show_on_wall', show: true, request_key: 'key-1' });
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: 'SESSION_RUN_KEY_REUSED', message: expect.stringMatching(/already sent for another change/) });
  });

  it('still refuses another field and a bad target before the key is used', async () => {
    expect((await patch({ action: 'pause', request_key: 'key-1', show: true })).status).toBe(400);
    expect((await patch({ action: 'show_on_wall', show: 'true', request_key: 'key-1' })).status).toBe(400);
    expect((await patch({ action: 'finish', run_state: 'done', request_key: 'key-1' })).status).toBe(400);
    expect(mockKeyed).not.toHaveBeenCalled();
  });
});

// SP-14 (lane SP14, PR SP14-2a): the contact level the session reached, and each member's, ride the
// finish. What they save is sessionRunContactLevels.pg.test.ts's; this suite holds the request's shape.
describe('the contact levels at the finish', () => {
  const settled = { ...liveRun, run_state: 'completed', ended_at: 'x' };
  const KEYED_ACTOR = { organizationId: 'org-1', accountId: 'acct-coach', role: 'coach' };
  const SAVED = {
    contact_levels: { state: 'saved', saved: [{ athlete_id: 'a-1', contact_level: 'conditioned' }], not_saved: [] },
    medical_restriction_notes: [],
  };
  const LIST_ERROR = { error: 'athlete_contact_levels:expected at most 500 rows of { athlete_id, contact_level }, each athlete once' };

  beforeEach(() => {
    mockFinishWith.mockResolvedValue({ run: settled, extra: SAVED } as never);
    mockKeyed.mockResolvedValue({ run: settled, replayed: false, extra: SAVED } as never);
  });

  /** What the levels object handed to the finish records with a request key. */
  const askedOf = (extra: unknown) => (extra as { asked: unknown }).asked;

  it('a finish with neither field is the finish it was: the plain call, answered exactly { run }', async () => {
    for (const body of [{ action: 'finish' }, { action: 'finish', contact_level_reached: null }]) {
      const response = await patch(body);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ run: settled });
    }
    expect(mockFinish.mock.calls.map((call) => call.length)).toEqual([4, 4]);
    expect(mockFinishWith).not.toHaveBeenCalled();
  });

  it('sends the levels with the finish in one call, and answers the run with what was saved', async () => {
    const response = await patch({
      action: 'finish',
      contact_level_reached: 'conditioned',
      athlete_contact_levels: [
        { athlete_id: 'a-2', contact_level: 'open_sparring' },
        { athlete_id: 'a-1', contact_level: 'conditioned' },
      ],
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ run: settled, ...SAVED });
    expect(mockFinish).not.toHaveBeenCalled();
    const [organizationId, accountId, runId, input, extra] = mockFinishWith.mock.calls[0];
    expect([organizationId, accountId, runId]).toEqual(['org-1', 'acct-coach', RUN_ID]);
    expect(input).toEqual(expect.objectContaining({ runState: 'completed' }));
    // In athlete id order, so a resend in another order is the same ask.
    expect(askedOf(extra)).toEqual({
      contact_level_reached: 'conditioned',
      athlete_contact_levels: [
        { athlete_id: 'a-1', contact_level: 'conditioned' },
        { athlete_id: 'a-2', contact_level: 'open_sparring' },
      ],
    });
  });

  it('takes the session level alone, and a member list with the session at Not set', async () => {
    await patch({ action: 'finish', contact_level_reached: 'none' });
    await patch({ action: 'finish', athlete_contact_levels: [] });
    await patch({ action: 'finish', contact_level_reached: null, athlete_contact_levels: [{ athlete_id: 'a-1', contact_level: 'light_technical' }] });
    expect(mockFinishWith.mock.calls.map((call) => askedOf(call[4]))).toEqual([
      { contact_level_reached: 'none', athlete_contact_levels: [] },
      { contact_level_reached: null, athlete_contact_levels: [] },
      { contact_level_reached: null, athlete_contact_levels: [{ athlete_id: 'a-1', contact_level: 'light_technical' }] },
    ]);
    expect(mockFinish).not.toHaveBeenCalled();
  });

  it.each(['hard', 'sparring', '', 'Conditioned', 3, true, ['none']])('refuses a session level %j', async (value) => {
    const response = await patch({ action: 'finish', contact_level_reached: value });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: 'contact_level_reached:expected a contact level or null' });
    expect(mockFinish).not.toHaveBeenCalled();
    expect(mockFinishWith).not.toHaveBeenCalled();
  });

  const row = (athlete_id: unknown, contact_level: unknown = 'conditioned') => ({ athlete_id, contact_level });
  it.each([
    ['null', null],
    ['not a list', { athlete_id: 'a-1', contact_level: 'none' }],
    ['501 rows', Array.from({ length: 501 }, (_, i) => row(`a-${i}`))],
    ['a member twice', [row('a-1'), row('a-1', 'none')]],
    ['a stray field', [{ ...row('a-1'), note: 'x' }]],
    ['no level', [{ athlete_id: 'a-1' }]],
    ['no athlete', [{ contact_level: 'none' }]],
    ['a bad level', [row('a-1', 'hard')]],
    ['a null level (Not set is not sent)', [row('a-1', null)]],
    ['a blank athlete id', [row('  ')]],
    ['an athlete id over 200 characters', [row('a'.repeat(201))]],
    ['an athlete id with a NUL', [row(`a-1${String.fromCharCode(0)}`)]],
    ['a row that is null', [null]],
    ['a row that is a list', [['a-1', 'none']]],
  ])('refuses a member list with %s, before touching the module', async (_label, value) => {
    for (const key of [{}, { request_key: 'key-1' }]) {
      const response = await patch({ action: 'finish', athlete_contact_levels: value, ...key });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual(LIST_ERROR);
    }
    expect(mockFinish).not.toHaveBeenCalled();
    expect(mockFinishWith).not.toHaveBeenCalled();
    expect(mockKeyed).not.toHaveBeenCalled();
  });

  it('takes 500 members, and every level of the five', async () => {
    const levels = ['none', 'light_technical', 'conditioned', 'controlled_sparring', 'open_sparring'];
    const members = Array.from({ length: 500 }, (_, i) => row(`a-${String(i).padStart(3, '0')}`, levels[i % 5]));
    const response = await patch({ action: 'finish', athlete_contact_levels: members });
    expect(response.status).toBe(200);
    expect((askedOf(mockFinishWith.mock.calls[0][4]) as { athlete_contact_levels: unknown[] }).athlete_contact_levels).toEqual(members);
  });

  it('saves the levels as the signed-in caller, the same actor plain or keyed', async () => {
    const body = { action: 'finish', contact_level_reached: 'none', athlete_contact_levels: [row('a-1')] };
    await patch(body);
    await patch({ ...body, request_key: 'key-1' });
    const ACTOR = { organizationId: 'org-1', accountId: 'acct-coach', role: 'coach', athleteId: undefined };
    const LEVELS = { session: 'none', members: [row('a-1')] };
    expect(mockLevelsOnFinish.mock.calls).toEqual([[ACTOR, LEVELS, null], [ACTOR, LEVELS, null]]);
    // What the route built is what each finish was handed.
    expect(mockFinishWith.mock.calls[0][4]).toBe(mockLevelsOnFinish.mock.results[0].value);
    expect(mockKeyed.mock.calls[0][4]).toBe(mockLevelsOnFinish.mock.results[1].value);
  });

  it('answers the run the finish settled, whatever the levels answer holds', async () => {
    const extra = { ...SAVED, run: { run_id: 'other' } };
    mockFinishWith.mockResolvedValueOnce({ run: settled, extra } as never);
    mockKeyed.mockResolvedValueOnce({ run: settled, replayed: false, extra } as never);
    const body = { action: 'finish', athlete_contact_levels: [row('a-1')] };
    await expect((await patch(body)).json()).resolves.toEqual({ ...SAVED, run: settled });
    await expect((await patch({ ...body, request_key: 'key-1' })).json()).resolves.toEqual({ ...SAVED, run: settled });
  });

  it('a keyed finish carries the levels to the keyed call, and passes on what it answers, replayed or not', async () => {
    const body = { action: 'finish', athlete_contact_levels: [row('a-1')], request_key: 'key-1' };
    const response = await patch(body);
    await expect(response.json()).resolves.toEqual({ run: settled, ...SAVED });
    const [actor, runId, key, asked, extra] = mockKeyed.mock.calls[0];
    expect([actor, runId, key]).toEqual([KEYED_ACTOR, RUN_ID, 'key-1']);
    expect(asked).toEqual({ action: 'finish', input: expect.objectContaining({ runState: 'completed' }) });
    expect(askedOf(extra)).toEqual({ contact_level_reached: null, athlete_contact_levels: [row('a-1')] });

    mockKeyed.mockResolvedValueOnce({ run: settled, replayed: true, extra: SAVED } as never);
    await expect((await patch(body)).json()).resolves.toEqual({ run: settled, ...SAVED, replayed: true });
    expect(mockFinish).not.toHaveBeenCalled();
    expect(mockFinishWith).not.toHaveBeenCalled();
  });

  it('a keyed finish without levels calls the keyed action exactly as before', async () => {
    await patch({ action: 'finish', request_key: 'key-1' });
    expect(mockKeyed.mock.calls[0]).toHaveLength(4);
  });

  // FLOOR-1 (27D-F3): who the levels list showed.
  describe('levels_shown', () => {
    const ACTOR = { organizationId: 'org-1', accountId: 'acct-coach', role: 'coach', athleteId: undefined };

    it('goes with the levels to the save, plain and keyed, and is not part of the recorded ask', async () => {
      const body = { action: 'finish', athlete_contact_levels: [row('a-1')], levels_shown: ['a-1', 'a-2'] };
      await patch(body);
      await patch({ ...body, request_key: 'key-1' });
      const LEVELS = { session: null, members: [row('a-1')] };
      expect(mockLevelsOnFinish.mock.calls).toEqual([[ACTOR, LEVELS, ['a-1', 'a-2']], [ACTOR, LEVELS, ['a-1', 'a-2']]]);
      expect(askedOf(mockKeyed.mock.calls[0][4])).toEqual({ contact_level_reached: null, athlete_contact_levels: [row('a-1')] });
    });

    it('alone, it is only the check: finished with it, answered exactly { run }, no notes; keyed, an empty recorded ask', async () => {
      const mockShown = jest.mocked(presentShownOnFinish);
      mockFinishWith.mockResolvedValueOnce({ run: settled, extra: {} } as never);
      mockKeyed.mockResolvedValueOnce({ run: settled, replayed: false, extra: {} } as never);
      const plain = await patch({ action: 'finish', levels_shown: [] });
      expect(plain.status).toBe(200);
      await expect(plain.json()).resolves.toEqual({ run: settled });
      const keyed = await patch({ action: 'finish', levels_shown: ['a-1'], request_key: 'key-1' });
      await expect(keyed.json()).resolves.toEqual({ run: settled });
      expect(mockShown.mock.calls).toEqual([[ACTOR, []], [ACTOR, ['a-1']]]);
      expect(mockFinishWith.mock.calls[0][4]).toBe(mockShown.mock.results[0].value);
      expect(askedOf(mockKeyed.mock.calls[0][4])).toEqual({});
      expect(mockLevelsOnFinish).not.toHaveBeenCalled();
      expect(mockFinish).not.toHaveBeenCalled();
      expect(jest.mocked(sessionRunNotes)).not.toHaveBeenCalled();
    });

    it.each([
      ['not an array', 'a-1'],
      ['a blank id', ['']],
      ['an id twice', ['a-1', 'a-1']],
      ['a non-text id', [7]],
      ['more than any gym', Array.from({ length: 5001 }, (_, i) => `a-${i}`)],
    ])('refuses %s, writing nothing', async (_label, value) => {
      const response = await patch({ action: 'finish', levels_shown: value });
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: 'levels_shown:expected at most 5000 athlete ids, each once' });
      expect(mockFinishWith).not.toHaveBeenCalled();
      expect(mockKeyed).not.toHaveBeenCalled();
    });

    it('a list longer than a class (more than 500 marked) still finishes: the bound is the gym', async () => {
      mockFinishWith.mockResolvedValueOnce({ run: settled, extra: {} } as never);
      const response = await patch({ action: 'finish', levels_shown: Array.from({ length: 501 }, (_, i) => `a-${i}`) });
      expect(response.status).toBe(200);
    });

    it('a member marked but not shown: 409 with the code and their ids only, plain and keyed', async () => {
      mockFinishWith.mockRejectedValueOnce(new PresentNotShownError(['a-2', 'a-3']));
      mockKeyed.mockRejectedValueOnce(new PresentNotShownError(['a-2']));
      const plain = await patch({ action: 'finish', athlete_contact_levels: [row('a-1')], levels_shown: ['a-1'] });
      expect(plain.status).toBe(409);
      await expect(plain.json()).resolves.toEqual({ error: 'SESSION_RUN_PRESENT_NOT_SHOWN', athlete_ids: ['a-2', 'a-3'] });
      const keyed = await patch({ action: 'finish', levels_shown: ['a-1'], request_key: 'key-1' });
      expect(keyed.status).toBe(409);
      await expect(keyed.json()).resolves.toEqual({ error: 'SESSION_RUN_PRESENT_NOT_SHOWN', athlete_ids: ['a-2'] });
    });
  });
});

describe('the P14 notes on a finish with levels', () => {
  const started = '2026-08-09T22:00:00.000Z';
  const settled = { ...liveRun, run_state: 'completed', ended_at: 'x', started_at: started };
  const SPARRING = {
    contact_levels: {
      state: 'saved',
      saved: [{ athlete_id: 'a-1', contact_level: 'open_sparring' }, { athlete_id: 'a-2', contact_level: 'conditioned' }],
      not_saved: [],
    },
    medical_restriction_notes: [],
  };
  const NOTES = { notes: [{ key: 'not_covered_usab', athlete_id: 'a-1', display: 'full', event_id: 'ev-1' }], unchecked: [] };
  const body = { action: 'finish', athlete_contact_levels: [{ athlete_id: 'a-1', contact_level: 'open_sparring' }] };

  beforeEach(() => {
    mockFinishWith.mockResolvedValue({ run: settled, extra: SPARRING } as never);
    mockKeyed.mockResolvedValue({ run: settled, replayed: false, extra: SPARRING } as never);
  });

  it('hands the notes what the finish saved, after it, and answers them beside the levels', async () => {
    mockNotes.mockResolvedValueOnce(NOTES as never);
    const response = await patch(body);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ...SPARRING, app_notes: NOTES, run: settled });
    expect(mockNotes).toHaveBeenCalledTimes(1);
    expect(mockNotes).toHaveBeenCalledWith({
      organizationId: 'org-1',
      shownToAccountId: 'acct-coach',
      runId: RUN_ID,
      startedAt: started,
      saved: SPARRING.contact_levels.saved,
      replay: false,
    });
    // After the finish settled: the notes are never part of it.
    expect(mockNotes.mock.invocationCallOrder[0]).toBeGreaterThan(mockFinishWith.mock.invocationCallOrder[0]);
  });

  it('no field when nobody saved at a sparring level; null when the notes could not be checked', async () => {
    mockNotes.mockResolvedValueOnce(undefined);
    await expect((await patch(body)).json()).resolves.toEqual({ ...SPARRING, run: settled });
    mockNotes.mockResolvedValueOnce(null);
    await expect((await patch(body)).json()).resolves.toEqual({ ...SPARRING, app_notes: null, run: settled });
  });

  it('a keyed finish asks for the notes as a first send or as a resend, as the key answered', async () => {
    mockNotes.mockResolvedValue(NOTES as never);
    await expect((await patch({ ...body, request_key: 'key-1' })).json()).resolves.toEqual({ ...SPARRING, app_notes: NOTES, run: settled });
    mockKeyed.mockResolvedValueOnce({ run: settled, replayed: true, extra: SPARRING } as never);
    await expect((await patch({ ...body, request_key: 'key-1' })).json())
      .resolves.toEqual({ ...SPARRING, app_notes: NOTES, run: settled, replayed: true });
    expect(mockNotes.mock.calls.map(([input]) => input.replay)).toEqual([false, true]);
  });

  it('a finish without levels never asks for notes, plain or keyed, and answers as before', async () => {
    mockFinish.mockResolvedValue(settled as never);
    mockKeyed.mockResolvedValue({ run: settled, replayed: false } as never);
    const plain = await patch({ action: 'finish' });
    expect(plain.status).toBe(200);
    await expect(plain.json()).resolves.toEqual({ run: settled });
    const keyed = await patch({ action: 'finish', request_key: 'key-1' });
    expect(keyed.status).toBe(200);
    await expect(keyed.json()).resolves.toEqual({ run: settled });
    expect(mockNotes).not.toHaveBeenCalled();
  });

  it('if the notes ever threw, the settled finish still answers 200, with the notes as not checked', async () => {
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mockNotes.mockRejectedValueOnce(new Error('boom'));
      const plain = await patch(body);
      expect(plain.status).toBe(200);
      await expect(plain.json()).resolves.toEqual({ ...SPARRING, app_notes: null, run: settled });
      mockNotes.mockRejectedValueOnce(new Error('boom'));
      const keyed = await patch({ ...body, request_key: 'key-1' });
      expect(keyed.status).toBe(200);
      await expect(keyed.json()).resolves.toEqual({ ...SPARRING, app_notes: null, run: settled });
    } finally {
      quiet.mockRestore();
    }
  });
});
