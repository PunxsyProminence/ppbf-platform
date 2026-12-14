import type { PoolClient } from 'pg';

import { query, queryOne, withTransaction } from '../db';
import { ConflictError, ServiceUnavailableError, ValidationError } from '../errors';
import { takeTrainingExportLock } from '../teachShadow/exportLock';
import { currentAdjudicationPredicate } from './adjudication';
import { isInVocabulary } from './ontology';

// Gold / reference-dataset governance -- the deliberate act by which one
// adjudicated reading becomes part of a dataset this project is willing to
// build against, and the labels that say what it may be used for.
//
// WHY THERE IS A MODULE HERE AT ALL, AND WHY IT IS NOT THE SAFETY. The four
// slices beneath this one produce readings and decisions; none of them
// produces a DATASET. This module is the narrow door between the two. It is
// NOT where the governance rules live. Born candidate, attributed promotion, the
// eligibility ratchet and frozen provenance are in the database --
// pilot_slice_postgres_calibration_gold_migration.sql -- because a backfill, a
// cleanup script, a future feeder's migration and a psql session all have
// write access and none of them come through this file. The checks below on
// those rules exist to produce a clear 400 naming the field, one layer above a
// constraint violation naming a constraint. NOT EVERY RULE IS THERE: the source
// checks (superseded, teaching footage, archived) and the three held-out rules
// below are this file's alone, with no constraint underneath.
//
// NOTHING IS PROMOTED AUTOMATICALLY, AND THERE IS NO BULK PATH. There is no
// function in this module that promotes more than one record, and there is
// deliberately no array-shaped variant of promoteGoldRecord. That is not an
// oversight to be filled in later by whoever finds it tedious: "promote
// everything adjudicated in this project" is precisely the act the owner's
// order forbids, and a bulk helper is how it arrives wearing a reasonable
// name. One record, one named human, one act.
//
// HOLDING A BOXER OUT IS A BULK TIGHTEN, NEVER A BULK PROMOTE, so the paragraph
// above stays true: holdOutBoxerGroup writes eligibility (to LOCKED_TEST) on
// every gold record of one boxer's takes, never governance_state or the
// promotion columns. Tightening "is the correct response to discovering that a
// clip belongs in the held-out set after all" (the calibration-gold migration).
//
// HELD-OUT BOXERS (PR 7b-1, item 7) are held out by take, as Fighter 1 or
// Fighter 2, by three rules the database does not hold: nomination refuses an
// eligibility looser than LOCKED_TEST, and promotion and holdOutBoxerGroup
// tighten to it. Each locks the take rows first (nominate and promote FOR SHARE,
// a hold-out FOR NO KEY UPDATE), then writes gold rows, so a hold-out and a
// nomination or promotion of the same take cannot miss each other, while an
// upload to the take does not wait on the hold-out. Eligibility can still lag a
// re-marked take, and the export's check at use is the authority (item 7
// design, "Known limits"). A missing held-out table refuses; it is never read
// as "nobody is held out".
//
// NOTHING HERE TRAINS ANYTHING. This module records what MAY be used. It reads
// no model, writes no corpus, emits no SHADOW event and exports nothing.
// TRAINING_ELIGIBLE is a permission, not an instruction. Its HTTP routes are
// /api/pilot/calibration/gold and /api/pilot/calibration/held-out-boxers
// (PR 7b-2), an organization admin only.
//
// NO SCORE. There is no accuracy, confidence, quality or agreement figure on a
// gold record, and none may be added here. A number attached to one of these
// rows would be read as a property of the reading rather than of the process
// that produced it, and nothing in this subsystem has earned the right to
// publish one.

/** Where a governance record is in its life.
 *
 * A record ARRIVES as 'candidate' -- adjudicated and nominated, but not part
 * of the reference dataset. 'gold' is reached only by promoteGoldRecord, and
 * the database refuses an INSERT that tries to arrive there (see the
 * born-candidate trigger). 'excluded' is a decision to keep a reading out. */
export const GOLD_GOVERNANCE_STATES = ['candidate', 'gold', 'excluded'] as const;
export type GoldGovernanceState = (typeof GOLD_GOVERNANCE_STATES)[number];

/** What a governed record may be used for.
 *
 * UPPERCASE VERBATIM, as the owner's order writes them, and unlike every other
 * vocabulary in this subsystem -- which is lower-case -- because these are not
 * observations. They are policy labels, and the case difference is a standing
 * reminder of which kind of value a reader is looking at.
 *
 * ORDERED LOOSEST TO TIGHTEST, and the order is load-bearing: it is the ratchet
 * this module refuses to turn backwards, and the database refuses under it. */
export const GOLD_ELIGIBILITIES = ['TRAINING_ELIGIBLE', 'VALIDATION_ONLY', 'LOCKED_TEST'] as const;
export type GoldEligibility = (typeof GOLD_ELIGIBILITIES)[number];

/**
 * How tightly held a label is. Higher is tighter.
 *
 * Used ONLY to produce a readable 400 before the database refuses the same
 * move with a constraint name. Deleting this function would not loosen the
 * rule by one row -- pilot_calibration_gold_records_eligibility_ratchet is
 * what actually holds it, because it also sees the writers that never call
 * this file.
 */
function eligibilityRank(eligibility: GoldEligibility): number {
  return GOLD_ELIGIBILITIES.indexOf(eligibility);
}

