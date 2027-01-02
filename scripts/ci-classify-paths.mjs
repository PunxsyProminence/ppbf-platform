import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const startsWithAny = (file, prefixes) =>
  prefixes.some((prefix) => file.startsWith(prefix));

const directComponentName = (file) => {
  const prefix = 'apps/web/components/';
  if (!file.startsWith(prefix)) return '';
  const name = file.slice(prefix.length);
  return name.includes('/') ? '' : name;
};

/* Documentation, by the exact rule `docsOnly` below has always used, lifted
   into a named predicate so the unclassified-path list cannot drift from it.
   The list needs it: a diff of forty documentation files plus one server
   module should report the ONE module as unrecognised code, not all
   forty-one. Commit 814a5263 on `main` is precisely that shape -- 47 files
   under docs/capabilities/modules/ and a single .test.ts. */
const isDocumentationPath = (file) =>
  file.startsWith('docs/') || file.endsWith('.md');

/* THE REFERENCE DATA THE SEEDING SUITES LOAD. The embedded-Postgres suites
   load the committed rows of apps/web/seed-data/ into the real schema -- the
   reference datasets through the content-import core
   (src/testing/referenceContentFixture.ts: drillLibraryV3, multidiscipline,
   competenceCohorts, workoutTemplates, sessionScriptsTransfer,
   seedCreatedByRole and the contentImport* suites) and, for
   shadow-research/2026-08-07, scripts/import-shadow-research.pg.test.ts -- so
   an edited CSV is an edit to what those suites prove. The whole folder is
   matched, not those suites' subfolders, so a new package is covered the day
   it lands. A row that breaks a CHECK constraint or a foreign key is refused
   by the schema, and only those suites apply one: `npm test` excludes every
   .pg suite. Before this predicate a PR carrying only seed data classified
   `unknown_code` and ran none of them -- the exact shape a content hand-off
   arrives in.

   Documentation under the folder is left out by the same rule `docsOnly`
   uses. A README there loads into nothing, and matching it would cost more
   than a wasted run: carried alongside unrecognised code it would turn
   `unknownCode` off and hide the path the report exists to name. */
const isSeedDataPath = (file) =>
  file.startsWith('apps/web/seed-data/') && !isDocumentationPath(file);

/* THE SEED LOADER. Since IMP-10 every reference dataset loads through ONE
   loader: the content-import core, run by its CLI, which asserts its write
   target before connecting; the pg suites load the committed files through
   the same code via their fixture. A PR that changes only the loader changes
   what every seeding suite proves, so it runs them. The core and the CLI sit
   under prefixes isMigrationPath already matches (apps/web/src/server/pilot/,
   apps/web/scripts/pilot-); they are named here so narrowing either prefix
   cannot silently drop the loader. The write-target guard and the fixture
   matched no predicate before, so a change to either ran no pg suite -- the
   shape the retired apps/web/scripts/seed-*.mjs loaders had too.

   One hop further down, the same miss: the fixture builds every seeding
   suite's database through scripts/lib/full-schema.mjs, which applies the
   migrations in the order scripts/migration-apply-order.mjs reads, so an
   edit to either (a dropped or reordered migration) changes what all of
   those suites prove -- and matched no predicate. And the contentImport*
   suites compare the engine with the retired loaders' frozen output
   (src/testing/legacyLoaderGolden.ts and its legacyLoaderGoldenData/), so an
   edit there changes what the canonicaliser guard proves. */
const isSeedLoaderPath = (file) =>
  startsWithAny(file, [
    'apps/web/src/server/pilot/contentImport/',
    'apps/web/scripts/pilot-content-import.ts',
    'apps/web/scripts/lib/postgres-write-target.',
    'apps/web/src/testing/referenceContentFixture.ts',
    'apps/web/scripts/lib/full-schema.',
    'apps/web/scripts/migration-apply-order.',
    'apps/web/src/testing/legacyLoaderGolden',
  ]);

