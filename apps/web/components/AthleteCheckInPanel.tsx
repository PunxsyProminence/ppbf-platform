'use client';

import { useCallback, useEffect, useId, useRef, useState, type MouseEvent, type Ref } from 'react';

import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import {
  MINIMAL_CHECK_IN_KEYS,
  SLEEP_HOURS_TYPICAL_MAX,
  SLEEP_HOURS_TYPICAL_MIN,
  SLEEP_OPPORTUNITY_HOURS_MAX,
  SLEEP_OPPORTUNITY_HOURS_MIN,
  WELLNESS_SCALES,
  type WellnessScale,
  type WellnessScaleKey,
  wellnessAnchor,
} from '@/src/shared/wellnessScales';

import { formatGymDateNumeric, gymDayIso } from '@/src/lib/gymTime';

import { BodyMassEntryList, parseBodyMassEntries, postBodyMassCorrection, type BodyMassEntryView } from './BodyMassCorrection';
import { RECOVERY_SEEN_BY_FIELD_LINE } from '@/src/shared/recoverySeenByLines';
import { CheckInAnswers, CheckInDoor, CheckInQuestion, CheckInSave, CheckInSleep, SLEEP_QUESTION } from './AthleteCheckInRoom';
import { useRoomLook } from './look/roomLook';
import SleepTrend from './SleepTrend';
import { useRereadOnReturn } from './useRereadOnReturn';

// The athlete's own "I'm here, and this is how I am".
//
// Extracted from AthleteWorkspace rather than edited in place: the panel this
// replaces was ~70 lines of sliders bound to local React state that persisted
// NOTHING, inside a 3,000-line component. It was pulled from the navigation on
// 2026-08-21 for exactly that reason, with a written way back -- "each comes
// back by adding its entry here once something stores what it collects" -- and
// /api/pilot/athlete/check-in is now what stores it.
//
// TWO RULES FROM docs/design/CHECKIN_API_CONTRACT.md SHAPE THE WHOLE FILE:
//
// 1. OMITTED MEANS OMITTED. "The UI must not default a skipped slider to a
//    value, and must render stored null as 'not reported', never as 0 or 3."
//    The old panel could not honour this: an HTML range input always has a
//    position, so its sliders sat at 8, 7, 2 and 8 whether or not the child
//    touched them, and any save would have recorded four opinions nobody
//    held. The scales here are five labelled BUTTONS instead. Nothing is
//    selected until the athlete selects it, `answers` starts empty, and only
//    keys present in it are sent -- so a skipped question is absent in the
//    request, not defaulted in it.
//
// 2. SELF-REPORTS ARE NOT READINESS SCORES. Nothing here is rendered on a
//    GREEN/YELLOW/RED scale, and nothing here feeds getReadinessLevel. The
//    anchors are plain descriptions of what a number means, never verdicts on
//    the child who picked it.
//
// The anchors and the 1-5 bounds come from src/shared/wellnessScales.ts, which
// the SERVER validates against too. That is the point of it being shared: the
// words a child reads and the number stored in the column cannot drift apart.

export interface AthleteCheckInRecord {
  check_in_id: string;
  checked_in_on: string;
  energy: number | null;
  soreness: number | null;
  focus: number | null;
  sleep_hours: number | null;
  hydration: number | null;
  motivation: number | null;
  mental_clarity: number | null;
  stress: number | null;
  nutrition_compliance: number | null;
  mood: number | null;
  /** Hours set aside for sleep (NUTRI-1). Absent on a row read before the
      column existed, so read with `?? null`, never as a stand-in number. */
  sleep_opportunity_hours?: number | null;
  /** 1-5, higher is worse (NUTRI-1); swept with the other scales. Optional
      for the same reason; a missing value is shown as not answered. */
  fatigue?: number | null;
  note: string;
}

interface Props {
  /** Today's stored check-in, or null when the athlete has not checked in. */
  today: AthleteCheckInRecord | null;
  /** The athlete's own recent history, newest first. Never cross-athlete. */
  recent: AthleteCheckInRecord[];
  loading: boolean;
  /** Why the record could not be read, if it could not. */
  loadError: string | null;
  /** Reads it again. Given only when a read failed that can be tried again;
      without it, loadError is a fact (no athlete record), not a failure. */
  onRetry?: () => void;
  onSaved: (row: AthleteCheckInRecord) => void;
  /** Shows the "who can see this" line beside the two answers a parent can read (sleep opportunity, fatigue). */
  showSeenByLine?: boolean;
  /** What was entered and not yet saved, from the last time this form was on
      screen; read once, when the form mounts. The workspace holds it: Report
      pain on this tab opens the Dashboard, which unmounts the form, and the
      answers must survive that. */
  readDraft?: () => AthleteCheckInDraft | null;
  /** Told every change to the unsaved answers. */
  onDraftChange?: (draft: AthleteCheckInDraft) => void;
}

/** The form's unsaved answers, exactly as typed. Nothing in it is sent until Save. */
export interface AthleteCheckInDraft {
  answers: Partial<Record<WellnessScaleKey, number>>;
  sleepHours: string;
  /** Hours set aside for sleep, as typed. Optional so a draft held from
      before this field existed still restores. */
  sleepOpportunityHours?: string;
  bodyMass: string;
  bodyMassUnit: 'lb' | 'kg';
  note: string;
  showExtended: boolean;
  /** The gym day these answers were typed on. Answers from an earlier day are never restored (3B-F4). */
  day?: string;
}

/** Said when answers were typed on one gym day and the day ended before they were sent. */
export const CHECK_IN_YESTERDAY_LINE = 'What you typed was for yesterday, so it was not sent.';

