'use client';

// A coach chooses one option of a list, or ends the list without one (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, "Accept"
// and "Close without accepting"; slice 15c-2a). Drawn by GapOptions.tsx, and like it on no page yet.
//
// NOTHING IS ANSWERED FOR THE COACH. Each limit this option touches is beside its question, with no answer picked. Being
// past a limit stops no choice (OD-2026-10-10-004, ruling 2). When a limit changed, nothing was saved: the card reads the
// limits again, and an answer about one that changed is gone, because an answer belongs to the limit's row it was given for.
//
// ONE SAVE. Once sent, the words are locked until there is an answer, and after a lost one the very same request goes
// again with its key. So what the form shows is what was saved. It is saved as whoever read the list, or refused.
// GapOpenChoices.tsx gives a choice out with the same save (slice 15c-3b).

import Link from 'next/link';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { type Choosing, type Listed, type LookFirst, lookFirstInWords, type PastInWords } from '@/components/gapOptionsWords';
import { ask } from '@/components/GapStartDay';
import { formatGymDay } from '@/src/lib/gymTime';
import { refusalWords } from '@/src/lib/serverRefusalWords';
import { ACCEPT_REASONS, CLOSE_REASONS } from '@/src/server/pilot/improvementReasons';

type Row = Record<string, unknown>;
type LimitName = PastInWords['limit'];
export type Phase = 'open' | 'sending' | 'unanswered';
/** What the card does with an answer that is about more than this form. */
export interface CardSide {
  /** The list has its answer, or had one: no other can be given. */
  onAnswered: (line: string) => void;
  /** The sign-in, the account or the access is gone, and everything read under it goes. */
  onEnded: (line: string) => void;
  /** Reads the list again. False when it could not be read, and the one on the card is the old one. */
  readAgain: () => Promise<boolean>;
  onPhase: (phase: Phase) => void;
}

export const SMALL = 't-body text-[color:var(--bone-200)]';
/** As the start-day control beside it: readable on the page's leather, and tall enough to tap. */
export const LABEL = { color: 'var(--bone-200)' };
export const STRONG = 't-body font-semibold text-[color:var(--bone-100)]';
export const ROW = `${SMALL} flex min-h-[var(--tap)] items-center gap-[var(--s2)]`;
const SEVEN_DAYS = 'max_hard_open_sessions_per_7_days';
const ASKED_OF_A_COACH = ['heat_exposure_minutes_per_session', 'supervision'] as const;

export const ACCOUNT_CHANGED = 'The signed-in account changed. Reload.';
const SIGN_IN_ENDED = 'Your sign-in has ended. Sign in again, then reload.';
const NOT_FOUND = 'This athlete could not be found, or your access to their work has ended. Reload to check.';
const ALREADY = 'This list has its answer already, so this press saved nothing. For another choice, ask for a new list.';
/** What one kind of save says. */
export interface SaveWords { sending: string; notKnown: string; lookingAgain: string; lookFirst: string; notReadAgain: string; endedUnknown: string }
const ANSWER_WORDS: SaveWords = {
  sending: 'Saving...',
  notKnown: 'No clear answer came back, so it is not known whether this was saved. Press “Send it again” to find out. It is saved once. If that never answers, reload the page. It may have been saved.',
  lookingAgain: 'Nothing was saved yet. Reading this athlete’s limits again...',
  lookFirst: 'Nothing was saved yet. This athlete’s limits were read again. Look at what is asked here, then press again.',
  notReadAgain: 'Nothing was saved yet. This athlete’s limits have to be looked at again, and they could not be read. Press again.',
  endedUnknown: 'It is not known whether your answer to the list was saved.',
};

