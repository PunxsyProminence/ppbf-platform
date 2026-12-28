import { createHash } from 'node:crypto';

import type { PoolClient } from 'pg';

import { GYM_TIME_ZONE, gymDayIso } from '../../lib/gymTime';
import { assertAthleteBelongsToOrganization, type ActorIdentity } from './access';
import { writePilotAuditEvent } from './audit';
import { BEHAVIOUR_KEY_PATTERN, MAX_FUTURE_SKEW_MS, reportPlaceFor, TASK_CONSTRAINTS, type ContextRef } from './behaviourObservations';
import { downloadPilotVideoFile } from './blob';
import { query, withTransaction } from './db';
import { isStagingRuntime } from './devSignIn';
import { ConflictError, ForbiddenError, ServiceUnavailableError, ValidationError } from './errors';
import { assertFilmStudyConsent } from './filmStudyConsent';
import { REGISTERED_CLIPS, REGISTERED_MODELS } from './poseDrafts/registered';
import { readRearGloveChin, REAR_GLOVE_CHIN_RULE } from './poseDrafts/rules';
import { readRunFile } from './poseDrafts/runFile';

// ALGO-POSE-SLICE-3B-1 (issue #3005, PLAN 8134691118, GO 8134910539; docs/current/SHADOW_POSE_LINK_DESIGN.md 5.4): making
// and withdrawing a POSE DRAFT, the pose model's reading of each chance in one clip. A draft counts for nothing: only a
// coach's own tap on a chance is a report (behaviourObservations.ts recordDraftTap), and the maker cannot tap.
//
// SYNTHETIC CLIPS ONLY, BEHIND FOUR LOCKS, each checked here: (1) the staging runtime; (2) the test gym and its invented
// athletes, named by a server setting that is empty by default; (3) a registered clip, by the hash the server works out
// from the stored video; (4) a run file that says synthetic, with the generator's times (poseDrafts/runFile.ts). None
// opens the others.
//
// LOCK ORDER. Making: the consent-set lock and guardian links (assertFilmStudyConsent), the video's row, the behaviour
// name's row, then the insert. The video release takes links, then the video (videoPlaybackConsent.ts), and the purge
// links, videos, then drafts. Withdrawing takes the draft's row alone.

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
      throw new ValidationError('That is not a Film Study video of this athlete.');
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
  if (await liveTags() !== tags) throw new ConflictError('Someone has just changed who is in that video. Try again.');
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
  if (!isStagingRuntime(process.env) || !isTestAthlete(organizationId, athleteId)) throw new ForbiddenError('Pose drafts are not open here.');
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
  const file = await downloadPilotVideoFile(seen.blob_path).catch(() => {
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

/** Withdraws a wrong draft, which frees its clip for another: only while nobody has tapped it, which the table's guard checks. */
export async function withdrawBehaviourDraft(input: { actor: ActorIdentity; draftId: string }): Promise<void> {
  const { actor, draftId } = input;
  await assertDraftAdmin(actor);
  if (!/^[0-9a-f-]{36}$/.test(draftId)) throw new ValidationError('draft is invalid.');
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
async function auditDraft(client: PoolClient, actor: ActorIdentity, draftId: string, act: 'create' | 'update', details: { withdrawn?: true }): Promise<void> {
  await writePilotAuditEvent({
    event_type: act, actor_account_id: actor.accountId, actor_role: actor.role, organization_id: actor.organizationId,
    entity_type: 'behaviour_draft', entity_id: draftId, details,
  }, client);
}
