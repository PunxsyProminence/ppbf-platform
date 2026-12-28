import { randomUUID } from 'node:crypto';

import { query, queryOne, withTransaction } from './db';
import { getExecution, recordChanged } from './interventionExecutions';
import { openDraftVideoIds } from './openDraftVideos';
import type { FilmStudyProposalReviewState } from './shadowFilmStudyProposals';
import {
  isReadinessMethodValidated,
  isReadinessValueInContract,
  isReadinessUsableAsMeasurement,
  type ReadinessProvenance,
} from './readinessProvenance';

// Intervention evidence + outcome review (register module 026 slice 3) --
// the loop-closing layer: typed evidence links with semantic roles, and
// the human review that answers three SEPARATE questions: what happened
// (performance), what happened to the belief (hypothesis), and what the
// episode revealed (learning). Never one reward score.
//
// Evidence sources are heterogeneous by design -- attempts, readiness
// entries, assessments, film-study observations, activity rows -- each
// validated against its own table for existence, organization, and
// athlete scope. Nothing is flattened into a universal observations
// table, and no causal claim is made anywhere in this module: the ledger
// preserves provenance for later inference, it does not infer.
//
// Film study is the one source whose row can be inadmissible for a reason
// that has nothing to do with scope. Every other kind here is a record of
// something that actually happened to the athlete; a film-study row is a
// MODEL'S CLAIM about a child that a human may not have accepted, or may
// have explicitly refused. So that kind carries a second condition --
// review state -- described at ADMISSIBLE_FILM_STUDY_REVIEW_STATES below.
//
// Admissibility is checked at link time AND annotated at read time.
// linkEvidence refuses an inadmissible film-study source outright; but a
// link can also become inadmissible after the fact (a pre-gate link, or a
// proposal whose review state changed), and doctrine says removal stamps,
// never deletes -- so listEvidence never filters. It returns every row with
// a computed `source_admissible`, so a consumer can present a link citing a
// rejected or unreviewed proposal as exactly what it is.

export const EVIDENCE_ROLES = [
  'baseline', 'during_intervention', 'immediate_post', 'retention',
  'transfer', 'counterevidence', 'adverse_response', 'context',
] as const;

export const EVIDENCE_SOURCE_KINDS = [
  'training_attempt', 'readiness', 'assessment', 'film_study', 'activity_log',
] as const;

export type EvidenceRole = (typeof EVIDENCE_ROLES)[number];
export type EvidenceSourceKind = (typeof EVIDENCE_SOURCE_KINDS)[number];

/**
 * Which Film Study review states may be cited as formal evidence about a
 * child. An ALLOW-LIST, not a deny-list, and that direction is the point.
 *
 * A Film Study proposal is a vision model's observation about an identifiable
 * minor. shadowFilmStudyProposals.ts exists precisely so that observation
 * never touches an athlete record until a human coach attests to it (#103,
 * owner-approved 2026-07-31), and it guarantees BOTH terminal verdicts stay
 * reachable -- 'rejected' is how a coach says "the model is wrong about this
 * child". Until this list existed, the film_study query below read only
 * organization and athlete, so a rejected observation -- and an unreviewed
 * one -- was exactly as citable as an accepted one: a coach could reject a
 * claim on Monday and it could still stand on Friday as formal evidence that
 * an intervention on that child worked. The rejection was recorded and then
 * ignored by the one query that most needed to read it.
 *
 * Naming what IS admissible, rather than what is not, is what keeps this
 * correct as the vocabulary grows. PR #419 is extending Film Study proposals
 * with further verdict kinds and a revision chain. Every state it adds is
 * inadmissible here the moment it appears, and stays inadmissible until
 * somebody deliberately writes it into this list. That is the only safe
 * default, because a deny-list fails silently: the symptom is not a crash or a
 * test going red, it is a new kind of unattested claim about a child quietly
 * becoming citable, with nothing anywhere to say it happened.
 *
 * `as const satisfies` follows credentialPolicy.ts's MICROSOFT_ROLES: it
 * binds this list to the proposals module's own union, so a state renamed or
 * removed there breaks the typecheck here instead of decaying into a clause
 * that silently matches nothing.
 */
export const ADMISSIBLE_FILM_STUDY_REVIEW_STATES = [
  // A coach read the observation and put their name on it. Nothing else
  // qualifies: 'pending_review' has no human behind it yet, and 'rejected'
  // has a human explicitly saying no.
  'accepted',
] as const satisfies readonly FilmStudyProposalReviewState[];

/**
 * The same rule as a plain predicate, so admissibility can be read, reasoned
 * about and tested without a database. The SQL clause below is generated from
 * the same constant, so the two cannot drift apart -- a state added to the
 * list changes both, and nothing changes only one.
 */
export function isAdmissibleFilmStudyReviewState(state: unknown): boolean {
  return typeof state === 'string'
    && (ADMISSIBLE_FILM_STUDY_REVIEW_STATES as readonly string[]).includes(state);
}

