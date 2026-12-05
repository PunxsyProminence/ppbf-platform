import { NextRequest } from 'next/server';

import { POST } from '@/app/api/pilot/profile/photo/review/route';
import { deletePilotProfilePhoto } from '@/src/server/pilot/blob';
import { query, queryOne } from '@/src/server/pilot/db';
import { requirePrincipal } from '@/src/server/pilot/http';
import {
  assertViewerMayReachSubject,
  getSubjectIdentity,
  resolveRelationship,
} from '@/src/server/pilot/profileDb';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';

/**
 * THE DECISION AND THE PHOTOGRAPH IT WAS MADE ABOUT MUST COMMIT TOGETHER.
 *
 * This route is the human appropriateness review for a portrait of a child.
 * It reads the row, a person looks at the picture, and then it writes the
 * decision -- and until the guard these tests pin, nothing tied the write to
 * what the read had found. A member may replace their portrait at any moment
 * (setPhoto rewrites the bytes and sends the row back to 'pending_review'),
 * so the gap between the two is a real window with a real actor in it.
 *
 * WHY IT IS NOT NEXT TO THE ROUTE. profileIdentity.privacy.test.ts walks
 * EVERY .ts file under app/api/pilot/profile and requires each one that names
 * writePilotAuditEvent to carry an audited `details` block -- a source-level
 * privacy guard that a test file placed in that tree would trip on without
 * being a route at all. The guard is right and stays untouched; the test
 * lives here instead and reaches the route by path alias.
 *
 * getSubjectIdentity / assertViewerMayReachSubject / resolveRelationship are
 * mocked -- they read athletes, accounts and guardian_links, which are not
 * what is under test. releasePhoto, clearPhoto and getAccountProfile are the
 * REAL functions: what is being proven is the SQL those emit, so replacing
 * them would prove nothing at all. They run against the row emulator below.
 */
jest.mock('@/src/server/pilot/profileDb', () => {
  const actual = jest.requireActual('@/src/server/pilot/profileDb');
  return {
    ...actual,
    getSubjectIdentity: jest.fn(),
    assertViewerMayReachSubject: jest.fn(),
    resolveRelationship: jest.fn(),
  };
});

jest.mock('@/src/server/pilot/blob', () => ({
  deletePilotProfilePhoto: jest.fn(),
}));

jest.mock('@/src/server/pilot/db', () => ({
  query: jest.fn(),
  queryOne: jest.fn(),
}));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn(),
}));

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

const mockRequirePrincipal = jest.mocked(requirePrincipal);
const mockGetSubjectIdentity = jest.mocked(getSubjectIdentity);
const mockAssertReach = jest.mocked(assertViewerMayReachSubject);
const mockResolveRelationship = jest.mocked(resolveRelationship);
const mockDeleteBlob = jest.mocked(deletePilotProfilePhoto);
const mockAudit = jest.mocked(writePilotAuditEvent);
// `as jest.Mock` rather than jest.mocked: both are generic and the emulator
// returns one concrete row shape. Same pattern the sibling
// admin/portrait-review route test uses.
const mockQuery = query as jest.Mock;
const mockQueryOne = queryOne as jest.Mock;

/* ----------------------------------------------------- THE ROW EMULATOR -- */

/**
 * One pilot.account_profiles row, and a faithful-enough evaluator for the
 * statements profileDb sends at it on this path.
 *
 * The evaluator reads the guards OUT OF THE SQL the module actually emitted
 * rather than assuming which ones are there: a statement with no
 * photo_review_state / photo_uploaded_at predicate matches unconditionally,
 * exactly as Postgres would. That is the whole point -- a version of
 * profileDb that drops a guard must make these tests fail, not quietly pass
 * because the harness applied a guard the code no longer sends.
 */
interface ProfileRow {
  organization_id: string;
  account_id: string;
  display_nickname: string | null;
  nickname_cleared_at: string | null;
  corner: string;
  program: string;
  photo_blob_path: string | null;
  photo_content_type: string | null;
  photo_review_state: string;
  photo_uploaded_at: string | null;
  photo_sha256: string | null;
  photo_reviewed_by_account_id: string | null;
}

const ORG = 'org-a';
const SUBJECT = 'acct-athlete';
const FIRST_UPLOAD_AT = '2026-08-10 09:00:00.123456+00';
const REPLACEMENT_UPLOAD_AT = '2026-08-10 09:00:04.987654+00';
// The content hashes the upload stored (FIX-PRIV item 2).
const FIRST_SHA256 = '1'.repeat(64);
const REPLACEMENT_SHA256 = '2'.repeat(64);