/* WHAT THE PG SUITES IMPORT FROM OUTSIDE THE PREFIXES BELOW (F-039). The
   suites reach these through their import graph -- gymTime.ts alone is under
   210 of them -- and none of them matched a predicate, so a PR changing only
   one of them ran no pg suite. Exact paths, not their folders: src/lib/,
   src/shared/ and lib/ are mostly client code, and matching the folders would
   put a ~35-minute pg run on PRs no suite can see.

   The list is checked, not trusted: ciClassifierScopeContract.test.ts walks
   every .pg.test.ts suite's imports and fails naming any file it reaches that
   this predicate misses, so a suite that starts importing a new shared file
   reds that test until the file is added here. It also fails on an entry here
   that no longer exists. */
export const PG_SUITE_DEPENDENCIES = [
  'apps/web/app/board/boardWorkspaceConfig.ts',
  // parentResources.ts (PH-11) checks internal links against the building map.
  'apps/web/components/buildingMap.ts',
  'apps/web/components/drills/drillDetailView.ts',
  // The Work's drill-and-days requests; the option suite sends them through the route (slice 10).
  'apps/web/components/executionDeliveryRequest.ts',
  'apps/web/components/operationsAccess.ts',
  'apps/web/components/roleRoutes.ts',
  // DOC-154 sheets 3-4 (lane PL2); yrContentPackage.pg.test.ts builds lane YR's row with its withoutSheets.
  'apps/web/scripts/doc154-weigh-in-sheets-load.mjs',
  // The Room Map rooms' defaults; roomNames.pg.test.ts reaches it through src/shared/roomNames.ts (lane W4-9, RN-1b).
  'apps/web/components/roomPlaces.ts',
  'apps/web/lib/calendarDay.ts',
  'apps/web/lib/feedbackWording.ts',
  // The upload route checks the page's recording id against its shape (FILMCAP-1 PR b).
  'apps/web/lib/uploadId.ts',
  // libraryIntakeRecovery.pg.test.ts (L54) drives the intake client against the routes.
  'apps/web/src/client/libraryTextIntake.ts',
  'apps/web/src/lib/drillAdoptionReadiness.ts',
  'apps/web/src/lib/drillCueRule.ts',
  'apps/web/src/lib/drillFloorValidation.ts',
  'apps/web/src/lib/drillLevels.ts',
  'apps/web/src/lib/drillPresentation.ts',
  'apps/web/src/lib/groundingClaimTags.ts',
  'apps/web/src/lib/gymTime.ts',
  // The age rule (lane AS-10): wallDisplay.ts re-exports it, and the guardian,
  // minor-limit and consent suites run through it.
  'apps/web/src/lib/minorAge.ts',
  'apps/web/src/lib/sessionScriptWords.ts',
  // The order a template's steps are issued and planned in; workoutTemplates.ts re-exports it and the
  // issue and session-script pg suites run through it (lane STEPWORDS-1, 3A-F6).
  'apps/web/src/lib/templateIssueOrder.ts',
  'apps/web/src/shared/achievementPaths.ts',
  'apps/web/src/shared/adultPathwayStages.ts',
  'apps/web/src/shared/coachDevelopment.ts',
  'apps/web/src/shared/coachDisplayName.ts',
  // Who may have an email alert switch; emailAlertSwitches.pg.test.ts reaches it through emailAlertSwitches.ts (lane W4-1, EM-1b).
  'apps/web/src/shared/emailAlerts.ts',
  'apps/web/src/shared/enjoyment.ts',
  // Exact decimals at a boundary; nutritionRecoveryRules.ts and athleteBodyMass.ts import it, so the rules-loader and body-mass pg suites reach it (PR #2977 round 2).
  'apps/web/src/shared/exactDecimal.ts',
  // The option check the writer and the live console share; interventionExecutions.ts imports it, so the execution pg suites reach it (slice 10, Overwatch 8284023740).
  'apps/web/src/shared/executionOption.ts',
  // The fatigue words; wellnessScales.ts imports it, so the check-in pg suites reach it (NUTRI-1 PR 11b).
  'apps/web/src/shared/fatigueAnchors.ts',
  // The words that are no guardian's name; guardianRecordedNames.ts imports it, so its pg suite reaches it (lane PEOPLE-GUARDIAN-NAME).
  'apps/web/src/shared/guardianRoleWords.ts',
  // goodNights.pg.test.ts reaches it through goodNights.ts: which program is running.
  'apps/web/src/shared/gymWear.ts',
  // The food and supplements log's limits; athleteNutritionLogs.ts imports it, so its pg suite reaches it (NUTRI-1 PR 7).
  'apps/web/src/shared/nutritionLogLimits.ts',
  // The sleep band resolution the rules use; the athlete's own plan read (athleteNutritionTargets.ts) imports it, so its pg suite reaches it (NUTRI-2 N2-11a).
  'apps/web/src/shared/nutritionRecoveryBands.ts',
  // The recovery-rule keys; nutritionRecoverySettings.ts imports it, so its pg suite reaches it (NUTRI-2 N2-6b).
  'apps/web/src/shared/nutritionRecoveryRuleKeys.ts',
  // The sourced values (UNPLANNED_LOSS and the rest); the rules engine reads one, and the settings module imports the engine, so its pg suite reaches it (NUTRI-2 N2-8a part 1).
  'apps/web/src/shared/nutritionRecoverySources.ts',
  'apps/web/src/shared/organizationProfile.ts',
  'apps/web/src/shared/painNote.ts',
  'apps/web/src/shared/painScoreLabel.ts',
  'apps/web/src/shared/parentObservations.ts',
  // The rule nameForFamilies.pg.test.ts proves through the confirm route (FAMILY-NAME-1 PR b).
  'apps/web/src/shared/nameForFamilies.ts',
  'apps/web/src/shared/pilotRoleRouting.ts',
  'apps/web/src/shared/researchClassification.ts',
  'apps/web/src/shared/researchProvenance.ts',
  'apps/web/src/shared/researchQuestionKey.ts',
  // The renamable names and the name rule; roomNames.pg.test.ts reaches it through roomNames.ts (lane W4-9, RN-1b).
  'apps/web/src/shared/roomNames.ts',
  // The session-log word limit and scale; athleteSessionLogs.ts imports it, so its pg suite reaches it (NUTRI-1 PR 5b).
  'apps/web/src/shared/sessionLogScale.ts',
  'apps/web/src/shared/sessionNoteSemantics.ts',
  'apps/web/src/shared/sessionTypes.ts',
  'apps/web/src/shared/shadowChatLimits.ts',
  'apps/web/src/shared/sparringSymptoms.ts',
  'apps/web/src/shared/staffDisplayName.ts',
  'apps/web/src/shared/staffListNames.ts',
  // The gym tablet idle choices; tabletIdlePolicy.pg.test.ts reaches it through tabletIdlePolicy.ts (lane U1, AS2).
  'apps/web/src/shared/tabletIdle.ts',
  // The scheduler route repeats a class weekly with it; athleteSelfDeletionMark.pg.test.ts imports that route.
  'apps/web/src/shared/weeklyClassDates.ts',
  'apps/web/src/shared/wellnessScales.ts',
  'apps/web/src/testing/captureFixture.ts',
  'apps/web/src/testing/organizationProfileFixtures.ts',
  // The two gyms both gym isolation suites run over (GYM-2 steps 1a and 1b).
  'apps/web/src/testing/twoGyms.ts',
];

