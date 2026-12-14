'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { apiBase } from '@/lib/apiBase';
import { useRereadOnReturn } from '@/components/useRereadOnReturn';
import { formatGymTimeOfDay } from '@/src/lib/gymTime';
import { type ClassChoice, type TieableClassView, defaultClassChoice, instantMs } from '@/src/shared/sessionClassChoice';

// Which class a session is for (D4, OD-2026-10-21-002): today's classes the coach may tie, plus
// "No class (open gym)". Until the coach picks, it shows the default (the one class under way, or
// no class when there is none today; otherwise nothing, and the coach must pick:
// sessionClassChoice.ts), worked out again every 30 seconds so a page left open does not keep a
// class that has ended. A class another live session already runs is shown but cannot be picked.
// Wording PROPOSED.
//
// LIVECLASS-1: the list is read again when the page is shown again (useRereadOnReturn) and with the
// button beside it, so a class another coach has since finished can be picked. While a read runs, or
// when it fails, the list on screen stays and a line says so. A choice made on screen (by the coach,
// or by the page, as a ?class= link does) stays, unless that class is now held by another session or
// gone from today's list; then it is cleared and the screen says so. While Start (or a tie) is being
// sent (`holding`), a list that lands changes nothing.

export function classTimes(item: Pick<TieableClassView, 'start_at' | 'end_at'>): string {
  const start = formatGymTimeOfDay(new Date(instantMs(item.start_at)));
  const end = formatGymTimeOfDay(new Date(instantMs(item.end_at)));
  return start && end ? `${start}-${end}` : '';
}

/** Today's classes the caller may tie. Gives up after 8 seconds, so a start is never held by a slow read. */
export async function fetchTieableClasses(signal?: AbortSignal): Promise<TieableClassView[]> {
  return (await readTieableClasses(signal)) ?? [];
}

