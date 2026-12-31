/**
 * HOW WORN THE GYM IS TODAY, for the layout of every page: a share of the way, 0 to 1, and nothing else. It comes from the
 * operating gym's program phases (src/shared/gymWear.ts), and it is a number that anybody may see: no name, no date.
 *
 * NO PAGE WAITS FOR IT, but the first after a start, which waits for the gym's profile from the same database anyway
 * (organizationProfileStore.ts). After that the dates last read are answered at once, and read again behind the page after
 * a minute. If they cannot be read, the last ones stand, or the gym is clean: wear is never worth breaking a page over.
 */
import { gymDayIso } from '@/src/lib/gymTime';
import { type WearingPhase, wearPhase, wearShare } from '@/src/shared/gymWear';

import { OPERATING_ORGANIZATION_ID } from './organizationProfileStore';
import { listPhases } from './programPhases';

const FRESH_MS = 60_000;
/** The longest anybody waits for a read, as long as for the gym's profile. The read itself goes on. */
const WAIT_MS = 2_500;

interface Known { held: readonly WearingPhase[]; askedAt: number; reading?: Promise<void>; next?: Promise<void>; first?: Promise<void> }
const unread = (): Known => ({ held: [], askedAt: Number.NEGATIVE_INFINITY });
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

/** One read. It never rejects: what was read last stands. */
function read(now: number): Promise<void> {
  const it = known();
  it.askedAt = now;
  it.reading = listPhases(OPERATING_ORGANIZATION_ID)
    .then((phases) => { it.held = phases; }, () => undefined)
    .finally(() => { it.reading = undefined; });
  return it.reading;
}
/** The one that is running may have begun before the save, so one more follows it: one, however many saves there were. */
function readAgain(now: () => number): Promise<void> {
  const it = known();
  if (!it.reading) return read(now());
  it.next ??= it.reading.then(() => { it.next = undefined; return it.reading ?? read(now()); });
  return it.next;
}

function notForLong(reading: Promise<void>): Promise<void> {
  let bell: ReturnType<typeof setTimeout>;
  return Promise.race([reading, new Promise<void>((done) => { bell = setTimeout(done, WAIT_MS); })]).finally(() => clearTimeout(bell));
}

export async function gymWearToday(asked: Asked = {}): Promise<number> {
  const it = known();
  const now = (asked.now ?? Date.now)();
  if (configured(asked) && !it.reading && now - it.askedAt >= FRESH_MS) {
    const reading = read(now);
    it.first ??= notForLong(reading);
  }
  await it.first;
  const today = gymDayIso(new Date(now)) as string;
  return wearShare(wearPhase(it.held, today), today);
}

/** The operating gym's phases were changed: the next page is drawn by what they are now. */
export async function gymDatesChanged(asked: Asked = {}): Promise<void> {
  if (configured(asked)) await notForLong(readAgain(asked.now ?? Date.now));
}