/**
 * Rendered as SQL literals rather than a bound parameter on purpose: every
 * EVIDENCE_SOURCES query takes the same three parameters, and callers --
 * including the pg contract test, which executes these strings directly --
 * pass exactly those three. The interpolated values are this module's own
 * closed constants and never touch caller input. Shape borrowed from
 * drillVersioning.ts's decline guard, which inlines its own fixed state list
 * the same way (`review_state in ('proposed', 'under_review')`).
 */
const ADMISSIBLE_FILM_STUDY_REVIEW_STATES_SQL = ADMISSIBLE_FILM_STUDY_REVIEW_STATES
  .map((state) => `'${state}'`)
  .join(', ');

/** Per-kind existence/scope queries. Every source must belong to the same
 * organization AND the same athlete as the execution it evidences --
 * cross-athlete and cross-org links are refused as not-found, and an
 * activity row without an athlete cannot evidence one. Film study carries
 * the extra admissibility condition above: a proposal no coach has accepted
 * is treated exactly like a proposal that does not exist. Parameters:
 * $1 organization, $2 source id, $3 athlete. */
export const EVIDENCE_SOURCES: Record<EvidenceSourceKind, string> = {
  training_attempt: `select 1 from pilot.training_attempts
    where organization_id = $1 and attempt_id = $2 and athlete_id = $3`,
  readiness: `select 1 from pilot.readiness
    where organization_id = $1 and readiness_id::text = $2 and athlete_id = $3`,
  assessment: `select 1 from pilot.assessments
    where organization_id = $1 and assessment_id::text = $2 and athlete_id = $3`,
  film_study: `select 1 from pilot.shadow_film_study_proposals
    where organization_id = $1 and proposal_id::text = $2 and athlete_id = $3
      and review_state in (${ADMISSIBLE_FILM_STUDY_REVIEW_STATES_SQL})`,
  activity_log: `select 1 from pilot.activity_log
    where organization_id = $1 and activity_id = $2 and athlete_id = $3`,
};

export const PERFORMANCE_RESULTS = ['improved', 'unchanged', 'declined', 'mixed', 'unknown'] as const;

export const HYPOTHESIS_RESULTS = [
  'supported', 'partially_supported', 'contradicted',
  'unresolved', 'confounded', 'insufficient_evidence',
] as const;

export const LEARNING_SIGNALS = [
  'prior_belief_strengthened', 'prior_belief_weakened', 'boundary_condition_discovered',
  'intervention_non_response', 'transfer_failure', 'retention_failure',
  'implementation_failure', 'attribution_changed', 'redundant_evidence', 'unresolved',
] as const;

export type PerformanceResult = (typeof PERFORMANCE_RESULTS)[number];
export type HypothesisResult = (typeof HYPOTHESIS_RESULTS)[number];
export type LearningSignal = (typeof LEARNING_SIGNALS)[number];

function vocabError(name: string, vocabulary: readonly string[], value: unknown): string | null {
  if (typeof value !== 'string' || !vocabulary.includes(value)) {
    return `${name} must be one of: ${vocabulary.join(', ')}.`;
  }
  return null;
}

export const evidenceRoleError = (value: unknown) => vocabError('evidence_role', EVIDENCE_ROLES, value);
export const sourceKindError = (value: unknown) => vocabError('source_kind', EVIDENCE_SOURCE_KINDS, value);
export const performanceResultError = (value: unknown) => vocabError('performance_result', PERFORMANCE_RESULTS, value);
export const hypothesisResultError = (value: unknown) => vocabError('hypothesis_result', HYPOTHESIS_RESULTS, value);
export const learningSignalError = (value: unknown) => vocabError('learning_signal', LEARNING_SIGNALS, value);

export interface EvidenceLinkRow {
  organization_id: string;
  link_id: string;
  execution_id: string;
  evidence_role: EvidenceRole;
  source_kind: EvidenceSourceKind;
  source_id: string;
  note: string;
  status: 'active' | 'removed';
  removed_reason: string;
  linked_by_account_id: string;
  created_at: string;
}

export interface OutcomeReviewRow {
  organization_id: string;
  review_id: string;
  execution_id: string;
  supersedes_review_id: string | null;
  performance_result: PerformanceResult;
  performance_notes: string;
  hypothesis_result: HypothesisResult;
  learning_signal: LearningSignal;
  learning_notes: string;
  status: 'active' | 'superseded';
  reviewed_by_account_id: string;
  reviewed_at: string;
}

