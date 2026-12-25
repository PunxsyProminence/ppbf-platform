/*
 * A start-day change sent and not yet answered, kept in this tab's sessionStorage so a reload can send the
 * same request again (SHADOW U5 design, docs/current/SHADOW_U5_DID_IT_WORK_DESIGN.md section 3; used by
 * components/GapStartDay.tsx). A convenience: losing a record loses only the resume, never correctness.
 *
 * One record per gap, keyed by who made it, the athlete and the gap. Who made it is only ever a SHA-256 tag:
 * the account id can be an email address and is never stored. No names, notes, readings or results.
 */
const PREFIX = 'ppbf.gapStartDay.';

export interface StartDayRecord {
  readonly request_id: string;
  readonly gap_id: string;
  readonly expected_start_day_version: number;
  /** The day sent, or null for a clear. */
  readonly day: string | null;
  readonly sent_at: string;
}

/** The opaque tag for an account, or null where the browser cannot make one (then nothing is kept). */
export async function accountTag(accountId: string): Promise<string | null> {
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`ppbf-gap-start-day:${accountId}`));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

const athletePrefix = (tag: string, athleteId: string) => `${PREFIX}${tag}.${encodeURIComponent(athleteId)}/`;
const keyOf = (tag: string, athleteId: string, gapId: string) => athletePrefix(tag, athleteId) + encodeURIComponent(gapId);

/** Storage can be blocked or full: every use of it falls back to doing without. */
function withStorage<T>(act: (storage: Storage) => T, otherwise: T): T {
  try {
    return act(window.sessionStorage);
  } catch {
    return otherwise;
  }
}

function keys(storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, at) => storage.key(at) ?? '').filter((key) => key.startsWith(PREFIX));
}

export function keepStartDayRecord(tag: string, athleteId: string, record: StartDayRecord): void {
  withStorage((storage) => storage.setItem(keyOf(tag, athleteId, record.gap_id), JSON.stringify(record)), undefined);
}

/** Drops one change's record. A later change to the same gap keeps its own. */
export function dropStartDayRecord(tag: string, athleteId: string, change: StartDayRecord): void {
  const kept = startDayRecordsFor(tag, athleteId).find((record) => record.gap_id === change.gap_id);
  if (kept?.request_id !== change.request_id) return;
  withStorage((storage) => storage.removeItem(keyOf(tag, athleteId, change.gap_id)), undefined);
}

function isRecord(value: unknown): value is StartDayRecord {
  const record = value as StartDayRecord | null;
  return typeof record?.request_id === 'string' && typeof record.gap_id === 'string'
    && Number.isInteger(record.expected_start_day_version) && (record.day === null || typeof record.day === 'string');
}

/** This account's open changes for one athlete. A record that cannot be read is dropped. */
export function startDayRecordsFor(tag: string, athleteId: string): StartDayRecord[] {
  return withStorage((storage) => keys(storage).filter((key) => key.startsWith(athletePrefix(tag, athleteId))).flatMap((key) => {
    try {
      const record: unknown = JSON.parse(storage.getItem(key) ?? 'null');
      if (isRecord(record)) return [record];
    } catch {
      // Dropped below.
    }
    storage.removeItem(key);
    return [];
  }), []);
}

/** Drops every record but the named account's; with no tag, every record (a confirmed sign-out). */
export function dropStartDayRecords(exceptTag?: string): void {
  withStorage((storage) => keys(storage)
    .filter((key) => exceptTag === undefined || !key.startsWith(`${PREFIX}${exceptTag}.`))
    .forEach((key) => storage.removeItem(key)), undefined);
}