let row: ProfileRow;
/** Runs once, immediately after the route's profile SELECT returns -- the
 * member's replacement upload committing in the gap. */
let onProfileRead: (() => void) | null = null;
/** Every statement the emulator saw, so a test can assert ordering. */
let statements: string[];
/** The 'portrait_review_image_viewed' audit rows on file: who looked, and at
 * WHICH photograph (its photo_uploaded_at, and since FIX-PRIV item 2 the
 * photo_sha256 of the bytes served; absent on a look recorded before that).
 * Seeded per test. */
let views: Array<{ actor: string; uploadedAt: string; sha256?: string }>;

function seedRow(overrides: Partial<ProfileRow> = {}): void {
  row = {
    organization_id: ORG,
    account_id: SUBJECT,
    display_nickname: null,
    nickname_cleared_at: null,
    corner: 'none',
    program: 'unstated',
    photo_blob_path: 'portrait/org-a/acct-athlete/portrait.jpg',
    photo_content_type: 'image/jpeg',
    photo_review_state: 'pending_review',
    photo_uploaded_at: FIRST_UPLOAD_AT,
    photo_sha256: FIRST_SHA256,
    photo_reviewed_by_account_id: null,
    ...overrides,
  };
}

/** The member replaces their portrait: new bytes, new identity, and setPhoto
 * sends the row straight back to 'pending_review'. */
function replacementUploadCommits(): void {
  row.photo_blob_path = 'portrait/org-a/acct-athlete/portrait.png';
  row.photo_content_type = 'image/png';
  row.photo_uploaded_at = REPLACEMENT_UPLOAD_AT;
  row.photo_sha256 = REPLACEMENT_SHA256;
  row.photo_review_state = 'pending_review';
  row.photo_reviewed_by_account_id = null;
}

function guardsSatisfied(sql: string, params: unknown[]): boolean {
  if (row.organization_id !== params[0] || row.account_id !== params[1]) return false;
  if (/photo_blob_path is not null/.test(sql) && row.photo_blob_path === null) return false;

  const stateGuard = /and photo_review_state = \$(\d+)/.exec(sql);
  if (stateGuard && row.photo_review_state !== params[Number(stateGuard[1]) - 1]) return false;

  const identityGuard = /and photo_uploaded_at = \$(\d+)/.exec(sql);
  if (identityGuard) {
    const expected = params[Number(identityGuard[1]) - 1] ?? null;
    if ((row.photo_uploaded_at ?? null) !== expected) return false;
  }

  const bytesGuard = /and photo_sha256 = \$(\d+)/.exec(sql);
  if (bytesGuard) {
    const expected = params[Number(bytesGuard[1]) - 1] ?? null;
    if ((row.photo_sha256 ?? null) !== expected) return false;
  }
  return true;
}