/** Links one piece of typed evidence to an execution. The execution must
 * be a current (non-superseded) record in the caller's org; the source
 * must exist in the same org for the same athlete, and -- for film study --
 * must be in an admissible review state. A record corrected since it was
 * loaded is refused with the reason (below); every other refusal is a hidden
 * not-found.
 *
 * The admissibility check is the source query itself rather than a second
 * lookup, deliberately. One round trip means there is no window in which a
 * proposal passes a check and is then linked, and a caller that reaches
 * EVIDENCE_SOURCES directly (the pg contract test does) inherits the rule
 * instead of having to remember it. It also keeps the refusal
 * indistinguishable from "no such proposal", which errors.ts records as the
 * deliberate choice for these per-record lookups: a caller must not be able
 * to probe this route to learn that a proposal about a child exists.
 *
 * THE LINK IS WRITTEN ONLY ONTO A RECORD THAT IS STILL CURRENT (lane L2; N3-02
 * finding R1-5). Reading the execution and then inserting left a gap: a
 * correction that committed in it had already moved the execution's links to
 * the new version, so this one was answered 200 and left on the superseded
 * version, which no screen lists. The INSERT now selects from the execution
 * row itself, `status <> 'superseded'`, FOR SHARE. A correction holds that row
 * from its first statement, so this statement either runs before it -- and
 * the correction then carries the link across -- or waits for it, re-reads the
 * row as superseded and writes nothing. The coach is told the record changed.
 *
 * The same answer covers the same evidence linked in the same role twice (two
 * coaches, or one press sent twice): the no-duplicates index used to refuse
 * the second as a bare 500. ON CONFLICT DO NOTHING writes nothing instead. */
export async function linkEvidence(input: {
  organizationId: string;
  executionId: string;
  evidenceRole: EvidenceRole;
  sourceKind: EvidenceSourceKind;
  sourceId: string;
  note?: string;
  linkedByAccountId: string;
}): Promise<EvidenceLinkRow | null> {
  const execution = await getExecution(input.organizationId, input.executionId);
  if (!execution) return null;
  if (execution.status === 'superseded') throw recordChanged();

  const source = await queryOne<{ ok: number }>(
    EVIDENCE_SOURCES[input.sourceKind],
    [input.organizationId, input.sourceId, execution.athlete_id],
  );
  if (!source) return null;

  const linkId = randomUUID();
  const written = await queryOne<{ link_id: string }>(
    `insert into pilot.intervention_evidence_links
       (organization_id, link_id, execution_id, evidence_role, source_kind, source_id, note, linked_by_account_id)
     select e.organization_id, $2::text, e.execution_id, $4::text, $5::text, $6::text, $7::text, $8::text
     from pilot.intervention_executions e
     where e.organization_id = $1 and e.execution_id = $3 and e.status <> 'superseded'
     for share of e
     on conflict (organization_id, execution_id, evidence_role, source_kind, source_id)
       where status = 'active' do nothing
     returning link_id`,
    [
      input.organizationId,
      linkId,
      input.executionId,
      input.evidenceRole,
      input.sourceKind,
      input.sourceId,
      input.note ?? '',
      input.linkedByAccountId,
    ],
  );
  if (!written) throw recordChanged();

  return queryOne<EvidenceLinkRow>(
    `select * from pilot.intervention_evidence_links where organization_id = $1 and link_id = $2`,
    [input.organizationId, linkId],
  );
}

export interface EvidenceLinkOwner {
  link_id: string;
  execution_id: string;
  athlete_id: string;
}

/**
 * The athlete an evidence link actually belongs to -- resolved through the
 * link's STORED execution, not through anything the caller supplied.
 *
 * A link_id is the only handle the removal path takes, and by itself it says
 * nothing about whose record it is. This is the lookup that turns it into a
 * subject the central athlete gate can be asked about, so removal can be
 * authorized on the same footing as every read of the same row. Scoped to the
 * organization, so a link_id from another tenant resolves to nothing at all.
 */
export async function getEvidenceLinkOwner(
  organizationId: string,
  linkId: string,
): Promise<EvidenceLinkOwner | null> {
  return queryOne<EvidenceLinkOwner>(
    `select l.link_id, l.execution_id, e.athlete_id
     from pilot.intervention_evidence_links l
     join pilot.intervention_executions e
       on e.organization_id = l.organization_id
      and e.execution_id = l.execution_id
     where l.organization_id = $1 and l.link_id = $2`,
    [organizationId, linkId],
  );
}

/** Removal stamps, never deletes: the link stays on record with why it no
 * longer counts.
 *
 * expectedExecutionId is REQUIRED, and it is the execution whose athlete the
 * caller authorized. It rides into the UPDATE's own WHERE clause so that
 * authorizing and writing are one statement: the row can only be stamped if
 * it still hangs off the execution that was checked. Required rather than
 * optional on purpose -- an optional guard is one a future caller can omit
 * without anything going red, and this is the guard that decides whether a
 * stranger may strike evidence from a child's intervention record.
 *
 * A link that is there but was not stamped -- a correction moved it to the new
 * version between the caller's lookup and this UPDATE, or someone removed it
 * first -- is answered "the record changed", not "Not found". Read after the
 * refused write only to choose between those two answers.
 */
