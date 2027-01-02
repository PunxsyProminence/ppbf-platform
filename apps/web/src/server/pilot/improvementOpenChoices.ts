/**
 * What was chosen for one athlete and is not being worked on yet (docs/current/SHADOW_IMPROVE_DESIGN.md 7.2; slice 15c-3;
 * App Overwatch's GO 8306688496 on #3005). Accepting an option and giving it out are two acts, and the first one's answer is
 * gone with the page. Without this a choice that was not given out is found by nobody, and nobody is told.
 *
 * TWO LISTS. What was not given out: whoever chose it, from a gap or with none, and whatever became of that gap. And what was
 * given out, while it is open and no piece of work is started on its decision: a coach records the drill and level that were
 * given out, and names the decision, so the page says both until that is done. Given out: its assignment, or a step of its
 * workout, is assigned or in progress. Started: an intervention record that stands names the decision. An acceptance whose
 * decision is gone with an account has no such link, so its work stays here while it is open.
 *
 * NOTHING TAKES A CHOICE BACK, so one that can no longer be given out stays, and the answer says why, in the words of the
 * route that gives work out and by its own checks (improvementIssue.ts toGiveOutToday).
 *
 * NO LIMIT'S VALUE HERE. The rows the coach was shown are given, and the list's id: the page opens that list again
 * (improvementOptionsAnswer.ts) and has the limits as they are now, in numbers and words.
 *
 * WHO. The gate of every read of a list (improvementDrafts.ts reaches). An athlete who is not there, another gym's and one this
 * person does not reach: one answer. It writes nothing.
 */
import type { ActorIdentity } from './access';
import { gymDayIso } from '../../lib/gymTime';
import { query, queryOne } from './db';
import { hidden, reaches } from './improvementDrafts';
import type { OptionIdentity } from './improvementGather';
import { toGiveOutToday, type ToGiveOut } from './improvementIssue';
import type { LimitName, ScaleLevel } from './improvementLimits';
import type { StoredList } from './improvementOutcomes';

interface Chosen {
  acceptanceId: string;
  draftId: string;
  /** The gap it was asked from: null for none, and for one that is gone. */
  gapId: string | null;
  target: { kind: 'behaviour'; behaviourKey: string } | { kind: 'energy' };
  option: OptionIdentity;
  /** The name in the library; null when the gym no longer holds this version. */
  name: string | null;
  acceptedOn: string;
  byThisAccount: boolean;
  /** When it was decided and the coach's two texts; null when the decision went with the account that made it. */
  decision: { decidedAt: string; text: string; expectedOutcome: string } | null;
}
export interface NotGivenOut extends Chosen, ToGiveOut {
  /** Each limit's row as the coach was shown it: what the first request to give this out sends. */
  limitRows: Record<LimitName, string>;
}
export interface GivenOut extends Chosen {
  givenOutOn: string;
  /** How many steps a workout has; null for a drill. */
  steps: number | null;
}
export interface OpenChoices { athleteId: string; notGivenOut: NotGivenOut[]; givenOut: GivenOut[] }

interface ChoiceRow {
  acceptance_id: string; draft_id: string; gap_id: string | null; target_kind: 'behaviour' | 'energy'; behaviour_key: string | null;
  option_kind: OptionIdentity['kind']; option_lineage: string; option_version: number; option_demand_level: ScaleLevel | null;
  name: string | null; accepted_on: string; by_this_account: boolean; limit_rows: Record<LimitName, string>;
  decided_at: Date | null; decision_text: string | null; expected_outcome: string | null;
  issued_at: Date | null; steps: number | null;
}

