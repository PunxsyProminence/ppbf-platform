'use client';

// "Chosen, not given out yet" (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2, "Issue"; slice 15c-3b): one list for the athlete
// of what was chosen from a list of options and has not been given out, each with the press that gives it out, and of what
// was given out, is still open, and has no work logged under its
// decision, with the press that writes the plan it is logged under (GapWritePlan.tsx). Staff only. gapOpenChoicesWords.ts words the answers.
//
// ACCEPTING GAVE NOTHING OUT. This is the press that does, once: the server keeps one piece of work for each choice, so
// after a lost answer the same request goes again and brings back the first. Nothing is answered for the coach: a limit set
// or changed since the choice, or one it goes over only now, is asked about beside the limits as they are at the press.
//
// EVERYTHING HERE WAS READ BY ONE SIGN-IN. The press goes as whoever read the list, or is refused, and when a read names
// another account than the first, all of it goes.

import Link from 'next/link';
import { type ReactNode, useCallback, useEffect, useEffectEvent, useId, useRef, useState } from 'react';

import AppNotesList from '@/components/AppNotesList';
import { type DrawnChoice, givenInWords, openChoicesInWords, type ToGive } from '@/components/gapOpenChoicesWords';
import { ACCOUNT_CHANGED, type Answer, type CardSide, endOf, Form, ROW, type Phase, type SaveOf, SMALL, STRONG, useOneSave } from '@/components/GapOptionChoice';
import { type DrawnAnswer, type Line, type Listed, type LookFirst, lookFirstInWords, optionsInWords } from '@/components/gapOptionsWords';
import { ask } from '@/components/GapStartDay';
import { WritePlan } from '@/components/GapWritePlan';
import { type BehaviourChoice, type BehaviourNames, ENDED_ELSEWHERE, type OptionCards } from '@/components/optionCards';
import type { LimitName } from '@/src/server/pilot/improvementLimits';

type Row = Record<string, unknown>;
const ROUTE = '/api/pilot/shadow/options';
const THE_WORK = '/coach/intervention-executions';
const SEVEN_DAYS = 'max_hard_open_sessions_per_7_days';
const A_COACH_SAYS: readonly LimitName[] = ['heat_exposure_minutes_per_session', 'supervision'];
const HEAD = 't-body mt-[var(--s3)] font-semibold text-[color:var(--bone-100)]';

const WORDS = {
  sending: 'Giving it out...',
  notKnown: 'No clear answer came back, so it is not known whether this was given out. Press “Send it again” to find out. It is given out once. If that never answers, reload the page. It may have been given out.',
  lookingAgain: 'Nothing was given out yet. Reading this athlete’s limits again...',
  lookFirst: 'Nothing was given out yet. This athlete’s limits were read again. Look at them and at anything asked here, then press again.',
  notReadAgain: 'Nothing was given out yet. This athlete’s limits have to be looked at again, and they could not be read. Press again.',
  endedUnknown: 'It is not known whether this was given out.',
};
const CANCELLED = 'This was given out before, and cancelled since. Nothing was given out now. To give work out again, ask for a new list.';

interface Props { athleteId: string; behaviours: BehaviourNames; cards: OptionCards }

/**
 * One read, made when it is first drawn and again on request; what was read before stays while the next is on its way.
 * RoleSessionGate hides the page with an Activity, which keeps this state: a read it stopped is made again once it is back.
 */
function useRead<T extends { readBy: string }>(path: string, inWords: (body: Row) => T | null, isReader: (account: string) => boolean, onEnded: (line: string) => void) {
  const [state, setState] = useState<{ phase: 'reading' | 'failed' | 'read'; value: T | null }>({ phase: 'reading', value: null });
  const flight = useRef<AbortController | null>(null);
  const settle = (answer: Awaited<ReturnType<typeof ask>>, stopped: boolean): T | null => {
    if (stopped) return null;
    const end = answer && endOf(answer);
    if (end) { onEnded(end); return null; }
    const value = answer?.status === 200 ? inWords(answer.body) : null;
    if (value && !isReader(value.readBy)) { onEnded(ACCOUNT_CHANGED); return null; }
    setState((before) => (value ? { phase: 'read', value } : { phase: 'failed', value: before.value }));
    return value;
  };
  const send = () => {
    flight.current?.abort();
    const controller = new AbortController();
    flight.current = controller;
    return ask(path, undefined, controller.signal).then((answer) => settle(answer, controller.signal.aborted));
  };
  const start = useEffectEvent(() => { if (state.phase === 'reading') void send(); });
  useEffect(() => { start(); return () => flight.current?.abort(); }, []);
  const read = () => { setState(({ value }) => ({ phase: 'reading', value })); return send(); };
  /** Without a word, while what was read before stays. */
  return { ...state, read, readQuietly: send };
}

