/**
 * WHICH ROOM A PAGE STANDS IN, in the new look: its wall, its paper and its
 * lettering (app/house-look.css). It says how a page is drawn and nothing else:
 * who may open it is the page's own guard, and where it is listed is
 * buildingMap.ts.
 *
 * The first line that fits wins, so a longer address goes above a shorter one.
 */
export const ROOMS = [
  'street', 'locker', 'corner', 'floor', 'plans', 'book', 'shelf', 'cabinet', 'office', 'goodwork', 'clinic', 'film',
  'frontdesk', 'backoffice', 'safety', 'setup', 'workshop', 'board', 'files', 'night', 'teach', 'family', 'away', 'vault', 'plain',
] as const;
export type HouseRoom = (typeof ROOMS)[number];

const DOORS: readonly (readonly [HouseRoom, readonly string[]])[] = [
  // The gym's TV draws itself.
  ['plain', ['/wall']],
  ['cabinet', ['/coach/drills']],
  ['corner', ['/athlete/dashboard', '/dashboard', '/athlete/mental-skills', '/coach/intelligence', '/coach/athlete-intelligence']],
  ['locker', ['/athlete', '/earned', '/profile', '/workspace', '/coach/development', '/coach/credentials', '/staff-credentials']],
  ['family', ['/parent', '/coach/parent-resources']],
  ['plans', ['/coach/class-plans', '/coach/session-scripts', '/coach/workout-templates', '/coach/development-blocks', '/coach/floor-groups', '/schedule']],
  ['book', [
    '/coach/passbook', '/coach/passbook-gaps', '/coach/assessments', '/coach/mental-skills', '/coach/cohorts', '/coach/adult-pathway',
    '/coach/disciplines', '/coach/progression-intelligence', '/coach/performance-analytics',
  ]],
  ['shelf', ['/coach/cue-library', '/coach/regression-library', '/coach/constraint-library', '/coach/library', '/coach/doctrine']],
  ['goodwork', ['/names', '/coach/recognition', '/coach/locker', '/coach/cards', '/coach/one-percent-club', '/coach/behavior-standards']],
  ['clinic', [
    '/coach/athlete-safety', '/coach/medical-restrictions', '/coach/athlete-limits', '/coach/injuries', '/coach/sports-medicine',
    '/coach/sparring-caps', '/coach/sparring-exposure', '/coach/usa-boxing',
  ]],
  ['film', ['/coach/video-analysis', '/coach/video-publications', '/coach/portrait-review', '/coach/calibration', '/coach/visualization', '/admin/portrait-review', '/admin/video-compliance']],
  ['office', [
    '/chalkboard', '/coach/stopped-coming', '/coach/barriers-and-attendance', '/coach/decision-loop', '/coach/intervention-protocols',
    '/coach/intervention-executions', '/coach/intervention-review',
  ]],
  ['floor', ['/coach']],
  ['frontdesk', [
    '/admin/people', '/admin/athletes', '/admin/activation-codes', '/admin/pin', '/admin/attendance', '/admin/coach-coverage',
    '/admin/volunteer-management', '/admin/credentials', '/admin/data-quality', '/admin/door-register',
  ]],
  ['backoffice', ['/admin/payments', '/admin/memberships', '/admin/grants', '/admin/gear', '/admin/floor-hours', '/admin/community-service', '/admin/public-interest']],
  ['safety', [
    '/admin/safety-flags', '/admin/safety-escalations', '/admin/escalations', '/director', '/admin/feedback', '/admin/safety-review',
    '/admin/consent', '/admin/athlete-consent', '/admin/waiver-status', '/admin/compliance-center',
  ]],
  ['vault', ['/admin/export', '/admin/content-import', '/admin/data-deletion']],
  ['workshop', ['/admin/system', '/admin/video-review', '/admin/shadow-reviews', '/admin/shadow', '/admin/learning-policies', '/admin/calibration', '/admin/platform', '/admin/organizations', '/retro-lab', '/simulator']],
  ['board', ['/board', '/admin/board-seats']],
  ['setup', ['/admin', '/operations/setup']],
  ['away', ['/operations']],
  // On /print the two sheets are the paper itself, and nothing here repaints them: its <main> says data-look="new".
  ['files', ['/print', '/audit', '/evidence', '/rabbit-holes', '/research', '/knowledge-graph', '/library']],
  ['night', ['/shadow']],
  ['teach', ['/teach-shadow']],
  ['street', ['/']],
];

export function roomOf(pathname: string | null): HouseRoom {
  const at = pathname || '/';
  const fits = (door: string) => at === door || at.startsWith(door === '/' ? '/' : `${door}/`);
  return DOORS.find(([, doors]) => doors.some(fits))?.[0] ?? 'street';
}
