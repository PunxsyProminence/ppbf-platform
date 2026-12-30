'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import AthleteDrillExposurePanel from '@/components/AthleteDrillExposurePanel';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatGymStamp } from '@/src/lib/gymTime';
import type {
  AthleteIntelligenceReadModel,
  FormulaOutputEntry,
  IntelligenceSourceAvailability,
} from '@/src/server/pilot/athleteIntelligence';
import ClusterNav from '@/components/ClusterNav';
import { ATHLETE_INTELLIGENCE_PAGE } from '@/components/athleteRecordPages';
import { takeArrivalAthlete } from '@/components/decisionLoopArrival';
import { useRoomLook } from '@/components/look/roomLook';
import s from '../intelligence/RingCorner.module.css';

// THE SCREEN THAT READS WHAT THE ENGINE COMPUTES.
//
// pilot.shadow_formula_results has had a reachable writer since
// auto-calculation shipped: an athlete submits the Deep-Track sparring form,
// shadow/formulas/observations stores the observations, and
// detectAndRunCompletedFormulas runs every formula whose input set that
// submission completed. Results were written on every complete submission and
// NOTHING COULD READ THEM BACK -- both routes over them
// (shadow/formulas/results GET, coach/athlete-intelligence GET) had no caller
// in the product. The sparring page's own copy still declines to promise the
// athlete that a coach sees what they submitted, and it was right to.
//
// WHY THIS RENDERS ONE SECTION OF FOUR. GET coach/athlete-intelligence returns
// formula outputs, the attempts ledger, the transfer readout and accepted Film
// Study. Three of those already have their own screens -- /coach/attempt-log,
// /coach/transfer-check, /coach/video-analysis -- and re-rendering them here
// would put a second copy of the same facts on a fourth surface, which is how
// two screens start disagreeing about one record. Only the formula outputs had
// no reader, so only they are rendered. The other three are reported as
// AVAILABILITY ONLY, with a link to the surface that owns each: a coach still
// learns whether there is anything to go and read, and learns it from the same
// payload rather than from a guess.
//
// WHY THIS ROUTE AND NOT shadow/formulas/results. That route's GET uses
// listActiveFormulaResults, which orders by computed_at and takes the newest N
// ROWS -- so a formula that recomputes often buries one that does not, and the
// reader cannot tell that from the buried formula having no value at all
// (repository.ts states this, athleteIntelligence.pg.test.ts measures it).
// This route uses listLatestFormulaResultsPerOutput: one row per
// (formula, output), which is the question a coach is actually asking.
//
// NOTHING HERE WRITES, SCORES, RANKS OR DECIDES, and no gate is changed: the
// route's own two checks (role, then assertActorCanAccessAthlete on the
// caller-supplied athlete_id) remain the authority.

interface AthleteOption {
  athlete_id: string;
  full_name: string;
}

/**
 * Validation state -> badge.
 *
 * `badge--locked` is ABSENT ON PURPOSE. It means the top of the safety
 * ladder -- a person who may not participate -- and an invalid
 * formula result is an arithmetic fact about a calculation, not a safeguarding
 * one. `invalid` takes the restricted rung instead.
 */
const VALIDATION_DISPLAY: Record<string, { className: string; glyph: string; label: string }> = {
  valid: { className: 'badge badge--cleared', glyph: '✓', label: 'valid' },
  warning: { className: 'badge badge--monitor', glyph: '◉', label: 'warning' },
  invalid: { className: 'badge badge--restricted', glyph: '✕', label: 'invalid' },
  insufficient: { className: 'badge badge--filed', glyph: '▣', label: 'insufficient' },
  unsupported: { className: 'badge badge--filed', glyph: '▣', label: 'unsupported' },
};

function validationDisplay(state: string) {
  // An unrecognized state is still a state a coach must see, so it falls to
  // the neutral rung rather than disappearing.
  return VALIDATION_DISPLAY[state] ?? { className: 'badge badge--filed', glyph: '▣', label: state };
}

/** `MISSING_RPE` -> `missing rpe`, with the code kept beside it: this is a
 *  staff surface and the exact code is what a coach quotes when they ask why. */
function readableCode(code: string): string {
  return code.replaceAll('_', ' ').toLowerCase();
}

/**
 * Availability, in words that cannot be mistaken for reassurance.
 *
 * `none_recorded` means NOTHING WAS RECORDED. The read model's own header says
 * it does not mean the athlete is fine, improving, or without problems, and
 * this is the only place that wording reaches a person -- so it is said here,
 * not implied by an empty list.
 */
