// physicalReading (Backbone P12; lane BB-2, PR BB2-10b): one reading per form
// kind, derived and never stored. No record reads "none" (no physical on
// file), never "not cleared"; a commission physical is never a clearance.

import { CLEARED_OUTCOMES, type PhysicalReadingRow, physicalReading } from './athletePhysicals';

const plusYears = (day: string, years: number) => `${Number(day.slice(0, 4)) + years}${day.slice(4)}`;

let next = 0;
function row(fields: Partial<PhysicalReadingRow> & Pick<PhysicalReadingRow, 'form_kind' | 'exam_date'>): PhysicalReadingRow {
  next += 1;
  return {
    physical_id: `p-${String(next).padStart(4, '0')}`,
    outcome: null,
    rescinded_on: null,
    recorded_at: `2026-01-01T00:00:00.${String(next).padStart(6, '0')}Z`,
    voided_at: null,
    expires_on: plusYears(fields.exam_date, 1),
    eye_exam_on: null,
    eye_exam_expires_on: fields.eye_exam_on ? plusYears(fields.eye_exam_on, 5) : null,
    ekg_result: null,
    ekg_on: null,
    ...fields,
  };
}
const athlete = (exam_date: string, outcome: PhysicalReadingRow['outcome'], fields: Partial<PhysicalReadingRow> = {}) =>
  row({ form_kind: 'usab_athlete', exam_date, outcome, ...fields });
const masters = (exam_date: string, outcome: PhysicalReadingRow['outcome'], fields: Partial<PhysicalReadingRow> = {}) =>
  row({ form_kind: 'usab_masters', exam_date, outcome, ...fields });
const TODAY = '2026-06-15';

test('no record: every kind reads none and not current, never not cleared', () => {
  const reading = physicalReading([], TODAY);
  expect(reading.usab_athlete).toEqual({
    status: 'none', current: false, physical_id: null, exam_date: null, outcome: null, expires_on: null, rescinded_on: null,
  });
  expect(reading.usab_masters).toEqual({
    status: 'none', current: false, physical_id: null, exam_date: null, outcome: null, expires_on: null, rescinded_on: null,
    eye_exam_on: null, eye_exam_expires_on: null, eye_exam_current: false, ekg_result: null, ekg_on: null,
  });
  expect(reading.commission_annual).toEqual({ status: 'none', current: false, physical_id: null, exam_date: null, expires_on: null });
});

test('each cleared outcome, current and not rescinded, reads cleared; the not-cleared outcomes as printed; both current', () => {
  expect(CLEARED_OUTCOMES).toEqual(['cleared_without_restriction', 'cleared_with_recommendation', 'fit_to_box']);
  for (const outcome of ['cleared_without_restriction', 'cleared_with_recommendation'] as const) {
    expect(physicalReading([athlete('2026-01-10', outcome)], TODAY).usab_athlete)
      .toMatchObject({ status: 'cleared', current: true, exam_date: '2026-01-10', outcome, expires_on: '2027-01-10' });
  }
  for (const outcome of ['not_cleared', 'not_cleared_until_evaluation'] as const) {
    expect(physicalReading([athlete('2026-01-10', outcome)], TODAY).usab_athlete)
      .toMatchObject({ status: 'not_cleared', current: true, outcome });
  }
  expect(physicalReading([masters('2026-01-10', 'fit_to_box')], TODAY).usab_masters).toMatchObject({ status: 'cleared', current: true });
  expect(physicalReading([masters('2026-01-10', 'not_fit_to_box')], TODAY).usab_masters).toMatchObject({ status: 'not_cleared', current: true });
  // One kind never speaks for another.
  expect(physicalReading([masters('2026-01-10', 'fit_to_box')], TODAY).usab_athlete).toMatchObject({ status: 'none', current: false });
});

test('expires_on is the first day not current: the day before is current, that day and after are expired, on every kind', () => {
  const rows = [athlete('2025-06-15', 'cleared_without_restriction'), masters('2025-06-15', 'not_fit_to_box'),
    row({ form_kind: 'commission_annual', exam_date: '2025-06-15' })];
  const before = physicalReading(rows, '2026-06-14');
  expect(before.usab_athlete).toMatchObject({ status: 'cleared', current: true });
  expect(before.usab_masters).toMatchObject({ status: 'not_cleared', current: true });
  expect(before.commission_annual).toMatchObject({ status: 'recorded', current: true });
  for (const day of ['2026-06-15', '2027-01-01']) {
    const after = physicalReading(rows, day);
    expect(after.usab_athlete).toMatchObject({ status: 'expired', current: false, exam_date: '2025-06-15', expires_on: '2026-06-15' });
    expect(after.usab_masters).toMatchObject({ status: 'expired', current: false });
    expect(after.commission_annual).toMatchObject({ status: 'expired', current: false, exam_date: '2025-06-15' });
  }
});

test('rescinded: a current cleared outcome a physician rescinded; expired wins over rescinded, which stays in the payload', () => {
  const rescinded = athlete('2026-01-10', 'cleared_with_recommendation', { rescinded_on: '2026-03-01' });
  expect(physicalReading([rescinded], TODAY).usab_athlete)
    .toMatchObject({ status: 'rescinded', current: true, rescinded_on: '2026-03-01' });
  expect(physicalReading([rescinded], '2027-01-10').usab_athlete)
    .toMatchObject({ status: 'expired', current: false, rescinded_on: '2026-03-01' });
  const mastersRescinded = masters('2026-01-10', 'fit_to_box', { rescinded_on: '2026-01-10' });
  expect(physicalReading([mastersRescinded], TODAY).usab_masters).toMatchObject({ status: 'rescinded', current: true });
});

