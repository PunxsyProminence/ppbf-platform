// PROGRAMS-1 PR a (26D-F7, 26D-F8): program names come from the gym's
// catalog. Named test for this PR; db is mocked, so the refusals are the
// module's own, not the database's.

import { queryOne, withTransaction } from './db';
import { ValidationError } from './errors';
import { createMembership } from './programMemberships';
import { startPhase } from './programPhases';
import { resolveProgramName } from './programs';

jest.mock('./db', () => ({ query: jest.fn(), queryOne: jest.fn(), withTransaction: jest.fn() }));

const mockQueryOne = queryOne as jest.Mock;

afterEach(() => jest.resetAllMocks());

const ACTIVE = { program_name: 'Junior Boxing', status: 'active' };
const ARCHIVED = { program_name: 'Old Camp', status: 'archived' };

describe('resolveProgramName', () => {
  test('looks up by the catalog key, scoped to the organization, and returns the catalog spelling', async () => {
    mockQueryOne.mockResolvedValueOnce(ACTIVE);
    await expect(resolveProgramName('org-1', ' junior boxing ', { refuseArchived: true })).resolves.toBe('Junior Boxing');
    const [sql, params] = mockQueryOne.mock.calls[0];
    expect(String(sql)).toContain('lower(btrim(program_name)) = lower(btrim($2))');
    expect(params).toEqual(['org-1', ' junior boxing ']);
  });

  test('an unknown program is refused with a plain reason', async () => {
    mockQueryOne.mockResolvedValueOnce(null);
    const attempt = resolveProgramName('org-1', 'Jr Boxing', { refuseArchived: true });
    await expect(attempt).rejects.toBeInstanceOf(ValidationError);
    await expect(attempt).rejects.toThrow(/not in this gym's program list/);
  });

  test('an archived program is refused only when the caller asks', async () => {
    mockQueryOne.mockResolvedValueOnce(ARCHIVED);
    await expect(resolveProgramName('org-1', 'Old Camp', { refuseArchived: true })).rejects.toThrow(/archived/);
    mockQueryOne.mockResolvedValueOnce(ARCHIVED);
    await expect(resolveProgramName('org-1', 'Old Camp', { refuseArchived: false })).resolves.toBe('Old Camp');
  });
});

describe('memberships name only live programs (26D-F8)', () => {
  const input = { organizationId: 'org-1', athleteId: 'A1', programName: 'junior boxing', startedOn: '2026-12-01', createdByAccountId: 'acct' };

  test('an unknown program writes nothing', async () => {
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'A1' }).mockResolvedValueOnce(null);
    await expect(createMembership(input)).rejects.toThrow(/not in this gym's program list/);
    expect(mockQueryOne).toHaveBeenCalledTimes(2); // athlete + program lookup, no insert
  });

  test('an archived program writes nothing', async () => {
    mockQueryOne.mockResolvedValueOnce({ athlete_id: 'A1' }).mockResolvedValueOnce(ARCHIVED);
    await expect(createMembership({ ...input, programName: 'Old Camp' })).rejects.toThrow(/archived/);
    expect(mockQueryOne).toHaveBeenCalledTimes(2);
  });

  test('a case variant is stored with the catalog spelling', async () => {
    mockQueryOne
      .mockResolvedValueOnce({ athlete_id: 'A1' })
      .mockResolvedValueOnce(ACTIVE)
      .mockResolvedValueOnce({ membership_id: 'm' })
      .mockResolvedValueOnce({ membership_id: 'm' });
    await createMembership(input);
    const insert = mockQueryOne.mock.calls[2];
    expect(insert[1][3]).toBe('Junior Boxing');
  });

  test('an athlete outside the organization still reads as not found, before any program check', async () => {
    mockQueryOne.mockResolvedValueOnce(null);
    await expect(createMembership(input)).resolves.toBeNull();
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });
});

describe('phases name only programs in the list (26D-F7)', () => {
  const input = { organizationId: 'org-1', programName: 'junior boxing', phaseName: 'Foundation', startedOn: '2026-12-01', createdByAccountId: 'acct' };

  test('an unknown program starts nothing and closes nothing', async () => {
    mockQueryOne.mockResolvedValueOnce(null);
    await expect(startPhase(input)).rejects.toThrow(/not in this gym's program list/);
    expect(mockQueryOne).toHaveBeenCalledTimes(1);
  });

  test('the phase is stored under the catalog spelling', async () => {
    mockQueryOne
      .mockResolvedValueOnce(ACTIVE) // resolve
      .mockResolvedValueOnce({ phase_id: 'p' }); // getPhase
    const clientQuery = jest.fn().mockResolvedValue({ rows: [] }); // lock, no running phase, insert
    (withTransaction as jest.Mock).mockImplementationOnce(async (fn) => fn({ query: clientQuery }));
    await startPhase(input);
    expect(clientQuery.mock.calls[1][1]).toEqual(['org-1', 'Junior Boxing', expect.any(String)]);
    expect(clientQuery.mock.calls[2][1][2]).toBe('Junior Boxing');
  });
});
