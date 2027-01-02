'use client';

// "Show options" (docs/current/SHADOW_IMPROVE_DESIGN.md 5, 6 and 7.2; slice 15c-1): a coach picks what to work on and sees
// every drill and workout for it, with the athlete's limits above. Staff only. On no page yet. It names no option as best
// and puts none before another: the list is by name. gapOptionsWords.ts words the answer; this file asks and draws.
//
// ONE LIST, ONE ATHLETE, ONE QUESTION. Another athlete or gap is another card. Another target or harder drill takes the
// list away, gives the next press a key of its own and drops an answer still on its way. A press after a lost answer asks
// the same question with the same key, so the list it made is the one that comes back.

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';

import { COPIED_WORDS, type DrawnAnswer, type DrawnOption, type Line, optionsInWords } from '@/components/gapOptionsWords';
import { ask } from '@/components/GapStartDay';
import { refusalWords } from '@/src/lib/serverRefusalWords';

const ROUTE = '/api/pilot/shadow/options';
const ASKING = 'Making the list...';
const NO_ANSWER = 'No list came back. Press “Show options” again to ask for the same list.';
const NOT_READ = 'The list could not be read, so it is not shown. Reload the page.';
const SIGN_IN_ENDED = 'Your sign-in has ended. Sign in again, then reload.';
const NOT_FOUND = 'This athlete could not be found, or your access to their work has ended. Reload to check.';
const PICK_AGAIN = 'That page does not know which athlete this is. Pick the athlete again there.';
const ENERGY = 'energy';
const BEHAVIOUR = 'behaviour:';

/** One active behaviour name of the gym: the page reads them once for every card. */
export interface BehaviourChoice { behaviour_key: string; label: string }
type Props = Readonly<{ athleteId: string; gapId: string | null; gapName: string; behaviours: readonly BehaviourChoice[] | 'reading' | 'failed' }>;
type Asked = { phase: 'idle' | 'asking' } | { phase: 'said'; line: string } | { phase: 'done'; answer: DrawnAnswer };
type Listed = Extract<DrawnAnswer, { kind: 'listed' }>;

const SMALL = 't-body text-[color:var(--bone-200)]';
// As the start-day control beside it: readable on the page's leather, and tall enough to tap.
const LABEL = { color: 'var(--bone-200)' };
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
    key.current ??= `options-${Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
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
    // A 404 with no code is the athlete; with one, it is the gap or the drill, in the server's own words.
    const ended = answer.status === 401 || answer.status === 403 || (answer.status === 404 && answer.body.code === undefined);
    if (ended) { setDrills([]); setHarder(false); setHarderThan(''); say(answer.status === 401 ? SIGN_IN_ENDED : NOT_FOUND); return; }
    if (answer.status !== 200) { say(refusalWords({ status: answer.status, error: answer.body.error })); return; }
    const drawn = optionsInWords(answer.body, new Date());
    if (!drawn || (drawn.kind === 'listed' && drawn.athleteId !== athleteId)) { say(NOT_READ); return; }
    if (drawn.kind === 'listed' && !harder) setDrills(drawn.drillsAtALevel);
    setAsked({ phase: 'done', answer: drawn });
  }

  const names = Array.isArray(behaviours) ? (behaviours as readonly BehaviourChoice[]) : [];
  const canPickHarder = target !== '' && target !== ENERGY && drills.length > 0;
  const ready = target !== '' && (!harder || harderThan !== '');
  const asking = asked.phase === 'asking';
  const answer = asked.phase === 'done' ? asked.answer : null;
  return (
    <div data-surface="kiosk" data-testid="gap-options">
      <h3 className={HEAD}>Options to work on</h3>
      <div className="field mt-[var(--s2)]">
        <label className="t-label" style={LABEL} htmlFor={`${id}-target`}>What to work on</label>
        <select id={`${id}-target`} className="select" style={TAP} value={target} aria-label={`What to work on: ${gapName}`} aria-describedby={`${id}-names`}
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
            <input type="checkbox" aria-label={`Look for something harder than a drill the athlete does now: ${gapName}`} checked={harder} onChange={(event) => { anotherQuestion(); setHarderThan(''); setHarder(event.target.checked); }} />
            Look for something harder than a drill the athlete does now
          </label>
          {harder ? (
            <>
              <label className="t-label" style={LABEL} htmlFor={`${id}-harder`}>The drill and level now</label>
              <select id={`${id}-harder`} className="select" style={TAP} value={harderThan} aria-label={`The drill and level now: ${gapName}`} onChange={(event) => { anotherQuestion(); setHarderThan(event.target.value); }}>
                <option value="">Pick one</option>
                {drills.map((each) => <option key={each.sent} value={each.sent}>{each.words}</option>)}
              </select>
            </>
          ) : null}
        </div>
      ) : null}
      {/* Not `disabled` while it asks: the keyboard would lose its place on the page. */}
      <button type="button" className="btn btn--ghost mt-[var(--s2)]" disabled={!ready} aria-disabled={asking} aria-label={`Show options: ${gapName}`} onClick={() => { if (!asking) void show(); }}>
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
      {answer?.kind === 'listed' ? <OptionsList list={answer} /> : null}
    </div>
  );
}

const linkWords = (href: string) => (href === '/coach/drills' ? 'Open the Drill Library' : 'Where it is set');
function asLine({ text, href }: Line) {
  return <p key={text} className={SMALL}>{text}{href ? <> <Link className="underline" href={href} aria-label={`${linkWords(href)}: ${text}`}>{linkWords(href)}</Link></> : null}</p>;
}

function OptionsList({ list }: Readonly<{ list: Listed }>) {
  return (
    <div className="mt-[var(--s3)] space-y-[var(--s2)]">
      <p className={SMALL}>{list.made}</p>
      {list.warnings.map((text) => <p key={text} className="t-body font-semibold text-[color:var(--bone-100)]">{text}</p>)}
      <h4 className={HEAD}>This athlete’s limits</h4>
      {list.limits.map(asLine)}
      <p className={SMALL}>{PICK_AGAIN}</p>
      <h4 className={HEAD}>Options</h4>
      <p className={SMALL}>Listed by name. This is not a ranking.</p>
      {list.options.length === 0 ? <p className={SMALL}>{list.pastALimit.length > 0 ? 'Every option goes over a limit. They are below.' : 'Nothing was found for this.'}</p> : list.options.map(asOption)}
      {list.pastALimit.length > 0 ? (
        <>
          <h4 className={HEAD}>{COPIED_WORDS.past_a_limit}</h4>
          <p className={SMALL}>Each one says which limit it goes over. That does not stop a coach choosing it.</p>
          {list.pastALimit.map(asOption)}
        </>
      ) : null}
      {list.notes.length > 0 ? <h4 className={HEAD}>About this list</h4> : null}
      {list.notes.map(asLine)}
    </div>
  );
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

function asOption(option: DrawnOption) {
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
    </article>
  );
}