export async function removeEvidence(input: {
  organizationId: string;
  linkId: string;
  removedReason: string;
  expectedExecutionId: string;
}): Promise<EvidenceLinkRow | null> {
  const row = await queryOne<{ link_id: string }>(
    `update pilot.intervention_evidence_links
     set status = 'removed', removed_reason = $3, updated_at = now()
     where organization_id = $1 and link_id = $2 and status = 'active'
       and execution_id = $4
     returning link_id`,
    [input.organizationId, input.linkId, input.removedReason, input.expectedExecutionId],
  );
  if (!row) {
    const standing = await queryOne<{ link_id: string }>(
      `select link_id from pilot.intervention_evidence_links where organization_id = $1 and link_id = $2`,
      [input.organizationId, input.linkId],
    );
    if (!standing) return null;
    throw recordChanged();
  }
  return queryOne<EvidenceLinkRow>(
    `select * from pilot.intervention_evidence_links where organization_id = $1 and link_id = $2`,
    [input.organizationId, input.linkId],
  );
}

export interface EvidenceLinkListRow extends EvidenceLinkRow {
  /** Whether the link's source may stand as formal evidence about the child
   * RIGHT NOW. See computeSourceAdmissible: film study re-reads the proposal's
   * review state, readiness re-reads its provenance and value contract, and
   * every other kind records something that actually happened and is always
   * admissible. A link is never refused or deleted on this basis -- it is
   * annotated, so a reviewer sees a citation for exactly what it is. */
  source_admissible: boolean;
  /** Why it is not admissible, so each row says its own reason; null when it is admissible. */
  inadmissible_reason: InadmissibleReason | null;
}

export type InadmissibleReason =
  | 'film_study_not_accepted'
  | 'film_study_missing'
  | 'readiness_not_validated'
  | 'readiness_value_out_of_range'
  | 'readiness_missing';

/** The reason computeSourceAdmissible said no. Only ever asked of a link it said no to. */
function inadmissibleReasonFor(
  sourceKind: EvidenceSourceKind,
  filmStudyReviewState: string | null,
  readiness: { found: boolean; provenance: ReadinessProvenance; score: number | null },
): InadmissibleReason | null {
  if (sourceKind === 'film_study') return filmStudyReviewState === null ? 'film_study_missing' : 'film_study_not_accepted';
  if (sourceKind === 'readiness') {
    if (!readiness.found) return 'readiness_missing';
    if (!isReadinessMethodValidated(readiness.provenance)) return 'readiness_not_validated';
    if (!isReadinessValueInContract(readiness.score)) return 'readiness_value_out_of_range';
  }
  return null;
}

/** Every link for the execution, stamped rows included, oldest first --
 * removal stamps, never deletes, and this read never filters either. The
 * LEFT JOIN reaches the film-study proposal only for film_study rows; a
 * film_study link whose proposal row is gone reads as inadmissible (the
 * helper refuses null), which is the fail-closed direction. */
export async function listEvidence(organizationId: string, executionId: string): Promise<EvidenceLinkListRow[]> {
  const rows = await query<EvidenceLinkRow & {
    film_study_review_state: string | null;
    readiness_method: string | null;
    readiness_reliability_status: string | null;
    readiness_validity_status: string | null;
    readiness_score: number | null;
  }>(
    `select l.*,
            p.review_state as film_study_review_state,
            r.method as readiness_method,
            r.reliability_status as readiness_reliability_status,
            r.validity_status as readiness_validity_status,
            r.score::float8 as readiness_score
     from pilot.intervention_evidence_links l
     left join pilot.shadow_film_study_proposals p
       on l.source_kind = 'film_study'
      and p.organization_id = l.organization_id
      and p.proposal_id::text = l.source_id
     left join pilot.readiness r
       on l.source_kind = 'readiness'
      and r.organization_id = l.organization_id
      and r.readiness_id::text = l.source_id
     where l.organization_id = $1 and l.execution_id = $2
     order by l.created_at asc`,
    [organizationId, executionId],
  );
  return rows.map(({
    film_study_review_state,
    readiness_method,
    readiness_reliability_status,
    readiness_validity_status,
    readiness_score,
    ...link
  }) => {
    const provenance = {
      method: readiness_method ?? '',
      reliability_status: readiness_reliability_status ?? '',
      validity_status: readiness_validity_status ?? '',
    };
    const admissible = computeSourceAdmissible(link.source_kind, {
      filmStudyReviewState: film_study_review_state,
      readiness: { ...provenance, score: readiness_score },
    });
    return {
      ...link,
      source_admissible: admissible,
      inadmissible_reason: admissible ? null : inadmissibleReasonFor(
        link.source_kind,
        film_study_review_state,
        { found: readiness_method !== null, provenance, score: readiness_score },
      ),
    };
  });
}

