/**
 * @jest-environment node
 */
// The governed export's route (lane PUNCH-1, PR 8b-2; item 8 design comment
// 7412497158, GO 7412772776). trainingExport.ts is mocked (its own unit and pg
// suites prove what it builds and lists); requireRole, jsonError, db.ts's
// transaction and the audit writer are the real ones, over a fake pg pool, so
// what is pinned here is what the route adds:
// - an organization admin only (the legacy 'admin' spelling too); every other
//   role is a 403 with nothing read or written; no session is a 401;
// - POST runs the export in one REPEATABLE READ transaction with exactly one
//   audit row on the same client, { ontology_versions, files_by_split } and
//   nothing else, shadow_mirror off; any failure rolls back with no audit row;
// - one export at a time: a second POST in this process is a 409 before any
//   pool client is taken, and a gym whose lock another process holds is a 409;
//   footage changed under the export (40001, 40P01) is a 409, not a 500;
// - every response, refusals included, is private and not stored;
// - POST returns the manifest as the exact text whose hash was logged, and the
//   takes left out by reason; an empty export is a 409 carrying them;
// - GET lists date, versions, files per split and the two flags, no other id;
// - only GET and POST.

import { NextRequest } from 'next/server';

import type { PilotPrincipal } from '@/src/server/pilot/auth';
import type { PilotRole } from '@/src/server/pilot/contracts';
import { ConflictError, ServiceUnavailableError } from '@/src/server/pilot/errors';
import { requirePrincipal } from '@/src/server/pilot/http';
import { exportTrainingData, LEFT_OUT, listTrainingExports } from '@/src/server/pilot/teachShadow/trainingExport';

import { GET, POST } from './route';

const mockConnect = jest.fn();
jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => ({ connect: mockConnect, on: jest.fn(), end: jest.fn() })),
  types: { setTypeParser: jest.fn() },
}));

jest.mock('@/src/server/pilot/env', () => ({
  ...jest.requireActual('@/src/server/pilot/env'),
  getAzurePostgresConnectionString: () => 'postgres://route-test',
}));

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/teachShadow/trainingExport', () => ({
  ...jest.requireActual('@/src/server/pilot/teachShadow/trainingExport'),
  exportTrainingData: jest.fn(),
  listTrainingExports: jest.fn(),
}));

const mockPrincipal = jest.mocked(requirePrincipal);
const mockExport = jest.mocked(exportTrainingData);
const mockList = jest.mocked(listTrainingExports);

const ORG = 'org-8b2-unit';
const ACCOUNT = 'acct-8b2-unit-admin';
const EXPORT_ID = '8b8b8b8b-0000-4000-8000-00000000b201';
const TAKE_ID = 'take-8b2-unit-1';
const FILE_ID = 'vs-8b2-unit-1';
const ADMIN = { accountId: ACCOUNT, role: 'organization_admin', organizationId: ORG, athleteId: null } as unknown as PilotPrincipal;

const MANIFEST = { format_version: 1, export_id: EXPORT_ID, ontology_versions: ['boxing-ontology-0.4'] };
// Not what JSON.stringify(MANIFEST) gives, so a route that re-serializes the manifest is seen.
const MANIFEST_JSON = `{"format_version":1, "export_id":"${EXPORT_ID}", "ontology_versions":["boxing-ontology-0.4"]}`;
const LEFT = { [LEFT_OUT.notAdultsOnly]: 2, [LEFT_OUT.noReadyFile]: 1 };
const BY_SPLIT = { train: 3, validation: 1, test: 2 };

const NO_STORE = 'private, no-store, max-age=0';
const LOCK = 'select pg_try_advisory_xact_lock(hashtext($1), hashtext($2))';
const BUSY = { error: 'An export or a hold-out is running. Try again when it finishes.', code: 'TEACH_TRAINING_EXPORT_BUSY' };
const CHANGED = { error: 'The footage changed while the export was being built. Try again.', code: 'TEACH_TRAINING_EXPORT_CHANGED' };

