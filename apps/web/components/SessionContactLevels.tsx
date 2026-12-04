'use client';

import { useEffect, useRef, useState } from 'react';

import AppNotesList, { readNotesAnswer } from '@/components/AppNotesList';
import { apiBase } from '@/lib/apiBase';
import { humanizeContactLevel } from '@/src/lib/drillPresentation';

// THE SESSION'S CONTACT LEVEL, AT END SESSION (SP-14, D-SP14; lane SP14, plan PR #2410 section 6).
//
// Inside "End session...", above the finish buttons: one "Contact level reached" for the session,
// and one row per athlete marked here, each starting at the session's level and following it until
// the coach changes that row. Every choice starts at "Not set", which is never "No contact": a
// level the coach did not set is not sent, and a finish with nothing set sends exactly today's
// body. The levels go with the finish ("Record as completed" / "Record as abandoned"); nothing here
// holds, gates or warns on those buttons.
//
// WHO IS MARKED HERE is read from GET .../runs/[runId]/athletes when the panel opens, and again
// when the marks change (as the no-shows offer reads its count again). Until it answers, or when it
// cannot be read, no athlete's level goes with the finish: unknown, never none. The session's own
// level still does.
//
// AFTER THE SESSION SETTLES the class page shows, under its "This session was recorded ..." line,
// what the finish answered (SessionContactLevelsOutcome): P22's own words for each member it held
// back or noted, a line for each member no longer marked here, and the P14 notes through
// AppNotesList with its one-tap "seen". These are mat-paper information cards: no --locked red, no
// warning, banner or disclaimer. Floor rules: both are data-surface="kiosk" (Law 5), so every
// select and button inside, AppNotesList's "seen" tap included, is --tap (55px) tall and the text
// is at least --t-md (19.1px). Copy PROPOSED; the level names are drillPresentation.ts's.

export const CONTACT_LEVELS = ['none', 'light_technical', 'conditioned', 'controlled_sparring', 'open_sparring'] as const;
export type ContactLevel = (typeof CONTACT_LEVELS)[number];
/** "Not set": no level chosen. Never shown or sent as "No contact". */
export const NOT_SET_WORDS = 'Not set';
const SPARRING: ReadonlySet<string> = new Set(['controlled_sparring', 'open_sparring']);

const levelOf = (value: string): ContactLevel | null => (CONTACT_LEVELS as readonly string[]).includes(value) ? (value as ContactLevel) : null;

/** What the coach chose: the session's level, and each row the coach changed (rows not here follow the session). */
export interface ContactLevelChoices {
  readonly session: ContactLevel | null;
  readonly own: Readonly<Record<string, ContactLevel | null>>;
}
export const NO_CHOICES: ContactLevelChoices = { session: null, own: {} };

export interface MarkedAthlete {
  readonly athlete_id: string;
  readonly full_name: string;
}
/** Who is marked here as last read; 'unknown' until a read answers, or when it could not be read. */
export type MarkedHere = readonly MarkedAthlete[] | 'unknown';

/** The level a member's row shows: their own when the coach changed it, else the session's. */
export function rowLevel(choices: ContactLevelChoices, athleteId: string): ContactLevel | null {
  return Object.prototype.hasOwnProperty.call(choices.own, athleteId) ? choices.own[athleteId] : choices.session;
}

/**
 * The finish body's level fields. Each field is left out when it has nothing set, so a finish with
 * everything at "Not set" sends exactly today's body. A member goes only with a level set, and only
 * when who is marked here was read.
 */
export function contactLevelsBody(choices: ContactLevelChoices, marked: MarkedHere): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (choices.session !== null) body.contact_level_reached = choices.session;
  if (marked !== 'unknown') {
    const members = marked
      .map((athlete) => ({ athlete_id: athlete.athlete_id, contact_level: rowLevel(choices, athlete.athlete_id) }))
      .filter((member) => member.contact_level !== null);
    if (members.length > 0) body.athlete_contact_levels = members;
  }
  return body;
}

/** Whether a finish body sent any member at a sparring level: only then can the finish have P14 notes. */
export function sentSparringMember(body: Record<string, unknown>): boolean {
  const members = body.athlete_contact_levels;
  return Array.isArray(members) && members.some((member) => SPARRING.has(String((member as { contact_level?: unknown }).contact_level)));
}

const isMarked = (value: unknown): value is MarkedAthlete => {
  const row = value as Partial<MarkedAthlete> | null;
  return !!row && typeof row.athlete_id === 'string' && typeof row.full_name === 'string';
};

