import { createHash } from 'node:crypto';

import type { PoolClient } from 'pg';

import { GYM_TIME_ZONE, gymDayIso } from '../../lib/gymTime';
import { accessibleAthleteIds, assertActorCanAccessAthlete, assertAthleteBelongsToOrganization, type ActorIdentity } from './access';
import { writePilotAuditEvent } from './audit';
import {
  BEHAVIOUR_KEY_PATTERN, MAX_FUTURE_SKEW_MS, recordBehaviourObservation, reportPlaceFor, TASK_CONSTRAINTS, type ContextRef, type DraftTapCheck,
} from './behaviourObservations';
import { downloadPilotVideoFile } from './blob';
import { query, readOnClient, withTransaction } from './db';
import { isStagingRuntime } from './devSignIn';
import { ConflictError, ForbiddenError, PilotError, ServiceUnavailableError, ValidationError } from './errors';
import { assertFilmStudyConsent } from './filmStudyConsent';
import { REGISTERED_CLIPS, REGISTERED_MODELS } from './poseDrafts/registered';
import { readRearGloveChin, REAR_GLOVE_CHIN_RULE } from './poseDrafts/rules';
import { readRunFile } from './poseDrafts/runFile';
import { roleEquals } from './roleAlias';
import { assertConsentCoversVideo } from './videoPlaybackConsent';

// ALGO-POSE-SLICE-3B (issue #3005, PLAN 8134691118, GO 8134910539; docs/current/SHADOW_POSE_LINK_DESIGN.md 5.4): a POSE
// DRAFT, the pose model's reading of each chance in one clip. A draft counts for nothing: only a coach's own tap on a chance
// is a report (behaviourObservations.ts recordDraftTap), and the maker cannot tap. While it is open nobody is shown the
// model's readings or another coach's taps, and the taps count for nothing until it is closed.
//
// SYNTHETIC CLIPS ONLY, BEHIND FOUR LOCKS, each checked here: (1) the staging runtime; (2) the test gym and its invented
// athletes, named by a server setting that is empty by default; (3) a registered clip, by the hash the server works out
// from the stored video; (4) a run file that says synthetic, with the generator's times (poseDrafts/runFile.ts). None
// opens the others.
//
// LOCK ORDER. Making: the consent-set lock and guardian links (assertFilmStudyConsent), the video's row, the clip's own lock,
// the behaviour name's row, then the insert. The video release takes links, then the video (videoPlaybackConsent.ts), and the purge
// links, videos, then drafts. A tap, a close and a stop take the same first two, then the draft's row. Withdrawing takes the
// draft's row alone.

/** Lock 2: `gym/athlete` pairs, separated by commas. Unset or empty, nobody. */
export const POSE_DRAFT_TEST_ATHLETES_ENV = 'PPBF_POSE_DRAFT_TEST_ATHLETES';

function isTestAthlete(organizationId: string, athleteId: string): boolean {
  // An id holding a separator could read as another pair, so it is nobody's.
  if (/[/,]/.test(`${organizationId}${athleteId}`)) return false;
  const pairs = (process.env[POSE_DRAFT_TEST_ATHLETES_ENV] ?? '').split(',').map((pair) => pair.trim());
  return pairs.includes(`${organizationId}/${athleteId}`);
}

const REFUSALS: Record<string, string> = {
  pilot_behaviour_drafts_live_athlete: 'That athlete is not on this gym\'s roster.',
  pilot_behaviour_drafts_withdrawn_untapped: 'A coach has already tapped in this draft, so it cannot be withdrawn.',
};

function refusalFrom(error: unknown): unknown {
  const { code, constraint } = error as { code?: string; constraint?: string };
  if (code === '23514' && constraint && REFUSALS[constraint]) return new ValidationError(REFUSALS[constraint]);
  if (code === '23505' && constraint === 'idx_behaviour_drafts_one_per_clip') {
    return new ConflictError('This clip already has a draft for that behaviour.');
  }
  return error;
}

