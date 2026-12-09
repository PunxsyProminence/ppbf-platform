import { resolveBoardSeatAccess, type BoardSeatSlug } from '../app/board/boardWorkspaceConfig';
import { OPERATIONS_ROLES } from './operationsAccess';
import type { ClubRole } from './roleRoutes';

/**
 * THE BUILDING MAP — every door in the platform, and which room it opens onto.
 *
 * Law 6 says every screen is a room. Until now nothing said so out loud: there
 * are 63 routes and the global header linked to two of them, so the other 61
 * were reachable only by typing a URL. This map is what the corridor and the
 * card catalog read from.
 *
 * ---------------------------------------------------------------------------
 * `roles` IS A VISIBILITY HINT, NEVER AN AUTHORIZATION DECISION.
 *
 * It exists so the corridor does not advertise a door that will bounce you,
 * and so the catalog does not leak the shape of surfaces you cannot open. The
 * authority is still the page's own guard (RoleSessionGate, BoardRoleGate) and
 * behind that the API's own access checks. If this list and a page guard ever
 * disagree, the guard wins and the fix belongs here, not there.
 *
 * Concretely: hiding a row here does not protect anything. Do not move a
 * permission decision into this file.
 * ---------------------------------------------------------------------------
 *
 * `roles: OPEN` marks a surface with no role gate at all today — sign-in,
 * the public pages, and a handful of internal surfaces that are still
 * ungated. Help needs a sign-in, so it uses SIGNED_IN_GATE instead. They are listed as open because that is what the code does; several
 * of them arguably should be gated, which is a separate piece of work.
 *
 * ---------------------------------------------------------------------------
 * WHAT IS DELIBERATELY NOT HERE, so it is not re-added by the next person who
 * runs `npm run shots` and reads the UNLISTED count as a to-do list:
 *
 *   - The way in: `/`, `/login`, `/athlete/sign-in`, `/activate`, `/change-pin`.
 *     You do not navigate to a sign-in from inside the building; you arrive
 *     through it. Listing them would put a door to the front step in every
 *     corridor.
 *
 * Everything else that exists should have a row. Eight surfaces did not, and
 * `/coach/drills` -- the library a coach assigns drills from -- was one of
 * them: reachable only by typing the URL, from a page whose whole job is
 * assigning drills.
 * ---------------------------------------------------------------------------
 *
 * `room` IS NOT AN OPINION HELD HERE. It is a copy of what the page paints --
 * its own `.room--*` class, or the `room=` it hands RoleStandaloneView -- and
 * until 2026-10-02 the two were compared route by route in
 * buildingMapRooms.test.ts; that test was removed (OD-2026-10-02-004), so
 * nothing compares them now. Fourteen doors had drifted from their page before
 * that test existed, and every one of them was invisible: the catalog said
 * Front Office, the wall came up clinic green, and the suite was green too.
 *
 * So a room is not changed here alone. Decide what the SURFACE is for
 * (docs/shadow-ui/ROOM-PURPOSE-DNA.md), then move whichever of the two is
 * wrong about it. The section banners below are the rooms, and every entry
 * sits under its own.
 * ---------------------------------------------------------------------------
 */

export type Room =
  | 'office'
  | 'floor'
  | 'board'
  | 'file'
  | 'clinic'
  /*
   * TEACHING THE RECOGNIZER, kept apart from the gym floor on the owner's
   * ruling. In a boxing gym "training" already means what an athlete does, so
   * machine teaching living beside Film Study made one journey read as two
   * halves of another. The corridor groups strictly by room, so a genuinely
   * separate area has to BE a room -- anything else is three doors filed under
   * the floor with the separation written only in their labels.
   *
   * Structural metadata, not a wall: no screen paints this one. Rooms were
   * retired as a visual concept, and these surfaces are new work.
   */
  | 'teach'
  | 'night';

/** Every role, for surfaces that carry no gate. */
export const OPEN = 'open' as const;

export interface Door {
  href: string;
  label: string;
  /** Which room the surface stands in — matches the .room--* ground it renders
      on (buildingMapRooms.test.ts checked that until 2026-10-02; no test does now). */
  room: Room;
  /** Advisory visibility only. See the header note. */
  roles: readonly ClubRole[] | typeof OPEN;
  /** Extra search terms for the catalog: synonyms, layer numbers, jargon. */
  keywords?: string;
  /** One line shown under the label in the catalog. */
  hint?: string;
  /**
   * The page REFUSES A ROLE ON THIS SAME URL instead of redirecting it away.
   *
   * Almost every guarded surface here sends a role it does not want somewhere
   * else, so nobody ever reads a refusal standing on the door. A handful
   * deliberately do not: they render a title, a reason, and the two ways out.
   * P0.2 in docs/shadow-ui/PRODUCTION-FAST-TRACK.md says that screen is
   * "Title + body + Dashboard + Logout only", which is a statement about the
   * WHOLE screen — and the global session bar is part of the screen.
   *
   * Marking the door lets the one component mounted on every route
   * (GlobalRoleHeader) recognise a refusal without knowing anything about the
   * page. Still advisory: it decides chrome, never access.
   */
  refusesInPlace?: true;
  /**
   * The board seat this door is the workspace of. A board member's menus show
   * only the seats their session may open (AS-4; BOA-05, "Show only the seats
   * the session may open"), by the same rule the seat pages apply,
   * resolveBoardSeatAccess. Advisory, like `roles`: the page still decides.
   */
  seat?: BoardSeatSlug;
  /**
   * Roles whose MENUS leave this door out, display only. `roles` is read
   * elsewhere as who may open the page (parentMayOpenPath decides which pages a
   * family resource may send a parent to), so a menu-only change must not touch
   * it: the page and every rule that reads `roles` stay as they are.
   */
  menuHiddenFor?: readonly ClubRole[];
}

const BOARD_GATE: readonly ClubRole[] = ['board', 'platform_owner'];
const ADMIN_GATE: readonly ClubRole[] = ['admin', 'platform_owner'];
/* The client-side spelling of SHADOW_PROJECTION_READ_ROLES: every seat inside
   an organization, plus Omega for the read. 'admin' covers organization_admin
   (mapPilotRoleToClubRole collapses the pair); 'board' is absent because
   ORGANIZATION_MEMBER_ROLES does not carry it.

   It is also, member for member, the client spelling of SHADOW_CHAT_ROLES in
   app/shadow/page.tsx and of the requireRole list on the chat and sessions
   routes -- not by coincidence: all three are ORGANIZATION_MEMBER_ROLES plus
   platform_owner written out. The SHADOW door below uses it rather than
   standing up a second copy of the same seven roles. */
const MEMBER_GATE: readonly ClubRole[] = [
  'athlete', 'coach', 'parent', 'admin', 'platform_owner', 'staff', 'volunteer',
];

/* /shadow/scout's own guard, which that page calls `canAccessAdmin`: everybody
   else is sent back to /shadow. organization_admin collapses into 'admin'. */
const SCOUT_GATE: readonly ClubRole[] = ['admin', 'coach', 'platform_owner'];

/* OPERATIONS V1 (owner decision, 2026-08-21): the research desks leave the
   athlete's and the parent's navigation. Their pages still gate on every
   organization member (RoleSessionGate in app/research/page.tsx and
   research/chat/page.tsx), so this is visibility NARROWER than the guard --
   which the header note allows, where wider never is: research intake is
   staff-side lab work, not an athlete's or a family's operational surface.
   Both doors stay reachable by URL for every role the pages admit. */
const RESEARCH_GATE: readonly ClubRole[] = ['coach', 'admin', 'platform_owner', 'staff', 'volunteer'];

/* Every session role, and nobody signed out. /help asks requirePageRole for a
   sign-in and admits every role (app/help/page.tsx), so OPEN offered a
   signed-out visitor a door that only leads to /login. The board SEAT roles
   are not listed, as on every other door: a seat holder's session role is
   'board' (roleSession.ts; app/admin/door-register/page.tsx). */
const SIGNED_IN_GATE: readonly ClubRole[] = [
  'athlete', 'coach', 'parent', 'admin', 'platform_owner', 'staff', 'volunteer', 'board',
];

