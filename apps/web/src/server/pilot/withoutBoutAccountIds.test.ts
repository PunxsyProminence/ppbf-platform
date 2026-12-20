import { withoutBoutAccountIds } from './withoutBoutAccountIds';

describe('withoutBoutAccountIds', () => {
  it('removes exactly the four bout account ids and keeps the roles, dates, reason and restriction fields', () => {
    const row = {
      bout_id: 'b1', recorded_by_account_id: 'a', recorded_by_role: 'coach', voided_by_account_id: 'b', voided_by_role: 'organization_admin', void_reason: 'Wrong member',
      restriction_issued: true, restriction_id: 'r1', restriction_answered_by_account_id: 'c', restriction_answered_at: '2026-12-01T10:00:00.000Z',
      restriction_linked_by_account_id: 'd', set_by_account_id: 'e', rescinded_by_account_id: 'f',
    };
    expect(withoutBoutAccountIds(row)).toEqual({
      bout_id: 'b1', recorded_by_role: 'coach', voided_by_role: 'organization_admin', void_reason: 'Wrong member',
      restriction_issued: true, restriction_id: 'r1', restriction_answered_at: '2026-12-01T10:00:00.000Z', set_by_account_id: 'e', rescinded_by_account_id: 'f',
    });
  });

  it('does not change the row it was given, and leaves a row with none of those keys as it was', () => {
    const row = { recorded_by_account_id: 'a', n: 1 };
    withoutBoutAccountIds(row);
    expect(row).toEqual({ recorded_by_account_id: 'a', n: 1 });
    expect(withoutBoutAccountIds({ a: 1 })).toEqual({ a: 1 });
  });
});