const NOT_OPEN = 'Pose drafts are not open here.';
const STAFF_ROLES = ['coach', 'organization_admin', 'admin'] as const;

/**
 * Fail closed: an active account whose membership in this gym is the staff role it is signed in with, on the staging runtime.
 * That is lock 1 on its own, whatever drafts a database holds (App Overwatch 8139951342); slice 10 opens it.
 */
async function assertDraftStaff(actor: ActorIdentity): Promise<void> {
  const rows = !STAFF_ROLES.some((role) => roleEquals(actor.role, role)) ? [] : await query(
    `select 1 from pilot.organization_memberships om
       join pilot.accounts acc on acc.account_id = om.account_id
      where om.account_id = $1 and om.organization_id = $2 and om.active_flag and om.role = $3
        and acc.active_flag and acc.deleted_at is null`,
    [actor.accountId, actor.organizationId, actor.role],
  );
  if (rows.length === 0) throw new ForbiddenError('Only staff of this gym can use a draft.');
  if (!isStagingRuntime(process.env)) throw new ForbiddenError(NOT_OPEN);
}

/** Fail closed: signed in as an organization admin, and an active one in this gym (design section 6, "Roles proposed"). */
async function assertDraftAdmin(actor: ActorIdentity, client?: PoolClient): Promise<void> {
  const read = async (sql: string, params: unknown[]) => (client ? (await client.query(sql, params)).rows : query(sql, params));
  const rows = actor.role !== 'organization_admin' ? [] : await read(
    `select 1 from pilot.organization_memberships om
       join pilot.accounts acc on acc.account_id = om.account_id
      where om.account_id = $1 and om.organization_id = $2 and om.active_flag and om.role = 'organization_admin'
        and acc.active_flag and acc.deleted_at is null`,
    [actor.accountId, actor.organizationId],
  );
  if (rows.length === 0) throw new ForbiddenError('Only an organization admin of this gym can make or withdraw a draft.');
}

const CLIP_LOST = 'POSE_DRAFT_CLIP_LOST';
const CLIP_MOVED = 'POSE_DRAFT_CLIP_MOVED';

interface ClipRow { blob_path: string; status: string; athlete_id: string | null; capture_take_id: string | null; recorded_at: Date | null }

/**
 * The athlete's own Film Study video, with consent that covers it. On a client, both are held until its transaction ends:
 * the guardian links first, then the video's row.
 */
async function filmStudyClip(
  organizationId: string, videoSessionId: string, athleteId: string, client?: PoolClient,
): Promise<ClipRow & { recorded_at: Date }> {
  const read = async <T extends object>(sql: string): Promise<T[]> => (client
    ? (await client.query<T>(sql, [organizationId, videoSessionId])).rows
    : query<T>(sql, [organizationId, videoSessionId]));
  const liveTags = async () => (await read<{ tag_id: string }>(
    `select tag_id from pilot.video_clip_tags
      where organization_id = $1 and video_session_id = $2 and removed_at is null order by tag_id`,
  )).map((tag) => tag.tag_id).join();
  const readClip = async (lock = ''): Promise<ClipRow> => {
    const [row] = await read<ClipRow>(
      `select blob_path, status, athlete_id, capture_take_id, recorded_at from pilot.video_sessions
        where organization_id = $1 and video_session_id = $2${lock}`,
    );
    if (!row || row.athlete_id !== athleteId || row.capture_take_id !== null) {
      throw new ValidationError('That is not a Film Study video of this athlete.', CLIP_LOST);
    }
    return row;
  };
  await readClip(); // so a consent refusal is never about another child's video
  const tags = await liveTags();
  await assertFilmStudyConsent(organizationId, videoSessionId, athleteId, client);
  const clip = await readClip(client ? ' for share' : '');
  if (clip.status !== 'ready') throw new ValidationError('That video is not ready to use.');
  const recordedAt = clip.recorded_at;
  if (recordedAt === null) throw new ValidationError('That video has no recording time, so a tap could not be dated.');
  if (recordedAt.getTime() > Date.now() + MAX_FUTURE_SKEW_MS) throw new ValidationError('That video has a recording time in the future.');
  // Tagging takes the video's row and no consent lock (videoClipTags.ts addClipTag): an athlete tagged after consent was
  // read above was not asked about.
  if (await liveTags() !== tags) throw new ConflictError('Someone has just changed who is in that video. Try again.', CLIP_MOVED);
  return { ...clip, recorded_at: recordedAt };
}

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