const isMigrationPath = (file) =>
  isSeedDataPath(file) ||
  isSeedLoaderPath(file) ||
  PG_SUITE_DEPENDENCIES.includes(file) ||
  startsWithAny(file, [
    'infra/azure/',
    'apps/web/src/server/pilot/',
    /* The route handlers. Many .pg.test.ts suites drive them against a real
       database (interventionEvidence.pg.test.ts "through the routes", the
       retention and deletion suites, ...), so a change to a route file alone
       changes what they prove -- and until #1482 item 7 it ran none of them:
       src/server/pilot/ was matched and app/api/ was not, so a PR touching
       only a route went to CI with the PostgreSQL suite skipped. */
    'apps/web/app/api/',
    'apps/web/scripts/pilot-',
    /* The account cleanup's read and retire statements live here, not in the
       pilot-cleanup-accounts.mjs runner the prefix above matches, and
       accountCleanupSql.pg.test.ts is what runs them. */
    'apps/web/scripts/lib/account-cleanup-plan.',
    /* The suite runner, and the embedded server and janitor every suite
       starts. An edit to any of them changes how all of them run, and none
       matched before. */
    'apps/web/scripts/run-migration-suites.',
    'apps/web/scripts/test-embedded-pg-',
  ]) ||
  /* A migration suite itself, wherever it lives. Two sit under
     apps/web/scripts/ outside the prefixes above, so an edit to one could not
     run itself. */
  file.endsWith('.pg.test.ts') ||
  [
    'apps/web/package.json',
    'package.json',
    '.github/workflows/apply-migrations.yml',
  ].includes(file);