/**
 * Whether a link's source may stand as formal evidence about a child right now.
 *
 * TWO KINDS CARRY A CONDITION, not one. Film study was the only kind checked:
 * a model's claim a human may not have accepted. Readiness is the second and
 * was admitted unconditionally, so a score a staff member typed at intake --
 * method 'UNKNOWN' or 'staff_entered_intake', reliability
 * 'UNVALIDATED - PPBF MUST ESTABLISH' -- was exactly as citable as anything
 * else, in any role including baseline, retention and transfer. Those roles are
 * measurement claims: "this is where the child was before, and this is where
 * they were after". An unvalidated judgement cannot carry them.
 *
 * THE LINK IS NOT REFUSED AND NOT DELETED. Doctrine here is that removal
 * stamps, never deletes, and listEvidence never filters -- so an existing
 * readiness link keeps its row, its role and its place in the record, and
 * simply presents as what it is. A reviewer can still see that a coach cited
 * it, and why.
 *
 * A missing readiness row reads as inadmissible: the left join yields nulls,
 * the empty strings fail the predicate, and that is the fail-closed direction
 * the film-study branch already takes for a deleted proposal.
 */
export function computeSourceAdmissible(
  sourceKind: EvidenceSourceKind,
  sources: {
    filmStudyReviewState?: string | null;
    readiness?: ReadinessProvenance & { score?: number | null };
  },
): boolean {
  if (sourceKind === 'film_study') {
    return isAdmissibleFilmStudyReviewState(sources.filmStudyReviewState);
  }
  if (sourceKind === 'readiness') {
    return sources.readiness !== undefined
      && isReadinessUsableAsMeasurement(sources.readiness);
  }
  return true;
}

/** What a linked or linkable record is, in words, so no screen has to show its id. */
export interface EvidenceRecordSummary {
  /** Date-only ('YYYY-MM-DD') or an instant, as the source table keeps it. */
  recorded_on: string | null;
  description: string;
}

export interface EligibleEvidenceRecord extends EvidenceRecordSummary {
  source_kind: EvidenceSourceKind;
  source_id: string;
  /** The same annotation a link to this record would carry (computeSourceAdmissible). */
  source_admissible: boolean;
  inadmissible_reason: InadmissibleReason | null;
}

/** The most records of one kind the picker is given (Overwatch on PR #2622, option A). */
export const ELIGIBLE_RECORDS_PER_KIND = 50;

type SummaryRow = { source_id: string; athlete_id: string; recorded_on: string | null } & Record<string, unknown>;

const instantText = (column: string) => `to_json(${column}) #>> '{}'`;

/** One read per kind, aliased r. `eligible` narrows only what is offered for a
 * NEW link; a record already linked is described whatever its state. */
const RECORD_READS: Record<EvidenceSourceKind, {
  select: string;
  id: string;
  newest: string;
  eligible: string;
  describe: (row: SummaryRow) => string;
}> = {
  // The effective view, so a corrected or disputed attempt says so here as it does in the attempt log.
  training_attempt: {
    select: `select r.attempt_id as source_id, r.athlete_id, ${instantText('r.attempted_at')} as recorded_on,
        r.metric_kind, r.direction, r.context_type, r.achieved_value::float8 as achieved, r.target_value::float8 as target,
        r.review_state, r.corrected_achieved_value::float8 as corrected, r.corrected_target_value::float8 as corrected_target
      from pilot.v_training_attempts_effective r`,
    id: 'r.attempt_id',
    newest: 'r.attempted_at',
    eligible: '',
    describe: (row) => {
      const unit = ATTEMPT_UNITS[String(row.metric_kind)] ?? String(row.metric_kind).replaceAll('_', ' ');
      const measured = (value: unknown, target: unknown) => `${value} ${unit}`
        + (target === null ? '' : ` (target ${target} or ${row.direction === 'at_most' ? 'less' : 'more'})`);
      return [
        measured(row.achieved, row.target),
        String(row.context_type).replaceAll('_', ' '),
        row.review_state === 'corrected' ? `corrected to ${measured(row.corrected, row.corrected_target)}` : '',
        row.review_state === 'disputed' ? 'disputed on review' : '',
      ].filter(Boolean).join(', ');
    },
  },
  readiness: {
    select: `select r.readiness_id::text as source_id, r.athlete_id, ${instantText('r.measured_at')} as recorded_on,
        r.score::float8 as score, r.category, r.method, r.reliability_status, r.validity_status
      from pilot.readiness r`,
    id: 'r.readiness_id::text',
    newest: 'r.measured_at',
    eligible: '',
    describe: (row) => `score ${row.score} (${row.category})`,
  },
  // A test that was scheduled and never done is not a record of anything (blockReview.ts, same rule).
  assessment: {
    select: `select r.assessment_id::text as source_id, r.athlete_id,
        coalesce(r.administered_on::text, ${instantText('r.created_at')}) as recorded_on,
        coalesce(p.name, r.assessment_type) as name, r.result,
        r.administered_on is null as undated
      from pilot.assessments r
      left join pilot.assessment_protocols p
        on p.organization_id = r.organization_id and p.protocol_id = r.protocol_id
       and p.protocol_version = r.protocol_version`,
    id: 'r.assessment_id::text',
    newest: 'coalesce(r.administered_on::timestamptz, r.created_at)',
    eligible: 'and (r.administered_on is not null or (r.due_on is null and r.administration_kind is null))',
    // With no test day stored the date is when it was entered, and the words say so.
    describe: (row) => describeAssessment(String(row.name).replaceAll('_', ' '), row.result)
      + (row.undated ? ', test day not recorded, entered' : ''),
  },
  // The words of an observation leave this module only once a coach has accepted it.
  film_study: {
    select: `select r.proposal_id::text as source_id, r.athlete_id, ${instantText('r.created_at')} as recorded_on,
        r.video_session_id, case when r.review_state in (${ADMISSIBLE_FILM_STUDY_REVIEW_STATES_SQL})
          then coalesce(r.corrected_observation_text, r.observation_text) end as observation
      from pilot.shadow_film_study_proposals r`,
    id: 'r.proposal_id::text',
    newest: 'r.created_at',
    eligible: `and r.review_state in (${ADMISSIBLE_FILM_STUDY_REVIEW_STATES_SQL})`,
    describe: (row) => {
      if (row.observation === null) return 'observation not accepted';
      const text = String(row.observation).trim();
      return text.length > 140 ? `${text.slice(0, 139)}…` : text;
    },
  },
  // Boxing rows only are offered. The log also holds schoolwork, community service and work-study
  // hours, and no coach screen lists all of those, so this must not become the one that does: such
  // a row, if already linked, is not described or dated. Minutes stay on the admin screen that has them.
  activity_log: {
    select: `select r.activity_id as source_id, r.athlete_id,
        case when r.activity_domain = 'boxing_training' then r.occurred_on::text end as recorded_on,
        r.activity_domain, r.activity_type, r.attendance_status
      from pilot.activity_log r`,
    id: 'r.activity_id',
    newest: 'r.occurred_on',
    eligible: "and r.activity_domain = 'boxing_training'",
    describe: (row) => {
      if (row.activity_domain !== 'boxing_training') return 'not a boxing training record';
      return String(row.activity_type).replaceAll('_', ' ')
        + (row.attendance_status === 'present' ? '' : `, marked ${row.attendance_status}`);
    },
  },
};

