import { formatGymCustom, formatGymDateTime, gymDayIso, parseInstantAsGymTime } from '@/src/lib/gymTime';

/*
 * WHEN A CHOSEN FILE WAS FILMED (ALGO-POSE-SLICE-5, 5-B; docs/current/SHADOW_POSE_LINK_DESIGN.md 3.2, 7.3 step 4).
 * The Film Study capture page takes a day box and a time box for a file chosen there, in gym time, to the minute.
 * Read here, and only here, on the gym's clock and never the device's: the text is built as YYYY-MM-DDTHH:mm, any
 * other shape is refused (parseInstantAsGymTime would read it with `new Date`), and the answer is written back on
 * the gym's clock to catch the two clock changes, without changing gymTime.ts. A time the clocks skip reads back
 * as another; one they repeat reads back the same an hour later. Wording PROPOSED.
 */

export type FilmedAt = { ok: true; instant: string | null } | { ok: false; reason: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
const HOUR_MS = 60 * 60 * 1000;

/** The gym's wall clock at an instant, as YYYY-MM-DDTHH:mm. */
function gymWall(instant: Date): string {
  return `${gymDayIso(instant)}T${formatGymCustom(instant, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`;
}

/** The two boxes, read as an instant in UTC ISO, or none when both are empty. `now` is when the picker opens. */
export function readFilmedAt(day: string, time: string, now: Date): FilmedAt {
  const [d, t] = [day.trim(), time.trim()];
  if (!d && !t) return { ok: true, instant: null };
  if (!d || !t) return { ok: false, reason: 'Fill in both the day and the time it was filmed, or leave both empty.' };
  if (!DAY.test(d) || !TIME.test(t)) return { ok: false, reason: 'The day or the time it was filmed could not be read.' };
  const typed = `${d}T${t}`;
  const instant = parseInstantAsGymTime(typed);
  if (!instant) return { ok: false, reason: 'That day or time does not exist.' };
  if (gymWall(instant) !== typed) {
    return { ok: false, reason: 'That time did not happen on that day: the clocks went forward an hour.' };
  }
  if (gymWall(new Date(instant.getTime() + HOUR_MS)) === typed) {
    return { ok: false, reason: 'That time happened twice on that day, when the clocks went back an hour. Use a time outside that hour.' };
  }
  if (instant.getTime() > now.getTime()) return { ok: false, reason: 'That time is later than now.' };
  return { ok: true, instant: instant.toISOString() };
}

/** One chosen file for one athlete, as the page's retry memory knows it. */
export function fileKey(file: File, athleteId: string): string {
  return JSON.stringify([file.name, file.size, file.lastModified, athleteId]);
}

/*
 * ONE FILE KEEPS THE TIME IT WAS FIRST SENT WITH (R3140-05, S5-01, S5R-01, S5R-08). The same file for the same athlete
 * reuses its upload id, and the server keeps the first stored copy, so a later send under that id carries the time
 * first sent with it, in page memory. A 2xx never forgets it: `already_saved` does not return the stored time, so
 * this is the page's only record of it. A lost answer might have stored it. A 4xx forgets it only while every send
 * under the id was refused. A 409 is no exception: the plan's case for one that settles a lost answer is dropped, as
 * this path sends no take (OVERWATCH 8154658873), so it is kept like any other 4xx. With no upload id this keeps
 * nothing; the retry time below is kept either way.
 */

/*
 * A RETRY KEEPS ITS TIME, ANOTHER FILE DOES NOT (OVERWATCH 8162127853, R3148-C02). The boxes are emptied after every
 * answer, so a time typed for one file never goes with another. After a refusal or a lost answer, the time that send
 * carried is kept for that file alone (its name, size, date and athlete, `fileKey`), with or without an upload id:
 * chosen again with the boxes empty, it goes with that time. A time typed now goes instead, unless the upload id's kept
 * time goes (above).
 */
export function filmedAtMemory() {
  const kept = new Map<string, { at: string | null; perhapsStored: boolean }>();
  const retry = new Map<string, string | null>();
  return {
    /** The boxes' time, or, when they are empty, the one kept for a retry of this same file. */
    typedOrRetry(file: string, typed: string | null): string | null {
      return typed ?? retry.get(file) ?? null;
    },
    /** After a send's answer: a refused or lost one keeps the time it carried, for that file alone. */
    retryAfter(file: string, outcome: 'stored' | 'refused' | 'not_known', sent: string | null) {
      if (outcome === 'stored') retry.delete(file);
      else retry.set(file, sent);
    },
    /** The time to send under this id: the kept one, else the boxes'. */
    timeFor(uploadId: string | null, typed: string | null): string | null {
      if (!uploadId) return typed;
      const entry = kept.get(uploadId);
      if (entry) return entry.at;
      kept.set(uploadId, { at: typed, perhapsStored: false });
      return typed;
    },
    answered(uploadId: string | null, outcome: 'stored' | 'refused' | 'not_known') {
      const entry = uploadId ? kept.get(uploadId) : undefined;
      if (!entry || !uploadId) return;
      if (outcome !== 'refused') entry.perhapsStored = true;
      else if (!entry.perhapsStored) kept.delete(uploadId);
    },
  };
}

/** The line after a send: the time sent, and, when it is not the boxes' time, why. */
export function filmedAtLine(sent: string | null, typed: string | null, alreadySaved: boolean): string {
  const named = sent ? `Filming time sent: ${formatGymDateTime(sent)}, gym time.` : 'No filming time was sent.';
  if (sent === typed) return named;
  const why = typed ? 'The time typed now was not used' : 'No time was typed now';
  return `${named} ${why}: this file keeps the filming time it was first sent with${sent ? '' : ', which was none'}.`
    + (alreadySaved ? ' The stored file was not changed.' : '');
}
