import { withoutIncidentAccountIds } from './withoutIncidentAccountIds';

describe('withoutIncidentAccountIds', () => {
  it('removes exactly the six incident account ids and keeps the roles, dates, notes and void reason', () => {
    const row = {
      incident_id: 'i1', recorded_by_account_id: 'a', recorded_by_role: 'coach', voided_by_account_id: 'b', voided_by_role: 'organization_admin', void_reason: 'Wrong member',
      time_loss_recorded_by_account_id: 'c', return_recorded_by_account_id: 'd', follow_up_recorded_by_account_id: 'e', usab_report_recorded_by_account_id: 'f',
      follow_up_note: 'cleared by the doctor', usab_report_filed_on: '2026-12-01', set_by_account_id: 'g', supervising_coach_account_id: 'h',
    };
    expect(withoutIncidentAccountIds(row)).toEqual({
      incident_id: 'i1', recorded_by_role: 'coach', voided_by_role: 'organization_admin', void_reason: 'Wrong member',
      follow_up_note: 'cleared by the doctor', usab_report_filed_on: '2026-12-01', set_by_account_id: 'g', supervising_coach_account_id: 'h',
    });
  });

  it('does not change the row it was given, and leaves a row with none of those keys as it was', () => {
    const row = { recorded_by_account_id: 'a', n: 1 };
    withoutIncidentAccountIds(row);
    expect(row).toEqual({ recorded_by_account_id: 'a', n: 1 });
    expect(withoutIncidentAccountIds({ a: 1 })).toEqual({ a: 1 });
  });
});
