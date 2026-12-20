import { withoutRestrictionAccountIds } from './withoutRestrictionAccountIds';

describe('withoutRestrictionAccountIds', () => {
  it('removes exactly the four restriction account ids and keeps the roles, dates, note and void reason', () => {
    const row = {
      restriction_id: 'r1', recorded_by_account_id: 'a', recorded_by_role: 'coach', release_recorded_by_account_id: 'b', release_recorded_by_role: 'organization_admin',
      lbc_recorded_by_account_id: 'c', voided_by_account_id: 'd', voided_by_role: 'organization_admin', void_reason: 'wrong member',
      release_signed_on: '2026-10-31', note: 'cleared', set_by_account_id: 'e', supervising_coach_account_id: 'f',
    };
    expect(withoutRestrictionAccountIds(row)).toEqual({
      restriction_id: 'r1', recorded_by_role: 'coach', release_recorded_by_role: 'organization_admin', voided_by_role: 'organization_admin', void_reason: 'wrong member',
      release_signed_on: '2026-10-31', note: 'cleared', set_by_account_id: 'e', supervising_coach_account_id: 'f',
    });
  });

  it('does not change the row it was given, and leaves a row with none of those keys as it was', () => {
    const row = { recorded_by_account_id: 'a', n: 1 };
    withoutRestrictionAccountIds(row);
    expect(row).toEqual({ recorded_by_account_id: 'a', n: 1 });
    expect(withoutRestrictionAccountIds({ a: 1 })).toEqual({ a: 1 });
  });
});
