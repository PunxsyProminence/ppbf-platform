'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';

import CalibrationClipPicker from '@/components/CalibrationClipPicker';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatDurationMs, formatMediaOffset } from '@/src/lib/clipTime';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';
import s from '@/components/TaleOfTheTape.module.css';

/**
 * WHERE THE TWO COACHES DISAGREED. One clip, both readings, side by side.
 *
 * READ-ONLY, AND THAT IS THE WHOLE DESIGN. There is no control on this page
 * that changes anything: no adjudication, no "accept A", no gold nomination,
 * no re-open. Every one of those is a decision with its own record, its own
 * gate and its own migration, and putting a button for one here before that
 * exists would either do nothing or do something nobody agreed to. The only
 * links are navigation.
 *
 * WHAT IS DELIBERATELY NOT SHOWN.
 *
 *   1. ANY SINGLE NUMBER FOR HOW WELL THEY AGREED. No rate, no kappa, no
 *      score, no percentage. comparison.ts refuses to compute one because the
 *      weights nobody has measured would decide the answer, and because the
 *      number would be read instantly as a verdict on two coaches. A page that
 *      divided the counts below by anything would put it back without the
 *      argument, so the counts are shown as counts and the denominator is left
 *      to whoever is asking.
 *   2. ANYTHING ABOUT THE ATHLETE. This screen measures the annotation
 *      process. Two coaches disagreeing about a punch is a fact about the
 *      vocabulary, the footage and the two people, in some mixture nothing
 *      here can separate. It says nothing about whoever is in the frame.
 *   3. A VERDICT ON WHO WAS RIGHT. An action only one coach recorded is not
 *      evidence the action did not happen -- only that it was not annotated.
 *      The table says that in as many words rather than leaving the reader to
 *      supply the inference.
 *
 * The server refuses this read entirely until BOTH annotators have submitted,
 * so there is no partial state for this page to render and no "waiting on the
 * other coach" progress to leak. See the route's own header for why it loads
 * through blinding.ts rather than through the unblinded org-scoped loaders.
 */

/* ------------------------------------------------------------------ *
 * Wire shapes, declared here rather than imported from the calibration
 * modules: those import ./db, and importing one as a VALUE into a
 * 'use client' component would pull the Postgres driver into the browser
 * bundle. Same reason app/teach-shadow/annotation/page.tsx restates them.
 * ------------------------------------------------------------------ */

interface CalibrationClip {
  calibration_clip_id: string;
  clip_code: string;
  start_ms: number;
  end_ms: number;
  primary_sampling_reason: string;
}

interface AnnotationEvent {
  event_id: string;
  event_class: string;
  actor_track: string;
  start_ms: number;
  end_ms: number;
  punch_type: string | null;
  defense_type: string | null;
  visibility: string;
  certainty: string;
}

interface Disagreement {
  category: string;
  field: string;
  valueA: string | null;
  valueB: string | null;
  deltaMs?: number;
}

interface EventPairing {
  outcome: 'MATCHED' | 'MATCH_AMBIGUOUS' | 'ONLY_IN_A' | 'ONLY_IN_B';
  eventA: AnnotationEvent | null;
  eventB: AnnotationEvent | null;
  candidateCount: number;
  disagreements: Disagreement[];
}

interface Comparison {
  calibrationClipId: string;
  annotationSetIdA: string;
  annotationSetIdB: string;
  annotatorAccountIdA: string;
  annotatorAccountIdB: string;
  ontologyVersion: string;
  matchingPolicy: {
    policyVersion: string;
    calibrationState: string;
    overlapToleranceMs: number;
  };
  pairings: EventPairing[];
}

interface ComparisonResponse {
  ok?: boolean;
  error?: string;
  clip?: CalibrationClip;
  comparison?: Comparison;
  disagreement_counts?: Record<string, number>;
  /** OD-2026-08-29-003. Present instead of a comparison when the clip carries
   *  three or more submitted readings and nobody has said which two. Not an
   *  error: the question is the answer until a person picks. */
  pair_selection_required?: boolean;
  candidate_sets?: CandidateSet[];
}

interface CandidateSet {
  annotation_set_id: string;
  annotator_account_id: string;
}

/** Every unordered pair of the candidates, in the order they were returned.
 *
 *  Links rather than a form, because this page reads its whole state from the
 *  URL: a chosen pair is then shareable and back-navigable, and picking one is
 *  the same kind of act as opening the clip. Every pair is offered rather than
 *  a "first two" shortcut -- offering a default is how row order quietly
 *  becomes the study's answer, which is what the ruling replaced. */
