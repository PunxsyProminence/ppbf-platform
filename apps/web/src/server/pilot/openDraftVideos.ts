import { query } from './db';

// ALGO-POSE-SLICE-4 (issue #3005, GO 8143179056, fix order 8147689981; docs/current/SHADOW_POSE_LINK_DESIGN.md 5.5): a coach
// reads a pose draft blind, so every Film Study read that shows a note's text holds it back while a draft on that video is
// open. Held for everyone, whoever made the draft. Apart from behaviourDrafts.ts, so that a reader of notes does not import
// its writer.
//
// IN THE STATEMENT THAT READS THE NOTE, never in one before it: a note can be written while a draft is open, and a list of
// held videos read earlier would let that new note through.

const OPEN_DRAFT = 'from pilot.behaviour_observations_drafts d where d.closed_at is null and d.withdrawn_at is null and d.organization_id =';

/**
 * SQL for "a draft on this video is neither closed nor withdrawn", to put inside the statement that reads the note. Both are
 * SQL, the video's column named with its table. `false` where the draft tables are not yet applied: nothing is held.
 */
export async function openDraftSql(): Promise<(organizationId: string, videoSessionId: string) => string> {
  const [table] = await query<{ present: boolean }>(`select to_regclass('pilot.behaviour_observations_drafts') is not null as present`);
  if (!table?.present) return () => 'false';
  return (organizationId, videoSessionId) => `exists (select 1 ${OPEN_DRAFT} ${organizationId} and d.video_session_id = ${videoSessionId})`;
}

/**
 * SHADOW jobs as a route may send them: a finished Film Study job's output carries the note's text (shadowJobProcessor.ts
 * executeFilmStudyJob), so it is null while its video is held. The output sent is the one read here, with the draft's state,
 * and not the one the job came with. While any video is held, an output that names no video is too.
 */
export async function withoutHeldFilmStudyOutput<T extends { jobId: string; sessionType: string; output?: Record<string, unknown> | null }>(
  organizationId: string, jobs: T[],
): Promise<T[]> {
  const isNote = (job: T) => job.sessionType === 'film_study' && Boolean(job.output);
  const notes = jobs.filter(isNote);
  if (notes.length === 0) return jobs;
  const open = await openDraftSql();
  const video = `case when jsonb_typeof(j.output_payload -> 'videoSessionId') = 'string' then j.output_payload ->> 'videoSessionId' else d.video_session_id end`;
  const rows = await query<{ job_id: string; output: Record<string, unknown> | null; held: boolean }>(
    `select j.job_id::text as job_id, j.output_payload as output, ${open('$1', video)} as held
       from pilot.shadow_jobs j where j.organization_id = $1 and j.job_id = any($2::uuid[])`,
    [organizationId, notes.map((job) => job.jobId)],
  );
  const read = new Map(rows.map((row) => [row.job_id, row.held ? null : row.output]));
  return jobs.map((job) => (isNote(job) ? { ...job, output: read.get(job.jobId) ?? null } : job));
}