/** Makes a draft from a run file, with the rule's reading of every chance in it. */
export async function makeBehaviourDraft(input: {
  actor: ActorIdentity;
  /** The run file's text, as uploaded. */
  runFile: string;
  videoSessionId: string;
  athleteId: string;
  behaviourKey: string;
  context: ContextRef;
  taskConstraint: string;
}): Promise<{ draftId: string; chances: number }> {
  const { actor, videoSessionId, athleteId, behaviourKey } = input;
  const { organizationId } = actor;
  await assertDraftAdmin(actor);
  // Locks 1 and 2, before anything the caller sent is read.
  if (!isStagingRuntime(process.env) || !isTestAthlete(organizationId, athleteId)) throw new ForbiddenError(NOT_OPEN);
  await assertAthleteBelongsToOrganization(organizationId, athleteId);
  if (!(TASK_CONSTRAINTS as readonly string[]).includes(input.taskConstraint)) {
    throw new ValidationError(`taskConstraint must be one of: ${TASK_CONSTRAINTS.join(', ')}.`);
  }
  if (!BEHAVIOUR_KEY_PATTERN.test(behaviourKey)) throw new ValidationError('That behaviour name is not on the active list.');
  if (!/^[\x21-\x7e]{1,200}$/.test(videoSessionId)) throw new ValidationError('That is not a Film Study video of this athlete.');
  // Lock 4 is the reader's own: it refuses a file that does not say synthetic, with the generator's times.
  const result = readRunFile(input.runFile);
  if (!result.ok) throw new ValidationError(`The run file was refused: ${result.refusal.code}${result.refusal.path && ` at ${result.refusal.path}`}.`);
  const { run } = result;
  // The times are stored as 32-bit whole numbers.
  if (run.claimedClip.lengthMs > 2 ** 31 - 1) throw new ValidationError('The run file was refused: out_of_range at clip.length_ms.');
  const { name, sha256: modelHash, runtime, precision } = run.model;
  if (!REGISTERED_MODELS.some((model) => model.name === name && model.sha256 === modelHash && model.runtime === runtime)) {
    throw new ValidationError('The run file names a model that is not registered.');
  }

  // Lock 3. The run file's claim only saves opening a video that could not pass; the server's own hash decides. Consent is
  // asked before the video is opened, and no lock is held while it is read.
  if (!REGISTERED_CLIPS.includes(run.claimedClip.sha256)) throw new ValidationError('The run file is about a clip that is not registered.');
  const seen = await filmStudyClip(organizationId, videoSessionId, athleteId);
  const file = await downloadPilotVideoFile(seen.blob_path).catch((error: { name?: unknown; code?: unknown }) => {
    // Its name and code only: the message can hold the file's path.
    console.error({ event: 'pose_draft.clip_unreadable', name: error?.name ?? null, code: error?.code ?? null });
    throw new ServiceUnavailableError('That video\'s file could not be read. Try again, or upload it again.');
  });
  const clipHash = sha256(file);
  if (!REGISTERED_CLIPS.includes(clipHash)) throw new ValidationError('That video is not a registered test clip.');
  if (run.claimedClip.sha256 !== clipHash) throw new ValidationError('The run file is about another clip.');

  try {
    return await withTransaction(async (client) => {
      // READ COMMITTED, set and not assumed: what a lock waited for must be seen.
      await client.query('set transaction isolation level read committed');
      await assertDraftAdmin(actor, client); // reading the video took time
      const clip = await filmStudyClip(organizationId, videoSessionId, athleteId, client);
      if (clip.blob_path !== seen.blob_path) throw new ConflictError('That video has just changed. Try again.');
      // One rule gives one clip one set of readings, whatever the name or the athlete: a second draft would be read by coaches
      // who had seen the first one's (App Overwatch 8137295142). The lock is the clip's, so two makes at once cannot both pass.
      await client.query(`select pg_advisory_xact_lock(hashtextextended('pilot.behaviour_drafts|' || $1 || '|' || $2, 0))`, [organizationId, clipHash]);
      const same = await client.query(
        `select 1 from pilot.behaviour_observations_drafts
          where organization_id = $1 and clip_sha256 = $2 and rule = $3 and withdrawn_at is null
          limit 1`,
        [organizationId, clipHash, REAR_GLOVE_CHIN_RULE],
      );
      if (same.rows.length > 0) throw new ConflictError('This clip already has a draft, and another would show the same readings.');
      // Held for share until the draft commits: a retire of this name waits, then sees the draft (retireBehaviourKey).
      const names = await client.query<{ status: string }>(
        'select status from pilot.behaviour_keys where organization_id = $1 and behaviour_key = $2 for share', [organizationId, behaviourKey],
      );
      if (names.rows[0]?.status !== 'active') throw new ValidationError('That behaviour name is not on the active list.');
      const filmedOn = gymDayIso(clip.recorded_at)!;
      const { taskContextKey } = await reportPlaceFor(client, { organizationId, athleteId, session: { date: filmedOn }, context: input.context });
      // The same punches must not count twice, live and on film: a report of a moment that day, or filed under that day
      // whenever it was written. One filed after this draft is not caught (design 5.4).
      const live = await client.query(
        `select 1 from pilot.behaviour_observations
          where organization_id = $1 and athlete_id = $2 and behaviour_key = $3 and draft_id is null
            and (to_char(observed_at at time zone $4, 'YYYY-MM-DD') = $5 or session_key = 'day:' || $5)
          limit 1`,
        [organizationId, athleteId, behaviourKey, GYM_TIME_ZONE, filmedOn],
      );
      if (live.rows.length > 0) throw new ConflictError('This athlete already has a report on that behaviour from the day this was filmed.');
      const inserted = await client.query<{ draft_id: string }>(
        `insert into pilot.behaviour_observations_drafts
           (organization_id, athlete_id, behaviour_key, video_session_id, clip_sha256, rule, model_name, model_sha256, model_precision,
            model_runtime, crop_from, altered, ontology_version, run_file_sha256, chances_from, synthetic, filmed_on, task_context_key,
            task_constraint, created_by_account_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'generator', true, $15, $16, $17, $18)
         returning draft_id`,
        [
          organizationId, athleteId, behaviourKey, videoSessionId, clipHash, REAR_GLOVE_CHIN_RULE, name, modelHash, precision,
          runtime, run.cropFrom, run.altered || [], run.ontologyVersion, sha256(input.runFile), filmedOn, taskContextKey,
          input.taskConstraint, actor.accountId,
        ],
      );
      const draftId = inserted.rows[0].draft_id;
      await client.query(
        `insert into pilot.behaviour_observations_draft_chances (organization_id, draft_id, chance, start_ms, middle_ms, end_ms, reading)
         select $1, $2, * from unnest($3::int[], $4::int[], $5::int[], $6::int[], $7::text[])`,
        [
          organizationId, draftId, run.chances.map((_, index) => index + 1), run.chances.map((chance) => chance.startMs),
          run.chances.map((chance) => chance.middleMs), run.chances.map((chance) => chance.endMs),
          run.chances.map((chance) => readRearGloveChin(run.ontologyVersion, chance)),
        ],
      );
      await auditDraft(client, actor, draftId, 'create', {});
      return { draftId, chances: run.chances.length };
    });
  } catch (error) {
    throw refusalFrom(error);
  }
}