export interface GoldRecordRow {
  organization_id: string;
  gold_record_id: string;
  calibration_project_id: string;
  calibration_clip_id: string;
  video_session_id: string;
  ontology_version: string;
  adjudication_id: string;
  adjudicator_account_id: string;
  annotation_set_id_a: string;
  annotation_set_id_b: string;
  governance_state: string;
  eligibility: string;
  promoted_by_account_id: string | null;
  // TYPED AS THE REST OF pilot/* TYPES ITS TIMESTAMPS, AND THE SAME WAY WRONG.
  // db.ts overrides the type parser for OID 1082 (DATE) only, so a timestamptz
  // arrives as a JS Date, not a string -- here and in every other row interface
  // in this directory. Matched rather than corrected: a lone honest module here
  // would be the odd one out, and repairing the convention is its own change.
  promoted_at: string | null;
  notes: string | null;
  created_at: string;
}

const GOLD_COLUMNS = `
  organization_id, gold_record_id, calibration_project_id, calibration_clip_id,
  video_session_id, ontology_version, adjudication_id, adjudicator_account_id,
  annotation_set_id_a, annotation_set_id_b, governance_state, eligibility,
  promoted_by_account_id, promoted_at, notes, created_at
`;

/** The provenance a nomination copies off the decision it is made from.
 *
 * Read from the database rather than accepted from the caller -- see
 * nominateGoldCandidate. */
interface AdjudicationProvenanceRow {
  calibration_clip_id: string;
  calibration_project_id: string;
  video_session_id: string;
  ontology_version: string;
  adjudicator_account_id: string;
  annotation_set_id_a: string;
  annotation_set_id_b: string;
  resolution_type: string;
  missed_event_verdict: string | null;
  /** True when a later revision of the same disagreement exists, so this
   *  adjudication is history and not the answer of record. */
  superseded: boolean;
  /** Null when the clip's source was not recorded to teach Shadow, or when
   *  the video row is gone. Both mean the reading is not reference data. */
  capture_take_id: string | null;
  /** The source video's status. Null only when the video row is gone, which
   *  the capture_take_id refusal already catches. */
  status: string | null;
}

