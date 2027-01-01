'use client';

import React, { useCallback, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';
import type { HoldReadOutcome } from './TrainingHoldBanner';
import { useRereadOnReturn } from './useRereadOnReturn';

/**
 * What a member and their parent see of a USA Boxing medical restriction
 * (lane P22c; Jason's card OW25-06 "A: On file, end date, release needed
 * (Recommended)"): that one is on file, its minimum end date, and whether a
 * physician's release is still needed. Nothing else reaches the browser --
 * the routes send exactly those three fields (familyMedicalRestriction in
 * src/server/pilot/medicalRestrictions.ts).
 *
 * Shown while the restriction is in force, with the Restricted mark: the
 * restricted rung, ▲ and the word, never the medical-stop (locked) mark
 * (OD-2026-11-17-009 ruling 5, Jason's card OW25-38 A). Lifted, voided, not
 * yet started or none: the routes send null and this renders nothing -- no
 * "cleared" line.
 *
 * A READ THAT FAILS IS NOT "NONE" (OD-2026-11-17-009 ruling 3, Jason's card
 * OW25-35 A, the owner's direction RULES s1 allows). It shows one neutral line,
 * the card's words with a closing period (Overwatch, DFX step 1, Q1): no
 * warning colour, no glyph, nothing blocked. The save gate refuses sparring
 * on the server whatever this shows. A value that is not null and not the
 * three fields is treated as not read, the same line.
 */

export interface FamilyMedicalRestriction {
  on_file: true;
  minimum_end_date: string;
  release_needed: boolean;
}

/** The three fields and nothing malformed; anything else is treated as not read. */
export function isFamilyMedicalRestriction(value: unknown): value is FamilyMedicalRestriction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return row.on_file === true
    && typeof row.minimum_end_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.minimum_end_date)
    && typeof row.release_needed === 'boolean';
}

/** OD-2026-11-17-009 ruling 3 (OW25-35 A), word for word, plus the closing period Overwatch approved. */
export const MEDICAL_RESTRICTION_UNREAD_LINE = 'Medical restriction: could not be checked just now; your coach can see it.';

/** The glyph of the restricted rung (as the Clearance Board's "restricted"); never ✕, the medical-stop mark. */
export const RESTRICTED_GLYPH = '▲';

/** The Restricted mark (OD-2026-11-17-009 ruling 5, OW25-38 A): glyph and word, on the restricted rung. */
export function RestrictedMark() {
  return (
    <span className="badge badge--restricted" data-testid="restricted-mark">
      <i aria-hidden="true">{RESTRICTED_GLYPH}</i>Restricted
    </span>
  );
}

/** What one read of the family view comes to: in force, none in force, or not read. */
export type FamilyRestrictionRead =
  | { readonly kind: 'in_force'; readonly restriction: FamilyMedicalRestriction }
  | { readonly kind: 'none' }
  | { readonly kind: 'unread' };

/**
 * null is the server's "none in force". Anything else that is not the three
 * fields -- a failed read, a missing field, a malformed value -- was not read,
 * and must never look like none.
 */
export function familyRestrictionRead(value: unknown, readFailed: boolean): FamilyRestrictionRead {
  if (readFailed) return { kind: 'unread' };
  if (value === null) return { kind: 'none' };
  if (isFamilyMedicalRestriction(value)) return { kind: 'in_force', restriction: value };
  return { kind: 'unread' };
}

/** A calendar day as words, through the gym's date helper (a date-only value is never shifted by the viewer's zone). */
function dayInWords(isoDay: string): string {
  return formatGymDay(isoDay) ?? isoDay;
}

/**
 * `belowSparring` false drops "Training below sparring is fine." (RESTRICT-1,
 * 20G-F4): on the athlete's own screen a training hold, or a hold that could
 * not be read, speaks for training below sparring, and the two must not
 * disagree. The sparring line stays. Every hold scope drops it, a contact-only
 * one included: that hold pauses contact below sparring too, and the hold's own
 * words say what is still open (Overwatch may narrow this).
 */
export function medicalRestrictionSentence(restriction: FamilyMedicalRestriction, belowSparring = true): string {
  const until = restriction.release_needed
    ? `${dayInWords(restriction.minimum_end_date)} has passed and a physician’s release is on file`
    : `${dayInWords(restriction.minimum_end_date)} has passed`;
  return belowSparring
    ? `No sparring until ${until}. Training below sparring is fine.`
    : `No sparring until ${until}.`;
}