function assertDraftId(draftId: string): void {
  if (!/^[0-9a-f-]{36}$/.test(draftId)) throw new ValidationError('draft is invalid.');
}

/** Withdraws a wrong draft, which frees its clip for another: only while nobody has tapped it, which the table's guard checks. */
export async function withdrawBehaviourDraft(input: { actor: ActorIdentity; draftId: string }): Promise<void> {
  const { actor, draftId } = input;
  await assertDraftAdmin(actor);
  // Lock 1 on its own, as for a tap, a read and a close (App Overwatch 8145331266).
  if (!isStagingRuntime(process.env)) throw new ForbiddenError(NOT_OPEN);
  assertDraftId(draftId);
  try {
    await withTransaction(async (client) => {
      // The guard refuses any other level: a tap this waited for must be seen.
      await client.query('set transaction isolation level read committed');
      const found = await client.query<{ closed: boolean; withdrawn: boolean }>(
        `select closed_at is not null as closed, withdrawn_at is not null as withdrawn from pilot.behaviour_observations_drafts
          where organization_id = $1 and draft_id::text = $2
          for update`,
        [actor.organizationId, draftId],
      );
      const draft = found.rows[0];
      if (!draft) throw new ValidationError('That draft is not in this gym.');
      if (draft.withdrawn) throw new ConflictError('That draft was already withdrawn.');
      if (draft.closed) throw new ConflictError('That draft is closed, so it cannot be withdrawn.');
      await client.query(
        'update pilot.behaviour_observations_drafts set withdrawn_at = now() where organization_id = $1 and draft_id::text = $2',
        [actor.organizationId, draftId],
      );
      await auditDraft(client, actor, draftId, 'update', { withdrawn: true });
    });
  } catch (error) {
    throw refusalFrom(error);
  }
}