function candidatePairs(sets: CandidateSet[]): Array<[CandidateSet, CandidateSet]> {
  const pairs: Array<[CandidateSet, CandidateSet]> = [];
  for (let i = 0; i < sets.length; i += 1) {
    for (let j = i + 1; j < sets.length; j += 1) pairs.push([sets[i], sets[j]]);
  }
  return pairs;
}

/** What each pairing outcome MEANS, in the words the module's own docblock
 *  uses. Not a judgement, and never "A was right". */
function outcomeLabel(pairing: EventPairing): string {
  switch (pairing.outcome) {
    case 'MATCHED':
      return 'Paired';
    case 'MATCH_AMBIGUOUS':
      return `No honest pairing (overlaps ${pairing.candidateCount} on the other side)`;
    case 'ONLY_IN_A':
      return 'Recorded by A only';
    default:
      return 'Recorded by B only';
  }
}

/** One annotator's reading of one moment, or an explicit absence. */
function readingText(event: AnnotationEvent | null): string {
  if (!event) return 'Not recorded';
  const span = `${formatMediaOffset(event.start_ms)} – ${formatMediaOffset(event.end_ms)}`;
  const kind = event.punch_type ?? event.defense_type ?? event.event_class;
  return `${span} · ${kind} · ${event.actor_track} · ${event.visibility}/${event.certainty}`;
}

function differenceText(disagreement: Disagreement): string {
  const values = `${disagreement.valueA ?? '—'} vs ${disagreement.valueB ?? '—'}`;
  return disagreement.deltaMs === undefined
    ? `${disagreement.category} · ${disagreement.field}: ${values}`
    : `${disagreement.category} · ${disagreement.field}: ${values} (${disagreement.deltaMs > 0 ? '+' : ''}${disagreement.deltaMs}ms)`;
}

