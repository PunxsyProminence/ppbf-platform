import { randomUUID } from 'node:crypto';
import { sql } from './offlineCopy';
import { ending, gymDay, ORG, type AthletePerson, type Person } from './people';

/* Makers only the office and family jobs need. */

export interface FamilyRecords {
  readonly classTitle: string;
  readonly note: string;
  readonly goal: string;
  readonly task: string;
  readonly seen: string;
  readonly familyGoal: string;
}

/** What is already on record about a child: from the coach a class attended last week, a note to the family, a job
    due this week, a goal and one focus area; from the parent what they saw at home and a family goal. Background
    only: the parent job reads it. */
export async function makeChildRecords(input: { child: AthletePerson; coach: Person; parent: Person; word: string }): Promise<FamilyRecords> {
  const mark = `${input.word} ${ending()}`;
  const classTitle = `Past class ${mark}`;
  const note = `Coach note ${mark}: bring hand wraps.`;
  const goal = `Goal ${mark}`;
  const task = `Job ${mark}: sign the form.`;
  const seen = `Seen at home ${mark}`;
  const familyGoal = `Family goal ${mark}`;
  const classId = `walk-class-${ending()}${ending()}`;
  const start = new Date(Date.now() - 3 * 86_400_000);
  await sql(
    `insert into pilot.scheduler_classes (organization_id, class_id, title, start_at, end_at, location, capacity, scheduled_by_account_id, coach_account_id, status)
     values ($1, $2, $3, $4, $5, 'Main floor', 20, $6, $6, 'open')`,
    [ORG, classId, classTitle, start, new Date(start.getTime() + 3_600_000), input.coach.accountId],
  );
  await sql(
    `insert into pilot.scheduler_registrations (organization_id, registration_id, class_id, athlete_id, requested_by_role, requested_by_account_id, status)
     values ($1, $2, $3, $4, 'coach', $5, 'registered')`,
    [ORG, `walk-reg-${ending()}${ending()}`, classId, input.child.athleteId, input.coach.accountId],
  );
  await sql(
    `insert into pilot.scheduler_attendance (organization_id, attendance_id, class_id, athlete_id, status, method, checked_in_by_role, checked_in_by_account_id, checked_in_at)
     values ($1, $2, $3, $4, 'present', 'coach_override', 'coach', $5, $6)`,
    [ORG, `walk-att-${ending()}${ending()}`, classId, input.child.athleteId, input.coach.accountId, start],
  );
  await sql(
    `insert into pilot.coach_observations (organization_id, note_id, athlete_id, coach_account_id, note_type, note_text, author_role)
     values ($1, $2, $3, $4, 'parent_message', $5, 'coach')`,
    [ORG, randomUUID(), input.child.athleteId, input.coach.accountId, note],
  );
  await sql(
    `insert into pilot.goals (organization_id, goal_id, athlete_id, title, metric, status, created_at, updated_at)
     values ($1, $2, $3, $4, 'rounds', 'active', now(), now())`,
    [ORG, `walk-goal-${ending()}${ending()}`, input.child.athleteId, goal],
  );
  await sql(
    `insert into pilot.progression_gaps (gap_id, organization_id, athlete_id, coach_account_id, gap_type, gap_description, detected_from)
     values ($1, $2, $3, $4, 'technique', $5, 'coach_observation')`,
    [`walk-gap-${ending()}${ending()}`, ORG, input.child.athleteId, input.coach.accountId, `Focus ${mark}`],
  );
  const taskId = randomUUID();
  for (const [id, by, type, text, role] of [
    [taskId, input.coach, 'parent_message', task, 'coach'], [randomUUID(), input.parent, 'parent_observation', seen, 'parent'],
  ] as const) {
    await sql(
      `insert into pilot.coach_observations (organization_id, note_id, athlete_id, coach_account_id, note_type, note_text, author_role)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [ORG, id, input.child.athleteId, by.accountId, type, text, role],
    );
  }
  await sql(
    `insert into pilot.parent_task_state (organization_id, note_id, due_date, created_by_account_id) values ($1, $2, $3, $4)`,
    [ORG, taskId, gymDay(), input.coach.accountId],
  );
  await sql(
    `insert into pilot.family_goals (organization_id, athlete_id, title, support_action, created_by_account_id, created_by_role)
     values ($1, $2, $3, 'Drive to class', $4, 'parent')`,
    [ORG, input.child.athleteId, familyGoal, input.parent.accountId],
  );
  return { classTitle, note, goal, task, seen, familyGoal };
}

/** Every tab of the parent hub, and the words of this child's own that it must show. Three tabs hold none of the
    records above: there the tab's own words show that it was drawn. */
export const parentTabs = (child: AthletePerson, records: FamilyRecords): Record<string, readonly string[]> => ({
  Overview: [child.name], 'Parent Floor': [records.task], Assignments: ['Home Assignments'], Observations: [records.seen],
  'Family Goals': [records.familyGoal], Messages: [child.name, records.note], Attendance: [records.classTitle, '✓ Present'],
  Progress: [records.goal, '1 on record'], Resources: ['Parent Support Resources'], 'SHADOW Intel': ['Ask SHADOW how to support your child at home'],
});

/** A concern already waiting in the escalation queue, as the system would have filed it. */
export async function makeEscalation(athlete: AthletePerson): Promise<{ id: string; reason: string }> {
  const id = randomUUID();
  const reason = `Walk concern ${ending()}: said the gym floor felt unsafe.`;
  await sql(
    `insert into pilot.safety_escalations (organization_id, escalation_id, source_type, athlete_id, severity, reason, escalated_to_role, triggered_by, status)
     values ($1, $2, 'athlete_voice', $3, 'high', $4, 'organization_admin', 'system', 'open')`,
    [ORG, id, athlete.athleteId, reason],
  );
  return { id, reason };
}

/** A SHADOW exchange already waiting for a person to look at it. No AI model runs in the offline copy. */
export async function makeShadowReview(athlete: AthletePerson): Promise<{ id: string; summary: string }> {
  const id = randomUUID();
  const summary = `Walk review ${ending()}: flagged for a person to read.`;
  await sql(
    `insert into pilot.shadow_human_review_queue (review_id, organization_id, account_id, category, severity, summary)
     values ($1, $2, $3, 'safeguarding_disclosure', 'high', $4)`,
    [id, ORG, athlete.accountId, summary],
  );
  return { id, summary };
}