/** A card of its own for each athlete, so nothing read for one is ever shown for another. */
export function GapOpenChoices(props: Readonly<Props>) {
  return props.athleteId === '' ? null : <OpenChoices key={props.athleteId} {...props} />;
}

function OpenChoices({ athleteId, behaviours, cards }: Readonly<Props>) {
  const [end, setEnd] = useState<string | null>(null);
  const ended = (line: string) => { setEnd(line); cards.onEnded(); };
  return (
    <section data-surface="kiosk" data-testid="gap-open-choices">
      {end === null && !cards.ended ? <Choices athleteId={athleteId} behaviours={behaviours} cards={cards} onEnded={ended} /> : <p role={end === null ? undefined : 'status'} className={SMALL}>{end ?? ENDED_ELSEWHERE}</p>}
    </section>
  );
}

function Choices({ athleteId, behaviours, cards, onEnded }: Readonly<Props & { onEnded: (line: string) => void }>) {
  const { isReader, chosen } = cards;
  const { phase, value: open, read, readQuietly } = useRead(`${ROUTE}?athleteId=${encodeURIComponent(athleteId)}`, (body) => {
    const words = openChoicesInWords(body);
    return words?.athleteId === athleteId ? words : null;
  }, isReader, onEnded);
  const [opened, setOpened] = useState<string | null>(null);
  // What was given out here stands in place of its press, whatever is opened or read after it.
  const [done, setDone] = useState<Readonly<Record<string, Done | undefined>>>({});
  // While one is being given out, and while nobody knows whether it was: its form is the only way to find out.
  const [held, setHeld] = useState<Phase>('open');
  const locked = held !== 'open' || phase === 'reading';
  // How many plans are being written: reading again would take away what was typed. And what became of those that were sent.
  const [writing, setWriting] = useState(0);
  const [plans, setPlans] = useState<Record<string, string>>({});
  const countWriting = useCallback((oneMore: 1 | -1) => setWriting((count) => count + oneMore), []);

  // A choice made on another card belongs on this list: read once nothing here is in the way, and again if that was stopped.
  const readFor = useRef(chosen);
  const readForChosen = useEffectEvent(() => {
    if (readFor.current !== chosen) void readQuietly().then((value) => { if (value) readFor.current = chosen; });
  });
  const free = !locked && writing === 0;
  useEffect(() => { if (free) readForChosen(); }, [chosen, free]);

  const nameOf = ({ target }: DrawnChoice) => (target !== 'energy' && Array.isArray(behaviours) ? (behaviours as readonly BehaviourChoice[]).find((each) => each.behaviour_key === target.behaviourKey)?.label ?? null : null);
  const plan = (choice: DrawnChoice) => <WritePlan athleteId={athleteId} choice={choice} about={nameOf(choice)} cards={cards} onEnded={onEnded} onWriting={countWriting}
    said={plans[choice.id]} onSaid={(line) => setPlans((before) => ({ ...before, [choice.id]: line }))} />;
  const about = (choice: DrawnChoice) => {
    if (choice.target === 'energy') return 'For energy.';
    const name = nameOf(choice);
    return name ? `For ${name}.` : behaviours === 'reading' ? 'For a behaviour. The names are loading.'
      : behaviours === 'failed' ? 'For a behaviour. The names could not be loaded.' : 'For a behaviour that is not on your gym’s list of names now.';
  };
  const drawn = (choice: DrawnChoice, more: ReactNode) => (
    <article key={choice.id} className="space-y-[var(--s1)]">
      <h4 className={HEAD}>{choice.title}</h4>
      {[about(choice), ...choice.lines].map((words) => <p key={words} className={SMALL}>{words}</p>)}
      {more}
    </article>
  );
  return (
    <>
      <h3 className={HEAD}>Chosen, not given out yet</h3>
      <p role="status" className={SMALL}>{phase === 'read' && open?.toGive.length === 0 ? 'Nothing is waiting to be given out.' : ''}</p>
      {open?.toGive.map((choice) => drawn(choice, done[choice.id] ? <GivenOut choice={choice} done={done[choice.id]!} plan={plan(choice)} /> : choice.not ? (
        <>
          <p className={STRONG}>{choice.not.head}</p>
          <p className={SMALL}>{choice.not.why}</p>
          {choice.not.link ? <p className={SMALL}><Link className="underline" href={choice.not.link.href} aria-label={`${choice.not.link.words}: ${choice.named}`}>{choice.not.link.words}</Link> {choice.not.link.then}</p> : null}
        </>
      ) : (
        <>
          {choice.untested ? <p className={SMALL}>{choice.untested}</p> : null}
          <button type="button" className="btn btn--ghost" aria-expanded={opened === choice.id} aria-disabled={locked} aria-label={`Give this out: ${choice.named}`} onClick={() => { if (!locked) setOpened(opened === choice.id ? null : choice.id); }}>Give this out</button>
          {opened === choice.id ? <GiveOut choice={choice} athleteId={athleteId} readBy={open.readBy} isReader={isReader} onEnded={onEnded} onPhase={setHeld} onDone={(how) => setDone((before) => ({ ...before, [choice.id]: how }))} /> : null}
        </>
      )))}
      {open && open.given.length > 0 ? (
        <>
          <h3 className={HEAD}>Given out, and still to do</h3>
          {open.given.map((choice) => drawn(choice, <ToRecord choice={choice} plan={plan(choice)} />))}
        </>
      ) : null}
      <button type="button" className="btn btn--ghost mt-[var(--s2)]" aria-disabled={!free} onClick={() => { if (free) { setOpened(null); void read(); } }}>Read this list again</button>
      {/* By the button: on a phone the top of a long list is out of sight. */}
      <p role="status" className={SMALL}>
        {phase === 'reading' ? 'Loading what was chosen...' : phase === 'failed' ? `What was chosen for this athlete could not be read. ${open ? 'This is what was read before.' : 'Do not read this as “none”.'}` : ''}
      </p>
      {held === 'unanswered' ? <p className={SMALL}>Press “Send it again” above first. Until it is known what became of that one, nothing else on this list can be pressed.</p> : null}
      {writing > 0 ? <p className={SMALL}>Save the plan, or press “Write the plan” again to put it away, before you read this list again.</p> : null}
    </>
  );
}