function installEmulator(): void {
  statements = [];

  mockQueryOne.mockImplementation(async (sql: string, params: unknown[] = []) => {
    statements.push(sql);
    if (!/select[\s\S]*from pilot\.account_profiles/.test(sql)) {
      throw new Error(`Unexpected SQL through db.queryOne: ${sql}`);
    }
    // Only the columns the SELECT names, as Postgres would return them: a
    // column dropped from profileDb's select list must arrive as absent, not
    // be filled in by the harness (FIX-PRIV item 2 review: photo_sha256).
    const selectList = /select\s+([\s\S]*?)\s+from pilot\.account_profiles/.exec(sql)?.[1] ?? '';
    const selected = selectList.split(',').map((column) => column.trim().replace(/::\w+$/, ''));
    const found = row.organization_id === params[0] && row.account_id === params[1]
      ? Object.fromEntries(
        Object.entries(row).filter(([column]) => selected.includes(column)),
      )
      : null;
    const hook = onProfileRead;
    onProfileRead = null;
    hook?.();
    return found;
  });

  mockQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
    statements.push(sql);
    if (/from pilot\.audit_events/.test(sql)) {
      // The release attestation probe. Evaluated from the predicates the
      // route actually sent, so a probe that drops one fails here.
      expect(sql).toMatch(/details->>'action' = 'portrait_review_image_viewed'/);
      expect(sql).toMatch(/details->>'photo_uploaded_at' = \$4/);
      expect(sql).toMatch(/details->>'photo_sha256' = \$5/);
      // Every predicate the decision rests on, read from the SQL itself: the
      // emulator below decides from the params, so a probe that dropped one
      // of these would otherwise still pass.
      expect(sql).toMatch(/organization_id = \$1/);
      expect(sql).toMatch(/actor_account_id = \$2/);
      expect(sql).toMatch(/entity_type = 'account_profile_photo'/);
      expect(sql).toMatch(/entity_id = \$3/);
      const [org, actor, subject, uploadedAt, sha256] = params as string[];
      const hit = org === ORG && subject === SUBJECT
        && views.some((view) => view.actor === actor
          && view.uploadedAt === uploadedAt
          && view.sha256 === sha256);
      return hit ? [{ audit_id: 'audit-view-1' }] : [];
    }
    if (!/update pilot\.account_profiles/.test(sql)) {
      throw new Error(`Unexpected SQL through db.query: ${sql}`);
    }
    if (!guardsSatisfied(sql, params)) return [];

    if (/photo_review_state = 'released'/.test(sql)) {
      row.photo_review_state = 'released';
      row.photo_reviewed_by_account_id = params[2] as string;
    } else {
      row.photo_blob_path = null;
      row.photo_content_type = null;
      row.photo_review_state = params[2] as string;
      row.photo_reviewed_by_account_id = params[3] as string | null;
    }
    return [{ account_id: row.account_id }];
  });
}

function coach() {
  return { accountId: 'acct-coach', role: 'coach', organizationId: ORG, athleteId: null } as never;
}

function decisionRequest(decision: string, extra: Record<string, unknown> = {}): NextRequest {
  return new NextRequest('https://ppbf.example/api/pilot/profile/photo/review', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ account_id: SUBJECT, decision, ...extra }),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  seedRow();
  onProfileRead = null;
  // The reviewer looked at the photograph on file. Tests about the
  // attestation itself clear or change this.
  views = [{ actor: 'acct-coach', uploadedAt: FIRST_UPLOAD_AT, sha256: FIRST_SHA256 }];
  installEmulator();
  mockRequirePrincipal.mockResolvedValue(coach());
  mockGetSubjectIdentity.mockResolvedValue({
    accountId: SUBJECT,
    fullName: 'Sample Athlete',
    athleteId: 'ath-1',
    dob: '2014-03-02',
    coachAccountId: 'acct-coach',
    memberSince: null,
  });
  mockAssertReach.mockResolvedValue(undefined);
  mockResolveRelationship.mockResolvedValue('coach_of_subject');
  mockAudit.mockResolvedValue(undefined as never);
});

