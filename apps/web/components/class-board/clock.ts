/** "6:25" from seconds. Negative or non-finite input is not a time: null. */
export function mmss(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Needle angle for a dial: -90deg is empty, +90deg is full. Null when there is no reading. */
export function dialAngle(value: number | null, of: number | null): number | null {
  if (value == null || of == null || !Number.isFinite(value) || !Number.isFinite(of) || of <= 0) return null;
  return -90 + 180 * Math.min(1, Math.max(0, value / of));
}

/** The last ten seconds of a countdown: the red ring. */
export const LAST_SECONDS = 10;

/** A countdown read a moment before its length was saved may be a few seconds over it: shown as the full length. More than this is not a time. */
export const SLACK_SECONDS = 5;
