import { sql } from './offlineCopy';

/* The one file in this folder that reads the check-in table and the pain report table. Two guard tests pin it by
   name (nutriRecoveryCheckInGuard.test.ts, painReportReviewReaders.test.ts). It reads the offline copy's made-up
   people, after a job saved on the screens, and names every column it takes. It never ships. */

export interface SavedCheckIn {
  readonly day: string;
  readonly energy: number | null;
  readonly soreness: number | null;
  readonly mood: number | null;
  readonly stress: number | null;
  readonly sleep: number | null;
}

/** The answers on the athlete's saved check-ins. */
export const savedCheckIns = (athleteId: string) => sql<SavedCheckIn & Record<string, unknown>>(
  `select to_char(checked_in_on, 'YYYY-MM-DD') as day, energy, soreness, mood, stress, sleep_hours::float as sleep
     from pilot.athlete_check_ins where athlete_id = $1`, [athleteId],
);

/** The athlete's own words on each saved check-in. */
export async function savedCheckInWords(athleteId: string): Promise<(string | null)[]> {
  const rows = await sql<{ note: string | null }>('select note from pilot.athlete_check_ins where athlete_id = $1', [athleteId]);
  return rows.map((row) => row.note);
}

/** The athlete's own words on each saved pain report: one entry per report, null when they wrote none. */
export async function savedPainReportWords(athleteId: string): Promise<(string | null)[]> {
  const rows = await sql<{ words: string | null }>('select athlete_note as words from pilot.shadow_near_misses where athlete_id = $1', [athleteId]);
  return rows.map((row) => row.words);
}