const isBoardE2ePath = (file) => {
  const component = directComponentName(file);
  return (
    startsWithAny(file, [
      'apps/web/app/board/',
      'apps/web/app/api/pilot/board/',
      'apps/web/components/roleSession',
      'apps/web/src/shared/pilotRoleRouting',
      'apps/web/src/server/pilot/auth',
      'apps/web/src/server/pilot/board',
      /* The suite's own spec. The other four journey predicates match the
         spec they run; this one was the last that did not, so an edit to
         board-governance.spec.ts could not run itself. The homepage case was
         fixed in #555 and the board case was missed in the same pass -- the
         assertion block that caught it stopped at four. */
      'apps/web/e2e/board-governance',
      /* The sign-in door. Every one of this suite's three tests is an
         unauthenticated redirect check that lands on /login and asserts the
         'Sign In' h1 is visible (it read 'The Bell' until FAM-15, Jason's
         Q3 "A: Sign In", #2146), and SignInPanel is the only thing that
         renders it. So the front door is a surface this suite covers, and it
         reached only the homepage and signed-in predicates before. Narrower
         than isSignedInJourneyPath on purpose: this suite never signs in, so
         the session gate and server auth module are not surfaces it touches. */
      'apps/web/app/login/',
      'apps/web/components/SignInPanel',
      /* WorkAxis is the foot SignInPanel renders on /login, so this
         suite's sign-in door walks it (lane N8-02). */
      'apps/web/components/WorkAxis',
      /* THE SHARED CHASSIS. board-governance.spec.ts drives a board session
         through the same session bar and standalone band every other role
         uses, so a change to either is a change to what this suite walks
         through -- and `board` is a role those components make decisions
         about. The Operations restriction is the case that exposed the gap:
         it removed a control from the board role's bar and put `board` on the
         refused side, and this predicate matched none of it, so the board
         journey stayed skipped on the exact commit that changed it. Same
         class of miss the comment above records for this predicate's own
         spec. Still narrower than isSignedInJourneyPath: the session gate and
         the server auth module are not surfaces a suite that never signs in
         touches. */
      'apps/web/components/GlobalRoleHeader',
      'apps/web/components/RoleStandaloneView',
    ]) || component.includes('Board')
  );
};

const isHomepageE2ePath = (file) => {
  const component = directComponentName(file);
  return (
    startsWithAny(file, [
      'apps/web/app/page.',
      'apps/web/app/globals.css',
      'design-system/',
      'apps/web/components/roleSession',
      'apps/web/src/shared/pilotRoleRouting',
      /* The suite's own spec. Every other journey predicate matches the spec
         it runs; this one did not, so an edit to public-homepage.spec.ts
         could not run itself -- the suite stayed skipped on the exact commit
         that changed what it asserts. */
      'apps/web/e2e/public-homepage',
      /* The sign-in door. public-homepage.spec.ts opens /login and asserts on
         the methods it offers, so SignInPanel and its route are surfaces this
         suite covers -- they were reachable only through the three SIGNED-IN
         predicates, which do not run this one. A change to the front door
         went out with the homepage journey skipped. Deliberately narrower
         than isSignedInJourneyPath: the rest of that plumbing (the page
         guard, the session gate, the server auth module) is not something an
         unauthenticated visitor's journey touches. */
      'apps/web/app/login/',
      'apps/web/components/SignInPanel',
      /* WorkAxis is the foot SignInPanel renders on /login, so this
         suite's sign-in door walks it (lane N8-02). */
      'apps/web/components/WorkAxis',
      /* THE ROUTES THIS SUITE ASSERTS ARE CLOSED. public-homepage.spec.ts
         ends on a protected-routes block that opens /operations as an
         unauthenticated visitor and requires the redirect to /login -- so
         that route is a surface this suite covers, and it reached this
         predicate through nothing. The Operations restriction changed who
         that route admits and this suite, the one holding the signed-out
         assertion about it, stayed skipped. */
      'apps/web/app/operations/',
    ]) ||
    ['Home', 'Landing', 'Public'].some((token) => component.includes(token))
  );
};

