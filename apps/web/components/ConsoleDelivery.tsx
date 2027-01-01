'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { apiBase } from '@/lib/apiBase';
import { formatCalendarDay } from '@/lib/calendarDay';
import { executionOptionError } from '@/src/shared/executionOption';
import { saveQueueGeneration, sayOnPage } from '@/src/lib/saveQueue';
import {
  NotKnownNote, OptionPicker, nameOf, optionOf, readDrill, recordSentLine, UNFINISHED, Unread, useDeliveryLibrary, type Level, type LibraryItem,
} from '@/components/ExecutionDelivery';
import {
  CLOSES_ON, UNFINISHED_PICK, deliveryBody, nothingToSend, notKnownWords, notSavedWords, readSaveAnswer, refusalOf, sameOption,
  type DeliveryLevel, type DeliveryOption, type DeliveryRecord,
} from '@/components/executionDeliveryRequest';

// WHICH DRILL OR WORKOUT, AND THIS CLASS AS ITS DAY, from the live console (slice 10; GO 8281109116, 8281217451). Under a piece
// of work logged in this class, as The Work records it: the same request (deliveryBody), and The Work's own words for a save
// whose answer is not known and for a refusal. Only what the coach taps is sent. Nothing about the athlete is shown beyond the
// log panel's line.

/** A logged record as the run's list reads it: what Record needs. None of it is shown. */
export interface ConsoleRecord extends DeliveryRecord {
  status?: string;
  adherence?: string | null;
}
/** A step of tonight's plan, as the console reads it. */
export interface PlanStep { block_id: string; drill_id: string | null; scale_level: DeliveryLevel | null }

type DrillRead = 'reading' | 'failed' | { item: LibraryItem; levels: Level[] };
/** A plan suggestion names itself; a pick from the library is named by the library's list. */
type Pick = { option: DeliveryOption; named: LibraryItem[] | 'library' } | typeof UNFINISHED | undefined;