function requireNonEmpty(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Missing ${field}`);
  }
  return value.trim();
}

/** The sides of an adjudication a gold record may take its body points from (7-Q1 A). */
const BODY_POINT_SIDES = ['a', 'b'] as const;

/** SQL: the take the source video `video` (in gym $1) came from meets `names`, a condition on that take, `t`. */
function takeOf(video: string, names: string): string {
  return `exists (
    select 1 from pilot.video_sessions v
      join pilot.capture_takes t on t.organization_id = v.organization_id and t.capture_take_id = v.capture_take_id
     where v.organization_id = $1 and v.video_session_id = ${video} and ${names})`;
}

/** The take names a held-out boxer, as Fighter 1 or Fighter 2. */
const NAMES_A_HELD_OUT_BOXER = `exists (
  select 1 from pilot.teach_heldout_boxer_groups h
   where h.organization_id = t.organization_id
     and h.boxer_group_id in (t.fighter_1_boxer_group_id, t.fighter_2_boxer_group_id))`;

const NO_SUCH_BOXER = () => new Error('Not found: no such boxer in this organization');
const READING_GONE = () => new Error('Not found: the record or reading these body points belong to is gone');

/** The item 7 tables' refusals a caller can meet: keys by constraint name, the reading trigger by its text. */
const HELD_OUT_REFUSALS = new Map<string, () => Error>([
  ['23505:teach_heldout_boxer_groups_pkey', () => new ConflictError('This boxer is already held out', 'CALIBRATION_HELDOUT_BOXER_ALREADY_HELD_OUT')],
  ['23503:teach_heldout_boxer_groups_organization_fk', NO_SUCH_BOXER],
  ['23503:teach_heldout_boxer_groups_boxer_group_fk', NO_SUCH_BOXER],
  ['23505:pilot_calibration_gold_body_readings_pkey', () => new ConflictError('This gold record already has its body points', 'CALIBRATION_GOLD_BODY_READING_EXISTS')],
  ['23503:pilot_calibration_gold_body_readings_organization_fk', READING_GONE],
  ['23503:pilot_calibration_gold_body_readings_record_fk', READING_GONE],
  ['23503:pilot_calibration_gold_body_readings_event_fk', READING_GONE],
  ['23514:CALIBRATION_GOLD_BODY_READING_SET_NOT_SUBMITTED_WITH_BODY_POINTS',
    () => new Error("Missing body_points_from: that side's reading was not submitted with body points")],
  // 7-Q4 A: the refusal says only this.
  ['23514:not confirmed adults-only', () => new ValidationError('not confirmed adults-only', 'CALIBRATION_GOLD_BODY_READING_NOT_ADULTS_ONLY')],
]);

/** Those refusals as plain ones; no message is built from the error, whose `detail` names ids. Before the migration
 *  is applied (42P01 or 42703, takeMarks.ts's test) the path refuses. Anything else is rethrown for jsonError to hide. */
function translateHeldOutError(error: unknown): never {
  const { code, constraint, message } = (error ?? {}) as { code?: string; constraint?: string; message?: string };
  if (code === '42P01' || code === '42703') {
    throw new ServiceUnavailableError('Held-out boxers are not set up yet', 'CALIBRATION_GOLD_HELD_OUT_NOT_APPLIED');
  }
  const refusal = HELD_OUT_REFUSALS.get(`${code}:${constraint}`) ?? HELD_OUT_REFUSALS.get(`${code}:${message}`);
  if (refusal) {
    throw refusal();
  }
  throw error;
}

/** A second record for one adjudication (a double tap on Nominate) is a plain 409, naming no id; anything else is rethrown. */
function translateDuplicateNomination(error: unknown): never {
  const { code, constraint } = (error ?? {}) as { code?: string; constraint?: string };
  if (code === '23505' && constraint === 'pilot_calibration_gold_one_per_adjudication') {
    throw new ConflictError('This adjudication already has a gold record', 'CALIBRATION_GOLD_ALREADY_NOMINATED');
  }
  throw error;
}

export interface NominateGoldCandidateInput {
  organizationId: string;
  goldRecordId: string;
  /** The settled decision this record is a governance record FOR. */
  adjudicationId: string;
  eligibility: GoldEligibility;
  notes?: string | null;
}

/**
 * Nominates one adjudicated reading as a CANDIDATE for the reference dataset.
 *
 * NOT A PROMOTION. This is the cheap, reversible half: it says "this reading is
 * worth considering", and nothing downstream may read a candidate as reference
 * data. Promotion is promoteGoldRecord, a separate call by a separate named
 * human, and the database refuses to let this function reach 'gold' even if
 * someone later edits the insert below -- the born-candidate trigger sees it.
 * Note that governance_state is not in the column list at all: this module has
 * no syntax for arriving promoted.
 *
 * PROVENANCE IS READ, NOT ACCEPTED. The caller names an adjudication and
 * nothing else about where the reading came from. The project, the clip, the
 * source video, the ontology version, the adjudicator and BOTH annotators' set
 * ids are looked up from the adjudication and its clip inside this
 * transaction. A signature that took them as parameters would be a signature
 * that can be called with a plausible lie, and "which two people produced this
 * reading" is the one question a governed dataset must never get wrong. The
 * composite foreign keys refuse a mismatch even so; this is why they never
 * have to.
 *
 * REFUSES an adjudication that settled nothing. 'unresolvable' -- as a
 * resolution type or as a missed-event verdict -- is an honest and useful
 * result, and it is the one result there is no reading to promote from. The
 * adjudication migration's own comment says why this matters: "a gold dataset
 * built from forced verdicts would carry a confidence nobody earned". A gold
 * dataset built from UNRESOLVED ones would be worse -- it would carry a
 * verdict nobody reached.
 *
 * ONE TRANSACTION for the read and the write, so a nomination can never be
 * written against provenance that changed underneath it.
 */
export async function nominateGoldCandidate(
  input: NominateGoldCandidateInput,
): Promise<GoldRecordRow> {
  if (!isInVocabulary(GOLD_ELIGIBILITIES, input.eligibility)) {
    throw new Error(
      'Missing eligibility: must be one of TRAINING_ELIGIBLE, VALIDATION_ONLY, LOCKED_TEST',
    );
  }

  const organizationId = requireNonEmpty(input.organizationId, 'organization_id');
  const goldRecordId = requireNonEmpty(input.goldRecordId, 'gold_record_id');
  const adjudicationId = requireNonEmpty(input.adjudicationId, 'adjudication_id');

  return withTransaction(async (client) => {
    const provenance = await client.query<AdjudicationProvenanceRow>(
      `select
         adj.calibration_clip_id,
         adj.ontology_version,
         adj.adjudicator_account_id,
         adj.annotation_set_id_a,
         adj.annotation_set_id_b,
         adj.resolution_type,
         adj.missed_event_verdict,
         not (${currentAdjudicationPredicate('adj')}) as superseded,
         clip.calibration_project_id,
         clip.video_session_id,
         -- LEFT, so a missing video row still reports as "no such
         -- adjudication" rather than as the wrong refusal below.
         vid.capture_take_id,
         vid.status
       from pilot.calibration_adjudications adj
       join pilot.calibration_clips clip
         on clip.organization_id = adj.organization_id
        and clip.calibration_clip_id = adj.calibration_clip_id
       left join pilot.video_sessions vid
         on vid.organization_id = clip.organization_id
        and vid.video_session_id = clip.video_session_id
      where adj.organization_id = $1 and adj.adjudication_id = $2`,
      [organizationId, adjudicationId],
    );

    const source = provenance.rows[0];
    if (!source) {
      throw new Error('Not found: no such adjudication in this organization');
    }

    /*
     * A SUPERSEDED ADJUDICATION CANNOT BE NOMINATED.
     *
     * A second adjudication of the same disagreement is a correction and
     * supersedes the first (OD-2026-08-29-004, -005). The earlier row is kept
     * as history, and history is the reading somebody went back and replaced.
     *
     * THIS IS A CHECK AT NOMINATION AND NOTHING WIDER. A candidate nominated
     * while its adjudication was current, and corrected AFTERWARDS, is not
     * reached: it can still be promoted, and it is still counted. Nor is the
     * read above locked, so a correction that commits between it and the
     * insert below is not seen. What a correction should do to a candidate or
     * a gold record that already exists is an owner question nobody has
     * answered.
     */
    if (source.superseded) {
      throw new ConflictError(
        'This adjudication has been corrected by a later one, so it cannot become reference data. Nominate the current answer instead.',
        'CALIBRATION_GOLD_SOURCE_SUPERSEDED',
      );
    }

    /*
     * A GOLD RECORD IS REFERENCE DATA FOR TEACHING A RECOGNIZER, so its source
     * has to be footage that was recorded to teach one.
     *
     * assertVideoClippable stops a clip being cut from anything else and stops
     * an existing one being reopened, but neither reaches here: an adjudication
     * that already exists over a pre-takes clip could still be nominated, and
     * the resulting record would be reference data drawn from footage whose
     * destination nobody chose. The owner's rule is that a destination is
     * settled before the media exists, never reconstructed afterwards.
     *
     * The old rows stay as history. They do not become eligible.
     */
    if (source.capture_take_id === null) {
      throw new Error(
        'Forbidden: this reading came from footage that was not recorded to teach Shadow, '
        + 'so it cannot become reference data',
      );
    }

    /*
     * AND THE FOOTAGE MUST STILL BE IN CIRCULATION. Archiving a video is how
     * somebody says it should not be in the corpus, and a gold record is the
     * most consequential teaching use there is -- the reference data a
     * recognizer is scored against.
     *
     * HERE FOR THE SAME REASON THE TAKE CHECK IS: assertVideoClippable stops
     * clips being cut or reopened but does not reach this path, so an
     * adjudication that already existed when the footage was withdrawn could
     * otherwise still be nominated afterwards. Reversible, like the archive
     * itself: restore the video and the nomination is available again.
     */
    if (source.status === 'archived') {
      throw new Error(
        'Forbidden: the footage this reading came from has been archived, '
        + 'so it cannot become reference data',
      );
    }

    /*
     * NO CONSENT CHECK HERE, AND THAT IS THE OWNER'S RULING, NOT AN OMISSION.
     *
     * OD-2026-09-28-006 ruling 2: "Filming for teaching the ml should never
     * be restricted." Teaching footage carries no consent step and names
     * nobody, so a nomination has no guardian row to read and reads none.
     *
     * A comment in this position used to say a guardian's withdrawal was
     * checked here, over no code at all. Corrected 2026-10-02 (TEACH-DATA-01).
     * What this function does refuse is all visible in it: a superseded
     * adjudication, a source that is not teaching footage, archived footage,
     * and (below) an adjudication that settled nothing and a looser
     * eligibility on a held-out take. Consent is not among them.
     */

    if (source.resolution_type === 'unresolvable' || source.missed_event_verdict === 'unresolvable') {
      throw new Error(
        'Missing resolution_type: an unresolvable adjudication settled no reading to govern',
      );
    }

    // HELD OUT BY TAKE (item 7): LOCKED_TEST and nothing looser. The take is
    // locked first, in its own statement, so a hold-out of its boxer either waits
    // for this nomination or has committed before the read below (a new
    // snapshot). Read at every eligibility, so a database without the held-out table refuses.
    await client.query('select 1 from pilot.capture_takes where organization_id = $1 and capture_take_id = $2 for share', [
      organizationId,
      source.capture_take_id,
    ]);
    const heldOut = await client
      .query<{ held_out: boolean }>(`select ${takeOf('$2', NAMES_A_HELD_OUT_BOXER)} as held_out`, [organizationId, source.video_session_id])
      .catch(translateHeldOutError);
    if (heldOut.rows[0]?.held_out && input.eligibility !== 'LOCKED_TEST') {
      throw new Error("Missing eligibility: this clip's take names a held-out boxer, so it can only be LOCKED_TEST");
    }

    const inserted = await client.query<GoldRecordRow>(
      `insert into pilot.calibration_gold_records
         (organization_id, gold_record_id, calibration_project_id, calibration_clip_id,
          video_session_id, ontology_version, adjudication_id, adjudicator_account_id,
          annotation_set_id_a, annotation_set_id_b, eligibility, notes)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       returning ${GOLD_COLUMNS}`,
      [
        organizationId,
        goldRecordId,
        source.calibration_project_id,
        source.calibration_clip_id,
        source.video_session_id,
        source.ontology_version,
        adjudicationId,
        source.adjudicator_account_id,
        source.annotation_set_id_a,
        source.annotation_set_id_b,
        input.eligibility,
        input.notes ?? null,
      ],
    ).catch(translateDuplicateNomination);

    const row = inserted.rows[0];
    if (!row) {
      throw new Error('CALIBRATION_GOLD_WRITE_FAILED');
    }
    return row;
  });
}

export interface PromoteGoldRecordInput {
  organizationId: string;
  /** ONE record. There is no plural form of this parameter on purpose. */
  goldRecordId: string;
  /** The human taking responsibility for this reading being reference data. */
  promotedByAccountId: string;
  /** Whose body points become gold with it (item 7, 7-Q1 A): side 'a' or 'b' of
   *  the adjudication, or none. accept_a allows a, accept_b b, agreement either. */
  bodyPointsFrom?: 'a' | 'b' | null;
}

/**
 * Promotes ONE candidate to 'gold', attributed to one named account.
 *
 * THE ACT THE OWNER'S ORDER REQUIRES TO BE DELIBERATE. Everything about this
 * function is shaped to keep it that way: it takes exactly one record id, it
 * requires a promoter, and the conditional UPDATE means a record that is
 * already gold is not silently re-promoted with a fresh timestamp and a
 * different name. The database's promotion-attestation CHECK refuses an
 * unattributed 'gold' row underneath all of it, so a caller that bypasses this
 * module gains nothing.
 *
 * PROMOTES FROM 'candidate' ONLY. An excluded record is a decision somebody
 * made to keep a reading out, and quietly reversing it through the promote
 * path would make exclusion advisory. Reversing an exclusion is a real need
 * and a real conversation; it is not this function.
 *
 * ELIGIBILITY MAY TIGHTEN HERE, AND NEVER LOOSENS (PR 7b-1, item 7). Promotion
 * answers "is this reference data"; eligibility answers "what may it be used
 * for", and a promotion that could widen a held-out record would be the exact
 * failure this slice exists to prevent. Its one move is to LOCKED_TEST, when
 * the take names a held-out boxer. Body points, when named, are recorded in the
 * same transaction as a pointer to that side's frozen event (7-Q1 A, 7-Q2 A);
 * the reading trigger also refuses a set without body points and a take not
 * confirmed adults-only (7-Q4 A). Returns the record and heldOutTightened:
 * whether this promotion tightened it, decided inside its transaction.
 */
export async function promoteGoldRecord(input: PromoteGoldRecordInput): Promise<GoldRecordRow & { heldOutTightened: boolean }> {
  const organizationId = requireNonEmpty(input.organizationId, 'organization_id');
  const goldRecordId = requireNonEmpty(input.goldRecordId, 'gold_record_id');
  const promotedByAccountId = requireNonEmpty(input.promotedByAccountId, 'promoted_by_account_id');
  const bodyPointsFrom = input.bodyPointsFrom ?? null;
  if (bodyPointsFrom !== null && !isInVocabulary(BODY_POINT_SIDES, bodyPointsFrom)) {
    throw new Error('Missing body_points_from: must be a, b or none');
  }

  return withTransaction(async (client) => {
    // Takes first, then gold rows, as holdOutBoxerGroup: lock this record's take
    // (if it has one) in its own statement, so the tighten below, a new
    // snapshot, cannot miss a hold-out of its boxer that commits meanwhile.
    await client.query(
      `select 1 from pilot.capture_takes t
         join pilot.video_sessions v on v.organization_id = t.organization_id and v.capture_take_id = t.capture_take_id
         join pilot.calibration_gold_records g on g.organization_id = v.organization_id and g.video_session_id = v.video_session_id
        where g.organization_id = $1 and g.gold_record_id = $2
          for share of t`,
      [organizationId, goldRecordId],
    );
    const promoted = await client.query<GoldRecordRow>(
      `update pilot.calibration_gold_records
          set governance_state = 'gold',
              promoted_by_account_id = $3,
              promoted_at = now()
        where organization_id = $1
          and gold_record_id = $2
          and governance_state = 'candidate'
          -- AND ITS SOURCE IS TEACHING FOOTAGE THAT IS STILL IN CIRCULATION.
          -- A candidate nominated before that boundary existed must not be
          -- promotable into the reference set now; it stays a historical row.
          -- A candidate whose footage has since been ARCHIVED must not be
          -- either -- promotion is the step that makes a reading reference
          -- data, and withdrawn footage must not acquire a stronger standing
          -- after it was pulled. See nominateGoldCandidate.
          and exists (
            select 1 from pilot.video_sessions v
             where v.organization_id = pilot.calibration_gold_records.organization_id
               and v.video_session_id = pilot.calibration_gold_records.video_session_id
               and v.capture_take_id is not null
               and v.status <> 'archived'
          )
        returning ${GOLD_COLUMNS}`,
      [organizationId, goldRecordId, promotedByAccountId],
    );

    const row = promoted.rows[0];
    if (row) {
      const tightened = await client
        .query<GoldRecordRow>(
          `update pilot.calibration_gold_records set eligibility = 'LOCKED_TEST'
            where organization_id = $1 and gold_record_id = $2 and eligibility <> 'LOCKED_TEST'
              and ${takeOf('pilot.calibration_gold_records.video_session_id', NAMES_A_HELD_OUT_BOXER)}
            returning ${GOLD_COLUMNS}`,
          [organizationId, goldRecordId],
        )
        .catch(translateHeldOutError);
      if (bodyPointsFrom !== null) {
        await takeBodyPoints(client, row, bodyPointsFrom);
      }
      const tight = tightened.rows[0];
      return { ...(tight ?? row), heldOutTightened: tight !== undefined };
    }

    /*
     * The UPDATE matched nothing. Say WHICH reason it was, rather than
     * reporting a missing record for one that is merely already settled.
     *
     * THERE ARE NOW THREE, not the two this comment used to claim: the record
     * is absent, its governance_state is not 'candidate', or its SOURCE is
     * ineligible. The source case was already reachable before archiving
     * existed -- a candidate over pre-takes footage -- and fell through to the
     * governance_state message, which then read "only a candidate can be
     * promoted, and this record is 'candidate'". A refusal that contradicts
     * itself sends the reader looking at the wrong field entirely, so the
     * source reasons are diagnosed first and named.
     */
    const existing = await client.query<{
      governance_state: string;
      capture_take_id: string | null;
      video_status: string | null;
    }>(
      `select g.governance_state, v.capture_take_id, v.status as video_status
         from pilot.calibration_gold_records g
         left join pilot.video_sessions v
           on v.organization_id = g.organization_id
          and v.video_session_id = g.video_session_id
        where g.organization_id = $1 and g.gold_record_id = $2`,
      [organizationId, goldRecordId],
    );
    const current = existing.rows[0];
    if (!current) {
      throw new Error('Not found: no such gold record in this organization');
    }
    if (current.capture_take_id === null) {
      throw new Error(
        'Forbidden: this candidate came from footage that was not recorded to teach Shadow, '
        + 'so it cannot become reference data',
      );
    }
    if (current.video_status === 'archived') {
      throw new Error(
        'Forbidden: the footage this candidate came from has been archived, '
        + 'so it cannot become reference data',
      );
    }
    throw new Error(
      `Missing governance_state: only a candidate can be promoted, and this record is '${current.governance_state}'`,
    );
  });
}

/** Whose body points a record promoted in this transaction took: one row, pointing at that side's event. */
async function takeBodyPoints(client: PoolClient, record: GoldRecordRow, side: 'a' | 'b'): Promise<void> {
  const { rows } = await client.query<{
    resolution_type: string;
    set_id: string;
    event_id: string | null;
    missed_event_verdict: string | null;
    is_current: boolean;
  }>(
    `select adj.resolution_type,
            case $3::text when 'a' then adj.annotation_set_id_a else adj.annotation_set_id_b end as set_id,
            case $3::text when 'a' then adj.source_event_id_a else adj.source_event_id_b end as event_id,
            adj.missed_event_verdict,
            ${currentAdjudicationPredicate('adj')} as is_current
       from pilot.calibration_adjudications adj where adj.organization_id = $1 and adj.adjudication_id = $2`,
    [record.organization_id, record.adjudication_id, side],
  );
  const decision = rows[0];
  if (!decision) {
    throw new Error('CALIBRATION_GOLD_WRITE_FAILED');
  }
  // 7-Q1 A, the trigger's rule, said first with the field's name.
  if (decision.resolution_type !== 'agreement' && decision.resolution_type !== `accept_${side}`) {
    throw new Error(`Missing body_points_from: this adjudication's resolution (${decision.resolution_type}) does not accept side ${side}`);
  }
  // 7b-1-Q1 A (OVERWATCH 7441235955): only the current answer to a disagreement gives body points. A record whose
  // adjudication was corrected still promotes without them; what a correction does to the record itself is an open
  // owner question, and this does not answer it. KNOWN GAP: no lock is shared with recordAdjudication (the revisions
  // migration takes none, by decision), so a revision committed during this transaction is not seen and the reading
  // is kept. That ends where "promoted, then corrected a moment later" ends: the open owner question. Closing it
  // needs a lock outside this file, and so a ruling.
  if (!decision.is_current) {
    throw new ValidationError(
      'Missing body_points_from: a later revision corrected this adjudication, so it gives no body points',
      'CALIBRATION_GOLD_BODY_READING_SUPERSEDED',
    );
  }
  // 7b-1-Q2 A: never body points from an event the adjudicator recorded as not real -- neither was, or the other
  // side's was. (recordAdjudication refuses these pairs at write since FIXCAL-4; this still guards older rows.)
  const otherSideReal = side === 'a' ? 'b_event_real' : 'a_event_real';
  if (decision.missed_event_verdict === 'neither_valid' || decision.missed_event_verdict === otherSideReal) {
    throw new ValidationError(
      `Missing body_points_from: the adjudicator recorded side ${side}'s event as not real`,
      'CALIBRATION_GOLD_BODY_READING_EVENT_NOT_REAL',
    );
  }
  // Unreachable while pilot_calibration_adjudications_verdict_supported holds (adjudication migration :138-144).
  if (decision.event_id === null) {
    throw new Error(`Missing body_points_from: side ${side} names no event in this adjudication`);
  }
  const inserted = await client
    .query(
      `insert into pilot.calibration_gold_body_readings (organization_id, gold_record_id, from_set, annotation_set_id, source_event_id)
       values ($1, $2, $3, $4, $5)`,
      [record.organization_id, record.gold_record_id, side, decision.set_id, decision.event_id],
    )
    .catch(translateHeldOutError);
  // Exactly one: a rule such as `do instead nothing` would otherwise store nothing, silently.
  if (inserted.rowCount !== 1) {
    throw new Error('CALIBRATION_GOLD_WRITE_FAILED');
  }
}