/* The plumbing every SIGNED-IN journey stands on, regardless of role: the
   sign-in panel and its route, the client role cache, the gate that asks the
   server who you are, the shell those gated pages render inside, the server
   page guard, the routing table that decides where a role lands, the shared
   e2e sign-in helper, and the Playwright config itself. A change to any of
   these can break the coach, athlete and guardian journeys at once, so all
   three predicates below consult this rather than restating it three times
   and drifting. */
const isSignedInJourneyPath = (file) =>
  startsWithAny(file, [
    'apps/web/app/login/',
    'apps/web/components/SignInPanel',
    'apps/web/components/roleSession',
    'apps/web/components/RoleSessionGate',
    'apps/web/components/RoleStandaloneView',
    'apps/web/src/shared/pilotRoleRouting',
    'apps/web/src/server/pilot/auth',
    'apps/web/src/server/pilot/pageGuard',
    'apps/web/app/api/pilot/auth/',
    'apps/web/e2e/support/',
    /* The Card Catalog is how a signed-in person reaches most of this
       building, it mounts on every gated surface, and coach-journey.spec.ts
       now measures its rows. Without this line a change to the catalog itself
       ran none of the suites that assert it. */
    'apps/web/components/CardCatalog',
    /* SHARED CHROME OF GATED SURFACES (lane N8-02). ShadowChatButton renders
       on the athlete workspace, parent hub, role standalone view and
       role-summary panels; WorkAxis is the foot of the athlete and coach
       workspaces and of /login, which every journey signs in through. So an
       edit to either changes what all three signed-in journeys render. Both
       classified `unknown_code` before this line. Prefix match, so the
       colocated tests attend the suites too. */
    'apps/web/components/ShadowChatButton',
    'apps/web/components/WorkAxis',
    /* THE SHARED STYLESHEETS, and this one is a policy change worth stating.
       `design-system/**` already set homepage_e2e -- the homepage and
       sign-in suite. (It also set golden_era_e2e until 2026-10-02, when the
       bronze scope proofs were removed as look pins: OD-2026-10-02-004.) Neither of those
       suites looks at the chrome a signed-in person actually operates, so a
       stylesheet edit could break the catalog, the session bar or the
       standalone band on every gated route in the building and CI would have
       run no suite capable of noticing.

       That is not hypothetical either: `.catalog-row` shipped with a title
       column that collapsed to zero width on any narrow viewport, and it was
       found by a test written for an unrelated change, not by CI.

       The cost is the three signed-in journeys on stylesheet PRs. They need
       no database and Chromium is already installed for those PRs by the two
       flags above, so it is roughly ninety seconds -- against a class of
       regression that reaches every signed-in surface at once. */
    'design-system/',
  ]) || file === 'apps/web/playwright.config.ts';

