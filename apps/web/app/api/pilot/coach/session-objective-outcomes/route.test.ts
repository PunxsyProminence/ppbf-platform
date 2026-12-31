import fs from 'node:fs';
import path from 'node:path';

import { NextRequest } from 'next/server';

import { GET, POST } from './route';
import { getDevelopmentBlock } from '@/src/server/pilot/athleteDevelopmentBlocks';
import { ForbiddenError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';
import {
  listOutcomesForBlock,
  recordSessionObjectiveOutcome,
} from '@/src/server/pilot/sessionObjectiveOutcomes';
import { coachNamesByAccount } from '@/src/server/pilot/staffNameLookup';
import type { PilotPrincipal } from '@/src/server/pilot/auth';

/*
 * The coach API for session outcomes (lane OUTCOME-1b, CAP-D-012).
 *
 * The same admits as the objective-link route and no others: coach,
 * organization_admin and admin, every path gated on the block through
 * getDevelopmentBlock, with the actor passed untouched. The rules on real rows
 * (the standing link, the settled run, the write floor, the read through the
 * standing link) are proven against Postgres in sessionObjectiveOutcomes.pg.test.ts.
 * The last block here is a source sweep: only this route and the module reach
 * the table (#2504 reviewer A, finding 5).
 */

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/athleteDevelopmentBlocks', () => {
  const actual = jest.requireActual('@/src/server/pilot/athleteDevelopmentBlocks');
  return { ...actual, getDevelopmentBlock: jest.fn() };
});

jest.mock('@/src/server/pilot/sessionObjectiveOutcomes', () => {
  const actual = jest.requireActual('@/src/server/pilot/sessionObjectiveOutcomes');
  return { ...actual, recordSessionObjectiveOutcome: jest.fn(), listOutcomesForBlock: jest.fn(async () => []) };
});