/** Who, and which draft. No video id: the audit log outlives the purge, where one would name the person again. */
async function auditDraft(client: PoolClient, actor: ActorIdentity, draftId: string, act: 'create' | 'update', details: { withdrawn?: true; closed?: true; stopped?: boolean }): Promise<void> {
  await writePilotAuditEvent({
    event_type: act, actor_account_id: actor.accountId, actor_role: actor.role, organization_id: actor.organizationId,
    entity_type: 'behaviour_draft', entity_id: draftId, details,
  }, client);
}

interface DraftRow {
  draft_id: string; athlete_id: string; behaviour_key: string; video_session_id: string | null; filmed_on: string;
  task_context_key: string; task_constraint: string; held: boolean; maker_gone: boolean; closed: boolean; stopped: boolean; withdrawn: boolean;
}
// $1 gym, $2 the reader's account. A purged athlete's draft is nobody's to use. Whoever made any draft of the clip, a withdrawn
// one included, held its run file (DC-7): `held` is the reader, `maker_gone` one whose account has been removed.
const MADE = 'select 1 from pilot.behaviour_observations_drafts m where m.organization_id = d.organization_id and (m.draft_id = d.draft_id or m.clip_sha256 = d.clip_sha256)';
const DRAFTS = `select d.draft_id::text as draft_id, d.athlete_id, d.behaviour_key, d.video_session_id, to_char(d.filmed_on, 'YYYY-MM-DD') as filmed_on,
       d.task_context_key, d.task_constraint, exists (${MADE} and m.created_by_account_id = $2) as held,
       exists (${MADE} and m.created_by_account_id is null) as maker_gone,
       d.closed_at is not null as closed, d.stopped_at is not null as stopped, d.withdrawn_at is not null as withdrawn
  from pilot.behaviour_observations_drafts d
 where d.organization_id = $1 and d.deidentified_at is null`;

async function draftIn(actor: ActorIdentity, draftId: string, client?: PoolClient, lock = ''): Promise<DraftRow> {
  const sql = `${DRAFTS} and d.draft_id::text = $3${lock}`;
  const params = [actor.organizationId, actor.accountId, draftId];
  const [draft] = client ? (await client.query<DraftRow>(sql, params)).rows : await query<DraftRow>(sql, params);
  if (!draft) throw new ValidationError('That draft is not in this gym.');
  return draft;
}

const checkClip = (organizationId: string, draft: DraftRow, client?: PoolClient) =>
  filmStudyClip(organizationId, draft.video_session_id ?? '', draft.athlete_id, client);