const isCoachE2ePath = (file) => {
  const component = directComponentName(file);
  return (
    isSignedInJourneyPath(file) ||
    startsWithAny(file, [
      'apps/web/app/coach/',
      /* The schedule page. coach-journey.spec.ts visits /schedule through the
         role gate; until 2026-10-02 a change here ran the golden-era scope
         proofs instead, and when those were removed (OD-2026-10-02-004) the
         route would otherwise have run no browser suite at all. */
      'apps/web/app/schedule/',
      'apps/web/app/api/pilot/coach/',
      'apps/web/app/api/pilot/coach-reviews/',
      'apps/web/app/api/pilot/shadow/',
      'apps/web/app/api/pilot/athletes/',
      /* THE SUITE'S OWN SPECS -- all of them, not one. This was
         'apps/web/e2e/coach-journey', which is the same "could not run
         itself" miss the homepage and board predicates above record, with a
         second edge: `test:e2e:coach` now runs TWO specs, so naming one of
         them left the other unable to flag the suite that executes it.
         Measured on #940: a diff touching only coach-visualization.spec.ts
         classified `unknown_code`, and the visualization journey did not run
         on the commit that wrote it. The prefix is the family, so the next
         coach spec is attended by existing. */
      'apps/web/e2e/coach-',
      /* WHAT THE COACH SURFACE READS. The visualization route renders nothing
         of its own: the authored scenario and the session model decide every
         prompt, their order and which are withheld. A re-copy of the manual
         content or a change to the delivery-level model is therefore a change
         to what coach-visualization.spec.ts walks through, and both reached
         no predicate at all -- they classified `unknown_code`, which ci.yml
         reports as "no browser suite exercised them" and tells the reader to
         widen the predicate that should have matched. This is that widening. */
      'apps/web/src/lib/visualization/',
      /* THE SCHEDULE'S SERVER HALF AND THE GYM CLOCK. coach-journey.spec.ts
         visits /schedule, which reads api/pilot/scheduler/ and renders every
         time through src/lib/gymTime.ts. A change to either reached no
         predicate and classified `unknown_code`, so a wrong-zone time on the
         schedule shipped with no browser suite attending it. */
      'apps/web/app/api/pilot/scheduler/',
      'apps/web/src/lib/gymTime.ts',
      /* THE CAPTURE SCREEN AND ITS FRAME-SIZE READ (lane PUNCH-1, PR 2a).
         coach-capture-frame-size.spec.ts is the test App Overwatch's ruling
         on frame size rests on (comment 7398079840 on #2390: read from the
         file, "only where a test shows the read working"). The screen, its
         marks panel, the read, the recorder it reads from and the fixed lists
         it sends classified `unknown_code`, so a change that broke the read
         would not have run the spec that shows it working. */
      'apps/web/app/teach-shadow/capture/',
      'apps/web/src/lib/videoFrameSize.ts',
      'apps/web/components/useCameraRecorder.ts',
      'apps/web/src/server/pilot/teachShadow/cameraFacts.ts',
    ]) ||
    component.includes('Coach')
  );
};

const isAthleteE2ePath = (file) => {
  const component = directComponentName(file);
  return (
    isSignedInJourneyPath(file) ||
    startsWithAny(file, [
      'apps/web/app/athlete/',
      'apps/web/app/api/pilot/athlete/',
      'apps/web/app/api/pilot/progression/',
      'apps/web/src/server/pilot/credentialPolicy',
      'apps/web/src/server/pilot/pinPolicy',
      'apps/web/e2e/athlete-journey',
    ]) ||
    component.includes('Athlete')
  );
};

/* 'parent' is the canonical guardian role in this codebase, and /guardian
   redirects into the Parent Hub -- so the guardian journey moves whenever
   either name does. */
const isGuardianE2ePath = (file) => {
  const component = directComponentName(file);
  return (
    isSignedInJourneyPath(file) ||
    startsWithAny(file, [
      'apps/web/app/parent/',
      'apps/web/app/guardian/',
      'apps/web/app/api/pilot/parent/',
      'apps/web/app/api/pilot/parent-tasks/',
      'apps/web/app/api/pilot/profile/',
      'apps/web/e2e/guardian-journey',
    ]) ||
    ['Parent', 'Guardian'].some((token) => component.includes(token))
  );
};

