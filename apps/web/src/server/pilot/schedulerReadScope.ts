import { parseInstantAsGymTime } from '@/src/lib/gymTime';

import { ValidationError } from './errors';

/* WHAT ONE SCHEDULE READ COVERS (SCHEDWIN-1). A screen may ask for less than
   the gym's whole history; it never gets more, and who sees what is decided
   afterwards, on what was read (the route's filterStateForActor and its field
   projection), exactly as for a whole read.
   - all: every row of the organization, as before. A request that names no
     limit gets this, so no screen changes by accident.
   - from: classes that end after `fromInstant` (the start of a gym day), so a
     class that began before it and has not ended stays in; every
     registration and attendance mark of those classes, so the seat count is
     the whole one; and every coaching request, as before (Overwatch Q2 = B on
     #2770: an approved request can have no class, and requests are few).
   - class: one class, its registrations, its marks, and the coaching request
     it was booked from. An id that is not this organization's reads as no
     class. */
export type SchedulerReadScope =
  | { kind: 'all' }
  | { kind: 'from'; fromInstant: string }
  | { kind: 'class'; classId: string };

/* The asking, read from the query string. No `from` and no `class_id` is the
   whole read. Anything else that is not exactly one well-formed value is a
   ValidationError (a 400 that says what is wrong), never read as everything. */
export function parseSchedulerReadScope(params: URLSearchParams): SchedulerReadScope {
  const from = params.getAll('from');
  const classIds = params.getAll('class_id');
  if (from.length > 0 && classIds.length > 0) {
    throw new ValidationError('Ask for from or class_id, not both');
  }
  if (from.length > 0) {
    const day = from.length === 1 ? from[0] : '';
    // Years before 1900 are refused: Date.UTC reads a two-digit year as 19xx,
    // so the gym-clock solve gives a wrong instant there (review on #2770).
    const fromInstant = /^(19|[2-9]\d)\d{2}-\d{2}-\d{2}$/.test(day) ? parseInstantAsGymTime(`${day}T00:00:00`) : null;
    if (from.length !== 1 || !fromInstant) {
      throw new ValidationError('from must be one gym day written YYYY-MM-DD');
    }
    return { kind: 'from', fromInstant: fromInstant.toISOString() };
  }
  if (classIds.length > 0) {
    const classId = classIds.length === 1 ? classIds[0].trim() : '';
    if (!classId) {
      throw new ValidationError('class_id must be one class id');
    }
    return { kind: 'class', classId };
  }
  return { kind: 'all' };
}
