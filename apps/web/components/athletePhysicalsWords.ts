import { formatCalendarDay as day } from '@/lib/calendarDay';

// The physicals panel's words and readings (Backbone P12 as SP-5; lane BB-2,
// PR BB2-11), kept apart from React so they are read and tested alone.
// AthletePhysicalsPanel draws them.
//
// THE READING IS THE SERVER'S (physicalReading): "cleared" only from a current
// cleared outcome not rescinded; no record reads "No physical on file", never
// "not cleared"; a commission physical is recorded, expired or none, never
// cleared (Q7 A). Shown, never enforced: nothing here holds any save. Annual =
// 12 months from the exam date; the Masters eye exam lasts 5 years. A history
// row gives its state before "Outcome as printed", so none reads as a clearance.

export type Pairs = ReadonlyArray<readonly [string, string]>;
export type Kind = 'usab_athlete' | 'usab_masters' | 'commission_annual';
// All words PROPOSED (lane BB-2); outcomes as the June 2026 forms print them.
export const KIND_WORDS: Pairs = [
  ['usab_athlete', 'USA Boxing athlete physical'], ['usab_masters', 'USA Boxing Masters physical'],
  ['commission_annual', 'Commission annual physical'],
];
export const OUTCOME_WORDS: Pairs = [
  ['cleared_without_restriction', 'Cleared for all sports without restriction'],
  ['cleared_with_recommendation', 'Cleared, with a recommendation for further evaluation or treatment'],
  ['not_cleared', 'Not cleared'], ['not_cleared_until_evaluation', 'Not cleared until further evaluation'],
  ['fit_to_box', 'Fit to box'], ['not_fit_to_box', 'Not fit to box'],
];
/** Mirrors athletePhysicals.ts (a client cannot import the server module); the test pins them. */
export const SIGNERS_BY_KIND: Readonly<Record<Kind, readonly string[]>> = {
  usab_athlete: ['MD', 'DO', 'NP', 'PA'], usab_masters: ['MD', 'DO'], commission_annual: ['MD', 'DO', 'NP', 'PA'],
};
export const OUTCOMES_BY_KIND: Readonly<Record<Kind, readonly string[]>> = {
  usab_athlete: ['cleared_without_restriction', 'cleared_with_recommendation', 'not_cleared', 'not_cleared_until_evaluation'],
  usab_masters: ['fit_to_box', 'not_fit_to_box'], commission_annual: [],
};
export const CLEARED_OUTCOMES: readonly string[] = ['cleared_without_restriction', 'cleared_with_recommendation', 'fit_to_box'];
export const EKG_WORDS: Pairs = [['passed', 'Passed'], ['failed', 'Failed']];
export const NO_OUTCOME = 'No outcome: a commission physical records its date and signer.';

export interface Physical {
  physical_id: string; form_kind: Kind; exam_date: string; signer_credential: string; outcome: string | null;
  eye_exam_on: string | null; ekg_result: string | null; ekg_on: string | null; note: string; rescinded_on: string | null;
  voided_at: string | null; void_reason: string | null; expires_on: string; eye_exam_expires_on: string | null;
}
interface UsabReading { status: 'none' | 'expired' | 'rescinded' | 'cleared' | 'not_cleared'; exam_date: string | null; outcome: string | null; expires_on: string | null; rescinded_on: string | null }
interface MastersReading extends UsabReading { eye_exam_on: string | null; eye_exam_expires_on: string | null; eye_exam_current: boolean; ekg_result: string | null; ekg_on: string | null }
interface CommissionReading { status: 'recorded' | 'expired' | 'none'; exam_date: string | null; expires_on: string | null }
export interface PhysicalReading { usab_athlete: UsabReading; usab_masters: MastersReading; commission_annual: CommissionReading }