/* THE ACTIVATION JOURNEY (e2e/activation-journey.spec.ts).
   ------------------------------------------------------------------------

   Its own predicate rather than a few lines bolted onto isAthleteE2ePath, for
   one reason: this journey is UNAUTHENTICATED. Every surface it walks is
   reached by someone who holds no session at all -- a new athlete's account
   has pin_hash null and active_flag false until a code is redeemed, so they
   cannot be signed in while doing this. isSignedInJourneyPath, which the other
   three journeys all consult, is therefore not part of this one: the session
   gate, the role cache and the routing table are not on this path.

   What IS on it, and why each is here:

     * /activate and its route -- the journey itself.
     * /login and SignInPanel -- since ATH-15 (Jason 2026-11-23, Q5 "A") the
       one athlete PIN form is /login's, and its "Set up your sign-in" link is
       how an athlete holding a code reaches /activate. A change that drops
       that link strands them again, which is the defect this suite was
       written for, so the suite has to run on it.
     * /athlete/sign-in -- now a redirect to that form; the suite walks it
       first, as an old bookmark would.
     * pinPolicy -- the refusals the journey types into the form, and the
       sentence PIN_RULE_SUMMARY shows before they type. The suite asserts the
       sentence names the shapes the policy refuses.
     * the suite's own spec -- three predicates in this file previously did
       not match the spec they run, so an edit to a spec could not run itself.
       Stated here from the start rather than fixed later.

   Note that pinPolicy and app/athlete/ already reach isAthleteE2ePath, so a
   change to either runs both suites. That is correct rather than wasteful:
   they assert different things about the same file, and the athlete journey
   does not walk activation. */
const isActivationE2ePath = (file) =>
  startsWithAny(file, [
    'apps/web/app/activate/',
    'apps/web/app/athlete/sign-in/',
    'apps/web/app/login/',
    'apps/web/components/SignInPanel',
    'apps/web/app/api/pilot/auth/activate/',
    'apps/web/src/server/pilot/activation',
    'apps/web/src/server/pilot/pinPolicy',
    'apps/web/e2e/activation-journey',
    'apps/web/e2e/support/',
  ]) || file === 'apps/web/playwright.config.ts';

/* THE ADMIN NARROW-WIDTH CHECK (e2e/admin-narrow-widths.spec.ts).
   ------------------------------------------------------------------------

   Nine admin pages, loaded with realistic rows at 375, 460 and 768px, must
   not scroll sideways (#1482 item 5: the live audit measured eight of them
   wider than a gym tablet's screen, and /admin/people cutting off its table
   title). The suite runs when one of those pages changes, when its own spec
   or fixtures change, when the shared sign-in stub or the Playwright config
   changes, when the shell that wraps /admin/compliance-center changes, and
   when the stylesheets change -- the overflow it was written for was a CSS
   decoration (.lamp, in design-system/legacy), not markup. Not wider: the rest
   of the admin area is not on its path. */
const ADMIN_NARROW_PAGES = [
  'athlete-consent', 'compliance-center', 'escalations', 'feedback', 'people',
  'safety-flags', 'safety-review', 'video-compliance', 'waiver-status',
];
const isAdminNarrowE2ePath = (file) =>
  /* The signed-in plumbing every gated page stands on (the session gate, the
     Card Catalog, the shared stylesheets, the e2e sign-in helper) is chrome
     these admin pages render too, so it attends this suite as well. */
  isSignedInJourneyPath(file) ||
  startsWithAny(file, [
    ...ADMIN_NARROW_PAGES.map((page) => `apps/web/app/admin/${page}/`),
    'apps/web/e2e/admin-narrow-widths',
    /* THE SHARED CHROME. app/layout.tsx mounts GlobalRoleHeader (the session
       bar) above every admin page this suite measures, and the components it
       renders take width at 320px as much as the page body does. A change to
       any of them can bring the horizontal scroll back, so each runs this
       suite. Prefix match, so the colocated tests attend too. */
    'apps/web/components/GlobalRoleHeader',
    'apps/web/components/PlateVariantGround',
    'apps/web/components/ThemeProvider',
    'apps/web/components/ChromeLink',
    'apps/web/components/FeedbackBox',
    'apps/web/components/Corridor',
    'apps/web/components/CommandsOverlay',
    'apps/web/components/SafetyAttentionBadge',
    'apps/web/components/SoundToggle',
    'apps/web/components/sessionBarControls',
  ]) ||
  file === 'apps/web/app/layout.tsx' ||
  file === 'apps/web/app/globals.css';