const ATTEMPT_UNITS: Record<string, string> = {
  reps: 'reps', time_seconds: 'seconds', distance_m: 'm', load_kg: 'kg', rounds: 'rounds', hold_seconds: 'seconds held',
};

/** The stored number and its unit, or the test's name alone: a result with no
 * number in a known place is never shown as one. */
function describeAssessment(name: string, stored: unknown): string {
  const result = (stored ?? {}) as Record<string, unknown>;
  const side = result.side === 'left' || result.side === 'right' ? `, ${result.side}` : '';
  if (typeof result.value === 'number') {
    return `${name}: ${result.value}${typeof result.unit === 'string' ? ` ${result.unit}` : ''}${side}`;
  }
  if (typeof result.level === 'number') {
    return `${name}: level ${result.level}${typeof result.shuttle === 'number' ? `, shuttle ${result.shuttle}` : ''}`;
  }
  return name;
}

/**
 * The records of ONE athlete that may be linked as evidence, newest first, at
 * most ELIGIBLE_RECORDS_PER_KIND of each kind; `more` names the kinds that were
 * cut, so a screen never presents a cut list as the whole record. The caller
 * must already have authorized the actor for this athlete.
 *
 * No note, reviewer or recorder travels with a record: only what it is and when.
 * A Film Study observation on a video with an open pose draft is not offered
 * until the draft is closed (openDraftVideos.ts).
 */
export async function listEligibleEvidence(
  organizationId: string,
  athleteId: string,
): Promise<{ records: EligibleEvidenceRecord[]; more: EvidenceSourceKind[] }> {
  const more: EvidenceSourceKind[] = [];
  const heldVideos = await openDraftVideoIds(organizationId);
  const perKind = await Promise.all(EVIDENCE_SOURCE_KINDS.map(async (kind) => {
    const read = RECORD_READS[kind];
    const film = kind === 'film_study';
    const rows = await query<SummaryRow>(
      `${read.select}
       where r.organization_id = $1 and r.athlete_id = $2 ${read.eligible} ${film ? 'and r.video_session_id <> all($3::text[])' : ''}
       order by ${read.newest} desc, ${read.id} desc
       limit ${ELIGIBLE_RECORDS_PER_KIND + 1}`,
      film ? [organizationId, athleteId, heldVideos] : [organizationId, athleteId],
    );
    if (rows.length > ELIGIBLE_RECORDS_PER_KIND) more.push(kind);
    return rows.slice(0, ELIGIBLE_RECORDS_PER_KIND).map((row): EligibleEvidenceRecord => {
      const provenance = {
        method: String(row.method ?? ''),
        reliability_status: String(row.reliability_status ?? ''),
        validity_status: String(row.validity_status ?? ''),
      };
      const score = typeof row.score === 'number' ? row.score : null;
      // Only accepted proposals reach here (read.eligible).
      const filmStudyReviewState = kind === 'film_study' ? ADMISSIBLE_FILM_STUDY_REVIEW_STATES[0] : null;
      const admissible = computeSourceAdmissible(kind, { filmStudyReviewState, readiness: { ...provenance, score } });
      return {
        source_kind: kind,
        source_id: row.source_id,
        recorded_on: row.recorded_on,
        description: read.describe(row),
        source_admissible: admissible,
        inadmissible_reason: admissible
          ? null
          : inadmissibleReasonFor(kind, filmStudyReviewState, { found: true, provenance, score }),
      };
    });
  }));
  return { records: perKind.flat(), more };
}

