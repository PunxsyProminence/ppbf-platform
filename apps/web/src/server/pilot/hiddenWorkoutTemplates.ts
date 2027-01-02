/**
 * Four old Phase 1 workout pages that no day of the plan opens any more, left out of the library list
 * (docs/current/P1CONTENT1_PLANDAYS_PLAN.md, "Pages no day opens any more"). Nothing in the database changes:
 * each still opens by its id, so a workout already given and a plan that names one stay whole.
 * A coach's edit of a page is a new version with a new id, which is listed.
 * To bring them back, delete this file and its filter in listWorkoutTemplates (workoutTemplates.ts).
 */
export const HIDDEN_WORKOUT_TEMPLATE_IDS: ReadonlySet<string> = new Set([
  'wtp_6bdab8e5169726', // Scenario B Monday
  'wtp_b604cd74564a8c', // Scenario B Tuesday
  'wtp_e3aa9cda9f1675', // Scenario C Monday
  'wtp_4d5eb0ed94d617', // Scenario C Friday
]);