// input--kiosk: the legacy .select minimum (46px, unlayered) beats both kiosk tap rules and any
// min-h utility (sweep finding P-2); this modifier is what lifts a select to --tap. The surface's own
// unlayered rule sets every control, .t-body and .t-label here to --t-md.
const SELECT = 'select input--kiosk';
const TEXT = 't-body';

function LevelSelect({ label, value, onChange }: { label: string; value: ContactLevel | null; onChange: (level: ContactLevel | null) => void }) {
  return (
    <select aria-label={label} className={SELECT} value={value ?? ''} onChange={(event) => onChange(levelOf(event.target.value))}>
      <option value="">{NOT_SET_WORDS}</option>
      {CONTACT_LEVELS.map((level) => (
        <option key={level} value={level}>{humanizeContactLevel(level)}</option>
      ))}
    </select>
  );
}

/**
 * The fields in the End session panel. The choices are the console's (they stay while the panel
 * closes and opens again); who is marked here is read here and handed up with onMarked.
 */
export default function SessionContactLevels({
  runId,
  presentCount,
  choices,
  onChoices,
  onMarked,
}: {
  readonly runId: string;
  /** The marks here, as last read: a change reads who is marked here again. */
  readonly presentCount: number | null;
  readonly choices: ContactLevelChoices;
  readonly onChoices: (choices: ContactLevelChoices) => void;
  readonly onMarked: (marked: MarkedHere) => void;
}) {
  const [read, setRead] = useState<{ state: 'loading' } | { state: 'failed' } | { state: 'loaded'; marked: readonly MarkedAthlete[] }>({ state: 'loading' });
  const latest = useRef(0);

  useEffect(() => {
    const ticket = ++latest.current;
    void (async () => {
      let next: { state: 'failed' } | { state: 'loaded'; marked: readonly MarkedAthlete[] };
      try {
        const response = await fetch(`${apiBase()}/api/pilot/session-scripts/runs/${encodeURIComponent(runId)}/athletes`, {
          method: 'GET',
          credentials: 'include',
        });
        const payload = (await response.json().catch(() => null)) as { present?: unknown } | null;
        next = response.ok && payload && Array.isArray(payload.present) && payload.present.every(isMarked)
          ? { state: 'loaded', marked: (payload.present as MarkedAthlete[]).map(({ athlete_id, full_name }) => ({ athlete_id, full_name })) }
          : { state: 'failed' };
      } catch {
        next = { state: 'failed' };
      }
      // Only the newest read: an older answer landing late never paints over it.
      if (ticket === latest.current) setRead(next);
    })();
  }, [runId, presentCount]);

  // Who is marked here, for the finish: the list once read, otherwise unknown. Reported again on
  // every read, and unknown when the panel goes, so a finish never sends a list it no longer shows.
  useEffect(() => {
    onMarked(read.state === 'loaded' ? read.marked : 'unknown');
  }, [read, onMarked]);
  useEffect(() => () => onMarked('unknown'), [onMarked]);

  return (
    // data-surface="kiosk" (Law 5): every control and line inside is held to the 55px tap and 19.1px text.
    <div data-surface="kiosk" className="space-y-[var(--s3)]" data-testid="session-contact-levels">
      <label className="field">
        <span className="t-label">Contact level reached</span>
        <LevelSelect
          label="Contact level reached"
          value={choices.session}
          onChange={(session) => onChoices({ ...choices, session })}
        />
      </label>
      {read.state === 'loading' && <p className={TEXT} role="status">Reading who is marked here...</p>}
      {read.state === 'failed' && (
        <p className={TEXT} data-testid="contact-levels-unread">
          Who is marked here could not be read, so no athlete&apos;s level goes with the finish. The session&apos;s level still does.
        </p>
      )}
      {read.state === 'loaded' && read.marked.length > 0 && (
        <ul className="space-y-[var(--s2)]" aria-label="Contact level for each athlete marked here">
          {read.marked.map((athlete) => (
            <li key={athlete.athlete_id} className="flex flex-wrap items-center gap-[var(--s3)]">
              <span className={TEXT}>{athlete.full_name}</span>
              <LevelSelect
                label={`Contact level: ${athlete.full_name}`}
                value={rowLevel(choices, athlete.athlete_id)}
                onChange={(level) => onChoices({ ...choices, own: { ...choices.own, [athlete.athlete_id]: level } })}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// After the session settles: what the finish answered.

/**
 * The level extras a settled finish hands the page: the finish's answer as it came (read here, never
 * trusted as typed), and the names of the members marked here when it was sent. `answer` null: the
 * finish sent levels but its answer could not be read (a lost answer, found settled afterwards).
 */
export interface SettledContactLevels {
  readonly answer: {
    readonly contact_levels?: unknown;
    readonly medical_restriction_notes?: unknown;
    /** Absent: nobody saved at a sparring level. null: the notes could not be checked. */
    readonly app_notes?: unknown;
  } | null;
  readonly names: Readonly<Record<string, string>>;
  /** With `answer` null: whether a member went at a sparring level, so the finish may have had notes. */
  readonly sentSparring?: boolean;
}

/** The finish's answer, with the extras a finish sent with levels carries; undefined when it carries none. */
export function settledLevelsOf(payload: Record<string, unknown>, names: Readonly<Record<string, string>>): SettledContactLevels | undefined {
  if (!('contact_levels' in payload)) return undefined;
  return {
    answer: {
      contact_levels: payload.contact_levels,
      medical_restriction_notes: payload.medical_restriction_notes,
      ...('app_notes' in payload ? { app_notes: payload.app_notes } : {}),
    },
    names,
  };
}

interface Line { athlete_id: string; text: string }
const rows = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((row) => !!row && typeof row === 'object') as Record<string, unknown>[] : []);

/**
 * What a settled finish's levels answered, under the page's "This session was recorded ..." line.
 * Only P22's and P14's own words, plus PROPOSED lines for a member no longer marked here and for
 * levels that were not saved or could not be read back.
 */
export function SessionContactLevelsOutcome({ settled }: { readonly settled: SettledContactLevels }) {
  const nameOf = (athleteId: string) => settled.names[athleteId] ?? null;
  const named = (athleteId: string) => nameOf(athleteId) ?? 'An athlete marked here';
  if (settled.answer === null) {
    return (
      <div data-surface="kiosk" className="mt-[var(--s4)] space-y-[var(--s3)]" data-testid="contact-levels-outcome">
        <p className={`mat-paper rounded-[var(--r-md)] p-[var(--s3)] ${TEXT}`}>
          Whether the contact levels sent with this finish were saved could not be checked.
        </p>
        {settled.sentSparring && <AppNotesList answer="not_checked" />}
      </div>
    );
  }
  const levels = settled.answer.contact_levels as { state?: unknown; not_saved?: unknown } | undefined;
  const notSaved = rows(levels?.not_saved);
  const held: Line[] = notSaved
    .filter((row) => row.reason === 'MEDICAL_RESTRICTION' && typeof row.athlete_id === 'string' && typeof row.message === 'string')
    .map((row) => ({ athlete_id: row.athlete_id as string, text: row.message as string }));
  const noted: Line[] = rows(settled.answer.medical_restriction_notes)
    .filter((row) => typeof row.athlete_id === 'string' && typeof row.message === 'string')
    .map((row) => ({ athlete_id: row.athlete_id as string, text: row.message as string }));
  const notMarked = notSaved
    .filter((row) => row.reason === 'not_marked_present' && typeof row.athlete_id === 'string')
    .map((row) => row.athlete_id as string);
  const nothingSaved = levels?.state === 'not_saved';
  const hasNotes = 'app_notes' in settled.answer;
  if (!held.length && !noted.length && !notMarked.length && !nothingSaved && !hasNotes) return null;
  return (
    <div data-surface="kiosk" className="mt-[var(--s4)] space-y-[var(--s3)]" data-testid="contact-levels-outcome">
      {nothingSaved && (
        <p className={`mat-paper rounded-[var(--r-md)] p-[var(--s3)] ${TEXT}`} data-testid="contact-levels-not-saved">
          The contact levels were not saved with this session.
        </p>
      )}
      {[...held, ...noted].length > 0 && (
        <ul className="space-y-[var(--s2)]" aria-label="USA Boxing medical restrictions">
          {[...held, ...noted].map((line, index) => (
            <li key={`${line.athlete_id}:${index}`} className={`mat-paper rounded-[var(--r-md)] p-[var(--s3)] ${TEXT}`} data-testid="contact-levels-p22">
              <strong>{named(line.athlete_id)}</strong>: {line.text}
            </li>
          ))}
        </ul>
      )}
      {notMarked.length > 0 && (
        <ul className="space-y-[var(--s2)]" aria-label="Athletes no longer marked here">
          {notMarked.map((athleteId) => (
            <li key={athleteId} className={`mat-paper rounded-[var(--r-md)] p-[var(--s3)] ${TEXT}`} data-testid="contact-levels-not-marked">
              <strong>{named(athleteId)}</strong> was no longer marked here when the session ended, so no contact level was saved for them.
            </li>
          ))}
        </ul>
      )}
      {hasNotes && <AppNotesList answer={readNotesAnswer(settled.answer.app_notes)} whoOf={nameOf} />}
    </div>
  );
}
