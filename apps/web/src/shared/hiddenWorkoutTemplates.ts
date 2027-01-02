/**
 * Four old Phase 1 workout pages that no day of the plan opens any more, left out of the list on the Workout
 * Templates page (docs/current/P1CONTENT1_PLANDAYS_PLAN.md, "Pages no day opens any more"). Only that list:
 * the gym's own read still has them, so a workout already given can be recorded and keeps its name, and each
 * still opens by its address. A coach's edit of a page is a new version with a new id, which is listed.
 * To bring them back, delete this file and its filter in app/coach/workout-templates/page.tsx.
 */
export const HIDDEN_WORKOUT_TEMPLATE_IDS: ReadonlySet<string> = new Set([
  'wtp_6bdab8e5169726', // Scenario B Monday
  'wtp_b604cd74564a8c', // Scenario B Tuesday
  'wtp_e3aa9cda9f1675', // Scenario C Monday
  'wtp_4d5eb0ed94d617', // Scenario C Friday
]);
