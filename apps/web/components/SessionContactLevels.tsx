'use client';

import AppNotesList, { readNotesAnswer } from '@/components/AppNotesList';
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
// WHO IS MARKED HERE is the class screen's own list (SessionRunPresence): the marks as read, with
// the taps still waiting on this page applied, as the finish's "Athletes present" counts them
// (#2182). The waiting taps are sent before the finish, so these are the marks that stand when it
// lands, and the rows never disagree with the list beside them. Until that list is read, or when it
// cannot be, no athlete's level goes with the finish: unknown, never none. The session's own level
// still does. (Reviewers on SP14-3: a list the panel read for itself went stale between reads.)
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
/** Who is marked here, as the class screen's list shows it: 'reading' until it is read, 'unreadable' when it could not be. */
export type MarkedHere = readonly MarkedAthlete[] | 'reading' | 'unreadable';

/** The level a member's row shows: their own when the coach changed it, else the session's. */
export function rowLevel(choices: ContactLevelChoices, athleteId: string): ContactLevel | null {
  return Object.prototype.hasOwnProperty.call(choices.own, athleteId) ? choices.own[athleteId] : choices.session;
}

/**
 * The finish body's level fields. Each level field is left out when it has nothing set. A member goes
 * only with a level set, and only when who is marked here was read. Then levels_shown also says who
 * this list showed, Not set included (lane FLOOR-1, 27D-F3): the server refuses the finish if someone
 * else is marked here (another device, after this list was read), so nobody present ends the session
 * without being shown here.
 */
export function contactLevelsBody(choices: ContactLevelChoices, marked: MarkedHere): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (choices.session !== null) body.contact_level_reached = choices.session;
  if (typeof marked !== 'string') {
    body.levels_shown = marked.map((athlete) => athlete.athlete_id);
    const members = marked
      .map((athlete) => ({ athlete_id: athlete.athlete_id, contact_level: rowLevel(choices, athlete.athlete_id) }))
      .filter((member) => member.contact_level !== null);
    if (members.length > 0) body.athlete_contact_levels = members;
  }
  return body;
}

/** End session's refusal when someone is marked here whom this list did not show (sessionRunAthletes.ts). */
export const PRESENT_NOT_SHOWN = 'SESSION_RUN_PRESENT_NOT_SHOWN';

/**
 * The words for that refusal, naming the members from the list as now read (the screen reads the marks
 * again at the refusal). One the list does not name yet is counted, never left out. It says only what
 * is known: they are marked here and this list had not shown them (not how or where they were marked).
 */
export function notShownWords(athleteIds: readonly string[], marked: MarkedHere): string {
  if (typeof marked === 'string') {
    return 'The session has not ended. Someone is marked here whom this list had not shown. '
      + (marked === 'reading'
        ? 'The list is being read again; set their contact level once it shows them (or leave it Not set), then end the session again.'
        : 'Who is marked here could not be read again, so they cannot be shown yet. Try ending the session again; it will not end without them.');
  }
  const names = athleteIds.flatMap((id) => marked.filter((athlete) => athlete.athlete_id === id).map((athlete) => athlete.full_name));
  const unnamed = athleteIds.length - names.length;
  const who = names.length === 0
    ? 'Someone is'
    : `${names.join(', ')}${unnamed > 0 ? ` and ${unnamed} more` : ''} ${names.length + unnamed === 1 ? 'is' : 'are'}`;
  return `The session has not ended. ${who} marked here and this list had not shown them. `
    + 'Set their contact level below (or leave it Not set), then end the session again.';
}

/** Whether a finish body sent any member at a sparring level: only then can the finish have P14 notes. */
export function sentSparringMember(body: Record<string, unknown>): boolean {
  const members = body.athlete_contact_levels;
  return Array.isArray(members) && members.some((member) => SPARRING.has(String((member as { contact_level?: unknown }).contact_level)));
}