/** Newest first, by the day and time it was chosen. An order of days, and not of worth. */
const CHOICES = `
  select o.row_id::text as acceptance_id, o.draft_id::text as draft_id, a.gap_id, a.target_kind, a.behaviour_key,
         o.option_kind, o.option_lineage, o.option_version, o.option_demand_level, o.limit_rows,
         case o.option_kind
           when 'drill' then (select l.name from pilot.drill_library l
             where l.organization_id = o.organization_id and l.lineage_id = o.option_lineage and l.version = o.option_version)
           else (select t.name from pilot.workout_templates t
             where t.organization_id = o.organization_id and t.lineage_id = o.option_lineage and t.version = o.option_version)
         end as name,
         to_char(o.decided_on, 'YYYY-MM-DD') as accepted_on, coalesce(o.created_by_account_id = $3, false) as by_this_account,
         d.decided_at, d.decision_text, d.expected_outcome, i.issued_at,
         case when i.workout_issue_id is not null then (select count(*)::int from pilot.workout_issue_steps s
           where s.organization_id = i.organization_id and s.issue_id = i.workout_issue_id) end as steps
    from pilot.improvement_drafts o
    join pilot.improvement_drafts a on a.organization_id = o.organization_id and a.row_id = o.draft_id and a.row_kind = 'asked'
    left join pilot.shadow_decisions d on d.organization_id = o.organization_id and d.decision_id = o.decision_id
    left join pilot.improvement_issues i on i.organization_id = o.organization_id and i.acceptance_id = o.row_id
   where o.organization_id = $1 and o.athlete_id = $2 and o.row_kind = 'outcome' and o.outcome = 'accepted' and o.deidentified_at is null
     and (i.acceptance_id is null or (
       (exists (select 1 from pilot.drill_assignments w
                 where w.organization_id = i.organization_id and w.assignment_id = i.assignment_id and w.status in ('assigned', 'in_progress'))
        or exists (select 1 from pilot.workout_issue_steps s
                     join pilot.drill_assignments w on w.organization_id = s.organization_id and w.assignment_id = s.assignment_id
                    where s.organization_id = i.organization_id and s.issue_id = i.workout_issue_id and w.status in ('assigned', 'in_progress')))
       and not exists (select 1 from pilot.intervention_executions e
                        where e.organization_id = o.organization_id and e.athlete_id = o.athlete_id and e.decision_id = o.decision_id and e.status <> 'superseded')))
   order by coalesce(d.decided_at, o.created_at) desc, o.row_id`;

/** What was chosen for this athlete and not given out, and what was given out and not started. */
export async function readOpenChoices(actor: ActorIdentity, athleteId: string): Promise<OpenChoices> {
  // PostgreSQL text cannot hold a NUL, and no athlete has one in their id.
  if (athleteId.includes('\u0000') || !(await reaches(actor, athleteId))) throw hidden();
  const org = actor.organizationId;
  const open: OpenChoices = { athleteId, notGivenOut: [], givenOut: [] };
  const reads = new Map<string, Promise<unknown>>();
  for (const row of await query<ChoiceRow>(CHOICES, [org, athleteId, actor.accountId])) {
    const chosen: Chosen = {
      acceptanceId: row.acceptance_id, draftId: row.draft_id, gapId: row.gap_id,
      target: row.target_kind === 'behaviour' ? { kind: 'behaviour', behaviourKey: row.behaviour_key as string } : { kind: 'energy' },
      option: { kind: row.option_kind, lineage: row.option_lineage, version: row.option_version, demandLevel: row.option_demand_level },
      name: row.name, acceptedOn: row.accepted_on, byThisAccount: row.by_this_account,
      decision: row.decided_at && { decidedAt: row.decided_at.toISOString(), text: row.decision_text as string, expectedOutcome: row.expected_outcome as string },
    };
    if (row.issued_at) {
      open.givenOut.push({ ...chosen, givenOutOn: gymDayIso(row.issued_at) as string, steps: row.steps });
      continue;
    }
    // One at a time: a list can be long, and none of it is needed after its own choice is checked.
    const draft = await queryOne<{ list: StoredList }>(
      'select list from pilot.improvement_drafts where organization_id = $1 and row_id = $2::uuid', [org, row.draft_id]);
    if (!draft) throw hidden();
    open.notGivenOut.push({ ...chosen, limitRows: row.limit_rows, ...await toGiveOutToday(org, draft.list, chosen.option, reads) });
  }
  // The checks take a while with a long list, and the athlete can be deleted, or this person's access can end, in it.
  if (!(await reaches(actor, athleteId))) throw hidden();
  return open;
}
