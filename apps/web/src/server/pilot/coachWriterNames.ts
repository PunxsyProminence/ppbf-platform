import { coachDisplayNameFor } from '@/src/shared/coachDisplayName';

import { getCoachDisplayName } from './achievements';

/**
 * The writer's display name on the four COACH readers of an athlete's food and supplement rows (NUTRI-2 N2-11a, the "Corrected by <name> on <date>" of docs/current/NUTRI2_PLAN.md 2.7; App Overwatch 2026-12-19).
 *
 * Only rows a staff member wrote (written_by 'staff') get a name; a row the athlete wrote gets null (the screen says "Written by the athlete"). The name is read exactly as the targets and dose-range routes read
 * set_by_name: getCoachDisplayName(organizationId, accountId), tenancy-scoped, one lookup per distinct account. A row whose writer account cannot be found reads whatever coachDisplayNameFor(undefined, undefined)
 * returns for nobody (coachDisplayName.ts: "Your coach"), never any part of an email. The writer's ACCOUNT ID is never in the response: the caller passes the ids in a map and this returns rows without them.
 * Athlete routes never call this.
 */
export async function withWriterNames<T extends { written_by: 'athlete' | 'staff' }>(
  organizationId: string,
  rows: readonly T[],
  idOf: (row: T) => string,
  writerIds: ReadonlyMap<string, string | null>,
  nameOf: (organizationId: string, accountId: string) => Promise<string> = getCoachDisplayName,
): Promise<Array<T & { written_by_name: string | null }>> {
  const names = new Map<string, string>();
  const out: Array<T & { written_by_name: string | null }> = [];
  for (const row of rows) {
    if (row.written_by !== 'staff') {
      out.push({ ...row, written_by_name: null });
      continue;
    }
    const accountId = writerIds.get(idOf(row)) ?? null;
    if (accountId === null) {
      out.push({ ...row, written_by_name: coachDisplayNameFor(undefined, undefined) });
      continue;
    }
    let name = names.get(accountId);
    if (name === undefined) {
      name = await nameOf(organizationId, accountId);
      names.set(accountId, name);
    }
    out.push({ ...row, written_by_name: name });
  }
  return out;
}
