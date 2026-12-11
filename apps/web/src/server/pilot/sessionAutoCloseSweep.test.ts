// 28B-F5: one organization's error never stops the sweep for the others.
// The rule's SQL is covered by sessionAutoClose.pg.test.ts; this proves the loop.

const queryMock = jest.fn();
const withTransactionMock = jest.fn();

jest.mock('./db', () => ({
  query: (...args: unknown[]) => queryMock(...args),
  withTransaction: (...args: unknown[]) => withTransactionMock(...args),
}));
jest.mock('./audit', () => ({ writePilotAuditEvent: jest.fn() }), { virtual: false });

import { runAutoCloseSweep } from './sessionAutoClose';

const NOW = new Date('2026-12-11T05:00:00Z');

beforeEach(() => {
  queryMock.mockReset();
  withTransactionMock.mockReset();
});

test('sweep keeps going after an organization throws and reports it by id and token only', async () => {
  queryMock.mockImplementation(async (sql: string, params?: unknown[]) => {
    if (String(sql).includes('from pilot.organizations')) {
      return [{ organization_id: 'org_a' }, { organization_id: 'org_b' }, { organization_id: 'org_c' }];
    }
    if (params?.[0] === 'org_b') throw Object.assign(new Error('relation row text with athlete detail'), { code: '57014' });
    return [{ session_id: 's' }];
  });
  const summary = await runAutoCloseSweep({ apply: false, now: NOW });
  expect(summary.organizations).toBe(3);
  expect(summary.per_organization).toEqual([
    { organization_id: 'org_a', sessions: 1 },
    { organization_id: 'org_c', sessions: 1 },
  ]);
  expect(summary.failed).toEqual([{ organization_id: 'org_b', reason: '57014' }]);
  expect(JSON.stringify(summary)).not.toContain('athlete detail');
});

test('applied sweep also continues past a failed organization', async () => {
  queryMock.mockResolvedValueOnce([{ organization_id: 'org_a' }, { organization_id: 'org_b' }]);
  withTransactionMock
    .mockRejectedValueOnce(new Error('boom'))
    .mockResolvedValueOnce([{ session_id: 'x' }, { session_id: 'y' }]);
  const summary = await runAutoCloseSweep({ apply: true, now: NOW });
  expect(summary.failed).toEqual([{ organization_id: 'org_a', reason: 'Error' }]);
  expect(summary.sessions).toBe(2);
});