test('the latest live record decides: by exam date, then the time recorded, then the id; the order of the rows does not matter', () => {
  const older = athlete('2026-01-10', 'cleared_without_restriction');
  const newer = athlete('2026-04-01', 'not_cleared_until_evaluation');
  for (const rows of [[older, newer], [newer, older]]) {
    expect(physicalReading(rows, TODAY).usab_athlete).toMatchObject({ status: 'not_cleared', physical_id: newer.physical_id });
  }
  const first = athlete('2026-04-01', 'not_cleared', { recorded_at: '2026-04-01T14:00:00.000001Z' });
  const second = athlete('2026-04-01', 'cleared_without_restriction', { recorded_at: '2026-04-01T14:00:00.000002Z' });
  for (const rows of [[first, second], [second, first]]) {
    expect(physicalReading(rows, TODAY).usab_athlete).toMatchObject({ status: 'cleared', physical_id: second.physical_id });
  }
  // The same exam day and the same recorded time: the greater id decides, whatever the order.
  const stamp = '2026-04-01T14:00:00.000003Z';
  const lowId = athlete('2026-04-01', 'not_cleared', { recorded_at: stamp, physical_id: '00000000-0000-4000-8000-000000000001' });
  const highId = athlete('2026-04-01', 'cleared_without_restriction', { recorded_at: stamp, physical_id: 'ffffffff-0000-4000-8000-000000000001' });
  for (const rows of [[lowId, highId], [highId, lowId]]) {
    expect(physicalReading(rows, TODAY).usab_athlete).toMatchObject({ status: 'cleared', physical_id: highId.physical_id });
  }
  // A newer clearance replaces an older rescinded one.
  const rescinded = athlete('2026-01-10', 'cleared_without_restriction', { rescinded_on: '2026-02-01' });
  expect(physicalReading([rescinded, athlete('2026-03-01', 'cleared_without_restriction')], TODAY).usab_athlete.status).toBe('cleared');
});

test('voided records are ignored: the latest live one decides, and only voided ones read none', () => {
  const live = athlete('2026-01-10', 'not_cleared');
  const voided = athlete('2026-05-01', 'cleared_without_restriction', { voided_at: '2026-05-02T00:00:00.000000Z' });
  expect(physicalReading([live, voided], TODAY).usab_athlete).toMatchObject({ status: 'not_cleared', physical_id: live.physical_id });
  expect(physicalReading([voided], TODAY).usab_athlete).toMatchObject({ status: 'none', current: false });
});

test('the Masters eye exam and EKG come from the live Masters rows with the latest of each, older rows included', () => {
  const withEye = masters('2025-09-01', 'fit_to_box', { eye_exam_on: '2021-06-20' });
  const withEkg = masters('2025-10-01', 'fit_to_box', { ekg_result: 'passed', ekg_on: '2025-09-15' });
  const latest = masters('2026-03-01', 'fit_to_box');
  expect(physicalReading([latest, withEkg, withEye], TODAY).usab_masters).toMatchObject({
    status: 'cleared', physical_id: latest.physical_id, eye_exam_on: '2021-06-20', eye_exam_expires_on: '2026-06-20',
    eye_exam_current: true, ekg_result: 'passed', ekg_on: '2025-09-15',
  });
  // The eye exam's own edge: on its expiry day it is no longer current.
  expect(physicalReading([withEye], '2026-06-20').usab_masters).toMatchObject({ eye_exam_on: '2021-06-20', eye_exam_current: false });
  // The latest of each wins, even from an older exam; a voided row and another kind never count.
  const laterEye = masters('2025-01-01', 'not_fit_to_box', { eye_exam_on: '2024-02-02' });
  const laterEkg = masters('2024-12-01', 'fit_to_box', { ekg_result: 'failed', ekg_on: '2025-11-01' });
  const voided = masters('2026-04-01', 'fit_to_box', { eye_exam_on: '2026-04-01', ekg_result: 'passed', ekg_on: '2026-04-01',
    voided_at: '2026-04-02T00:00:00.000000Z' });
  const otherKind = athlete('2026-04-01', 'cleared_without_restriction', { eye_exam_on: '2026-04-01' });
  expect(physicalReading([withEye, withEkg, laterEye, laterEkg, voided, otherKind, latest], TODAY).usab_masters).toMatchObject({
    physical_id: latest.physical_id, eye_exam_on: '2024-02-02', eye_exam_expires_on: '2029-02-02', ekg_result: 'failed', ekg_on: '2025-11-01',
  });
  // None on file: null and not current.
  expect(physicalReading([latest], TODAY).usab_masters)
    .toMatchObject({ eye_exam_on: null, eye_exam_expires_on: null, eye_exam_current: false, ekg_result: null, ekg_on: null });
});

test('a commission physical is recorded, expired or none, never a clearance, and never counts for a USA Boxing form', () => {
  const commission = row({ form_kind: 'commission_annual', exam_date: '2026-02-01' });
  const reading = physicalReading([commission], TODAY);
  expect(reading.commission_annual).toEqual({
    status: 'recorded', current: true, physical_id: commission.physical_id, exam_date: '2026-02-01', expires_on: '2027-02-01',
  });
  expect(reading.commission_annual).not.toHaveProperty('cleared');
  expect(reading.commission_annual).not.toHaveProperty('outcome');
  expect(reading.usab_athlete).toMatchObject({ status: 'none', current: false });
  expect(reading.usab_masters).toMatchObject({ status: 'none', current: false });
  expect(physicalReading([{ ...commission, voided_at: '2026-02-02T00:00:00.000000Z' }], TODAY).commission_annual.status).toBe('none');
});
