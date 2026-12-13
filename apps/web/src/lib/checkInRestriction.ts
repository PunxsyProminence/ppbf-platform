import { formatCalendarDay } from '@/lib/calendarDay';

// Moved here word for word from app/schedule/page.tsx (lane LIVESESS-1 PR b, 18B-F1, what remains;
// OVERWATCH GO on #2709) so the live session's "Who is here" (SessionRunPresence) says a restriction
// in the Schedule check-in's own words. Nothing in it changed.

/* A USA BOXING MEDICAL RESTRICTION AT CHECK-IN (RESTRICT-1, 18B-F1). The
   scheduler route sends `restriction_note` to staff only: the three fields
   (OW25-06 A), on file with the details withheld for an athlete beyond a
   coach's reach, or 'unreadable'. Absent is "none in force". Anything present
   this screen cannot read is not "none" either: it is drawn as not read. */
export type CheckInRestriction =
  | { kind: 'in_force'; minimum_end_date: string; release_needed: boolean }
  | { kind: 'withheld' }
  | { kind: 'unreadable' };

export function checkInRestrictionFrom(value: unknown): CheckInRestriction | null {
  if (value === undefined || value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { kind: 'unreadable' };
  const note = value as Record<string, unknown>;
  if (note.on_file !== true) return { kind: 'unreadable' };
  if (note.details_withheld === true) return { kind: 'withheld' };
  if (typeof note.minimum_end_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(note.minimum_end_date)
    || typeof note.release_needed !== 'boolean') {
    return { kind: 'unreadable' };
  }
  return { kind: 'in_force', minimum_end_date: note.minimum_end_date, release_needed: note.release_needed };
}

/** The restriction's line, in the words the member's own notice uses for the sparring part. */
export function checkInRestrictionWords(note: Extract<CheckInRestriction, { kind: 'in_force' }>): string {
  const day = formatCalendarDay(note.minimum_end_date);
  return note.release_needed
    ? `No sparring until ${day} has passed and a physician’s release is on file. The check-in was NOT blocked.`
    : `No sparring until ${day} has passed. The check-in was NOT blocked.`;
}