export const BUILDING: readonly Door[] = [
  // ---------------------------------------------------------------- office --
  { href: '/dashboard', label: 'Home', room: 'office', roles: OPEN,
    keywords: 'home start landing bell', hint: 'The front desk — where a session starts.' },
  /* roles: ['admin'], NOT ADMIN_GATE: the capability routes behind this
     console refuse platform_owner (OD-2026-10-10-004 ruling 3), and the page
     shows that role a per-gym notice, so the door would be a dead end. */
  { href: '/admin', label: 'Capabilities', room: 'office', roles: ['admin'],
    keywords: 'capabilities registry matrix builder admin authority',
    hint: 'Capability definitions, assignments, status and role exposure.' },
  { href: '/admin/people', label: 'Gym Office', room: 'office', roles: ['admin'],
    // AS10-7 (Q21 A): codes are issued here, so a search for resetting a sign-in finds it.
    keywords: 'roster members directory participants reset sign-in pin code' },
  /* AS-4 (U2-4a, QV A): the plan's "Athlete Records and Export" and "Equipment
     and Suppliers" are four doors under today's page titles, admin only. The
     platform owner is shown a "managed per gym" notice on this one. */
  { href: '/admin/athletes', label: 'Correct An Athlete Record', room: 'office', roles: ['admin'],
    keywords: 'athlete records correct fix date of birth guardian record' },
  // Lane L31 P5: what is left before the gym's first class, read-only.
  { href: '/admin/setup', label: 'Gym Setup', room: 'office', roles: ['admin'],
    keywords: 'setup checklist onboarding first class ready coaches athletes guardians waivers schedule tv',
    hint: 'What is left before the first class: coaches, athletes, sign-ins, guardians, waivers, a class, a TV.' },
  /* This file, read from the front desk. The register prints the doors below
     grouped by role and by room -- label, path, room -- and nothing else: it
     performs no fetch, and it previews a role's NAVIGATION, never a role's
     records or a role's session. 'view as' is in the keywords because that is
     the phrase somebody will search for, and the label deliberately is not,
     since 'View As' is the industry's word for impersonation and this is the
     opposite of one (see the header of the page). */
  { href: '/admin/door-register', label: 'Door Register', room: 'office', roles: ADMIN_GATE,
    keywords: 'view as preview role structure navigation tabs doors rooms register map building sitemap routes',
    hint: 'Every door each role holds, by room. Route structure only — never another person’s records.' },
  { href: '/admin/pin', label: 'Reset Athlete Sign-In', room: 'office', roles: ['admin'],
    keywords: 'pin codes credentials reset kiosk access' },
  { href: '/admin/activation-codes', label: 'Activation Codes', room: 'office', roles: ['admin'],
    keywords: 'activation codes onboarding invite new athlete' },
  { href: '/admin/attendance', label: 'Attendance', room: 'office', roles: ['admin', 'coach'],
    keywords: 'attendance rollup check-in reporting summary class' },
  /* roles: ['admin', 'coach'], NOT ADMIN_GATE (Jason, 2026-09-29, "9d. B",
     OD-2026-09-29-002 item 9d). Organization admins and coaches load rosters
     into their own gym; /api/pilot/admin/roster-import refuses platform_owner
     (OD-2026-09-28-005), so it is absent here. */
  { href: '/admin/import', label: 'Load a Roster', room: 'office', roles: ['admin', 'coach'],
    keywords: 'roster import load spreadsheet csv upload bulk add athletes members',
    hint: 'Check a spreadsheet, see what it would do, then add. Nobody already on the roster is overwritten.' },
  { href: '/admin/export', label: 'Take Your Roster With You', room: 'office', roles: ['admin'],
    keywords: 'export roster download spreadsheet csv athlete records leave' },
  { href: '/admin/volunteer-management', label: 'Volunteers', room: 'office', roles: ADMIN_GATE,
    keywords: 'volunteer hours coverage signup' },
  { href: '/admin/community-service', label: 'Community Service', room: 'office', roles: ['coach', 'admin'],
    keywords: 'community service hours verified volunteer school court scholarship',
    hint: 'Service hours per person \u2014 verified and unverified kept apart, never summed.' },
  /* roles: ['admin'], NOT ADMIN_GATE. This file's header says a row must never
     be a door the corridor advertises and the page then bounces you off, and
     /api/pilot/admin/floor-hours admits organization_admin and admin only --
     platform_owner is refused there, so it is absent here. Same audience as
     the Compliance Center. */
  { href: '/admin/floor-hours', label: 'Floor Hours Ledger', room: 'office', roles: ['admin'],
    keywords: 'floor hours ledger activity minutes correction adjustment audit public clock',
    hint: 'The per-person rows behind the public clock \u2014 recorded and corrected kept apart, and corrections appended, never overwritten.' },
  /* roles: ['admin']: gym-photos refuses platform_owner (OD-2026-10-08-003),
     and the page shows that role its admins-only notice. */
  { href: '/admin/customize', label: 'Customize the Gym', room: 'office', roles: ['admin'],
    keywords: 'photos photographs wall pictures upload building frames banners boards chalk customization appearance',
    hint: 'Photographs, boards, and notices — the gym’s look and voice, one desk.' },
  { href: '/admin/organizations', label: 'Get Your Gym Online', room: 'office', roles: ['platform_owner'],
    keywords: 'orgs tenants gyms affiliates' },
  { href: '/admin/grants', label: 'Grant Obligations', room: 'office', roles: ['admin'],
    keywords: 'grants funder deadlines reports deliverables renewals filings compliance obligations',
    hint: 'What the gym owes its funders, soonest due first. Internal records only.' },
  { href: '/admin/payments', label: 'Payment Accounts', room: 'office', roles: ['admin'],
    keywords: 'payments stripe connect giving program donations fees accounts',
    hint: 'Connect the Giving and Program Stripe accounts. Setup only — nothing charges.' },
  { href: '/admin/memberships', label: 'Program Memberships', room: 'office', roles: ['admin'],
    keywords: 'memberships enrollment programs scholarships discounts',
    hint: 'Who is enrolled in what, scholarships recorded as discounts. No billing.' },
  // The two gear pages paint no room of their own; office, as the other admin doors.
  { href: '/admin/gear', label: 'Equipment and margin', room: 'office', roles: ['admin'],
    keywords: 'equipment gear store stock margin' },
  { href: '/admin/gear/vendors', label: 'Suppliers and accounts', room: 'office', roles: ['admin'],
    keywords: 'suppliers vendors accounts equipment gear' },
  { href: '/admin/program-phases', label: 'Program Phases', room: 'office', roles: ['coach', 'admin'],
    keywords: 'phase block periodization foundation competition prep off season program cycle',
    hint: 'Which block each program is in, declared by a person. History kept.' },
  { href: '/admin/quotes', label: 'Quotes', room: 'office', roles: ['admin'],
    keywords: 'quotes sayings motivational boxing chalkboard wall tv library',
    hint: "The gym's sayings and quotes. Switch off, never delete." },
  { href: '/admin/data-quality', label: 'Duplicate Guardians', room: 'office', roles: ['admin'],
    keywords: 'data quality duplicates guardians split records',
    hint: 'Split guardian records and who they hide. Reports only — merging is a human call.' },
  /* roles: ['admin'], NOT ADMIN_GATE -- the same reason as Floor Hours above.
     DELETE /api/pilot/admin/data-deletion admits organization_admin and admin
     only (isOrganizationAdminRole), and the platform owner never opens an
     organization's athlete records (OD-2026-09-28-005). The route's own suite
     pins this door against the API gate and the page gate. */
  { href: '/admin/data-deletion', label: 'Data Deletion', room: 'office', roles: ['admin'],
    keywords: 'delete deletion remove withdraw erase forget retention privacy athlete guardian parent account',
    hint: 'Mark an athlete or guardian deleted and close their login now. Nothing is permanently removed here.' },
  /* roles: ['admin'], NOT ADMIN_GATE and NOT the roster door's ['admin',
     'coach']. POST /api/pilot/admin/content-import admits organization_admin
     and admin only (the flagged default: the upload screen is for
     organization admins), and gym content is never loaded by the platform
     owner (contentImport/actor.ts refuses it as well). The route's own suite
     pins this door against the API gate and the page gate. */
  { href: '/admin/content-import', label: 'Load Gym Content', room: 'office', roles: ['admin'],
    keywords: 'content import upload load csv package drills drill library stop rules workout templates session scripts disciplines competence levels cohorts reference versions',
    hint: 'Check content files, see what would change, then apply. A changed item gets a new version; nothing is deleted.' },
  { href: '/admin/public-interest', label: 'Public Interest', room: 'office', roles: ADMIN_GATE,
    keywords: 'disclosure transparency public record' },
  { href: '/admin/consent', label: 'Waivers & Consent', room: 'office', roles: ['admin', 'coach'],
    keywords: 'waiver consent signature record general medical travel',
    hint: 'Record that a guardian signed — general, medical, travel, or media.' },
  { href: '/admin/coach-coverage', label: 'Coach Coverage', room: 'office', roles: ['admin'],
    keywords: 'coach coverage grant revoke sub substitute temporary access athlete',
    hint: 'Grant or revoke temporary access when a coach is covering another coach’s athlete.' },
  { href: '/admin/portrait-review', label: 'Portrait Review', room: 'office', roles: ['admin'],
    keywords: 'photo portrait review pending release block safeguarding' },
  // The coach's own door (lane PRIV; OD-2026-12-03-015, "A: Build the coach
  // screen (Recommended)"). The organization admin keeps the door above.
  { href: '/coach/portrait-review', label: 'Portrait Review', room: 'office', roles: ['coach'],
    keywords: 'photo portrait review pending release block safeguarding athlete',
    hint: 'Look at the photos your athletes upload, then release or block them.' },
  { href: '/admin/credentials', label: 'Staff Credentials', room: 'office', roles: ['admin'],
    keywords: 'safesport certification background check cpr first aid credential verify queue expired expiring',
    hint: 'Verify submitted certification documents and confirm issue/expiry dates.' },
  { href: '/admin/video-review', label: 'Video Scan Review', room: 'office', roles: ['admin'],
    keywords: 'quarantine scan escalation approve block video safeguarding',
    hint: 'Quarantined footage the automated scanner deferred to a human.' },
  /* roles is ['admin'], not ADMIN_GATE: the queue is gym business and its
     route and page refuse platform_owner (OD-2026-10-05-024 ruling 3). */
  { href: '/admin/shadow-reviews', label: 'SHADOW Human Review', room: 'office', roles: ['admin'],
    keywords: 'shadow chat safety boundary escalation critical chest pain fainting review queue safeguarding',
    hint: 'SHADOW chats sent for human review. Critical tickets first.' },
  /* roles is ['admin'] and NOT ADMIN_GATE, deliberately. ADMIN_GATE carries
     platform_owner, and the route behind this door refuses platform_owner by
     name -- blinding.ts's position is that a platform-wide role is not a party
     to one organization settling a disagreement between its own two
     annotators. Advertising it to a role the API will refuse is what the
     header above warns this list not to do. */
  { href: '/admin/calibration/adjudicate', label: 'Calibration Adjudication', room: 'office', roles: ['admin'],
    keywords: 'calibration adjudication settle disagreement annotation coaches decision clip review blinding unresolvable gold',
    hint: 'Record what a disagreement between two coaches actually was. Neither reading is changed.' },
  { href: '/admin/calibration/review', label: 'Calibration Review', room: 'office', roles: ['admin'],
    keywords: 'calibration comparison disagreement annotation coaches agreement study adjudication clip review blinding',
    hint: 'Where two coaches disagreed on a study clip, side by side. Read-only, and no score.' },
  /* PATTERN-1c. The page lets coaches read too (the route's read roles); the
     door is the office's, where the bar is put in force. */
  { href: '/admin/learning-policies', label: 'Learning Bars', room: 'office', roles: ['admin'],
    keywords: 'learning bars pattern labels emerging established lesson results coach calibration thresholds put in force ratify sources research',
    hint: 'The approved numbers behind pattern labels, lesson results and coach calibration, with their sources. Put them in force here.' },
  /* NOT OPEN. The page computes `hasPlatformAccess = isMicrosoftSession &&
     sessionRole === 'platform_owner'` (admin/platform/page.tsx) and shows
     nothing without it, so OPEN advertised an /admin/* door to every role --
     athlete and parent included -- that all but one of them bounce off. That is
     the exact failure this file's header says `roles` exists to prevent. */
  { href: '/admin/platform', label: 'Omega', room: 'office', roles: ['platform_owner'],
    keywords: 'system settings internals' },
  // AS-4 (U2-4a): the platform owner's Gyms section, today's overview page.
  { href: '/admin/platform/overview', label: 'All Gyms Overview', room: 'office', roles: ['platform_owner'],
    keywords: 'gyms organizations overview all tenants' },
  { href: '/admin/system', label: 'System', room: 'office', roles: ['admin', 'platform_owner'],
    keywords: 'system routes jobs workflows inventory status',
    hint: "Platform owner: the routes and jobs the platform is built from. Gym admin: this gym's local findings and the checks on its research sources. Read-only." },
  { href: '/print', label: 'Print', room: 'office', roles: ['athlete', 'parent', 'coach', 'admin', 'platform_owner', 'staff'],
    keywords: 'print roster cards sheets document', hint: 'Print rosters and session cards.' },
  { href: '/staff-credentials', label: 'Certified & Cleared', room: 'office', roles: ['athlete', 'coach', 'parent', 'admin', 'platform_owner', 'staff', 'volunteer', 'board'],
    keywords: 'safesport certification background check cpr first aid credential status staff trained certified',
    hint: 'The training and clearance status this gym’s coaches and staff hold — status only, never the documents.' },
  /* Lane FLOORCARD, FC-3b: an adult's own earned page (plan section 4, "a door in the Office
     corridor"). Label and path are ADULT_EARNED_PAGE_NAME and EARNED_PAGE_SLUG
     (components/EarnedItemsCard.tsx); app/earned/page.test.tsx holds them equal, and these
     roles equal to the page's gate. */
  { href: '/earned', label: 'What You Have Earned', room: 'office',
    roles: ['coach', 'parent', 'admin', 'staff', 'volunteer', 'board'],
    keywords: 'earned my own sessions coached drills floor tested development goals certifications family goals met',
    hint: 'What you have earned here yourself, each with what earned it.' },
  /* OPERATIONS_ROLES, not OPEN (owner decision, 2026-08-26). The hub stopped
     being a cross-role launcher: it is administration, and only an admin or
     the platform owner may open it. OPEN here advertised it to every role and
     to a signed-out visitor, which visibleDoors admits before it looks at the
     session at all -- so the corridor, the catalog and the command search all
     offered a door that now bounces fourteen of the sixteen roles.

     The two doors immediately below share the `/operations/` path prefix and
     are NOT affected: each carries its own ['coach', 'admin'], and a coach
     keeps both. A prefix is not a gate in this map; every door states its own. */
  { href: '/operations', label: 'Operations', room: 'office', roles: OPERATIONS_ROLES,
    keywords: 'mission control operations hub', hint: 'Gym administration launcher.' },
  { href: '/operations/external-competition', label: 'External Competition', room: 'office', roles: ['coach', 'admin'],
    keywords: 'meets tournaments away events entries',
    hint: 'Outside meets and tournaments with athlete entries — skeleton records.' },
  { href: '/operations/wrestling-league', label: 'Wrestling League', room: 'office', roles: ['coach', 'admin'],
    keywords: 'wrestling league season roster',
    hint: 'League seasons, events, and rosters — skeleton records.' },
  { href: '/workspace', label: 'Staff & Volunteer Workspace', room: 'office',
    roles: ['staff', 'volunteer'], keywords: 'staff volunteer shifts tasks' },
  { href: '/notices', label: 'Notices', room: 'office',
    roles: ['admin', 'coach', 'platform_owner', 'board'],
    keywords: 'announcements bulletins posts alerts' },
  { href: '/chalkboard', label: 'Chalkboard', room: 'office', roles: ['coach', 'admin', 'platform_owner', 'board'],
    keywords: 'announcements boards notices chalk', hint: 'Live board editing — from behind the desk.' },
  { href: '/parent/dashboard', label: 'Parent Hub', room: 'office', roles: ['parent'],
    keywords: 'family child progress parent guardian' },
  { href: '/parent/consent', label: 'Photo & Video Consent', room: 'office', roles: ['parent'],
    keywords: 'guardian media photo video consent grant withdraw',
    hint: 'Grant or withdraw consent for your child’s photos and videos.' },
  { href: '/parent/safety', label: 'Safety Status', room: 'office', roles: ['parent'],
    keywords: 'guardian hold pause gate clearance safety status',
    hint: 'See whether your child’s training is paused and their safety-check status.' },
  { href: '/parent/progression-visibility', label: 'Progress Visibility', room: 'office',
    roles: ['parent'], keywords: 'child progress attendance visibility' },
  { href: '/parent/video', label: 'Your Athlete\u2019s Film', room: 'office', roles: ['parent'],
    keywords: 'video film rounds coach notes child watch',
    hint: 'Rounds a coach put up for your child, and the coach\u2019s notes on them.' },
  { href: '/parent/development-blocks', label: 'Their Development Plan', room: 'office', roles: ['parent'],
    keywords: 'development block plan multi week coach plan objectives child training emphasis',
    hint: 'The plan your child\u2019s coach wrote for them, in the coach\u2019s own words. Exactly what your child sees.' },
  { href: '/parent/mental-skills', label: 'Mental Skills', room: 'office', roles: ['parent'],
    keywords: 'mental skills self-talk cue imagery visualisation visualization child log',
    hint: 'Your child’s self-talk cue and imagery sessions, in their words. Read-only.' },
  /* Lane FLOORCARD, FC-1c: the guardian's view of their child's Locker (plan section 2). */
  { href: '/parent/locker', label: 'Locker', room: 'office', roles: ['parent'],
    keywords: 'locker earned seals milestones recognitions goals reached 1% club one percent child what they earned',
    hint: 'What your child has earned here, each with what earned it. Read-only.' },
  { href: '/', label: 'Public Page', room: 'office', roles: OPEN,
    keywords: 'enrollment join intake public onboarding' },
  { href: '/help', label: 'Help', room: 'office', roles: SIGNED_IN_GATE, keywords: 'support docs how-to faq' },
  { href: '/store', label: 'Equipment Store', room: 'office', roles: OPEN,
    keywords: 'shop store gear equipment gloves wraps buy price',
    hint: 'Gyms with a store, and what they sell.' },
  /* The office, not the board room: no door in the board room is visible below
     admin (cardCatalog.test.tsx asserts a coach never sees that room at all),
     and this one is open to everybody. A member's own record is an office
     record. */
  { href: '/profile', label: 'Your Profile', room: 'office',
    roles: ['athlete', 'coach', 'parent', 'admin', 'staff', 'volunteer'],
    keywords: 'profile identity portrait photo ring name nickname corner fight card program programme',
    hint: 'Your portrait, ring name, corner and program.' },
  /* Two coach routes that are desk work rather than floor work, and both
     already paint .room--office. A cohort is a RULE and a discipline record is
     READ ONLY: neither runs a session, neither is touched with gloves on, and
     both are tables you read at a desk to answer "who fits where" and "what
     was this athlete exposed to". /coach is not a synonym for the gym floor --
     /coach/sports-medicine has stood in the clinic all along. The floor is
     where /coach/floor-groups splits the room that actually showed up. */
  { href: '/coach/cohorts', label: 'Cohorts', room: 'office', roles: ['coach', 'admin'],
    keywords: 'cohort group room competence level tenure ladder who fits where grouping',
    hint: 'Which room an athlete stands in, by what they can do and how long they have trained.' },
  { href: '/coach/adult-pathway', label: 'Pathway', room: 'office', roles: ['coach', 'admin'],
    keywords: 'adult pathway stage foundation intermediate advanced elite checkpoint goals long term development',
    hint: 'Four stages for adult boxers, rough time ranges, and the goals a coach checks off.' },
  { href: '/coach/disciplines', label: 'Disciplines', room: 'office', roles: ['coach', 'admin'],
    keywords: 'discipline boxing grappling exposure neck joint choke participation multidiscipline',
    hint: 'What the gym runs, and one athlete’s grappling exposure history.' },
  /* Desk work beside cohorts: what the gym publishes to families. The writers
     are coaches and organization admins (PH-10 Q1 A, Q-E A). */
  { href: '/coach/parent-resources', label: 'Parent Resources', room: 'office', roles: ['coach', 'admin'],
    keywords: 'parent family families resources guides checklists videos policies publish',
    hint: 'Add, edit, publish and archive resources for families.' },

  // ----------------------------------------------------------------- floor --
  /* "Wall of Names", not "Name Sync": the page's own header calls it the Wall
     of Names and serves initials and years to every signed-in role. There is
     no synchronizing anything here, and a catalog entry that describes a
     directory tool sends a coach looking for admin settings. */
  { href: '/names', label: 'The Wall of Names', room: 'floor', roles: ['athlete', 'coach', 'parent', 'admin', 'platform_owner', 'staff', 'volunteer', 'board'],
    keywords: 'names roll honour honor alumni initials years wall directory',
    hint: 'Everyone who has trained here — initials and years.' },
  { href: '/schedule', label: 'Schedule', room: 'floor',
    roles: ['athlete', 'coach', 'parent', 'admin'],
    keywords: 'classes sessions registration attendance calendar today',
    hint: "The day's sessions — registration and attendance." },
  /* AS-4 (U2-4a, QW): "/wall leaves the athlete and parent menus". Menus only:
     the door stays OPEN, so the page, a TV, a direct link and a family resource
     that points here are as before. */
  { href: '/wall', label: 'The Wall', room: 'floor', roles: OPEN, menuHiddenFor: ['athlete', 'parent'],
    keywords: 'display floor screen tv broadcast', hint: 'Gym floor display — TV at the front desk.' },
  { href: '/athlete/dashboard', label: 'Athlete Workspace', room: 'floor', roles: ['athlete'],
    keywords: 'my training check-in rpe session athlete' },
  /* NOT OPEN, and the page says so as a literal: RoleStandaloneView carries
     allowedRoles={['athlete', 'coach', 'admin']}. OPEN advertised an athlete's
     sparring log to parents, board members, staff and volunteers. Naming the
     three real roles also moves this door INSIDE buildingMapDoorGate.test.ts,
     which skips every OPEN door -- so the fix is checked from here on rather
     than merely correct today. */
  { href: '/athlete/dashboard/sparring', label: 'Sparring Log', room: 'floor',
    roles: ['athlete', 'coach', 'admin'],
    keywords: 'sparring contact rounds partner' },
  { href: '/athlete/progression-intelligence', label: 'My Progression', room: 'floor',
    roles: ['athlete'], keywords: 'progress load profile improvement' },
  { href: '/athlete/video-analysis', label: 'My Film', room: 'floor', roles: ['athlete'],
    keywords: 'film footage review video' },
  { href: '/coach/decision-loop', label: 'SHADOW Decision Loop', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'decisions loop feedback' },
  { href: '/coach/recognition', label: 'Recognition', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'praise credit caught being good character mentorship pairing well done',
    hint: 'Tell an athlete they did well — two taps. And pair mentors with newer athletes.' },
  /* A-FIN-06 review: the pair, not ['coach'] alone. The page admits both (its
     own allowedRoles), and an admin who is never shown the door has no route
     to the cancellation control the cancel API already authorizes them for.
     Not ADMIN_GATE, for the reason the Athlete Intelligence door below writes
     out: platform_owner is refused by name in assertActorCanAccessAthlete,
     which every athlete-scoped read behind this surface passes through. */
  { href: '/coach/progression-intelligence', label: 'Progression Intelligence', room: 'floor',
    roles: ['coach', 'admin'], keywords: 'athlete progress load profiles cohort' },
  { href: '/coach/cards', label: 'Coach Cards', room: 'floor', roles: ['coach'],
    keywords: 'card issue assign work homework drill program group athlete verify dispute',
    hint: 'Issue work to one athlete or a whole program, then verify what comes back.' },
  { href: '/coach/performance-analytics', label: 'Who to See First', room: 'floor',
    roles: ['coach', 'admin'], keywords: 'analytics rollup readiness trend rpe training days sessions roster report',
    hint: 'Roster rollup: sessions, RPE, readiness trend, training days, drill completion. Read-only.' },
  { href: '/coach/video-analysis', label: 'Video Analysis', room: 'floor',
    roles: ['coach', 'admin'], keywords: 'film breakdown footage' },
  { href: '/coach/video-analysis/capture', label: 'Record for Film Study', room: 'floor',
    roles: ['coach', 'admin'], keywords: 'record camera film study footage review athlete coaching',
    hint: 'Film an athlete with this device for coaching review. Stays in Film Study; it cannot be moved into Teach Shadow.' },
  /*
   * TEACH SHADOW. Its own room because the owner ruled it a separate area, and
   * because the corridor has no other way to express one: it groups by room and
   * nothing else. Clip Annotation moved here rather than being duplicated --
   * /coach/calibration is now a compatibility redirect with no door of its own,
   * listed in buildingMapCoverage.test.ts's EXCLUDED for that reason.
   *
   * None of these three paints a room. They are new work, and rooms are retired
   * as a visual concept.
   */
  { href: '/teach-shadow', label: 'Teach Shadow', room: 'teach',
    roles: ['coach', 'admin'], keywords: 'machine learning recognition shadow teach educate examples corpus coverage vocabulary ontology model',
    hint: 'Teaching Shadow to recognise punches, defense and movement. Nothing here trains or scores an athlete.' },
  { href: '/teach-shadow/capture', label: 'Capture Examples', room: 'teach',
    roles: ['coach', 'admin'], keywords: 'record camera capture angles multi device join code take example teaching shadow recognition',
    hint: 'Film an example for Shadow. Several coaches can join one session and record it from different angles.' },
  { href: '/teach-shadow/cut', label: 'Cut Study Clips', room: 'teach',
    roles: ['coach', 'admin'], keywords: 'clip cut study calibration mark in out scrub footage teaching shadow sample',
    hint: 'Watch a released take and cut the moment worth labelling into a study clip. Nothing here scores an athlete.' },
  { href: '/teach-shadow/annotation', label: 'Clip Annotation', room: 'teach',
    roles: ['coach', 'admin'], keywords: 'calibration annotate label clip punch defense ontology agreement study verify',
    hint: 'Label what you saw in a study clip. Two coaches label it separately; nothing here scores an athlete.' },
  { href: '/teach-shadow/agreement', label: 'Label Agreement', room: 'teach',
    roles: ['coach', 'admin'], keywords: 'agreement disagreement measure compare labels calibration study two coaches quality',
    hint: 'See where two coaches labelled the same clip differently. It measures the labelling, not a coach or an athlete.' },
  /* roles is ['admin'] (8c-Q1 A, OVERWATCH 7447370272): the page and both of
     its routes admit the organization admin only, so coaches never see it. */
  { href: '/teach-shadow/export', label: 'Training Export', room: 'teach',
    roles: ['admin'], keywords: 'training export manifest labels points download held out boxer test split teaching shadow',
    hint: 'Save the labels and points for training, see past exports, and hold a boxer out of training.' },
  { href: '/coach/video-publications', label: 'Video Publications', room: 'floor',
    roles: ['coach'], keywords: 'publish film share video' },
  { href: '/coach/video-publications/library', label: 'Video Library', room: 'floor',
    roles: ['coach', 'admin', 'athlete'], keywords: 'video library published clips film browse research library tags',
    hint: 'Every clip published to the gym\u2019s library, newest first. Read-only.' },
  /* The coach's home, where sign-in lands a coach (getPilotRoleDestination).
     "Intake Router" until 2026-10-12: the header named the coach's front door
     after one of its tabs (#1482 item 6; wording PROPOSED). The old words stay
     as keywords so the door is still found by them. */
  { href: '/coach/environment/intake-router', label: 'Coach Workspace', room: 'floor',
    roles: ['coach'], keywords: 'home dashboard intake router routing new athlete triage' },
  /* W4 item 6 (lane W4-6, SC-2; app scrub CF-14): the page that answers "who has stopped
     coming" (OW27-30 to OW27-33). Its Room Map room is the Coach's Office (Overwatch, W4-6 Q5 A). */
  { href: '/coach/stopped-coming', label: 'Stopped Coming', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'stopped coming absent not seen gone retention',
    hint: 'Athletes who have come before but not for the gym\u2019s number of days, longest gone first.' },
  /* Lane BARRIER-1b (CAP-AD-006; OVERWATCH: GO on #2518): grouped figures only, beside Stopped Coming. */
  { href: '/coach/barriers-and-attendance', label: 'Barriers and attendance', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'barrier barriers home transport ride attendance gym-wide quarter families reported',
    hint: 'For the whole gym, one quarter at a time: attendance beside the barriers families reported. Names no one.' },
  { href: '/coach/passbook-gaps', label: 'Passbook Gaps', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'passbook gap retention absent last seen queue triage book athlete record',
    hint: 'Open gaps in your athletes\u2019 books, worst attendance first \u2014 last seen, and absent days since.' },
  { href: '/coach/passbook', label: 'Passbook', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'passbook book athlete record attendance sessions readiness goals corner gaps one athlete',
    hint: 'One athlete\u2019s book: attendance, sessions, readiness, goals, corner and gaps.' },
  { href: '/coach/drills', label: 'Drill Library', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'drills exercises techniques practice assign library catalogue',
    hint: 'Drill library and programming.' },
  { href: '/coach/cue-library', label: 'Cue Library', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'cues coaching cues external focus analogy constraint families',
    hint: 'Every cue written into the drill library, searchable in one place. Read-only.' },
  { href: '/coach/constraint-library', label: 'Constraint Library', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'constraints constraint scale levels easier standard harder drill levels',
    hint: 'Every constraint written into a drill scale level, searchable in one place. Read-only.' },
  { href: '/coach/regression-library', label: 'Regression Library', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'regression regressions easier option scale level difficulty band prerequisite drill',
    hint: 'For one drill, what the drill library records about easier options. Read-only.' },
  { href: '/coach/doctrine', label: 'Coach Doctrine', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'doctrine principles rules philosophy how we coach gym method standards written',
    hint: 'The principles and rules this gym coaches by, written by its coaches and admins.' },
  { href: '/coach/visualization', label: 'Guided Visualization', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'visualization imagery shadowboxing scenario opponent ring-cutter script guided session mental',
    hint: 'Read one authored shadowboxing scenario to an athlete, prompt by prompt. Saves nothing.' },
  /* Shipped by the session-loop change (#551) linked from Quick Actions and
     the radar, but never given a door -- the exact orphan
     buildingMapCoverage.test.ts exists to catch, and it did. Room and roles
     read off the page's own paint and gate. */
  { href: '/coach/workout-templates', label: 'Workout Templates', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'workout templates conditioning circuit warmup catalog browse session building blocks',
    hint: 'The template catalog a session is built from — browse and read, assignment stays in the plan.' },
  { href: '/coach/class-plans', label: 'Class plans', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'class plans training track weeks days 8-week ft1 program curriculum template schedule',
    hint: 'The gym’s training tracks, week by week and day by day, each day opening its workout template. Read-only.' },
  { href: '/coach/library', label: 'Library', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'library manual chapter sheet checklist long road fight week weigh-in youth sparring glossary reading',
    hint: 'The gym’s manuals, sheets and checklists, shown as written, with the lines the app shows beside them. Read-only.' },
  { href: '/coach/intelligence', label: 'The Morning Read', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'intelligence digest morning read stalled gaps readiness attendance unreviewed holds',
    hint: 'Seven deterministic reads of your athletes\u2019 records, by urgency. No scores, no predictions.' },
  { href: '/coach/attempt-log', label: 'Attempt Log', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'attempts reps time distance load failures misses edge',
    hint: 'Every attempt, made or missed \u2014 the misses are the point. No comparisons.' },
  { href: '/coach/transfer-check', label: 'Transfer Check', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'transfer false progress practice live sparring holds breaks honesty',
    hint: 'Does what holds in practice hold live? Flags with raw counts, never a verdict.' },
  // Lane PRESS-1b (CAP-G-009): beside the Transfer Check, which reads the same attempts.
  { href: '/coach/pressure-contact-steps', label: 'Practice to Live', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'practice live sparring pressure contact steps context attempts drills controlled',
    hint: 'One measure, context by context, from controlled practice to live sparring. Counts as recorded, never a verdict.' },
  /* roles: ['coach', 'admin'], NOT ADMIN_GATE. Same reasoning as the Floor
     Hours Ledger above: a row here must never advertise a door the page then
     bounces you off. /api/pilot/coach/athlete-intelligence runs a role check
     and then assertActorCanAccessAthlete, which REFUSES platform_owner and
     board by name -- so neither is listed, however broadly they are trusted
     elsewhere. Distinct from 'The Morning Read' above: that is the digest
     across all of a coach's athletes, this is the computed values for ONE. */
  { href: '/coach/athlete-intelligence', label: 'Athlete Intelligence', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'formula outputs computed values shadow engine confidence completeness validation provenance sparring deep track evidence one athlete',
    hint: 'What the formula engine computed for one athlete, and what qualifies it. Read-only \u2014 nothing scores or ranks.' },
  { href: '/coach/intervention-protocols', label: 'Intervention Protocols', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'intervention protocol hypothesis intent exposure supersede retire',
    hint: 'What we intend to do about a problem, written down before we do it.' },
  { href: '/coach/intervention-executions', label: 'The Work', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'intervention execution delivered adherence deviation planned actual stop the work',
    hint: 'What actually got delivered against each protocol — plan frozen, gap visible.' },
  { href: '/coach/intervention-review', label: 'What We Learned', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'intervention review evidence outcome hypothesis learning loop decision counterevidence',
    hint: 'Decision, plan, delivery, evidence, verdict — the whole loop, three honest answers.' },
  { href: '/coach/session-scripts', label: 'Session Plans', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'session script lesson plan block minute run sheet class plan cheat sheet reset protocol',
    hint: 'The plan for a session, block by block. Minutes from the start, not clock times.' },
  // Lane U2-6a: the class screen (Overwatch Q6 = A, room floor; roles copied from the page's own
  // gate, Q8 = A). The label is the page's title, "Class screen" (one name per thing,
  // OD-2026-10-17-001; doorLabelsMatchTitles.test.ts), not the title-case form Q6 proposed.
  { href: '/coach/class', label: 'Class screen', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'class screen run class tonight start session live console gym tv clock today',
    hint: "Today's classes and Start; while a class runs, its live console and the gym TVs." },
  { href: '/coach/development-blocks', label: 'Development Plans', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'development block multi week plan periodization athlete plan training emphasis window macrocycle',
    hint: 'What you intend for one athlete over the next several weeks, in your own words.' },
  { href: '/coach/assessments', label: 'Jump Test and Skill Ratings', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'assessment test jump countermovement cmj broad jump power skill rating rubric 1-5 skill family history',
    hint: "One athlete's jump result and your 1-5 skill ratings, with their own history. Nothing ranked." },
  { href: '/coach/test-day', label: 'Test Day', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'test day quarterly fitness shuttle beep 20-m 20m height growth jump cmj broad group',
    hint: "The group's standing height, jumps and 20-m shuttle for one date, in one save. Heights are staff only." },
  { href: '/coach/mental-skills', label: 'Mental Skills', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'mental skills self-talk cue imagery visualisation visualization athlete log',
    hint: 'An athlete’s self-talk cue and imagery sessions, in their words. Read-only.' },
  /* Lane FLOORCARD, FC-1c: the coach's earned page. Coach only: App Overwatch
     Q1 A puts no gym-admin line on it, and the page admits the coach alone. */
  { href: '/coach/locker', label: 'Locker', room: 'floor', roles: ['coach'],
    keywords: 'locker earned seals milestones recognitions goals reached 1% club one percent athlete what they earned',
    hint: 'What one athlete has earned here, each with what earned it. Read-only.' },
  { href: '/coach/development', label: 'Your Coaching Growth', room: 'floor',
    roles: ['coach', 'admin', 'staff', 'volunteer'],
    keywords: 'coach development goal own growth course clinic workshop training record education topic mentorship professional learning',
    hint: 'Your own coaching goals and the development work you did. Not your certifications -- those live on your credentials page.' },
  { href: '/athlete/development-blocks', label: 'My Development Plan', room: 'floor',
    roles: ['athlete'],
    keywords: 'development block plan my plan coach plan objectives training emphasis weeks',
    hint: 'What your coach is working on with you over the next several weeks, in their words.' },
  { href: '/athlete/mental-skills', label: 'Mental Skills', room: 'floor',
    roles: ['athlete'],
    keywords: 'mental skills self-talk cue imagery visualisation visualization rehearsal mindset focus',
    hint: 'Your self-talk cue and short imagery sessions.' },
  // Lane FLOORCARD, FC-1b. Label and path are EARNED_PAGE_NAME and _SLUG (components/EarnedItemsCard.tsx); a test holds them equal.
  { href: '/athlete/locker', label: 'Locker', room: 'floor',
    roles: ['athlete'],
    keywords: 'locker earned seals milestones recognitions goals reached 1% club one percent what I earned',
    hint: 'What you have earned here, each with what earned it. Nothing ranked.' },
  { href: '/coach/behavior-standards', label: 'Standards', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'behavior standards conduct recognition expectations concern safeguarding discipline',
    hint: 'What the gym expects \u2014 recognition when met, safeguarding when not.' },
  { href: '/coach/floor-groups', label: "Today's Floor", room: 'floor', roles: ['coach', 'admin'],
    keywords: 'floor groups stations circuit rotation small groups who showed up split room',
    hint: 'The room split for whoever showed up \u2014 circuits or small groups, today only.' },
  { href: '/coach/one-percent-club', label: '1% Club', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'one percent club leadership pathway nomination vote milestone recognition',
    hint: 'Nominate, vote, and see who has been confirmed \u2014 majority vote, always.' },
  { href: '/coach/credentials', label: 'My Credentials', room: 'floor', roles: ['coach', 'admin', 'staff', 'volunteer'],
    keywords: 'safesport certification background check cpr first aid credential upload document',
    hint: 'Upload your own certification documents \u2014 an admin verifies before status shows current.' },
  { href: '/rabbit-holes', label: 'Rabbit Holes', room: 'floor', roles: ['coach', 'admin'],
    keywords: 'lessons tangents deep dives notes anchors',
    hint: 'The tangents worth following, anchored to where they came up.' },
  /* Not OPEN, and never truly was: the page itself is RoleSessionGate
     ['admin', 'platform_owner'], so the OPEN row advertised a door that
     bounces every other role -- the exact defect the night-room block below
     records, called out by the same audit. The roles now read off the page's
     own gate (Operations V1, 2026-08-21). */
  { href: '/retro-lab', label: 'Retro Lab', room: 'floor', roles: ADMIN_GATE,
    keywords: 'retrospective experiment lab' },

  // ----------------------------------------------------------------- board --
  /* The board room, though an admin does the appointing: the DNA sheet gives
     the board room "seat workspaces", the page's own eyebrow reads GOVERNANCE,
     and it holds no athlete detail at all. Unlike /profile -- open to
     everybody, and therefore an office record -- this door is admin/board
     only, so it does not put the board room in a coach's corridor. */
  { href: '/admin/board-seats', label: 'Board Seats', room: 'board', roles: ['admin', 'board'],
    keywords: 'seats appointments governance officers' },
  { href: '/board', label: 'Board Hub', room: 'board', roles: BOARD_GATE,
    keywords: 'governance seats directory board hub',
    hint: 'Seat directory and governance control surface.' },
  { href: '/board/president', label: 'President Workspace', room: 'board', roles: BOARD_GATE, seat: 'president', keywords: 'seat officer' },
  { href: '/board/chair', label: 'Board Chair Workspace', room: 'board', roles: BOARD_GATE, seat: 'chair', keywords: 'seat officer' },
  { href: '/board/vice-chair', label: 'Vice Chair Workspace', room: 'board', roles: BOARD_GATE, seat: 'vice-chair', keywords: 'seat officer' },
  { href: '/board/treasurer', label: 'Treasurer Workspace', room: 'board', roles: BOARD_GATE, seat: 'treasurer',
    keywords: 'seat officer finance budget funds' },
  { href: '/board/secretary', label: 'Secretary Workspace', room: 'board', roles: BOARD_GATE, seat: 'secretary',
    keywords: 'seat officer minutes records' },
  { href: '/board/safety-director', label: 'Program & Safety Director Workspace', room: 'board', roles: BOARD_GATE, seat: 'safety-director',
    keywords: 'seat officer safety welfare' },
  { href: '/board/community-director', label: 'Community & Development Director Workspace', room: 'board', roles: BOARD_GATE, seat: 'community-director',
    keywords: 'seat officer outreach community' },
  { href: '/board/at-large', label: 'Director-at-Large Workspace', room: 'board', roles: BOARD_GATE, seat: 'at-large', keywords: 'seat officer' },
  /* Board, not clinic. Both pages are BoardRoleGate-only, both are headed
     "Board Workspace", and both are counts with a minimum cohort size and no
     name, case or detail -- "aggregate only", which is the board room's whole
     definition. Working the ladder is the admin's job and lives in the clinic;
     watching the totals is governance. (compliance-monitoring still carries a
     stale comment calling itself the clinic room while painting .room--board:
     a page edit, for whoever owns that file.) */
  { href: '/board/compliance-monitoring', label: 'Hand-Filed Compliance Register', room: 'board',
    roles: ['board'], keywords: 'compliance register hand-filed monitoring governance' },
  { href: '/board/escalation-monitoring', label: 'Escalation Ladder', room: 'board',
    roles: ['board'], keywords: 'escalation ladder safety open severity counts' },
  /* Board for the same reason as the two above: aggregate counts, a cohort
     floor, no name and no record, headed "Board Workspace". `roles` is
     'board' alone and NOT BOARD_GATE, which is narrower than the room's other
     doors on purpose -- the three routes behind this page gate on ['board']
     only, and volunteer-summary/route.test.ts pins that a platform_owner is
     refused. Advertising it to the platform owner would be a door onto a page
     whose every figure is a 403, which is the exact defect the header note
     warns this list can create. */
  { href: '/board/aggregates', label: 'Program Aggregates', room: 'board',
    roles: ['board'],
    keywords: 'volunteers external competition wrestling league seasons entries counts aggregate',
    hint: 'Volunteer, external competition and wrestling league counts.' },

  // ------------------------------------------------------------------ file --
  /* Stage 4 of the knowledge pipeline, so it stands where the other stages
     do. DevelopmentPipelineBanner runs research -> evidence -> knowledge-graph
     -> simulator -> audit, and every one of those is the file room. The page
     reads no gym record and touches no athlete: it is a front-end sandbox for
     what-ifs, which is archive work, not floor work. The page still paints
     .room--office and needs the matching edit (buildingMapRooms.test.ts flagged this
     as PAGE_IS_WRONG until it was removed 2026-10-02). */
  /* OPERATIONS V1 (owner decision, 2026-08-21): the lab doors leave ordinary
     navigation. /simulator and /knowledge-graph are development-lab surfaces, not anybody's
     operational day, so only the admin desks keep them in a corridor or a
     catalog. Visibility only, per the header note: the pages are unchanged
     and ungated, every one stays reachable by URL, and the data behind each
     is guarded by its own API checks (verified by audit). Hiding these rows
     protects nothing, and that is fine -- that was never their job. */
  { href: '/simulator', label: 'Validation Sandbox', room: 'file', roles: ADMIN_GATE,
    keywords: 'scenario model what-if simulate' },
  { href: '/research', label: 'Research Inbox', room: 'file', roles: RESEARCH_GATE,
    keywords: 'research intake requirements gaps evidence labels' },
  { href: '/research/chat', label: 'The Library', room: 'file', roles: RESEARCH_GATE,
    keywords: 'ask research question chat' },
  { href: '/research/review', label: 'Submission Review', room: 'file', roles: ADMIN_GATE,
    keywords: 'submission review responsive partially responsive not responsive duplicate applicability curator' },
  { href: '/evidence', label: 'Evidence Review Queue', room: 'file', roles: ADMIN_GATE,
    keywords: 'shadow evidence sources citations provenance' },
  /* ADMIN_GATE, not OPEN: the Operations V1 lab narrowing recorded at the
     /simulator entry above. */
  { href: '/knowledge-graph', label: 'Concept Relationship Map', room: 'file', roles: ADMIN_GATE,
    keywords: 'concepts relationships map observations findings lessons' },
  { href: '/audit', label: 'Audit Trace', room: 'file', roles: ['admin', 'coach'],
    keywords: 'audit log ledger trace continuity history immutable',
    hint: 'The continuity ledger — what happened and who did it.' },

  // ---------------------------------------------------------------- clinic --
  /* The admin safeguarding cluster stands in the clinic, not at the front
     desk. Every one of these pages already paints .room--clinic; the map said
     office, so the catalog filed the safety queues under records while the
     wall came up green. The DNA sheet gives the clinic "medical clearance,
     holds, compliance, safeguarding", which is what these queues are --
     consent audits and waiver compliance included, because what they audit is
     whether a child may train, not whether a form is tidy.

     Feedback Triage is here for the same reason and is the closest call in the
     cluster: most of what arrives is an opinion about the gym. But the page
     opens with the submissions where "an athlete wrote about being hurt,
     frightened, or not wanting to be here", and a surface whose first screen
     is a disclosure is not front-desk work. */
  { href: '/admin/feedback', label: 'Feedback Triage', room: 'clinic', roles: ADMIN_GATE,
    keywords: 'tell us box submissions triage inbox' },
  { href: '/admin/safety-flags', label: 'Safety Flags', room: 'clinic', roles: ['coach', 'admin'],
    keywords: 'safety flags open queue severity resolve blocking advisory',
    hint: 'Every open safety flag, worst first. Resolving requires a note.' },
  { href: '/admin/escalations', label: 'Escalations', room: 'clinic', roles: ['admin', 'coach'],
    keywords: 'safety red flag near miss pain report escalation queue safeguarding',
    hint: 'Safety, near-miss, and pain-report escalations — the only place they surface.' },
  /* No door for /admin/safety-escalations: the page is a redirect() to the
     queue above, and a second door listed one queue twice (lane U2, audit
     UX-A A-13). The route stays for old bookmarks. */
  { href: '/admin/athlete-consent', label: 'Media Consent Audit', room: 'clinic', roles: ['admin', 'coach'],
    keywords: 'guardian photo video consent audit safeguarding record paper form',
    hint: 'Which athletes have full guardian consent for photo/video use, and where a signed paper form is recorded.' },
  { href: '/admin/waiver-status', label: 'Waiver Compliance', room: 'clinic', roles: ['admin'],
    keywords: 'waiver consent audit compliance general medical travel missing',
    hint: 'Which athletes are missing a signed general/medical/travel/media waiver.' },
  { href: '/admin/safety-review', label: 'Safety Review', room: 'clinic', roles: ['admin'],
    keywords: 'safety rollup holds gates escalations compliance violations review',
    hint: 'Everything open right now across holds, gates, escalations, and compliance.' },
  { href: '/admin/video-compliance', label: 'Video Compliance Review', room: 'clinic', roles: ['admin'],
    keywords: 'publication compliance approve reject request changes video safeguarding' },
  { href: '/coach/sports-medicine', label: 'Clearance Board', room: 'clinic', roles: ['coach', 'admin'],
    keywords: 'medical injury concussion clearance return-to-training physio holds cleared restricted board clinic',
    hint: 'Clearance status and active holds for your roster — what the athlete reads, nothing more.' },
  { href: '/coach/athlete-safety', label: 'Athlete Safety', room: 'clinic', roles: ['coach', 'admin'],
    keywords: 'injury injuries sprain strain fracture cut head time lost return reported clinician usa boxing medical restriction affidavit knockout release physician lbc sparring family',
    hint: "Record what an athlete, parent, coach or clinician reported about an injury, and link its hold or return plan. Record a USA Boxing medical restriction, the date the physician's release was signed, and the LBC date." },
  { href: '/coach/usa-boxing', label: 'USA Boxing and Physicals', room: 'clinic', roles: ['coach', 'admin'],
    keywords: 'usa boxing membership member id status expiry passbook masters professional physical exam signer md do np pa cleared fit to box rescinded eye exam ekg commission',
    hint: "Record a member's USA Boxing membership (type, member id, status, expiry, passbook) and their physicals as the form prints them. The app stores the details, never the form." },
  // Sparring Record, Sparring Caps and Athlete Limits are one page now (lane
  // AS-5, S2-3 A), in the clinic (#2131 QR2 = A). The three doors' words are kept.
  { href: '/coach/sparring-exposure', label: 'Sparring and Limits', room: 'clinic', roles: ['coach', 'admin'],
    keywords: 'sparring exposure head contact time under impact rounds stop rule after sparring presentation'
      + ' cap caps limit contact stage open controlled hard sessions week youth'
      + ' limits minor child heat exposure minutes weight cut percent body weight supervision coach-set',
    hint: 'What you saw in a sparring segment, for one athlete. Counts only, no score; shows the coach-set cap and warns when a segment goes over it.'
      + ' Set each athlete\'s highest sparring stage and most hard or open sessions in 7 days, and their heat exposure, weight-cut and supervision limits.'
      + ' The app never picks one; the coach decides.' },
  { href: '/admin/compliance-center', label: 'Compliance Center', room: 'clinic', roles: ['admin'],
    keywords: 'compliance safeguarding policy certification safety' },

  // ----------------------------------------------------------------- night --
  /* Both of these were `roles: OPEN`, which is the one thing the header of this
     file says a row must never be: a door the corridor advertises and the page
     then bounces you off. Neither is ungated. /shadow refuses any role outside
     SHADOW_CHAT_ROLES in place, and /shadow/scout redirects anyone outside its
     own admin check -- so a board member was shown an After Hours room holding
     two doors, and both of them bounce that role.

     That is not only a courtesy bug. ROOM-PURPOSE-DNA.md lists "Ask SHADOW
     chat" first under the board room's FORBIDDEN, and its own checklist asks
     "Does board show chat? YES -> delete". The audiences below are read off
     the two guards; hiding the rows does not gate anything, and the guards
     remain the authority. */
  { href: '/shadow', label: 'Shadow', room: 'night', roles: MEMBER_GATE,
    refusesInPlace: true,
    keywords: 'layer 20 shadow refusal ai assistant research needed',
    hint: 'Layer 20 — asks, and refuses when it should.' },
  { href: '/shadow/scout', label: 'Shadow Scout', room: 'night', roles: SCOUT_GATE,
    keywords: 'scout discover shadow' },
  { href: '/admin/shadow', label: 'SHADOW Admin Console', room: 'night', roles: ADMIN_GATE,
    keywords: 'shadow admin intake metrics feedback moderation' },
];