/** What a coach needs when the work is logged, said again here because a reload takes the first line away. */
function ToRecord({ choice, plan }: Readonly<{ choice: DrawnChoice; plan: ReactNode }>) {
  return (
    <>
      <p className={STRONG}>{choice.record}</p>
      {plan}
      <p className={SMALL}>Then log it on the page “The Work”. There a decision shows its day and its words. <Link className="underline" href={THE_WORK} aria-label={`Open The Work: ${choice.title}`}>Open The Work</Link></p>
    </>
  );
}

/** How it ended: what the route answered, or the one line there is to say. */
type Done = { body: Row } | { line: string };
type GiveProps = Readonly<{ choice: ToGive; athleteId: string; readBy: string; isReader: (account: string) => boolean; onDone: (how: Done) => void } & Pick<CardSide, 'onPhase'> & { onEnded: (line: string) => void }>;
/** The athlete's limits as they are now, what has to be answered about them, and the press. */
function GiveOut({ choice, athleteId, readBy, isReader, onEnded, onPhase, onDone }: GiveProps) {
  const limits = useRead<DrawnAnswer>(`${ROUTE}?draftId=${encodeURIComponent(choice.draftId)}`, (body) => {
    const words = optionsInWords(body, new Date());
    return words?.kind === 'listed' && words.athleteId !== athleteId ? null : words;
  }, isReader, onEnded);
  const [look, setLook] = useState<LookFirst | null>(null);
  const [answers, setAnswers] = useState<Readonly<Record<string, Answer | undefined>>>({});
  const giving: SaveOf = {
    route: `${ROUTE}/issue`, carries: () => ({ acceptanceId: choice.id, made_by_account_id: readBy }),
    lookFirst: 'IMPROVEMENT_ISSUE_TO_CONFIRM', settled: { code: 'IMPROVEMENT_ISSUE_WORK_CANCELLED', line: CANCELLED }, words: WORDS,
  };
  const save = useOneSave(giving, { onAnswered: (line) => onDone({ line }), onEnded, onPhase, readAgain: async () => (await limits.read()) !== null });
  // Of an adult the list answers although a limit could not be read. That is not "changed", and the route gives nothing out on it.
  const notRead = limits.value?.kind === 'listed' && Object.values(limits.value.limitsNow).some(({ row }) => row === 'not_read');
  const list = limits.value?.kind === 'listed' && !notRead ? limits.value : null;
  // What was pressed here can go with the part of the form it was in. Then the keyboard goes to what stands there instead.
  const here = useRef<HTMLParagraphElement>(null);
  const pressed = useRef(false);
  const reading = limits.phase === 'reading';
  useEffect(() => {
    if (reading || !pressed.current) return;
    pressed.current = false;
    if (document.activeElement === null || document.activeElement === document.body) here.current?.focus();
  }, [reading]);
  const at = (limit: LimitName) => JSON.stringify([limit, list?.limitsNow[limit].row]);
  const questions = list ? questionsNow(choice, list, look) : [];

  function settle(answer: Awaited<ReturnType<typeof save.send>>) {
    if (answer?.status === 200) { onDone({ body: answer.body }); return; }
    const now = answer?.lookedAgain ? lookFirstInWords(answer.body) : null;
    if (!now) return;
    // The refusal leaves out what was answered. It is still asked about, with its answer, while the limit is the same one.
    setLook((before) => {
      const same = (limit: LimitName) => before?.limitRows[limit] === now.limitRows[limit];
      return {
        ...now, past: [...(before?.past ?? []).filter(({ limit }) => same(limit) && !now.past.some((each) => each.limit === limit)), ...now.past],
        toAnswer: [...new Set([...(before?.toAnswer ?? []).filter(same), ...now.toAnswer])],
        noSevenDayNumber: now.noSevenDayNumber || (before?.noSevenDayNumber === true && same(SEVEN_DAYS)),
      };
    });
    // What is asked now was not answered by what was ticked before. Having seen that a limit changed is not having seen that this goes
    // over it, and one that was set and ended is "not set" again.
    const open = [...now.changed, ...now.toAnswer, ...now.past.map(({ limit }) => limit), ...(now.noSevenDayNumber ? [SEVEN_DAYS] : [])];
    setAnswers((given) => Object.fromEntries(Object.entries(given).filter(([key]) => !open.includes(JSON.parse(key)[0]))));
  }
  async function give() {
    if (!list) return;
    if (questions.some(({ limit }) => answers[at(limit)] === undefined)) { save.say('Answer each limit above first. Nothing was sent.'); return; }
    pressed.current = true;
    settle(await save.send({
      limitRows: Object.fromEntries(Object.entries(list.limitsNow).map(([limit, { row }]) => [limit, row])),
      confirmations: questions.map(({ limit }) => ({ limit, answer: answers[at(limit)] })),
      shownAsPassed: questions.filter(({ asks }) => asks === 'past').map(({ limit }) => limit),
    }));
  }

  if (!list) {
    return (
      <>
        <p ref={here} tabIndex={-1} role="status" className={SMALL}>
          {reading ? 'Reading this athlete’s limits...' : limits.phase === 'failed' && limits.value ? 'Nothing was given out. This athlete’s limits could not be read again. This is what was read before.'
            : notRead ? 'Nothing was given out. A limit could not be read.' : limits.value?.kind === 'stopped' ? `Nothing was given out. ${limits.value.notRead ? 'A limit could not be read.' : 'A limit is not set for this athlete, who is under 18.'}`
              : 'Nothing was given out. This athlete’s limits could not be read.'}
        </p>
        {!reading && limits.value ? (limits.value.kind === 'stopped' ? limits.value.limits : Object.values(limits.value.limitsNow)).map(asLine) : null}
        {reading ? null : <button type="button" className="btn btn--ghost" aria-label={`Read the limits again: ${choice.named}`} onClick={() => { pressed.current = true; void limits.read(); }}>Read the limits again</button>}
      </>
    );
  }
  return (
    <Form save={{ ...save, send: async (fields) => settle(await save.send(fields)) }} presses={[{ words: 'Give it out now', label: `Give it out now: ${choice.named}`, onPress: () => void give() }]}>
      {list.warnings.map((words) => <p key={words} className={STRONG}>{words}</p>)}
      <p ref={here} tabIndex={-1} className={STRONG}>This athlete’s limits now</p>
      {Object.values(list.limitsNow).map(asLine)}
      {questions.map((question) => <Asked key={question.limit} question={question} now={list.limitsNow[question.limit]} answer={answers[at(question.limit)]} onAnswer={(answer) => setAnswers((given) => ({ ...given, [at(question.limit)]: answer }))} />)}
    </Form>
  );
}

