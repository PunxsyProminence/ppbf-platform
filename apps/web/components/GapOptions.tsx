'use client';

// "Show options" (docs/current/SHADOW_IMPROVE_DESIGN.md 5, 6 and 7.2; slice 15c-1): a coach picks what to work on and sees
// every drill and workout for it, with the athlete's limits above. Staff only. On no page yet. It names no option as best
// and puts none before another: the list is by name. gapOptionsWords.ts words the answer; this file asks and draws.
// Each option a coach can choose has a button for it, and the list has one to end it (GapOptionChoice.tsx, slice 15c-2a).
//
// ONE LIST, ONE ATHLETE, ONE QUESTION. Another athlete or gap is another card. Another target or harder drill takes the
// list away, gives the next press a key of its own and drops an answer still on its way. A press after a lost answer asks
// the same question with the same key, so the list it made is the one that comes back. Every read of it names who read it:
// when that is another account than the first, everything on the card goes.

import Link from 'next/link';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { COPIED_WORDS, type DrawnAnswer, type DrawnOption, type Line, type Listed, optionsInWords } from '@/components/gapOptionsWords';
import { ask } from '@/components/GapStartDay';
import { ACCOUNT_CHANGED, type CardSide, ChooseForm, CloseForm, endOf, LABEL, newKey, type Phase, SMALL } from '@/components/GapOptionChoice';
import { OtherDrill } from '@/components/GapOtherDrill';
import { refusalWords } from '@/src/lib/serverRefusalWords';

const ROUTE = '/api/pilot/shadow/options';
const ASKING = 'Making the list...';
const NO_ANSWER = 'No list came back. Press “Show options” again to ask for the same list.';
const NOT_READ = 'The list could not be read, so it is not shown. Reload the page.';
const PICK_AGAIN = 'That page does not know which athlete this is. Pick the athlete again there.';
const ENERGY = 'energy';
const BEHAVIOUR = 'behaviour:';

/** One active behaviour name of the gym: the page reads them once for every card. */
export interface BehaviourChoice { behaviour_key: string; label: string }
type Props = Readonly<{ athleteId: string; gapId: string | null; gapName: string; behaviours: readonly BehaviourChoice[] | 'reading' | 'failed' }>;
type Asked = { phase: 'idle' | 'asking' } | { phase: 'said'; line: string; over?: boolean } | { phase: 'done'; answer: DrawnAnswer; about: string };

const TAP = { minHeight: 'var(--tap)' };
const HEAD = 't-body mt-[var(--s3)] font-semibold text-[color:var(--bone-100)]';

/** A card of its own for each athlete and gap, so nothing asked for one is ever shown for another. */
export function GapOptions(props: Props) {
  return props.athleteId === '' ? null : <OptionsCard key={JSON.stringify([props.athleteId, props.gapId])} {...props} />;
}