/** The rooms, in the order a corridor should present them. */
export const ROOM_ORDER: readonly Room[] = ['office', 'floor', 'board', 'file', 'clinic', 'teach', 'night'];

export const ROOM_LABEL: Record<Room, string> = {
  office: 'Front Office',
  floor: 'Gym Floor',
  board: 'Board Room',
  file: 'File Room',
  clinic: 'Clinic',
  teach: 'Teach Shadow',
  night: 'After Hours',
};

/** One line describing what each room is for, shown in the corridor. */
export const ROOM_BLURB: Record<Room, string> = {
  office: 'Admin, records, families, operations.',
  floor: 'Training, schedule, queues, film.',
  board: 'Governance and the eight seats.',
  file: 'Research, evidence, the ledger.',
  clinic: 'Medical clearance and compliance.',
  teach: 'Teaching Shadow to recognise boxing. Not athlete training.',
  night: 'Shadow, and anything after hours.',
};

/**
 * Who is looking, beyond the role. Pass it, and a board seat door shows only to
 * a session that may open that seat (resolveBoardSeatAccess: a seat the member
 * holds, any seat for an oversight seat, every seat for the platform owner).
 * Leave it out and seat doors show by role alone, as before AS-4, until each
 * menu passes its session (4c).
 */
export interface DoorViewer {
  /**
   * Every seat the board member holds, as the seat pages read them
   * (BoardRoleGate's useBoardSession().seats). A small board doubles up, and a
   * member with two seats opens both, so the landing seat alone is not enough.
   */
  boardSeats?: readonly BoardSeatSlug[] | null;
}