type FakeClient = { query: jest.Mock; release: jest.Mock; texts: () => string[] };
let clients: FakeClient[];

/** A pg client whose gym lock is free unless told otherwise. */
function fakeClient(locked = true): FakeClient {
  const query = jest.fn().mockImplementation(async (text: string) => (
    text.startsWith(LOCK) ? { rows: [{ locked }], rowCount: 1 } : { rows: [], rowCount: 0 }
  ));
  return { query, release: jest.fn(), texts: () => query.mock.calls.map(([text]) => String(text).trim().split(/\s+/).slice(0, 3).join(' ')) };
}

function request(method: 'GET' | 'POST') {
  return new NextRequest('http://localhost/api/pilot/teach-shadow/training-exports', { method });
}

/** The module as the route sees it: it reads and writes on the client it is given. */
function exportsOnClient() {
  mockExport.mockImplementation(async (client) => {
    await client.query('select module_reads_and_writes_here');
    return {
      exportId: EXPORT_ID, manifest: MANIFEST as never, manifestJson: MANIFEST_JSON, manifestSha256: 'a'.repeat(64),
      ontologyVersions: ['boxing-ontology-0.4'], filesBySplit: BY_SPLIT, leftOut: LEFT,
    };
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  clients = [];
  mockConnect.mockImplementation(async () => {
    const client = fakeClient();
    clients.push(client);
    return client;
  });
  mockPrincipal.mockResolvedValue(ADMIN);
  exportsOnClient();
});

// Every role the repo defines (a new one fails tsc here until it is placed).
const ADMITTED: Record<PilotRole, boolean> = {
  organization_admin: true, admin: true,
  platform_owner: false, coach: false, athlete: false, parent: false, board: false, volunteer: false, staff: false,
};

describe('who', () => {
  test.each(Object.keys(ADMITTED).filter((role) => !ADMITTED[role as PilotRole]))('%s is refused, and nothing is read or written', async (role) => {
    mockPrincipal.mockResolvedValue({ ...ADMIN, role } as PilotPrincipal);
    for (const response of [await GET(request('GET')), await POST(request('POST'))]) {
      expect(response.status).toBe(403);
      expect(response.headers.get('Cache-Control')).toBe(NO_STORE);
    }
    expect(mockConnect).not.toHaveBeenCalled();
    expect(mockExport).not.toHaveBeenCalled();
    expect(mockList).not.toHaveBeenCalled();
  });

  test('no session is a 401, and nothing is read or written', async () => {
    mockPrincipal.mockRejectedValue(new Error('Unauthorized'));
    for (const response of [await GET(request('GET')), await POST(request('POST'))]) {
      expect(response.status).toBe(401);
      expect(response.headers.get('Cache-Control')).toBe(NO_STORE);
    }
    expect(mockConnect).not.toHaveBeenCalled();
  });

  test.each(Object.keys(ADMITTED).filter((role) => ADMITTED[role as PilotRole]))('%s is admitted to both', async (role) => {
    mockPrincipal.mockResolvedValue({ ...ADMIN, role } as PilotPrincipal);
    mockList.mockResolvedValue([]);
    expect((await GET(request('GET'))).status).toBe(200);
    expect((await POST(request('POST'))).status).toBe(200);
  });
});

describe('POST', () => {
  test('one REPEATABLE READ transaction: the export once, then exactly one audit row on the same client, then commit', async () => {
    const response = await POST(request('POST'));
    expect(response.status).toBe(200);
    expect(clients).toHaveLength(1);
    const [client] = clients;
    expect(client.texts()).toEqual(['BEGIN', 'set transaction isolation', LOCK, 'select module_reads_and_writes_here', 'insert into pilot.audit_events', 'COMMIT']);
    expect(client.query.mock.calls[1][0]).toBe('set transaction isolation level repeatable read');
    expect(client.query.mock.calls[2][1]).toEqual(['pilot.teach_training_export', ORG]);
    expect(mockExport).toHaveBeenCalledTimes(1);
    expect(mockExport).toHaveBeenCalledWith(client, ORG);
    expect(client.release).toHaveBeenCalledTimes(1);

    const [, values] = client.query.mock.calls[4];
    expect(values.slice(0, 6)).toEqual(['create', ACCOUNT, 'organization_admin', ORG, 'teach_training_export', EXPORT_ID]);
    expect(JSON.parse(values[6])).toEqual({ ontology_versions: ['boxing-ontology-0.4'], files_by_split: BY_SPLIT });
  });

  test('returns the manifest as the exact text whose hash was logged, and the takes left out by reason; no account id', async () => {
    const response = await POST(request('POST'));
    expect(response.headers.get('Cache-Control')).toBe(NO_STORE);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ ok: true, manifest_json: MANIFEST_JSON, left_out: LEFT });
    expect(text).not.toContain(ACCOUNT);
    expect(text).not.toContain(ORG);
  });

  test.each([
    ['the export fails', () => mockExport.mockRejectedValue(new Error('module broke')), 500],
    ['the tables are not set up', () => mockExport.mockRejectedValue(new ServiceUnavailableError('Training exports are not set up yet', 'TEACH_TRAINING_EXPORT_NOT_APPLIED')), 503],
  ])('when %s, it rolls back with no audit row, and the next POST runs', async (_, arrange, status) => {
    arrange();
    const response = await POST(request('POST'));
    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe(NO_STORE);
    expect(clients[0].texts()).toEqual(['BEGIN', 'set transaction isolation', LOCK, 'ROLLBACK']);
    exportsOnClient();
    expect((await POST(request('POST'))).status).toBe(200);
  });

  test.each(['40001', '40P01'])('footage changed under the export (%s) is a 409 asking to try again, rolled back with no audit row', async (code) => {
    mockExport.mockRejectedValue(Object.assign(new Error('could not serialize access'), { code }));
    const response = await POST(request('POST'));
    expect(response.status).toBe(409);
    expect(response.headers.get('Cache-Control')).toBe(NO_STORE);
    expect(await response.json()).toEqual(CHANGED);
    expect(clients[0].texts()).toEqual(['BEGIN', 'set transaction isolation', LOCK, 'ROLLBACK']);
  });

  test('a second POST while one runs in this process is a 409 that takes no pool client; once it finishes, a POST runs', async () => {
    let finish = () => {};
    mockExport.mockImplementationOnce(async (client) => {
      await client.query('select module_reads_and_writes_here');
      await new Promise<void>((resolve) => { finish = resolve; });
      return {
        exportId: EXPORT_ID, manifest: MANIFEST as never, manifestJson: MANIFEST_JSON, manifestSha256: 'a'.repeat(64),
        ontologyVersions: ['boxing-ontology-0.4'], filesBySplit: BY_SPLIT, leftOut: LEFT,
      };
    });
    const first = POST(request('POST'));
    // Bounded, so a guard left held by an earlier test fails here instead of hanging the run.
    for (let turn = 0; turn < 100 && mockExport.mock.calls.length === 0; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(mockExport).toHaveBeenCalledTimes(1);
    const second = await POST(request('POST'));
    expect(second.status).toBe(409);
    expect(second.headers.get('Cache-Control')).toBe(NO_STORE);
    expect(await second.json()).toEqual(BUSY);
    expect(mockConnect).toHaveBeenCalledTimes(1);
    expect(mockExport).toHaveBeenCalledTimes(1);
    finish();
    expect((await first).status).toBe(200);
    expect((await POST(request('POST'))).status).toBe(200);
    expect(mockConnect).toHaveBeenCalledTimes(2);
  });

  test('a gym whose lock another process holds is a 409, rolled back before the export, and the next POST runs', async () => {
    mockConnect.mockImplementationOnce(async () => {
      const client = fakeClient(false);
      clients.push(client);
      return client;
    });
    const response = await POST(request('POST'));
    expect(response.status).toBe(409);
    expect(response.headers.get('Cache-Control')).toBe(NO_STORE);
    expect(await response.json()).toEqual(BUSY);
    expect(clients[0].texts()).toEqual(['BEGIN', 'set transaction isolation', LOCK, 'ROLLBACK']);
    expect(mockExport).not.toHaveBeenCalled();
    expect((await POST(request('POST'))).status).toBe(200);
  });

  test('an audit row that cannot be written fails the export, which rolls back', async () => {
    mockConnect.mockImplementationOnce(async () => {
      const client = fakeClient();
      const answer = client.query.getMockImplementation()!;
      client.query.mockImplementation(async (text: string) => {
        if (text.includes('pilot.audit_events')) throw new Error('audit table gone');
        return answer(text);
      });
      clients.push(client);
      return client;
    });
    expect((await POST(request('POST'))).status).toBe(500);
    expect(clients[0].texts()).toEqual(['BEGIN', 'set transaction isolation', LOCK, 'select module_reads_and_writes_here', 'insert into pilot.audit_events', 'ROLLBACK']);
  });

  test('nothing to export is a 409 carrying the takes left out by reason, with no audit row', async () => {
    mockExport.mockRejectedValue(Object.assign(new ConflictError('There is nothing to export: no take meets every condition yet', 'TEACH_TRAINING_EXPORT_EMPTY'), { leftOut: LEFT }));
    const response = await POST(request('POST'));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'There is nothing to export: no take meets every condition yet', code: 'TEACH_TRAINING_EXPORT_EMPTY', left_out: LEFT,
    });
    expect(response.headers.get('Cache-Control')).toBe(NO_STORE);
    expect(clients[0].texts()).toEqual(['BEGIN', 'set transaction isolation', LOCK, 'ROLLBACK']);
  });
});