describe('POST /api/pilot/profile/photo/review -- the decision is bound to the photograph', () => {
  test('with nothing racing it, a release lands and the reviewer is recorded', async () => {
    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(200);
    expect(row.photo_review_state).toBe('released');
    expect(row.photo_reviewed_by_account_id).toBe('acct-coach');
  });

  test('a replacement uploaded between the read and the write LOSES: the never-seen photograph is not released', async () => {
    // The exact interleaving: the reviewer looked at the first portrait, and
    // the member's replacement commits while this request is still in flight.
    onProfileRead = replacementUploadCommits;

    const response = await POST(decisionRequest('release'));

    // The end state is what matters. Before the guard, the UPDATE named only
    // the account, so it matched the replacement row and flipped a
    // photograph nobody has ever looked at to 'released' -- which
    // decidePortrait then shows to this minor's coaches and guardians, with
    // this reviewer's name on it.
    expect(row.photo_review_state).toBe('pending_review');
    expect(row.photo_reviewed_by_account_id).toBeNull();
    expect(row.photo_uploaded_at).toBe(REPLACEMENT_UPLOAD_AT);
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: 'This portrait changed before your decision was recorded. Reload and look at it again.',
    });
    // A decision that did not land must not be recorded as one that did.
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a replacement uploaded between the read and the write LOSES a block too -- no bytes are destroyed and the row keeps its photo', async () => {
    onProfileRead = replacementUploadCommits;

    const response = await POST(decisionRequest('block'));

    expect(response.status).toBe(409);
    // Before the guard this deleted the blob the reviewer had read while the
    // row was nulled out from under the replacement -- stranding the
    // never-reviewed bytes in the container with nothing referencing them
    // and no path left that could ever remove them.
    expect(mockDeleteBlob).not.toHaveBeenCalled();
    expect(row.photo_blob_path).toBe('portrait/org-a/acct-athlete/portrait.png');
    expect(row.photo_review_state).toBe('pending_review');
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('an uncontested block clears the row FIRST and only then deletes the bytes', async () => {
    const response = await POST(decisionRequest('block'));

    expect(response.status).toBe(200);
    expect(row.photo_review_state).toBe('blocked');
    expect(row.photo_blob_path).toBeNull();
    expect(mockDeleteBlob).toHaveBeenCalledWith('portrait/org-a/acct-athlete/portrait.jpg');
    // Ordering, not just occurrence: deleting before the compare-and-set
    // means a reviewer who LOSES the race has already destroyed a photograph
    // the winning decision is still using.
    expect(mockQuery.mock.invocationCallOrder).toHaveLength(1);
    expect(mockDeleteBlob.mock.invocationCallOrder[0])
      .toBeGreaterThan(mockQuery.mock.invocationCallOrder[0]);
  });

  test('the write actually carries both halves of the guard -- state AND photo identity', async () => {
    await POST(decisionRequest('release'));

    const [sql, params] = mockQuery.mock.calls
      .find(([text]) => /update pilot\.account_profiles/.test(text as string)) as [string, unknown[]];
    // Asserted on the emitted SQL so the emulator above cannot be the only
    // thing enforcing the guard: a vacuous predicate would fail here.
    expect(sql).toMatch(/and photo_review_state = \$\d+/);
    expect(sql).toMatch(/and photo_uploaded_at = \$\d+/);
    expect(params).toContain('pending_review');
    expect(params).toContain(FIRST_UPLOAD_AT);
    expect(statements.length).toBeGreaterThan(1);
  });

  test('a decision that already landed elsewhere loses cleanly rather than overwriting it', async () => {
    // Another reviewer blocked this portrait while this request was in
    // flight: the row is no longer the one this reviewer read.
    onProfileRead = () => {
      row.photo_review_state = 'blocked';
      row.photo_blob_path = null;
      row.photo_reviewed_by_account_id = 'acct-other-coach';
    };

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(409);
    expect(row.photo_review_state).toBe('blocked');
    expect(row.photo_reviewed_by_account_id).toBe('acct-other-coach');
  });
});

/* Issue #1480 C2 (Q5, "Any coach all coaches coach all athletes"): the REAL
   resolveRelationship, so the route's own decision is what is proven -- a
   coach of the gym who is not the coach of record may release a child's
   portrait, held to the same look as anyone. */
describe('POST /api/pilot/profile/photo/review -- any coach of the gym (issue #1480 C2)', () => {
  test("a coach who is not the coach of record, having looked, releases a child's portrait", async () => {
    const actual = jest.requireActual('@/src/server/pilot/profileDb') as { resolveRelationship: typeof resolveRelationship };
    mockResolveRelationship.mockImplementation(actual.resolveRelationship);
    mockGetSubjectIdentity.mockResolvedValue({
      accountId: SUBJECT,
      fullName: 'Sample Athlete',
      athleteId: 'ath-1',
      dob: '2014-03-02',
      coachAccountId: 'acct-coach-of-record',
      memberSince: null,
    });

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(200);
    expect(row.photo_review_state).toBe('released');
    expect(row.photo_reviewed_by_account_id).toBe('acct-coach');
  });

  test('the same coach without the look is still refused', async () => {
    const actual = jest.requireActual('@/src/server/pilot/profileDb') as { resolveRelationship: typeof resolveRelationship };
    mockResolveRelationship.mockImplementation(actual.resolveRelationship);
    mockGetSubjectIdentity.mockResolvedValue({
      accountId: SUBJECT,
      fullName: 'Sample Athlete',
      athleteId: 'ath-1',
      dob: '2014-03-02',
      coachAccountId: 'acct-coach-of-record',
      memberSince: null,
    });
    views = [];

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(403);
    expect(row.photo_review_state).toBe('pending_review');
  });
});

