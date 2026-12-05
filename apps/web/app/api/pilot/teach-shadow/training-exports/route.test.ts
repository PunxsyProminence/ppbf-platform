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
// - POST returns the manifest as the exact text whose hash was logged, and the
//   takes left out by reason; an empty export is a 409 carrying them;
// - GET lists date, versions, files per split and the two flags, no other id;
// - only GET and POST.

import { NextRequest } from 'next/server';

import type { PilotPrincipal } from '@/src/server/pilot/auth';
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

type FakeClient = { query: jest.Mock; release: jest.Mock; texts: () => string[] };
let clients: FakeClient[];

function fakeClient(): FakeClient {
  const query = jest.fn().mockResolvedValue({ rows: [], rowCount: 0 });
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

describe('who', () => {
  test.each(['coach', 'athlete', 'parent', 'platform_owner'])('%s is refused, and nothing is read or written', async (role) => {
    mockPrincipal.mockResolvedValue({ ...ADMIN, role } as PilotPrincipal);
    expect((await GET(request('GET'))).status).toBe(403);
    expect((await POST(request('POST'))).status).toBe(403);
    expect(mockConnect).not.toHaveBeenCalled();
    expect(mockExport).not.toHaveBeenCalled();
    expect(mockList).not.toHaveBeenCalled();
  });

  test('no session is a 401, and nothing is read or written', async () => {
    mockPrincipal.mockRejectedValue(new Error('Unauthorized'));
    expect((await GET(request('GET'))).status).toBe(401);
    expect((await POST(request('POST'))).status).toBe(401);
    expect(mockConnect).not.toHaveBeenCalled();
  });

  test.each(['organization_admin', 'admin'])('%s is admitted to both', async (role) => {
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
    expect(client.texts()).toEqual(['BEGIN', 'set transaction isolation', 'select module_reads_and_writes_here', 'insert into pilot.audit_events', 'COMMIT']);
    expect(client.query.mock.calls[1][0]).toBe('set transaction isolation level repeatable read');
    expect(mockExport).toHaveBeenCalledTimes(1);
    expect(mockExport).toHaveBeenCalledWith(client, ORG);
    expect(client.release).toHaveBeenCalledTimes(1);

    const [, values] = client.query.mock.calls[3];
    expect(values.slice(0, 6)).toEqual(['create', ACCOUNT, 'organization_admin', ORG, 'teach_training_export', EXPORT_ID]);
    expect(JSON.parse(values[6])).toEqual({ ontology_versions: ['boxing-ontology-0.4'], files_by_split: BY_SPLIT });
  });

  test('returns the manifest as the exact text whose hash was logged, and the takes left out by reason; no account id', async () => {
    const response = await POST(request('POST'));
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ ok: true, manifest_json: MANIFEST_JSON, left_out: LEFT });
    expect(text).not.toContain(ACCOUNT);
    expect(text).not.toContain(ORG);
  });

  test.each([
    ['the export fails', () => mockExport.mockRejectedValue(new Error('module broke')), 500],
    ['the tables are not set up', () => mockExport.mockRejectedValue(new ServiceUnavailableError('Training exports are not set up yet', 'TEACH_TRAINING_EXPORT_NOT_APPLIED')), 503],
  ])('when %s, it rolls back with no audit row', async (_, arrange, status) => {
    arrange();
    const response = await POST(request('POST'));
    expect(response.status).toBe(status);
    expect(clients[0].texts()).toEqual(['BEGIN', 'set transaction isolation', 'ROLLBACK']);
  });

  test('an audit row that cannot be written fails the export, which rolls back', async () => {
    mockConnect.mockImplementationOnce(async () => {
      const client = fakeClient();
      client.query.mockImplementation(async (text: string) => {
        if (text.includes('pilot.audit_events')) throw new Error('audit table gone');
        return { rows: [], rowCount: 0 };
      });
      clients.push(client);
      return client;
    });
    expect((await POST(request('POST'))).status).toBe(500);
    expect(clients[0].texts()).toEqual(['BEGIN', 'set transaction isolation', 'select module_reads_and_writes_here', 'insert into pilot.audit_events', 'ROLLBACK']);
  });

  test('nothing to export is a 409 carrying the takes left out by reason, with no audit row', async () => {
    mockExport.mockRejectedValue(Object.assign(new ConflictError('There is nothing to export: no take meets every condition yet', 'TEACH_TRAINING_EXPORT_EMPTY'), { leftOut: LEFT }));
    const response = await POST(request('POST'));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'There is nothing to export: no take meets every condition yet', code: 'TEACH_TRAINING_EXPORT_EMPTY', left_out: LEFT,
    });
    expect(clients[0].texts()).toEqual(['BEGIN', 'set transaction isolation', 'ROLLBACK']);
  });
});

describe('GET', () => {
  const ROW = {
    export_id: EXPORT_ID, exported_at: new Date('2026-12-05T12:00:00.000Z'), ontology_versions: ['boxing-ontology-0.4'], files_by_split: BY_SPLIT,
    footage_withdrawn_since: true, no_longer_confirmed_adults_only: false,
  };

  test('date, versions, files per split and the two flags, and no other id; no transaction and no audit row', async () => {
    const second = { ...ROW, export_id: '8b8b8b8b-0000-4000-8000-00000000b202', footage_withdrawn_since: false, no_longer_confirmed_adults_only: true };
    // Columns a careless list could carry, which must not reach the caller.
    mockList.mockResolvedValue([{ ...ROW, organization_id: ORG, capture_take_id: TAKE_ID, video_session_id: FILE_ID } as never, second]);
    const response = await GET(request('GET'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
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
    expect((await GET(request('GET'))).status).toBe(503);
  });
});

test('only GET and POST', async () => {
  const route = await import('./route');
  expect(Object.keys(route).filter((key) => /^[A-Z]+$/.test(key)).sort()).toEqual(['GET', 'POST']);
});
