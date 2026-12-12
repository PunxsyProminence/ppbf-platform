/**
 * @jest-environment node
 */
import { restrictionStateOn } from './MedicalRestrictionsPanel';
import { restrictionState as serverRestrictionState } from '@/src/server/pilot/medicalRestrictions';

/*
 * RESTRICT-1 (4D-F6). The staff panel works each row's state out again on the
 * gym day it is showing, with its own copy of the server's restrictionState
 * (a client screen does not import the server module). The two must agree on
 * every arrangement of start, end, release and void around the day.
 */

const BASE = {
  restriction_id: '0b6b6c4e-6f43-4b8e-9b51-3c2f6d1e9a10',
  athlete_id: 'ath-1',
  source: 'training_knockout_or_concussion',
  loss_of_consciousness: 'unknown',
  note: '',
  lbc_informed_on: null,
  linked_incident_id: null,
  void_reason: null,
  state: 'in_force' as const,
};

test('the panel copy of the state rule agrees with the server on every case around the day', () => {
  const today = '2026-10-15';
  const days = ['2026-10-14', '2026-10-15', '2026-10-16'];
  let checked = 0;
  for (const start of days) {
    for (const end of days) {
      if (end < start) continue;
      for (const release of [null, ...days]) {
        for (const voided of [null, '2026-10-02T00:00:00Z']) {
          const row = { ...BASE, start_date: start, minimum_end_date: end, release_signed_on: release, voided_at: voided };
          expect({ row, state: restrictionStateOn(row, today) }).toEqual({ row, state: serverRestrictionState(row, today) });
          checked += 1;
        }
      }
    }
  }
  expect(checked).toBe(48);
});