export interface ExcludeGoldRecordInput {
  organizationId: string;
  goldRecordId: string;
  notes?: string | null;
}

/**
 * Marks ONE candidate 'excluded' -- a decision to keep a reading out of the
 * reference dataset.
 *
 * FROM 'candidate' ONLY, for the mirror of the reason promotion is: undoing a
 * promotion by this path would mean the promotion attribution had to be erased
 * in the same statement to satisfy the attestation CHECK, and a record that
 * forgets it was ever promoted is worse than one that is still promoted and
 * wrong.
 *
 * KNOWN GAP, stated rather than hidden: an exclusion carries no attribution.
 * The migration says the same. Adding excluded_by/excluded_at means adding a
 * CHECK tying them to the state, and that is a decision for whoever needs the
 * exclusion audit rather than a guess made here.
 */
export async function excludeGoldRecord(input: ExcludeGoldRecordInput): Promise<GoldRecordRow> {
  const organizationId = requireNonEmpty(input.organizationId, 'organization_id');
  const goldRecordId = requireNonEmpty(input.goldRecordId, 'gold_record_id');

  return withTransaction(async (client) => {
    const excluded = await client.query<GoldRecordRow>(
      `update pilot.calibration_gold_records
          set governance_state = 'excluded',
              notes = coalesce($3, notes)
        where organization_id = $1
          and gold_record_id = $2
          and governance_state = 'candidate'
        returning ${GOLD_COLUMNS}`,
      [organizationId, goldRecordId, input.notes ?? null],
    );

    const row = excluded.rows[0];
    if (row) {
      return row;
    }

    const existing = await client.query<{ governance_state: string }>(
      `select governance_state from pilot.calibration_gold_records
        where organization_id = $1 and gold_record_id = $2`,
      [organizationId, goldRecordId],
    );
    const current = existing.rows[0];
    if (!current) {
      throw new Error('Not found: no such gold record in this organization');
    }
    throw new Error(
      `Missing governance_state: only a candidate can be excluded, and this record is '${current.governance_state}'`,
    );
  });
}

