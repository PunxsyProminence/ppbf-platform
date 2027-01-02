'use client';

// "Write the plan" (slice 15c-3c): work is logged under a plan (/coach/intervention-protocols), and this writes one from what the
// coach chose, for this athlete and this behaviour. The coach's own two texts are in it, everything can be changed, and why it
// should help is the coach's to write. THE ROUTE KEEPS NO KEY, so a second request is a second plan: after a lost answer
// nothing is sent again, and the coach looks on the plans page. It takes the plan of whoever is signed in, so who that is, is
// asked first.

import Link from 'next/link';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import type { DrawnChoice } from '@/components/gapOpenChoicesWords';
import { ask } from '@/components/GapStartDay';
import { ACCOUNT_CHANGED, endOf, LABEL, SMALL, STRONG } from '@/components/GapOptionChoice';
import type { OptionCards } from '@/components/optionCards';
import { refusalWords } from '@/src/lib/serverRefusalWords';

const PLANS = '/coach/intervention-protocols';
const MAYBE = 'No clear answer came back, so it is not known whether the plan was written. Open the plans and look before you write it again.';
const FIELDS = [
  ['title', 'Title'], ['target_problem', 'The problem you saw'], ['hypothesis', 'Why you think this will help'], ['intervention_description', 'What you will do'], ['expected_outcome', 'What should change, and by about when'],
] as const;
type Fields = Record<typeof FIELDS[number][0], string>;
type Phase = 'open' | 'asking' | 'sending' | 'maybe' | 'written';

export type PlanFor = Readonly<{ athleteId: string; choice: DrawnChoice; /** The behaviour's name, where it is known. */ about: string | null; cards: OptionCards; onEnded: (line: string) => void }>;
export function WritePlan({ athleteId, choice, about, cards, onEnded, onWriting }: PlanFor & Readonly<{ onWriting: (writing: boolean) => void }>) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState<Fields | null>(null);
  const [state, setState] = useState<{ phase: Phase; line: string }>({ phase: 'open', line: '' });
  const flight = useRef<AbortController | null>(null);
  const { phase, line } = state;
  const busy = phase === 'asking' || phase === 'sending';
  const energy = choice.target === 'energy';

  // RoleSessionGate hides the page with an Activity, which keeps this state: a plan on its way then may have been written.
  useEffect(() => () => {
    flight.current?.abort();
    setState((now) => (now.phase === 'sending' ? { phase: 'maybe', line: MAYBE } : now.phase === 'asking' ? { phase: 'open', line: 'Nothing was sent. Press again.' } : now));
  }, []);
  // What is typed here goes when the list is read again, so the list waits for it.
  const writing = open && (phase === 'open' || busy);
  useEffect(() => { onWriting(writing); return () => onWriting(false); }, [onWriting, writing]);

  const now = fields ?? {
    title: `${choice.title}${energy ? ', for energy' : about ? `, for ${about}` : ''}`, target_problem: energy ? 'Energy' : about ?? '', hypothesis: '',
    intervention_description: choice.texts?.work ?? '', expected_outcome: choice.texts?.expects ?? '',
  };
  async function write() {
    if (FIELDS.some(([field]) => now[field].trim() === '')) { setState({ phase: 'open', line: 'Fill in every box first. Nothing was sent.' }); return; }
    const controller = new AbortController();
    flight.current = controller;
    setState({ phase: 'asking', line: 'Writing the plan...' });
    const who = await ask(`/api/pilot/shadow/options?athleteId=${encodeURIComponent(athleteId)}`, undefined, controller.signal);
    if (controller.signal.aborted) return;
    const gone = who && endOf(who);
    if (gone) { onEnded(`The plan was not written. ${gone}`); return; }
    if (who?.status !== 200 || typeof who.body.read_by_account_id !== 'string') { setState({ phase: 'open', line: 'The plan was not written. The app could not check who is signed in. Press again.' }); return; }
    if (!cards.isReader(who.body.read_by_account_id)) { onEnded(`The plan was not written. ${ACCOUNT_CHANGED}`); return; }
    setState({ phase: 'sending', line: 'Writing the plan...' });
    const answer = await ask('/api/pilot/coach/intervention-protocols', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...now, athlete_id: athleteId, ...(choice.target === 'energy' ? {} : { behaviour_key: choice.target.behaviourKey }) }),
    }, controller.signal);
    if (controller.signal.aborted) return;
    if (answer === null || answer.status >= 500) { setState({ phase: 'maybe', line: MAYBE }); return; }
    if (answer.status === 200) { setState({ phase: 'written', line: 'The plan is written. Log the work under it.' }); return; }
    const end = endOf(answer);
    if (end) { onEnded(`The plan was not written. ${end}`); return; }
    setState({ phase: 'open', line: `The plan was not written. ${refusalWords({ status: answer.status, error: answer.body.error })}` });
  }

  const plans = (words: ReactNode) => <p className={SMALL}>{words} <Link className="underline" href={PLANS} aria-label={`Open the plans: ${choice.title}`}>Open the plans</Link></p>;
  return (
    <div className="space-y-[var(--s2)]">
      {plans('Work is logged under a plan. It may be written already, so look there first.')}
      {phase === 'maybe' || phase === 'written' ? null : (
        <button type="button" className="btn btn--ghost" aria-expanded={open} aria-disabled={busy} aria-label={`Write the plan: ${choice.title}`} onClick={() => { if (!busy) setOpen(!open); }}>Write the plan</button>
      )}
      {writing ? (
        <>
          <p className={SMALL}>This plan is about this athlete{energy ? '. A plan cannot name energy, so this work will not be counted on energy.' : about ? ` and “${about}”.` : ' and the behaviour this was chosen for.'}</p>
          <fieldset disabled={busy} className="m-0 space-y-[var(--s2)] border-0 p-0">
            {FIELDS.map(([field, words]) => (
              <div key={field} className="field">
                <label className="t-label" style={LABEL} htmlFor={`${id}-${field}`}>{words}</label>
                <textarea id={`${id}-${field}`} className="input" rows={field === 'title' ? 1 : 2} value={now[field]} onChange={(event) => setFields({ ...now, [field]: event.target.value })} />
              </div>
            ))}
          </fieldset>
          <button type="button" className="btn" aria-disabled={busy} aria-label={`Save this plan: ${choice.title}`} onClick={() => { if (!busy) void write(); }}>Save this plan</button>
        </>
      ) : null}
      <p role="status" className={phase === 'written' || phase === 'maybe' ? STRONG : SMALL}>{line}</p>
    </div>
  );
}
