'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { apiBase } from '@/src/lib/apiBase';
import { formatGymDay } from '@/src/lib/gymTime';
import { refusalWords } from '@/src/lib/serverRefusalWords';

// Sparring hard incidents, the staff record (Backbone P20; lane BB-2, PR BB2-7),
// under Recent sparring on Sparring and Limits, for the athlete the page picked.
// The page remounts it (a key) for another athlete.
//
// NEVER HOLDS A SAVE. Nothing here refuses a sparring segment, and an
// incident's notes (USA Boxing report on H2-H4, concussion information on H3)
// are shown with it; they block nothing.
//
// DAYS LOST are the server's reading of two dates, never typed here: returned
// (with the IOC 2020 band), still out, not recorded (never 0) or voided. Both
// sides are listed: the member's own rounds, and a round where they were the
// partner and were hurt (member_side), each saying whose days they are.
//
// It reimplements NO authorization: the route decides standing. This part
// (BB2-7a) reads and shows; recording, follow-up, the report tap and void
// arrive in BB2-7b.

type DaysLost =
  | { status: 'voided' }
  | { status: 'not_recorded' }
  | { status: 'still_out'; first_day_lost: string; days_so_far: number }
  | { status: 'returned'; days: number; ioc_band: string };

interface IncidentNote { key: string; text: string; sources: string[] }

export interface StaffIncident {
  incident_id: string;
  exposure_id: string;
  /** The segment's athlete; null on a partner-side row whose athlete was deleted. */
  athlete_id: string | null;
  segment_number: number;
  incident_type: string;
  involved: string;
  body_area: string | null;
  coach_note: string;
  follow_up_note: string;
  time_loss_from: string | null;
  fully_available_on: string | null;
  usab_report_filed_on: string | null;
  recorded_at: string;
  voided_at: string | null;
  void_reason: string | null;
  member_side: 'athlete' | 'partner';
  days_lost: DaysLost;
  days_lost_count_for_member: boolean;
  notes: IncidentNote[];
}

/** The server's six types, in its order (SparringIncidentsPanel.test.tsx pins them). Copy PROPOSED, lane BB-2. */
export const INCIDENT_TYPE_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['H1_harder_than_agreed', 'Harder than agreed'],
  ['H2_knockdown_or_count', 'Knockdown or count'],
  ['H3_stopped_head_or_suspected_concussion', 'Stopped for a head blow, or suspected concussion'],
  ['H4_first_aid_injury', 'Injury needing first aid'],
  ['H5_etiquette_breach', 'Etiquette breach'],
  ['H6_gear_failure', 'Gear failure'],
];

/** IOC 2020 consensus statement, Table 4, in the migration's order (pinned by the test). */
export const BODY_AREA_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['head', 'Head'], ['neck', 'Neck'], ['shoulder', 'Shoulder'], ['upper_arm', 'Upper arm'], ['elbow', 'Elbow'],
  ['forearm', 'Forearm'], ['wrist', 'Wrist'], ['hand', 'Hand'], ['chest', 'Chest'], ['thoracic_spine', 'Thoracic spine'],
  ['lumbosacral', 'Lumbosacral'], ['abdomen', 'Abdomen'], ['hip_groin', 'Hip/groin'], ['thigh', 'Thigh'], ['knee', 'Knee'],
  ['lower_leg', 'Lower leg'], ['ankle', 'Ankle'], ['foot', 'Foot'], ['region_unspecified', 'Region unspecified'],
  ['multiple_regions', 'Multiple regions'],
];

/** Who was involved, naming the segment's two sides. */
const INVOLVED_LIST_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['athlete', 'the athlete'], ['partner', 'the partner'], ['both', 'both'],
];

const NOTE_TITLES: Readonly<Record<string, string>> = {
  usab_incident_report: 'USA Boxing incident report',
  concussion_information: 'Concussion information',
};

const BAND_WORDS: Readonly<Record<string, string>> = {
  '0': 'IOC band 0', '1-7': 'IOC band 1-7 days', '8-28': 'IOC band 8-28 days', over_28: 'IOC band over 28 days',
};

const words = (pairs: ReadonlyArray<readonly [string, string]>, value: string | null) =>
  pairs.find(([key]) => key === value)?.[1] ?? value ?? 'Not recorded';