function OptionsCard({ athleteId, gapId, gapName, behaviours }: Props) {
  const id = useId();
  const [target, setTarget] = useState('');
  const [harder, setHarder] = useState(false);
  const [harderThan, setHarderThan] = useState('');
  // The drills of the last list for this target: what something harder can be asked for, while no list is shown.
  const [drills, setDrills] = useState<Listed['drillsAtALevel']>([]);
  const [asked, setAsked] = useState<Asked>({ phase: 'idle' });
  const key = useRef<string | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const reader = useRef<string | null>(null);
  // How the list's open form stands. While it is being sent, no other question is asked.
  const [held, setHeld] = useState<Phase>('open');

  // RoleSessionGate hides the page with an Activity, which keeps this state: an answer it stopped is a lost one.
  useEffect(() => () => {
    inFlight.current?.abort();
    setAsked((now) => (now.phase === 'asking' ? { phase: 'said', line: NO_ANSWER } : now));
  }, []);

  /** Another question: the list, its key and an answer on its way are not about it. */
  function anotherQuestion() {
    inFlight.current?.abort();
    key.current = null;
    setAsked({ phase: 'idle' });
  }

  async function show() {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    key.current ??= newKey('options');
    setAsked({ phase: 'asking' });
    const answer = await ask(ROUTE, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        athleteId, gapId, requestKey: key.current,
        target: target === ENERGY ? { kind: 'energy' } : { kind: 'behaviour', behaviourKey: target.slice(BEHAVIOUR.length) },
        harderThan: harderThan === '' ? null : JSON.parse(harderThan),
      }),
    }, controller.signal);
    if (controller.signal.aborted) return;
    // No answer, or the server failed: the list may have been made, so the key stays. Anything else settles this press.
    if (answer === null || answer.status >= 500) { setAsked({ phase: 'said', line: NO_ANSWER }); return; }
    key.current = null;
    const say = (line: string) => setAsked({ phase: 'said', line });
    const end = endOf(answer);
    if (end) { ended(end); return; }
    if (answer.status !== 200) { say(refusalWords({ status: answer.status, error: answer.body.error })); return; }
    const drawn = drawnFor(answer.body);
    if (drawn === 'another_account') return;
    if (!drawn) { say(NOT_READ); return; }
    if (drawn.kind === 'listed' && !harder) setDrills(drawn.drillsAtALevel);
    setAsked({ phase: 'done', answer: drawn, about: target === ENERGY ? 'energy' : names.find((each) => `${BEHAVIOUR}${each.behaviour_key}` === target)?.label ?? 'this' });
  }

  /** Nothing read under a sign-in, or an access, that is gone stays on the card. After another account's, nothing more is asked. */
  function ended(line: string, over = false) {
    setDrills([]); setHarder(false); setHarderThan('');
    setAsked({ phase: 'said', line, over });
  }
  /** An answer about this athlete, in words; null for one this card cannot read. */
  function drawnFor(body: Record<string, unknown>): DrawnAnswer | null | 'another_account' {
    const drawn = optionsInWords(body, new Date());
    if (!drawn || (drawn.kind === 'listed' && drawn.athleteId !== athleteId)) return null;
    reader.current ??= drawn.readBy;
    if (reader.current === drawn.readBy) return drawn;
    ended(ACCOUNT_CHANGED, true);
    return 'another_account';
  }
  /** The same list again, with the limits as they are now. False: the one on the card is the old one, or nothing is. */
  async function readAgain({ draftId }: Listed, about: string): Promise<boolean> {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const answer = await ask(`${ROUTE}?draftId=${encodeURIComponent(draftId)}`, undefined, controller.signal);
    if (controller.signal.aborted || answer === null) return false;
    const end = endOf(answer);
    if (end) { ended(`Nothing was saved. ${end}`); return false; }
    const drawn = answer.status === 200 ? drawnFor(answer.body) : null;
    if (drawn === null || drawn === 'another_account') return false;
    setAsked({ phase: 'done', about, answer: drawn.kind === 'stopped' ? { ...drawn, line: `Nothing was saved. ${drawn.line}` } : drawn });
    return true;
  }

  const names = Array.isArray(behaviours) ? (behaviours as readonly BehaviourChoice[]) : [];
  const canPickHarder = target !== '' && target !== ENERGY && drills.length > 0;
  const ready = target !== '' && (!harder || harderThan !== '');
  const asking = asked.phase === 'asking';
  const answer = asked.phase === 'done' ? asked.answer : null;
  // While a save is on its way, and while nobody knows what became of it: its form is the only way to find out.
  const locked = held !== 'open';
  if (asked.phase === 'said' && asked.over) return <div data-surface="kiosk" data-testid="gap-options"><p role="status" className={SMALL}>{asked.line}</p></div>;
  return (
    <div data-surface="kiosk" data-testid="gap-options">
      <h3 className={HEAD}>Options to work on</h3>
      <div className="field mt-[var(--s2)]">
        <label className="t-label" style={LABEL} htmlFor={`${id}-target`}>What to work on</label>
        <select id={`${id}-target`} className="select" style={TAP} disabled={locked} value={target} aria-label={`What to work on: ${gapName}`} aria-describedby={`${id}-names`}
          onChange={(event) => { anotherQuestion(); setDrills([]); setHarder(false); setHarderThan(''); setTarget(event.target.value); }}>
          <option value="">Pick one</option>
          <option value={ENERGY}>Energy</option>
          {names.map((each) => <option key={each.behaviour_key} value={`${BEHAVIOUR}${each.behaviour_key}`}>{each.label}</option>)}
        </select>
        <p id={`${id}-names`} className={SMALL}>
          {behaviours === 'reading' ? 'Loading the behaviour names...' : behaviours === 'failed' ? 'The behaviour names could not be loaded. Reload to try again.'
            : names.length === 0 ? 'This gym has no behaviour names yet.' : 'The names coaches use when they report what they saw.'}
        </p>
      </div>
      {canPickHarder ? (
        <div className="field">
          <label className={`${SMALL} flex min-h-[var(--tap)] items-center gap-[var(--s2)]`}>
            <input type="checkbox" aria-label={`Look for something harder than a drill the athlete does now: ${gapName}`} disabled={locked} checked={harder} onChange={(event) => { anotherQuestion(); setHarderThan(''); setHarder(event.target.checked); }} />
            Look for something harder than a drill the athlete does now
          </label>
          {harder ? (
            <>
              <label className="t-label" style={LABEL} htmlFor={`${id}-harder`}>The drill and level now</label>
              <select id={`${id}-harder`} className="select" style={TAP} disabled={locked} value={harderThan} aria-label={`The drill and level now: ${gapName}`} onChange={(event) => { anotherQuestion(); setHarderThan(event.target.value); }}>
                <option value="">Pick one</option>
                {drills.map((each) => <option key={each.sent} value={each.sent}>{each.words}</option>)}
              </select>
            </>
          ) : null}
        </div>
      ) : null}
      {/* Not `disabled` while it asks: the keyboard would lose its place on the page. */}
      <button type="button" className="btn btn--ghost mt-[var(--s2)]" disabled={!ready} aria-disabled={asking || locked} aria-label={`Show options: ${gapName}`} onClick={() => { if (!asking && !locked) void show(); }}>
        Show options
      </button>
      {/* On the card from the start, so a screen reader is already listening when a line is written into it. */}
      <p role="status" className={`${SMALL} mt-[var(--s2)]`}>
        {asking ? ASKING : asked.phase === 'said' ? asked.line
          : answer?.kind === 'stopped' ? answer.line : answer ? 'The list is below.' : ''}
      </p>
      {answer?.kind === 'stopped' ? (
        <>
          {answer.limits.map(asLine)}
          <p className={SMALL}>{PICK_AGAIN} Then come back and press “Show options” again.</p>
        </>
      ) : null}
      {asked.phase === 'done' && answer?.kind === 'listed' ? (
        <OptionsList key={answer.draftId} gapName={gapName} list={answer} about={asked.about} held={held !== 'open'} onPhase={setHeld} onEnded={ended} readAgain={() => readAgain(answer, asked.about)} />
      ) : null}
    </div>
  );
}