const CONSENT_LOST = new Set(['GUARDIAN_CONSENT_WITHDRAWN', 'GUARDIAN_CONSENT_EXCLUDES_VIDEO', 'ADULT_OWN_CONSENT_WITHDRAWN', 'ADULT_OWN_CONSENT_EXCLUDES_VIDEO']);

/**
 * Whether a failed check stops the draft for good (GO 8134910539, Q1 A): the video is gone or no longer this athlete's Film
 * Study video, or this athlete's own consent is withdrawn or narrowed to photos. That is asked on its own, whatever else
 * failed first. Anything else can be put right and leaves the draft open: a tagged athlete's consent too, since a tag comes off.
 */
async function isLost(organizationId: string, draft: DraftRow, failure: PilotError, client?: PoolClient): Promise<boolean> {
  if (failure.code === CLIP_LOST) return true;
  try {
    await assertConsentCoversVideo(organizationId, draft.athlete_id, client);
    return false;
  } catch (error) {
    if (!(error instanceof PilotError)) throw error;
    return CONSENT_LOST.has(error.code ?? '');
  }
}

/**
 * Closes an open draft, which lets its taps count. `ask` is a coach pressing Close: it always closes, marked stopped too when
 * any check fails, and is asked about first when no two coaches have read one chance. Without it, only a draft that must stop
 * is closed: stopping closes it in the same transaction, so none is left stopped with its taps hidden.
 */
async function endDraft(actor: ActorIdentity, draftId: string, ask?: { evenIfOneReader: boolean }): Promise<{ closed: boolean; stopped: boolean }> {
  const { organizationId } = actor;
  return withTransaction(async (client) => {
    // READ COMMITTED, set and not assumed: what a lock waited for must be seen.
    await client.query('set transaction isolation level read committed');
    const before = await draftIn(actor, draftId, client);
    const failure: unknown = before.closed || before.withdrawn ? null : await checkClip(organizationId, before, client).then(() => null, (error) => error);
    // A fault, or a tag added this moment, says nothing about the draft.
    if (failure && (!(failure instanceof PilotError) || failure.code === CLIP_MOVED)) throw failure;
    const lost = failure instanceof PilotError && await isLost(organizationId, before, failure, client);
    // A tap in flight holds the draft for share: this waits for it, and then counts it.
    const draft = await draftIn(actor, draftId, client, ' for update of d');
    if (draft.withdrawn) throw new ConflictError('That draft was withdrawn.');
    if (draft.closed || (!ask && !lost)) return { closed: draft.closed, stopped: draft.stopped };
    if (ask && !lost && !ask.evenIfOneReader) {
      const pairs = await client.query(
        `select 1 from pilot.behaviour_observations where organization_id = $1 and draft_id = $2
          group by draft_chance having count(distinct observer_account_id) >= 2 limit 1`, [organizationId, draftId],
      );
      if (pairs.rows.length === 0) {
        throw new ConflictError('No chance in this draft has been read by two coaches. Once it is closed, none can be. Close it anyway?', 'POSE_DRAFT_ONE_READER');
      }
    }
    const set = (column: 'stopped_at' | 'closed_at') => client.query(
      `update pilot.behaviour_observations_drafts set ${column} = now() where organization_id = $1 and draft_id = $2`, [organizationId, draftId],
    );
    if (failure) await set('stopped_at');
    await set('closed_at');
    await auditDraft(client, actor, draftId, 'update', { closed: true, stopped: failure !== null });
    return { closed: true, stopped: failure !== null };
  });
}

/** Before staff are shown an open draft: one that must stop is closed first. `clear` is whether its clip passes every check now. */
async function stopIfLost(actor: ActorIdentity, draft: DraftRow): Promise<DraftRow & { clear: boolean }> {
  if (draft.closed || draft.withdrawn) return { ...draft, clear: false };
  try {
    await checkClip(actor.organizationId, draft);
    return { ...draft, clear: true };
  } catch (error) {
    if (!(error instanceof PilotError)) throw error;
    if (!(await isLost(actor.organizationId, draft, error))) return { ...draft, clear: false };
  }
  // Withdrawn, or tagged, at this moment: what it is now is answered below.
  await endDraft(actor, draft.draft_id).catch((error) => { if (!(error instanceof PilotError)) throw error; });
  return { ...await draftIn(actor, draft.draft_id), clear: false };
}

