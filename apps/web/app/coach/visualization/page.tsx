'use client';

import { useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { buildGuidedSession } from '@/src/lib/visualization/guidedSession';
import {
  MANUAL_DELIVERY_RULES,
  PF001_RING_CUTTER,
  VISUALIZATION_CONTENT_SOURCE,
} from '@/src/lib/visualization/pf001Scenario';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';

import r from './RingCards.module.css';

/**
 * VIZ-1: one coach-guided scripted shadowboxing visualization exposure.
 *
 * WHAT THIS SURFACE IS. A coach stands on the floor with one trained boxer and
 * reads ONE authored scenario one prompt at a time, from building the imagined
 * opponent through the authored debrief. The athlete keeps an opponent and a
 * ring in their head and answers authored cues with real movement; the screen is
 * the coach's script.
 *
 * ONE DELIVERY MODE: LEVEL 1 GUIDED. The manual describes three modes for the
 * whole arc, and VIZ-1 runs the guided one. There is no mode chooser, because
 * there is nothing to choose between: Level 2 and Level 3 are not implemented
 * here. Level 3 the manual defines as timed and scored, and this surface has
 * neither a timer nor a scorecard, so offering it would have promised behaviour
 * that does not exist. Their wording stays in src/lib/visualization as source
 * material for a later slice.
 *
 * WHAT IT DELIBERATELY IS NOT.
 *  - Not a record. Nothing is saved: no exposure, no completion, no debrief
 *    answer, no observation. What is typed lives in this component's state and
 *    a refresh starts a new unsaved exposure, which the screen says.
 *  - Not a score. No pass, fail, mastery, vividness or progression decision.
 *    What the athlete says they saw, what the coach observed and what the body
 *    did are three different things, and the debrief keeps them apart.
 *  - Not a drill. Technique, safety, scaling and assignment stay in the drill
 *    system (reference drill -> operational drill -> assignment -> completion).
 *    This page copies nothing from it and issues no work.
 *  - Not generated. No SHADOW call, no retrieval, no model: the prompts are the
 *    authored content in src/lib/visualization, in the source's own order.
 */

const SCENARIO = PF001_RING_CUTTER;

/* Built once, at module scope: the exposure is the same every time, so there is
   nothing to memoize and no reason for the component to rebuild it. */
const SEGMENTS = buildGuidedSession(SCENARIO);

export default function CoachVisualizationPage() {
  // The page's own drawing in the new look: a stack of ring cards on an easel. One page, two drawings: the script, the
  // moves and the words are the same lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('visualization') === 'new';
  const hang = (old: string, card: string, paper = false) =>
    newLook ? { className: card, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const [started, setStarted] = useState(false);
  const segments = SEGMENTS;
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  // Where the coach was before rebuilding the picture, so going back to the
  // opponent never loses their place in the fight.
  const [resumeIndex, setResumeIndex] = useState<number | null>(null);
  // Authored help the coach asked for, per segment key. Not a setting: the
  // manual says the options are offered only when the athlete needs them.
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  // Transient only, and labelled as such on screen: the athlete's own words and
  // the coach's observation, kept apart because neither proves the other.
  const [selfReport, setSelfReport] = useState<Record<number, string>>({});
  const [coachObservation, setCoachObservation] = useState('');
  // ONE live region for the whole surface, always mounted (see the JSX): a
  // region created together with its text is not reliably announced, and two
  // regions talk over each other. Everything worth hearing is set here.
  const [announcement, setAnnouncement] = useState('');
  const promptRef = useRef<HTMLHeadingElement | null>(null);
  const resourceRef = useRef<HTMLElement | null>(null);

  // Always defined: the exposure is a fixed list and every move is clamped to
  // it, so there is no empty-session state to defend against.
  const segment = segments[index];
  const atEnd = segment.kind === 'complete';
  const debriefIndex = segments.findIndex((step) => step.kind === 'debrief');

  /** Focus the prompt after a move, so a keyboard coach lands on what to say. */
  function focusPrompt() {
    if (typeof window === 'undefined') return;
    window.requestAnimationFrame(() => promptRef.current?.focus());
  }

  /** What a coach who cannot see the screen needs to hear about a move. */
  function announceStep(at: number, prefix = '') {
    const step = segments[at];
    if (!step) return;
    const where = step.kind === 'complete' || step.kind === 'debrief'
      ? step.title
      : `${step.phase}. ${step.title}. Step ${at + 1} of ${segments.length}`;
    setAnnouncement(prefix ? `${prefix} ${where}` : where);
  }

  function goTo(next: number, prefix = '') {
    setIndex(next);
    announceStep(next, prefix);
    focusPrompt();
  }

  function startSession() {
    setStarted(true);
    setIndex(0);
    setPaused(false);
    setResumeIndex(null);
    setRevealed({});
    setSelfReport({});
    setCoachObservation('');
    setAnnouncement(
      `${SEGMENTS[0].phase}. ${SEGMENTS[0].title}. Step 1 of ${SEGMENTS.length}`,
    );
    focusPrompt();
  }

  /**
   * Back to the start: a new exposure, with nothing carried over. The
   * announcement is replaced rather than left alone, because the region is
   * read on this screen too and the last thing it said was that a session had
   * finished -- which is no longer true of anything.
   */
  function startOver() {
    setStarted(false);
    setIndex(0);
    setPaused(false);
    setResumeIndex(null);
    setRevealed({});
    setSelfReport({});
    setCoachObservation('');
    setAnnouncement('New exposure. Nothing from the last one was kept.');
    focusPrompt();
  }

  /**
   * The coach asked for the authored options on this round only.
   *
   * Focus has to move. Revealing replaces the button that was pressed, so a
   * coach working by keyboard or screen reader would otherwise be dropped on
   * `document.body` with the thing they just asked for somewhere off in the
   * page. The destination is the labelled resource region itself, so its name
   * is announced on arrival and its contents are in reading order from there.
   */
  function revealOptions(key: string) {
    setRevealed((prev) => ({ ...prev, [key]: true }));
    // Short on purpose. Moving focus is the signal the coach actually needs,
    // and reciting five instructions and three options into the live region
    // would compete with the region focus just landed on. Some screen readers
    // drop a polite announcement made in the same tick as a focus change, so
    // this sentence is a courtesy, not the mechanism.
    setAnnouncement('Response options offered. Moved to the coach resource.');
    if (typeof window === 'undefined') return;
    window.requestAnimationFrame(() => resourceRef.current?.focus());
  }

  function next() {
    if (paused || atEnd) return;
    const to = Math.min(index + 1, segments.length - 1);
    // The rebuild bookmark survives moving around inside the rebuild: it is
    // spent by returning, or dropped once the coach has walked past the point
    // it would take them back to.
    if (resumeIndex !== null && to >= resumeIndex) setResumeIndex(null);
    goTo(to);
  }

  function rebuildPicture() {
    if (index === 0) {
      focusPrompt();
      return;
    }
    setResumeIndex(index);
    goTo(0, 'Rebuilding the picture.');
  }

  function returnToFight() {
    if (resumeIndex === null) return;
    const back = resumeIndex;
    setResumeIndex(null);
    goTo(back, 'Back in the fight.');
  }

  /** From session complete: the debrief is still there to read and add to. */
  function backToDebrief() {
    setResumeIndex(null);
    goTo(debriefIndex, 'Back to the debrief.');
  }

  function togglePause() {
    setPaused((was) => {
      setAnnouncement(was ? 'Resumed.' : 'Paused. The fight has not moved on.');
      return !was;
    });
  }

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      {/* The ground is painted with tokens, not with a retired room class:
          src/design/legacyVisualVocabulary.test.ts froze that vocabulary until
          2026-10-02 and no longer does (OD-2026-10-02-004); this screen adds none.
          data-surface="kiosk" because a coach reads this at arm's length on the
          floor (Law 5). */}
      <main
        className="min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]"
        data-surface="kiosk"
      >
        <div {...hang('mx-auto w-full max-w-3xl', r.room)}>
          {/* The one live region, mounted for the life of the page so a screen
              reader is listening before anything is said into it. */}
          <p role="status" aria-live="polite" {...hang('t-label text-[color:var(--bone-300)]', r.heard)}>
            {announcement}
          </p>

          <header {...hang('mb-[var(--s4)]', r.top)}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 {...(newLook ? { className: 't-command' } : { className: 't-command mt-[var(--s3)]', style: { fontSize: 'var(--t-xl)' } })}>
              Guided Visualization
            </h1>
            <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', r.about)}>
              One scripted shadowboxing exposure, delivered one prompt at a time. You guide it; the
              athlete holds the opponent and the ring in their head and answers with movement.
              Nothing on this page is saved.
            </p>
          </header>

          {!started ? (
            <section {...hang('mat-leather--raised rounded-[var(--r-lg)] p-[var(--s5)]', r.card, true)}>
              <h2
                ref={promptRef}
                tabIndex={-1}
                {...(newLook ? { className: r.title } : { className: 't-command', style: { fontSize: 'var(--t-lg)' } })}
              >
                Before you start
              </h2>
              <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', r.say)}>
                One guided exposure of this scenario, read in the source&apos;s own order. You
                describe what the opponent does, leave the athlete a beat to see it, and ask the
                authored question. There is no clock, and nothing here is marked or kept.
              </p>

              <div {...hang('mt-[var(--s4)] border-t border-[color:var(--brass-700)] pt-[var(--s4)]', r.rules)}>
                <p {...hang('t-label text-[color:var(--bone-300)]', r.small)}>The visualization rules</p>
                <ul {...hang('mt-[var(--s3)] list-disc space-y-[var(--s2)] pl-[var(--s5)] text-[color:var(--bone-100)]', r.list)}>
                  {MANUAL_DELIVERY_RULES.visualizationRules.map((rule) => (
                    <li key={rule} className={newLook ? undefined : 't-body'}>{rule}</li>
                  ))}
                </ul>
              </div>

              <button type="button" className={newLook ? `btn ${r.go}` : 'btn mt-[var(--s5)]'} onClick={startSession}>
                Start the guided session
              </button>
            </section>
          ) : (
            <>
              <section {...hang('mat-leather--raised rounded-[var(--r-lg)] p-[var(--s5)]', r.card, true)}>
                <div {...hang('flex flex-wrap items-baseline justify-between gap-[var(--s3)]', r.band)}>
                  <p {...hang('t-label text-[color:var(--bone-300)]', r.phase)}>
                    {segment.phase}
                  </p>
                  <p {...hang('t-label text-[color:var(--bone-300)]', r.count)}>
                    Step {index + 1} of {segments.length}
                  </p>
                </div>

                <h2
                  ref={promptRef}
                  tabIndex={-1}
                  id="visualization-prompt"
                  {...(newLook ? { className: r.title } : { className: 't-command mt-[var(--s3)]', style: { fontSize: 'var(--t-lg)' } })}
                >
                  {segment.title}
                </h2>

                {paused && (
                  <p {...hang('t-label mt-[var(--s3)] text-[color:var(--bone-300)]', r.held)}>
                    Paused. Rebuild the picture, then resume. The fight has not moved on.
                  </p>
                )}

                {segment.body.map((paragraph) => (
                  <p key={paragraph} {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-100)]', r.say)}>
                    {paragraph}
                  </p>
                ))}

                {segment.items.length > 0 && segment.kind !== 'debrief' && (
                  <ul {...hang('mt-[var(--s3)] list-disc space-y-[var(--s2)] pl-[var(--s5)] text-[color:var(--bone-100)]', r.list)}>
                    {segment.items.map((item) => (
                      <li key={item} className={newLook ? undefined : 't-body'}>{item}</li>
                    ))}
                  </ul>
                )}

                {segment.note && (
                  <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', r.aside)}>{segment.note}</p>
                )}

                {segment.onRequest && (
                  <div {...hang('mt-[var(--s4)] border-t border-[color:var(--brass-700)] pt-[var(--s3)]', r.request)}>
                    {revealed[segment.key] ? (
                      /*
                       * The coach resource, and the focus destination. Both
                       * authored lists live here: the manual's instructions for
                       * USING the options, and the options themselves. Carrying
                       * ruleBullets in the session model and then rendering only
                       * the options dropped five authored instructions on the
                       * floor -- including explaining why an option fits rather
                       * than naming a punch, and continuing after mistakes.
                       *
                       * The headings are structural UI, not content: they mark
                       * which authored text is for the coach and which is the
                       * athlete-facing script, so neither gets read as the other.
                       */
                      <section
                        ref={resourceRef}
                        tabIndex={-1}
                        aria-labelledby={`resource-heading-${segment.key}`}
                        {...hang('rounded-[var(--r-md)] bg-[color:var(--leather-800)] p-[var(--s4)]', r.resource, true)}
                      >
                        <h3
                          id={`resource-heading-${segment.key}`}
                          {...hang('t-label text-[color:var(--brass-300)]', r.resourceName)}
                        >
                          Coach resource — {segment.onRequest.label}
                        </h3>

                        {/* The governing rule STAYS once the options are on
                            screen. It used to be swapped out for them, which
                            removed "If the athlete proposes a different
                            technically sound response ... accept it." at the
                            exact moment the alternatives appeared -- the one
                            sentence that says the lettered answers are not the
                            only right ones. */}
                        <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', r.aside)}>
                          {segment.onRequest.rule}
                        </p>

                        <p
                          id={`resource-rules-label-${segment.key}`}
                          {...hang('t-label mt-[var(--s4)] text-[color:var(--bone-300)]', r.small)}
                        >
                          How the manual says to use them — for you, not lines to read out
                        </p>
                        <ul
                          aria-labelledby={`resource-rules-label-${segment.key}`}
                          {...hang('mt-[var(--s3)] list-disc space-y-[var(--s2)] pl-[var(--s5)] text-[color:var(--bone-100)]', r.list)}
                        >
                          {segment.onRequest.ruleBullets.map((bullet) => (
                            <li key={bullet} className={newLook ? undefined : 't-body'}>{bullet}</li>
                          ))}
                        </ul>

                        <p
                          id={`resource-options-label-${segment.key}`}
                          {...hang('t-label mt-[var(--s4)] text-[color:var(--bone-300)]', r.small)}
                        >
                          The authored response options
                        </p>
                        <ul
                          aria-labelledby={`resource-options-label-${segment.key}`}
                          {...hang('mt-[var(--s3)] list-disc space-y-[var(--s2)] pl-[var(--s5)] text-[color:var(--bone-100)]', r.list)}
                        >
                          {segment.onRequest.items.map((item) => (
                            <li key={item} className={newLook ? undefined : 't-body'}>{item}</li>
                          ))}
                        </ul>
                      </section>
                    ) : (
                      <>
                        <p {...hang('t-body text-[color:var(--bone-300)]', r.aside)}>{segment.onRequest.rule}</p>
                        <button
                          type="button"
                          className={newLook ? 'btn btn--ghost' : 'btn btn--ghost mt-[var(--s3)]'}
                          onClick={() => revealOptions(segment.key)}
                        >
                          {segment.onRequest.label}
                        </button>
                      </>
                    )}
                  </div>
                )}

                {segment.kind === 'debrief' && (
                  <div {...hang('mt-[var(--s4)] space-y-[var(--s4)]', r.answers)}>
                    <p {...hang('t-label text-[color:var(--bone-300)]', r.small)}>
                      The athlete answers in their own words. What they say they saw is their report,
                      not proof of what happened — keep your own observation separate. None of this is
                      saved.
                    </p>
                    {segment.items.map((question, questionIndex) => (
                      <div key={question} {...hang('field', r.answer)}>
                        {/* The authored question is prose, so it is a paragraph the
                            field points at rather than a label wrapping it. */}
                        <p id={`debrief-question-${questionIndex}`} className="t-body">
                          {question}
                        </p>
                        <textarea
                          aria-labelledby={`debrief-question-${questionIndex}`}
                          className="input"
                          rows={2}
                          value={selfReport[questionIndex] ?? ''}
                          onChange={(event) =>
                            setSelfReport((prev) => ({ ...prev, [questionIndex]: event.target.value }))
                          }
                        />
                      </div>
                    ))}
                    <div {...hang('field', r.answer)}>
                      <p id="coach-observation-label" className="t-body">
                        Coach observation — what you saw, in your words
                      </p>
                      <textarea
                        aria-labelledby="coach-observation-label"
                        className="input"
                        rows={2}
                        value={coachObservation}
                        onChange={(event) => setCoachObservation(event.target.value)}
                      />
                    </div>
                  </div>
                )}

                {atEnd && (
                  <div {...hang('mt-[var(--s3)] space-y-[var(--s3)]', r.answers)}>
                    <p {...hang('t-body text-[color:var(--bone-100)]', r.say)}>
                      You reached the authored debrief, which is the end of this exposure.
                    </p>
                    <p {...hang('t-body text-[color:var(--bone-300)]', r.aside)}>
                      That is all this screen knows. It does not say the athlete has learned to
                      visualize, that their technique improved, that anything transferred, or that
                      they are ready for anything else — and nothing here was recorded, so it is not
                      evidence of the session either. What happened is what you and the athlete saw.
                    </p>
                  </div>
                )}
              </section>

              <div {...hang('mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]', r.turn)}>
                {!atEnd && (
                  <button type="button" className="btn" onClick={next} disabled={paused}>
                    Next prompt
                  </button>
                )}
                <button type="button" className="btn btn--ghost" onClick={focusPrompt}>
                  Repeat this prompt
                </button>
                {/* At the end the fight is over: rebuilding the picture belongs
                    to the rounds, and what a coach wants there is the debrief
                    they just worked through, still holding what was typed. */}
                {atEnd ? (
                  <button type="button" className="btn btn--ghost" onClick={backToDebrief}>
                    Back to the debrief
                  </button>
                ) : resumeIndex === null ? (
                  <button type="button" className="btn btn--ghost" onClick={rebuildPicture}>
                    Rebuild the picture
                  </button>
                ) : (
                  <button type="button" className="btn btn--ghost" onClick={returnToFight}>
                    Back to {segments[resumeIndex]?.phase}
                  </button>
                )}
                {!atEnd && (
                  <button type="button" className="btn btn--ghost" onClick={togglePause}>
                    {paused ? 'Resume' : 'Pause'}
                  </button>
                )}
                {atEnd && (
                  <button type="button" className="btn btn--ghost" onClick={startOver}>
                    Start a new exposure
                  </button>
                )}
              </div>
            </>
          )}

          <aside {...hang('mt-[var(--s5)] border-t border-[color:var(--brass-700)] pt-[var(--s4)] text-[color:var(--bone-300)]', r.source, true)}>
            <p {...hang('t-label', r.small)}>Scenario and source</p>
            <p className={newLook ? undefined : 't-body mt-[var(--s2)]'}>
              {SCENARIO.id} · {SCENARIO.title} · {SCENARIO.opponentFamily} · {SCENARIO.difficulty} ·{' '}
              {SCENARIO.positionInFamily}
            </p>
            <p className={newLook ? undefined : 't-body mt-[var(--s2)]'}>{SCENARIO.tacticalProblem}</p>
            <p className={newLook ? undefined : 't-body mt-[var(--s2)]'}>
              {VISUALIZATION_CONTENT_SOURCE.document} · {VISUALIZATION_CONTENT_SOURCE.version} ·{' '}
              {VISUALIZATION_CONTENT_SOURCE.dated}
            </p>
            <p className={newLook ? undefined : 't-body mt-[var(--s2)]'}>
              Prerequisites are handled by you, in person: {SCENARIO.profile.prerequisiteSkills}
            </p>
            <p className={newLook ? undefined : 't-body mt-[var(--s2)]'}>
              A refresh starts a new unsaved exposure. This surface writes nothing and assigns
              nothing — drills, assignments and completions stay where they are.
            </p>
          </aside>

          <p className={newLook ? undefined : 'mt-[var(--s5)]'}>
            <BackHome />
          </p>
        </div>
      </main>
    </RoleSessionGate>
  );
}