describe('POST /api/pilot/profile/photo/review -- a release rests on a look at THIS photograph (lane W7)', () => {
  test("a coach who never opened their athlete's portrait cannot release it", async () => {
    views = [];

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(403);
    expect(row.photo_review_state).toBe('pending_review');
    expect(row.photo_reviewed_by_account_id).toBeNull();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a look at the photograph that has since been replaced attests nothing', async () => {
    // The coach looked at the first upload; the row now holds a replacement.
    seedRow({ photo_uploaded_at: REPLACEMENT_UPLOAD_AT });

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(403);
    expect(row.photo_review_state).toBe('pending_review');
  });

  test("another reviewer's look does not count for this one", async () => {
    views = [{ actor: 'acct-other-coach', uploadedAt: FIRST_UPLOAD_AT, sha256: FIRST_SHA256 }];

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(403);
    expect(row.photo_review_state).toBe('pending_review');
  });

  test('an organization admin releasing from here is held to the same look', async () => {
    views = [];
    mockRequirePrincipal.mockResolvedValue(
      { accountId: 'acct-admin', role: 'organization_admin', organizationId: ORG, athleteId: null } as never,
    );
    mockResolveRelationship.mockResolvedValue('organization_staff');

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(403);
    expect(row.photo_review_state).toBe('pending_review');
  });

  test('staff releasing their OWN portrait need no look (OD-2026-10-06-005, CL-A20)', async () => {
    views = [];
    // A staff member's own portrait: an adult login with no athlete record.
    mockRequirePrincipal.mockResolvedValue(
      { accountId: SUBJECT, role: 'coach', organizationId: ORG, athleteId: null } as never,
    );
    mockGetSubjectIdentity.mockResolvedValue({
      accountId: SUBJECT,
      fullName: 'Sample Coach',
      athleteId: null,
      dob: null,
      coachAccountId: null,
      memberSince: null,
    });
    mockResolveRelationship.mockResolvedValue('self');

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(200);
    expect(row.photo_review_state).toBe('released');
    expect(statements.some((sql) => /from pilot\.audit_events/.test(sql))).toBe(false);
  });

  test('a block is never gated on a look -- refusing is never slowed', async () => {
    views = [];

    const response = await POST(decisionRequest('block'));

    expect(response.status).toBe(200);
    expect(row.photo_review_state).toBe('blocked');
  });
});

/* Lane FIX-PRIV item 1 (reopened Q1 A, OVERWATCH comment 7445894278 on
   #2460): A CLICK MADE ON A PENDING PORTRAIT DECIDES ONLY A PORTRAIT THAT IS
   STILL PENDING. The coach screen lists pending portraits and sends no
   expected_state, but a list on screen can be minutes old. Compared against
   the state the route had just read, a stale "block" on a portrait another
   reviewer had already released deleted it, and a stale "release" re-recorded
   the reviewer. The expected state on the write is now the one the reviewer
   acted on, 'pending_review' unless a takedown says 'released' (see the
   takedown tests below). */