/** The writer's required check (DraftTapCheck): run first in the tap's own transaction, it takes the links and the video. */
const tapCheck = (actor: ActorIdentity, onClipFailure: () => void): DraftTapCheck => async (client, { organizationId, draftId }) => {
  const draft = await draftIn(actor, draftId, client);
  await readOnClient(client, () => assertActorCanAccessAthlete(actor, draft.athlete_id));
  // Neither comes undone, and the writer says which.
  if (draft.closed || draft.withdrawn) return;
  await checkClip(organizationId, draft, client).catch((error) => {
    if (error instanceof PilotError) onClipFailure();
    throw error;
  });
  if (draft.held) throw new ForbiddenError('You made a draft of this clip, so you cannot tap it: your reading would not be blind.');
  // An account's id is its login email by default, so a removed maker can come back under the same one. With no maker on
  // file, nobody can be shown not to be them.
  if (draft.maker_gone) throw new ConflictError('Whoever made a draft of this clip is no longer on file, so it takes no more taps. It can still be closed.');
};

/** A coach's own reading of one chance: shown or not shown. A tap that finds the draft must stop closes it, and is refused. */
export async function tapBehaviourDraft(input: { actor: ActorIdentity; draftId: string; chance: number; polarity: string }): Promise<{ chance: number; polarity: string }> {
  const { actor, draftId, chance, polarity } = input;
  await assertDraftStaff(actor);
  assertDraftId(draftId);
  let clipFailed = false;
  try {
    const tap = await recordBehaviourObservation({
      organizationId: actor.organizationId, observerAccountId: actor.accountId, authorRole: actor.role, polarity,
      draftChance: { draftId, chance, check: tapCheck(actor, () => { clipFailed = true; }) },
    });
    return { chance, polarity: tap.polarity };
  } catch (error) {
    if (!clipFailed || !(await endDraft(actor, draftId)).stopped) throw error;
    throw new ConflictError('This video may no longer be used, so its draft is now closed. Taps already made are kept.', 'POSE_DRAFT_STOPPED');
  }
}

/** Closes a draft, so its taps count. Works for an athlete no longer on the roster, whose draft would else hold its name. */
export async function closeBehaviourDraft(input: { actor: ActorIdentity; draftId: string; evenIfOneReader: boolean }): Promise<{ closed: boolean; stopped: boolean }> {
  await assertDraftStaff(input.actor);
  assertDraftId(input.draftId);
  return endDraft(input.actor, input.draftId, { evenIfOneReader: input.evenIfOneReader });
}

export interface BehaviourDraftSummary {
  draftId: string;
  /** Null in the list for an athlete no longer on the roster, whose open draft is there only to be closed. */
  athleteId: string | null;
  behaviourKey: string; filmedOn: string;
  state: 'open' | 'closed' | 'stopped' | 'withdrawn';
  /** False for whoever made a draft of the clip, and for everyone once such a maker is off file. */
  mayTap: boolean;
  /** `mayTap`, and the clip and its consent pass every check now: false while a block that can be put right stands. */
  canTapNow: boolean;
}
const mayTap = (draft: DraftRow) => !draft.closed && !draft.withdrawn && !draft.held && !draft.maker_gone;
const summaryOf = (draft: DraftRow & { clear: boolean }): BehaviourDraftSummary => ({
  draftId: draft.draft_id, athleteId: draft.athlete_id, behaviourKey: draft.behaviour_key, filmedOn: draft.filmed_on,
  state: draft.withdrawn ? 'withdrawn' : draft.stopped ? 'stopped' : draft.closed ? 'closed' : 'open',
  mayTap: mayTap(draft), canTapNow: mayTap(draft) && draft.clear,
});