function availabilityLine(availability: IntelligenceSourceAvailability, count: number): string {
  return availability === 'available'
    ? `${count} recorded`
    : 'Nothing recorded — which is not the same as nothing wrong';
}

/* Personal baseline (MVP-09) items, by check-in column. Copy PROPOSED (L50). */
const BASELINE_ITEM_LABELS: Record<string, string> = {
  sleep_hours: 'Sleep (hours)',
  energy: 'Energy (1-5)',
  soreness: 'Soreness (1-5)',
  stress: 'Stress (1-5)',
  mood: 'Mood (1-5)',
};

/** The corner of the ring in the new look (one room with the Morning Read), or the old drawing. The words are one. */
const drawnAs = (corner: boolean) => ({
  as: (mine: string, old: string, paper = false) =>
    corner ? { className: mine, ...(paper ? { 'data-paper': true } : {}) } : { className: old },
  size: (step: string) => (corner ? undefined : { fontSize: `var(--t-${step})` }),
});

function FormulaOutputCard({ entry, corner }: { entry: FormulaOutputEntry; corner: boolean }) {
  const { as, size } = drawnAs(corner);
  const { result } = entry;
  const display = validationDisplay(result.validation.state);
  const computed = formatGymStamp(result.computedAt);
  const metricKey = typeof result.parameters.metricKey === 'string' ? result.parameters.metricKey : null;
  // The check-in baseline is the day-window policy; the older 8-12 entry one
  // has its own thresholds, so the check-in wording is not put on it.
  const checkInBaseline = result.formulaId === 'MVP-09' && 'windowDays' in result.parameters;
  const baselineItem = checkInBaseline && metricKey
    ? BASELINE_ITEM_LABELS[metricKey] ?? metricKey
    : null;
  // 7-13 entries: the engine's SHORT_BASELINE warning (Jason: "provisional"
  // until about 14). Under 7 the result carries no value and says why below.
  const provisional = checkInBaseline && result.validation.warnings.includes('SHORT_BASELINE');

  return (
    <li {...as(s.printed, 'mat-leather rounded-[var(--r-md)] p-[var(--s3)]', true)}>
      <div {...as(s.line, 'flex flex-wrap items-center gap-[var(--s3)]')}>
        <span className={display.className}><i aria-hidden="true">{display.glyph}</i>{display.label}</span>
        <span {...as(s.what, 't-body font-semibold text-[color:var(--bone-100)]')}>
          {result.formulaId}{baselineItem ? ` · ${baselineItem}` : ''} · {result.outputKey}
        </span>
        {provisional && (
          <span className="badge badge--filed" data-testid="baseline-provisional">
            <i aria-hidden="true">▣</i>Provisional: fewer than 14 check-ins in the last 28 days
          </span>
        )}
        <span {...as(s.small, 't-data')} style={size('xs')}>
          formula v{result.formulaVersion} · policy {result.policyVersion}
        </span>
      </div>

      {/* THE VALUE, or the named reason there is not one. A null value is never
          shown as 0, blank or a dash on its own: "no value" and "zero" are
          different facts about an athlete's training. */}
      <p {...as(result.value === null ? s.none : s.value, 't-data mt-[var(--s2)] text-[color:var(--bone-100)]')} style={size('lg')}>
        {result.value === null
          ? <span data-testid="no-value">No value — {baselineItem && result.unavailableReason === 'INSUFFICIENT_HISTORY'
              ? 'Needs 7 check-ins in the last 28 days'
              : result.unavailableReason
                ? `${readableCode(result.unavailableReason)} (${result.unavailableReason})`
                : 'no reason recorded'}</span>
          : <span data-testid="value">{result.value} <span style={size('sm')}>{result.unit}</span></span>}
      </p>

      {/* CONFIDENCE NEVER TRAVELS ALONE. MVP-10 can carry confidence
          INSUFFICIENT beside a real value whose validation state is `valid`
          (the engine's confidenceOverride). Read on its own that confidence
          says "insufficient" over a number that is fine, so the state it
          qualifies is repeated in the same sentence rather than left to the
          badge above. */}
      <p {...as(s.quality, 't-body mt-[var(--s2)]')} style={size('sm')} data-testid="quality-line">
        Validation {result.validation.state} · confidence {result.quality.confidence}
        {' · '}completeness {Math.round(result.quality.completeness * 100)}%
        {result.quality.worstSourceQuality
          ? ` · weakest source ${result.quality.worstSourceQuality}`
          : ' · no source quality recorded'}
      </p>

      {result.validation.hardBlocks.length > 0 && (
        <p {...as(s.small, 't-body mt-[var(--s2)]')} style={size('sm')}>
          Blocked by: {result.validation.hardBlocks.map(readableCode).join(', ')}
        </p>
      )}
      {result.validation.warnings.length > 0 && (
        <p {...as(s.small, 't-body mt-[var(--s2)]')} style={size('sm')}>
          Warnings: {result.validation.warnings.map(readableCode).join(', ')}
        </p>
      )}

      {/* NOT "awaiting review". `humanReviewRequired` is copied from the
          formula DEFINITION at compute time; it is identical on every result
          that formula will ever produce, and nothing anywhere updates
          pilot.shadow_formula_results to clear it. Rendered as a queue state
          it would say "awaiting review" forever, for every result, and teach a
          coach that the words mean nothing. It is a property of the FORMULA
          and is worded as one. There is also no per-result review control
          here: `perResultReviewState` is always null because no column, table
          or writer for it exists, and this screen does not invent a place to
          put one. */}
      {entry.formulaRequiresHumanReview && (
        <p {...as(s.small, 't-body mt-[var(--s2)]')} style={size('sm')} data-testid="human-review-note">
          This formula is defined as one whose outputs a human should read before they are
          acted on. It is a standing property of {result.formulaId}, not a review queued
          against this result.
        </p>
      )}

      <p {...as(s.when, 't-data mt-[var(--s2)]')} style={size('xs')}>
        Computed {computed ?? result.computedAt} from {result.inputObservationIds.length}
        {result.inputObservationIds.length === 1 ? ' observation' : ' observations'}
      </p>
    </li>
  );
}