describe('POST /api/pilot/profile/photo/review -- a stale list cannot re-decide a portrait (FIX-PRIV item 1)', () => {
  test('a block of a portrait already released elsewhere is refused, and nothing is deleted', async () => {
    seedRow({ photo_review_state: 'released', photo_reviewed_by_account_id: 'acct-other-coach' });

    const response = await POST(decisionRequest('block'));

    expect(response.status).toBe(409);
    expect(row.photo_review_state).toBe('released');
    expect(row.photo_blob_path).toBe('portrait/org-a/acct-athlete/portrait.jpg');
    expect(row.photo_reviewed_by_account_id).toBe('acct-other-coach');
    expect(mockDeleteBlob).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a release of a portrait already released elsewhere is refused, and the reviewer on record stays', async () => {
    // This coach looked while it was pending: the look names the same upload,
    // so the attestation alone would not stop the second release.
    seedRow({ photo_review_state: 'released', photo_reviewed_by_account_id: 'acct-other-coach' });

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(409);
    expect(row.photo_review_state).toBe('released');
    expect(row.photo_reviewed_by_account_id).toBe('acct-other-coach');
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('the expected state on the write is pending_review, whatever the read returned', async () => {
    seedRow({ photo_review_state: 'released' });

    await POST(decisionRequest('block'));

    const [sql, params] = mockQuery.mock.calls
      .find(([text]) => /update pilot\.account_profiles/.test(text as string)) as [string, unknown[]];
    expect(sql).toMatch(/and photo_review_state = \$\d+/);
    expect(params).toContain('pending_review');
    expect(params).not.toContain('released');
  });
});

/* FIX-PRIV item 2: a look and a decision are bound to the BYTES, not only the
   upload time. The upload overwrites the account-stable blob before the row
   moves to the new photograph, so a look can be served bytes the row does not
   name. The look route records the hash of what it served; the release probe
   and the CAS both carry the row's photo_sha256. */
describe('POST /api/pilot/profile/photo/review -- a release is bound to the bytes looked at (FIX-PRIV item 2)', () => {
  test('a look recorded at the same upload time but at other bytes does not attest this photograph', async () => {
    views = [{ actor: 'acct-coach', uploadedAt: FIRST_UPLOAD_AT, sha256: REPLACEMENT_SHA256 }];

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(403);
    expect(row.photo_review_state).toBe('pending_review');
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a look recorded before hashes were attests nothing', async () => {
    views = [{ actor: 'acct-coach', uploadedAt: FIRST_UPLOAD_AT }];

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(403);
    expect(row.photo_review_state).toBe('pending_review');
  });

  test('the bytes changing between the look and the write loses the CAS: nothing is released', async () => {
    // Same upload time, other bytes, committed in the gap after the read.
    onProfileRead = () => {
      row.photo_sha256 = REPLACEMENT_SHA256;
    };

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(409);
    expect(row.photo_review_state).toBe('pending_review');
    expect(row.photo_reviewed_by_account_id).toBeNull();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('the release write carries the hash', async () => {
    await POST(decisionRequest('release'));

    const [sql, params] = mockQuery.mock.calls
      .find(([text]) => /update pilot\.account_profiles/.test(text as string)) as [string, unknown[]];
    expect(sql).toMatch(/and photo_sha256 = \$\d+/);
    expect(params).toContain(FIRST_SHA256);
  });

  test('a block lost to changed bytes deletes nothing', async () => {
    onProfileRead = () => {
      row.photo_sha256 = REPLACEMENT_SHA256;
    };

    const response = await POST(decisionRequest('block'));

    expect(response.status).toBe(409);
    expect(row.photo_blob_path).not.toBeNull();
    expect(mockDeleteBlob).not.toHaveBeenCalled();
  });

  test('a row with no hash is not released, before any look is probed (Q2 A)', async () => {
    seedRow({ photo_sha256: null });

    const response = await POST(decisionRequest('release'));

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      error: 'This portrait cannot be decided on: the record does not say which photograph it is.',
    });
    expect(row.photo_review_state).toBe('pending_review');
    expect(statements.some((sql) => /from pilot\.audit_events/.test(sql))).toBe(false);
  });

  test('a row with no hash can still be blocked: refusing is never slowed', async () => {
    seedRow({ photo_sha256: null });

    const response = await POST(decisionRequest('block'));

    expect(response.status).toBe(200);
    expect(row.photo_review_state).toBe('blocked');
    expect(mockDeleteBlob).toHaveBeenCalled();
  });
});

/* The staff takedown stays (reopened Q1 A, OVERWATCH comment 7445894278 on
   #2460). A guardian has no takedown route of their own; they ask staff to
   block, and this route is that block (docs/capabilities/GATES.md:184-188).
   The reviewer says they mean a released portrait with expected_state, and
   the write is still guarded on that state and on the photograph. */
describe('POST /api/pilot/profile/photo/review -- a deliberate takedown of a released portrait (FIX-PRIV item 1)', () => {
  test('a released portrait blocked with expected_state "released" is taken down, bytes and all', async () => {
    seedRow({ photo_review_state: 'released', photo_reviewed_by_account_id: 'acct-other-coach' });

    const response = await POST(decisionRequest('block', { expected_state: 'released' }));

    expect(response.status).toBe(200);
    expect(row.photo_review_state).toBe('blocked');
    expect(row.photo_blob_path).toBeNull();
    expect(row.photo_reviewed_by_account_id).toBe('acct-coach');
    expect(mockDeleteBlob).toHaveBeenCalledWith('portrait/org-a/acct-athlete/portrait.jpg');
    expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
      actor_account_id: 'acct-coach',
      entity_id: SUBJECT,
      details: expect.objectContaining({ action: 'photo_blocked' }),
    }));
  });

  test('a takedown is bound to the photograph read: a later upload released in the gap is not deleted', async () => {
    // The state alone cannot see this: the row is 'released' before and
    // after, but it is a different photograph. Only the photo_uploaded_at
    // half of the guard refuses it.
    seedRow({ photo_review_state: 'released' });
    onProfileRead = () => {
      replacementUploadCommits();
      row.photo_review_state = 'released';
      row.photo_reviewed_by_account_id = 'acct-other-coach';
    };

    const response = await POST(decisionRequest('block', { expected_state: 'released' }));

    expect(response.status).toBe(409);
    expect(row.photo_review_state).toBe('released');
    expect(row.photo_uploaded_at).toBe(REPLACEMENT_UPLOAD_AT);
    expect(mockDeleteBlob).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a stale click on a portrait another reviewer already blocked writes nothing (the hidden 404: no photograph is left)', async () => {
    seedRow({
      photo_review_state: 'blocked',
      photo_blob_path: null,
      photo_content_type: null,
      photo_uploaded_at: null,
      photo_reviewed_by_account_id: 'acct-other-coach',
    });

    for (const decision of ['block', 'release']) {
      const response = await POST(decisionRequest(decision));
      expect(response.status).toBe(404);
    }
    expect(statements.some((sql) => /update pilot\.account_profiles/.test(sql))).toBe(false);
    expect(mockDeleteBlob).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  test('a released portrait blocked with nothing sent answers 409 and stays', async () => {
    seedRow({ photo_review_state: 'released' });

    const response = await POST(decisionRequest('block'));

    expect(response.status).toBe(409);
    expect(row.photo_review_state).toBe('released');
    expect(mockDeleteBlob).not.toHaveBeenCalled();
  });

  test('a takedown cannot hit a replacement uploaded in the gap: nothing is deleted', async () => {
    seedRow({ photo_review_state: 'released' });
    onProfileRead = replacementUploadCommits;

    const response = await POST(decisionRequest('block', { expected_state: 'released' }));

    expect(response.status).toBe(409);
    expect(row.photo_review_state).toBe('pending_review');
    expect(row.photo_blob_path).not.toBeNull();
    expect(mockDeleteBlob).not.toHaveBeenCalled();
  });

  test('a takedown sent for a portrait that is still pending answers 409', async () => {
    const response = await POST(decisionRequest('block', { expected_state: 'released' }));

    expect(response.status).toBe(409);
    expect(row.photo_review_state).toBe('pending_review');
    expect(mockDeleteBlob).not.toHaveBeenCalled();
  });

  test('a release is made only from pending review', async () => {
    seedRow({ photo_review_state: 'released', photo_reviewed_by_account_id: 'acct-other-coach' });

    const response = await POST(decisionRequest('release', { expected_state: 'released' }));

    expect(response.status).toBe(400);
    expect(row.photo_reviewed_by_account_id).toBe('acct-other-coach');
    expect(statements.some((sql) => /update pilot\.account_profiles/.test(sql))).toBe(false);
  });

  test.each(['blocked', 'removed', '', 7, null])('expected_state %p is refused before anything is read', async (value) => {
    const response = await POST(decisionRequest('block', { expected_state: value }));

    expect(response.status).toBe(400);
    // Refused on the body alone, before any account is looked up: the 400
    // says nothing about anybody.
    expect(mockGetSubjectIdentity).not.toHaveBeenCalled();
    expect(statements).toHaveLength(0);
    expect(mockDeleteBlob).not.toHaveBeenCalled();
  });

  test('expected_state "pending_review" sent explicitly is the default, unchanged', async () => {
    const response = await POST(decisionRequest('block', { expected_state: 'pending_review' }));

    expect(response.status).toBe(200);
    expect(row.photo_review_state).toBe('blocked');
  });

  test('a takedown is bound to the bytes too: changed bytes lose and nothing is deleted (FIX-PRIV item 2)', async () => {
    seedRow({ photo_review_state: 'released' });
    onProfileRead = () => {
      row.photo_sha256 = REPLACEMENT_SHA256;
    };

    const response = await POST(decisionRequest('block', { expected_state: 'released' }));

    expect(response.status).toBe(409);
    expect(row.photo_review_state).toBe('released');
    expect(mockDeleteBlob).not.toHaveBeenCalled();
  });

  test('a released portrait with no hash can still be taken down (Q2 A: refusing is never slowed)', async () => {
    seedRow({ photo_review_state: 'released', photo_sha256: null });

    const response = await POST(decisionRequest('block', { expected_state: 'released' }));

    expect(response.status).toBe(200);
    expect(row.photo_review_state).toBe('blocked');
  });
});