describe('GET', () => {
  const ROW = {
    export_id: EXPORT_ID, exported_at: new Date('2026-12-05T12:00:00.000Z'), ontology_versions: ['boxing-ontology-0.4'], files_by_split: BY_SPLIT,
    footage_withdrawn_since: true, no_longer_confirmed_adults_only: false, held_out_since_in_training: true,
  };

  test('date, versions, files per split and the three flags, and no other id; no transaction and no audit row', async () => {
    const second = { ...ROW, export_id: '8b8b8b8b-0000-4000-8000-00000000b202', footage_withdrawn_since: false, no_longer_confirmed_adults_only: true, held_out_since_in_training: false };
    // Columns a careless list could carry, which must not reach the caller.
    mockList.mockResolvedValue([{ ...ROW, organization_id: ORG, capture_take_id: TAKE_ID, video_session_id: FILE_ID } as never, second]);
    const response = await GET(request('GET'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe(NO_STORE);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      ok: true,
      exports: [
        { ...ROW, exported_at: '2026-12-05T12:00:00.000Z' },
        { ...second, exported_at: '2026-12-05T12:00:00.000Z' },
      ],
    });
    for (const id of [ACCOUNT, ORG, TAKE_ID, FILE_ID]) expect(text).not.toContain(id);
    expect(clients).toHaveLength(1);
    expect(mockList).toHaveBeenCalledWith(clients[0], ORG);
    expect(clients[0].query).not.toHaveBeenCalled();
    expect(clients[0].release).toHaveBeenCalledTimes(1);
  });

  test('before the tables are set up, a 503', async () => {
    mockList.mockRejectedValue(new ServiceUnavailableError('Training exports are not set up yet', 'TEACH_TRAINING_EXPORT_NOT_APPLIED'));
    const response = await GET(request('GET'));
    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe(NO_STORE);
  });

  test('a fault is an opaque 500, not stored', async () => {
    mockList.mockRejectedValue(new Error('driver detail'));
    const response = await GET(request('GET'));
    expect(response.status).toBe(500);
    expect(response.headers.get('Cache-Control')).toBe(NO_STORE);
  });
});

test('only GET and POST', async () => {
  const route = await import('./route');
  expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(['GET', 'POST']);
});