export interface TightenGoldEligibilityInput {
  organizationId: string;
  goldRecordId: string;
  eligibility: GoldEligibility;
}

/**
 * Moves ONE record to a TIGHTER eligibility. The only eligibility mutation
 * this module offers, and the name says why.
 *
 * THE RATCHET TURNS ONE WAY. TRAINING_ELIGIBLE -> VALIDATION_ONLY ->
 * LOCKED_TEST, and never back. Discovering that a clip belongs in the held-out
 * set after all must be actionable at any point, including after promotion, so
 * this works on a 'gold' record too. Discovering the opposite must NOT be
 * actionable, because that is indistinguishable -- from the database's side
 * and from a reader's -- from a held-out test set being quietly reclassified
 * as training data.
 *
 * THIS CHECK IS NOT THE SAFETY. pilot_calibration_gold_records_eligibility_
 * ratchet refuses the same move in the database, where it also sees the
 * backfills, cleanups and migrations that never call this function. What the
 * comparison below buys is a 400 that names the two labels instead of a 500
 * that names a trigger.
 */
export async function tightenGoldEligibility(
  input: TightenGoldEligibilityInput,
): Promise<GoldRecordRow> {
  if (!isInVocabulary(GOLD_ELIGIBILITIES, input.eligibility)) {
    throw new Error(
      'Missing eligibility: must be one of TRAINING_ELIGIBLE, VALIDATION_ONLY, LOCKED_TEST',
    );
  }
  const organizationId = requireNonEmpty(input.organizationId, 'organization_id');
  const goldRecordId = requireNonEmpty(input.goldRecordId, 'gold_record_id');

  return withTransaction(async (client) => {
    const existing = await client.query<{ eligibility: string }>(
      `select eligibility from pilot.calibration_gold_records
        where organization_id = $1 and gold_record_id = $2
        for update`,
      [organizationId, goldRecordId],
    );
    const current = existing.rows[0];
    if (!current) {
      throw new Error('Not found: no such gold record in this organization');
    }

    if (!isInVocabulary(GOLD_ELIGIBILITIES, current.eligibility)) {
      // Unreachable through this module and through the column's CHECK. Kept
      // because the alternative to noticing is treating an unrecognised label
      // as rank -1, which would make every move look like a tightening.
      throw new Error('Missing eligibility: the stored eligibility is not a recognised label');
    }

    if (eligibilityRank(input.eligibility) < eligibilityRank(current.eligibility)) {
      throw new Error(
        `Missing eligibility: ${current.eligibility} cannot be loosened to ${input.eligibility}`,
      );
    }

    const updated = await client.query<GoldRecordRow>(
      `update pilot.calibration_gold_records
          set eligibility = $3
        where organization_id = $1 and gold_record_id = $2
        returning ${GOLD_COLUMNS}`,
      [organizationId, goldRecordId, input.eligibility],
    );

    const row = updated.rows[0];
    if (!row) {
      throw new Error('CALIBRATION_GOLD_WRITE_FAILED');
    }
    return row;
  });
}

