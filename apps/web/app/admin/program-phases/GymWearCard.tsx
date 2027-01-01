'use client';

import { useEffect, useRef, useState } from 'react';

import { playWear, tellWear } from '@/components/look/wearShare';
import { formatCalendarDay } from '@/lib/calendarDay';
import { gymDayIso } from '@/src/lib/gymTime';
import { type WearingPhase, wearPhase, wearShare } from '@/src/shared/gymWear';

interface NamedPhase extends WearingPhase { readonly program_name: string; readonly phase_name: string }

/** Play goes from the first day to the last in this many steps, one every so often: about a quarter of a minute. */
const STEPS = 50;
const EVERY_MS = 300;

/**
 * What the gym's walls, papers and ropes wear with, said where its dates are picked, and Play: the whole program on this
 * page, in this tab and for nobody else. When it ends, or the page is left, the gym is as worn as it is today.
 */
export default function GymWearCard({ phases, className }: { readonly phases: readonly NamedPhase[]; readonly className?: string }) {
  const [step, setStep] = useState<number | null>(null);
  const clock = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const stop = () => { clearInterval(clock.current); playWear(null); };
  useEffect(() => stop, []);

  const today = gymDayIso() as string;
  const phase = wearPhase(phases, today);
  const share = wearShare(phase, today);
  // The walls show what this sheet says, also when a date was saved after the page came.
  useEffect(() => tellWear(share), [share]);
  function play() {
    stop();
    // Whoever asked their device for less movement gets the last day at once, and stays on it until they press again.
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let at = still ? STEPS : 0;
    setStep(at);
    playWear(at / STEPS);
    if (still) return;
    clock.current = setInterval(() => {
      at += 1;
      if (at > STEPS + 10) { stop(); setStep(null); return; } // the last day stands a moment
      setStep(Math.min(at, STEPS));
      playWear(Math.min(at, STEPS) / STEPS);
    }, EVERY_MS);
  }

  return (
    <section className={className} data-paper aria-labelledby="gym-wear">
      <h2 id="gym-wear">How worn the gym looks</h2>
      {phase ? (
        <p>
          {`The walls, papers and ropes wear with ${phase.program_name} — ${phase.phase_name}: new on ${formatCalendarDay(phase.started_on)}, worn out on ${formatCalendarDay(phase.ended_on)}. Today they are ${Math.round(share * 100)}% of the way.`}
        </p>
      ) : (
        <p>The gym looks new. It wears from a phase’s first day to its last, so it starts once a running phase has a last day.</p>
      )}
      <p>A phase also gets a last day when the next one is started ahead of time. If several programs run at once, it follows the longest. When a phase is over, the gym is new again.</p>
      {step === null ? (
        <button type="button" className="btn btn--ghost" onClick={play}>▶ Play it, first day to last</button>
      ) : (
        <button type="button" className="btn btn--ghost" onClick={() => { stop(); setStep(null); }}>■ Back to today</button>
      )}
      <p>{step === null ? 'Only you see it play.' : `${Math.round((step / STEPS) * 100)}% of the way`}</p>
    </section>
  );
}