export function classifyPaths(paths) {
  const files = paths.map((file) => file.trim()).filter(Boolean);
  const docsOnly = files.length > 0 && files.every(isDocumentationPath);
  const migrations = files.some(isMigrationPath);
  const boardE2e = files.some(isBoardE2ePath);
  const homepageE2e = files.some(isHomepageE2ePath);
  const coachE2e = files.some(isCoachE2ePath);
  const athleteE2e = files.some(isAthleteE2ePath);
  const guardianE2e = files.some(isGuardianE2ePath);
  const activationE2e = files.some(isActivationE2ePath);
  const adminNarrowE2e = files.some(isAdminNarrowE2ePath);
  const unknownCode =
    !docsOnly &&
    files.length > 0 &&
    !migrations &&
    !boardE2e &&
    !homepageE2e &&
    !coachE2e &&
    !athleteE2e &&
    !guardianE2e &&
    !activationE2e &&
    !adminNarrowE2e;

  /* WHICH files were unrecognised, not merely whether any were. The boolean
     alone cannot be reported usefully: "this diff touched code no predicate
     recognises" is only actionable if it names the code, because widening a
     predicate requires knowing the path that missed it.

     Populated only when `unknownCode` is true, so the list and the boolean
     always agree. `unknownCode` is a whole-diff verdict -- it is true only
     when NO file matched ANY predicate -- so when it fires, every
     non-documentation file in the diff is unrecognised, and that is the list.

     It is never empty when `unknownCode` is true: `unknownCode` requires
     `!docsOnly`, and `docsOnly` is false exactly when some file is not
     documentation. The self-test pins both directions. */
  const unclassifiedPaths = unknownCode
    ? files.filter((file) => !isDocumentationPath(file))
    : [];

  return {
    docsOnly,
    migrations,
    boardE2e,
    homepageE2e,
    coachE2e,
    athleteE2e,
    guardianE2e,
    activationE2e,
    adminNarrowE2e,
    unknownCode,
    unclassifiedPaths,
  };
}

function outputLines(result) {
  return [
    `docs_only=${result.docsOnly}`,
    `migrations=${result.migrations}`,
    `board_e2e=${result.boardE2e}`,
    `homepage_e2e=${result.homepageE2e}`,
    `coach_e2e=${result.coachE2e}`,
    `athlete_e2e=${result.athleteE2e}`,
    `guardian_e2e=${result.guardianE2e}`,
    `activation_e2e=${result.activationE2e}`,
    `admin_narrow_e2e=${result.adminNarrowE2e}`,
    `unknown_code=${result.unknownCode}`,
  ].join('\n');
}

if (
  process.argv[1] &&
  import.meta.url === new URL(`file://${process.argv[1]}`).href
) {
  const inputPath = process.argv[2];
  if (!inputPath) {
    throw new Error(
      'usage: node scripts/ci-classify-paths.mjs <changed-files.txt>',
    );
  }

  const files = fs.readFileSync(inputPath, 'utf8').split(/\r?\n/);
  const result = classifyPaths(files);
  const lines = outputLines(result);

  console.log(lines);

  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines}\n`);

    /* The path list is multi-line, so it needs GITHUB_OUTPUT's heredoc form
       rather than key=value. The delimiter is randomised per run because a
       predictable one is how a crafted filename would close the block early
       and inject an output of its own. */
    const delimiter = `PPBF_UNCLASSIFIED_${randomUUID()}`;
    fs.appendFileSync(
      process.env.GITHUB_OUTPUT,
      `unclassified_paths<<${delimiter}\n${result.unclassifiedPaths.join('\n')}\n${delimiter}\n`,
    );
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        '### CI surface classification',
        `- docs only: ${result.docsOnly}`,
        `- PostgreSQL migration suite: ${result.migrations}`,
        `- board E2E: ${result.boardE2e}`,
        `- homepage E2E: ${result.homepageE2e}`,
        `- coach journey E2E: ${result.coachE2e}`,
        `- athlete journey E2E: ${result.athleteE2e}`,
        `- guardian journey E2E: ${result.guardianE2e}`,
        `- unknown/general code: ${result.unknownCode}`,
        '',
      ].join('\n'),
    );
  }
}