/**
 * Doors a session may see. Advisory only — see the note at the top of the file.
 * A null session sees only OPEN surfaces.
 */
export function visibleDoors(role: ClubRole | null, viewer?: DoorViewer): Door[] {
  return BUILDING.filter((d) => {
    if (role && d.menuHiddenFor?.includes(role)) return false;
    if (d.roles === OPEN) return true;
    if (!role) return false;
    // platform_owner is broader in breadth but NARROWER in depth (see
    // roleRoutes.ts) — so it is not a wildcard here either. It sees a door only
    // when that door names it.
    if (!d.roles.includes(role)) return false;
    if (d.seat && viewer && (role === 'board' || role === 'platform_owner')) {
      return resolveBoardSeatAccess({ role, seats: viewer.boardSeats ?? [], seat: d.seat }).allowed;
    }
    return true;
  });
}

/** Doors grouped by room, preserving ROOM_ORDER and dropping empty rooms. */
export function doorsByRoom(role: ClubRole | null): Array<{ room: Room; doors: Door[] }> {
  const visible = visibleDoors(role);
  return ROOM_ORDER
    .map((room) => ({ room, doors: visible.filter((d) => d.room === room) }))
    .filter((g) => g.doors.length > 0);
}

/**
 * Rank doors against a query. Subsequence match on label first (so "wtmpl"
 * finds "Workout Templates"), then keywords, then href. Exact prefix wins.
 * Returns every door when the query is empty, so the catalog opens as a browse.
 *
 * `roomNameOf`, when given, names the room a door is in as Search shows it
 * (the gym's name where it has one; lane W4-9, RN-2). A door whose room's
 * shown name contains the query is found below every match on the door's own
 * words (Overwatch's Q-E A on #2212: "a low-ranked match on the room's shown
 * name"). An old room name is not matched (OW27-41 A), unless a door's own
 * keywords already hold it.
 *
 * `labelOf`, when given, is the label the menus show for a door (the gym's
 * name for a door that is a card, lane W4-9 RN-3), scored in place of the
 * door's own label, so Search matches the name shown and not the old one
 * (OW27-41 A).
 */