const linkWords = (href: string) => (href === '/coach/drills' ? 'Open the Drill Library' : 'Where it is set');
function asLine({ text, href }: Line) {
  return <p key={text} className={SMALL}>{text}{href ? <> <Link className="underline" href={href} aria-label={`${linkWords(href)}: ${text}`}>{linkWords(href)}</Link></> : null}</p>;
}

type ListProps = Readonly<{ gapName: string; list: Listed; about: string; held: boolean } & Omit<CardSide, 'onAnswered'>>;
/** The list, with one form open at a time. Once it has its answer, that is said where the form was, and no button is left. */
function OptionsList({ gapName, list, about, held, ...card }: ListProps) {
  const [open, setOpen] = useState<string | null>(null);
  const [answered, setAnswered] = useState<string | null>(null);
  const side: CardSide = { ...card, onAnswered: setAnswered };
  const turn = (at: string, words: string, label: string, form: ReactNode) => (answered !== null ? (open === at ? <Answered line={answered} /> : null) : (
    <>
      <button type="button" className="btn btn--ghost" aria-expanded={open === at} aria-disabled={held} aria-label={label} onClick={() => { if (!held) setOpen(open === at ? null : at); }}>{words}</button>
      {open === at ? form : null}
    </>
  ));
  const formOf = ({ key, title, choosing }: DrawnOption) => (typeof choosing === 'string' ? <p className={SMALL}>{choosing}</p>
    : <ChooseForm key={key} list={list} title={title} about={about} choosing={choosing} side={side} />);
  const asChoice = (option: DrawnOption) => asOption(option, typeof option.choosing === 'string' ? formOf(option)
    : turn(`option ${option.key}`, 'Choose this', `Choose this: ${option.title}`, formOf(option)));
  return (
    <div className="mt-[var(--s3)] space-y-[var(--s2)]">
      <p className={SMALL}>{list.made}</p>
      {list.warnings.map((text) => <p key={text} className="t-body font-semibold text-[color:var(--bone-100)]">{text}</p>)}
      <h4 className={HEAD}>This athlete’s limits</h4>
      {list.limits.map(asLine)}
      <p className={SMALL}>{PICK_AGAIN}</p>
      <h4 className={HEAD}>Options</h4>
      <p className={SMALL}>Listed by name. This is not a ranking.</p>
      {list.options.length === 0 ? <p className={SMALL}>{list.pastALimit.length > 0 ? 'Every option goes over a limit. They are below.' : 'Nothing was found for this.'}</p> : list.options.map(asChoice)}
      {list.pastALimit.length > 0 ? (
        <>
          <h4 className={HEAD}>{COPIED_WORDS.past_a_limit}</h4>
          <p className={SMALL}>Each one says which limit it goes over. That does not stop a coach choosing it.</p>
          {list.pastALimit.map(asChoice)}
        </>
      ) : null}
      {list.notes.length > 0 ? <h4 className={HEAD}>About this list</h4> : null}
      {list.notes.map(asLine)}
      {answered === null || open === 'other' || open === 'close' ? <h4 className={HEAD}>Not from this list</h4> : null}
      {turn('other', 'Pick another drill', `Pick another drill: ${gapName}`, <OtherDrill gapName={gapName} list={list} held={held} onEnded={card.onEnded} draw={(option) => asOption(option, formOf(option))} />)}
      {turn('close', 'Close this list', `Close this list: ${gapName}`, <CloseForm list={list} side={side} />)}
    </div>
  );
}