export interface HoldOutBoxerGroupInput {
  organizationId: string;
  /** ONE boxer: a numbered group from the take marks, which names nobody. */
  boxerGroupId: string;
  /**
   * The caller's audit row, written in the hold-out's own transaction. The
   * held-out table has no actor column, so this row is the only record of who
   * held the boxer out; it commits with the hold-out or neither does.
   */
  recordWithin?: (client: PoolClient, result: { goldRecordsTightened: number }) => Promise<void>;
}

/**
 * Holds ONE boxer out of training for good (7-Q3 A), and in the same
 * transaction tightens to LOCKED_TEST every gold record, in any governance
 * state, whose clip's take names that boxer as Fighter 1 or Fighter 2; returns
 * how many. A BULK TIGHTEN, NEVER A BULK PROMOTE: it writes eligibility only.
 * Who held the boxer out is the caller's audit row.
 */
export async function holdOutBoxerGroup(input: HoldOutBoxerGroupInput): Promise<{ goldRecordsTightened: number }> {
  const organizationId = requireNonEmpty(input.organizationId, 'organization_id');
  const boxerGroupId = requireNonEmpty(input.boxerGroupId, 'boxer_group_id');

  return withTransaction(async (client) => {
    // The export's own per-gym lock, before the first write (11F-F2): this waits for a running export of this
    // gym, so the boxer cannot land in the training part of an export being written, and while this holds it
    // an export is refused. Ends with this transaction. Not a complete guarantee: teachShadow/exportLock.ts.
    await takeTrainingExportLock(client, organizationId);
    const inserted = await client
      .query('insert into pilot.teach_heldout_boxer_groups (organization_id, boxer_group_id) values ($1, $2)', [organizationId, boxerGroupId])
      .catch(translateHeldOutError);
    if (inserted.rowCount !== 1) {
      throw new Error('CALIBRATION_GOLD_WRITE_FAILED');
    }
    // Takes first, then gold rows, as nominate and promote: lock this boxer's
    // takes in one order (so two hold-outs cannot deadlock) and in their own
    // statement, so the tighten below, a new snapshot, sees a nomination or a
    // promotion that held one of them (FOR NO KEY UPDATE waits on their FOR
    // SHARE). Not FOR UPDATE: that would also block the FOR KEY SHARE an upload
    // takes through video_sessions_capture_take_fk (capture-sessions migration
    // :194-198). A missing take column refuses here too.
    await client
      .query(
        `select 1 from pilot.capture_takes where organization_id = $1 and $2 in (fighter_1_boxer_group_id, fighter_2_boxer_group_id)
          order by capture_take_id for no key update`,
        [organizationId, boxerGroupId],
      )
      .catch(translateHeldOutError);
    const tightened = await client
      .query(
        `update pilot.calibration_gold_records g set eligibility = 'LOCKED_TEST'
          where g.organization_id = $1 and g.eligibility <> 'LOCKED_TEST'
            and ${takeOf('g.video_session_id', '$2 in (t.fighter_1_boxer_group_id, t.fighter_2_boxer_group_id)')}`,
        [organizationId, boxerGroupId],
      )
      .catch(translateHeldOutError);
    const result = { goldRecordsTightened: tightened.rowCount ?? 0 };
    if (input.recordWithin) await input.recordWithin(client, result);
    return result;
  });
}