export function useConsoleDelivery({ account, plan, currentId, classDay, reread, away, offPanel }: {
  /** Who the log panel is read as; null while not known. `plan` is null until tonight's plan is read, and 'none' for a session
   *  with no script, which has no plan to say anything about. `away`: the run is not live, so the notes show outside the guard.
   *  `offPanel`: the log's own rule for words nobody would see there, a finish kept or the panel closed (8288131910). */
  account: number | null; plan: readonly PlanStep[] | null | 'none'; currentId: string | null; classDay: string; reread: () => void; away: boolean;
  offPanel: () => boolean;
}) {
  const [forAccount, setForAccount] = useState(account);
  // The record as the form opened on it, always (The Work's rule): a later read does not change what Record adds to.
  const [base, setBase] = useState<ConsoleRecord | null>(null);
  const [pick, setPick] = useState<Pick>(undefined);
  const [day, setDay] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [said, setSaid] = useState<{ id: string; about: string; words: string; done?: boolean } | null>(null);
  // A record as its last save answered, while the list's read still holds a version that save stood on, or one before it (The
  // Work shows the saved row).
  const [saved, setSaved] = useState<Record<string, { older: (string | undefined)[]; record: ConsoleRecord }>>({});
  // `label` names the work for the page's list, no athlete; `sentIn` is the save queue's generation when it was sent.
  const [notes, setNotes] = useState<Array<{ key: number; id: string; about: string; label: string; sentIn: number; words: string }>>([]);
  const [drills, setDrills] = useState<Record<string, DrillRead>>({});
  const [busy, setBusy] = useState(false);
  // The panel was emptied for another person (or the same one, signed in again): nothing picked, said or read stays.
  if (forAccount !== account) {
    setForAccount(account);
    setBase(null);
    setSaid(null);
    setNotes([]);
    setDrills({});
    setSaved({});
  }
  const accountNow = useRef(account);
  // Before any answer can land after the emptied panel is drawn.
  useLayoutEffect(() => { accountNow.current = account; }, [account]);
  const sending = useRef(false);
  // A save on its way, or a note not yet checked, keeps the console as typed words do (the save model, 8258238934).
  const notesNow = useRef(notes);
  useLayoutEffect(() => { notesNow.current = notes; }, [notes]);
  // Changed at once, not at the next draw: a console that goes before then, or is read as holding nothing, would lose it.
  const putNotes = useCallback((next: typeof notes) => { notesNow.current = next; setNotes(next); }, []);
  const holds = useCallback(() => sending.current || notesNow.current.length > 0, []);
  // Once the console has gone (the class ended, here or elsewhere, or the screen was closed), its notes, and any answer that
  // lands after, are said in the page's list (8287661779; 8287751562).
  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
      for (const one of notesNow.current) sayOnPage({ label: one.label, words: one.words, known: false, note: true }, one.sentIn);
      // The hand-off takes them: a page hidden, not removed (RoleSessionGate's Activity), keeps its state (8288889977).
      putNotes([]);
    };
  }, [putNotes]);
  const noteKey = useRef(0);
  const library = useDeliveryLibrary([]);

  // THE PLAN'S OWN ORDER, the current step first. It is not a ranking: never sort these by result, or by anything a record
  // holds (Overwatch 8281217451, 3).
  const planned = Array.isArray(plan) ? plan : [];
  const steps = [...planned.filter((step) => step.block_id === currentId), ...planned.filter((step) => step.block_id !== currentId)]
    .flatMap((step) => (step.drill_id ? [{ drill_id: step.drill_id, level: step.scale_level }] : []));
  const ids = [...new Set(steps.map((step) => step.drill_id))];
  const found = Object.values(drills).flatMap((one) => (typeof one === 'object' ? [one.item] : []));
  const offers = new Map<string, { label: string; option: DeliveryOption; item: LibraryItem }>();
  const cannot = new Set<string>();
  for (const step of steps) {
    const drill = drills[step.drill_id];
    if (typeof drill !== 'object') continue;
    // The step's level when the drill has it; otherwise each of the drill's levels.
    const levels = step.level && drill.levels.some((one) => one.scale_level === step.level) ? [step.level] : drill.levels.map((one) => one.scale_level);
    // Only what the server's own check takes (Overwatch 8283854445, 1).
    const recordable = levels.filter((level) => executionOptionError(optionOf(drill.item, level)) === null);
    if (recordable.length === 0) cannot.add(step.drill_id);
    for (const level of recordable) {
      if (!offers.has(`${step.drill_id} ${level}`)) {
        offers.set(`${step.drill_id} ${level}`, { label: `${nameOf(drill.item, found)}, version ${drill.item.version}, level ${level}`, option: optionOf(drill.item, level), item: drill.item });
      }
    }
  }
  const unread = ids.filter((id) => drills[id] === 'failed');

  // Only the drills tonight's plan names are read by id. That read also returns a drill hidden since #3144, offered here
  // because the plan names it: it is what was trained (Overwatch 8281217451; 8283854445, 2). The picker's list has none.
  const readPlanDrills = useCallback((which: readonly string[]) => {
    const sentFor = account;
    for (const id of which) {
      setDrills((all) => ({ ...all, [id]: 'reading' }));
      // readDrill throws for a drill with no levels too: that is said with the unread ones.
      void readDrill(id).then((answer): DrillRead => answer, (): DrillRead => 'failed')
        .then((answer) => { if (accountNow.current === sentFor) setDrills((all) => ({ ...all, [id]: answer })); });
    }
  }, [account]);
  // Read once a form is open, and again for a step the plan gains while it is.
  const toRead = base ? JSON.stringify(ids.filter((id) => drills[id] === undefined)) : '[]';
  useEffect(() => {
    const which = JSON.parse(toRead) as string[];
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (which.length > 0) readPlanDrills(which);
  }, [toRead, readPlanDrills]);
  const open = (record: ConsoleRecord) => {
    setBase(record);
    setPick(undefined);
    setDay(false);
    setBrowsing(false);
    setSaid(null);
  };

  const record = async (at: ConsoleRecord, about: string, label: string) => {
    if (sending.current) return;
    const id = at.execution_id;
    const say = (words: string, done = false) => setSaid({ id, about, words, done });
    if (pick === UNFINISHED) return say(UNFINISHED_PICK);
    const added = day ? [classDay] : [];
    const body = deliveryBody(at, pick?.option ?? null, added);
    if (!body) return say(nothingToSend(at));
    sending.current = true;
    setBusy(true);
    // What was said before this send is not about its answer.
    setSaid(null);
    const sentFor = account;
    const sentIn = saveQueueGeneration();
    try {
      const answer = await readSaveAnswer(await fetch(`${apiBase()}/api/pilot/coach/intervention-executions`, {
        method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }).catch(() => null));
      // Another person is signed in by now: this answer is not theirs to see.
      if (accountNow.current !== sentFor) return;
      const refused = answer.kind === 'refused' ? answer : null;
      // A plan pick by its own drill first, then tonight's drills as read now, for a name two of them share.
      const sent = () => recordSentLine(body.option, added, pick?.named === 'library' ? library.items : [...(pick?.named ?? []), ...found]);
      // Off the panel (the console gone, a finish kept, the panel closed), what the coach must see is said once, in the page's
      // list; a clean save says nothing there, as a log's does. What the panel keeps for its next opening stays as it is.
      const off = !onPage.current || offPanel();
      if (off && refused) sayOnPage({ label, words: CLOSES_ON.includes(refused.code ?? '') ? notSavedWords(refusalOf(refused), sent()) : refused.error, known: true }, sentIn);
      else if (off && answer.kind !== 'saved') sayOnPage({ label, words: notKnownWords(sent()), known: false, note: true }, sentIn);
      if (!onPage.current) return;
      if (refused && !CLOSES_ON.includes(refused.code ?? '')) return off ? undefined : say(refused.error);
      setBase(null);
      // Saved, or already held: either way the record holds what was sent. ("Unchanged" does not come back to a body built
      // from the record as the form opened on it: the server checks its version first.)
      if (answer.kind === 'saved') {
        say('Recorded.', true);
        const item = answer.item as ConsoleRecord | undefined;
        if (item?.execution_id === id) setSaved((all) => ({ ...all, [id]: { older: [...(all[id]?.older ?? []), at.row_version], record: item } }));
      } else if (!off) {
        if (refused) say(notSavedWords(refusalOf(refused), sent()));
        else putNotes([...notesNow.current, { key: ++noteKey.current, id, about, label, sentIn, words: notKnownWords(sent()) }]);
      }
      // Read once; a list that cannot be read says so in the panel, as it always has.
      reread();
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const noteOf = (one: (typeof notes)[number]) => (
    <NotKnownNote key={one.key} noteKey={one.key} about={one.about} words={one.words} busy={busy}
      onChecked={() => putNotes(notesNow.current.filter((other) => other.key !== one.key))} />
  );
  const saidOf = (words: NonNullable<typeof said>, named = false) => (
    <p role={words.done ? 'status' : 'alert'} className="t-body">{named ? `${words.about}: ${words.words}` : words.words}</p>
  );
  const form = (at: ConsoleRecord, about: string, label: string) => {
    const notDelivered = at.adherence === 'not_delivered';
    const chosen = (option: DeliveryOption) => typeof pick === 'object' && pick.named !== 'library' && sameOption(pick.option, option);
    return (
      <fieldset disabled={busy} className="m-0 min-w-0 space-y-[var(--s2)] border-0 p-0">
        {at.option ? <p className="t-body">A drill or workout is recorded. Change it with Correct record on The Work.</p>
          : browsing ? (
            <>
              <OptionPicker idPrefix={`console-${at.execution_id}`} library={library} busy={busy}
                onPick={(option) => setPick(option === UNFINISHED ? UNFINISHED : option && { option, named: 'library' })} />
              {plan !== 'none' && <button type="button" className="btn btn--ghost" onClick={() => { setBrowsing(false); setPick(undefined); }}>Back to tonight&apos;s plan</button>}
            </>
          ) : (
            <>
              {offers.size > 0 && (
                <fieldset>
                  <legend className="t-label">In tonight&apos;s plan</legend>
                  <div className="flex flex-wrap gap-[var(--s2)]">
                    {[...offers].map(([key, offer]) => (
                      <button key={key} type="button" className={chosen(offer.option) ? 'btn' : 'btn btn--ghost'} aria-pressed={chosen(offer.option)}
                        onClick={() => setPick(chosen(offer.option) ? undefined : { option: offer.option, named: [offer.item] })}>{offer.label}</button>
                    ))}
                  </div>
                </fieldset>
              )}
              {ids.some((id) => drills[id] === 'reading') && <p className="t-body">Reading the drills in tonight&apos;s plan…</p>}
              {unread.length > 0 && (
                <Unread words={unread.length === 1 ? "A drill in tonight's plan could not be read, or has no levels in the library." : `${unread.length} drills in tonight's plan could not be read, or have no levels in the library.`} again="Read it again"
                  busy={busy} retry={() => readPlanDrills(unread)} />
              )}
              {cannot.size > 0 && <p className="t-body">{cannot.size === 1 ? 'A drill' : `${cannot.size} drills`} in tonight&apos;s plan cannot be recorded from here.</p>}
              {plan === null ? <p className="t-body">Tonight&apos;s plan is not read.</p> : plan !== 'none' && ids.length === 0 && <p className="t-body">Tonight&apos;s plan names no drill.</p>}
              <button type="button" className="btn btn--ghost" onClick={() => { setBrowsing(true); setPick(undefined); library.refresh(); }}>Another drill or workout</button>
            </>
          )}
        {/* Work recorded as not delivered has no session days. Other days are added on The Work. */}
        {!notDelivered && ((at.delivered_session_days ?? []).includes(classDay) ? <p className="t-body">This class is recorded.</p> : (
          <button type="button" className={day ? 'btn' : 'btn btn--ghost'} aria-pressed={day} onClick={() => setDay((on) => !on)}>
            This class, {formatCalendarDay(classDay)}
          </button>
        ))}
        <div className="flex flex-wrap gap-[var(--s2)]">
          <button type="button" className="btn" onClick={() => void record(at, about, label)}>{busy ? 'Recording…' : 'Record'}</button>
          <button type="button" className="btn btn--ghost" onClick={() => setBase(null)}>Cancel</button>
        </div>
      </fieldset>
    );
  };

  return {
    holds,
    /** Under one logged item: "Drill and day" or its form, and what its last Record left. A log the list has not returned: nothing. */
    controlsFor(listed: ConsoleRecord | undefined, about: string, work: string): ReactNode {
      if (!listed) return null;
      const id = listed.execution_id;
      const kept = saved[id];
      const item = kept && kept.older.includes(listed.row_version) ? kept.record : listed;
      const openHere = base?.execution_id === id ? base : null;
      // Closed work, or nothing left that the console could add: no button.
      const offered = item.status === 'in_progress'
        && (!item.option || (item.adherence !== 'not_delivered' && !(item.delivered_session_days ?? []).includes(classDay)));
      const words = said?.id === id ? said : null;
      const mine = away ? [] : notes.filter((one) => one.id === id);
      return (
        <>
          {offered && !openHere && <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => open(item)}>Drill and day</button>}
          {(openHere || words || mine.length > 0) && (
            <div className="basis-full space-y-[var(--s2)]">
              {mine.map(noteOf)}
              {words && saidOf(words)}
              {openHere && form(openHere, about, `Drill and day: ${work}`)}
            </div>
          )}
        </>
      );
    },
    /** The notes and words whose work the list does not hold now: over the list, named, so none is lost from sight. */
    notListed: (listed: readonly string[]) => [
      ...notes.filter((one) => !away && !listed.includes(one.id)).map(noteOf),
      said && !listed.includes(said.id) ? <div key="said">{saidOf(said, true)}</div> : null,
    ],
    /** While the run is not live: every note, outside the guard, where "I've checked it" acts on the note, not the run. */
    away: () => (away ? notes.map(noteOf) : null),
  };
}