export function searchDoors(
  role: ClubRole | null,
  query: string,
  roomNameOf?: (href: string) => string | null,
  labelOf?: (door: Door) => string,
): Door[] {
  const visible = visibleDoors(role);
  const q = query.trim().toLowerCase();
  if (!q) return visible;

  const scored: Array<{ door: Door; score: number }> = [];
  for (const door of visible) {
    const label = (labelOf ? labelOf(door) : door.label).toLowerCase();
    const hay = `${label} ${door.keywords ?? ''} ${door.href}`.toLowerCase();

    let score = -1;
    if (label.startsWith(q)) score = 100;
    else if (label.includes(q)) score = 80;
    else if (hay.includes(q)) score = 60;
    else if (isSubsequence(q, label)) score = 40;
    else if (isSubsequence(q, hay)) score = 20;
    else if (roomNameOf?.(door.href)?.toLowerCase().includes(q)) score = 10;

    if (score >= 0) {
      // Shorter labels win ties: "Shadow" should outrank "Shadow Console".
      scored.push({ door, score: score - label.length * 0.01 });
    }
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.door);
}

/** Does every character of `needle` appear in `hay`, in order? */
function isSubsequence(needle: string, hay: string): boolean {
  let i = 0;
  for (const ch of hay) {
    if (ch === needle[i]) i++;
    if (i === needle.length) return true;
  }
  return needle.length === 0;
}