const MINIMAL_SCALES = WELLNESS_SCALES.filter((scale) => MINIMAL_CHECK_IN_KEYS.includes(scale.key));
const EXTENDED_SCALES = WELLNESS_SCALES.filter((scale) => !MINIMAL_CHECK_IN_KEYS.includes(scale.key));
/** How long after a move a pointer click on the new step is taken as the same tap. */
const SETTLE_MS = 400;
/** Read only when something is pressed, never while drawing. */
const tapClock = () => Date.now();

/** One 1-5 question, rendered as five described choices. Stacked: one full-width
    answer per row on every screen (the short questions, asked one at a time). */
function ScaleQuestion({
  scale,
  value,
  onPick,
  stacked = false,
  legendRef,
  describedBy,
}: {
  scale: WellnessScale;
  value: number | undefined;
  onPick: (value: number, event: MouseEvent<HTMLButtonElement>) => void;
  stacked?: boolean;
  legendRef?: Ref<HTMLLegendElement>;
  /** The id of the "2 of 4" line, read with the question when focus lands on it. */
  describedBy?: string;
}) {
  return (
    <fieldset className="space-y-[var(--s2)]">
      <legend ref={legendRef} tabIndex={legendRef ? -1 : undefined} aria-describedby={describedBy} className="t-label mb-[var(--s2)]">{scale.question}</legend>
      <div className={`grid grid-cols-1 ${stacked ? '' : 'sm:grid-cols-5 '}gap-[var(--s2)]`}>
        {scale.anchors.map((anchor, index) => {
          const choice = index + 1;
          const selected = value === choice;
          return (
            <button
              key={anchor}
              type="button"
              // The anchor is the accessible name, not the bare number: a
              // screen reader announcing "3" tells a child nothing, which is
              // the whole defect the owner asked to fix.
              aria-label={`${scale.question} ${choice}: ${anchor}`}
              aria-pressed={selected}
              onClick={(event) => onPick(choice, event)}
              className={`btn btn--kiosk ${selected ? '' : 'btn--ghost'} text-left${stacked ? ' w-full gap-[var(--s3)]' : ''}`}
              // Inline: the unlayered .btn centres its content and would
              // outrank a utility class. Number then word, from the left.
              style={stacked ? { justifyContent: 'flex-start' } : undefined}
            >
              <span className="t-data block" style={{ fontSize: 'var(--t-md)' }}>{choice}</span>
              <span className="block" style={{ fontSize: 'var(--t-md)' }}>{anchor}</span>
            </button>
          );
        })}
      </div>
      {value === undefined && (
        // Said out loud rather than implied by an unselected row: skipping is
        // legal, and a child should not think they have failed to do something.
        <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
          Not answered — you can skip this.
        </p>
      )}
    </fieldset>
  );
}

/** What the athlete already told us today, in the words they picked. */
function StoredAnswers({ record }: { record: AthleteCheckInRecord }) {
  const reported = WELLNESS_SCALES
    .map((scale) => ({ scale, anchor: wellnessAnchor(scale.key, record[scale.key]) }))
    .filter((entry) => entry.anchor !== null);
  const opportunity = record.sleep_opportunity_hours ?? null;

  return (
    <div className="space-y-[var(--s3)]">
      {record.sleep_hours !== null && (
        <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>
          Sleep: {record.sleep_hours} hours
        </p>
      )}
      {opportunity !== null && (
        <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>
          Set aside for sleep: {opportunity} hours
        </p>
      )}
      {reported.map(({ scale, anchor }) => (
        <p key={scale.key} className="t-data" style={{ fontSize: 'var(--t-md)' }}>
          {scale.question} {anchor}
        </p>
      ))}
      {reported.length === 0 && record.sleep_hours === null && opportunity === null && (
        // A bare check-in is a real check-in. "I'm here" on its own is the
        // whole point of every field being optional.
        <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
          You saved it without answering the questions — that counts.
        </p>
      )}
      {record.note.trim() !== '' && (
        <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>Note: {record.note}</p>
      )}
    </div>
  );
}