export interface HeldOutBoxerGroupRow {
  boxer_group_id: string;
  /** A Date at runtime; typed as GoldRecordRow types its timestamps. */
  held_out_at: string;
}

/** This gym's held-out boxers: each boxer's id and when it was held out, nothing else. */
export async function listHeldOutBoxerGroups(organizationId: string): Promise<HeldOutBoxerGroupRow[]> {
  return query<HeldOutBoxerGroupRow>(
    `select boxer_group_id, held_out_at from pilot.teach_heldout_boxer_groups
      where organization_id = $1 order by held_out_at, boxer_group_id`,
    [requireNonEmpty(organizationId, 'organization_id')],
  ).catch(translateHeldOutError);
}

export async function getGoldRecord(
  organizationId: string,
  goldRecordId: string,
): Promise<GoldRecordRow | null> {
  return queryOne<GoldRecordRow>(
    `select ${GOLD_COLUMNS}
       from pilot.calibration_gold_records
      where organization_id = $1 and gold_record_id = $2`,
    [organizationId, goldRecordId],
  );
}

/**
 * Every governance record for one study, in creation order.
 *
 * Returns candidates, gold and excluded records alike. A read-out that showed
 * only the promoted rows would answer "what is in the dataset" while hiding
 * "what was considered and kept out", and the second question is the one a
 * person auditing a dataset is usually asking.
 */