/** The door matching a pathname exactly, else the longest matching prefix. */
export function doorForPath(pathname: string): Door | null {
  let best: Door | null = null;
  for (const d of BUILDING) {
    if (d.href === pathname) return d;
    if (pathname.startsWith(d.href + '/') && (!best || d.href.length > best.href.length)) {
      best = d;
    }
  }
  return best;
}

/* ==========================================================================
   WHERE AN EASTER EGG MAY STAND

   docs/shadow-ui/ROOM-PURPOSE-DNA.md answers "Easter eggs?" for the six rooms
   that existed when it was written, and the answer is only twice yes: the gym
   floor is their PRIMARY HOME, and the front office takes them as chalk,
   notices and photographs. The other four say NEVER in capitals -- board,
   file, clinic, and after hours on a deny.

   TEACH SHADOW HAS NO ENTRY IN THAT DOCUMENT because it is newer, and it is
   not listed below. That is the default answering rather than an omission:
   the surfaces there are a coach deciding what the recognizer has been shown
   too little of, and a flourish on one would sit beside a figure somebody is
   about to act on. If the owner wants eggs there, the DNA document is where
   that decision belongs, and this list follows it. docs/shadow-ui/EGGS-LOAD-FIRST-12.md says the same thing from the
   other end: "Never load onto: board, file, clinic, shadow deny."

   This matters here rather than only in the pages because the two components
   that carry eggs -- the card catalog's bell and the gym's noticing lines --
   are mounted by the global header on EVERY route, with no idea which room
   they are standing in. One predicate, read from the room, is what keeps a
   flourish out of a governance screen and a clinic.
   ========================================================================== */

