/**
 * HOW WORN THE GYM IS TODAY, for the layout of every page: a share of the way, 0 to 1, and nothing else. It comes from the
 * operating gym's program phases (src/shared/gymWear.ts), and it is a number that anybody may see: no name, no date.
 *
 * NO PAGE EVER WAITS FOR IT. The dates last read are answered at once and read again behind the page after a minute; the
 * first page after a start is drawn clean. If they cannot be read, the last ones stand, or the gym is clean: wear is never
 * worth holding or breaking a page over.
 */
import { gymDayIso } from '@/src/lib/gymTime';
import { type WearingPhase, wearPhase, wearShare } from '@/src/shared/gymWear';

import { OPERATING_ORGANIZATION_ID } from './organizationProfileStore';
import { listPhases } from './programPhases';

const FRESH_MS = 60_000;

let held: readonly WearingPhase[] = [];
let askedAt = Number.NEGATIVE_INFINITY;
let reading = false;

/** Test seam: forget what was read. */
export function clearGymWear(): void {
  held = [];
  askedAt = Number.NEGATIVE_INFINITY;
  reading = false;
}

export function gymWearToday(options: { now?: () => number; databaseConfigured?: boolean } = {}): number {
  const now = (options.now ?? Date.now)();
  // With no database (a fresh checkout, the browser tests' server) there is nothing to ask, as in organizationProfileStore.
  const databaseConfigured = options.databaseConfigured ?? Boolean(process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim());
  if (databaseConfigured && !reading && now - askedAt >= FRESH_MS) {
    askedAt = now;
    reading = true;
    listPhases(OPERATING_ORGANIZATION_ID)
      .then((phases) => { held = phases; }, () => undefined)
      .finally(() => { reading = false; });
  }
  const today = gymDayIso(new Date(now)) as string;
  return wearShare(wearPhase(held, today), today);
}
