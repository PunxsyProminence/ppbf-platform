import type { ActorIdentity } from './access';
import { query } from './db';
import { getJobStatusForActor, type JobType } from './shadowJobQueue';

// Its own file, not shadowJobQueue.ts: that file is fingerprinted as the code that builds job
// context (shadowContextContract), and this lookup builds none.

export interface ActiveJobLookup {
  jobType: JobType;
  /** Compared with input_payload->>'videoSessionId'. */
  videoSessionId: string;
  subjectId: string | null;
}

/**
 * 34C-F3: a job already waiting or running for the SAME request (same gym, same job type, same
 * video, same athlete), if the actor may open it. Each candidate goes through getJobStatusForActor,
 * the check the status route uses, so a job the actor may not open is never named: the caller starts
 * a new request as it always did. Two requests in the same instant can still both start; there is no
 * lock here and no database change.
 */
export async function findActiveJobForRequest(
  actor: ActorIdentity,
  lookup: ActiveJobLookup,
): Promise<{ jobId: string; status: 'pending' | 'running' } | null> {
  const rows = await query<{ job_id: string }>(
    `SELECT job_id
     FROM pilot.shadow_jobs
     WHERE organization_id = $1
       AND job_type = $2
       AND status IN ('pending', 'running')
       AND expires_at > NOW()
       AND input_payload ->> 'videoSessionId' = $3
       AND subject_id IS NOT DISTINCT FROM $4
     ORDER BY created_at ASC
     LIMIT 20`,
    [actor.organizationId, lookup.jobType, lookup.videoSessionId, lookup.subjectId],
  );
  for (const row of rows) {
    const status = await getJobStatusForActor(row.job_id, actor);
    if (status && (status.status === 'pending' || status.status === 'running')) {
      return { jobId: status.jobId, status: status.status };
    }
  }
  return null;
}