export async function listGoldRecordsForProject(
  organizationId: string,
  calibrationProjectId: string,
): Promise<GoldRecordRow[]> {
  return query<GoldRecordRow>(
    `select ${GOLD_COLUMNS}
       from pilot.calibration_gold_records
      where organization_id = $1 and calibration_project_id = $2
      order by created_at asc, gold_record_id asc`,
    [organizationId, calibrationProjectId],
  );
}

/** One line of the gold list (PR 7b-2): what an organization admin needs to nominate and promote. No account id. */
export interface GoldRecordSummaryRow {
  gold_record_id: string;
  calibration_clip_id: string;
  adjudication_id: string;
  governance_state: string;
  eligibility: string;
  resolution_type: string;
  /** Whose body points this record took at promotion (7-Q1 A); null when none. */
  body_points_from: 'a' | 'b' | null;
  /** A Date at runtime; typed as GoldRecordRow types its timestamps. */
  promoted_at: string | null;
  created_at: string;
}

/**
 * Every governance record for one study, in creation order, as the gold route
 * lists them (item 7 design, 7b-2): state, eligibility, the adjudication's
 * resolution, whose body points it took, and when it was promoted. Neither
 * account on the record (adjudicator, promoter) and neither annotator's set is
 * returned. Before the item 7 migration is applied this refuses, as every
 * held-out path does.
 */
export async function listGoldRecordSummaries(
  organizationId: string,
  calibrationProjectId: string,
): Promise<GoldRecordSummaryRow[]> {
  return query<GoldRecordSummaryRow>(
    `select g.gold_record_id, g.calibration_clip_id, g.adjudication_id, g.governance_state, g.eligibility,
            adj.resolution_type, r.from_set as body_points_from, g.promoted_at, g.created_at
       from pilot.calibration_gold_records g
       join pilot.calibration_adjudications adj
         on adj.organization_id = g.organization_id and adj.adjudication_id = g.adjudication_id
       left join pilot.calibration_gold_body_readings r
         on r.organization_id = g.organization_id and r.gold_record_id = g.gold_record_id
      where g.organization_id = $1 and g.calibration_project_id = $2
      order by g.created_at asc, g.gold_record_id asc`,
    [requireNonEmpty(organizationId, 'organization_id'), requireNonEmpty(calibrationProjectId, 'calibration_project_id')],
  ).catch(translateHeldOutError);
}
