'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';

import CalibrationClipPicker from '@/components/CalibrationClipPicker';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatDurationMs, formatMediaOffset } from '@/src/lib/clipTime';
import { fighterLabel } from '@/src/server/pilot/calibration/ontology';
import BackHome from '@/components/BackHome';
import { bringIntoSight } from '@/components/look/bringIntoSight';
import { useRoomLook } from '@/components/look/roomLook';
import s from '@/components/TaleOfTheTape.module.css';

/**
 * SETTLING A DISAGREEMENT. One clip, one decision at a time.
 *
 * This is the write half of the calibration review pair. The read half shows
 * WHERE two coaches disagreed; this screen records WHAT the disagreement
 * actually was -- whose reading is accepted, whether the two were equivalent
 * after all, whether an action only one coach marked really happened, or that
 * the footage cannot settle it.
 *
 * ---------------------------------------------------------------------------
 * NOTHING ON THIS PAGE DECIDES ANYTHING BY ITSELF, and the server refuses
 * every request it cannot justify. The route behind it loads through
 * blinding.ts, so a clip where either coach is still working is refused
 * outright -- there is no partial state for this form to submit against and no
 * "waiting on the other coach" progress to leak.
 *
 * WHAT IS DELIBERATELY NOT HERE.
 *
 *   1. NO EDIT AND NO DELETE. An adjudication is a record of a decision, and
 *      the module behind this screen offers record and read and nothing else.
 *      A control that appeared to revise one would either do nothing or do
 *      something nobody agreed to.
 *   2. NO WAY TO TOUCH EITHER READING. The two annotations are the
 *      measurement. They are frozen by trigger after submission and there is
 *      no code path from here to them -- a reviewer who could edit them would
 *      be destroying the data in the act of interpreting it.
 *   3. NO SCORE, NO AGREEMENT FIGURE, NO RANKING. Not of the clip, not of the
 *      two coaches. Counting how often a reviewer sided with one of them would
 *      be an accuracy figure by another name, and the weights that would make
 *      it mean anything have not been measured.
 *   4. NOTHING ABOUT THE ATHLETE. This screen measures the annotation process.
 *      Two coaches disagreeing about a punch is a fact about the vocabulary,
 *      the footage and the two people, in some mixture nothing here can
 *      separate.
 *
 * ---------------------------------------------------------------------------
 * THE VOCABULARIES COME FROM THE SERVER, and are not retyped into <option>
 * tags here. adjudication.ts imports ./db, so importing its arrays as values
 * into a 'use client' component would pull the Postgres driver into the
 * browser bundle -- the same reason teach-shadow/annotation/page.tsx restates its
 * wire shapes and imports only ontology.ts, which has no imports at all.
 * Retyping five controlled vocabularies is how a vocabulary drifts the moment
 * a second surface renders it, so the GET carries them instead.
 *
 * NO RULE IS RE-STATED IN THIS FILE EITHER. A missed-event verdict only
 * applies where one annotator recorded nothing, and a new_adjudicated_value
 * must carry a value -- both are enforced by the module and the database, and
 * a copy of them in a form is a copy that drifts. The controls are always
 * offered, the notes say what each is for, and a refusal is shown in the
 * server's own words.
 */

/* ------------------------------------------------------------------ *
 * Wire shapes, declared here rather than imported from the calibration
 * modules, for the bundle reason above.
 * ------------------------------------------------------------------ */

interface CalibrationClip {
  calibration_clip_id: string;
  clip_code: string;
  start_ms: number;
  end_ms: number;
  primary_sampling_reason: string;
}