jest.mock('@/src/server/pilot/staffNameLookup', () => ({
  coachNamesByAccount: jest.fn(async () => new Map([['acct-coach-a', 'Coach Dana']])),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockGetBlock = getDevelopmentBlock as jest.Mock;
const mockRecord = recordSessionObjectiveOutcome as jest.Mock;
const mockList = listOutcomesForBlock as jest.Mock;
const mockNames = coachNamesByAccount as jest.Mock;

afterEach(() => {
  jest.clearAllMocks();
});

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'acct-coach-a',
    role: 'coach',
    organizationId: 'org-1',
    athleteId: undefined,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

const BLOCK = { organization_id: 'org-1', block_id: 'blk-a', athlete_id: 'ath-1', status: 'active' };

function outcomeRow(overrides: Record<string, unknown> = {}) {
  return {
    outcome_id: 'out-1',
    run_id: 'run-1',
    objective_id: 'obj-a',
    block_id: 'blk-a',
    outcome: 'partly_met',
    note: 'Held the centre for two rounds of three.',
    recorded_by_account_id: 'acct-coach-a',
    recorded_at: '2026-08-20T18:00:00.000Z',
    script_name: 'Ring craft',
    delivered_on: '2026-08-20',
    ...overrides,
  };
}

const URL_BASE = 'http://localhost/api/pilot/coach/session-objective-outcomes';
const getRequest = (qs: string) => new NextRequest(`${URL_BASE}${qs}`);
const postRequest = (body: Record<string, unknown>) =>
  new NextRequest(URL_BASE, { method: 'POST', body: JSON.stringify(body) });
const VALID = { run_id: 'run-1', objective_id: 'obj-a', block_id: 'blk-a', outcome: 'met', note: 'Kept the jab honest.' };

describe('who may reach it: the objective-link admits, gated on the block', () => {
  test.each(['athlete', 'parent', 'board', 'platform_owner', 'volunteer', 'staff'])(
    'a %s is refused on both methods, before the block is read',
    async (role) => {
      mockRequirePrincipal.mockResolvedValue(principal({ role: role as PilotPrincipal['role'] }));
      expect((await GET(getRequest('?block_id=blk-a'))).status).toBe(403);
      expect((await POST(postRequest(VALID))).status).toBe(403);
      expect(mockGetBlock).not.toHaveBeenCalled();
      expect(mockList).not.toHaveBeenCalled();
      expect(mockRecord).not.toHaveBeenCalled();
    },
  );

  test.each(['coach', 'organization_admin', 'admin'])('a %s is admitted, and the block is cleared with the actor untouched', async (role) => {
    const actor = principal({ role: role as PilotPrincipal['role'] });
    mockRequirePrincipal.mockResolvedValue(actor);
    mockGetBlock.mockResolvedValue(BLOCK);
    mockRecord.mockResolvedValue(outcomeRow());

    expect((await GET(getRequest('?block_id=blk-a'))).status).toBe(200);
    expect((await POST(postRequest(VALID))).status).toBe(201);
    expect(mockGetBlock).toHaveBeenNthCalledWith(1, actor, 'blk-a');
    expect(mockGetBlock).toHaveBeenNthCalledWith(2, actor, 'blk-a');
  });

  test.each([
    ['read', () => GET(getRequest('?block_id=blk-a'))],
    ['record', () => POST(postRequest(VALID))],
  ])('a block this caller may not open stops the %s at 404', async (_name, call) => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockGetBlock.mockResolvedValue(null);
    expect((await call()).status).toBe(404);
    expect(mockList).not.toHaveBeenCalled();
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test('a read with no block_id is refused rather than answered broadly', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    expect((await GET(getRequest('?run_id=run-1'))).status).toBe(400);
    expect(mockGetBlock).not.toHaveBeenCalled();
  });

  test('the organization and the recorder are the session, never values the caller sent', async () => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockGetBlock.mockResolvedValue(BLOCK);
    mockRecord.mockResolvedValue(outcomeRow());

    await GET(getRequest('?block_id=blk-a&organization_id=org-2'));
    await POST(postRequest({ ...VALID, organization_id: 'org-2', recorded_by_account_id: 'acct-other' }));

    expect(mockList).toHaveBeenCalledWith('org-1', 'blk-a');
    expect(mockRecord).toHaveBeenCalledWith({
      organizationId: 'org-1',
      runId: 'run-1',
      objectiveId: 'obj-a',
      blockId: 'blk-a',
      outcome: 'met',
      note: 'Kept the jab honest.',
      recordedByAccountId: 'acct-coach-a',
    });
  });

  test('there is no edit and no delete: the route exports GET and POST only', async () => {
    const route = await import('./route');
    expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(['GET', 'POST']);
  });
});

describe('recording', () => {
  beforeEach(() => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockGetBlock.mockResolvedValue(BLOCK);
  });

  test.each([
    ['no outcome', { ...VALID, outcome: undefined }],
    ['a fifth word', { ...VALID, outcome: 'mostly_met' }],
    ['a score', { ...VALID, outcome: 3 }],
    ['a note over 2000 characters', { ...VALID, note: 'x'.repeat(2001) }],
    ['a note that is not text', { ...VALID, note: 7 }],
    ['no run', { ...VALID, run_id: '' }],
    ['no objective', { ...VALID, objective_id: '  ' }],
    ['no block', { ...VALID, block_id: undefined }],
  ])('%s is a bad request, refused before the block is read', async (_name, body) => {
    const response = await POST(postRequest(body as Record<string, unknown>));
    expect(response.status).toBe(400);
    expect(mockGetBlock).not.toHaveBeenCalled();
    expect(mockRecord).not.toHaveBeenCalled();
  });

  test('a note of exactly 2000 characters, counted as characters, is admitted', async () => {
    mockRecord.mockResolvedValue(outcomeRow());
    // 2000 characters that are 4000 UTF-16 units: the cap is the database's char_length.
    const note = '🥊'.repeat(2000);
    expect((await POST(postRequest({ ...VALID, note }))).status).toBe(201);
    expect(mockRecord).toHaveBeenCalledWith(expect.objectContaining({ note }));
  });

  test('the note is optional, and each of the four words is admitted', async () => {
    mockRecord.mockResolvedValue(outcomeRow());
    for (const outcome of ['met', 'partly_met', 'not_met', 'not_judged']) {
      expect((await POST(postRequest({ ...VALID, outcome, note: undefined }))).status).toBe(201);
      expect(mockRecord).toHaveBeenLastCalledWith(expect.objectContaining({ outcome, note: '' }));
    }
  });

  test('a session not marked as addressing the objective, or still live, is a hidden 404', async () => {
    mockRecord.mockResolvedValue(null);
    const response = await POST(postRequest(VALID));
    expect(response.status).toBe(404);
    expect((await response.json()).ok).toBe(false);
  });

  test('an account with no writing seat in this gym is refused with 403, not 500', async () => {
    mockRecord.mockRejectedValue(
      new ForbiddenError('This account holds no active membership in this organization that may write here.', 'SESSION_OBJECTIVE_OUTCOME_NOT_A_WRITER'),
    );
    const response = await POST(postRequest(VALID));
    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe('SESSION_OBJECTIVE_OUTCOME_NOT_A_WRITER');
  });

  test('the recorded row names the coach and never carries the account id', async () => {
    mockRecord.mockResolvedValue(outcomeRow());
    const response = await POST(postRequest(VALID));
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const payload = await response.json();
    expect(payload.outcome.recorded_by_name).toBe('Coach Dana');
    expect(payload.outcome).not.toHaveProperty('recorded_by_account_id');
  });
});

describe('reading', () => {
  beforeEach(() => {
    mockRequirePrincipal.mockResolvedValue(principal());
    mockGetBlock.mockResolvedValue(BLOCK);
  });

  test('rows come back as the module gives them, by name, with no account id and nothing counted', async () => {
    mockList.mockResolvedValue([
      outcomeRow(),
      outcomeRow({ outcome_id: 'out-0', outcome: 'not_judged', note: '', recorded_by_account_id: null }),
    ]);

    const response = await GET(getRequest('?block_id=blk-a'));
    const payload = await response.json();

    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(Object.keys(payload).sort()).toEqual(['ok', 'outcomes']);
    expect(payload.outcomes.map((row: Record<string, unknown>) => [row.outcome_id, row.outcome, row.recorded_by_name])).toEqual([
      ['out-1', 'partly_met', 'Coach Dana'],
      // A recording account since removed reads as the floor.
      ['out-0', 'not_judged', 'Your coach'],
    ]);
    for (const row of payload.outcomes) {
      expect(row).not.toHaveProperty('recorded_by_account_id');
      expect(Object.keys(row).filter((key) => /count|score|total|percent|rate|tally/i.test(key))).toEqual([]);
    }
    expect(mockNames).toHaveBeenCalledWith('org-1', ['acct-coach-a', null]);
  });
});

/* THE SWEEP (#2504 reviewer A, finding 5; the shape of
   sessionRunPresenceStaffOnly.convention.test.ts). It reads every source file
   under app/, components/, lib/ and src/, so a new route, page or module that
   starts reading the outcomes -- a family route above all -- fails here until
   someone decides, on purpose, that it may. It is a source check: it proves
   which files name the table or the module, not what any of them returns. */
describe('only this staff route and its module reach the outcomes', () => {
  const WEB_DIR = path.resolve(__dirname, '../../../../..');
  const SOURCE_EXT = /\.[cm]?[jt]sx?$/;
  const TEST_FILE = /\.test\.tsx?$/;

  function filesUnder(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    const found: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) found.push(...filesUnder(full));
      else if (SOURCE_EXT.test(full) && !TEST_FILE.test(full)) found.push(full);
    }
    return found;
  }

  const ALL_SOURCE = ['app', 'components', 'lib', 'src'].flatMap((dir) => filesUnder(path.join(WEB_DIR, dir)));
  const relative = (file: string) => path.relative(WEB_DIR, file).split(path.sep).join('/');
  const REACHES = /session_run_objective_outcomes|sessionObjectiveOutcomes(\.[cm]?[jt]sx?)?['"]|\b(recordSessionObjectiveOutcome|listOutcomesForBlock)\b/;

  test('the sweep reads the files it claims to', () => {
    expect(ALL_SOURCE.length).toBeGreaterThan(500);
    expect(ALL_SOURCE.map(relative)).toContain('app/api/pilot/coach/session-objective-outcomes/route.ts');
    expect(REACHES.test("export * from './sessionObjectiveOutcomes.js';")).toBe(true);
    expect(REACHES.test("import { x } from '@/src/server/pilot/sessionObjectiveLinks';")).toBe(false);
  });

  // loginLeavesGym.ts lists the table among those a one-gym purge cannot clear, and only asks whether a login is named there.
  test('exactly the route, the module, the public-surface deny list and the one-gym deletion name them', () => {
    expect(ALL_SOURCE.filter((file) => REACHES.test(fs.readFileSync(file, 'utf8'))).map(relative).sort()).toEqual([
      'app/api/pilot/coach/session-objective-outcomes/route.ts',
      'src/server/pilot/loginLeavesGym.ts',
      'src/server/pilot/privacyTiers.ts',
      'src/server/pilot/sessionObjectiveOutcomes.ts',
    ]);
  });

  test('the route admits only coach, organization admin and the legacy admin name, on both handlers', () => {
    const text = fs.readFileSync(path.join(__dirname, 'route.ts'), 'utf8');
    expect(Array.from(text.matchAll(/^const OUTCOME_ROLES = (.*)$/gm), (match) => match[1]))
      .toEqual(["['coach', 'organization_admin', 'admin'] as const;"]);
    expect(Array.from(text.matchAll(/requireRole\(\s*principal\s*,\s*\[\.\.\.OUTCOME_ROLES\]\s*\)/g))).toHaveLength(2);
    expect(Array.from(text.matchAll(/requireRole\(/g))).toHaveLength(2);
    expect(Array.from(text.matchAll(/getDevelopmentBlock\(principal, blockId\)/g))).toHaveLength(2);
    expect(text).not.toMatch(/^export\s*(\{|\*)/m);
  });
});
