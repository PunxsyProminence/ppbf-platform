import { withoutRecordKeeperAccountIds } from './withoutRecordKeeperAccountIds';

describe('withoutRecordKeeperAccountIds', () => {
  it('removes exactly the three record-keeper account ids and keeps the roles, dates and reason', () => {
    const row = {
      physical_id: 'p1', recorded_by_account_id: 'a', recorded_by_role: 'coach', rescinded_by_account_id: 'b', rescinded_on: '2026-12-01',
      voided_by_account_id: 'c', voided_by_role: 'organization_admin', voided_at: '2026-12-02T10:00:00.000Z', void_reason: 'Wrong member',
      set_by_account_id: 'd', supervising_coach_account_id: 'e',
    };
    expect(withoutRecordKeeperAccountIds(row)).toEqual({
      physical_id: 'p1', recorded_by_role: 'coach', rescinded_on: '2026-12-01', voided_by_role: 'organization_admin',
      voided_at: '2026-12-02T10:00:00.000Z', void_reason: 'Wrong member', set_by_account_id: 'd', supervising_coach_account_id: 'e',
    });
  });

  it('does not change the row it was given, and leaves a row with none of those keys as it was', () => {
    const row = { recorded_by_account_id: 'a', n: 1 };
    withoutRecordKeeperAccountIds(row);
    expect(row).toEqual({ recorded_by_account_id: 'a', n: 1 });
    expect(withoutRecordKeeperAccountIds({ a: 1 })).toEqual({ a: 1 });
  });
});