interface AnnotationSet {
  annotation_set_id: string;
  annotator_account_id: string;
  ontology_version: string;
  status: string;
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

interface AdjudicatedField {
  adjudicated_field_id: string;
  field_name: string;
  disagreement_category: string;
  resolved_from: string;
  resolved_value: string | null;
  unresolved: boolean;
}

interface Adjudication {
  adjudication_id: string;
  annotation_set_id_a: string;
  annotation_set_id_b: string;
  source_event_id_a: string | null;
  source_event_id_b: string | null;
  /** Which answer this is for its disagreement. The highest is the current
   *  one (OD-2026-08-29-005). */
  revision: number;
  resolution_type: string;
  missed_event_verdict: string | null;
  adjudicator_account_id: string;
  adjudicated_at: string;
  notes: string | null;
  fields?: AdjudicatedField[];
}

interface Vocabularies {
  resolution_types: string[];
  missed_event_verdicts: string[];
  resolved_from_sources: string[];
  disagreement_categories: string[];
}

interface DeskResponse {
  ok?: boolean;
  error?: string;
  clip?: CalibrationClip;
  sets?: { a: AnnotationSet; b: AnnotationSet };
  events?: { a: AnnotationEvent[]; b: AnnotationEvent[] };
  adjudications?: Adjudication[];
  vocabularies?: Vocabularies;
  /** OD-2026-08-29-003. Present instead of the readings when the clip carries
   *  three or more and nobody has said which two. The desk asks; it does not
   *  choose, and it is handed no reading until a pair exists. */
  pair_selection_required?: boolean;
  candidate_sets?: CandidateSet[];
}

/** One disagreement: the two readings and the two marks, "no mark" kept apart
 *  from any mark. The same grouping the server and the database use. */
function disagreementKey(row: {
  annotation_set_id_a: string;
  annotation_set_id_b: string;
  source_event_id_a: string | null;
  source_event_id_b: string | null;
}): string {
  return JSON.stringify([
    row.annotation_set_id_a,
    row.annotation_set_id_b,
    row.source_event_id_a,
    row.source_event_id_b,
  ]);
}

/** The highest revision SHOWN for each disagreement. Built from the rows this
 *  page is displaying and from nothing else, so "what the administrator was
 *  looking at" and "what the page tells the server they were looking at" are
 *  the same list by construction. */
function shownRevisions(adjudications: readonly Adjudication[]): Map<string, number> {
  const highest = new Map<string, number>();
  for (const adjudication of adjudications) {
    const key = disagreementKey(adjudication);
    if (adjudication.revision > (highest.get(key) ?? 0)) {
      highest.set(key, adjudication.revision);
    }
  }
  return highest;
}

interface CandidateSet {
  annotation_set_id: string;
  annotator_account_id: string;
}

/** Every unordered pair, in the order returned. No default is offered:
 *  a "first two" shortcut is how row order quietly becomes the study's
 *  answer, which is the thing the ruling replaced with a person. */
function candidatePairs(sets: CandidateSet[]): Array<[CandidateSet, CandidateSet]> {
  const pairs: Array<[CandidateSet, CandidateSet]> = [];
  for (let i = 0; i < sets.length; i += 1) {
    for (let j = i + 1; j < sets.length; j += 1) pairs.push([sets[i], sets[j]]);
  }
  return pairs;
}

/** One field decision as the form holds it, before it is posted. */
interface FieldDraft {
  key: string;
  fieldName: string;
  disagreementCategory: string;
  resolvedFrom: string;
  resolvedValue: string;
  unresolved: boolean;
}

/** One annotator's reading of one moment. Never "A was right". */
function readingText(event: AnnotationEvent): string {
  const span = `${formatMediaOffset(event.start_ms)} – ${formatMediaOffset(event.end_ms)}`;
  const kind = event.punch_type ?? event.defense_type ?? event.event_class;
  return `${span} · ${kind} · ${fighterLabel(event.actor_track)} · ${event.visibility}/${event.certainty}`;
}

function ReadingTable({
  caption,
  events,
  newLook,
}: {
  readonly newLook: boolean;
  readonly caption: string;
  readonly events: AnnotationEvent[];
}) {
  return (
    <section {...(newLook ? { className: s.marked, 'data-paper': true } : { className: 'mat-paper overflow-x-auto rounded-[var(--r-lg)] p-[var(--s4)]' })}>
      <table className={newLook ? s.ruled : 'ledger'}>
        <caption className={newLook ? s.head : 'text-left'}>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Mark</th>
            <th scope="col">What was recorded</th>
          </tr>
        </thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.event_id}>
              <td>{event.event_id}</td>
              <td>{readingText(event)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {events.length === 0 && (
        <p className={newLook ? `t-body ${s.none}` : 't-body mt-[var(--s3)]'}>
          This coach submitted and marked nothing on this clip.
        </p>
      )}
    </section>
  );
}

function AdjudicationDesk() {
  // One page, two drawings: the read, the decision and the words are the same lines, and only what they are drawn on is chosen here. In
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

  const [payload, setPayload] = useState<DeskResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(clipId !== '');

  const [sourceEventIdA, setSourceEventIdA] = useState('');
  const [sourceEventIdB, setSourceEventIdB] = useState('');
  const [resolutionType, setResolutionType] = useState('');
  const [missedEventVerdict, setMissedEventVerdict] = useState('');
  const [notes, setNotes] = useState('');
  const [fields, setFields] = useState<FieldDraft[]>([]);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  /** The decision went out and no answer came: it may be on the record. */
  const [submitUnknown, setSubmitUnknown] = useState(false);
  const [recordedId, setRecordedId] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(
      `${apiBase()}/api/pilot/calibration/adjudication?calibration_clip_id=${encodeURIComponent(clipId)}`
      + (selectedA && selectedB
        ? `&set_a=${encodeURIComponent(selectedA)}&set_b=${encodeURIComponent(selectedB)}`
        : ''),
      { credentials: 'include', signal },
    );
    const body = (await response.json()) as DeskResponse;
    if (signal?.aborted) return;

    if (!response.ok) {
      // The server's own words. Its refusals were written for an organization
      // administrator to read -- "this clip is not ready for adjudication" is
      // the answer, and replacing it with a house-style message would tell
      // them less than the platform knows.
      setErrorMessage(body.error ?? 'This clip could not be loaded.');
      setPayload(null);
    } else {
      setPayload(body);
      setErrorMessage(null);
    }
    setLoading(false);
  }, [clipId]);

  useEffect(() => {
    if (!clipId) return undefined;

    const controller = new AbortController();
    void (async () => {
      try {
        await load(controller.signal);
      } catch (error) {
        // An aborted load is the page unmounting, not a failure to report.
        if (controller.signal.aborted) return;
        setErrorMessage(
          error instanceof Error ? error.message : 'This clip could not be loaded.',
        );
        setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [clipId, load]);

  const vocabularies = payload?.vocabularies;
  const pairSelectionRequired = payload?.pair_selection_required === true;
  const candidates = payload?.candidate_sets ?? [];
  const sets = payload?.sets;
  const events = payload?.events;
  const clip = payload?.clip;
  const currentRevisions = shownRevisions(payload?.adjudications ?? []);
  const standsNow = (one: Adjudication) => one.revision === currentRevisions.get(disagreementKey(one));

  function addField() {
    setFields((current) => [
      ...current,
      {
        key: `${current.length}-${Date.now()}`,
        fieldName: '',
        disagreementCategory: '',
        resolvedFrom: '',
        resolvedValue: '',
        unresolved: false,
      },
    ]);
  }

  function updateField(key: string, patch: Partial<FieldDraft>) {
    setFields((current) => current.map((f) => (f.key === key ? { ...f, ...patch } : f)));
  }

  function removeField(key: string) {
    setFields((current) => current.filter((f) => f.key !== key));
  }

  async function submit() {
    setSubmitting(true);
    setSubmitError(null);
    setSubmitUnknown(false);
    setRecordedId(null);
    try {
      /* WHAT THIS ADMINISTRATOR WAS LOOKING AT, for the disagreement being
         settled: the highest revision in the list on screen, or 0 if nothing
         about these two marks is shown. A blank side is "no mark", which the
         server stores as null.

         Refused here rather than guessed when the readings are not loaded: a
         page that cannot say what it showed has nothing true to send. */
      if (!sets) {
        setSubmitError('Reload this clip before recording a decision.');
        return;
      }
      const reviewedRevision = currentRevisions.get(disagreementKey({
        annotation_set_id_a: sets.a.annotation_set_id,
        annotation_set_id_b: sets.b.annotation_set_id,
        source_event_id_a: sourceEventIdA === '' ? null : sourceEventIdA,
        source_event_id_b: sourceEventIdB === '' ? null : sourceEventIdB,
      })) ?? 0;

      const response = await fetch(`${apiBase()}/api/pilot/calibration/adjudication`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        /* WHAT IS NOT IN THIS BODY, on purpose: the adjudicator, the
           vocabulary version and the row's primary key. Each is derived on
           the server, so a page cannot file a decision under another person's
           name or under a vocabulary of its choosing.

           The two annotation set ids are sent only when the clip has three or
           more readings and this desk was opened on a chosen pair (just
           below). They NAME which two submitted readings the decision is
           between; the server checks both against the blinding gate's list
           and files them in the gate's order whichever way round they are
           sent. On a two-reading clip they are left out and would be ignored. */
        body: JSON.stringify({
          calibration_clip_id: clipId,
          /* The pair this desk was opened on. Still a claim about WHICH of the
             clip's readings, never WHAT: the route validates both against the
             blinding gate's own list and refuses anything else. Omitted on a
             two-reading clip, where there is one pair and the route ignores a
             request anyway. */
          ...(selectedA && selectedB
            ? { annotation_set_id_a: selectedA, annotation_set_id_b: selectedB }
            : {}),
          source_event_id_a: sourceEventIdA,
          source_event_id_b: sourceEventIdB,
          /* A claim about what was REVIEWED, not a choice of revision: the
             server compares it with what stands now, refuses if somebody has
             answered since, and computes the revision it writes itself. */
          expected_current_revision: reviewedRevision,
          resolution_type: resolutionType,
          missed_event_verdict: missedEventVerdict,
          notes,
          fields: fields.map((field) => ({
            field_name: field.fieldName,
            disagreement_category: field.disagreementCategory,
            resolved_from: field.resolvedFrom,
            resolved_value: field.resolvedValue,
            unresolved: field.unresolved,
          })),
        }),
      });
      // An answer whose words cannot be read is still an answer: a decision that is in is never called "Not recorded".
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        adjudication?: Adjudication;
      };

      if (response.status >= 500) {
        // No answer to go by: the route writes its log after the decision, so it may be on the record.
        setSubmitUnknown(true);
        setSubmitError(NOT_KNOWN);
      } else if (!response.ok) {
        setSubmitError(body.error ?? 'This decision could not be recorded.');
        /* Somebody answered this disagreement first. Re-read the clip so
           their answer is in the settled list below, next to the sentence
           telling this administrator to look at it. The form is left as it
           was typed. A failed re-read changes nothing: the refusal above is
           still the thing to show. */
        if (body.code === 'CALIBRATION_ADJUDICATION_SUPERSEDED') {
          await load().catch(() => {});
        }
      } else {
        setRecordedId(body.adjudication?.adjudication_id ?? '');
        setFields([]);
        setNotes('');
        // Re-read, so the settled list below shows the decision that was just
        // made rather than the page's own optimistic idea of it. The decision
        // is on the record whatever comes of that: a read that fails now is
        // said where reads are, never as "Not recorded" under this one.
        await load().catch((error: unknown) => {
          setErrorMessage(error instanceof Error ? error.message : 'This clip could not be loaded.');
        });
      }
    } catch {
      // Every answer is dealt with above, so nothing came back at all.
      setSubmitUnknown(true);
      setSubmitError(NOT_KNOWN);
    } finally {
      setSubmitting(false);
    }
  }

  /** What came of the last decision: over the button that sent it, or on the wall when the form is gone with its clip. */
  const outcome = (
    <>
      {submitError && (
        <div {...hang('alert alert--warning mt-[var(--s4)]', `alert alert--warning ${s.note}`)} role="alert" ref={newLook ? bringIntoSight : undefined}>
          <span className="alert-icon" aria-hidden="true">▲</span>
          <div className="alert-body">
            <p className="alert-title">{submitUnknown ? 'Not known' : 'Not recorded'}</p>
            <p className="alert-msg">{submitError}</p>
          </div>
        </div>
      )}

      {recordedId !== null && (
        <div {...hang('alert alert--info mt-[var(--s4)]', `alert alert--info ${s.note}`)} role="status" ref={newLook ? bringIntoSight : undefined}>
          <div className="alert-body">
            <p className="alert-title">Recorded</p>
            <p className="alert-msg">{recordedId ? `Decision ${recordedId}` : 'This decision'} is on the record.</p>
          </div>
        </div>
      )}
    </>
  );

  return (
    <main className="min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
      {/* This surface paints no ground of its own. The visual taxonomy was
          retired as a VISUAL concept by owner decision on 2026-08-23 --
          a page is no longer required to paint one. Until 2026-10-02 a test
          (legacyVisualVocabulary.test.ts) capped that class family by raw
          occurrences, comments included; that cap is gone (OD-2026-10-02-004),
          so the class name is simply not used here. The door in
          buildingMap.ts still files this surface under 'office' as structural
          metadata, which is the half of the taxonomy that decision kept. */}
      <div {...hang('mx-auto w-full max-w-5xl', s.room)}>
        <header {...hang('mb-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Front Office · Calibration</p>
          <h1 {...(newLook ? { className: 't-command' } : { className: 't-command mt-[var(--s3)]', style: { fontSize: 'var(--t-xl)' } })}>
            Calibration Adjudication
          </h1>
          <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', `t-body ${s.lead}`)}>
            Record what a disagreement between the two coaches actually was. Neither reading is
            changed by anything here — an adjudication is a new record of a decision, carrying who
            made it, when, and under which vocabulary. Unresolvable is a real answer.
          </p>
        </header>

        {/* BOA-01 (lane SH): with no clip in the address, pick one here
            rather than a dead end that names a URL parameter. */}
        {!clipId && <CalibrationClipPicker basePath="/admin/calibration/adjudicate" />}

        {/* alert--warning and ▲, never alert--critical and ✕. alert--critical
            wears --locked, which means the top of the safety ladder — a
            person who may not participate. A clip that is not ready to be
            settled, or a decision the server refused, is emphatically not
            that, and borrowing the medical stop for it would blunt the one
            signal that has to keep meaning what it says. Red itself is not
            reserved (OD-2026-09-29-001); the --locked meaning is kept. */}
        {errorMessage && (
          <div {...hang('alert alert--warning', `alert alert--warning ${s.note}`)} role="alert">
            <span className="alert-icon" aria-hidden="true">▲</span>
            <div className="alert-body">
              <p className="alert-title">Not shown</p>
              <p className="alert-msg">{errorMessage}</p>
            </div>
          </div>
        )}

        {!(clip && sets && events && vocabularies) ? outcome : null}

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
            {/* alert--warning, not the safeguarding red: a clip waiting on a
                choice is not a person who may not participate. */}
            <div {...hang('alert alert--warning', `alert alert--warning ${s.note}`)} role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Which two readings?</p>
                <p className="alert-msg">
                  {candidates.length} coaches submitted readings of this clip. A decision settles
                  a disagreement between exactly two, and which two is yours to choose — nothing
                  here picks for you.
                </p>
              </div>
            </div>
            <ul {...hang('mt-[var(--s3)] flex flex-col gap-[var(--s2)]', s.pairs)}>
              {candidatePairs(candidates).map(([a, b]) => (
                <li key={`${a.annotation_set_id}:${b.annotation_set_id}`}>
                  <a
                    {...hang('underline', s.pair)}
                    href={`/admin/calibration/adjudicate?calibration_clip_id=${encodeURIComponent(clipId)}`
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

        {clip && sets && events && vocabularies && (
          <>
            <section {...hang('mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]', s.bill, true)}>
              <h2 className="t-command" style={newLook ? undefined : { fontSize: 'var(--t-md)' }}>
                Clip {clip.clip_code}
              </h2>
              <p {...(newLook ? { className: s.facts } : { className: 't-data mt-[var(--s2)]', style: { fontSize: 'var(--t-xs)' } })}>
                {formatDurationMs(clip.end_ms - clip.start_ms)} · sampled for{' '}
                {clip.primary_sampling_reason} · vocabulary {sets.a.ontology_version}
              </p>
              <p {...(newLook ? { className: s.corners } : { className: 't-data mt-[var(--s3)]', style: { fontSize: 'var(--t-xs)' } })}>
                A: {sets.a.annotator_account_id} · B: {sets.b.annotator_account_id}
              </p>
            </section>

            <div {...hang('grid gap-[var(--s4)] md:grid-cols-2', s.both)}>
              <ReadingTable caption="Coach A marked" events={events.a} newLook={newLook} />
              <ReadingTable caption="Coach B marked" events={events.b} newLook={newLook} />
            </div>

            <section {...hang('mat-leather mt-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]', s.pad, true)}>
              <h2 className="t-command" style={newLook ? undefined : { fontSize: 'var(--t-md)' }}>
                Record a decision
              </h2>

              <div {...hang('mt-[var(--s4)] grid gap-[var(--s3)] md:grid-cols-2', s.asks)}>
                <div className="field">
                  <label className="t-label" htmlFor="source-a">Coach A&apos;s mark</label>
                  <select
                    id="source-a"
                    className="select w-full"
                    value={sourceEventIdA}
                    onChange={(e) => setSourceEventIdA(e.target.value)}
                  >
                    <option value="">Coach A recorded nothing here</option>
                    {events.a.map((event) => (
                      <option key={event.event_id} value={event.event_id}>
                        {readingText(event)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label className="t-label" htmlFor="source-b">Coach B&apos;s mark</label>
                  <select
                    id="source-b"
                    className="select w-full"
                    value={sourceEventIdB}
                    onChange={(e) => setSourceEventIdB(e.target.value)}
                  >
                    <option value="">Coach B recorded nothing here</option>
                    {events.b.map((event) => (
                      <option key={event.event_id} value={event.event_id}>
                        {readingText(event)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label className="t-label" htmlFor="resolution">What was concluded</label>
                  <select
                    id="resolution"
                    className="select w-full"
                    value={resolutionType}
                    onChange={(e) => setResolutionType(e.target.value)}
                  >
                    <option value="">Choose an outcome</option>
                    {vocabularies.resolution_types.map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                </div>

                <div className="field">
                  <label className="t-label" htmlFor="verdict">Did it happen at all</label>
                  <select
                    id="verdict"
                    className="select w-full"
                    value={missedEventVerdict}
                    onChange={(e) => setMissedEventVerdict(e.target.value)}
                  >
                    <option value="">Not applicable</option>
                    {vocabularies.missed_event_verdicts.map((value) => (
                      <option key={value} value={value}>{value}</option>
                    ))}
                  </select>
                  <p {...hang('t-muted mt-[var(--s2)]', s.hint)}>
                    Only for a mark one coach recorded and the other did not. Two coaches may each
                    have seen a real, different action — that is what both_distinct records, and it
                    is there so a true observation is never deleted to tidy a disagreement.
                  </p>
                </div>
              </div>

              <div {...hang('mt-[var(--s4)]', s.fields)}>
                <h3 {...hang('t-label', s.sub)}>Field decisions</h3>
                <p {...hang('t-muted mt-[var(--s2)]', s.hint)}>
                  One row per field. Two coaches who agree about everything except the target zone
                  should not force a whole-event choice — that would manufacture agreement on every
                  field nobody actually considered.
                </p>

                {fields.map((field) => (
                  <div
                    key={field.key}
                    {...hang('mt-[var(--s3)] grid gap-[var(--s2)] md:grid-cols-2', `${s.asks} ${s.strip}`)}
                  >
                    <div className="field">
                      <label className="t-label" htmlFor={`field-name-${field.key}`}>
                        Field
                      </label>
                      <input
                        id={`field-name-${field.key}`}
                        className="input w-full"
                        value={field.fieldName}
                        readOnly={newLook && submitting}
                        onChange={(e) => updateField(field.key, { fieldName: e.target.value })}
                      />
                    </div>
                    <div className="field">
                      <label className="t-label" htmlFor={`field-category-${field.key}`}>
                        Kind of disagreement
                      </label>
                      <select
                        id={`field-category-${field.key}`}
                        className="select w-full"
                        value={field.disagreementCategory}
                        onChange={(e) =>
                          updateField(field.key, { disagreementCategory: e.target.value })}
                      >
                        <option value="">Choose a category</option>
                        {vocabularies.disagreement_categories.map((value) => (
                          <option key={value} value={value}>{value}</option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label className="t-label" htmlFor={`field-source-${field.key}`}>
                        Where the accepted value came from
                      </label>
                      <select
                        id={`field-source-${field.key}`}
                        className="select w-full"
                        value={field.resolvedFrom}
                        onChange={(e) => updateField(field.key, { resolvedFrom: e.target.value })}
                      >
                        <option value="">Choose a source</option>
                        {vocabularies.resolved_from_sources.map((value) => (
                          <option key={value} value={value}>{value}</option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label className="t-label" htmlFor={`field-value-${field.key}`}>
                        Accepted value
                      </label>
                      <input
                        id={`field-value-${field.key}`}
                        className="input w-full"
                        value={field.resolvedValue}
                        readOnly={newLook && submitting}
                        disabled={field.unresolved}
                        onChange={(e) => updateField(field.key, { resolvedValue: e.target.value })}
                      />
                      <label {...hang('t-label mt-[var(--s2)] flex items-center gap-[var(--s2)]', `t-label ${s.tick}`)}>
                        <input
                          type="checkbox"
                          checked={field.unresolved}
                          onChange={(e) => updateField(field.key, {
                            unresolved: e.target.checked,
                            // An unresolved field carries no value. Cleared
                            // here so the control cannot hold a value the
                            // server would then refuse.
                            resolvedValue: e.target.checked ? '' : field.resolvedValue,
                          })}
                        />
                        This field cannot be settled from the footage
                      </label>
                      <button
                        type="button"
                        {...hang('btn btn--ghost mt-[var(--s2)]', `btn btn--ghost ${s.off}`)}
                        onClick={() => removeField(field.key)}
                      >
                        Remove this field
                      </button>
                    </div>
                  </div>
                ))}

                <button type="button" {...hang('btn btn--ghost mt-[var(--s3)]', `btn btn--ghost ${s.add}`)} onClick={addField}>
                  Add a field decision
                </button>
              </div>

              <div {...hang('field mt-[var(--s4)]', `field ${s.notes}`)}>
                <label className="t-label" htmlFor="notes">Notes</label>
                <textarea
                  id="notes"
                  className="textarea w-full"
                  rows={3}
                  value={notes}
                  readOnly={newLook && submitting}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>

              {outcome}

              <button
                type="button"
                {...hang('btn mt-[var(--s4)]', `btn ${s.record}`)}
                disabled={submitting}
                onClick={() => void submit()}
              >
                {submitting ? 'Recording…' : 'Record this decision'}
              </button>
            </section>

            <section {...hang('mat-paper mt-[var(--s5)] overflow-x-auto rounded-[var(--r-lg)] p-[var(--s5)]', s.tale)}>
              <table {...hang('ledger', s.rounds)} {...part('table')}>
                <caption {...hang('text-left', s.caption)}>
                  Already settled on this clip
                </caption>
                <thead {...part('rowgroup')}>
                  <tr {...part('row')}>
                    <th scope="col" {...part('columnheader')}>Between</th>
                    <th scope="col" {...part('columnheader')}>Revision</th>
                    <th scope="col" {...part('columnheader')}>Concluded</th>
                    <th scope="col" {...part('columnheader')}>Field decisions</th>
                    <th scope="col" {...part('columnheader')}>Recorded by</th>
                  </tr>
                </thead>
                <tbody {...part('rowgroup')}>
                  {(payload?.adjudications ?? []).map((adjudication) => (
                    <tr
                      key={adjudication.adjudication_id}
                      {...(newLook ? { role: 'row', className: `${s.settled} ${standsNow(adjudication) ? '' : s.before}`, 'data-paper': true } : {})}
                    >
                      <td {...cell('Between', s.fact)}>
                        {adjudication.source_event_id_a ?? 'nothing from A'} /{' '}
                        {adjudication.source_event_id_b ?? 'nothing from B'}
                        {/* The list is the whole clip's. On a clip with three
                            or more readings a row may be between two OTHER
                            readings, where "A" and "B" are different coaches
                            and the same mark ids are a different
                            disagreement. Said on the row, so two "current"
                            rows are never read as two answers to one. */}
                        {sets
                          && (adjudication.annotation_set_id_a !== sets.a.annotation_set_id
                            || adjudication.annotation_set_id_b !== sets.b.annotation_set_id)
                          ? ' (between another pair of readings)'
                          : ''}
                      </td>
                      <td {...cell('Revision', `${s.fact} ${s.stands}`)}>
                        {adjudication.revision}
                        {' · '}
                        {standsNow(adjudication)
                          ? 'current'
                          : 'superseded'}
                      </td>
                      <td {...cell('Concluded', s.fact)}>
                        {adjudication.resolution_type}
                        {adjudication.missed_event_verdict
                          ? ` · ${adjudication.missed_event_verdict}`
                          : ''}
                      </td>
                      <td {...cell('Field decisions', s.fact)}>
                        {(adjudication.fields ?? []).length === 0 ? (
                          'None'
                        ) : (
                          <ul>
                            {(adjudication.fields ?? []).map((field) => (
                              <li key={field.adjudicated_field_id}>
                                {field.field_name}: {field.unresolved
                                  ? 'not settled'
                                  : `${field.resolved_value ?? '—'} (${field.resolved_from})`}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td {...cell('Recorded by', s.fact)}>{adjudication.adjudicator_account_id}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {(payload?.adjudications ?? []).length === 0 && (
                <p {...hang('t-body mt-[var(--s3)]', `t-body ${s.none}`, true)}>
                  Nothing has been settled on this clip yet.
                </p>
              )}

              {/* Stated rather than left to be discovered. A second decision
                  about the same pair of marks is a correction: it becomes the
                  next revision and the current answer, and the earlier one
                  stays in this list as history (OD-2026-08-29-004, -005).
                  Whether a screen should show only the current answer is an
                  open owner question, and this one does not answer it by
                  hiding either. */}
              <p {...hang('t-muted mt-[var(--s3)]', `t-body ${s.last}`)}>
                A decision is never edited or removed. Recording a second one about the same pair
                of marks is a correction: it becomes the current answer, and the earlier one stays
                here marked superseded.
              </p>
            </section>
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
 * on it while the next is read, nor a decision begun on it.
 */
function DeskAtThisAddress() {
  const at = useSearchParams();
  return <AdjudicationDesk key={['calibration_clip_id', 'set_a', 'set_b'].map((one) => at.get(one) ?? '').join(' ')} />;
}

const NOT_KNOWN = 'It is not known whether this decision was recorded. Reload this clip and look at what is settled before you send it again.';

export default function CalibrationAdjudicationPage() {
  return (
    // useSearchParams needs a Suspense boundary to prerender -- the same
    // pattern app/admin/payments/page.tsx uses.
    //
    // allowedRoles is ['admin'] and NOT ['admin', 'platform_owner']: the route
    // behind this screen refuses platform_owner by name, because settling a
    // disagreement between an organization's own two annotators is not a
    // platform-wide role's to do.
    <RoleSessionGate allowedRoles={['admin']}>
      <Suspense
        fallback={(
          <main className="min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
            <p className="t-body">Loading the adjudication desk…</p>
          </main>
        )}
      >
        <DeskAtThisAddress />
      </Suspense>
    </RoleSessionGate>
  );
}
