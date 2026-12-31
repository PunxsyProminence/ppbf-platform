/**
 * HOW WORN THE GYM IS TODAY, for the layout of every page: a share of the way, 0 to 1, and nothing else. It comes from the
 * operating gym's program phases (src/shared/gymWear.ts), and it is a number that anybody may see: no name, no date.
 *
 * NO PAGE EVER WAITS FOR IT. The dates last read are answered at once and read again behind the page after a minute; the
 * first page after a start is drawn clean. If they cannot be read, the last ones stand, or the gym is clean: wear is never
 * worth holding or breaking a page over. Only the office waits, when it has just saved a date.
 */
import { gymDayIso } from '@/src/lib/gymTime';
import { type WearingPhase, wearPhase, wearShare } from '@/src/shared/gymWear';

import { OPERATING_ORGANIZATION_ID } from './organizationProfileStore';
import { listPhases } from './programPhases';

const FRESH_MS = 60_000;

interface Known { held: readonly WearingPhase[]; askedAt: number; reading: boolean; reads: number }
const unread = (): Known => ({ held: [], askedAt: Number.NEGATIVE_INFINITY, reading: false, reads: 0 });
/**
 * One for the whole server, not one for each copy of this module: the pages and the API routes are given copies of their
 * own, and a date saved through a route has to reach the pages (as in shadowJobWorker.ts).
 */
const KEY = Symbol.for('ppbf.gymWear');
const holder = globalThis as { [KEY]?: Known };
const known = (): Known => (holder[KEY] ??= unread());

/** Test seam: forget what was read. */
export function clearGymWear(): void {
  holder[KEY] = unread();
}

interface Asked { now?: () => number; databaseConfigured?: boolean }
// With no database (a fresh checkout, the browser tests' server) there is nothing to ask, as in organizationProfileStore.
const configured = (asked: Asked) => asked.databaseConfigured ?? Boolean(process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim());

/** Never rejects. Of two at once the one begun last counts: the other may have read what was there before a save. */
function read(now: number): Promise<void> {
  const it = known();
  const mine = ++it.reads;
  it.askedAt = now;
  it.reading = true;
  return listPhases(OPERATING_ORGANIZATION_ID)
    .then((phases) => { if (mine === it.reads) it.held = phases; }, () => undefined)
    .finally(() => { if (mine === it.reads) it.reading = false; });
}

export function gymWearToday(asked: Asked = {}): number {
  const it = known();
  const now = (asked.now ?? Date.now)();
  if (configured(asked) && !it.reading && now - it.askedAt >= FRESH_MS) void read(now);
  const today = gymDayIso(new Date(now)) as string;
  return wearShare(wearPhase(it.held, today), today);
}

/** The operating gym's phases were changed: the next page is drawn by what they are now. */
export async function gymDatesChanged(asked: Asked = {}): Promise<void> {
  if (configured(asked)) await read((asked.now ?? Date.now)());
}