const asLine = ({ text, href }: Line) => <p key={text} className={SMALL}>{text}{href ? <> <Link className="underline" href={href} aria-label={`Where it is set: ${text}`}>Where it is set</Link></> : null}</p>;

type Question = { limit: LimitName; asks: 'fits' | 'past' | 'no_number' | 'changed'; words: string };
/** One question for each limit that is not as it was when this was chosen, or that the give-out route asked about. */
function questionsNow(choice: ToGive, list: Listed, look: LookFirst | null): Question[] {
  return (Object.keys(list.limitsNow) as LimitName[]).flatMap((limit): Question[] => {
    const { row } = list.limitsNow[limit];
    const changed = choice.limitRows[limit] !== row;
    // What the route said is about the row it read.
    const asked = look?.limitRows[limit] === row ? look : null;
    const isSet = row !== 'not_set' && row !== 'not_read';
    if (list.athleteIsMinor && isSet && A_COACH_SAYS.includes(limit) && (changed || asked?.toAnswer.includes(limit))) return [{ limit, asks: 'fits', words: '' }];
    const past = asked?.past.find((each) => each.limit === limit);
    if (past) return [{ limit, asks: 'past', words: past.words }];
    if (limit === SEVEN_DAYS && list.athleteIsMinor && row === 'not_set' && (changed || asked?.noSevenDayNumber)) return [{ limit, asks: 'no_number', words: '' }];
    return changed ? [{ limit, asks: 'changed', words: '' }] : [];
  });
}