// input--kiosk: the legacy .select minimum (46px, unlayered) beats both kiosk tap rules and any
// min-h utility (sweep finding P-2); this modifier is what lifts a select to --tap. The surface's own
// unlayered rule sets every control, .t-body and .t-label here to --t-md.
const SELECT = 'select input--kiosk';
const TEXT = 't-body';

function LevelSelect({ label, value, onChange, lockedBy }: { label: string; value: ContactLevel | null; onChange: (level: ContactLevel | null) => void; lockedBy?: string }) {
  return (
    <select
      aria-label={label}
      className={SELECT}
      value={value ?? ''}
      onChange={(event) => { if (!lockedBy) onChange(levelOf(event.target.value)); }}
      aria-disabled={lockedBy ? true : undefined}
      aria-describedby={lockedBy}
    >
      <option value="">{NOT_SET_WORDS}</option>
      {CONTACT_LEVELS.map((level) => (
        <option key={level} value={level}>{humanizeContactLevel(level)}</option>
      ))}
    </select>
  );
}

/**
 * The fields in the End session panel. The choices are the console's (they stay while the panel
 * closes and opens again), and so is who is marked here: the class screen's own list
 * (SessionRunPresence), handed down as it shows it.
 */
export default function SessionContactLevels({
  marked,
  choices,
  onChoices,
  lockedBy,
}: {
  readonly marked: MarkedHere;
  readonly choices: ContactLevelChoices;
  readonly onChoices: (choices: ContactLevelChoices) => void;
  /**
   * LIVECLASS-1: while a finish is in hand the levels take no change (what they hold then is not
   * sent): the id of the line that says why. aria-disabled, never disabled, so focus stays.
   */
  readonly lockedBy?: string;
}) {
  return (
    // data-surface="kiosk" (Law 5): every control and line inside is held to the 55px tap and 19.1px text.
    <div data-surface="kiosk" className="space-y-[var(--s3)]" data-testid="session-contact-levels" data-kept="">
      <label className="field">
        <span className="t-label">Contact level reached</span>
        <LevelSelect
          label="Contact level reached"
          value={choices.session}
          onChange={(session) => onChoices({ ...choices, session })}
          lockedBy={lockedBy}
        />
      </label>
      {marked === 'reading' && <p className={TEXT} role="status">Reading who is marked here...</p>}
      {marked === 'unreadable' && (
        <p className={TEXT} data-testid="contact-levels-unread">
          Who is marked here could not be read, so no athlete&apos;s level goes with the finish. The session&apos;s level still does.
        </p>
      )}
      {typeof marked !== 'string' && marked.length > 0 && (
        <ul className="space-y-[var(--s2)]" aria-label="Contact level for each athlete marked here">
          {marked.map((athlete) => (
            <li key={athlete.athlete_id} className="flex flex-wrap items-center gap-[var(--s3)]">
              <span className={TEXT}>{athlete.full_name}</span>
              <LevelSelect
                label={`Contact level: ${athlete.full_name}`}
                value={rowLevel(choices, athlete.athlete_id)}
                onChange={(level) => onChoices({ ...choices, own: { ...choices.own, [athlete.athlete_id]: level } })}
                lockedBy={lockedBy}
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
 * finish sent levels but what they answered is not known (a lost answer found settled afterwards, or
 * an answer without them).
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
  /** With an answer: the members whose levels the finish sent; one the answer does not name is not known. */
  readonly sent?: readonly string[];
}

/** The members a finish body sent a level for. */
function sentMembers(body: Record<string, unknown>): string[] {
  const members = body.athlete_contact_levels;
  return Array.isArray(members)
    ? members.map((member) => (member as { athlete_id?: unknown }).athlete_id).filter((id): id is string => typeof id === 'string')
    : [];
}

/** Whether a finish body sent any level: only then does its answer say anything about levels. */
export const sentLevels = (body: Record<string, unknown>): boolean =>
  'contact_level_reached' in body || 'athlete_contact_levels' in body;

/**
 * The extras a finish's answer carries for the levels its body sent. undefined: the body sent none,
 * so the run is handed over as before. An answer without them, to a body that sent some, is not
 * known (answer null), never "nothing to say".
 */
export function settledLevelsOf(
  payload: Record<string, unknown>,
  body: Record<string, unknown>,
  names: Readonly<Record<string, string>>,
): SettledContactLevels | undefined {
  if (!sentLevels(body)) return undefined;
  if (!('contact_levels' in payload)) return { answer: null, names, sentSparring: sentSparringMember(body) };
  return {
    answer: {
      contact_levels: payload.contact_levels,
      medical_restriction_notes: payload.medical_restriction_notes,
      ...('app_notes' in payload ? { app_notes: payload.app_notes } : {}),
    },
    names,
    sent: sentMembers(body),
  };
}

const KNOWN_REASONS: ReadonlySet<string> = new Set(['not_permitted', 'not_marked_present', 'MEDICAL_RESTRICTION', 'not_available']);
const isRow = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object';
const hasId = (row: Record<string, unknown>): row is Record<string, unknown> & { athlete_id: string } => typeof row.athlete_id === 'string';

/** The levels' answer, read; null when its shape is not the route's, so it is shown as not checked. */
function readLevels(value: unknown): { state: 'saved' | 'not_saved'; saved: unknown[]; notSaved: unknown[] } | null {
  if (!isRow(value)) return null;
  if (value.state !== 'saved' && value.state !== 'not_saved') return null;
  if (!Array.isArray(value.saved) || !Array.isArray(value.not_saved)) return null;
  return { state: value.state, saved: value.saved, notSaved: value.not_saved };
}

/** Each member once, in the order first given (an answer that names one twice draws them once). */
const once = (ids: readonly string[]): string[] => [...new Set(ids)];

const CARD = 'mat-paper rounded-[var(--r-md)] p-[var(--s3)]';
const UNCHECKED_WORDS = 'Whether the contact levels sent with this finish were saved could not be checked.';

/**
 * What a settled finish's levels answered, under the page's "This session was recorded ..." line.
 * Only P22's and P14's own words, plus PROPOSED lines for a member no longer marked here, a member
 * not saved without words, and levels that were not saved or could not be checked. A row it cannot
 * read is never dropped as if nothing happened: the levels are then said to be not checked.
 *
 * The text sits in its own element inside each card: a voice class on the mat-paper card itself
 * would take the card's ink and leave bone on paper (reviewer measured 1.05:1).
 */
export function SessionContactLevelsOutcome({ settled }: { readonly settled: SettledContactLevels }) {
  const nameOf = (athleteId: string) => (Object.prototype.hasOwnProperty.call(settled.names, athleteId) ? settled.names[athleteId] : null);
  const named = (athleteId: string) => nameOf(athleteId) ?? 'An athlete';
  const levels = settled.answer === null ? null : readLevels(settled.answer.contact_levels);
  const notes: unknown = settled.answer?.medical_restriction_notes;
  if (settled.answer === null || levels === null || !Array.isArray(notes)) {
    const sparring = settled.answer === null ? settled.sentSparring : true;
    return (
      <div data-surface="kiosk" className="mt-[var(--s4)] space-y-[var(--s3)]" data-testid="contact-levels-outcome" data-kept="">
        <div className={CARD} data-testid="contact-levels-unchecked"><p className={TEXT}>{UNCHECKED_WORDS}</p></div>
        {sparring && <AppNotesList answer="not_checked" />}
      </div>
    );
  }
  const nothingSaved = levels.state === 'not_saved';
  const saved = levels.saved.filter(isRow).filter(hasId);
  const notSaved = levels.notSaved.filter(isRow).filter(hasId);
  const noteRows = notes.filter(isRow).filter(hasId).filter((row) => typeof row.message === 'string');
  // A member the finish sent that the answer names neither saved nor not saved (on a saved answer;
  // "not saved" covers every member): what happened to their level is not known.
  const answered = new Set([...saved, ...notSaved].map((row) => row.athlete_id));
  const unanswered = nothingSaved ? 0 : once(settled.sent ?? []).filter((id) => !answered.has(id)).length;
  // Anything it cannot draw: a row without a member, a reason it does not know, P22's note without
  // words, a member sent and not answered.
  const unreadable = levels.saved.length - saved.length + levels.notSaved.length - notSaved.length + notes.length - noteRows.length
    + notSaved.filter((row) => typeof row.reason !== 'string' || !KNOWN_REASONS.has(row.reason)).length
    + unanswered;
  // The route sends app_notes whenever a member saved at a sparring level (absent: nobody did). An
  // answer that saved one and carries none has not said whether there were notes.
  const notesUnsaid = !('app_notes' in settled.answer)
    && saved.some((row) => SPARRING.has(String(row.contact_level)));
  const held = notSaved
    .filter((row) => row.reason === 'MEDICAL_RESTRICTION' && typeof row.message === 'string')
    .map((row) => ({ athlete_id: row.athlete_id, text: row.message as string }));
  const noted = noteRows.map((row) => ({ athlete_id: row.athlete_id, text: row.message as string }));
  // P22 held this member back, and the answer has no words for it (a resend after the restriction
  // left the record): still named as not saved. Refusals the "not saved" line already covers are not
  // repeated per member.
  const notSavedPlain = once(notSaved
    .filter((row) => (row.reason === 'MEDICAL_RESTRICTION' && typeof row.message !== 'string')
      || ((row.reason === 'not_permitted' || row.reason === 'not_available') && !nothingSaved))
    .map((row) => row.athlete_id));
  const notMarked = once(notSaved.filter((row) => row.reason === 'not_marked_present').map((row) => row.athlete_id));
  const hasNotes = 'app_notes' in settled.answer;
  const p22 = [...held, ...noted].filter((line, index, lines) =>
    lines.findIndex((other) => other.athlete_id === line.athlete_id && other.text === line.text) === index);
  if (!p22.length && !notSavedPlain.length && !notMarked.length && !nothingSaved && !unreadable && !hasNotes && !notesUnsaid) return null;
  return (
    <div data-surface="kiosk" className="mt-[var(--s4)] space-y-[var(--s3)]" data-testid="contact-levels-outcome" data-kept="">
      {nothingSaved && (
        <div className={CARD} data-testid="contact-levels-not-saved">
          <p className={TEXT}>The contact levels were not saved with this session.</p>
        </div>
      )}
      {unreadable > 0 && (
        <div className={CARD} data-testid="contact-levels-unchecked"><p className={TEXT}>{UNCHECKED_WORDS}</p></div>
      )}
      {p22.length > 0 && (
        <ul className="space-y-[var(--s2)]" aria-label="USA Boxing medical restrictions">
          {p22.map((line, index) => (
            <li key={`${line.athlete_id}:${index}`} className={CARD} data-testid="contact-levels-p22">
              <p className={TEXT}><strong>{named(line.athlete_id)}</strong>: {line.text}</p>
            </li>
          ))}
        </ul>
      )}
      {notSavedPlain.length > 0 && (
        <ul className="space-y-[var(--s2)]" aria-label="Contact levels not saved">
          {notSavedPlain.map((athleteId) => (
            <li key={athleteId} className={CARD} data-testid="contact-levels-member-not-saved">
              <p className={TEXT}>No contact level was saved for <strong>{named(athleteId)}</strong>.</p>
            </li>
          ))}
        </ul>
      )}
      {notMarked.length > 0 && (
        <ul className="space-y-[var(--s2)]" aria-label="Athletes no longer marked here">
          {notMarked.map((athleteId) => (
            <li key={athleteId} className={CARD} data-testid="contact-levels-not-marked">
              <p className={TEXT}><strong>{named(athleteId)}</strong> was no longer marked here when the session ended, so no contact level was saved for them.</p>
            </li>
          ))}
        </ul>
      )}
      {hasNotes && <AppNotesList answer={readNotesAnswer(settled.answer.app_notes)} whoOf={nameOf} />}
      {notesUnsaid && <AppNotesList answer="not_checked" />}
    </div>
  );
}