/** The statement itself, for a page that already holds the value (the guardian's Safety page). */
export function MedicalRestrictionStatement({ restriction, belowSparring = true }: { readonly restriction: unknown; readonly belowSparring?: boolean }) {
  if (!isFamilyMedicalRestriction(restriction)) return null;
  return (
    <section data-testid="medical-restriction-notice" data-kept="" className="space-y-[var(--s2)]">
      <div className="flex flex-wrap items-center gap-[var(--s2)]">
        <RestrictedMark />
        <h2 className="t-command" style={{ fontSize: 'var(--t-md)' }}>USA Boxing medical restriction on file</h2>
      </div>
      <p className="t-body">{medicalRestrictionSentence(restriction, belowSparring)}</p>
    </section>
  );
}

/** The neutral line for a read that failed: plain body text, no colour, no glyph, no block. */
export function MedicalRestrictionUnread() {
  return <p className="t-body" role="status" data-testid="medical-restriction-unread" data-kept="">{MEDICAL_RESTRICTION_UNREAD_LINE}</p>;
}

/** One read's view: the statement, the neutral line, or nothing for none in force. */
export function MedicalRestrictionFromRead({ read, belowSparring = true }: { readonly read: FamilyRestrictionRead; readonly belowSparring?: boolean }) {
  if (read.kind === 'in_force') return <MedicalRestrictionStatement restriction={read.restriction} belowSparring={belowSparring} />;
  if (read.kind === 'unread') return <MedicalRestrictionUnread />;
  return null;
}

/**
 * The athlete's own hold, read through the route the hold banner reads
 * (/api/pilot/training-holds, self only), for a page that has no banner
 * beside the notice. 'none' only for the route's `{ ok: true, hold: null }`;
 * anything else that is not a hold's answer is 'unavailable'.
 */
async function readOwnHold(signal: AbortSignal): Promise<HoldReadOutcome> {
  try {
    const response = await fetch(`${apiBase()}/api/pilot/training-holds`, { credentials: 'include', signal });
    if (!response.ok) return 'unavailable';
    const payload = (await response.json()) as { ok?: unknown; hold?: unknown } | null;
    if (!payload || payload.ok !== true || !('hold' in payload)) return 'unavailable';
    return payload.hold === null ? 'none' : 'held';
  } catch {
    return 'unavailable';
  }
}

/**
 * The member's own notice: reads /api/pilot/athlete/medical-restriction (self only).
 * "Training below sparring is fine." is said only when the athlete's own hold
 * read found no hold (RESTRICT-1, 20G-F4): any hold, or a hold nobody could
 * read, speaks for training below sparring instead. `hold` is that read when
 * the page already shows the hold banner beside the notice (TrainingHoldBanner's
 * onRead); without it the notice reads the hold itself.
 */
export default function MedicalRestrictionNotice({ hold }: { readonly hold?: HoldReadOutcome } = {}) {
  // null while reading: nothing is shown until the read has an answer.
  const [read, setRead] = useState<FamilyRestrictionRead | null>(null);
  const [ownHold, setOwnHold] = useState<HoldReadOutcome>('loading');
  const readsHold = hold === undefined;

  // Read on mount and again when the screen comes back into view, so a
  // restriction placed, changed or ended reaches an open notice (REREAD-1).
  const readAgain = useCallback(async (signal: AbortSignal) => {
    if (readsHold) {
      void readOwnHold(signal).then((outcome) => {
        if (!signal.aborted) setOwnHold(outcome);
      });
    }
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/medical-restriction`, {
        credentials: 'include',
        signal,
      });
      if (signal.aborted) return;
      // Not this member's own view: signed out (401), not an athlete (403),
      // or no live record (404). The mounts are athlete-only, so these are
      // edge cases; there is no member's restriction to report. As on the first
      // read, these leave the screen as it is: an expired session on return is
      // not a statement that no restriction is in force.
      if (response.status === 401 || response.status === 403 || response.status === 404) return;
      if (!response.ok) {
        setRead({ kind: 'unread' });
        return;
      }
      const payload = (await response.json()) as { ok?: unknown; medical_restriction?: unknown } | null;
      if (signal.aborted) return;
      const answered = payload?.ok === true && Object.prototype.hasOwnProperty.call(payload, 'medical_restriction');
      setRead(familyRestrictionRead(answered ? payload.medical_restriction : undefined, !answered));
    } catch {
      // Unmounted or superseded: nothing to update. Unreachable, or not JSON: not read.
      if (!signal.aborted) setRead({ kind: 'unread' });
    }
  }, [readsHold]);
  useRereadOnReturn(readAgain);

  return read ? <MedicalRestrictionFromRead read={read} belowSparring={(hold ?? ownHold) === 'none'} /> : null;
}