/** A request's own key: the same one is the same request. */
export const newKey = (what: string) => `${what}-${Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
/** What ends the card, in words; null for an answer about the request. A 404 with no code is the athlete; with one, the server's own words say what. */
export function endOf({ status, body }: { status: number; body: Row }): string | null {
  // The one 403 about the work and not about who asks: a medical restriction (medicalRestrictions.ts).
  return status === 401 ? SIGN_IN_ENDED : (status === 403 && body.code !== 'MEDICAL_RESTRICTION') || (status === 404 && body.code === undefined) ? NOT_FOUND : null;
}

/** Where a save goes, what each request carries beside the form's fields, the refusal that says to look first, and the one that says it is settled. */
export interface SaveOf { route: string; carries: () => Row; lookFirst: string; settled: { code: string; line: string }; words: SaveWords }
const answerTo = (list: Listed, how: 'accept' | 'close'): SaveOf => ({
  route: `/api/pilot/shadow/options/${how}`, carries: () => ({ draftId: list.draftId, requestKey: newKey('answer'), made_by_account_id: list.readBy }),
  lookFirst: 'IMPROVEMENT_OPTION_TO_CONFIRM', settled: { code: 'IMPROVEMENT_DRAFT_ALREADY_ANSWERED', line: ALREADY }, words: ANSWER_WORDS,
});

/** One save of one form: sent once, and sent again as it was until there is an answer. */
export function useOneSave({ route, carries, lookFirst, settled, words }: SaveOf, side: CardSide) {
  const [state, setState] = useState<{ phase: Phase; line: string }>({ phase: 'open', line: '' });
  // The request as sent, while nobody knows what became of it.
  const pending = useRef<Row | null>(null);
  const flight = useRef<AbortController | null>(null);
  const { phase } = state;
  const { onPhase } = side;
  useEffect(() => { onPhase(phase); return () => onPhase('open'); }, [onPhase, phase]);
  // RoleSessionGate hides the page with an Activity, which keeps this state: an answer it stopped is a lost one.
  useEffect(() => () => {
    flight.current?.abort();
    setState((now) => (now.phase !== 'sending' ? now : pending.current ? { phase: 'unanswered', line: words.notKnown } : { phase: 'open', line: words.notReadAgain }));
  }, [words]);

  /** The answer, when it is about this form; null when it was said already, or there is none. */
  async function send(fields: Row): Promise<{ status: number; body: Row; lookedAgain: boolean } | null> {
    const again = pending.current !== null;
    pending.current ??= { ...fields, ...carries() };
    flight.current?.abort();
    const controller = new AbortController();
    flight.current = controller;
    setState({ phase: 'sending', line: words.sending });
    const answer = await ask(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pending.current) }, controller.signal);
    if (controller.signal.aborted) return null;
    const code = answer?.body.code;
    // Sent again, it can meet the first one still at work. That refusal, or a busy server's, is not an answer about the first;
    // nor is a conflict that does not say which. And saved is only what says so.
    const aboutTheFirst = again && (answer?.status === 429 || (answer?.status === 409 && (code === undefined || code === 'IMPROVEMENT_DRAFT_TRY_AGAIN')));
    if (answer === null || answer.status >= 500 || (answer.status === 200 && answer.body.ok !== true) || aboutTheFirst) {
      setState({ phase: 'unanswered', line: words.notKnown });
      return null;
    }
    pending.current = null;
    const otherAccount = code === 'SAVE_MADE_BY_ANOTHER_ACCOUNT';
    const end = otherAccount ? ACCOUNT_CHANGED : endOf(answer);
    if (end) { side.onEnded(again ? `${end} ${words.endedUnknown}` : end); return null; }
    if (code === settled.code) { side.onAnswered(settled.line); return null; }
    if (answer.status === 200) return { ...answer, lookedAgain: false };
    if (code !== lookFirst && code !== 'IMPROVEMENT_LIMITS_STOP') {
      setState({ phase: 'open', line: refusalWords({ status: answer.status, error: answer.body.error }) });
      return { ...answer, lookedAgain: false };
    }
    setState({ phase: 'sending', line: words.lookingAgain });
    const lookedAgain = await side.readAgain();
    if (controller.signal.aborted) return null;
    setState({ phase: 'open', line: lookedAgain ? words.lookFirst : words.notReadAgain });
    return { ...answer, lookedAgain };
  }
  return { ...state, send, say: (line: string) => setState({ phase: 'open', line }) };
}

/** One tap each, none picked, and a second tap takes it off. */
function Reasons({ words, picked, onPick }: Readonly<{ words: Readonly<Record<string, string>>; picked: string | null; onPick: (code: string | null) => void }>) {
  return (
    <fieldset className="m-0 border-0 p-0">
      <legend className={SMALL}>Why, if you want to say</legend>
      <div className="flex flex-wrap gap-[var(--s2)]">
        {Object.entries(words).map(([code, label]) => (
          <button key={code} type="button" className={`btn min-h-[var(--tap)] ${picked === code ? '' : 'btn--ghost'}`} aria-pressed={picked === code} onClick={() => onPick(picked === code ? null : code)}>{label}</button>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The locked fields, the press, and what became of it. The press is not `disabled` while it sends, and the one that was pressed
 * stays and becomes "Send it again": the keyboard would lose its place.
 */
export function Form({ save, children, presses }: Readonly<{ save: { phase: Phase; line: string; send: (fields: Row) => unknown }; children: ReactNode; presses: ReadonlyArray<{ words: string; label: string; onPress: () => void }> }>) {
  const sending = save.phase === 'sending';
  const unanswered = save.phase === 'unanswered';
  const [pressed, setPressed] = useState(0);
  return (
    <div className="space-y-[var(--s2)]">
      <fieldset disabled={save.phase !== 'open'} className="m-0 space-y-[var(--s2)] border-0 p-0">{children}</fieldset>
      <div className="flex flex-wrap gap-[var(--s2)]">
        {presses.map(({ words, label, onPress }, at) => (unanswered && at !== pressed ? null : (
          <button key={words} type="button" className="btn" aria-disabled={sending} aria-label={unanswered ? undefined : label} onClick={() => { if (sending) return; setPressed(at); if (unanswered) void save.send({}); else onPress(); }}>
            {unanswered ? 'Send it again' : words}
          </button>
        )))}
      </div>
      <p role="status" className={SMALL}>{save.line}</p>
    </div>
  );
}

export type Answer = 'fits' | 'does_not_fit' | 'confirmed';
/** What this option asks of the coach now: from the list while a limit is the one it was made with, and from the last refusal. */
function questionsOf(list: Listed, { past, noSevenDayNumber }: Choosing, look: LookFirst | null) {
  const rowOf = (limit: LimitName) => list.limitsNow[limit].row;
  const isSet = (limit: LimitName) => !['not_set', 'not_read'].includes(rowOf(limit));
  // A limit set again after the refusal too is another one: the next press asks about it.
  const fromRefusal = (look?.past ?? []).filter(({ limit }) => look?.limitRows[limit] === rowOf(limit));
  const fromList = past.filter(({ limit }) => isSet(limit) && !list.changed.includes(limit) && !fromRefusal.some((each) => each.limit === limit));
  const inForce = ASKED_OF_A_COACH.filter(isSet);
  return {
    seen: [...fromList, ...fromRefusal] as PastInWords[],
    fits: list.athleteIsMinor ? inForce : [],
    // An adult's are read, not asked about (design section 6).
    shown: list.athleteIsMinor ? [] : inForce,
    withoutNumber: list.athleteIsMinor && rowOf(SEVEN_DAYS) === 'not_set' && (noSevenDayNumber || look?.noSevenDayNumber === true),
  };
}

export function ChooseForm({ list, title, about, choosing, side }: Readonly<{ list: Listed; title: string; about: string; choosing: Choosing; side: CardSide }>) {
  const id = useId();
  const save = useOneSave(answerTo(list, 'accept'), side);
  const [work, setWork] = useState(`Work on ${about} with ${title}.`);
  const [expect, setExpect] = useState(`Better readings on ${about}.`);
  const [reason, setReason] = useState<string | null>(null);
  const [look, setLook] = useState<LookFirst | null>(null);
  // By the limit and the row it was answered for, so an answer never counts for a limit that was set again.
  const [answers, setAnswers] = useState<Readonly<Record<string, Answer | undefined>>>({});
  const at = (limit: LimitName) => JSON.stringify([limit, list.limitsNow[limit].row]);
  const put = (limit: LimitName, answer: Answer | undefined) => setAnswers((now) => ({ ...now, [at(limit)]: answer }));
  const { seen, fits, shown, withoutNumber } = questionsOf(list, choosing, look);
  const asked = [...seen.map(({ limit }) => limit), ...fits, ...(withoutNumber ? [SEVEN_DAYS] as const : [])];

  async function choose() {
    if (work.trim() === '' || expect.trim() === '') { save.say('Write what you will work on and what you expect from it first.'); return; }
    if (asked.some((limit) => answers[at(limit)] === undefined)) { save.say('Answer each limit above first. Nothing was sent.'); return; }
    const answer = await save.send({
      option: choosing.option, limitRows: Object.fromEntries(Object.entries(list.limitsNow).map(([limit, { row }]) => [limit, row])),
      confirmations: [...seen.map(({ limit }) => limit), ...fits].map((limit) => ({ limit, answer: answers[at(limit)] })),
      withoutSevenDayNumber: withoutNumber, recommendationText: work, expectedOutcome: expect, reason,
    });
    return settle(answer);
  }
  function settle(answer: Awaited<ReturnType<typeof save.send>>) {
    if (answer?.status === 200) {
      const day = formatGymDay(String(answer.body.acceptedOn));
      side.onAnswered(`${answer.body.created === false ? 'This was saved already. ' : ''}Chosen${day ? ` on ${day}` : ''}: ${title}. Nothing has been given out yet. It is under “Chosen, not given out yet”, above the gaps.`);
    } else if (answer?.lookedAgain) {
      const now = lookFirstInWords(answer.body);
      if (!now) return;
      // The refusal leaves out a limit that was answered. It is still asked about, with its answer, while it is the same one.
      setLook((before) => ({ ...now, past: [...(before?.past ?? []).filter(({ limit }) => before?.limitRows[limit] === now.limitRows[limit] && !now.past.some((each) => each.limit === limit)), ...now.past] }));
      // A limit that was set and ended is "not set" again, and what was answered before that is not about now.
      setAnswers((given) => Object.fromEntries(Object.entries(given).filter(([key]) => !now.changed.includes(JSON.parse(key)[0]))));
    }
  }

  const tick = (limit: LimitName, words: string, about: string) => (
    <label className={ROW}>
      <input type="checkbox" aria-describedby={about} checked={answers[at(limit)] === 'confirmed'} onChange={(event) => put(limit, event.target.checked ? 'confirmed' : undefined)} />
      {words}
    </label>
  );
  return (
    <Form save={{ ...save, send: async (fields) => settle(await save.send(fields)) }} presses={[{ words: 'Save this choice', label: `Save this choice: ${title}`, onPress: () => void choose() }]}>
      {choosing.stops.length > 0 ? <p className={STRONG}>Before it can be given out</p> : null}
      {choosing.stops.map((words) => <p key={words} className={SMALL}>{words}</p>)}
      <div className="field">
        <label className="t-label" style={LABEL} htmlFor={`${id}-work`}>What you will work on</label>
        <textarea id={`${id}-work`} className="input" rows={2} maxLength={4000} value={work} onChange={(event) => setWork(event.target.value)} />
      </div>
      <div className="field">
        <label className="t-label" style={LABEL} htmlFor={`${id}-expect`}>What you expect from it</label>
        <textarea id={`${id}-expect`} className="input" rows={2} maxLength={2000} value={expect} onChange={(event) => setExpect(event.target.value)} />
      </div>
      {look && look.changed.length > 0 ? <p className={STRONG}>Changed since you looked</p> : null}
      {look?.changed.map((limit) => <p key={limit} className={SMALL}>{list.limitsNow[limit].text}</p>)}
      {choosing.notCompared && !look ? <p className={SMALL}>Its contact level is compared with this athlete’s contact limits when you save. If it goes over one, you are asked first.</p> : null}
      {shown.map((limit) => <p key={limit} className={SMALL}>{list.limitsNow[limit].text}. The app cannot check this option against it.</p>)}
      {seen.map(({ limit, words }) => <div key={limit}><p className={STRONG}>It goes over a limit a coach set</p><p id={`${id}-${limit}`} className={SMALL}>{words}</p>{tick(limit, 'I have seen this', `${id}-${limit}`)}</div>)}
      {fits.map((limit) => (
        <fieldset key={limit} className="m-0 border-0 p-0">
          <legend className={SMALL}>{list.limitsNow[limit].text}. Does this option fit it?</legend>
          {([['fits', 'It fits'], ['does_not_fit', 'It does not fit']] as const).map(([answer, words]) => (
            <label key={answer} className={ROW}>
              <input type="radio" name={`${id}-${limit}`} checked={answers[at(limit)] === answer} onChange={() => put(limit, answer)} />
              {words}
            </label>
          ))}
        </fieldset>
      ))}
      {withoutNumber ? (
        <div>
          <p id={`${id}-number`} className={SMALL}>No number of hard or open sessions in any 7 days is set for this athlete, who is under 18. <Link className="underline" href={list.limitsNow[SEVEN_DAYS].href!}>Where it is set</Link></p>
          {tick(SEVEN_DAYS, 'Go on without that number', `${id}-number`)}
        </div>
      ) : null}
      <Reasons words={ACCEPT_REASONS} picked={reason} onPick={setReason} />
      <p className={SMALL}>Choosing ends this list. For another option you ask for a new list.</p>
    </Form>
  );
}

const CLOSED = { none: 'None of these', something_else: 'Something else' } as const;
export function CloseForm({ list, side }: Readonly<{ list: Listed; side: CardSide }>) {
  const save = useOneSave(answerTo(list, 'close'), side);
  const [reason, setReason] = useState<string | null>(null);
  async function close(fields: Row) {
    const answer = await save.send(fields);
    if (answer?.status !== 200) return;
    const day = formatGymDay(String(answer.body.closedOn));
    const as = answer.body.closedAs === 'none' ? CLOSED.none : CLOSED.something_else;
    side.onAnswered(`${answer.body.created === false ? 'This was saved already. ' : ''}This list was closed${day ? ` on ${day}` : ''}: ${as.toLowerCase()}. Nothing was given out.`);
  }
  return (
    <Form save={{ ...save, send: close }} presses={(Object.keys(CLOSED) as Array<keyof typeof CLOSED>).map((closedAs) => ({ words: CLOSED[closedAs], label: `Close this list: ${CLOSED[closedAs].toLowerCase()}`, onPress: () => void close({ closedAs, reason }) }))}>
      <Reasons words={CLOSE_REASONS} picked={reason} onPick={setReason} />
      <p className={SMALL}>If “Pick another drill” has the drill you want, use that. “Something else” is for other work. Closing ends this list.</p>
    </Form>
  );
}