/** In place of the form that had the keyboard, so it gets the keyboard, once. */
function Answered({ line }: Readonly<{ line: string }>) {
  const here = useRef<HTMLParagraphElement>(null);
  const said = useRef(false);
  useEffect(() => { if (!said.current) here.current?.focus(); said.current = true; }, []);
  return <p ref={here} tabIndex={-1} className="t-body font-semibold text-[color:var(--bone-100)]">{line}</p>;
}

const asLines = (lines: readonly string[]) => lines.map((text, index) => <p key={index} className={SMALL}>{text}</p>);
function stopRules(rules: readonly string[]) {
  return (
    <>
      <p className="t-body font-semibold text-[color:var(--bone-100)]">Stop rules</p>
      <ul className="list-disc pl-[var(--s5)]">{rules.map((rule, index) => <li key={index} className={SMALL}>{rule}</li>)}</ul>
    </>
  );
}

function asOption(option: DrawnOption, choice: ReactNode) {
  return (
    <article key={option.key} className="space-y-[var(--s1)]">
      <h5 className={HEAD}>{option.title}</h5>
      {asLines(option.lines)}
      {option.stopRules ? stopRules(option.stopRules) : null}
      {option.steps.map((step) => (
        <div key={step.title} className="space-y-[var(--s1)] pl-[var(--s3)]">
          <h6 className="t-body font-semibold text-[color:var(--bone-100)]">{step.title}</h6>
          {asLines(step.lines)}
          {stopRules(step.stopRules)}
        </div>
      ))}
      {choice}
    </article>
  );
}