export interface LinkedSource {
  athlete_id: string;
  source_kind: EvidenceSourceKind;
  source_id: string;
}

const linkedSourceKey = (source: LinkedSource) => JSON.stringify([source.source_kind, source.athlete_id, source.source_id]);

const HELD_FILM_STUDY = 'Film Study note, held while a draft on this video is open';

/** What each already-linked record is. One read per kind for the whole page.
 * A record is matched on its organization AND its execution's athlete, so a
 * link can never describe another athlete's record; one not found is null. The
 * words of a Film Study observation are held while a pose draft on its video is
 * open (openDraftVideos.ts). */
export async function describeLinkedSources(
  organizationId: string,
  sources: readonly LinkedSource[],
): Promise<(source: LinkedSource) => EvidenceRecordSummary | null> {
  const found = new Map<string, EvidenceRecordSummary>();
  await Promise.all(EVIDENCE_SOURCE_KINDS.map(async (kind) => {
    const wanted = sources.filter((source) => source.source_kind === kind);
    if (wanted.length === 0) return;
    const read = RECORD_READS[kind];
    const heldVideos: unknown[] = kind === 'film_study' ? await openDraftVideoIds(organizationId) : [];
    const rows = await query<SummaryRow>(
      `${read.select}
       where r.organization_id = $1
         and (r.athlete_id, ${read.id}) in (select * from unnest($2::text[], $3::text[]))`,
      [organizationId, wanted.map((source) => source.athlete_id), wanted.map((source) => source.source_id)],
    );
    for (const row of rows) {
      found.set(
        linkedSourceKey({ source_kind: kind, athlete_id: row.athlete_id, source_id: row.source_id }),
        { recorded_on: row.recorded_on, description: heldVideos.includes(row.video_session_id) ? HELD_FILM_STUDY : read.describe(row) },
      );
    }
  }));
  return (source) => found.get(linkedSourceKey(source)) ?? null;
}

const STANDING_REVIEW_SQL = `select review_id from pilot.intervention_outcome_reviews
     where organization_id = $1 and execution_id = $2 and status = 'active'`;

/** Records the human review of a CLOSED execution. Reviewing work still in
 * progress is premature and refused; the three answers are separate
 * columns, and the database's own constraints refuse a miss dressed up as
 * success or a confounded episode strengthening a belief. */