const textOrNull = (row: Record<string, unknown>, keys: string[]) => keys.every((k) => row[k] === null || typeof row[k] === 'string');
/** A row this screen cannot draw whole is counted, never drawn half. */
export function isPhysical(value: unknown): value is Physical {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return ['physical_id', 'exam_date', 'signer_credential', 'note', 'expires_on'].every((k) => typeof row[k] === 'string')
    && KIND_WORDS.some(([kind]) => kind === row.form_kind)
    && textOrNull(row, ['outcome', 'eye_exam_on', 'ekg_result', 'ekg_on', 'rescinded_on', 'voided_at', 'void_reason', 'eye_exam_expires_on']);
}
export function isReading(value: unknown): value is PhysicalReading {
  if (!value || typeof value !== 'object') return false;
  const part = (key: string) => {
    const x = (value as Record<string, unknown>)[key];
    return x && typeof x === 'object' ? x as Record<string, unknown> : {};
  };
  const usab = (x: Record<string, unknown>) => ['none', 'expired', 'rescinded', 'cleared', 'not_cleared'].includes(x.status as string)
    && textOrNull(x, ['exam_date', 'outcome', 'expires_on', 'rescinded_on']);
  const [m, c] = [part('usab_masters'), part('commission_annual')];
  return usab(part('usab_athlete')) && usab(m) && textOrNull(m, ['eye_exam_on', 'eye_exam_expires_on', 'ekg_result', 'ekg_on'])
    && typeof m.eye_exam_current === 'boolean' && ['recorded', 'expired', 'none'].includes(c.status as string)
    && textOrNull(c, ['exam_date', 'expires_on']);
}

export const words = (pairs: Pairs, value: string | null) => pairs.find(([key]) => key === value)?.[1] ?? value ?? 'not recorded';
/** expires_on is the first day no longer current; a physical is current through the day before. */
export function through(expiresOn: string | null): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiresOn ?? '');
  if (!match) return day(expiresOn);
  return day(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) - 1)).toISOString().slice(0, 10));
}

/** A USA Boxing form's reading, in words. None is never "not cleared"; expiry words go only on a clearance. */
export function usabReadingWords(r: UsabReading): string {
  if (r.status === 'none') return 'No physical on file';
  if (r.status === 'expired') return `No current physical: the last one, dated ${day(r.exam_date)}, was current through ${through(r.expires_on)}`;
  if (r.status === 'rescinded') return `Clearance rescinded on ${day(r.rescinded_on)} (physical dated ${day(r.exam_date)})`;
  if (r.status === 'not_cleared') return `${words(OUTCOME_WORDS, r.outcome)} (physical dated ${day(r.exam_date)})`;
  return `${words(OUTCOME_WORDS, r.outcome)} (physical dated ${day(r.exam_date)}; current through ${through(r.expires_on)})`;
}

/** A commission physical: recorded, expired or none, never a clearance (Q7 A). */
export function commissionReadingWords(r: CommissionReading): string {
  if (r.status === 'none') return 'No commission physical on file.';
  if (r.status === 'expired') return `No current commission physical: the last one, dated ${day(r.exam_date)}, was current through ${through(r.expires_on)}.`;
  return `Physical dated ${day(r.exam_date)}, current through ${through(r.expires_on)}. ${NO_OUTCOME}`;
}

/** Each row's state, said before its outcome. The newest live row of a kind replaces the older ones. */
export function rowStates(rows: readonly Physical[], today: string): Map<string, { state: string; current: boolean }> {
  const newest: Partial<Record<Kind, Physical>> = {};
  for (const row of rows) {
    const n = newest[row.form_kind];
    if (!row.voided_at && (!n || row.exam_date > n.exam_date)) newest[row.form_kind] = row;
  }
  return new Map(rows.map((row) => {
    const latest = newest[row.form_kind];
    let state = `Current through ${through(row.expires_on)}`;
    if (row.voided_at) state = `Entered in error${row.void_reason ? `: ${row.void_reason}` : ''}. What was entered is kept below`;
    else if (row.rescinded_on) state = `Rescinded on ${day(row.rescinded_on)}`;
    else if (today >= row.expires_on) state = `Expired: current through ${through(row.expires_on)}`;
    else if (latest && latest !== row) state = `Replaced by the physical dated ${day(latest.exam_date)}`;
    return [row.physical_id, { state, current: state.startsWith('Current through') }];
  }));
}