const day = (value: string) => formatGymDay(value) ?? value;
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

function isDaysLost(value: unknown): value is DaysLost {
  if (!value || typeof value !== 'object') return false;
  const lost = value as Record<string, unknown>;
  if (lost.status === 'voided' || lost.status === 'not_recorded') return true;
  if (lost.status === 'still_out') return typeof lost.first_day_lost === 'string' && Number.isInteger(lost.days_so_far);
  return lost.status === 'returned' && Number.isInteger(lost.days) && typeof lost.ioc_band === 'string';
}

const isNote = (value: unknown): value is IncidentNote => {
  const note = value as Partial<IncidentNote> | null;
  return !!note && typeof note.key === 'string' && typeof note.text === 'string'
    && Array.isArray(note.sources) && note.sources.every((s) => typeof s === 'string');
};

/** A row this screen cannot draw whole is counted, never drawn half or let throw (it would take the segment form with it). */
function isIncident(value: unknown): value is StaffIncident {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  const text = (key: string) => typeof row[key] === 'string';
  const textOrNull = (key: string) => row[key] === null || typeof row[key] === 'string';
  return text('incident_id') && text('exposure_id') && text('incident_type') && text('involved') && text('recorded_at')
    && text('coach_note') && text('follow_up_note') && Number.isInteger(row.segment_number)
    && ['athlete_id', 'body_area', 'time_loss_from', 'fully_available_on', 'usab_report_filed_on', 'voided_at', 'void_reason']
      .every(textOrNull)
    && (row.member_side === 'athlete' || row.member_side === 'partner')
    && typeof row.days_lost_count_for_member === 'boolean' && isDaysLost(row.days_lost)
    && Array.isArray(row.notes) && row.notes.every(isNote);
}

/** Days lost in words. Not recorded is never 0. */
export function daysLostWords(lost: DaysLost, voidReason: string | null): string {
  if (lost.status === 'voided') return `Marked entered in error${voidReason ? `: ${voidReason}` : ''}.`;
  if (lost.status === 'not_recorded') return 'Days lost: not recorded.';
  if (lost.status === 'still_out') {
    // The first day lost may be tomorrow: out from then, no day lost yet.
    return lost.days_so_far === 0
      ? `Out from ${day(lost.first_day_lost)}: no day lost yet.`
      : `Still out: ${plural(lost.days_so_far, 'day')} so far, from ${day(lost.first_day_lost)}.`;
  }
  return lost.days === 0
    ? 'Days lost: 0 (back the same or the next day).'
    : `Days lost: ${lost.days} (${BAND_WORDS[lost.ioc_band] ?? lost.ioc_band}).`;
}

/** Whose days, for the member this page is about. */
function whoseWords(row: StaffIncident): string | null {
  if (row.voided_at) return null;
  if (row.days_lost_count_for_member) return "These days count toward this member's days lost.";
  if (row.involved === 'both') return 'Both were involved: these days are not counted against one person.';
  return row.involved === 'partner' ? "These days are the partner's." : "These days are the segment athlete's.";
}

