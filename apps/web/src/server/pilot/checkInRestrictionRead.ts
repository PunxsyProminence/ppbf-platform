import {
  familyMedicalRestrictionsFor,
  gymDayOf,
  MEDICAL_RESTRICTION_WRITER_ROLES,
} from '@/src/server/pilot/medicalRestrictions';

// Moved here word for word from app/api/pilot/scheduler/route.ts (lane LIVESESS-1 PR b, 18B-F1, what
// remains; OVERWATCH GO on #2709) so the live session's "Who is here" (runs/[runId]/athletes) reads a
// restriction with the same read, for the same roles, as the Schedule check-in. Nothing in it changed.

/* A USA BOXING MEDICAL RESTRICTION AT CHECK-IN (RESTRICT-1, 18B-F1; Overwatch
   GO on #2691). The same rule as the hold (OD-2026-10-06-024 ruling 1, "Warn
   only, both places"): a restriction stops no check-in -- the sparring gate
   stays where it is -- but the staff member marking the athlete is told. Only
   the roles that may read the staff record (MEDICAL_RESTRICTION_WRITER_ROLES:
   coach, organization_admin, admin); an athlete or guardian checking in gets no
   key at all. Only the OW25-06 A fields; beyond a coach's reach only that one
   is on file (holdWarningWithinReach's rule). Read after the mark is stored,
   in one query for any number of athletes, and given RESTRICTION_READ_MS: a
   read that throws or hangs becomes 'unreadable' and never fails or holds up
   the stored mark. */
const RESTRICTION_READ_MS = 2000;

export type CheckInRestrictionNote =
  | { on_file: true; minimum_end_date: string; release_needed: boolean }
  | { on_file: true; details_withheld: true };

export async function readCheckInRestrictions(
  role: string,
  organizationId: string,
  athleteIds: readonly string[],
  beyondReach: ReadonlySet<string>,
): Promise<Map<string, CheckInRestrictionNote> | 'unreadable' | null> {
  if (!(MEDICAL_RESTRICTION_WRITER_ROLES as readonly string[]).includes(role)) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const found = await Promise.race([
      familyMedicalRestrictionsFor(organizationId, athleteIds, gymDayOf(new Date())),
      new Promise<'timed_out'>((resolve) => {
        timer = setTimeout(() => resolve('timed_out'), RESTRICTION_READ_MS);
      }),
    ]);
    if (found === 'timed_out') throw new Error('restriction read timed out');
    const notes = new Map<string, CheckInRestrictionNote>();
    for (const [athleteId, row] of found) {
      notes.set(athleteId, beyondReach.has(athleteId)
        ? { on_file: true, details_withheld: true }
        : { on_file: true, minimum_end_date: row.minimum_end_date, release_needed: row.release_needed });
    }
    return notes;
  } catch (error) {
    // Logged without the athlete or the error text: a restriction names one child.
    console.error({
      event: 'check-in-restriction-read-failed',
      errorClass: error instanceof Error ? error.name : typeof error,
    });
    return 'unreadable';
  } finally {
    if (timer) clearTimeout(timer);
  }
}