export default function AthleteCheckInPanel({
  today, recent, loading, loadError, onRetry, onSaved, readDraft, onDraftChange, showSeenByLine = false,
}: Props) {
  const newLook = useRoomLook('checkIn') === 'new';
  /* The step after the last short question: the athlete's answers, with Save. In the new look sleep is the last short
     question (Look Overwatch on #3151); in the old one it is under Add more detail. */
  const summaryStep = MINIMAL_SCALES.length + (newLook ? 1 : 0);
  // An unsent draft from an earlier gym day is not today's (3B-F4): it is not
  // put back, and the athlete is told it was for yesterday.
  const [{ draft, staleDraft }] = useState(() => {
    const raw = readDraft?.() ?? null;
    const stale = raw !== null && raw.day !== undefined && raw.day !== gymDayIso(new Date());
    const typed = raw !== null && (
      Object.keys(raw.answers).length > 0 || raw.sleepHours.trim() !== ''
      || (raw.sleepOpportunityHours ?? '').trim() !== ''
      || raw.bodyMass.trim() !== '' || raw.note.trim() !== ''
    );
    return { draft: stale ? null : raw, staleDraft: stale && typed };
  });
  const formDayRef = useRef(draft?.day ?? gymDayIso(new Date()) ?? '');
  const [yesterdayLine, setYesterdayLine] = useState(staleDraft ? CHECK_IN_YESTERDAY_LINE : '');
  // Starts EMPTY, or with the athlete's own unsaved picks when they come back
  // to the form. A key appears only when the athlete picks a value, and only
  // the keys present here are sent -- this object IS rule 1 above.
  const [answers, setAnswers] = useState<Partial<Record<WellnessScaleKey, number>>>(draft?.answers ?? {});
  const [sleepHours, setSleepHours] = useState(draft?.sleepHours ?? '');
  const [sleepOpportunityHours, setSleepOpportunityHours] = useState(draft?.sleepOpportunityHours ?? '');
  const [bodyMass, setBodyMass] = useState(draft?.bodyMass ?? '');
  const [bodyMassUnit, setBodyMassUnit] = useState<'lb' | 'kg'>(draft?.bodyMassUnit ?? 'lb');
  // What happened to the weight just entered, shown once the check-in view
  // replaces the form. The server answers body_mass_saved; a weight it did not
  // store is said so rather than looking accepted.
  const [bodyMassNotice, setBodyMassNotice] = useState('');
  // The server keeps the first check-in of the day. When it already had one,
  // what was just entered was not stored, and the athlete is told so rather
  // than seeing their answers swapped for the earlier ones without a word.
  const [earlierCheckInNotice, setEarlierCheckInNotice] = useState('');
  // The check-in saved and its weight did not: the add-weight control shows
  // under the notice (CHECKIN-1, 22D-F2). Only this view knows the failure, so
  // a reload drops it; nobody is prompted for a weight they did not enter.
  const [addMassOpen, setAddMassOpen] = useState(false);
  const [addMassBusy, setAddMassBusy] = useState(false);
  const addMassRef = useRef(false);
  const [addMassReads, setAddMassReads] = useState(0);
  // The check-in saved and today's baseline did not (WEIGH-1, 19A-F3): the
  // line says so, with a retry that writes only the baseline. Like the
  // add-weight control, only this view knows the failure; a reload drops it.
  // Tied to the check-in that failed, so it never shows under another one
  // (a new gym day's check-in made elsewhere while this view stayed open).
  const [baselineLine, setBaselineLine] = useState('');
  const [baselineFor, setBaselineFor] = useState<string | null>(null);
  const baselineLineId = useId();
  const [baselineRetry, setBaselineRetry] = useState(false);
  const [baselineBusy, setBaselineBusy] = useState(false);
  const baselineRef = useRef(false);
  const [note, setNote] = useState(draft?.note ?? '');
  const [showExtended, setShowExtended] = useState(draft?.showExtended ?? false);
  /* ONE SHORT QUESTION AT A TIME (ARRIVAL-1 PR a; the owner's "Yes, as
     mocked", 2026-12-15). Four questions of five stacked answers each were
     twenty big buttons in a column on a phone. `step` is the short question on
     screen, or summaryStep for the answers with Change and Save. A form that
     comes back with anything typed opens on the answers. `changing`: opened
     from the answers by Change, so an answer or Skip goes back to them. */
  const [step, setStep] = useState(() => (
    draft !== null && (
      Object.keys(draft.answers).length > 0 || draft.sleepHours.trim() !== ''
      || (draft.sleepOpportunityHours ?? '').trim() !== ''
      || draft.bodyMass.trim() !== '' || draft.note.trim() !== '' || draft.showExtended
    ) ? summaryStep : 0
  ));
  const [changing, setChanging] = useState(false);
  // Focus follows the step the athlete moved to (never on the first draw), so
  // a keyboard or a screen reader is on the new question, not a removed one.
  const legendRef = useRef<HTMLLegendElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const movedRef = useRef(false);
  /* A QUICK DOUBLE TAP IS ONE TAP (review of PR a). The next question's
     answers stand where the finger just was, so the second tap of a double
     tap would answer a question nobody read. A pointer click on an answer
     within SETTLE_MS of a move is ignored. A keyboard press (click detail 0)
     never is: focus has already moved off the buttons to the new question.
     Back and Skip are not held: a doubled one records nothing, and a quick
     run of Skips is how an athlete gets to Save. */
  const lastMoveRef = useRef(0);
  const settled = (event: MouseEvent<HTMLButtonElement>) => (
    event.detail === 0 || tapClock() - lastMoveRef.current >= SETTLE_MS
  );
  const countId = useId();
  useEffect(() => {
    if (!movedRef.current) return;
    movedRef.current = false;
    (step < summaryStep ? legendRef.current : headingRef.current)?.focus();
  }, [step, summaryStep]);
  const goTo = (next: number) => {
    movedRef.current = true;
    lastMoveRef.current = tapClock();
    if (next >= summaryStep) setChanging(false);
    setStep(Math.max(0, Math.min(next, summaryStep)));
  };
  const afterThisQuestion = () => (changing ? summaryStep : step + 1);
  useEffect(() => {
    // Once today's check-in is stored the workspace has cleared the draft; the
    // add-weight control edits the same fields and must not put it back, or the
    // next day's form would open with yesterday's answers (CHECKIN-1 review).
    if (today) return;
    onDraftChange?.({
      answers, sleepHours, sleepOpportunityHours, bodyMass, bodyMassUnit, note, showExtended, day: formDayRef.current,
    });
  }, [today, answers, sleepHours, sleepOpportunityHours, bodyMass, bodyMassUnit, note, showExtended, onDraftChange]);
  const [saving, setSaving] = useState(false);
  // One save per press (#1529): a ref, because two presses in one tick both
  // read the same `saving` and both got through.
  const savingRef = useRef(false);
  const [saveError, setSaveError] = useState('');

  const pick = (key: WellnessScaleKey) => (value: number) => {
    setYesterdayLine('');
    setAnswers((current) => ({ ...current, [key]: value }));
  };

  const clearForm = (keepBodyMass: boolean) => {
    setAnswers({});
    setSleepHours('');
    setSleepOpportunityHours('');
    if (!keepBodyMass) setBodyMass('');
    setNote('');
    setShowExtended(false);
    setStep(0);
    setChanging(false);
  };

  /* THE GYM DAY ENDS UNDER AN OPEN FORM (3B-F4). Checked on a timer, when the
     page comes back into view, and again at the moment of sending, because a
     hidden page's timers are paused. Answers typed and not yet sent are never
     sent as today's: they are cleared and said to be for yesterday. Returns
     true when the day moved and something typed was cleared. */
  const roll = (typed: boolean): boolean => {
    // A save already on the wire has sent what was typed: not for yesterday.
    if (savingRef.current) return false;
    const nowDay = gymDayIso(new Date()) ?? '';
    if (nowDay === formDayRef.current) return false;
    formDayRef.current = nowDay;
    setBodyMassNotice('');
    setEarlierCheckInNotice('');
    setAddMassOpen(false);
    if (!typed) return false;
    clearForm(false);
    setYesterdayLine(CHECK_IN_YESTERDAY_LINE);
    return true;
  };
  const typedNow = Object.keys(answers).length > 0 || sleepHours.trim() !== ''
    || sleepOpportunityHours.trim() !== ''
    || bodyMass.trim() !== '' || note.trim() !== '';
  const rollRef = useRef(roll);
  const typedRef = useRef(typedNow);
  useEffect(() => {
    rollRef.current = roll;
    typedRef.current = typedNow;
  });
  useEffect(() => {
    const check = () => { rollRef.current(typedRef.current); };
    const timer = window.setInterval(check, 30_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', check);
    };
  }, []);

  const handleSubmit = async () => {
    if (savingRef.current) return;
    // The day is checked at the moment of sending, not only on the timer.
    if (roll(typedNow)) {
      // The form went back to its first question: focus goes with it, not to
      // the page, since the pressed Save is gone.
      movedRef.current = true;
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setSaveError('');
    setYesterdayLine('');
    try {
      const body: Record<string, number | string> = { ...answers };
      const trimmedSleep = sleepHours.trim();
      if (trimmedSleep !== '') {
        const parsed = Number(trimmedSleep);
        if (!Number.isFinite(parsed)) {
          setSaveError('Sleep must be a number of hours, or left blank.');
          return;
        }
        body.sleep_hours = parsed;
      }
      // Hours set aside for sleep: blank is not answered and is not sent. The
      // server refuses more than one decimal with its reason, as it says.
      const trimmedOpportunity = sleepOpportunityHours.trim();
      if (trimmedOpportunity !== '') {
        const parsed = Number(trimmedOpportunity);
        if (!Number.isFinite(parsed)) {
          setSaveError('Hours set aside for sleep must be a number, or left blank.');
          return;
        }
        body.sleep_opportunity_hours = parsed;
      }
      const trimmedBodyMass = bodyMass.trim();
      if (trimmedBodyMass !== '') {
        const parsed = Number(trimmedBodyMass);
        if (!Number.isFinite(parsed)) {
          setSaveError('Body mass must be a number, or left blank.');
          return;
        }
        body.body_mass = parsed;
        body.body_mass_unit = bodyMassUnit;
      }
      const trimmedNote = note.trim();
      if (trimmedNote !== '') body.note = trimmedNote;

      const response = await fetch(`${apiBase()}/api/pilot/athlete/check-in`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!response.ok) {
        // NOTHING IS SHOWN AS SAVED UNTIL THE SERVER SAYS SO. The pain card
        // above this one carries the same rule for the same reason: an
        // optimistic "you checked in" that did not reach anyone is worse than
        // a visible failure, because the child stops trying.
        const payload = await response.json().catch(() => ({}));
        setSaveError(
          typeof payload?.error === 'string'
            ? payload.error
            : 'That was not saved. Try again, or tell a coach how you feel.',
        );
        return;
      }

      const payload = await response.json();
      setAddMassOpen('body_mass' in body && payload.body_mass_failed === true);
      setBaselineLine(payload.baseline_failed === true ? BASELINE_FAILED_LINE : '');
      setBaselineRetry(payload.baseline_failed === true);
      setBaselineFor(typeof payload.item?.check_in_id === 'string' ? payload.item.check_in_id : null);
      if ('body_mass' in body) {
        setBodyMassNotice(payload.body_mass_saved === true
          ? `Body mass saved: ${body.body_mass} ${body.body_mass_unit}.`
          : payload.body_mass_failed === true
            ? 'Your check-in is saved. Your body mass did not save. You can add it below.'
            : 'Your body mass was not saved -- one is already stored for today. Tell a coach if it is wrong.');
      }
      setEarlierCheckInNotice(payload.already_checked_in === true
        ? 'You had already said how you feel today, so what you just entered was not saved. These are your answers from earlier.'
        : '');
      // Saved: the form is empty for the next day. A weight that did not save
      // stays, because the add-weight control under the notice sends it.
      clearForm(payload.body_mass_failed === true);
      onSaved(payload.item as AthleteCheckInRecord);
    } catch {
      setSaveError('That was not saved. Try again, or tell a coach how you feel.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const addMass = async () => {
    if (!today || addMassRef.current) return;
    const parsed = Number(bodyMass.trim());
    if (bodyMass.trim() === '' || !Number.isFinite(parsed)) {
      setBodyMassNotice('Body mass must be a number.');
      return;
    }
    addMassRef.current = true;
    setAddMassBusy(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/check-in`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ check_in_id: today.check_in_id, body_mass: parsed, body_mass_unit: bodyMassUnit }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        setBodyMassNotice(typeof payload?.error === 'string' ? payload.error : 'Your body mass did not save. Try again.');
      } else if (payload.body_mass_saved === true) {
        setBodyMassNotice(`Body mass saved: ${parsed} ${bodyMassUnit}.`);
        setAddMassOpen(false);
        setAddMassReads((count) => count + 1);
      } else if (payload.body_mass_failed === true) {
        setBodyMassNotice('Your check-in is saved. Your body mass did not save. You can add it below.');
      } else {
        setBodyMassNotice('Your body mass was not saved -- one is already stored for today. Tell a coach if it is wrong.');
        setAddMassOpen(false);
      }
    } catch {
      setBodyMassNotice('Your body mass did not save. Try again.');
    } finally {
      addMassRef.current = false;
      setAddMassBusy(false);
    }
  };

  const retryBaseline = async () => {
    if (!today || baselineRef.current) return;
    baselineRef.current = true;
    setBaselineBusy(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/athlete/check-in`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ check_in_id: today.check_in_id, retry_baseline: true }),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 400) {
        // Refused (the check-in is no longer today's): said, and no button
        // that would only be refused again.
        setBaselineLine(typeof payload?.error === 'string' ? payload.error : BASELINE_FAILED_LINE);
        setBaselineRetry(false);
      } else if (!response.ok || payload.baseline_failed === true) {
        // Any other failure (a server error, an expired sign-in) is the same
        // line, and the button stays.
        setBaselineLine(BASELINE_FAILED_LINE);
      } else {
        setBaselineLine('');
        setBaselineRetry(false);
      }
    } catch {
      setBaselineLine(BASELINE_FAILED_LINE);
    } finally {
      baselineRef.current = false;
      setBaselineBusy(false);
    }
  };

  if (loading) {
    return <p className="t-data">Loading how you feel today…</p>;
  }

  /* A READ THAT FAILED KEEPS THE FORM (UXB-06). This used to replace the
     whole panel with one line and no way back, and the Floor opens on a
     Wellness check: the athlete was stuck until someone reloaded. The server
     keeps one check-in per athlete per day (already_checked_in), so the form
     cannot make a second record; an athlete who had already checked in gets
     their stored check-in back when they press it. */
  const readFailed = loadError && onRetry ? (
    <div className="alert alert--warning" role="alert">
      <span className="alert-icon" aria-hidden="true">▲</span>
      <div className="alert-body">
        <p className="alert-msg">{loadError}</p>
        <div className="alert-action">
          <button type="button" className="btn btn--ghost min-h-[var(--tap)]" onClick={onRetry}>
            Try again
          </button>
        </div>
      </div>
    </div>
  ) : null;

  if (loadError && !onRetry) {
    // Nothing to read (no athlete record): said, with no form to send.
    return (
      <div data-kept="" className={`${PANEL_RAISED_CLASS} space-y-[var(--s3)]`}>
        <h3 className="t-label">How I feel today</h3>
        <p className="t-data">{loadError}</p>
      </div>
    );
  }

  // Shown whether or not the athlete has checked in today: the history is
  // already loaded, and it is the athlete's own.
  const sleepTrend = recent.length > 0 && (
    <div data-kept="" className={PANEL_RAISED_CLASS}>
      <SleepTrend
        heading="Your sleep on recent days"
        items={recent.slice(0, 14).map((record) => ({
          checked_in_on: record.checked_in_on,
          sleep_hours: record.sleep_hours,
        }))}
      />
    </div>
  );

  if (today) {
    return (
      <div className="space-y-6 panel-settle">
        {readFailed}
        <div data-kept="" className={`${PANEL_RAISED_CLASS} space-y-[var(--s4)]`}>
          <h3 className="t-label">Saved for today</h3>
          <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>
            You said how you feel on {formatCalendarDay(today.checked_in_on)}. Your workout and tasks are open.
          </p>
          <StoredAnswers record={today} />
          {earlierCheckInNotice !== '' && (
            <p className="t-data" style={{ fontSize: 'var(--t-md)' }} role="status">{earlierCheckInNotice}</p>
          )}
          {baselineLine !== '' && baselineFor === today.check_in_id && (
            <div className="space-y-[var(--s2)]" data-testid="baseline-failed">
              <p id={baselineLineId} className="t-data" style={{ fontSize: 'var(--t-md)' }} role="status">{baselineLine}</p>
              {baselineRetry && (
                <button type="button" onClick={retryBaseline} disabled={baselineBusy} aria-describedby={baselineLineId} className="btn btn--kiosk disabled:opacity-50 disabled:grayscale">
                  {baselineBusy ? 'Saving…' : 'Try again'}
                </button>
              )}
            </div>
          )}
          {bodyMassNotice !== '' && (
            <p className="t-data" style={{ fontSize: 'var(--t-md)' }} role="status">{bodyMassNotice}</p>
          )}
          {addMassOpen && (
            <div className="space-y-[var(--s2)]">
              <label className="t-label block" htmlFor="check-in-add-body-mass">Body mass</label>
              <div className="flex gap-[var(--s2)]">
                <input
                  id="check-in-add-body-mass"
                  type="number"
                  inputMode="decimal"
                  step="0.1"
                  value={bodyMass}
                  onChange={(event) => setBodyMass(event.target.value)}
                  className="input input--kiosk"
                />
                <select
                  aria-label="Body mass unit"
                  value={bodyMassUnit}
                  onChange={(event) => setBodyMassUnit(event.target.value === 'kg' ? 'kg' : 'lb')}
                  className="input input--kiosk"
                  style={{ width: 'auto' }}
                >
                  <option value="lb">lb</option>
                  <option value="kg">kg</option>
                </select>
              </div>
              <button type="button" onClick={addMass} disabled={addMassBusy} className="btn btn--kiosk disabled:opacity-50 disabled:grayscale">
                {addMassBusy ? 'Saving…' : 'Add body mass'}
              </button>
            </div>
          )}
          <OwnBodyMass key={addMassReads} onCorrected={() => setBodyMassNotice('')} />
        </div>

        {recent.length > 1 && (
          <div className={`${PANEL_RAISED_CLASS} space-y-[var(--s3)]`}>
            <h3 className="t-label">How you felt recently</h3>
            {/* The athlete's OWN history. Never comparable across athletes,
                and deliberately no streak counter or shame framing -- the
                contract's engagement rules apply to anything built on this. */}
            {recent.slice(0, 14).map((record) => (
              <p key={record.check_in_id} className="t-data" style={{ fontSize: 'var(--t-md)' }}>
                {formatCalendarDay(record.checked_in_on)}
              </p>
            ))}
          </div>
        )}

        {sleepTrend}
      </div>
    );
  }

  // Change, beside an answer: back to its question, and from there back here.
  const change = (index: number) => {
    setChanging(true);
    goTo(index);
  };
  /* Behind Add more detail, in either look. */
  const moreDetail = (
    <>
      {newLook ? null : (
        <div className="space-y-[var(--s2)]">
          <label className="t-label block" htmlFor="check-in-sleep">
            How many hours did you sleep?
          </label>
          {/* Hours are a QUANTITY, so this is a number and not a 1-5 rating:
              giving sleep anchor text would turn something measured into
              something judged. Blank means not answered. */}
          <input
            id="check-in-sleep"
            type="number"
            inputMode="decimal"
            step="0.5"
            min={SLEEP_HOURS_TYPICAL_MIN}
            max={SLEEP_HOURS_TYPICAL_MAX}
            value={sleepHours}
            placeholder="Leave blank to skip"
            onChange={(event) => setSleepHours(event.target.value)}
            className="input input--kiosk"
          />
        </div>
      )}

      <div className="space-y-[var(--s2)]">
        <label className="t-label block" htmlFor="check-in-sleep-opportunity">
          How many hours did you have set aside for sleep?
        </label>
        {/* NUTRI-1 (D-PK74-4): the time set aside, lights out to
            wake, beside the hours slept. Hours only, no bedtime. A
            quantity, like sleep: no anchors, no target, no default.
            Blank means not answered. */}
        <input
          id="check-in-sleep-opportunity"
          type="number"
          inputMode="decimal"
          step="0.1"
          min={SLEEP_OPPORTUNITY_HOURS_MIN}
          max={SLEEP_OPPORTUNITY_HOURS_MAX}
          value={sleepOpportunityHours}
          placeholder="Leave blank to skip"
          onChange={(event) => setSleepOpportunityHours(event.target.value)}
          className="input input--kiosk"
        />
        {showSeenByLine ? <p className="t-data" data-seen-by-line="sleep_opportunity">{RECOVERY_SEEN_BY_FIELD_LINE}</p> : null}
      </div>

      <div className="space-y-[var(--s2)]">
        <label className="t-label block" htmlFor="check-in-body-mass">
          Body mass (optional)
        </label>
        {/* Stored as the same body_weight record the sparring form writes,
            so both feed the seven-day weight change. Blank means not
            answered. */}
        <div className="flex gap-[var(--s2)]">
          <input
            id="check-in-body-mass"
            type="number"
            inputMode="decimal"
            step="0.1"
            value={bodyMass}
            placeholder="Leave blank to skip"
            onChange={(event) => setBodyMass(event.target.value)}
            className="input input--kiosk"
          />
          <select
            aria-label="Body mass unit"
            value={bodyMassUnit}
            onChange={(event) => setBodyMassUnit(event.target.value === 'kg' ? 'kg' : 'lb')}
            className="input input--kiosk"
            style={{ width: 'auto' }}
          >
            <option value="lb">lb</option>
            <option value="kg">kg</option>
          </select>
        </div>
      </div>

      {EXTENDED_SCALES.map((scale) => (
        scale.key === 'fatigue' && showSeenByLine ? (
          // The line belongs to THIS answer only: one wrapper holds the question and its line, with a
          // small gap between them, so it cannot read as belonging to the question that follows.
          <div key={scale.key} className="space-y-[var(--s2)]" data-seen-by-group="fatigue">
            <ScaleQuestion
              scale={scale}
              value={answers[scale.key]}
              onPick={pick(scale.key)}
              stacked={newLook}
            />
            <p className="t-data" data-seen-by-line="fatigue">{RECOVERY_SEEN_BY_FIELD_LINE}</p>
          </div>
        ) : (
          <ScaleQuestion
            key={scale.key}
            scale={scale}
            value={answers[scale.key]}
            onPick={pick(scale.key)}
            stacked={newLook}
          />
        )
      ))}

      <div className="space-y-[var(--s2)]">
        <label className="t-label block" htmlFor="check-in-note">
          Anything else you want your coach to know?
        </label>
        <textarea
          id="check-in-note"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          rows={3}
          className="input input--kiosk"
        />
      </div>
    </>
  );

  if (newLook) {
    const place = { count: `${step + 1} of ${summaryStep}`, countId, legendRef, step: step + 1, hasBack: step > 0 || changing };
    return (
      <div className="space-y-6 panel-settle">
        {readFailed}
        <CheckInDoor headingRef={headingRef}>
          <p>
            Tell your coach how you feel. Every question is optional — you can save without
            answering any of them.
          </p>
          {yesterdayLine !== '' && <p role="status">{yesterdayLine}</p>}
          {step < MINIMAL_SCALES.length ? (
            <CheckInQuestion
              key={MINIMAL_SCALES[step].key}
              {...place}
              onBack={() => goTo(changing ? summaryStep : step - 1)}
              onSkip={() => goTo(afterThisQuestion())}
              scale={MINIMAL_SCALES[step]}
              value={answers[MINIMAL_SCALES[step].key]}
              onPick={(value, event) => {
                if (!settled(event)) return;
                pick(MINIMAL_SCALES[step].key)(value);
                goTo(afterThisQuestion());
              }}
            />
          ) : step < summaryStep ? (
            <CheckInSleep
              key="sleep"
              {...place}
              onBack={() => goTo(changing ? summaryStep : step - 1)}
              onSkip={() => goTo(afterThisQuestion())}
              value={sleepHours}
              onChange={setSleepHours}
              onHalfHour={(next, event) => { if (settled(event)) setSleepHours(next); }}
            />
          ) : (
            <>
              <CheckInAnswers
                answers={[
                  ...MINIMAL_SCALES.map((scale) => {
                    const value = answers[scale.key];
                    return { question: scale.question, words: value === undefined ? null : `${value} · ${wellnessAnchor(scale.key, value)}` };
                  }),
                  { question: SLEEP_QUESTION, words: sleepHours.trim() === '' ? null : `${sleepHours.trim()} hours` },
                ]}
                onChange={(index) => change(index)}
              />
              <button type="button" onClick={() => setShowExtended((current) => !current)} aria-expanded={showExtended}>
                {showExtended ? '− Fewer questions' : '+ Add more detail'}
              </button>
            </>
          )}
        </CheckInDoor>
        {step === summaryStep && (
          <>
            {showExtended && <div className={`${PANEL_RAISED_CLASS} space-y-[var(--s5)]`}>{moreDetail}</div>}
            <CheckInSave saving={saving} error={saveError} onSave={handleSubmit} />
          </>
        )}
        <p style={{ fontSize: 'var(--t-md)' }}>
          This is not your attendance. &ldquo;I&apos;m here&rdquo; on Today marks that.
        </p>
        {sleepTrend}
      </div>
    );
  }

  return (
    <div className="space-y-6 panel-settle">
      {readFailed}
      <div className={`locker-controls ${PANEL_RAISED_CLASS} space-y-[var(--s5)]`}>
        <h3 ref={headingRef} data-kept="" tabIndex={-1} className="t-label">How I feel today</h3>
        <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-300)' }}>
          Tell your coach how you feel. Every question is optional — you can save without
          answering any of them.
        </p>
        {yesterdayLine !== '' && (
          <p className="t-data" style={{ fontSize: 'var(--t-md)' }} role="status">{yesterdayLine}</p>
        )}

        {step < summaryStep ? (
          <div className="space-y-[var(--s3)]" data-check-in-step={step + 1}>
            <p id={countId} style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>{step + 1} of {summaryStep}</p>
            <ScaleQuestion
              key={MINIMAL_SCALES[step].key}
              scale={MINIMAL_SCALES[step]}
              value={answers[MINIMAL_SCALES[step].key]}
              onPick={(value, event) => {
                if (!settled(event)) return;
                pick(MINIMAL_SCALES[step].key)(value);
                goTo(afterThisQuestion());
              }}
              stacked
              legendRef={legendRef}
              describedBy={countId}
            />
            <div className="grid grid-cols-2 gap-[var(--s2)]">
              {/* Back goes where the athlete came from: the answers, when
                  this question was opened by Change. */}
              {step > 0 || changing ? (
                <button
                  type="button"
                  onClick={() => goTo(changing ? summaryStep : step - 1)}
                  className="btn btn--kiosk btn--ghost"
                >
                  Back
                </button>
              ) : <span />}
              <button
                type="button"
                onClick={() => goTo(afterThisQuestion())}
                className="btn btn--kiosk btn--ghost"
              >
                Skip
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* The short answers in the words picked, each with a way back to
                its question. Nothing here is sent until Save. */}
            <ul className="space-y-[var(--s3)]" data-check-in-answers="">
              {MINIMAL_SCALES.map((scale, index) => {
                const value = answers[scale.key];
                const anchor = value === undefined ? null : wellnessAnchor(scale.key, value);
                return (
                  <li key={scale.key} className="flex items-center justify-between gap-[var(--s3)]">
                    <p style={{ fontSize: 'var(--t-md)' }}>
                      {scale.question}{' '}
                      <span className="font-semibold text-[color:var(--bone-100)]">
                        {anchor === null ? 'Not answered' : `${value} · ${anchor}`}
                      </span>
                    </p>
                    <button
                      type="button"
                      aria-label={`Change: ${scale.question}`}
                      onClick={() => change(index)}
                      className="btn btn--kiosk btn--ghost shrink-0"
                      // Beside its answer, not a full-width bar under it (the
                      // legacy .btn--kiosk is width: 100%).
                      style={{ width: 'auto' }}
                    >
                      Change
                    </button>
                  </li>
                );
              })}
            </ul>

            <button
              type="button"
              onClick={() => setShowExtended((current) => !current)}
              className="btn btn--kiosk btn--ghost"
              aria-expanded={showExtended}
            >
              {showExtended ? '− Fewer questions' : '+ Add more detail'}
            </button>

            {/* Sleep and body mass sit here with the five longer questions and
                the note, one tap away (ARRIVAL-1 PR a, as mocked). */}
            {showExtended && (
              <div className="space-y-[var(--s5)] pt-[var(--s4)] border-t-2 border-[color:var(--brass-700)]">{moreDetail}</div>
            )}

            <button
              type="button"
              onClick={handleSubmit}
              disabled={saving}
              className="btn btn--main btn--kiosk disabled:opacity-50 disabled:grayscale"
            >
              {saving ? 'Saving…' : 'Save how I feel'}
            </button>

            {saveError !== '' && <p className="t-data" role="alert">{saveError}</p>}
          </>
        )}

        <p style={{ fontSize: 'var(--t-md)', color: 'var(--bone-400)' }}>
          {/* Said plainly, because the contract forbids presenting this as
              attendance and a child should know what it is and is not. */}
          This is not your attendance. &ldquo;I&apos;m here&rdquo; on Today marks that.
        </p>
      </div>

      {sleepTrend}
    </div>
  );
}