export default function AthleteIntelligencePage() {
  const corner = useRoomLook('cornerNotes') === 'new';
  const { as, size } = drawnAs(corner);
  const [athletes, setAthletes] = useState<AthleteOption[]>([]);
  const [athleteId, setAthleteId] = useState('');
  const [rosterFailed, setRosterFailed] = useState(false);
  const [rosterTry, setRosterTry] = useState(0);
  const [model, setModel] = useState<AthleteIntelligenceReadModel | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // The athlete a link handed to this page (lane AS-11, CF-15; Passbook's
  // line): undefined until it is taken, once, on the first mount; then the id
  // until the roster answers, then null.
  const arrivalAthleteRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (arrivalAthleteRef.current === undefined) {
      arrivalAthleteRef.current = takeArrivalAthlete(ATHLETE_INTELLIGENCE_PAGE);
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/pilot/athletes/list`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('roster read failed');
        const payload = (await response.json()) as { items?: AthleteOption[] };
        if (controller.signal.aborted) return;
        // An answer with no list is an unreadable read, not an empty roster.
        if (!Array.isArray(payload.items)) throw new Error('roster read unreadable');
        const items = payload.items;
        setAthletes(items);
        // Chosen only if this page's own roster, which the server answers,
        // lists them; anything else opens with nobody chosen, as it always did.
        const arriving = arrivalAthleteRef.current;
        arrivalAthleteRef.current = null;
        if (arriving && items.some((athlete) => athlete.athlete_id === arriving)) {
          setLoading(true);
          setAthleteId(arriving);
        }
      } catch {
        if (controller.signal.aborted) return;
        // A failed roster read says so and offers Retry; it must not look like
        // an empty gym. The arriving athlete stays held (arrivalAthleteRef is
        // only cleared by a read that answered), so a Retry that succeeds
        // still opens them.
        setRosterFailed(true);
      }
    })();
    return () => controller.abort();
  }, [rosterTry]);

  const reload = useCallback(async (id: string, signal?: AbortSignal) => {
    const response = await fetch(
      `${apiBase()}/api/pilot/coach/athlete-intelligence?athlete_id=${encodeURIComponent(id)}`,
      { credentials: 'include', signal },
    );
    if (!response.ok) throw new Error('This athlete’s computed values could not be read.');
    const payload = (await response.json()) as Partial<AthleteIntelligenceReadModel>;
    // A payload without the section is an UNREADABLE result, not an empty one.
    // Defaulting it to [] here would render "nothing computed" over a read that
    // never happened -- the difference between "no formula has run" and "we
    // could not tell", on a screen whose whole job is to say which.
    if (!payload || !payload.formulaOutputs) {
      throw new Error('This athlete’s computed values could not be read.');
    }
    setModel(payload as AthleteIntelligenceReadModel);
  }, []);

  useEffect(() => {
    if (!athleteId) return;
    const controller = new AbortController();
    void (async () => {
      try {
        await reload(athleteId, controller.signal);
        if (controller.signal.aborted) return;
        setErrorMessage(null);
        setLoading(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        setModel(null);
        setErrorMessage(error instanceof Error
          ? error.message
          : 'This athlete’s computed values could not be read.');
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [athleteId, reload]);

  const outputs = model?.formulaOutputs;

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      {/* THIS SCREEN PAINTS NO ROOM CLASS, DELIBERATELY -- and this note avoids
          spelling the class prefix. Until 2026-10-02 legacyVisualVocabulary.test.ts
          counted raw occurrences, comments included, which is why; that test
          was removed (OD-2026-10-02-004) and the spelling can be relaxed when
          someone is next in this note.

          Rooms were retired as a visual concept by owner decision on
          2026-08-23. The peer coach surfaces beside this one all paint theirs;
          that is older work, not a pattern to copy. No test requires the paint
          to match the door any more, and the door in buildingMap.ts still files this page under
          `room: 'floor'` -- kept by that same decision as STRUCTURAL METADATA,
          which is routing, not appearance. */}
      <main {...as('room', 'min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]')}>
        <div {...as(s.room, 'mx-auto w-full max-w-4xl')}>
          <header {...as(s.top, 'mb-[var(--s5)]')}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 {...as('t-command', 't-command mt-[var(--s3)]')} style={{ fontSize: corner ? 'clamp(34px, 3.9vw, 56px)' : 'var(--t-xl)' }}>Athlete Intelligence</h1>
            <ClusterNav cluster="who-needs-me" />
            <p {...as(s.says, 't-body mt-[var(--s3)] text-[color:var(--bone-300)]', true)}>
              The latest computed value of every formula output for one athlete, with what
              qualifies it — validation, confidence, completeness and the weakest source
              behind it. These are computed automatically when a submission completes a
              formula&rsquo;s inputs. Read-only: nothing here scores, ranks, compares one
              athlete to another, or decides anything.
            </p>
          </header>

          {errorMessage && (
            <div {...as(s.failed, 'mat-leather rounded-[var(--r-md)] p-[var(--s3)]', true)} role="alert">
              <p {...as(s.first, 't-body font-semibold text-[color:var(--bone-100)]')}>{errorMessage}</p>
              <p {...as(s.small, 't-body mt-[var(--s2)]')} style={size('sm')}>
                Nothing is shown below, because a failed read is not an empty record.
              </p>
            </div>
          )}

          {rosterFailed && (
            <div {...as(s.failed, 'mat-leather mb-[var(--s4)] rounded-[var(--r-md)] p-[var(--s3)]', true)} role="alert">
              <p {...as(s.first, 't-body font-semibold text-[color:var(--bone-100)]')}>Your roster could not be loaded.</p>
              <button
                type="button"
                {...as('btn btn--ghost', 'btn btn--ghost mt-[var(--s2)]')}
                onClick={() => { setRosterFailed(false); setRosterTry((n) => n + 1); }}
              >
                Retry
              </button>
            </div>
          )}

          <div {...as(s.picker, 'field mb-[var(--s5)] md:max-w-sm')}>
            <label className="t-label" htmlFor="intelligence-athlete">Athlete</label>
            <select id="intelligence-athlete" className="select" value={athleteId}
              onChange={(e) => { setLoading(e.target.value !== ''); setAthleteId(e.target.value); }}>
              <option value="">Choose an athlete</option>
              {athletes.map((athlete) => (
                <option key={athlete.athlete_id} value={athlete.athlete_id}>{athlete.full_name}</option>
              ))}
            </select>
          </div>

          {/* What to do first (lane AS-11, app scrub CS-19; the words approved
              as written, Q9 = A). Shown only when the picker has athletes to
              choose from: a failed roster read shows its own message with
              Retry, and a prompt to choose from nothing would point nowhere. */}
          {!athleteId && athletes.length > 0 && (
            <p {...as(s.scrap, 't-body mb-[var(--s5)] text-[color:var(--bone-300)]', true)}>
              Choose an athlete to see what has been computed for them.
            </p>
          )}

          {athleteId && loading && (
            <div {...as(s.scrap, 'flex justify-center py-[var(--s6)]', true)}>
              <span className="working">Reading computed values...</span>
            </div>
          )}

          {athleteId && !loading && outputs && (
            <>
              <section aria-labelledby="formula-outputs-heading" {...(corner ? { className: s.side } : {})}>
                <h2 id="formula-outputs-heading" {...as(s.pad, 't-command')} style={size('lg')}>
                  Formula outputs
                </h2>
                {outputs.availability === 'none_recorded' ? (
                  <div {...as(s.scrap, 'mat-leather mt-[var(--s3)] rounded-[var(--r-lg)]', true)}>
                    <div className="empty">
                      <div className="empty-title">Nothing has been computed for this athlete</div>
                      <p className="empty-msg mx-auto">
                        That is not a clean bill of health. It means no formula has had a
                        complete set of inputs yet — absence of evidence is not evidence.
                      </p>
                    </div>
                  </div>
                ) : (
                  <ul {...as(`${s.rope} ${s.tapes}`, 'mt-[var(--s3)] space-y-[var(--s2)]')}>
                    {outputs.items.map((entry) => (
                      <FormulaOutputCard
                        key={`${entry.result.formulaId}:${entry.result.outputKey}:${entry.result.resultId}`}
                        entry={entry}
                        corner={corner}
                      />
                    ))}
                  </ul>
                )}
              </section>

              {/* AVAILABILITY, NOT A SECOND COPY. Each of these is fully
                  rendered on the surface that owns it; saying here whether
                  there is anything to go and read costs one line and creates
                  no second version of the record to disagree with. */}
              <section aria-labelledby="elsewhere-heading" {...as(s.side, 'mt-[var(--s5)]')}>
                <h2 id="elsewhere-heading" {...as(s.pad, 't-command')} style={size('lg')}>
                  Read on their own screens
                </h2>
                <p {...as(s.scrap, 't-body mt-[var(--s2)]', true)} style={size('sm')}>
                  The same read carries three more sources. They are shown where they belong
                  rather than repeated here, so one record never has two screens telling
                  different stories about it.
                </p>
                <ul {...as(s.rope, 'mt-[var(--s3)] space-y-[var(--s2)]')}>
                  <li {...as(s.slip, 'mat-leather rounded-[var(--r-md)] p-[var(--s3)]', true)}>
                    <span {...as(s.first, 't-body font-semibold text-[color:var(--bone-100)]')}>Training attempts</span>
                    <span {...as(s.count, 't-body')}> — {availabilityLine(
                      model.trainingAttempts.availability, model.trainingAttempts.items.length)}.</span>
                    {' '}<Link href="/coach/attempt-log" className="btn btn--ghost">Attempt Log</Link>
                  </li>
                  <li {...as(s.slip, 'mat-leather rounded-[var(--r-md)] p-[var(--s3)]', true)}>
                    <span {...as(s.first, 't-body font-semibold text-[color:var(--bone-100)]')}>
                      Metric transfer, last {model.metricTransfer.windowDays} days
                    </span>
                    <span {...as(s.count, 't-body')}> — {availabilityLine(
                      model.metricTransfer.availability, model.metricTransfer.items.length)}.</span>
                    {' '}<Link href="/coach/transfer-check" className="btn btn--ghost">Transfer Check</Link>
                  </li>
                  <li {...as(s.slip, 'mat-leather rounded-[var(--r-md)] p-[var(--s3)]', true)}>
                    <span {...as(s.first, 't-body font-semibold text-[color:var(--bone-100)]')}>
                      Film Study a coach has accepted
                    </span>
                    <span {...as(s.count, 't-body')}> — {availabilityLine(
                      model.reviewedFilmStudy.availability, model.reviewedFilmStudy.items.length)}.</span>
                    {' '}<Link href="/coach/video-analysis" className="btn btn--ghost">Video Analysis</Link>
                  </li>
                </ul>
              </section>

              <p {...as(s.taken, 't-data mt-[var(--s5)]', true)} style={size('xs')}>
                Read taken {formatGymStamp(model.generatedAt) ?? model.generatedAt}. Every item above
                carries its own timestamp; this one is only when the page asked.
              </p>
            </>
          )}

          {/* DRILL EXPOSURE HAS NO OTHER SCREEN, so unlike the three sources above it is rendered
              here in full. Its own read, so a failed formula read does not hide it. */}
          {athleteId && <AthleteDrillExposurePanel key={athleteId} athleteId={athleteId} drawn={corner ? s : undefined} />}

          <div {...as(s.apron, 'mt-[var(--s5)]')}>
            <Link href="/coach/transfer-check" className="btn btn--ghost">Transfer Check</Link>{' '}
            <Link href="/coach/intelligence" className="btn btn--ghost">The Morning Read</Link>
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