function CalibrationReviewTable() {
  // One page, two drawings: the read and the words are the same lines, and only what they are drawn on is chosen here. In
  // the new look, the tale of the tape: one coach's reading on either side of a tailor's tape.
  const newLook = useRoomLook('calibrationDesk') === 'new';
  const hang = (old: string, tape: string, paper = false) =>
    newLook ? { className: tape, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  // A row drawn as a card is still a row: some browsers drop a table's parts when they are laid out as anything else.
  const part = (role: string) => (newLook ? { role } : {});
  /** One fact on a card. Its column's name is written beside it, because the head of the table is not drawn. */
  const cell = (label: string, tape: string) => (newLook ? { role: 'cell', className: tape, 'data-label': label } : {});
  const searchParams = useSearchParams();
  const clipId = searchParams.get('calibration_clip_id')?.trim() ?? '';

  const selectedA = searchParams.get('set_a')?.trim() ?? '';
  const selectedB = searchParams.get('set_b')?.trim() ?? '';

  const [payload, setPayload] = useState<ComparisonResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(clipId !== '');

  useEffect(() => {
    if (!clipId) return undefined;

    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/pilot/calibration/comparison?calibration_clip_id=${encodeURIComponent(clipId)}`
          + (selectedA && selectedB
            ? `&set_a=${encodeURIComponent(selectedA)}&set_b=${encodeURIComponent(selectedB)}`
            : ''),
          { credentials: 'include', signal: controller.signal },
        );
        const body = (await response.json()) as ComparisonResponse;
        if (controller.signal.aborted) return;

        if (!response.ok) {
          // The server's own words. Its refusals were written for an
          // organization administrator to read -- "this clip is not ready for
          // adjudication" is the answer, and replacing it with a house style
          // message would tell them less than the platform knows.
          setErrorMessage(body.error ?? 'This comparison could not be loaded.');
          setPayload(null);
        } else {
          setPayload(body);
          setErrorMessage(null);
        }
        setLoading(false);
      } catch (error) {
        // An aborted load is the page unmounting, not a failure to report.
        if (controller.signal.aborted) return;
        setErrorMessage(
          error instanceof Error ? error.message : 'This comparison could not be loaded.',
        );
        setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [clipId, selectedA, selectedB]);

  const pairSelectionRequired = payload?.pair_selection_required === true;
  const candidates = payload?.candidate_sets ?? [];
  const comparison = payload?.comparison;
  const clip = payload?.clip;
  const counts = payload?.disagreement_counts;

  return (
    <main className="min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
      {/* This surface paints no room of its own. Rooms were retired as a VISUAL
          concept by owner decision on 2026-08-23: a page is no longer required
          to paint one. Until 2026-10-02 a test (legacyVisualVocabulary.test.ts)
          capped the class family by raw occurrences, comments included; that
          cap is gone (OD-2026-10-02-004). The door in buildingMap.ts still files
          this surface under 'office' as structural metadata, which is the half
          of the taxonomy that decision kept. */}
      <div {...hang('mx-auto w-full max-w-5xl', s.room)}>
        <header {...hang('mb-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Front Office · Calibration</p>
          <h1 {...(newLook ? { className: 't-command' } : { className: 't-command mt-[var(--s3)]', style: { fontSize: 'var(--t-xl)' } })}>
            Calibration Review
          </h1>
          <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', `t-body ${s.lead}`)}>
            Both independent readings of one study clip, side by side. Read-only: nothing on this
            page settles anything, and no action recorded by one coach and not the other is
            evidence that it did not happen — only that it was not annotated.
          </p>
        </header>

        {/* BOA-01 (lane SH): with no clip in the address, pick one here
            rather than a dead end that names a URL parameter. */}
        {!clipId && <CalibrationClipPicker basePath="/admin/calibration/review" />}

        {/* alert--warning and ▲, never alert--critical and ✕. alert--critical
            wears --locked, which means the top of the safety ladder -- a
            person who may not participate. A clip that is not ready for
            review, or a fetch that failed, is emphatically not that, and
            borrowing the medical stop for it would blunt the one signal that
            has to keep meaning what it says. Red itself is not reserved
            (OD-2026-09-29-001); the --locked meaning is kept. */}
        {errorMessage && (
          <div {...hang('alert alert--warning', `alert alert--warning ${s.note}`)} role="alert">
            <span className="alert-icon" aria-hidden="true">▲</span>
            <div className="alert-body">
              <p className="alert-title">Not shown</p>
              <p className="alert-msg">{errorMessage}</p>
            </div>
          </div>
        )}

        {loading && !errorMessage && (
          <div {...hang('flex justify-center py-[var(--s7)]', s.wait, true)}>
            <span className="working">Loading both readings…</span>
          </div>
        )}

        {pairSelectionRequired && (
          <section
            data-testid="pair-selection"
            {...hang('mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]', s.which, true)}
          >
            {/* NOT the --locked medical stop. A clip waiting on a choice is not
                a person who may not participate, and borrowing that signal
                here blunts the one that has to keep meaning what it says. */}
            <p {...hang('alert alert--warning mb-[var(--s3)]', `alert alert--warning ${s.note}`)}>
              <span aria-hidden="true">▲</span>{' '}
              This clip has {candidates.length} submitted readings. A comparison reads exactly
              two, and which two is yours to choose — nothing here picks for you.
            </p>
            <ul {...hang('flex flex-col gap-[var(--s2)]', s.pairs)}>
              {candidatePairs(candidates).map(([a, b]) => (
                <li key={`${a.annotation_set_id}:${b.annotation_set_id}`}>
                  <a
                    {...hang('underline', s.pair)}
                    href={`/admin/calibration/review?calibration_clip_id=${encodeURIComponent(clipId)}`
                      + `&set_a=${encodeURIComponent(a.annotation_set_id)}`
                      + `&set_b=${encodeURIComponent(b.annotation_set_id)}`}
                  >
                    {a.annotator_account_id} and {b.annotator_account_id}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )}

        {comparison && clip && (
          <>
            <section {...hang('mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]', s.bill, true)}>
              <h2 className="t-command" style={newLook ? undefined : { fontSize: 'var(--t-md)' }}>
                Clip {clip.clip_code}
              </h2>
              <p {...(newLook ? { className: s.facts } : { className: 't-data mt-[var(--s2)]', style: { fontSize: 'var(--t-xs)' } })}>
                {formatDurationMs(clip.end_ms - clip.start_ms)} · sampled for{' '}
                {clip.primary_sampling_reason} · vocabulary {comparison.ontologyVersion}
              </p>
              {/* The matching rule travels with every comparison and is stated
                  here rather than assumed, because it decides which two marks
                  count as the same moment -- and it is not calibrated. */}
              <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', `t-body ${s.rule}`)}>
                Pairing rule: {comparison.matchingPolicy.policyVersion}, tolerance{' '}
                {comparison.matchingPolicy.overlapToleranceMs}ms —{' '}
                {comparison.matchingPolicy.calibrationState}.{' '}
                {comparison.matchingPolicy.overlapToleranceMs > 0
                  ? `Marks whose spans overlap pair first; a mark that overlaps nothing pairs with one within ${comparison.matchingPolicy.overlapToleranceMs}ms, and time differences of ${comparison.matchingPolicy.overlapToleranceMs}ms or less are not disagreements.`
                  : 'Two marks are the same moment only when the spans the coaches actually drew overlap.'}
              </p>
              <p {...(newLook ? { className: s.corners } : { className: 't-data mt-[var(--s3)]', style: { fontSize: 'var(--t-xs)' } })}>
                A: {comparison.annotatorAccountIdA} · B: {comparison.annotatorAccountIdB}
              </p>
            </section>

            <section {...hang('mat-paper overflow-x-auto rounded-[var(--r-lg)] p-[var(--s5)]', s.tale)}>
              <table {...hang('ledger', s.rounds)} {...part('table')}>
                <caption {...hang('text-left', s.caption)}>Every action either coach marked</caption>
                <thead {...part('rowgroup')}>
                  <tr {...part('row')}>
                    <th scope="col" {...part('columnheader')}>Pairing</th>
                    <th scope="col" {...part('columnheader')}>Coach A read</th>
                    <th scope="col" {...part('columnheader')}>Coach B read</th>
                    <th scope="col" {...part('columnheader')}>What differs</th>
                  </tr>
                </thead>
                <tbody {...part('rowgroup')}>
                  {comparison.pairings.map((pairing) => (
                    <tr
                      key={pairing.eventA?.event_id ?? pairing.eventB?.event_id}
                      {...(newLook ? { role: 'row', className: s.round, 'data-paper': true } : {})}
                    >
                      <td {...cell('Pairing', s.outcome)}>{outcomeLabel(pairing)}</td>
                      <td {...cell('Coach A read', pairing.eventA ? s.read : s.blank)}>{readingText(pairing.eventA)}</td>
                      <td {...cell('Coach B read', pairing.eventB ? s.read : s.blank)}>{readingText(pairing.eventB)}</td>
                      <td {...cell('What differs', s.differs)}>
                        {pairing.disagreements.length === 0 ? (
                          pairing.outcome === 'MATCHED'
                            ? 'Nothing — both readings agree on every field'
                            : 'Not comparable field by field'
                        ) : (
                          <ul>
                            {pairing.disagreements.map((disagreement) => (
                              <li key={`${disagreement.category}-${disagreement.field}`}>
                                {differenceText(disagreement)}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {comparison.pairings.length === 0 && (
                <p {...hang('t-body mt-[var(--s3)]', `t-body ${s.none}`, true)}>
                  Both coaches submitted and neither marked anything on this clip.
                </p>
              )}
            </section>

            {counts && (
              <section data-kept="" {...hang('mat-paper mt-[var(--s5)] overflow-x-auto rounded-[var(--r-lg)] p-[var(--s5)]', s.tally, true)}>
                <table {...hang('ledger', s.ruled)}>
                  <caption {...hang('text-left', s.head)}>
                    Disagreements by category — counts, with no denominator
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Category</th>
                      <th scope="col">Count</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(counts).map(([category, count]) => (
                      <tr key={category}>
                        <td>{category}</td>
                        {/* Every category is listed even at zero, so a zero is
                            a measured zero rather than a missing row somebody
                            has to guess about. */}
                        <td>{count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', `t-body ${s.rule}`)}>
                  There is no overall agreement figure here, and that is deliberate. A rate needs
                  a decision about what it is a rate of, and the weights that would collapse
                  fifteen categories into one number have not been measured.
                </p>
              </section>
            )}
          </>
        )}

        <div {...hang('mt-[var(--s6)]', s.doors)}>
          <BackHome />
        </div>
      </div>
    </main>
  );
}

/**
 * One clip, and one pair of readings, at a time: another address starts the page over. Nothing of the clip before stays
 * on it while the next is read.
 */
function ReviewAtThisAddress() {
  const at = useSearchParams();
  return <CalibrationReviewTable key={['calibration_clip_id', 'set_a', 'set_b'].map((one) => at.get(one) ?? '').join(' ')} />;
}

export default function CalibrationReviewPage() {
  return (
    // useSearchParams needs a Suspense boundary to prerender -- the same
    // pattern app/admin/payments/page.tsx uses.
    <RoleSessionGate allowedRoles={['admin']}>
      <Suspense
        fallback={(
          <main className="min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
            <p className="t-body">Loading the calibration review…</p>
          </main>
        )}
      >
        <ReviewAtThisAddress />
      </Suspense>
    </RoleSessionGate>
  );
}