export default function SparringIncidentsPanel({ athleteId, nameOf }: {
  athleteId: string;
  /** The page's roster names, for the athlete of a round seen from the partner side. */
  nameOf: (id: string) => string | undefined;
}) {
  const [rows, setRows] = useState<StaffIncident[] | null>(null);
  const [hidden, setHidden] = useState(0);
  const [readError, setReadError] = useState<string | null>(null);
  // Answers that land after the panel left are dropped. Set in the effect,
  // so a development remount (StrictMode) turns it back on.
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  // Only the newest read lands: an older read cannot paint over a newer one.
  const readSeq = useRef(0);

  const read = useCallback(async () => {
    const seq = ++readSeq.current;
    const current = () => live.current && seq === readSeq.current;
    try {
      const response = await fetch(
        `${apiBase()}/api/pilot/coach/sparring-incidents?athlete_id=${encodeURIComponent(athleteId)}`,
        { method: 'GET', credentials: 'include' },
      );
      const payload = (await response.json().catch(() => ({}))) as { error?: string; incidents?: unknown };
      if (!current()) return;
      if (!response.ok || !Array.isArray(payload.incidents)) {
        setReadError(refusalWords({ error: payload.error, status: response.status }));
        return;
      }
      const shown = payload.incidents.filter(isIncident);
      setReadError(null);
      setHidden(payload.incidents.length - shown.length);
      setRows(shown);
    } catch {
      if (current()) setReadError('The sparring incidents could not be read. Nothing is shown as none because of it.');
    }
  }, [athleteId]);

  // The read is the outside system this effect keeps in step with; its state lands after the fetch.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void read(); }, [read]);

  return (
    <section className="mat-leather rounded-[var(--r-lg)] p-[var(--s5)] space-y-[var(--s4)]" aria-label="Sparring incidents"
      data-testid="spar-incidents">
      <h2 className="t-eyebrow">Hard incidents</h2>
      <p className="t-body text-[color:var(--bone-300)]">
        A hard incident in a sparring segment, as you saw it. It never holds a save. Days lost come from two dates:
        the first day the member could not train, and the day they were back to full training.
      </p>

      {readError ? (
        <div className="alert alert--warning" role="alert">
          <span className="alert-icon" aria-hidden="true">▲</span>
          <div className="alert-body">
            <p className="alert-title" style={KIOSK_TITLE}>Not read</p>
            <p className="alert-msg" style={KIOSK_TEXT}>{readError}</p>
          </div>
        </div>
      ) : rows === null ? (
        <p className="t-body">Reading sparring incidents…</p>
      ) : (
        <>
          {hidden > 0 && (
            <p className="t-body" data-testid="spar-incidents-hidden">
              {plural(hidden, 'incident record')} could not be shown. Nothing is shown as none because of it.
            </p>
          )}
          {rows.length === 0 && hidden === 0 && <p className="t-body">No hard incident on file for this member.</p>}
          <ul className="space-y-[var(--s3)]">
            {rows.map((row) => {
              const open = !row.voided_at;
              const owner = row.athlete_id ? nameOf(row.athlete_id) : undefined;
              return (
                <li key={row.incident_id} data-testid="spar-incident"
                  className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s3)] space-y-[var(--s2)]">
                  <p className="t-body font-semibold">
                    {words(INCIDENT_TYPE_WORDS, row.incident_type)} · segment {row.segment_number} · recorded{' '}
                    {formatGymDay(row.recorded_at) ?? row.recorded_at}
                  </p>
                  {row.member_side === 'partner' && (
                    <p className="t-body">As the partner, in {owner ? `${owner}'s` : "another member's"} segment.</p>
                  )}
                  <p className="t-body">
                    Involved: {words(INVOLVED_LIST_WORDS, row.involved)} · body area{' '}
                    {words(BODY_AREA_WORDS, row.body_area).toLowerCase()}
                  </p>
                  <p className="t-body">{daysLostWords(row.days_lost, row.void_reason)}</p>
                  {whoseWords(row) && <p className="t-body">{whoseWords(row)}</p>}
                  {row.coach_note && <p className="t-body text-[color:var(--bone-300)]">{row.coach_note}</p>}
                  {row.follow_up_note && <p className="t-body">Follow-up: {row.follow_up_note}</p>}

                  {open && row.notes.map((note) => (
                    <div key={note.key} className="mat-paper rounded-[var(--r-md)] p-[var(--s3)] space-y-[var(--s2)]"
                      data-testid={`spar-note-${note.key}`}>
                      <p className="t-label">{NOTE_TITLES[note.key] ?? note.key}</p>
                      <p className="t-body">{note.text}</p>
                      <p className="t-body text-[color:var(--bone-300)]">Sources: {note.sources.join('; ')}</p>
                      {note.key === 'usab_incident_report' && row.usab_report_filed_on && (
                        <p className="t-body">Report filed {day(row.usab_report_filed_on)}.</p>
                      )}
                    </div>
                  ))}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

/** 19.1 px for text the kiosk type floor does not reach (bare text, unlayered .alert-* sizes). */
const KIOSK_TEXT = { fontSize: 'var(--t-md)' } as const;
/** .alert-title's `font` shorthand also sets line-height 1, which crowds a wrapped 19.1 px title. */
const KIOSK_TITLE = { fontSize: 'var(--t-md)', lineHeight: 1.25 } as const;