/**
 * The gym's drafts of athletes the caller may reach, newest first; withdrawn ones left out. An open one of an athlete no longer
 * on the roster is listed without the athlete: it still holds its behaviour name until somebody closes it.
 */
export async function listBehaviourDrafts(actor: ActorIdentity): Promise<BehaviourDraftSummary[]> {
  await assertDraftStaff(actor);
  const drafts = await query<DraftRow>(`${DRAFTS} and d.withdrawn_at is null order by d.created_at desc, d.draft_id`, [actor.organizationId, actor.accountId]);
  const reachable = await accessibleAthleteIds(actor, [...new Set(drafts.map((draft) => draft.athlete_id))]);
  const listed: BehaviourDraftSummary[] = [];
  for (const each of drafts) {
    // One withdrawn or purged since the list was read is left out, and never fails the rest.
    const draft = await stopIfLost(actor, each).catch((error) => { if (error instanceof PilotError) return null; throw error; });
    if (!draft || draft.withdrawn) continue;
    if (reachable.has(draft.athlete_id)) listed.push(summaryOf(draft));
    else if (!draft.closed) listed.push({ ...summaryOf(draft), athleteId: null, mayTap: false, canTapNow: false });
  }
  return listed;
}

export interface BehaviourDraftView extends BehaviourDraftSummary {
  videoSessionId: string | null; taskContextKey: string; taskConstraint: string;
  chances: {
    chance: number; startMs: number; middleMs: number; endMs: number;
    /** The caller's own latest tap. */
    mine: string | null;
    /** The coaches' latest taps, counted; one made under a since removed account stays. Null until the draft is closed. */
    taps: { shown: number; notShown: number } | null;
    /** The model's. Null until the draft is closed, and always on one that stopped. */
    reading: string | null;
  }[];
}

/** One draft, for a coach to read. While it is open, the others' taps and the model's readings are not even asked for. */
export async function readBehaviourDraft(input: { actor: ActorIdentity; draftId: string }): Promise<BehaviourDraftView> {
  const { actor, draftId } = input;
  await assertDraftStaff(actor);
  assertDraftId(draftId);
  const found = await draftIn(actor, draftId);
  await assertActorCanAccessAthlete(actor, found.athlete_id);
  const draft = await stopIfLost(actor, found);
  const rows = await query<{ chance: number; start_ms: number; middle_ms: number; end_ms: number; mine: string | null; shown: number | null; not_shown: number | null; reading: string | null }>(
    `select c.chance, c.start_ms, c.middle_ms, c.end_ms,
            max(o.polarity) filter (where o.observer_account_id = $3) as mine,
            ${draft.closed ? "count(*) filter (where o.polarity = 'occurrence')::int" : 'null'} as shown,
            ${draft.closed ? "count(*) filter (where o.polarity = 'counterexample')::int" : 'null'} as not_shown,
            ${draft.closed && !draft.stopped ? 'c.reading' : 'null'} as reading
       from pilot.behaviour_observations_draft_chances c
       left join pilot.behaviour_observations o on o.organization_id = c.organization_id and o.draft_id = c.draft_id and o.draft_chance = c.chance
         and not exists (select 1 from pilot.behaviour_observations s where s.organization_id = o.organization_id and s.supersedes_observation_id = o.observation_id)
      where c.organization_id = $1 and c.draft_id = $2
      group by c.organization_id, c.draft_id, c.chance
      order by c.chance`,
    [actor.organizationId, draftId, actor.accountId],
  );
  return {
    ...summaryOf(draft), videoSessionId: draft.video_session_id, taskContextKey: draft.task_context_key, taskConstraint: draft.task_constraint,
    chances: rows.map((row) => ({
      chance: row.chance, startMs: row.start_ms, middleMs: row.middle_ms, endMs: row.end_ms, mine: row.mine,
      taps: row.shown === null || row.not_shown === null ? null : { shown: row.shown, notShown: row.not_shown }, reading: row.reading,
    })),
  };
}