/** The two rooms whose DNA permits an easter egg. */
export const EGG_ROOMS: readonly Room[] = ['office', 'floor'];

export function roomAllowsEggs(room: Room | null | undefined): boolean {
  return room !== null && room !== undefined && EGG_ROOMS.includes(room);
}

/**
 * May the surface at this path carry an egg?
 *
 * A path with no door answers NO, deliberately. Five of the seven rooms forbid
 * eggs outright, so "somewhere the map has never heard of" is much more likely
 * to be one of those than one of the two that allow them; and the cost of the
 * two answers is not symmetric — a missing flourish is nothing, a joke in a
 * clinic is the thing the DNA is written to prevent.
 */
export function pathAllowsEggs(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return roomAllowsEggs(doorForPath(pathname)?.room);
}

/**
 * Is this session standing on a door that refuses it WHERE IT STANDS?
 *
 * True only for a door marked `refusesInPlace` whose audience excludes the
 * session's role — i.e. the session is reading a refusal, not a surface. The
 * global session bar goes minimal on that answer so the refusal screen is the
 * title, the body, and the two ways out, and nothing else (P0.2).
 *
 * Advisory, like every other use of `roles` in this file: a wrong answer here
 * costs a header, never a permission. A signed-out visitor is false — the bar
 * is already minimal for them by its own pre-auth branch.
 */
export function isRefusalSurface(
  role: ClubRole | null,
  pathname: string | null | undefined,
): boolean {
  if (!role || !pathname) return false;
  const door = doorForPath(pathname);
  if (!door?.refusesInPlace || door.roles === OPEN) return false;
  return !door.roles.includes(role);
}
