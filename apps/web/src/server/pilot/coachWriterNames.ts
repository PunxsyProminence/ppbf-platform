import { getCoachDisplayNameOrNull } from './achievements';

/**
 * The writer's display name on the four COACH readers of an athlete's food and supplement rows (NUTRI-2 N2-11a, the "Corrected by <name> on <date>" of docs/current/NUTRI2_PLAN.md 2.7; App Overwatch 2026-12-19).
 *
 * Only rows a staff member wrote (written_by 'staff') can get a name; a row the athlete wrote gets null (the screen says "Written by the athlete"). The name is the one the targets and dose-range routes print
 * (getCoachDisplayName's: "Coach Jordan", tenancy-scoped, ONE member read per distinct account through getCoachDisplayNameOrNull). A writer who CANNOT BE NAMED (no typed name and no usable login, or an account
 * that cannot be found) is null, never the floor phrase "Your coach", which on a coach's own screen reads as the viewer; the screens say "a coach" for null. Never any part of an email. The writer's ACCOUNT ID is
 * never in the response: the caller passes the ids in a map and this returns rows without them. Athlete routes never call this.
 */
export async function withWriterNames<T extends { written_by: 'athlete' | 'staff' }>(
  organizationId: string,
  rows: readonly T[],
  idOf: (row: T) => string,
  writerIds: ReadonlyMap<string, string | null>,
  nameOf: (organizationId: string, accountId: string) => Promise<string | null> = getCoachDisplayNameOrNull,
): Promise<Array<T & { written_by_name: string | null }>> {
  const names = new Map<string, string | null>();
  const out: Array<T & { written_by_name: string | null }> = [];
  for (const row of rows) {
    if (row.written_by !== 'staff') {
      out.push({ ...row, written_by_name: null });
      continue;
    }
    const accountId = writerIds.get(idOf(row)) ?? null;
    if (accountId === null) {
      out.push({ ...row, written_by_name: null });
      continue;
    }
    if (!names.has(accountId)) names.set(accountId, await nameOf(organizationId, accountId));
    out.push({ ...row, written_by_name: names.get(accountId) ?? null });
  }
  return out;
}