function Asked({ question: { limit, asks, words }, now, answer, onAnswer }: Readonly<{ question: Question; now: Line; answer: Answer | undefined; onAnswer: (answer: Answer | undefined) => void }>) {
  const id = useId();
  if (asks === 'fits') {
    return (
      <fieldset className="m-0 border-0 p-0">
        <legend className={SMALL}>{now.text}. Does this fit it?</legend>
        {([['fits', 'It fits'], ['does_not_fit', 'It does not fit']] as const).map(([each, label]) => (
          <label key={each} className={ROW}><input type="radio" name={`${id}-${limit}`} checked={answer === each} onChange={() => onAnswer(each)} />{label}</label>
        ))}
        <p className={SMALL}>Your answer is kept. It does not stop this from being given out.</p>
      </fieldset>
    );
  }
  return (
    <div>
      {asks === 'no_number' ? null : <p className={STRONG}>{asks === 'past' ? 'It goes over a limit a coach set' : 'Not as it was when this was chosen'}</p>}
      <p id={`${id}-words`} className={SMALL}>{asks === 'no_number' ? 'No number of hard or open sessions in any 7 days is set for this athlete, who is under 18.' : words || now.text}</p>
      <label className={ROW}>
        <input type="checkbox" aria-describedby={`${id}-words`} checked={answer === 'confirmed'} onChange={(event) => onAnswer(event.target.checked ? 'confirmed' : undefined)} />
        {asks === 'no_number' ? 'Go on without that number' : 'I have seen this'}
      </label>
    </div>
  );
}

/** In place of the form that had the keyboard, so it gets the keyboard, once. */
function GivenOut({ choice, done, plan }: Readonly<{ choice: ToGive; done: Done; plan: ReactNode }>) {
  const here = useRef<HTMLParagraphElement>(null);
  const said = useRef(false);
  useEffect(() => { if (!said.current) here.current?.focus(); said.current = true; }, []);
  const given = 'body' in done ? givenInWords(done.body, choice) : null;
  return (
    <div className="space-y-[var(--s2)]">
      <p ref={here} tabIndex={-1} className={STRONG}>{'line' in done ? done.line : given?.head}</p>
      {given?.lines.map((words) => <p key={words} className={SMALL}>{words}</p>)}
      {given ? <ToRecord choice={choice} plan={plan} /> : null}
      {given?.notes ? <AppNotesList answer={given.notes} /> : null}
    </div>
  );
}
