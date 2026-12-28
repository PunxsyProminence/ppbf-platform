import { query } from './db';

// ALGO-POSE-SLICE-4 (issue #3005, PLAN 8143043928, GO 8143179056; docs/current/SHADOW_POSE_LINK_DESIGN.md 5.5): a coach reads a
// pose draft blind, so every Film Study read that shows a note's text holds it back while a draft on that video is open. Held
// for everyone, whoever made the draft. Apart from behaviourDrafts.ts, so that a reader of notes does not import its writer.

/** The gym's videos with a draft neither closed nor withdrawn. None where the draft tables are not yet applied. */
export async function openDraftVideoIds(organizationId: string): Promise<string[]> {
  const [table] = await query<{ present: boolean }>(`select to_regclass('pilot.behaviour_observations_drafts') is not null as present`);
  if (!table?.present) return [];
  const rows = await query<{ video_session_id: string }>(
    `select distinct video_session_id from pilot.behaviour_observations_drafts
      where organization_id = $1 and closed_at is null and withdrawn_at is null and video_session_id is not null`,
    [organizationId],
  );
  return rows.map((row) => row.video_session_id);
}

/**
 * SHADOW jobs as a route may send them: a finished Film Study job's output carries the note's text (shadowJobProcessor.ts
 * executeFilmStudyJob), so it is null while its video is held. While any video is held, an output that names no video is too.
 */
export async function withoutHeldFilmStudyOutput<T extends { sessionType: string; output?: Record<string, unknown> | null }>(
  organizationId: string, jobs: T[],
): Promise<T[]> {
  const isNote = (job: T) => job.sessionType === 'film_study' && Boolean(job.output);
  const held = jobs.some(isNote) ? await openDraftVideoIds(organizationId) : [];
  if (held.length === 0) return jobs;
  return jobs.map((job) => {
    const video = job.output?.videoSessionId;
    return isNote(job) && (typeof video !== 'string' || held.includes(video)) ? { ...job, output: null } : job;
  });
}