export async function reviewOutcome(input: {
  organizationId: string;
  executionId: string;
  performanceResult: PerformanceResult;
  performanceNotes: string;
  hypothesisResult: HypothesisResult;
  learningSignal: LearningSignal;
  learningNotes?: string;
  reviewedByAccountId: string;
  /** The verdict the reviewer's screen was showing: its review_id, or null
   * for "not yet reviewed". Given, the review is recorded only if that is
   * still the standing verdict, so it never replaces one the reviewer has not
   * seen. Left out (a caller with no screen), it replaces whatever stands. */
  expectedReviewId?: string | null;
}): Promise<OutcomeReviewRow | null> {
  const execution = await getExecution(input.organizationId, input.executionId);
  if (!execution) return null;
  if (execution.status === 'superseded') throw recordChanged();
  if (execution.status !== 'completed' && execution.status !== 'stopped') return null;

  const existing = await queryOne<{ review_id: string }>(
    STANDING_REVIEW_SQL,
    [input.organizationId, input.executionId],
  );

  const reviewId = randomUUID();

  // ONE TRANSACTION, AND THE FLIP CARRIES THE STATE IT READ.
  //
  // Re-review supersedes in three statements -- the new verdict is born
  // superseded (so the one-active index is never contended), the old one is
  // stamped, then the new one becomes active. On autocommit the old comment's
  // claim ("a crash never leaves two verdicts standing") was true and beside
  // the point: what a failure after the stamp leaves is NO verdict standing.
  // getActiveReview returns null, and the human review of what an
  // intervention did to a child reads as never having happened while both
  // rows sit in the table.
  //
  // And without a crash: two reviewers submitting at once both read the same
  // `existing`, both insert, and both then stamped it, because that UPDATE
  // named no state. One raise wins the one-active index and the other 500s on
  // a 23505, stranding a verdict nothing can raise or remove.
  //
  // The transaction makes the three all-or-nothing, and `and status =
  // 'active'` on the stamp is the compare-and-set that settles the race in
  // the database: the loser matches zero rows and rolls its own insert back.
  //
  // THE EXECUTION IS HELD WHILE ITS VERDICT IS WRITTEN (lane L2; N3-02 finding
  // R1-5). Two gaps were left. A correction that committed after the reads
  // above had moved the standing verdict to the new version: this review then
  // stamped that verdict superseded and raised its own on the superseded
  // version, so the record showed no verdict at all and the reviewer was
  // answered 200. And two FIRST reviews at once had no verdict to contend for,
  // so both raised and the second met the one-active index as a 500.
  //
  // The first statement takes the execution's row lock -- the same row a
  // correction holds from its own first statement -- and the transaction goes
  // on only if the execution is as it was read and the standing verdict is
  // the one that was read. Whoever comes second is told the record changed,
  // and nothing of theirs is written.
  const recorded = await withTransaction(async (client) => {
    const held = await client.query<{ status: string }>(
      `select status from pilot.intervention_executions
       where organization_id = $1 and execution_id = $2
       for update`,
      [input.organizationId, input.executionId],
    );
    if (held.rows[0]?.status !== execution.status) throw recordChanged();
    const standing = await client.query<{ review_id: string }>(
      STANDING_REVIEW_SQL,
      [input.organizationId, input.executionId],
    );
    const standingId = standing.rows[0]?.review_id ?? null;
    if (standingId !== (existing?.review_id ?? null)) throw recordChanged();
    if (input.expectedReviewId !== undefined && standingId !== input.expectedReviewId) throw recordChanged();

    await client.query(
      `insert into pilot.intervention_outcome_reviews
         (organization_id, review_id, execution_id, supersedes_review_id, performance_result,
          performance_notes, hypothesis_result, learning_signal, learning_notes, status, reviewed_by_account_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'superseded', $10)
       returning review_id`,
      [
        input.organizationId,
        reviewId,
        input.executionId,
        existing?.review_id ?? null,
        input.performanceResult,
        input.performanceNotes,
        input.hypothesisResult,
        input.learningSignal,
        input.learningNotes ?? '',
        input.reviewedByAccountId,
      ],
    );

    if (existing) {
      // A backstop now: under the lock and the two checks above, this stamp
      // cannot miss.
      const stamped = await client.query<{ review_id: string }>(
        `update pilot.intervention_outcome_reviews set status = 'superseded', updated_at = now()
         where organization_id = $1 and review_id = $2 and status = 'active'
         returning review_id`,
        [input.organizationId, existing.review_id],
      );
      if (stamped.rows.length === 0) throw recordChanged();
    }

    await client.query(
      `update pilot.intervention_outcome_reviews set status = 'active', updated_at = now()
       where organization_id = $1 and review_id = $2 returning review_id`,
      [input.organizationId, reviewId],
    );

    return reviewId;
  });

  return queryOne<OutcomeReviewRow>(
    `select * from pilot.intervention_outcome_reviews where organization_id = $1 and review_id = $2`,
    [input.organizationId, recorded],
  );
}

export async function getActiveReview(organizationId: string, executionId: string): Promise<OutcomeReviewRow | null> {
  return queryOne<OutcomeReviewRow>(
    `select * from pilot.intervention_outcome_reviews
     where organization_id = $1 and execution_id = $2 and status = 'active'`,
    [organizationId, executionId],
  );
}

/** An earlier verdict on an execution, kept as history (issue #1481). */
export interface RetiredReviewRow extends OutcomeReviewRow {
  status: 'superseded';
  /** True when the record was reopened under it; false when a later review replaced it. */
  retired_on_reopen: boolean;
  /** When it stopped being the standing verdict (its updated_at). */
  retired_at: string;
}

/**
 * The superseded verdicts on an execution, newest first. A verdict a later
 * review replaced is named by that review's supersedes_review_id; one retired
 * because the record was reopened (interventionExecutions.correctExecution) is
 * named by none. Org-scoped; reads only.
 */
export async function listRetiredReviews(organizationId: string, executionId: string): Promise<RetiredReviewRow[]> {
  return query<RetiredReviewRow>(
    `select r.*,
            not exists (
              select 1 from pilot.intervention_outcome_reviews later
              where later.organization_id = r.organization_id and later.supersedes_review_id = r.review_id
            ) as retired_on_reopen,
            to_json(r.updated_at) #>> '{}' as retired_at
     from pilot.intervention_outcome_reviews r
     where r.organization_id = $1 and r.execution_id = $2 and r.status = 'superseded'
     order by r.updated_at desc, r.reviewed_at desc`,
    [organizationId, executionId],
  );
}

export interface DecisionChainRow {
  execution_id: string;
  decision_text: string | null;
}

/** Decision text for the chain view -- read-only join; this module never
 * writes to the decision loop. */
export async function getDecisionTexts(organizationId: string, executionIds: string[]): Promise<DecisionChainRow[]> {
  if (executionIds.length === 0) return [];
  return query<DecisionChainRow>(
    `select e.execution_id, d.decision_text
     from pilot.intervention_executions e
     left join pilot.shadow_decisions d on d.decision_id = e.decision_id
     where e.organization_id = $1 and e.execution_id = any($2::text[])`,
    [organizationId, executionIds],
  );
}
