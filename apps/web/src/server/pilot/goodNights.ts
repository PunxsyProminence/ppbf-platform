import { GYM_TIME_ZONE, gymDayIso } from '@/src/lib/gymTime';
import { wearPhase } from '@/src/shared/gymWear';

import { JUMP_PROTOCOL_IDS, SHUTTLE_PROTOCOL_ID, TIMED_PROTOCOL_IDS } from './assessmentResults';
import { query } from './db';
import { athleteNotDeletedSql } from './deletedAthletes';
import { listPhases } from './programPhases';

/**
 * THE NIGHTS THAT LEAVE A STRIP OF TAPE (components/look/NightTape.tsx): a day at the gym when somebody beat their own best,
 * or a coach marked a milestone. Jason, 2026-12-26: some marks come from real nights in the gym as well as hours.
 *
 * DAYS AND NOTHING ELSE. Not who, not what, not how many on one day: two bests on one night are one strip. Each athlete is
 * measured against their own earlier days alone, never against anybody else. Counted at each read, and never stored.
 *
 * ONLY WHERE IT IS SURELY THE SAME THING:
 *  - a test of the gym's own (jumps, the shuttle run, the timed runs), of one version, by one method, on one side;
 *  - an attempt at one assigned drill, counted one way. What is logged on the open floor or in a session does not say which
 *    exercise it was, so a best there could be another exercise's.
 * Better than on every EARLIER DAY: a second try on the same night is not a best beaten, and a first result beats nothing.
 * A partly done or disputed attempt is not a result, as in src/lib/beyondBest.ts (the view gives a disputed one no value).
 * A milestone is a coach's own mark, which nobody can take back; one an athlete marked themselves leaves none. Sparring
 * and film are not read, nor is height, a skill rating or anything about health.
 *
 * THE SAME FOR EVERY SPORT. What a good night looks like is the sport's own (Jason, 2027-01-02), and that is NightTape's.
 */
const SQL = `
  with results as (
    select a.athlete_id,
           concat_ws('/', 'test', a.protocol_id, a.protocol_version, a.result->>'unit', a.result->>'method', a.result->>'side') as thing,
           a.administered_on as day,
           case when a.protocol_id = $4 then (a.result->>'level')::numeric * 100 + (a.result->>'shuttle')::numeric
                when a.protocol_id = any($5::text[]) then -(a.result->>'value')::numeric
                else (a.result->>'value')::numeric end as score
      from pilot.assessments a
     where a.organization_id = $1 and ($2::text is null or a.athlete_id = $2)
       and a.protocol_id = any($3::text[] || $4::text || $5::text[])
       and jsonb_typeof(a.result -> case when a.protocol_id = $4 then 'level' else 'value' end) = 'number'
       and ${athleteNotDeletedSql('a')}
    union all
    select v.athlete_id,
           concat_ws('/', 'drill', v.context_id, v.metric_kind, v.direction),
           (v.attempted_at at time zone $8)::date,
           case v.direction when 'at_most' then -v.effective_achieved_value else v.effective_achieved_value end
      from pilot.v_training_attempts_effective v
      left join pilot.training_attempt_partials p on p.organization_id = v.organization_id and p.attempt_id = v.attempt_id
     where v.organization_id = $1 and ($2::text is null or v.athlete_id = $2)
       and v.context_type = 'drill_assignment' and v.context_id is not null
       and v.effective_achieved_value is not null
       and (v.review_state = 'corrected' or (p.held is null and p.did_not_hold is null))
       and ${athleteNotDeletedSql('v')}
  ), against as (
    select day, score,
           max(score) over (partition by athlete_id, thing order by day
                            range between unbounded preceding and interval '1 day' preceding) as best_before
      from results
  ), nights as (
    select day from against where score > best_before
    union
    select (m.awarded_at at time zone $8)::date
      from pilot.athlete_milestones m
     where m.organization_id = $1 and ($2::text is null or m.athlete_id = $2)
       and m.awarded_by_role = 'coach'
       and ${athleteNotDeletedSql('m')}
  )
  select day::text as day from nights
   where day <= $6::date and ($7::date is null or day >= $7::date)
   order by day desc limit $9`;

interface Asked { readonly organizationId: string; readonly athleteId: string | null; readonly since: string | null; readonly most: number }

async function nights({ organizationId, athleteId, since, most }: Asked): Promise<string[]> {
  const rows = await query<{ day: string }>(SQL, [
    organizationId, athleteId, [...JUMP_PROTOCOL_IDS], SHUTTLE_PROTOCOL_ID, [...TIMED_PROTOCOL_IDS], gymDayIso(new Date()), since, GYM_TIME_ZONE, most,
  ]);
  return rows.map(({ day }) => day);
}

/** As many strips as hang at once: the newest. */
const ON_THE_WALL = 15;
const IN_THE_LOCKER = 60;

/** An athlete's own nights, all of them, newest first. They never come down. */
export const ownGoodNights = (organizationId: string, athleteId: string): Promise<string[]> =>
  nights({ organizationId, athleteId, since: null, most: IN_THE_LOCKER });

/**
 * The gym's nights in the program that is running, newest first; the tape comes down when the next one starts. It is the
 * program the walls wear by (gymWear.ts). Where none has a last day yet, the one that has run the longest: tape needs to
 * know only when the program began. With no program running there is none.
 */
export async function gymGoodNights(organizationId: string): Promise<string[]> {
  const today = gymDayIso(new Date()) as string;
  const phases = await listPhases(organizationId);
  const running = phases.filter((one) => one.started_on <= today && (one.ended_on === null || today <= one.ended_on));
  const program = wearPhase(running, today) ?? [...running].sort((a, b) => a.started_on.localeCompare(b.started_on))[0];
  return program ? nights({ organizationId, athleteId: null, since: program.started_on, most: ON_THE_WALL }) : [];
}