/** The same read as it came: undefined when a 2xx carried no list at all. */
async function readTieableClasses(signal?: AbortSignal): Promise<TieableClassView[] | undefined> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  const stop = () => controller.abort();
  signal?.addEventListener('abort', stop);
  try {
    const response = await fetch(`${apiBase()}/api/pilot/session-scripts/runs?classes=today`, {
      credentials: 'include',
      signal: controller.signal,
    });
    if (!response.ok) throw new Error('classes');
    const classes = ((await response.json()) as { classes?: unknown }).classes;
    if (classes !== undefined && !Array.isArray(classes)) throw new Error('classes');
    return classes as TieableClassView[] | undefined;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

/** What the picker knows when it reports a choice: whether the coach picked it, and the list it came from. */
export interface ClassChoiceInfo {
  readonly picked: boolean;
  readonly classes: readonly TieableClassView[];
}

export const CLASSES_REREAD_FAILED = "Today's classes could not be read again. This list may be out of date.";

export default function SessionClassPicker({
  value,
  onChange,
  name = 'session-class',
  mode = 'start',
  holding = false,
}: {
  readonly value: ClassChoice;
  readonly onChange: (choice: ClassChoice, info: ClassChoiceInfo) => void;
  readonly name?: string;
  /** 'start': a session about to start; 'tie': a live session being tied. Only the wording differs. */
  readonly mode?: 'start' | 'tie';
  /** True while Start (or a tie) is being sent: a list read now does not change the choice under it. */
  readonly holding?: boolean;
}) {
  const [classes, setClasses] = useState<TieableClassView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [picked, setPicked] = useState(false);
  // A read again (not the first): running, or failed with the last list still shown.
  const [reread, setReread] = useState<'idle' | 'reading' | 'failed'>('idle');
  // Said when a re-read takes away the class that was chosen.
  const [lostWords, setLostWords] = useState('');
  const rereading = useRef(false);
  // The default this picker last reported itself. A choice on screen that is not it was made by the
  // coach or by the page (a ?class= link), and counts as chosen.
  const lastDefault = useRef<ClassChoice | 'none'>('none');
  const latest = useRef({ value, onChange, picked, holding, classes });
  useEffect(() => {
    latest.current = { value, onChange, picked, holding, classes };
  });

  const read = useCallback(async (signal: AbortSignal) => {
    const first = latest.current.classes === null;
    if (!first) {
      if (latest.current.holding) {
        // Nothing is read while Start (or a tie) is being sent; a read this one replaced says nothing more.
        rereading.current = false;
        setReread('idle');
        return;
      }
      rereading.current = true;
      setReread('reading');
    }
    // A 2xx without the list it promised is not an empty day: the picker counts it as a failed read.
    const list = (await readTieableClasses(signal).catch(() => null)) ?? null;
    if (signal.aborted) return;
    rereading.current = false;
    const { value: shown, onChange: report, picked: coachPicked, holding: sending, classes: before } = latest.current;
    const say = (choice: ClassChoice, chosen: boolean, from: readonly TieableClassView[]) => {
      if (!chosen) lastDefault.current = choice;
      report(choice, { picked: chosen, classes: from });
    };
    if (list === null) {
      if (first) {
        // Nothing to tie to that can be shown: open gym, and the screen says so.
        setFailed(true);
        setClasses([]);
        say(null, false, []);
      } else {
        setReread('failed');
      }
      return;
    }
    setReread('idle');
    // A read again that lands while Start (or a tie) is being sent changes nothing under it. The first
    // read is never dropped: without it there is no list at all.
    if (sending && !first) return;
    setFailed(false);
    setClasses(list);
    if (first) {
      say(defaultClassChoice(list, Date.now()), false, list);
      return;
    }
    if (typeof shown === 'string') {
      const now = list.find((item) => item.class_id === shown);
      if (!now || now.held_by_other_session) {
        const title = now?.title ?? before?.find((item) => item.class_id === shown)?.title ?? 'The class you chose';
        setLostWords(now
          ? `${title} is now run by another live session. Choose again.`
          : `${title} is no longer on today's list. Choose again.`);
        setPicked(true);
        say(undefined, true, list);
        return;
      }
    }
    const chosen = coachPicked || (shown !== undefined && shown !== lastDefault.current);
    if (chosen) say(shown, true, list);
    else say(defaultClassChoice(list, Date.now()), false, list);
  }, []);
  const reload = useRereadOnReturn(read);

  // Until the coach picks, the default follows the clock.
  useEffect(() => {
    if (picked || !classes) return undefined;
    const timer = setInterval(() => {
      const choice = defaultClassChoice(classes, Date.now());
      lastDefault.current = choice;
      onChange(choice, { picked: false, classes });
    }, 30_000);
    return () => clearInterval(timer);
  }, [picked, classes, onChange]);

  if (classes === null) return <p className="t-body text-[color:var(--bone-300)]">Loading today&apos;s classes...</p>;

  const pick = (choice: ClassChoice) => {
    setPicked(true);
    setLostWords('');
    onChange(choice, { picked: true, classes });
  };
  const readAgainHeld = reread === 'reading' || holding;

  return (
    <fieldset className="space-y-[var(--s2)]">
      <legend className="t-label">{mode === 'tie' ? 'Which class is this session running?' : 'Which class is this session for?'}</legend>
      {/* aria-disabled, not disabled: the button keeps focus while its read runs. */}
      <button
        type="button"
        className="btn btn--ghost"
        aria-disabled={readAgainHeld}
        onClick={() => {
          if (rereading.current || readAgainHeld) return;
          reload();
        }}
      >
        Read today&apos;s classes again
      </button>
      {lostWords && <p role="status" className="t-body text-[color:var(--brass-300)]">{lostWords}</p>}
      {!failed && classes.length === 0 && (
        <p className="t-body text-[color:var(--bone-300)]">You have no class on the schedule today.</p>
      )}
      {classes.map((item) => (
        <label key={item.class_id} className="flex min-h-[var(--tap)] items-center gap-[var(--s2)]">
          <input
            type="radio"
            name={name}
            checked={value === item.class_id}
            disabled={item.held_by_other_session}
            onChange={() => pick(item.class_id)}
          />
          <span className="t-body">
            {item.title}
            {classTimes(item) ? `, ${classTimes(item)}` : ''}
            {item.held_by_other_session ? ' (another live session is running it)' : ''}
          </span>
        </label>
      ))}
      {mode === 'start' && (
        <label className="flex min-h-[var(--tap)] items-center gap-[var(--s2)]">
          <input
            type="radio"
            name={name}
            checked={value === null}
            onChange={() => pick(null)}
            // Shown already chosen (the first read failed, or no class today): a tap on it is still the
            // coach's own choice, and a later list keeps it. A checked radio fires no change of its own.
            onClick={() => { if (value === null && !picked) pick(null); }}
          />
          <span className="t-body">No class (open gym)</span>
        </label>
      )}
      {/* One live region, always there, under the list, so a screen reader hears each change of it (OVERWATCH
          on #2783). aria-live rather than role="status": the pages around the picker keep their one status. */}
      <p aria-live="polite" aria-atomic="true" data-testid="classes-read-line" className="t-body text-[color:var(--bone-300)]">
        {reread === 'reading'
          ? "Reading today's classes..."
          : failed
            ? mode === 'tie'
              ? "Today's classes could not be loaded. Try again in a moment."
              : "Today's classes could not be loaded, so this session starts without a class."
            : reread === 'failed'
              ? CLASSES_REREAD_FAILED
              : ''}
      </p>
      {mode === 'start' && value === undefined && (
        <p className="t-body text-[color:var(--brass-300)]">Choose the class, or No class, to start.</p>
      )}
    </fieldset>
  );
}