// Kept local rather than imported: AthleteWorkspace declares the same string
// as a module-private constant, and exporting it from a 3,000-line component
// to share four words would couple this file to that one's internals.
const PANEL_RAISED_CLASS = 'mat-leather--raised rounded-[var(--r-lg)] p-[var(--s5)]';

const BASELINE_FAILED_LINE = 'Your check-in is saved. Today\'s baseline did not save.';

interface OwnBodyMassRead {
  latest: { pounds: number; observed_at: string } | null;
  correctable_entries: BodyMassEntryView[];
  /** A re-read failed after a weight was shown: say so instead of keeping the old one (REREAD-3, 21D-F3). */
  checkFailed?: boolean;
  /** The first read failed, with nothing shown yet: say so, with a retry (WEIGH-1, 18I-F5, 20B-F7). */
  loadFailed?: boolean;
  /** Try again was pressed and that read has not answered yet. */
  retrying?: boolean;
}

/* The athlete's own latest weigh-in and the entries they can still correct
   (Jason 2026-10-04, "Athlete or their coach"). A failed first read says
   "Couldn't load your weight." with Try again; the weight and the correction
   controls appear once a read succeeds (WEIGH-1, 18I-F5, 20B-F7). */
function OwnBodyMass({ onCorrected }: { onCorrected: () => void }) {
  const [read, setRead] = useState<OwnBodyMassRead | null>(null);
  const path = '/api/pilot/athlete/check-in/body-mass';

  const accept = useCallback((value: unknown) => {
    const record = value as { latest?: { pounds?: unknown; observed_at?: unknown } | null; correctable_entries?: unknown } | null;
    if (!record) return setRead(null);
    const latest = record.latest && typeof record.latest.pounds === 'number' && typeof record.latest.observed_at === 'string'
      ? { pounds: record.latest.pounds, observed_at: record.latest.observed_at }
      : null;
    setRead({ latest, correctable_entries: parseBodyMassEntries(record.correctable_entries) });
  }, []);

  // Read on mount and again when the screen comes back into view, so a coach's
  // body-mass correction reaches an open panel (REREAD-1). The newest read wins.
  // Only the newest answer lands: a read begun before a correction must not
  // put the pre-correction weight back.
  const newest = useRef(0);
  // Whether any read has succeeded, even one with nothing to show.
  const loadedOnce = useRef(false);
  const lineId = useId();
  // A read that fails after a weight was shown must not leave that weight under "latest": the
  // line says it could not be checked. Until a read has succeeded, a failed read (the first, or
  // a Try again) says the weight could not be loaded. After a read that found no weight, a later
  // failure hides nothing, so it still shows nothing.
  const unchecked = useCallback(() => {
    setRead((shown) => {
      if (shown && !shown.loadFailed) return { latest: null, correctable_entries: [], checkFailed: true };
      if (loadedOnce.current) return shown;
      return { latest: null, correctable_entries: [], loadFailed: true };
    });
  }, []);
  const readAgain = useCallback(async (signal: AbortSignal) => {
    const mine = ++newest.current;
    try {
      const response = await fetch(`${apiBase()}${path}`, { method: 'GET', credentials: 'include', signal });
      if (signal.aborted || mine !== newest.current) return;
      if (!response?.ok) return unchecked();
      const payload = (await response.json()) as { body_mass?: unknown };
      if (!signal.aborted && mine === newest.current) {
        loadedOnce.current = true;
        accept(payload?.body_mass ?? null);
      }
    } catch {
      if (!signal.aborted && mine === newest.current) unchecked();
    }
  }, [accept, unchecked]);
  const readNow = useRereadOnReturn(readAgain);

  if (!read) return null;
  if (read.loadFailed) {
    return (
      <div className="space-y-[var(--s2)]" data-testid="own-body-mass">
        <p id={lineId} className="t-data" style={{ fontSize: 'var(--t-md)' }} role="status">{'Couldn\'t load your weight.'}</p>
        <button
          type="button"
          onClick={() => {
            setRead((shown) => (shown?.loadFailed ? { ...shown, retrying: true } : shown));
            readNow();
          }}
          disabled={read.retrying}
          aria-describedby={lineId}
          className="btn btn--kiosk disabled:opacity-50 disabled:grayscale"
        >
          {read.retrying ? 'Loading…' : 'Try again'}
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-[var(--s2)]" data-testid="own-body-mass">
      {read.checkFailed && (
        <p className="t-data" style={{ fontSize: 'var(--t-md)' }} role="status">
          Your latest body mass could not be checked just now.
        </p>
      )}
      {read.latest && (
        <p className="t-data" style={{ fontSize: 'var(--t-md)' }}>
          Your latest body mass: {read.latest.pounds} lb, logged {formatGymDateNumeric(read.latest.observed_at) ?? read.latest.observed_at}.
        </p>
      )}
      <BodyMassEntryList
        entries={read.correctable_entries}
        onCorrect={async (entry, value, unit) => {
          const result = await postBodyMassCorrection(path, { observation_id: entry.observation_id }, value, unit);
          if (result.ok) {
            onCorrected();
            newest.current += 1;
            if (result.payload) accept(result.payload.body_mass ?? null);
          }
          return result;
        }}
      />
    </div>
  );
}
