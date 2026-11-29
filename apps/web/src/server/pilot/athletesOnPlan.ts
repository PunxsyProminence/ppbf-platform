import { type ActorIdentity, accessibleAthleteIds } from './access';
import { hasBlockWriteMembership } from './athleteDevelopmentBlocks';
import { query } from './db';
import { ForbiddenError } from './errors';

// "Athletes on this plan" (lane W6-TRK, TRK-7b): the athletes this coach may reach
// who have been started on one training plan (on any version of it: a start made
// before the plan was re-imported still counts), for the list on Class plans. Read
// only.
//
// FACTS ONLY (Jason, 2026-11-28, "A: Facts only (Recommended)"). Each entry is the
// athlete's id and name and the latest day a session of any of their starts of
// this plan was marked. It carries no count, no percent and no judgement, and it
// does not rank or sort anyone by how far along they are: the order is by name.
//
// WHO. Block authors only (the membership floor the marks and the plan read use),
// and only athletes the actor can reach (accessibleAthleteIds, the batched form of
// assertActorCanAccessAthlete). A soft-deleted athlete is not listed. A plan
// nobody was started on is an empty list, not an error. Name and id only: the
// same two fields the roster picker passes, and nothing from the athlete record.

export interface AthleteOnPlan {
  athlete_id: string;
  full_name: string;
  /** The latest day any session of this athlete's starts of the plan was marked, or null when none was. */
  last_marked_on: string | null;
}

export async function listAthletesOnPlan(actor: ActorIdentity, trackId: string): Promise<AthleteOnPlan[]> {
  if (!(await hasBlockWriteMembership(actor.accountId, actor.organizationId))) {
    throw new ForbiddenError(
      'This account may not author development blocks in this organization.',
      'DEVELOPMENT_BLOCK_CREATOR_NOT_PERMITTED',
    );
  }
  const rows = await query<AthleteOnPlan>(
    `select a.athlete_id, a.full_name, max(p.marked_on)::text as last_marked_on
       from pilot.athlete_development_blocks d
       join pilot.track_blocks b
         on b.organization_id = d.organization_id and b.track_block_id = d.source_track_block_id
       join pilot.training_tracks t
         on t.organization_id = b.organization_id and t.track_id = b.track_id
       join pilot.athletes a
         on a.organization_id = d.organization_id and a.athlete_id = d.athlete_id and a.deleted_at is null
       left join pilot.athlete_track_session_progress p
         on p.organization_id = d.organization_id and p.block_id = d.block_id
      where d.organization_id = $1
        and t.lineage_id = (select lineage_id from pilot.training_tracks where organization_id = $1 and track_id = $2)
      group by a.athlete_id, a.full_name
      order by a.full_name, a.athlete_id`,
    [actor.organizationId, trackId],
  );
  const reachable = await accessibleAthleteIds(actor, rows.map((row) => row.athlete_id));
  return rows.filter((row) => reachable.has(row.athlete_id));
}
