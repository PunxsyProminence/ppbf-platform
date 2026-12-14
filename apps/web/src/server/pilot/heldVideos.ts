/**
 * HELD FILM, READ BY THE SERVER (VIDREVIEW-1 PR a).
 *
 * The review screen used to read the newest 50 videos of every kind and keep
 * the held ones, so a held clip older than that was never shown and never
 * reviewed. It now asks for one of two views, filtered here, the way the
 * refused-team view already is (refusedTeamClips.ts, which does not change).
 *
 * HELD IS `status = 'quarantined'`, AND NOTHING ELSE (Overwatch on #2784,
 * change 1). A coach's release sets status 'ready' and leaves scan_state as it
 * was (video/[videoId]/release), so a released clip can still read
 * 'needs_human_review'. Nobody can decide it -- authorizeVideoScanReview
 * answers "nothing to review" -- so it is in neither view.
 *
 * BLOCKED BY A PERSON: an administrator's Block that still stands. Block keeps
 * the clip quarantined, sets scan_state 'blocked' and records
 * scan_detail.human_review (videoSessions.ts reviewVideoSessionScan).
 *
 * WAITING FOR A DECISION: held and not blocked by a person. Written with
 * `is not true`, so a clip with no human_review at all -- where the decision
 * reads NULL -- counts as not blocked and is waiting (change 2). Every held
 * clip is in exactly one of the two views.
 *
 * The deleted-athlete rule of the old read stays (athleteNotDeletedSql).
 * Team clips, with no athlete, are kept.
 */
import { query } from './db';
import { athleteNotDeletedSql } from './deletedAthletes';

const ROW = 'pilot.video_sessions';

const BLOCKED_BY_PERSON_TERM = `(${ROW}.scan_state = 'blocked'
  and ${ROW}.scan_detail -> 'human_review' ->> 'decision' = 'block')`;

export const BLOCKED_BY_PERSON_SQL = `${ROW}.status = 'quarantined' and ${BLOCKED_BY_PERSON_TERM}`;

export const WAITING_FOR_DECISION_SQL = `${ROW}.status = 'quarantined' and ${BLOCKED_BY_PERSON_TERM} is not true`;

export type HeldVideoView = 'waiting' | 'blocked_by_person';

export const HELD_VIDEO_LIST_MAX = 100;

export interface HeldVideoRow {
  video_session_id: string;
  title: string;
  notes: string;
  file_name: string;
  file_size_bytes: number;
  mime_type: string;
  status: string;
  scan_state: string;
  athlete_id: string | null;
  /** The athlete's name, or null for a team clip or a name not on file. */
  athlete_name: string | null;
  uploaded_by_account_id: string;
  created_at: string;
  /** Blocked view only: who decided (for the name read; never sent), when, and their note. */
  human_review_by?: string | null;
  human_review_at?: string | null;
  human_review_notes?: string | null;
}

/**
 * One view, cut at `limit`, with whether there were more. Waiting is oldest
 * first, so the clip that has waited longest is never the one cut; blocked is
 * newest decision first. The id is the second key in both.
 */
export async function listHeldVideos(
  organizationId: string,
  view: HeldVideoView,
  limit: number,
): Promise<{ rows: HeldVideoRow[]; hasMore: boolean }> {
  const blocked = view === 'blocked_by_person';
  const rows = await query<HeldVideoRow>(
    `select ${ROW}.video_session_id, ${ROW}.title, ${ROW}.notes, ${ROW}.file_name, ${ROW}.file_size_bytes,
            ${ROW}.mime_type, ${ROW}.status, ${ROW}.scan_state, ${ROW}.athlete_id,
            nullif(btrim(named_athlete.full_name), '') as athlete_name,
            ${ROW}.uploaded_by_account_id, ${ROW}.created_at
            ${blocked
              ? `, ${ROW}.scan_detail -> 'human_review' ->> 'reviewed_by_account_id' as human_review_by,
                 ${ROW}.scan_detail -> 'human_review' ->> 'reviewed_at' as human_review_at,
                 ${ROW}.scan_detail -> 'human_review' ->> 'notes' as human_review_notes`
              : ''}
     from ${ROW}
     left join pilot.athletes named_athlete
       on named_athlete.organization_id = ${ROW}.organization_id
      and named_athlete.athlete_id = ${ROW}.athlete_id
      and named_athlete.deleted_at is null
     where ${ROW}.organization_id = $1
       and ${blocked ? BLOCKED_BY_PERSON_SQL : WAITING_FOR_DECISION_SQL}
       and ${athleteNotDeletedSql(ROW)}
     order by ${blocked
       ? `(${ROW}.scan_detail -> 'human_review' ->> 'reviewed_at')::timestamptz desc nulls last, ${ROW}.video_session_id desc`
       : `${ROW}.created_at asc, ${ROW}.video_session_id asc`}
     limit $2`,
    [organizationId, limit + 1],
  );
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}
