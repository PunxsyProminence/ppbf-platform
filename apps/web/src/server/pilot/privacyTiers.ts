/**
 * Privacy-Tier System (capability #200) -- the NAMES for rules that already
 * exist, plus the one registry that never existed: field-level sensitivity.
 *
 * WHAT THIS MODULE IS. Six privacy tiers are already enforced across this
 * platform -- in access.ts, profileVisibility.ts, boardSummary.ts,
 * shadowRoleSets.ts, feedback.ts, wallDisplay.ts -- each with its own
 * reasoning, written before anything named the pattern they share. This
 * module gives the pattern a vocabulary so the NEXT consumer (a guardian
 * digest, a donor report, a body-composition tracker) can ask "what tier is
 * this field?" instead of reading twelve modules. It is a registry, not an
 * engine: every `enforcedBy` below names the module that actually refuses,
 * and privacyTiers.test.ts asserts those modules still exist and still hold
 * the invariant each tier claims.
 *
 * WHAT THIS MODULE IS NOT.
 * - Not a database table. Every rule here is a platform invariant, not a
 *   gym policy. pilot.safety_gates earned its per-org table because gyms
 *   genuinely differ on which gates they run; no gym gets to decide that
 *   its minors' photographs leave the minor circle. A configurable tier
 *   would advertise a configurability that must not exist, and the first
 *   admin UI built on it would be a vulnerability.
 * - Not an engine. The tier that decides whether a child's photograph
 *   reaches a screen (profileVisibility.ts) is pure and DB-free on purpose;
 *   putting a lookup in front of it would invert that. Enforcement stays
 *   where it is; this module points at it.
 * - Not middleware. A response-stripping interceptor would be bypassed by
 *   the first route that returns a custom shape while giving everyone false
 *   assurance. The conformance-test approach
 *   (organizationScope.convention.test.ts, wallOfNamesPrivacy.test.ts) has
 *   teeth precisely because it fails loudly at build time.
 * - Not authorization. requireRole tuples decide who may CALL a route;
 *   tiers decide how far a FIELD may travel. Session strength
 *   (requirePrincipal vs the Microsoft gate) is a third axis. Conflating
 *   them is a category error this header exists to prevent.
 *
 * THE TIERS ARE NOT A LADDER. minor_circle is strictly narrower than
 * athlete_record (it sits ON TOP of it -- profileDb calls
 * assertActorCanAccessAthlete first and then narrows), but board_aggregate
 * and deidentified_platform are LATERAL de-identified shapes, not rungs:
 * the board sees k-anonymous counts inside one org, the platform owner
 * sees breadth across orgs at strictly less depth than any org admin
 * ("broader in breadth, strictly narrower in depth" -- shadowRoleSets.ts).
 * Code must never compare tiers numerically.
 */

export type PrivacyTier =
  | 'public'
  | 'deidentified_platform'
  | 'board_aggregate'
  | 'organization'
  | 'athlete_record'
  | 'minor_circle';

export interface TierDoctrine {
  /** The audience shape, in one sentence. */
  readonly audience: string;
  /** The module + symbol that actually refuses. Checked for existence by privacyTiers.test.ts. */
  readonly enforcedBy: readonly string[];
  /** Why the tier is shaped the way it is. */
  readonly reason: string;
}

export const PRIVACY_TIER_DOCTRINE: Readonly<Record<PrivacyTier, TierDoctrine>> = {
  public: {
    audience: 'Unauthenticated surfaces: the gym wall and the wall of names.',
    enforcedBy: ['wallDisplay.ts#resolveDisplayVisibility', 'wallOfNamesPrivacy.test.ts', 'wallDisplayPrivacy.test.ts'],
    reason:
      'Only consent-released identity, defaulting to initials: a dated, guardian-signed waiver row is the '
      + 'sole thing that puts a full first name on a screen, and every unknown (no DOB, future-dated '
      + 'signature, non-guardian signer for a minor) resolves back to initials.',
  },
  deidentified_platform: {
    audience: 'The platform owner, across organizations.',
    enforcedBy: ['shadowRoleSets.ts#SHADOW_PHI_ROLES', 'feedback.ts#PLATFORM_FEEDBACK_SQL', 'omegaPlatformContext.ts'],
    reason:
      'Broader in breadth, strictly narrower in depth than an organization admin: no athlete ids, no '
      + 'names, and a safeguarding disclosure body is nulled even after de-identifying the columns, '
      + 'because a child\'s own words routinely re-identify both the child and the adult they name.',
  },
  board_aggregate: {
    audience: 'The board seat, inside one organization.',
    enforcedBy: ['boardSummary.ts#boardAggregateStatus', 'boardRoleBoundaries.test.ts'],
    reason:
      'Counts only, floored by k-anonymity (BOARD_MINIMUM_COHORT_SIZE distinct athletes) -- never a '
      + 'row, never a name, and a suppressed cohort reads insufficient_data, never a small real number.',
  },
  organization: {
    audience: 'Signed-in staff of one organization, per their role gates.',
    enforcedBy: ['organizationScope.convention.test.ts', 'access.ts#assertAthleteBelongsToOrganization'],
    reason:
      'Tenancy is the floor under every other tier: no route may take organization_id from the caller '
      + 'without a guard tying it to the principal, so one gym\'s data cannot be addressed from another.',
  },
  athlete_record: {
    audience: 'Actors with a per-subject relationship to one athlete.',
    enforcedBy: ['access.ts#assertActorCanAccessAthlete', 'guardianAccess.ts'],
    reason:
      'Role alone is never enough: a coach needs the athlete to be a live athlete of the coach\'s own '
      + 'gym (issue #1480, Jason 2026-10-12: "lets make it coaches to whole gym"), a parent needs a guardian link, an athlete is self-only -- and platform_owner and board are '
      + 'refused outright, which is what makes the two de-identified tiers lateral rather than above.',
  },
  minor_circle: {
    audience: 'self, coach_of_subject (every coach of the athlete\'s gym since issue #1480 C2), '
      + 'guardian_of_subject -- nobody else; the organization admin stays outside.',
    enforcedBy: ['profileVisibility.ts#MINOR_CIRCLE', 'profileIdentity.privacy.test.ts'],
    reason:
      'The circle a minor\'s face never leaves. Deliberately narrower than athlete_record: an '
      + 'organization admin may read a child\'s record and still gets the brass plate instead of the '
      + 'photograph. Sits on top of athlete_record, never beside it.',
  },
};

export const PRIVACY_TIERS: readonly PrivacyTier[] = [
  'public',
  'deidentified_platform',
  'board_aggregate',
  'organization',
  'athlete_record',
  'minor_circle',
];

export interface FieldTierEntry {
  readonly tier: PrivacyTier;
  /** Where the assignment is enforced today. Checked for existence by privacyTiers.test.ts. */
  /**
   * Every module that actually refuses -- a LIST, because a column can have
   * more than one gate and naming only the first hides the others from
   * whoever audits this registry. privacyTiers.test.ts resolves each entry
   * and checks the symbol really exists, so a second enforcer named here is
   * verified rather than asserted; one named only in `note` would not be.
   */
  readonly enforcedBy: readonly string[];
  /** Only where the tier alone under-describes the rule. */
  readonly note?: string;
}

/**
 * The athlete's own after-training log, pilot.athlete_session_logs (NUTRI-1 PR 3 table, PR 4
 * reader). One entry, shared by its three reported fields.
 */
const ATHLETE_SESSION_LOG_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: [
    '../../../app/api/pilot/athlete/session-log/route.ts#assertActorCanAccessAthlete',
    '../../../app/api/pilot/coach/athlete-session-logs/route.ts#assertActorCanAccessAthlete',
    'athleteSessionLogs.ts#saveOwnSessionLog',
    'athleteSessionLogs.ts#listSessionLogs',
    '../../../app/api/pilot/parent/athlete-recovery/route.ts#assertActorCanAccessAthlete',
    'youthRecoveryRead.ts#readYouthRecovery',
    'athleteSessionLogsNoReaderYet.test.ts#MAY_NAME_THE_TABLE',
  ],
  note:
    'The athlete\'s own after-training log (docs/current/NUTRI1_PLAN.md sections 3 and 4.2, owner row '
    + 'W-PHYS-06-A): session quality 1-5 and two short texts in their own words. Training self-report '
    + 'of a possibly minor athlete, deleted with the athlete and with the session (ON DELETE CASCADE). '
    + 'Read and written only through athleteSessionLogs.ts, which only two routes import, each gated '
    + 'before it is called. /api/pilot/athlete/session-log: requireRole(athlete), bound to the athlete '
    + 'id on the athlete\'s own sign-in (never from the request), then assertActorCanAccessAthlete '
    + '(live record). /api/pilot/coach/athlete-session-logs: requireRole(coach, organization_admin, '
    + 'admin) then assertActorCanAccessAthlete (any live athlete of the caller\'s own gym), read only. '
    + 'saveOwnSessionLog checks inside its write transaction that the session is that athlete\'s '
    + '(share-locked), and listSessionLogs shows a log only while sessions.athlete_id still equals the '
    + 'log\'s athlete_id (App Overwatch on #2822). One log per athlete per session (key re-keyed by '
    + 'NUTRI-1 PR 3b, App Overwatch on #2824): when a session moves to another athlete, the first '
    + 'athlete\'s log is KEPT, hidden from everyone while the session is not theirs, and shown to them '
    + '(and staff) again if it moves back; purging the session or either athlete deletes it. The '
    + 'write-transaction ownership check is the only thing that stops a log on a session that is not '
    + 'the writer\'s. The guard named here fails if any other file names '
    + 'the table or imports the module. ONE parent read path, for a YOUTH only (OD-2026-12-16-005 ruling 2; '
    + 'NUTRI-1 PR 11b): GET /api/pilot/parent/athlete-recovery (requireRole(parent), assertActorCanAccessAthlete, the '
    + 'youth check: a date of birth on file that shows under 18, and none on file is refused) through youthRecoveryRead.ts, which keeps four keys, reads only logs first written on or after '
    + 'the gym day after the athlete\'s own "who can see this" lines went live (PARENT_RECOVERY_FROM, fails closed), '
    + 'today and the 14 gym days before it, at most 14. No other family read path. No board, platform or SHADOW read (plan section '
    + '4.5). Never a readiness input (D-PK74-4). Compared with a coach-set threshold in ONE place: nutritionRecoveryRules.ts (NUTRI-2 N2-8a part 2b) reads session_quality and the time of the log only, never the after-training words, after its caller\'s own gate, and the rules engine warns when a coach has switched that rule on; nothing else reads it for a band.',
};

/**
 * The athlete's own supplement entries, pilot.athlete_supplement_uses (NUTRI-1 PR 6a). One entry,
 * shared by its fields.
 */
const ATHLETE_SUPPLEMENT_USE_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: [
    '../../../app/api/pilot/athlete/supplements/route.ts#assertActorCanAccessAthlete',
    'athleteNutritionLogs.ts#saveOwnSupplementEntry',
    'athleteNutritionLogs.ts#listSupplementEntries',
    '../../../app/api/pilot/coach/athlete-supplements/route.ts#assertActorCanAccessAthlete',
    'athleteNutritionLogs.ts#correctSupplementEntryAsCoach',
    'athleteNutritionLogsNoReaderYet.test.ts#MAY_NAME_THE_TABLES',
  ],
  note:
    'The athlete\'s own supplement entries (docs/current/NUTRI1_PLAN.md sections 2 and 4.2; '
    + 'docs/current/NUTRI1_PR6_10_PLAN.md): the product, batch number, dates, dose text, timing and '
    + 'note, all in their own words. Health self-report of a possibly minor athlete, deleted with the '
    + 'athlete (ON DELETE CASCADE). Read and written only through athleteNutritionLogs.ts, which only '
    + 'the athlete routes import, each gated before it is called: /api/pilot/athlete/supplements runs '
    + 'requireRole(athlete), bound to the athlete id on the athlete\'s own sign-in (never from the '
    + 'request), then assertActorCanAccessAthlete (live record). Append only: a correction is a new row '
    + 'that points at the one it replaces and the original stays; no update or delete path exists. '
    + '/api/pilot/coach/athlete-supplements (NUTRI-1 PR 8): requireRole(coach, organization_admin, admin) '
    + 'then assertActorCanAccessAthlete (any live athlete of the caller\'s own gym) to READ; only a COACH '
    + 'corrects (never creates; the organization admin and admin do not), with a new row and the original '
    + 'kept. A linked parent\'s read of a youth\'s entries comes in PR 10 (OD-2026-12-16-005 ruling 1), '
    + 'to name its own gate here when it lands. The other readers are athleteDoseAmounts.ts (NUTRI-2 N2-7 part b), which reads only an entry\'s id and its supersedes link, to find the current version of the entry a dose belongs to, never a words column; and athleteDoseCheck.ts (N2-7 part c2), which also reads the entry\'s long_road_pick, started_on and ended_on (the pick to find the range a dose is compared with, the dates for creatine loading) and no other words column, after its route\'s own gate. The rules loader, nutritionRecoveryRules.ts (NUTRI-2 N2-8a part 2b), also names the table: it reads started_on and ended_on ONLY, never a words column, to count only the supplement entries that are open in the 7-day window for the dose rule, for the athletes its caller passes and may reach, after its caller\'s own gate. No board, platform or SHADOW read. Words only: never a dose number, a calorie, a band or a readiness input.',
};

/**
 * An athlete's own numbers for one gym day, pilot.athlete_intake_amounts (NUTRI-2 N2-3, M3). One entry, shared by its fields.
 */
const ATHLETE_INTAKE_AMOUNT_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: ['athleteNutritionAmountsNoReaderYet.test.ts#MAY_NAME_THE_INTAKE_TABLE', 'access.ts#assertActorCanAccessAthlete', 'athleteNutritionTargets.ts#assertTargetAccess'],
  note:
    'An athlete\'s own typed numbers for one gym day: energy, protein, carbohydrate, fat and fluid, each optional. '
    + 'Read and written only through athleteIntakeAmounts.ts, which only two routes import (the guard named here fails for any other file that names the table or the module), each gated before it is called: '
    + '/api/pilot/athlete/intake-amounts runs requireRole(athlete), bound to the athlete id on the athlete\'s own sign-in (never from the request), then assertActorCanAccessAthlete (live record); '
    + '/api/pilot/coach/athlete-intake-amounts (NUTRI-2 N2-7 part a) runs requireRole(coach, organization_admin, admin) then, inside the module, assertTargetAccess (an active staff membership in the caller\'s gym, then any live athlete of that gym) to READ, and only a COACH corrects '
    + '(never creates; the organization admin and admin do not), with a new row and the original kept. Append-only: no update or delete path exists. Each row says who wrote it (athlete or staff). '
    + 'Deleted with the athlete (ON DELETE CASCADE). OD-2026-12-19-001 (the owner built calories, macros and the Long Road dose into the app). '
    + 'A typed fact: nothing here scores, compares or alerts by itself. A parent reads none of it here: a parent sees an athlete\'s own amounts only through the later parent reader (NUTRI-2 section 3).'
};

/**
 * The amount an athlete typed for one supplement use, pilot.athlete_supplement_dose_amounts (NUTRI-2 N2-3, M4). One entry, shared by its fields.
 */
const ATHLETE_SUPPLEMENT_DOSE_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: ['athleteNutritionAmountsNoReaderYet.test.ts#MAY_NAME_THE_TABLES', 'access.ts#assertActorCanAccessAthlete', 'athleteNutritionTargets.ts#assertTargetAccess'],
  note:
    'The amount an athlete typed for one of their supplement uses: amount, unit, per dose or day, and whether it is split. '
    + 'Read and written only through athleteDoseAmounts.ts, which only two routes import (the guard named here fails for any other file that names the table or the module), each gated before it is called: '
    + '/api/pilot/athlete/supplement-doses runs requireRole(athlete), bound to the athlete id on the athlete\'s own sign-in (never from the request), then assertActorCanAccessAthlete (live record), and the entry must be the athlete\'s own; '
    + '/api/pilot/coach/athlete-supplement-doses (NUTRI-2 N2-7 part b) runs requireRole(coach, organization_admin, admin) then, inside the module, assertTargetAccess (an active staff membership in the caller\'s gym, then any live athlete of that gym) to READ, and only a COACH corrects '
    + '(never creates; the organization admin and admin do not), with a new row and the original kept. Append-only: no update or delete path exists. Each row says who wrote it (athlete or staff). '
    + 'Deleted with the athlete (ON DELETE CASCADE). OD-2026-12-19-001 (the owner built calories, macros and the Long Road dose into the app). '
    + 'A typed fact: nothing here scores, compares or alerts by itself (the dose check is a later part and takes the warn path only while Question 1 is open). A parent reads none of it here: a parent sees an athlete\'s own amounts only through the later parent reader (NUTRI-2 section 3).'
};

/**
 * The range a coach sets for one athlete and one Long Road row, pilot.athlete_supplement_dose_ranges (NUTRI-2 N2-3, M4). One entry, shared by its fields.
 */
const ATHLETE_SUPPLEMENT_DOSE_RANGE_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: [
    'athleteNutritionAmountsNoReaderYet.test.ts#MAY_NAME_THE_RANGE_TABLE',
    'athleteNutritionTargets.ts#assertTargetAccess',
  ],
  note:
    'A coach-set range for one athlete and one Long Road row, with a reason: low, high, unit and per; for a minor it is the only range checked. '
    + 'READ AND WRITTEN ONLY BY athleteDoseRanges.ts (NUTRI-2 N2-6b): the guard named here fails if any other file names the table. The dose check (athleteDoseCheck.ts, N2-7 part c2) reaches it only through readDoseRangesInForce there. '
    + 'Its gate is assertTargetAccess (athleteNutritionTargets.ts): an active coach, organization_admin or admin membership in this organization plus assertActorCanAccessAthlete; '
    + 'only a coach may SET a range, and one refusal message covers the rest. Reached only through /api/pilot/coach/athlete-dose-ranges (requireRole first). '
    + 'Guardians, volunteers, board and platform owner get nothing from it, and no athlete route returns a range\'s reason or history. The one exception is the dose check: after its route\'s own gate (the athlete\'s own sign-in, or assertTargetAccess for staff) it reads the range IN FORCE for the entry\'s pick, and the dose response carries that range\'s low, high, unit and per as the numbers the dose was compared with, so the athlete sees the range their coach set for them (never the reason). '
    + 'Append-only. Deleted with the athlete (ON DELETE CASCADE). OD-2026-12-19-001 (the owner built calories, macros and the Long Road dose into the app). '
    + 'A typed fact: nothing here scores, compares or alerts by itself. A parent reads none of it here: a parent sees an athlete\'s own amounts only through the later parent reader (NUTRI-2 section 3).'
};

/**
 * A coach's weight-cut plan for one athlete, pilot.athlete_weight_cut_plans (NUTRI-2 N2-4, M5). One entry, shared by its fields.
 */
const ATHLETE_WEIGHT_CUT_PLAN_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: ['athleteWeightCutPlansNoReaderYet.test.ts#MAY_NAME_THE_TABLE'],
  note:
    'A coach-set weight-cut plan for one athlete: weigh-in, start and target weight, the weekly descent ceiling, and optional acute-loss and minimum-weight terms. '
    + 'NO CODE READS IT YET: the guard named here fails if any file other than the migration, its runner, its suite and this registry '
    + 'names the table. The module and routes (plan PR N2-9a) go through requireRole and assertActorCanAccessAthlete and must name their gate here when they land. '
    + 'Append-only; a change is a new row. Deleted with the athlete (ON DELETE CASCADE). OD-2026-12-19-001 (the owner built weight-cut plans into the app, set by coaches). '
    + 'No exception_id and no youth path: until the owner answers Question 3 (NUTRI-2 section 3) the writer refuses every athlete under 18 or with no date of birth. '
    + 'A parent reads none of it here.'
};

/**
 * The athlete's own food, fluid and tolerance notes for a gym day, pilot.athlete_intake_logs
 * (NUTRI-1 PR 6b). One entry, shared by its fields.
 */
const ATHLETE_INTAKE_LOG_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: [
    '../../../app/api/pilot/athlete/intake-log/route.ts#assertActorCanAccessAthlete',
    'athleteNutritionLogs.ts#saveOwnIntakeRow',
    'athleteNutritionLogs.ts#listIntakeDays',
    '../../../app/api/pilot/coach/athlete-intake-logs/route.ts#assertActorCanAccessAthlete',
    'athleteNutritionLogs.ts#correctIntakeRowAsCoach',
    'athleteNutritionLogsNoReaderYet.test.ts#MAY_NAME_THE_TABLES',
  ],
  note:
    'The athlete\'s own food, fluid and tolerance notes for one gym day, and the optional note for the '
    + 'coach about body mass (docs/current/NUTRI1_PLAN.md sections 3 and 4.2; '
    + 'docs/current/NUTRI1_PR6_10_PLAN.md), all in their own words. Health self-report of a possibly '
    + 'minor athlete, deleted with the athlete (ON DELETE CASCADE). Read and written only through '
    + 'athleteNutritionLogs.ts, which only the athlete routes import, each gated before it is called: '
    + '/api/pilot/athlete/intake-log runs requireRole(athlete), bound to the athlete id on the '
    + 'athlete\'s own sign-in (never from the request), then assertActorCanAccessAthlete (live record). '
    + 'Append only: a correction is a new row for the same athlete and day that points at the one it '
    + 'replaces and the original stays; no update or delete path exists. '
    + '/api/pilot/coach/athlete-intake-logs (NUTRI-1 PR 8): requireRole(coach, organization_admin, admin) '
    + 'then assertActorCanAccessAthlete (any live athlete of the caller\'s own gym) to READ, the coach note '
    + 'included, as typed; only a COACH corrects (never creates a day\'s first row; the organization admin '
    + 'and admin do not), with a new row for the same day. A linked parent\'s read of a youth\'s rows, the '
    + 'coach note included, comes in PR 10 (OD-2026-12-16-005 ruling 1), to name its own gate here when it '
    + 'lands. No board, platform or SHADOW read. Words only: never a calorie, a macro, a band or a readiness input.',
};

/**
 * A gym's default for one nutrition and recovery rule, pilot.nutrition_recovery_gym_rule_settings (NUTRI-2 N2-2a). Organization-level
 * (no athlete), so the tier is 'organization'. One entry, shared by its fields.
 */
const NUTRITION_RECOVERY_GYM_RULE_TIER: FieldTierEntry = {
  tier: 'organization',
  enforcedBy: [
    'nutritionRecoveryRulesNoReaderYet.test.ts#MAY_NAME_THE_TABLES',
    'nutritionRecoverySettings.ts#assertGymRole',
  ],
  note:
    'A gym\'s default for one nutrition and recovery rule: enabled or not, a threshold, minimum days, whether the rule may draft a hold, its source and reason. '
    + 'READ AND WRITTEN ONLY BY nutritionRecoverySettings.ts (NUTRI-2 N2-6b): the guard named here fails if any other file names the table, except the alerts\' migration, runner and suite, which point a foreign key at it and read nothing. '
    + 'Its gate is assertGymRole: an active coach, organization_admin or admin membership in this organization (a gym default has no athlete). One refusal message for every refusal; reached only through /api/pilot/coach/nutrition-recovery-rules (requireRole first). Athletes, guardians, volunteers, board and platform owner get nothing from it. '
    + 'Append-only: the newest row (setting_seq) is in force; a change or switching a rule off is a new row. '
    + 'Coach-set (OD-2026-12-19-001: the owner built bands, alerts and readiness and hold inputs into the app); typing-slip bounds only, not policy. '
    + 'No parent read path: parents read none of a rule setting.'
    + ' The rules loader (nutritionRecoveryRules.ts, NUTRI-2 N2-8a part 2b) also reads the newest setting per rule through readEffectiveSettingsForRules in this module, after its caller\'s own gate, to hand the rules engine each athlete\'s effective setting.'
};

/**
 * One athlete's override of a nutrition and recovery rule, pilot.nutrition_recovery_athlete_rule_settings (NUTRI-2 N2-2a). One entry, shared by its fields.
 */
const NUTRITION_RECOVERY_ATHLETE_RULE_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: [
    'nutritionRecoveryRulesNoReaderYet.test.ts#MAY_NAME_THE_TABLES',
    'athleteNutritionTargets.ts#assertTargetAccess',
  ],
  note:
    'One athlete\'s override of a nutrition and recovery rule (the gym default, for this athlete): enabled or not, a threshold, minimum days, whether the rule may draft a hold, its source and reason. Deleted with the athlete (ON DELETE CASCADE). '
    + 'READ AND WRITTEN ONLY BY nutritionRecoverySettings.ts (NUTRI-2 N2-6b): the guard named here fails if any other file names the table, except the alerts\' migration, runner and suite, which point a foreign key at it and read nothing. '
    + 'Its gate is assertTargetAccess (athleteNutritionTargets.ts): an active coach, organization_admin or admin membership in this organization plus assertActorCanAccessAthlete. One refusal message for every refusal; reached only through /api/pilot/coach/nutrition-recovery-rules (requireRole first). Athletes, guardians, volunteers, board and platform owner get nothing from it. '
    + 'Append-only: the newest row (setting_seq) is in force; a change or switching a rule off is a new row. '
    + 'Coach-set (OD-2026-12-19-001: the owner built bands, alerts and readiness and hold inputs into the app); typing-slip bounds only, not policy. '
    + 'No parent read path: parents read none of a rule setting.'
    + ' The rules loader (nutritionRecoveryRules.ts, NUTRI-2 N2-8a part 2b) also reads the newest override per rule through readEffectiveSettingsForRules in this module, after its caller\'s own gate, for the athletes the caller passes.'
};

/**
 * A coach-set nutrition target, pilot.athlete_nutrition_targets (NUTRI-2 N2-1). One entry, shared by its fields.
 */
const ATHLETE_NUTRITION_TARGET_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: [
    'nutritionTargetsNoReaderYet.test.ts#MAY_NAME_THE_TARGET_AND_PLAN_TABLES',
    'athleteNutritionTargets.ts#assertTargetAccess',
  ],
  note:
    'A coach-set target for one athlete: energy (kcal a day), protein, carbohydrate and fat (g per kg a day) and fluid (ml a day), a min and a max, '
    + 'how it was set and its source and reason. Health data of a possibly minor athlete. '
    + 'READ AND WRITTEN ONLY BY athleteNutritionTargets.ts (NUTRI-2 N2-6a): the guard named here fails if any other file names the targets table. '
    + 'Its gate is assertTargetAccess: an active coach, organization_admin or admin membership in this organization plus assertActorCanAccessAthlete, one refusal message, '
    + 'staff reach it through /api/pilot/coach/athlete-nutrition-targets (requireRole first). Guardians, volunteers, board and platform owner get nothing from it; '
    + 'THE ATHLETE reads their OWN targets (the row in force per kind, value min and max and when set; no method, source, reason or setter) through /api/pilot/athlete/nutrition-plan, readOwnNutritionPlan in this module (athlete role only, the athlete id from their own sign-in, assertActorCanAccessAthlete); '
    + 'a parent reads a youth\'s plan only through N2-13 (OD-2026-12-16-005, NUTRI-2 section 3). '
    + 'Append-only: the newest row (the *_seq column) is in force; a change or a clear is a new row. Deleted with the athlete (ON DELETE CASCADE). '
    + 'Coach-set (OD-2026-12-19-001: the owner built targets into the app); typing-slip bounds only, not policy.'
    + ' The rules loader (nutritionRecoveryRules.ts, NUTRI-2 N2-8a part 2b) also reads the lower end and the top of the energy and protein targets (the top for the coach-only overage rules, build item 25) through readRuleTargetFacts in this module, after its caller\'s own gate, for the athletes the caller passes; never the history or the reasons.'
};

/**
 * A coach-written meal plan, pilot.athlete_meal_plans (NUTRI-2 N2-1). One entry, shared by its fields.
 */
const ATHLETE_MEAL_PLAN_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: [
    'nutritionTargetsNoReaderYet.test.ts#MAY_NAME_THE_TARGET_AND_PLAN_TABLES',
    'athleteNutritionTargets.ts#assertTargetAccess',
  ],
  note:
    'A coach-written meal plan for one athlete as text with dates (no AI drafting, OD-2026-12-16-005). Health data of a possibly minor athlete. '
    + 'READ AND WRITTEN ONLY BY athleteNutritionTargets.ts (NUTRI-2 N2-6a): the guard named here fails if any other file names the meal plan table. '
    + 'Its gate is assertTargetAccess: an active coach, organization_admin or admin membership in this organization plus assertActorCanAccessAthlete, one refusal message, '
    + 'staff reach it through /api/pilot/coach/athlete-nutrition-targets (requireRole first). Guardians, volunteers, board and platform owner get nothing from it; '
    + 'THE ATHLETE reads their OWN meal plan (the newest plan with text, its dates and when set; no setter) through /api/pilot/athlete/nutrition-plan, readOwnNutritionPlan in this module (athlete role only, the athlete id from their own sign-in, assertActorCanAccessAthlete); '
    + 'a parent reads a youth\'s plan only through N2-13 (OD-2026-12-16-005, NUTRI-2 section 3). '
    + 'Append-only: the newest row (the *_seq column) is in force; a change or a clear is a new row. Deleted with the athlete (ON DELETE CASCADE). '
    + 'Coach-set (OD-2026-12-19-001: the owner built targets into the app); typing-slip bounds only, not policy.'
};

/**
 * A coach-set sleep target, pilot.athlete_sleep_targets (NUTRI-2 N2-1). One entry, shared by its fields.
 */
const ATHLETE_SLEEP_TARGET_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: [
    'nutritionTargetsNoReaderYet.test.ts#MAY_NAME_THE_TARGET_AND_PLAN_TABLES',
    'athleteNutritionTargets.ts#assertTargetAccess',
  ],
  note:
    'A coach-set sleep target for one athlete as hours a night (min and max), with its source and reason. Health data of a possibly minor athlete. '
    + 'READ AND WRITTEN ONLY BY athleteNutritionTargets.ts (NUTRI-2 N2-6b): the guard named here fails if any other file names the sleep-target table. '
    + 'Its gate is assertTargetAccess: an active coach, organization_admin or admin membership in this organization plus assertActorCanAccessAthlete, one refusal message '
    + 'for every refusal; staff reach it through /api/pilot/coach/athlete-nutrition-targets (requireRole first). Guardians, volunteers, board and platform owner get nothing from it. '
    + 'THE ATHLETE reads the band in force for themselves through /api/pilot/athlete/nutrition-plan (readOwnNutritionPlan: a coach override with its time, else the plan 2.4 age default resolved by the same resolveSleepBand the rules use; no reason or setter). '
    + 'NO PARENT READ PATH: parents do not read a sleep target or sleep alerts (NUTRI-2 section 3; they do not read sleep hours, OD-2026-12-16-005 ruling 2). '
    + 'Append-only: the newest row (the *_seq column) is in force; a change or a clear is a new row. Deleted with the athlete (ON DELETE CASCADE). '
    + 'Coach-set (OD-2026-12-19-001: the owner built targets into the app); typing-slip bounds only, not policy.'
    + ' The rules loader (nutritionRecoveryRules.ts, NUTRI-2 N2-8a part 2b) also reads the newest row through readRuleTargetFacts in this module, after its caller\'s own gate, for the athletes the caller passes, to compare the 7-day sleep average with its lower end.'
};

/**
 * An alert the nutrition and recovery rules raised, pilot.nutrition_recovery_alerts (NUTRI-2 N2-2b). One entry, shared by its fields.
 */
const NUTRITION_RECOVERY_ALERT_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: ['nutritionRecoveryAlertsNoReaderYet.test.ts#MAY_NAME_THE_TABLES'],
  note:
    'An alert for one athlete: the rule, the value that was outside its band, the band\'s threshold, unit, window and source, and the setting that set the band. '
    + 'NO CODE READS IT YET: the guard named here fails if any file other than the migration, its runner, its suite and this registry '
    + 'names the table. The reader and writer (plan PRs N2-8a and N2-8b) go through requireRole and assertActorCanAccessAthlete and must name their gate here '
    + 'when they land. Append-only. Deleted with the athlete (ON DELETE CASCADE). OD-2026-12-19-001 (the owner built alerts and readiness and hold inputs into the app). '
    + 'An alert states a fact (a value outside a band) and never names a condition. A parent reads none of it here: parent alerts come only through the N2-13 reader, '
    + 'behind a switch that ships off until the owner answers Question 4 (NUTRI-2 section 3).'
};

/**
 * What a coach did about an alert, pilot.nutrition_recovery_alert_actions (NUTRI-2 N2-2b). One entry, shared by its fields.
 */
const NUTRITION_RECOVERY_ALERT_ACTION_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: ['nutritionRecoveryAlertsNoReaderYet.test.ts#MAY_NAME_THE_TABLES'],
  note:
    'A coach\'s action on an alert: acknowledged, overridden with a reason, or hold_placed with the id of the hold the coach placed through the existing hold path (the app never places a hold itself). '
    + 'NO CODE READS IT YET: the guard named here fails if any file other than the migration, its runner, its suite and this registry '
    + 'names the table. The reader and writer (plan PRs N2-8a and N2-8b) go through requireRole and assertActorCanAccessAthlete and must name their gate here '
    + 'when they land. Append-only. Deleted with the athlete (ON DELETE CASCADE). OD-2026-12-19-001 (the owner built alerts and readiness and hold inputs into the app). '
    + 'An alert states a fact (a value outside a band) and never names a condition. A parent reads none of it here: parent alerts come only through the N2-13 reader, '
    + 'behind a switch that ships off until the owner answers Question 4 (NUTRI-2 section 3).'
};

/**
 * The rule-run log, pilot.nutrition_recovery_rule_runs (NUTRI-2 N2-2b). One entry, shared by its fields.
 */
const NUTRITION_RECOVERY_RULE_RUN_TIER: FieldTierEntry = {
  tier: 'athlete_record',
  enforcedBy: ['nutritionRecoveryAlertsNoReaderYet.test.ts#MAY_NAME_THE_TABLES'],
  note:
    'One run of the rules for one athlete: ok or failed with an error class, so a screen can say alerts could not be checked. '
    + 'NO CODE READS IT YET: the guard named here fails if any file other than the migration, its runner, its suite and this registry '
    + 'names the table. The reader and writer (plan PRs N2-8a and N2-8b) go through requireRole and assertActorCanAccessAthlete and must name their gate here '
    + 'when they land. Append-only. Deleted with the athlete (ON DELETE CASCADE). OD-2026-12-19-001 (the owner built alerts and readiness and hold inputs into the app). '
    + 'An alert states a fact (a value outside a band) and never names a condition. A parent reads none of it here: parent alerts come only through the N2-13 reader, '
    + 'behind a switch that ships off until the owner answers Question 4 (NUTRI-2 section 3).'
};

// Slice 9 of item 21 (WORK ITEM ALGO-IMPROVE-S9-DELIVERED): which option the work was, and its sessions.
const EXECUTION_DELIVERY_TIER: FieldTierEntry = {
  tier: 'organization',
  enforcedBy: [
    'access.ts#assertActorCanAccessAthlete',
    'access.ts#accessibleAthleteIds',
    '../../../app/api/pilot/coach/intervention-executions/route.ts#EXECUTION_ROLES',
    '../../../app/api/pilot/coach/intervention-review/route.ts#REVIEW_ROLES',
  ],
  note:
    'On an athlete\'s intervention execution: which drill or workout version the work was and at what level, the gym '
    + 'day that was recorded, and one gym day per delivered session. A lineage id, a version, a level and days; the '
    + 'writers (recordExecutionDelivery, correctExecution) take an option only from this gym\'s library, which the '
    + 'database does not check. STAFF ONLY: every reader and writer goes through interventionExecutions.ts, and its two routes, '
    + 'coach/intervention-executions and coach/intervention-review, refuse all but coach, organization admin and admin, '
    + 'take the gym from the session, and drop every row whose athlete the caller may not reach before anything is '
    + 'returned (assertActorCanAccessAthlete for one athlete, accessibleAthleteIds for a list). Athletes, guardians, '
    + 'the board and platform_owner are refused. Work in progress takes its option once and more days in place; a '
    + 'correction copies or restates them onto its new version and leaves the old version as it was. Deleted '
    + 'with the athlete (ON DELETE CASCADE), as the rest of the record is.',
};

/**
 * The SHADOW knowledge ladder, pilot.knowledge_ladder_snapshots and _supersessions (build item 13, reader item 16).
 * One entry, shared by every column of both tables.
 */
const KNOWLEDGE_LADDER_TIER: FieldTierEntry = {
  tier: 'organization',
  enforcedBy: [
    'knowledgeLadderReader.ts#readKnowledgeLadderStates',
    'knowledgeLadderReader.ts#KNOWLEDGE_LADDER_READ_ROLES',
    '../../../app/api/pilot/shadow/knowledge-projection/route.ts#isKnowledgeLadderReader',
  ],
  note:
    'A child\'s saved pattern and lesson evaluations: ids, tiers, verdicts and reason codes, no free text (#2967 release gate (a)). '
    + 'STAFF ONLY: the one reader (knowledgeLadderReader.ts, item 16) refuses all but coach and organization admin before it reads, '
    + 'takes the gym from the session, and leaves out a soft-deleted athlete; athletes, guardians, the board and platform_owner are refused. '
    + 'It returns states and reason codes only: never the lesson label, ruling C\'s or either test\'s verdict, the evaluation JSON, '
    + 'the admitted report ids or the bar ids. Behind PPBF_KNOWLEDGE_LADDER_READER_ENABLED, off by default. Append-only; deleted with the '
    + 'athlete (ON DELETE CASCADE), not de-identified. The public-surface denylist entry pilot.knowledge_ladder stays.',
};

/** Slice 12 of item 21 (ALGO-IMPROVE-S12-DRAFTS): pilot.improvement_drafts, every column, in the table's order. */
export const IMPROVEMENT_DRAFT_COLUMNS = [
  'organization_id', 'row_id', 'draft_id', 'row_kind', 'athlete_id', 'created_by_account_id', 'created_at', 'request_key',
  'limit_rows', 'deidentified_at', 'target_kind', 'behaviour_key', 'gap_id', 'harder_lineage', 'harder_version', 'harder_level',
  'asked_on', 'target_chosen_on', 'algorithm_version', 'ordering', 'list', 'outcome', 'option_kind', 'option_lineage',
  'option_version', 'option_demand_level', 'option_contact_level', 'option_from_full_list', 'closed_as', 'reason',
  'confirmations', 'without_7_day_number', 'decided_on', 'decision_id',
] as const;
const IMPROVEMENT_DRAFT_TIER: FieldTierEntry = {
  tier: 'organization',
  enforcedBy: [
    'wallDisplayPrivacy.test.ts', 'wallOfNamesPrivacy.test.ts', 'improvementDrafts.ts#reaches', 'access.ts#assertActorCanAccessAthlete',
    'improvementDrafts.pg.test.ts',
  ],
  note:
    'A coach\'s list of options for one athlete, and its outcome (SHADOW_IMPROVE_DESIGN.md 7.2): ids, versions, levels, '
    + 'days and codes, and the asker\'s request key; its checks refuse, in the list and the confirmations, the known name and '
    + 'word keys, limit row ids under their known keys and any text with a space in it. The request key is the asker\'s own '
    + 'text: the read never returns it and the purge empties it. STAFF ONLY (7.2). Its first row is written and read by improvementDrafts.ts (slice 12), asked for '
    + 'through app/api/pilot/shadow/options and no other route, behind DECISION_LOOP_ROLES, an active staff seat and the athlete chokepoint, on the athlete stored on the '
    + 'row. An outcome is written by improvementOutcomes.ts (slice 13), behind the same gate: a close, or an '
    + 'acceptance, asked for through app/api/pilot/shadow/options/accept and .../close and no other route. An acceptance is read again '
    + 'by improvementIssue.ts (slice 14b), which gives it out, and by improvementOpenChoices.ts (slice 15c-3), which lists for one athlete '
    + 'what was chosen and not given out, through app/api/pilot/shadow/options, behind the same gate. The slice that '
    + 'adds another names it here. The purge gives it '
    + 'the token of the person\'s reports, empties limit_rows, request_key, gap_id and decision_id, and cuts created_at to the day.',
};

/** Slice 14a of item 21 (ALGO-IMPROVE): pilot.improvement_issues, every column, in the table's order. */
export const IMPROVEMENT_ISSUE_COLUMNS = [
  'organization_id', 'acceptance_id', 'athlete_id', 'assignment_id', 'workout_issue_id', 'issued_by_account_id', 'issued_at',
  'limit_rows', 'confirmations',
] as const;
const IMPROVEMENT_ISSUE_TIER: FieldTierEntry = {
  tier: 'organization',
  enforcedBy: [
    'wallDisplayPrivacy.test.ts', 'wallOfNamesPrivacy.test.ts', 'improvementDrafts.ts#reaches', 'access.ts#assertActorCanAccessAthlete',
    'improvementIssueStorage.pg.test.ts', 'improvementIssue.pg.test.ts',
  ],
  note:
    'Which work was issued for an option a coach accepted for one athlete (SHADOW_IMPROVE_DESIGN.md 7.2): ids, the limit rows '
    + 'shown at issue and what the coach confirmed, from two fixed lists; no words and no limit\'s value. STAFF ONLY: written and read by '
    + 'improvementIssue.ts (slice 14b), through app/api/pilot/shadow/options/issue, and read by improvementOpenChoices.ts (slice 15c-3), '
    + 'through app/api/pilot/shadow/options, whose answer has the day and the number of steps, and no other route, behind DECISION_LOOP_ROLES, an '
    + 'active staff seat and the athlete chokepoint, on the athlete stored on the acceptance. Never edited. Deleted with the athlete (ON DELETE CASCADE), '
    + 'not de-identified: the record that stays after the final purge is the acceptance, on improvement_drafts, under its token.',
};

/**
 * Field-level sensitivity -- the registry that did not exist anywhere until
 * #200. Before this map, the platform's only field-level statements were
 * two denylists inside wall test files, scoped to the wall. A guardian
 * digest, a donor report, and the body-composition group each need the same
 * answers, so the assignments live here and the tests read this module.
 *
 * An entry is a CLAIM about current enforcement, not an aspiration: every
 * enforcedBy names real code, and adding a field means naming where its
 * tier is enforced -- if nowhere, the enforcement gap is the work item, not
 * the map entry.
 */
export const FIELD_TIERS: Readonly<Record<string, FieldTierEntry>> = {
  'athletes.full_name': {
    tier: 'organization',
    enforcedBy: ['wallDisplay.ts#resolveDisplayVisibility'],
    note: 'Reaches the public tier ONLY through a dated, guardian-signed consent row; defaults to initials.',
  },
  'athletes.name_for_families': {
    tier: 'organization',
    enforcedBy: ['nameForFamilies.ts#confirmedNamesForFamilies', 'achievements.ts#toFamilyMentorship'],
    note:
      'The name staff confirmed for other families (Jason 2026-12-26). The one part of a paired child\'s '
      + 'record a family of the same gym is sent, on the mentorship read; null until confirmed.',
  },
  'athletes.dob': {
    tier: 'athlete_record',
    enforcedBy: ['access.ts#assertActorCanAccessAthlete', 'entities.ts#getAthletesForCoach'],
    note:
      'The roster list (athletes/list, getAthletesForCoach) returns dob to every coach of the athlete\'s gym '
      + 'since issue #1480 PR C (OD-2026-10-11-007), matching athletes/get + athletes/update + intake/domain-get, '
      + 'which go through assertActorCanAccessAthlete; until then the roster blanked it for athletes the coach '
      + 'had no assignment or live coverage on. profile/roster selects dob to feed the portrait age gate and never '
      + 'returns it. coach/development-block-templates reads it through developmentBlockTemplates.ts after '
      + 'assertActorCanAccessAthlete and returns only an adult/not-adult boolean. Organization admins still read it org-wide, which is exactly what keeps this '
      + 'athlete_record rather than minor_circle. getAthletesForCoach now bounds only the gym and deletion. '
      + 'A null (unrecorded) dob is treated as a minor wherever age gates anything (wallDisplay.ts#isMinor).',
  },
  'athletes.weight_class': {
    tier: 'organization',
    enforcedBy: ['organizationScope.convention.test.ts'],
    note:
      'A record about a person\'s body; the public floor is separately held by the wall denylist '
      + '(wallOfNamesPrivacy.test.ts). Org-wide for staff through athletes/list: a coach matching people '
      + 'for sparring or picking up cover needs it across the gym.',
  },
  'athletes.gym_status': {
    tier: 'organization',
    enforcedBy: ['organizationScope.convention.test.ts'],
    note:
      'Public floor held by the wall denylist; org-wide for staff through athletes/list -- who is '
      + 'active is what a coach plans a floor from.',
  },
  'athletes.emergency_contact': {
    tier: 'athlete_record',
    enforcedBy: ['access.ts#assertActorCanAccessAthlete', 'entities.ts#getAthletesForCoach'],
    note:
      'A phone number belonging to somebody who never agreed to appear anywhere; forbidden on every '
      + 'public read (wall denylist). Readable by every coach of the athlete\'s gym, on the roster list and per '
      + 'athlete through assertActorCanAccessAthlete, since issue #1480 PR C (OD-2026-10-11-007; staff see '
      + 'everything, OD-2026-10-13-006, which keeps a PARENT to relationship only). The roster export '
      + '(admin/export/roster) still carries it and is gated to organization_admin alone.',
  },
  'account_profiles.photo_blob_path': {
    tier: 'minor_circle',
    enforcedBy: ['profileVisibility.ts#decidePortrait', '../../../app/api/pilot/profile/roster/route.ts#portraitPendingSince'],
    note:
      'photo_content_type and photo_review_state travel with it. The circle is applied '
      + 'per-relationship by profileDb.ts, which calls assertActorCanAccessAthlete FIRST and then '
      + 'narrows -- the record tier is the floor, never the ceiling. A pending portrait\'s upload time '
      + '(profile/roster portrait_pending_since) goes to a coach caller only, by role: every coach of the '
      + 'gym may look and decide (OD-2026-10-12-016 Q5; OD-2026-12-03-015), the face itself still only '
      + 'through the review route that records the look.',
  },
  'account_profiles.display_nickname': {
    tier: 'minor_circle',
    enforcedBy: ['profileVisibility.ts#decideRingName'],
    note: 'The ring name travels with the face, so there is one answer to "who can see my kid\'s stuff".',
  },
  'sessions.rpe': {
    tier: 'athlete_record',
    enforcedBy: ['access.ts#assertActorCanAccessAthlete'],
  },
  'sessions.duration_minutes': {
    tier: 'athlete_record',
    enforcedBy: ['access.ts#assertActorCanAccessAthlete'],
    note: 'Minutes the athlete says they trained, answered at check-out. Same audience as sessions.rpe.',
  },
  'sessions.session_type': {
    tier: 'athlete_record',
    enforcedBy: ['access.ts#assertActorCanAccessAthlete', 'familyRecordView.ts#SESSION_WITHHELD_FROM_FAMILY_FIELDS'],
    note: 'The athlete\'s own check-out tag (OD-2026-10-17-023). Staff reads as sessions.rpe; withheld from '
      + 'every family read and from athlete session reads, except an athlete 18 or over by the stored date of '
      + 'birth reading their own session through sessions/get (familyRecordView.ts toAdultOwnSession; D18, an AI '
      + 'decision under Jason\'s 2026-12-11 words). The athlete\'s own after-sparring check reads a '
      + 'due flag derived from it (sparring-symptoms route, the athlete only), never the value itself.',
  },
  'sessions.enjoyment': {
    tier: 'athlete_record',
    enforcedBy: ['access.ts#assertActorCanAccessAthlete', 'familyRecordView.ts#SESSION_WITHHELD_FROM_FAMILY_FIELDS'],
    note: 'The athlete\'s own 1-5 answer to "How much did you enjoy it?" at check-out (OD-2026-10-17-026 (a)). '
      + 'Staff read it as sessions.rpe; withheld from every family read and from athlete session reads, except an '
      + 'athlete 18 or over by the stored date of birth reading their own session through sessions/get '
      + '(familyRecordView.ts toAdultOwnSession; D18, an AI decision under Jason\'s 2026-12-11 words). Written only by the athlete (validation.ts assertDurationWrittenByAthlete).',
  },
  'sessions.notes': {
    tier: 'athlete_record',
    enforcedBy: [
      '../../../app/api/pilot/coach/athlete-session-note/route.ts#GET',
      'sessionNotes.ts#getTodaySessionNote',
      '../../../app/api/pilot/coach/shared-session-notes/route.ts#GET',
      'sessionNotes.ts#listTodaySharedSessionNotes',
      'passbook.ts#mapSession',
      'access.ts#assertActorCanAccessAthlete',
      'sessionNotes.ts#isSessionNoteWriter',
      'entities.ts#upsertSession',
    ],
    note:
      'Free text typed for a coach at check-in -- in the shipped UI, by the ATHLETE. The '
      + 'previous entry said "a coach typed about a child", and was wrong in both halves.'
      + '\n\n'
      + 'AUTHORSHIP IS NOT ESTABLISHED, and "the athlete wrote it" is NOT a safe assumption. '
      + 'AthleteWorkspace is the only shipped UI that writes this column, but it is not the '
      + 'only writer: POST /api/pilot/sessions still lets organization_admin and coach CREATE a '
      + 'session carrying their own text (no screen does; scripts/pilot-gate.mjs does), and a laptop seeder (scripts/seed-data.ts, '
      + 'retired 2026-10-03, OD-2026-10-03-002 section 10) bulk-loaded notes from CSV. The row carries no author or last-editor column, so no reader can be '
      + 'told who wrote any given note, so the honest caption names nobody.'
      + '\n\n'
      + 'ONLY THE WRITER EDITS (OD-2026-10-06-025 ruling 4, Jason 2026-10-06). The text of an '
      + 'existing note may be changed only by the athlete whose session it is. That is a '
      + 'STAND-IN for the writer, not proof of one: the row cannot say who typed the text, so a '
      + 'session staff created with their own words, or a seeded row, is treated as the athlete\'s '
      + 'too (the staff-notes table that follows is where an author column belongs). '
      + 'isSessionNoteWriter decides; upsertSession enforces it inside the UPDATE itself, so a '
      + 'coach or organization admin who sends different text, or who moves the session to '
      + 'another athlete, is refused (403 SESSION_NOTE_WRITER_ONLY) and the stored bytes stay as '
      + 'they were. Staff writes that leave the text alone still update the other columns. Staff '
      + 'add a note of their own instead of rewriting the athlete\'s.'
      + '\n\n'
      + 'THE ENFORCED TIER IS athlete_record. The dedicated staff route (A-FIN-08) is gated by '
      + 'assertActorCanAccessAthlete -- since issue #1480 (OD-2026-10-11-007) every coach of the '
      + 'athlete\'s gym, or an organization admin. That replaced OD-2026-10-05-024 ruling 2 '
      + '(coach of record or a covering coach with a live grant). '
      + '/api/pilot/sessions/list returns the whole session record behind the same gate.'
      + '\n\n'
      + 'LINKED GUARDIANS ARE EXCLUDED. The passbook omits the key entirely for a parent '
      + 'rather than sending null, because null would assert that no note exists. Absence '
      + 'means "not in your audience". The athlete still reads their own.'
      + '\n\n'
      + 'SYSTEM TEXT IS NOT NOTE TEXT. The A-FIN-01 placeholder and the historical '
      + '"Auto check-in readiness GREEN/YELLOW/RED" rows are suppressed for every reader, '
      + 'including the athlete, by shared/sessionNoteSemantics.ts. They remain stored '
      + 'unchanged; no migration rewrote them. An EMPTY note is suppressed on the same '
      + 'ground: the column is not null, but nothing in the schema forbids an empty or '
      + 'whitespace-only string, and the CSV seeder does not go through the write path that '
      + 'would reject one.',
  },
  'waivers.signed_by_name': {
    tier: 'athlete_record',
    enforcedBy: ['wallOfNamesPrivacy.test.ts'],
    note: 'The family\'s own paperwork; public gates need only type, status, signer ROLE, and date.',
  },
  'waivers.notes': {
    tier: 'athlete_record',
    enforcedBy: ['wallOfNamesPrivacy.test.ts'],
  },
  'medical_intake.clearance_status': {
    tier: 'athlete_record',
    enforcedBy: ['wallOfNamesPrivacy.test.ts'],
  },
  'athlete_development_block_objectives.objective': {
    tier: 'athlete_record',
    enforcedBy: ['athleteDevelopmentBlockObjectives.ts#getBlockObjective'],
    note:
      'A coach-authored sentence about one athlete\'s development, including -- since the owner '
      + 'decision of 2026-08-28 that admitted the nutrition_body_composition domain -- body-composition '
      + 'objectives about a named minor. This entry read `organization` for exactly as long as that was '
      + 'true: the reads were organization-scoped and nothing narrower was enforced, and the gap was '
      + 'recorded here as the work item. The second owner decision of 2026-08-28 -- reads are for '
      + '"Admin, Coach, Athlete, Guardian" -- closed it BEFORE any read surface shipped, which is the '
      + 'order this registry exists to insist on. Every read now resolves its parent block through '
      + 'getDevelopmentBlock, which calls assertActorCanAccessAthlete, so an org admin reaches their '
      + 'gym, a coach reaches their own and actively covered athletes, an athlete reaches themselves, a '
      + 'guardian reaches their linked child, and platform_owner and board reach none of it. The first '
      + 'read surface has now shipped, and it is staff-only: GET/POST/PATCH '
      + '/api/pilot/coach/development-block-objectives, rendered by /coach/development-blocks. It does '
      + 'the thing this entry demanded of whichever route shipped first -- it passes the real '
      + 'ActorIdentity from requirePrincipal into getDevelopmentBlock rather than reconstructing one, '
      + 'and it imports no database handle of its own, so the module\'s gate is the only thing between '
      + 'a caller and these rows. privacyTiers.test.ts pins both facts rather than leaving them to this '
      + 'prose. A family read surface followed in the same branch -- GET '
      + '/api/pilot/athlete/development-blocks, behind /athlete/development-blocks and '
      + '/parent/development-blocks -- and it is read-only by construction rather than by convention: '
      + 'that route file declares no POST and no PATCH, so there is no write verb for a page to call. '
      + 'Its athlete arm takes the subject from the session and ignores any athlete_id in the query, '
      + 'and its parent arm requires one and puts it through the same gate. That route answers with an '
      + 'ENUMERATED PROJECTION, not the stored row: it began as a spread, which sent '
      + 'created_by_account_id, organization_id, created_at and updated_at to an athlete or a parent '
      + 'in JSON that neither screen rendered -- a page not rendering a field is not the same as a '
      + 'family not receiving it. It now names each field, and its test pins the exact key set of a '
      + 'block AND of an objective. Since the owner decision of 2026-08-28 it also carries '
      + 'created_by_name: the coach as a NAME, resolved through achievements.ts#getCoachDisplayName '
      + 'in the PRINCIPAL\'s organization and floored at the phrase "Your coach", never the account '
      + 'id -- which is the one read on that route reaching a table other than these two, and it '
      + 'reaches pilot.accounts for staff identity rather than anything about the athlete. Note also '
      + 'that pilot.goals.category is a '
      + 'SEPARATE surface and still withholds Weight Loss / Weight Gain; the domain decision was about '
      + 'coach-authored objectives and did not reverse that one.',
  },
  'athlete_development_blocks.training_emphasis': {
    tier: 'athlete_record',
    enforcedBy: ['athleteDevelopmentBlocks.ts#getDevelopmentBlock'],
    note:
      'The coach\'s own words about what a multi-week block is for, stored verbatim and read back '
      + 'verbatim. Nothing parses, classifies or scores it. Listed separately from the objective field '
      + 'because it is the parent record and the one that carries athlete_id: every athlete-scoped read '
      + 'in this slice resolves through it, so if this entry\'s claim is wrong the objectives entry is '
      + 'wrong too. Reads go through assertActorCanAccessAthlete (owner decision 2026-08-28, "Admin, '
      + 'Coach, Athlete, Guardian"); writes additionally require an active organization_memberships row '
      + 'in a DEVELOPMENT_BLOCK_WRITE_ROLES role ("Admin and coaches", same day). Three routes now '
      + 'reach these rows: /api/pilot/coach/development-blocks and '
      + '/api/pilot/coach/development-block-objectives for staff, and GET '
      + '/api/pilot/athlete/development-blocks for an athlete or their guardian. They sit behind '
      + '/coach/development-blocks, /athlete/development-blocks and /parent/development-blocks. Not '
      + 'one of them imports a database handle, so every DEVELOPMENT-BLOCK ROW they answer with '
      + 'arrives through this module; that is what makes the enforcedBy above the whole story rather '
      + 'than one path of four, and privacyTiers.test.ts fails if a fourth route is added that does '
      + 'otherwise. (The family route also resolves a coach display name through '
      + 'achievements.ts#getCoachDisplayName, which reads pilot.accounts in the principal\'s '
      + 'organization. That is staff identity, not a block row, and it is named here so the sentence '
      + 'above is not read as claiming more than it does.) The family route carries no write verb at '
      + 'all, which is why the audience widening of 2026-08-28 did not widen the author set the '
      + 'sentence above records.',
  },
  'athlete_track_session_progress.state': {
    tier: 'athlete_record',
    enforcedBy: [
      'athleteTrackProgress.ts#markTrackSession',
      'athleteTrackProgress.ts#unmarkTrackSession',
      'athletePlanProgress.ts#getAthletePlanProgress',
    ],
    note:
      'The coach\'s done or skipped mark on one session of a child\'s started class plan (lane '
      + 'W6-TRK). A coach\'s statement, nothing inferred from issued workouts, attendance or logs, '
      + 'and nothing counted: no percent, no "behind". There is no free-text column, so no reason '
      + 'for a skip (an injury, a hold, a family matter) can be stored. Written only through the '
      + 'first two functions above and read only through the third: an active membership in a '
      + 'development-block writing role, and an athlete the actor reaches; one it will not reach is '
      + 'a hidden not-found. The read returns facts only (no count, percent or "behind"). No '
      + 'family route reads these rows.',
  },
  'goals.category': {
    tier: 'athlete_record',
    enforcedBy: ['contracts.ts#GOAL_CATEGORIES'],
    note:
      'Weight Loss / Weight Gain were withheld from the vocabulary until 2026-08-28 and are now '
      + 'admitted: the explicit owner decision this note said the registry "makes possible and '
      + 'deliberately does not make" was made, this registry having shipped. The tier did NOT move. '
      + 'A widened vocabulary is not a widened audience -- goals.category stays athlete_record, and '
      + 'the same decision admitted the coach-authored counterpart '
      + '(athlete_development_block_objectives.objective) so the two surfaces stop disagreeing about '
      + 'the same subject. shadowAuthority.ts still refuses weight_cut in conversation, and the goal '
      + 'form still routes a weight goal to the athlete\'s coach and guardian.',
  },
  'feedback_submissions.body': {
    tier: 'organization',
    enforcedBy: ['feedback.ts#PLATFORM_FEEDBACK_SQL'],
    note:
      'Diverges from the tier in BOTH directions, and both are deliberate. Stricter: a safeguarding '
      + 'body is org-admin triage only, nulled for the platform owner, never quoted outside the queue '
      + '(athleteVoice.ts files a pointer, not text). Looser: a product-routed body travels verbatim, '
      + 'cross-org, to the platform owner via PLATFORM_FEEDBACK_SQL -- de-identified by column, but '
      + 'the text is the text. The route decides which regime applies, frozen at write time.',
  },
  'safety_escalations.source_type': {
    tier: 'athlete_record',
    enforcedBy: ['escalationLadder.ts#listEscalations'],
    note:
      'athlete_voice rows are stricter than the tier says: excluded from every coach-scoped read, '
      + 'because their existence alone says a child said something and the coach may be who it is about. '
      + 'shadow_disclosure rows reach the coach of record and covering coach by ruling (OD-2026-10-01-008 s3); '
      + 'a SHADOW message naming gym staff is filed as athlete_voice instead. '
      + 'sparring_symptom rows (sparringSymptoms.ts) go to the gym recipient setting, by default the coach of '
      + 'record and covering coach (OD-2026-10-17-029); their reason names the ticked items, never a score.',
  },
  'scheduler_attendance.checked_in_by_account_id': {
    tier: 'organization',
    enforcedBy: ['wallDisplayPrivacy.test.ts'],
    note: 'Who checked a child in is staff bookkeeping; it never reaches a public surface.',
  },
  'scheduler_attendance.checked_in_by_role': {
    tier: 'organization',
    enforcedBy: ['wallDisplayPrivacy.test.ts'],
    note: 'Which KIND of staff checked a child in is the same bookkeeping as who; never public.',
  },
  'training_holds.reason_text': {
    tier: 'organization',
    enforcedBy: ['../../../app/api/pilot/training-holds/route.ts#athleteFacing'],
    note:
      'Staff-facing detail behind a hold. The athlete and their guardians read the athlete-safe '
      + 'projection (explanation, lift condition, scope) and never this field.',
  },
  'training_holds.athlete_explanation': {
    tier: 'athlete_record',
    enforcedBy: ['../../../app/api/pilot/training-holds/route.ts#athleteFacing'],
    note: 'Written FOR the athlete: age-appropriate, non-punitive, required at placement.',
  },
  'athlete_injuries.staff_note': {
    tier: 'organization',
    enforcedBy: [
      'athleteInjuries.ts#listFamilyInjuries',
      '../../../app/api/pilot/athlete/injuries/route.ts#GET',
      '../../../app/api/pilot/coach/injuries/route.ts#assertStanding',
    ],
    note:
      'What a person reported or a clinician stated, in staff words. Coaches and organization admins read it '
      + 'through /api/pilot/coach/injuries; the athlete and their guardians read their own injuries through the '
      + 'family projection, which never selects this column (owner decision 2026-10-04).',
  },
  'assessments.conditions_note': {
    tier: 'organization',
    enforcedBy: [
      'intake.ts#assessmentColumnsForReader',
      '../../../app/api/pilot/athlete/assessments/route.ts#fromHistory',
      '../../../app/api/pilot/athlete/assessments/route.ts#fromMobility',
    ],
    note:
      'Free text a staff member typed about the conditions of a test. Staff-only by Jason\'s ATHL-1 Q2 '
      + 'ruling ("the note stays staff-only", quoted in assessmentResults.ts, restated in mobilityTests.ts). The '
      + 'athlete-record read selects it only for staff (assessmentColumnsForReader), and the adult athlete\'s '
      + 'own results route (20D-F1 A) builds its answer from an allowlist that leaves it out.',
  },
  'shadow_formula_observations.check_in_answers': {
    tier: 'athlete_record',
    enforcedBy: [
      'access.ts#assertActorCanAccessAthlete',
      '../../../app/api/pilot/shadow/formulas/results/route.ts#excludeFormulaIds',
      '../../../app/api/pilot/shadow/formulas/observations/route.ts#checkInAnswerRefused',
      'formulas/runner.ts#CHECK_IN_BASELINE_POLICY',
    ],
    note:
      'A child\'s daily check-in answers (sleep_hours, energy, soreness, stress, mood), copied by the check-in into numeric '
      + 'observations, and the personal baseline (MVP-09) results and snapshots built from them (Jason '
      + '2026-10-17, OD-2026-10-17-020; lane L50). Same readers as the check-in answers themselves: the athlete '
      + '(their own), and coach / organization admin / admin through assertActorCanAccessAthlete '
      + '(/coach/athlete-intelligence). PARENTS READ NONE OF IT (Overwatch QD2, 2026-10-17): check-in answers '
      + 'have no parent surface, so a number derived from them must not open one -- GET '
      + '/api/pilot/shadow/formulas/results passes excludeFormulaIds [MVP-09] for a parent, and a parent view '
      + 'needs its own ruling from Jason. Only the check-in writes these values: the observations route refuses '
      + 'numeric writes into check-in contexts and superseding a check-in answer, and the runner refuses an '
      + 'MVP-09 for these items built from anything else. Deleted with the athlete row (ON DELETE CASCADE), as '
      + 'the check-ins are. Any new reader of pilot.shadow_formula_results that a parent can reach must apply '
      + 'the same exclusion.',
  },
  // NUTRI-1 PR 2 (docs/current/NUTRI1_PLAN.md, sections 4.5 and 7). Two
  // check-in answers, stored on the row like the rest and read by the same
  // people: the athlete (their own) and the gym's staff through the gate.
  'athlete_check_ins.sleep_opportunity_hours': {
    tier: 'athlete_record',
    enforcedBy: [
      '../../../app/api/pilot/athlete/check-in/route.ts#requireOwnAthleteId',
      '../../../app/api/pilot/coach/athlete-check-in/route.ts#ATHLETE_CHECK_IN_READ_ROLES',
      '../../../app/api/pilot/parent/athlete-recovery/route.ts#assertActorCanAccessAthlete',
      'youthRecoveryRead.ts#readYouthRecovery',
      'access.ts#assertActorCanAccessAthlete',
      'nutriRecoveryCheckInGuard.test.ts',
    ],
    note:
      'Hours the athlete set aside for sleep (D-PK74-4, the owner\'s recovery-log field). The athlete writes and '
      + 'reads their own; coach / organization admin / admin read it through assertActorCanAccessAthlete. '
      + 'A PARENT READS THIS ONE FIELD AND FATIGUE, FOR A YOUTH ONLY (OD-2026-12-16-005 ruling 2; NUTRI-1 PR 11b): '
      + 'GET /api/pilot/parent/athlete-recovery runs requireRole(parent), assertActorCanAccessAthlete (the guardian '
      + 'link) and the youth check (a date of birth on file that shows under 18; none on file is refused), then youthRecoveryRead.ts, which selects exactly these two columns and the date, '
      + 'from the gym day after the athlete\'s own "who can see this" lines went live (PARENT_RECOVERY_FROM, fails '
      + 'closed while unset), today and the 14 gym days before it, at most 14 rows. No other check-in answer reaches a parent, and the '
      + 'check_in_answers entry above is untouched. The sleep-opportunity hours themselves are recorded, never judged: '
      + 'nothing compares them with a band, target or warning, and no baseline reads them (the guard test pins that); the rules loader reads the hours slept, not this answer.',
  },
  'athlete_check_ins.fatigue': {
    tier: 'athlete_record',
    enforcedBy: [
      '../../../app/api/pilot/athlete/check-in/route.ts#requireOwnAthleteId',
      '../../../app/api/pilot/coach/athlete-check-in/route.ts#ATHLETE_CHECK_IN_READ_ROLES',
      '../../../app/api/pilot/coach/learning-days/route.ts#LEARNING_DAYS_READ_ROLES',
      '../../../app/api/pilot/parent/athlete-recovery/route.ts#assertActorCanAccessAthlete',
      'youthRecoveryRead.ts#readYouthRecovery',
      'access.ts#assertActorCanAccessAthlete',
      'nutriRecoveryCheckInGuard.test.ts',
    ],
    note:
      'Perceived fatigue, 1-5, higher is worse (D-PK74-4). Same readers as the sleep opportunity hours above: '
      + 'the athlete (their own) and the gym\'s staff through assertActorCanAccessAthlete, on today\'s check-in '
      + 'and, as one of the swept 1-5 answers, the 14-day learning-days history (same roles, same gate). A linked parent '
      + 'of a YOUTH reads it, read only, through GET /api/pilot/parent/athlete-recovery (OD-2026-12-16-005 ruling 2; '
      + 'NUTRI-1 PR 11b): the same gate, window and floor as the sleep opportunity above, in the athlete\'s own words '
      + 'for the number. No other family read path. Not one of the five MVP-09 baseline items, and never blended with readiness. '
      + 'Compared with a coach-set threshold in ONE place: nutritionRecoveryRules.ts (NUTRI-2 N2-8a part 2b) reads the check-in answers (the hours slept, fatigue, soreness and energy only) through its own four-column reader, after its caller\'s own gate, and the rules engine warns when a coach has switched that rule on (a warning, never a clearance or a hold by itself).',
  },
  'shadow_formula_observations.body_weight': {
    tier: 'athlete_record',
    enforcedBy: [
      'athleteBodyMass.ts#bodyMassVisibleTo',
      'athleteBodyMass.ts#athleteIsYouth',
      '../../../app/api/pilot/coach/athlete-body-mass/route.ts#GET',
      '../../../app/api/pilot/parent/body-mass/route.ts#GET',
      'access.ts#assertActorCanAccessAthlete',
    ],
    note:
      'Body mass, from the athlete check-in and the sparring form, and the seven-day fast-change flag built on '
      + 'it (elite-boxing item 5; Jason 2026-10-04 "B everyone, youth limited", "Yes, keep org admin"). '
      + 'Staff reads go through assertActorCanAccessAthlete, which since issue #1480 (Jason 2026-10-12: '
      + '"lets make it coaches to whole gym", replacing OD-2026-10-05-024 ruling 2) admits every coach of '
      + 'the athlete\'s gym and the organization admin, for an adult and a youth alike. bodyMassVisibleTo '
      + 'narrows a YOUTH (and an athlete with no recorded date of birth) behind that gate only by role; '
      + 'a youth\'s weight follows the same whole-gym rule (OD-2026-10-12-016, Jason: "Any coach all coaches '
      + 'coach all athletes"). Parents read it for a youth only.',
  },
  'training_holds.reason_category': {
    tier: 'organization',
    enforcedBy: [
      '../../../app/api/pilot/training-holds/route.ts#athleteFacing',
      '../../../app/api/pilot/training-holds/route.ts#ownPastHold',
    ],
    note: "A 'medical' category is a health signal; it stays off the athlete-safe projection with the rest.",
  },
  'training_holds.lift_note': {
    tier: 'organization',
    enforcedBy: ['../../../app/api/pilot/training-holds/route.ts#ownPastHold'],
    note:
      'Staff words on why a hold was lifted. An adult athlete reading their own past holds (RETURN-1, 25E-F5) '
      + 'gets the athlete-safe set only, built by ownPastHold\'s allowlist; staff read the full row.',
  },
  'return_to_training_steps.planned_note': {
    tier: 'organization',
    enforcedBy: [
      '../../../app/api/pilot/coach/return-to-training/route.ts#assertStanding',
      '../../../app/api/pilot/athlete/injuries/route.ts#ownReturnPlan',
    ],
    note:
      'The coach\'s note on a planned week. Staff read it through the coach return-to-training route; an adult '
      + 'athlete reading their own weeks (RETURN-1, 25E-F1; Overwatch Q1 A) gets ownReturnPlan\'s allowlist, '
      + 'which leaves the coach\'s notes out. Parents and minors get no plan at all.',
  },
  'return_to_training_steps.advancement_note': {
    tier: 'organization',
    enforcedBy: [
      '../../../app/api/pilot/coach/return-to-training/route.ts#assertStanding',
      '../../../app/api/pilot/athlete/injuries/route.ts#ownReturnPlan',
    ],
    note: 'The coach\'s note on the decision to advance a week; staff only, left out of the adult athlete\'s own weeks.',
  },
  'return_to_training_plans.authority_source': {
    tier: 'organization',
    enforcedBy: [
      '../../../app/api/pilot/coach/return-to-training/route.ts#assertStanding',
      '../../../app/api/pilot/athlete/injuries/route.ts#ownReturnPlan',
    ],
    note:
      'Who set the rest period, in staff words; it can name a physician. Staff only; the adult athlete\'s own '
      + 'plan carries the event, date and state, never this.',
  },
  'athlete_contact_caps.highest_allowed_stage': {
    tier: 'organization',
    enforcedBy: ['athleteContactCaps.ts#assertCapAccess'],
    note:
      'A coach-set sparring limit for one child (map item 15). Staff only: an active coach or admin '
      + 'membership here AND assertActorCanAccessAthlete for that athlete, run with the membership '
      + 'role; athletes, guardians, board and platform_owner are refused. Whether the athlete or family '
      + 'should see their own cap is not decided, so nothing shows it to them.',
  },
  'athlete_contact_caps.max_hard_open_sessions_per_7_days': {
    tier: 'organization',
    enforcedBy: ['athleteContactCaps.ts#assertCapAccess'],
    note: 'The second coach-set sparring limit on the same row; same staff-only gate as the stage.',
  },
  'athlete_contact_caps.note': {
    tier: 'organization',
    enforcedBy: ['athleteContactCaps.ts#assertCapAccess'],
    note:
      'Free text a coach typed beside a child\'s sparring limit; it may carry the reason, which can be '
      + 'health-adjacent. Staff only, same gate as the limits; never shown to the athlete or family.',
  },
  'athlete_capacity_notes.note': {
    tier: 'organization',
    enforcedBy: ['athleteCapacityNotes.ts#assertNoteAccess'],
    note:
      'A coach\'s plain-text physical capacity note for one athlete (module 013 slice, OD-2026-10-08-002); '
      + 'it may carry what the coach saw of the athlete\'s condition, which can be health-adjacent. Staff only: an '
      + 'active coach or admin membership here AND assertActorCanAccessAthlete for that athlete, run with the '
      + 'membership role; athletes, guardians, board and platform_owner are refused. Whether the athlete or family '
      + 'should see these notes is not decided, so nothing shows them one.',
  },
  'athlete_heights.height_cm': {
    tier: 'organization',
    enforcedBy: ['athleteHeights.ts#assertHeightAccess', '../../../app/api/pilot/coach/athlete-height/route.ts#HEIGHT_ROLES'],
    note:
      "A child's standing height, entered by a coach, used only for a growth rate in cm per year "
      + '(OD-2026-10-17-026 (b); no maturity labels). Coach-only: an active coach or admin membership here AND '
      + 'assertActorCanAccessAthlete for that athlete, run with the membership role; athletes, guardians, board '
      + 'and platform_owner are refused, and the database guard requires the recorder to hold a staff seat in '
      + 'the gym. No athlete or family screen reads it.',
  },
  'athlete_minor_limits.value_number': {
    tier: 'organization',
    enforcedBy: ['athleteMinorLimits.ts#assertLimitAccess'],
    note:
      'A coach-set limit for one child (OD-2026-10-06-024 ruling 2): heat minutes per session or the '
      + 'most body weight they may cut, as a percentage. Staff only: an active coach or admin membership '
      + 'here AND assertActorCanAccessAthlete for that athlete, run with the membership role; athletes, '
      + 'guardians, board and platform_owner are refused. Whether the athlete or family should see their '
      + 'own limits is not decided, so nothing shows it to them.',
  },
  'athlete_minor_limits.value_text': {
    tier: 'organization',
    enforcedBy: ['athleteMinorLimits.ts#assertLimitAccess'],
    note: 'The supervision a coach requires for one child, in the coach\'s words; the staff gate for staff reads. THE ATHLETE reads the newest supervision words (words and time only, no note or setter) about themselves, ONLY WHILE they are a minor by the one age rule (an adult reads null), through /api/pilot/athlete/nutrition-plan (readOwnNutritionPlan in athleteNutritionTargets.ts, athlete role only, own sign-in, assertActorCanAccessAthlete).',
  },
  'athlete_minor_limits.note': {
    tier: 'organization',
    enforcedBy: ['athleteMinorLimits.ts#assertLimitAccess'],
    note:
      'Free text a coach typed beside a child\'s limit; it may carry the reason, which can be '
      + 'health-adjacent. Staff only, same gate as the limits; never shown to the athlete or family.',
  },
  'behaviour_observations_windows.athlete_id': {
    tier: 'organization',
    enforcedBy: [
      'behaviourSampleWindows.ts#openBehaviourWindow',
      'behaviourSampleWindows.ts#recordWindowTap',
      'behaviourSampleWindows.ts#closeBehaviourWindow',
      'behaviourSampleWindows.ts#listMyWindowTaps',
      'behaviourSampleWindows.ts#listOpenBehaviourWindows',
      'behaviourSampleWindows.ts#currentWindowChance',
      '../../../app/api/pilot/coach/behaviour-windows/route.ts#GET',
      '../../../app/api/pilot/coach/behaviour-windows/route.ts#POST',
      '../../../app/api/pilot/coach/behaviour-windows/[windowId]/route.ts#GET',
      '../../../app/api/pilot/coach/behaviour-windows/[windowId]/route.ts#PATCH',
    ],
    note:
      'Which child a coach opened a sampled window on, in which behaviour, run and drill (PATTERN-1d, '
      + 'Q2 A). No free text. Staff only under the same ruling as the reports its taps become '
      + '(behaviour_observations.note, below): opening and tapping by the table guards, closing and reading back by '
      + 'an active staff membership of this gym checked in the function. Through these functions a coach reads back '
      + 'only their own taps and the chance the count stands at; the reports route and the tier engine leave out an open window\'s taps '
      + '(PATTERN-1e). The window routes are staff only and check the athlete. The public-surface denylist entry '
      + 'pilot.behaviour_observations covers it (the wall tests match it as a substring). The purge de-identifies it with the reports.',
  },
  'behaviour_observations_drafts.athlete_id': {
    tier: 'organization',
    enforcedBy: ['wallDisplayPrivacy.test.ts', 'wallOfNamesPrivacy.test.ts'],
    note:
      'Which athlete a pose draft is about, with the video, the model run and the behaviour name '
      + '(ALGO-POSE-SLICE-2, SHADOW_POSE_LINK_DESIGN.md 5.3). Staff only: no athlete or parent sees a draft '
      + '(its section 9, Q6). It is read by behaviourObservations.ts recordDraftTap '
      + 'and openDraftEpisodes and by the evidence mark in knowledgeLadderWriter.ts; behaviourDrafts.ts '
      + 'makeBehaviourDraft, withdrawBehaviourDraft, tapBehaviourDraft, closeBehaviourDraft, listBehaviourDrafts and '
      + 'readBehaviourDraft write or read it (the last four close one that must stop), and retireBehaviourKey reads whether one is open. '
      + 'The slices that add a reader or a writer name it here. The denylist entry '
      + 'pilot.behaviour_observations covers it by name, as a substring. The '
      + 'purge gives it the token of the person\'s reports and clears the video id and the clip and run file hashes.',
  },
  'behaviour_observations_draft_chances.reading': {
    tier: 'organization',
    enforcedBy: ['wallDisplayPrivacy.test.ts', 'wallOfNamesPrivacy.test.ts'],
    note:
      'The pose model\'s reading of one chance in a draft: shown, not shown or cannot tell. Staff only, as the '
      + 'draft it belongs to, and never counted as a coach\'s report. No coach may be shown it while the draft is '
      + 'open, nor ever on one that stopped (design 5.4, 5.5): readBehaviourDraft, its one reader, asks for it only once the draft is closed. '
      + 'It names no athlete.',
  },
  'session_run_athletes.athlete_id': {
    tier: 'organization',
    enforcedBy: [
      'sessionRunAthletes.ts#setRunAthletePresent',
      'sessionRunAthletes.ts#listPresentAthletes',
      'sessionRunAthletes.ts#staffPermittedAthleteIds',
      'sessionRunAthletes.ts#staffPermittedAthletes',
      'sessionNotes.ts#isSessionRunningForAthleteToday',
      'sessionRunClass.ts#setSessionRunClass',
      'sessionRunClass.ts#markSessionNoShowsAbsent',
      'sessionRunClass.ts#describeRunClass',
      'stoppedComing.ts#listStoppedComing',
      'onTheFloor.ts#listOnTheFloorForStaff',
      'stoppedComing.ts#setStoppedComingReachedOut',
      'onTheFloor.ts#onTheFloorForFamily',
    ],
    note:
      'Which athletes a coach marked present in one session run (audit finding F-067). Staff only, but '
      + 'for the one on-the-floor yes or no below: '
      + 'the delivering coach writes, while the run is live, with an active staff membership here AND '
      + 'assertActorCanAccessAthlete for that athlete; coach and organization admin of the gym read, '
      + 'and the read returns only live athletes of the caller\'s own organization, filtered in SQL '
      + '(OD-2026-10-11-007; OD-2026-10-10-003 items 3 and 4). The board and platform_owner have no read '
      + 'of it; athletes and guardians have one derived yes or no, through the on-the-floor line below. Session detail, not attendance: nothing here feeds an '
      + 'attendance view or report (CT-13). A mark taken back keeps its row. On a session tied to a '
      + 'class (D4, OD-2026-10-21-002) the same tap also writes an ordinary class register mark '
      + '(sessionRunClass.ts), which the register\'s existing readers see as one; this list, its run '
      + 'and who else was in it stay staff only. One page-only exception (Jason OW27-32 A, '
      + 'OD-2026-11-21-006): the stopped-coming list (stoppedComing.ts, lane W4-6) counts the day of a '
      + 'standing mark the register does not hold (an untied run, a tap that created no register mark, or a cancelled '
      + 'class) as coming, for coach and organization admin with a staff '
      + 'membership here; it returns that day per athlete, never the run, the mark or who else was in it, '
      + 'and no attendance figure reads it. The same module\'s reached-out write '
      + '(setStoppedComingReachedOut) reads that day for one athlete, on its own transaction, to refuse a '
      + 'mark for an athlete not on the list and to tell a stale mark from a newer one; it answers one '
      + 'outcome word. '
      + 'The on-the-floor line (onTheFloor.ts, lane W4-3; Jason Q3.1 C, '
      + 'Q3.2 A, Q3.3 A and Q3.4 A, OD-2026-11-21-006; FN-0 F1) counts a standing mark on a live run: staff '
      + 'with a membership here are given the names of who counts; a parent, for their own children by the '
      + 'guardian rule only, a yes or no each; an athlete, a yes or no about themselves. It returns no run, '
      + 'mark, marker, time or other athlete to a family, and a run tied to a cancelled class is left off a '
      + 'family\'s line.',
  },
  'behaviour_keys.label': {
    tier: 'organization',
    enforcedBy: [
      '../../../app/api/pilot/coach/behaviour-keys/route.ts#GET',
      '../../../app/api/pilot/coach/behaviour-patterns/route.ts#GET',
      'behaviourObservations.ts#listBehaviourKeys',
    ],
    note:
      'A behaviour name on the gym\'s shared list (lane L49; Jason 2026-10-18 Q1, "A: Shared growing list"), '
      + 'typed by a coach. It names a behaviour, but a coach could type a child\'s name into it, so it is staff '
      + 'only like the reports it labels, and the purge scrubs a purged person\'s name out of it gym-wide '
      + '(Jason 2026-10-07, "Scrub the child\'s name, keep").',
  },
  'behaviour_observations.note': {
    tier: 'organization',
    enforcedBy: [
      '../../../app/api/pilot/coach/behaviour-observations/route.ts#GET',
      'access.ts#assertActorCanAccessAthlete',
      'behaviourObservations.ts#listBehaviourObservations',
    ],
    note:
      'A coach\'s note beside a behaviour report on one athlete (lane L49): what the coach saw in a drill, '
      + 'in the coach\'s words. Staff only (Jason 2026-10-18 Q2, "A: Staff only"): coach, organization_admin '
      + 'or admin AND assertActorCanAccessAthlete for that athlete; athletes, guardians, board and '
      + 'platform_owner are refused. At the purge the child\'s names are scrubbed from it and it is kept '
      + '(Jason 2026-10-07, "Scrub the child\'s name, keep").',
  },
  // The athlete's own after-training log (NUTRI-1 PR 3). Three fields, one rule.
  'athlete_session_logs.session_quality': ATHLETE_SESSION_LOG_TIER,
  'athlete_session_logs.first_technical_failure': ATHLETE_SESSION_LOG_TIER,
  'athlete_session_logs.next_training_adjustment': ATHLETE_SESSION_LOG_TIER,
  // The athlete's own supplement entries (NUTRI-1 PR 6a). One rule for every field.
  'athlete_supplement_uses.product': ATHLETE_SUPPLEMENT_USE_TIER,
  'athlete_supplement_uses.batch_number': ATHLETE_SUPPLEMENT_USE_TIER,
  'athlete_supplement_uses.started_on': ATHLETE_SUPPLEMENT_USE_TIER,
  'athlete_supplement_uses.ended_on': ATHLETE_SUPPLEMENT_USE_TIER,
  'athlete_supplement_uses.dose_text': ATHLETE_SUPPLEMENT_USE_TIER,
  'athlete_supplement_uses.timing': ATHLETE_SUPPLEMENT_USE_TIER,
  'athlete_supplement_uses.note': ATHLETE_SUPPLEMENT_USE_TIER,
  'athlete_supplement_uses.long_road_pick': ATHLETE_SUPPLEMENT_USE_TIER,
  'athlete_supplement_uses.supersedes_use_id': ATHLETE_SUPPLEMENT_USE_TIER,
  // The athlete's own food, fluid and tolerance notes (NUTRI-1 PR 6b). One rule for every field.
  'athlete_intake_logs.logged_on': ATHLETE_INTAKE_LOG_TIER,
  'athlete_intake_logs.intake_before': ATHLETE_INTAKE_LOG_TIER,
  'athlete_intake_logs.intake_during': ATHLETE_INTAKE_LOG_TIER,
  'athlete_intake_logs.intake_after': ATHLETE_INTAKE_LOG_TIER,
  'athlete_intake_logs.hydration_note': ATHLETE_INTAKE_LOG_TIER,
  'athlete_intake_logs.tolerance_note': ATHLETE_INTAKE_LOG_TIER,
  'athlete_intake_logs.body_mass_coach_note': ATHLETE_INTAKE_LOG_TIER,
  'athlete_intake_logs.supersedes_intake_id': ATHLETE_INTAKE_LOG_TIER,
  // Athlete weight-cut plans (NUTRI-2 N2-4). One rule per table.
  'athlete_weight_cut_plans.weigh_in_at': ATHLETE_WEIGHT_CUT_PLAN_TIER,
  'athlete_weight_cut_plans.start_on': ATHLETE_WEIGHT_CUT_PLAN_TIER,
  'athlete_weight_cut_plans.start_weight_kg': ATHLETE_WEIGHT_CUT_PLAN_TIER,
  'athlete_weight_cut_plans.target_weight_kg': ATHLETE_WEIGHT_CUT_PLAN_TIER,
  'athlete_weight_cut_plans.descent_ceiling_pct_week': ATHLETE_WEIGHT_CUT_PLAN_TIER,
  'athlete_weight_cut_plans.acute_loss_pct': ATHLETE_WEIGHT_CUT_PLAN_TIER,
  'athlete_weight_cut_plans.acute_window_hours': ATHLETE_WEIGHT_CUT_PLAN_TIER,
  'athlete_weight_cut_plans.minimum_weight_kg': ATHLETE_WEIGHT_CUT_PLAN_TIER,
  'athlete_weight_cut_plans.minimum_weight_source': ATHLETE_WEIGHT_CUT_PLAN_TIER,
  'athlete_weight_cut_plans.status': ATHLETE_WEIGHT_CUT_PLAN_TIER,
  'athlete_weight_cut_plans.supersedes_plan_id': ATHLETE_WEIGHT_CUT_PLAN_TIER,
  // Athlete intake amounts and supplement doses (NUTRI-2 N2-3). One rule per table.
  'athlete_intake_amounts.logged_on': ATHLETE_INTAKE_AMOUNT_TIER,
  'athlete_intake_amounts.energy_kcal': ATHLETE_INTAKE_AMOUNT_TIER,
  'athlete_intake_amounts.protein_g': ATHLETE_INTAKE_AMOUNT_TIER,
  'athlete_intake_amounts.carbohydrate_g': ATHLETE_INTAKE_AMOUNT_TIER,
  'athlete_intake_amounts.fat_g': ATHLETE_INTAKE_AMOUNT_TIER,
  'athlete_intake_amounts.fluid_ml': ATHLETE_INTAKE_AMOUNT_TIER,
  'athlete_intake_amounts.supersedes_amount_id': ATHLETE_INTAKE_AMOUNT_TIER,
  'athlete_supplement_dose_amounts.use_id': ATHLETE_SUPPLEMENT_DOSE_TIER,
  'athlete_supplement_dose_amounts.amount': ATHLETE_SUPPLEMENT_DOSE_TIER,
  'athlete_supplement_dose_amounts.unit': ATHLETE_SUPPLEMENT_DOSE_TIER,
  'athlete_supplement_dose_amounts.per': ATHLETE_SUPPLEMENT_DOSE_TIER,
  'athlete_supplement_dose_amounts.split': ATHLETE_SUPPLEMENT_DOSE_TIER,
  'athlete_supplement_dose_amounts.supersedes_dose_id': ATHLETE_SUPPLEMENT_DOSE_TIER,
  'athlete_supplement_dose_ranges.long_road_pick': ATHLETE_SUPPLEMENT_DOSE_RANGE_TIER,
  'athlete_supplement_dose_ranges.range_low': ATHLETE_SUPPLEMENT_DOSE_RANGE_TIER,
  'athlete_supplement_dose_ranges.range_high': ATHLETE_SUPPLEMENT_DOSE_RANGE_TIER,
  'athlete_supplement_dose_ranges.unit': ATHLETE_SUPPLEMENT_DOSE_RANGE_TIER,
  'athlete_supplement_dose_ranges.per': ATHLETE_SUPPLEMENT_DOSE_RANGE_TIER,
  'athlete_supplement_dose_ranges.reason': ATHLETE_SUPPLEMENT_DOSE_RANGE_TIER,
  // Coach-set nutrition and recovery rule settings (NUTRI-2 N2-2a). One rule per table.
  'nutrition_recovery_gym_rule_settings.rule_key': NUTRITION_RECOVERY_GYM_RULE_TIER,
  'nutrition_recovery_gym_rule_settings.enabled': NUTRITION_RECOVERY_GYM_RULE_TIER,
  'nutrition_recovery_gym_rule_settings.threshold': NUTRITION_RECOVERY_GYM_RULE_TIER,
  'nutrition_recovery_gym_rule_settings.min_days': NUTRITION_RECOVERY_GYM_RULE_TIER,
  'nutrition_recovery_gym_rule_settings.drafts_hold': NUTRITION_RECOVERY_GYM_RULE_TIER,
  'nutrition_recovery_gym_rule_settings.source_key': NUTRITION_RECOVERY_GYM_RULE_TIER,
  'nutrition_recovery_gym_rule_settings.reason': NUTRITION_RECOVERY_GYM_RULE_TIER,
  'nutrition_recovery_athlete_rule_settings.rule_key': NUTRITION_RECOVERY_ATHLETE_RULE_TIER,
  'nutrition_recovery_athlete_rule_settings.enabled': NUTRITION_RECOVERY_ATHLETE_RULE_TIER,
  'nutrition_recovery_athlete_rule_settings.threshold': NUTRITION_RECOVERY_ATHLETE_RULE_TIER,
  'nutrition_recovery_athlete_rule_settings.min_days': NUTRITION_RECOVERY_ATHLETE_RULE_TIER,
  'nutrition_recovery_athlete_rule_settings.drafts_hold': NUTRITION_RECOVERY_ATHLETE_RULE_TIER,
  'nutrition_recovery_athlete_rule_settings.source_key': NUTRITION_RECOVERY_ATHLETE_RULE_TIER,
  'nutrition_recovery_athlete_rule_settings.reason': NUTRITION_RECOVERY_ATHLETE_RULE_TIER,
  // Coach-set nutrition targets, meal plans and sleep targets (NUTRI-2 N2-1). One rule per table.
  'athlete_nutrition_targets.kind': ATHLETE_NUTRITION_TARGET_TIER,
  'athlete_nutrition_targets.value_min': ATHLETE_NUTRITION_TARGET_TIER,
  'athlete_nutrition_targets.value_max': ATHLETE_NUTRITION_TARGET_TIER,
  'athlete_nutrition_targets.method': ATHLETE_NUTRITION_TARGET_TIER,
  'athlete_nutrition_targets.source_key': ATHLETE_NUTRITION_TARGET_TIER,
  'athlete_nutrition_targets.reason': ATHLETE_NUTRITION_TARGET_TIER,
  'athlete_meal_plans.plan_text': ATHLETE_MEAL_PLAN_TIER,
  'athlete_meal_plans.starts_on': ATHLETE_MEAL_PLAN_TIER,
  'athlete_meal_plans.ends_on': ATHLETE_MEAL_PLAN_TIER,
  'athlete_sleep_targets.min_hours': ATHLETE_SLEEP_TARGET_TIER,
  'athlete_sleep_targets.max_hours': ATHLETE_SLEEP_TARGET_TIER,
  'athlete_sleep_targets.source_key': ATHLETE_SLEEP_TARGET_TIER,
  'athlete_sleep_targets.reason': ATHLETE_SLEEP_TARGET_TIER,
  // Nutrition and recovery alerts, actions and the rule-run log (NUTRI-2 N2-2b). One rule per table.
  'nutrition_recovery_alerts.rule_key': NUTRITION_RECOVERY_ALERT_TIER,
  'nutrition_recovery_alerts.observed_value': NUTRITION_RECOVERY_ALERT_TIER,
  'nutrition_recovery_alerts.threshold_value': NUTRITION_RECOVERY_ALERT_TIER,
  'nutrition_recovery_alerts.unit': NUTRITION_RECOVERY_ALERT_TIER,
  'nutrition_recovery_alerts.window_start': NUTRITION_RECOVERY_ALERT_TIER,
  'nutrition_recovery_alerts.window_end': NUTRITION_RECOVERY_ALERT_TIER,
  'nutrition_recovery_alerts.source_key': NUTRITION_RECOVERY_ALERT_TIER,
  'nutrition_recovery_alerts.raised_at': NUTRITION_RECOVERY_ALERT_TIER,
  'nutrition_recovery_alert_actions.action': NUTRITION_RECOVERY_ALERT_ACTION_TIER,
  'nutrition_recovery_alert_actions.reason': NUTRITION_RECOVERY_ALERT_ACTION_TIER,
  'nutrition_recovery_alert_actions.hold_id': NUTRITION_RECOVERY_ALERT_ACTION_TIER,
  'nutrition_recovery_rule_runs.status': NUTRITION_RECOVERY_RULE_RUN_TIER,
  'nutrition_recovery_rule_runs.error_class': NUTRITION_RECOVERY_RULE_RUN_TIER,
  'nutrition_recovery_rule_runs.started_at': NUTRITION_RECOVERY_RULE_RUN_TIER,
  'nutrition_recovery_rule_runs.finished_at': NUTRITION_RECOVERY_RULE_RUN_TIER,
  'session_staff_notes.note': {
    tier: 'organization',
    enforcedBy: ['sessionStaffNotes.ts#assertStaffNoteAccess'],
    note:
      'A coach\'s or organization admin\'s own note on one athlete, in the author\'s name: on the '
      + 'athlete\'s own session, or (F-067) on the athlete in a session run they were marked present in. '
      + 'One rule holds for both '
      + '(OD-2026-10-06-025 ruling 4; overwatch ruling B 2026-10-07). This is where staff write instead '
      + 'of rewriting the athlete\'s sessions.notes, and unlike that column it HAS an author '
      + '(author_account_id, author_role): the author alone may change or remove it, enforced in the '
      + 'UPDATE\'s own WHERE. Staff only: an active coach or admin membership here AND '
      + 'assertActorCanAccessAthlete for that athlete, run with the membership role; athletes, guardians, '
      + 'volunteers, board and platform_owner are refused. Whether the athlete or family should see '
      + 'staff notes on their session is not decided, so nothing shows it to them. The list returns no '
      + 'account id, only written_by_me; showing the author\'s display name is the route\'s job.',
  },
  'frustration_responses.set_off_by': {
    tier: 'organization',
    enforcedBy: [
      '../../../app/api/pilot/coach/frustration-responses/route.ts#GET',
      'frustrationResponses.ts#assertFrustrationAccess',
    ],
    note:
      'A coach\'s words on what set off one athlete\'s frustration (FRUST-1; CAP-J-004, CAP-G-010). Staff only: '
      + 'an active coach, organization_admin or admin membership here AND assertActorCanAccessAthlete, run with '
      + 'the membership role; athletes, guardians, volunteers, board and platform_owner are refused '
      + '(OD-2026-10-10-003 ruling 3). Never scored, counted or labelled. The list returns no account id.',
  },
  'frustration_responses.response_note': {
    tier: 'organization',
    enforcedBy: ['frustrationResponses.ts#assertFrustrationAccess'],
    note: 'How the athlete responded, in the coach\'s words; the same entry and rule as frustration_responses.set_off_by.',
  },
  'frustration_responses.back_to_work': {
    tier: 'organization',
    enforcedBy: ['frustrationResponses.ts#assertFrustrationAccess'],
    note: 'What it took to get back to work, in the coach\'s words; the same entry and rule as frustration_responses.set_off_by.',
  },
  'reset_entries.what_happened': {
    tier: 'organization',
    enforcedBy: [
      '../../../app/api/pilot/coach/reset-entries/route.ts#GET',
      'resetEntries.ts#assertResetAccess',
    ],
    note:
      'A coach\'s words on what happened before one athlete reset (RESET-1; CAP-J-005). Staff only: '
      + 'an active coach, organization_admin or admin membership here AND assertActorCanAccessAthlete, run with '
      + 'the membership role; the athlete, parent, volunteer, board and platform_owner roles are refused '
      + '(OD-2026-10-10-003 ruling 3); a guardian who also holds a staff seat here reads as staff, as for session '
      + 'staff notes and frustration responses (QUESTION FOR Jason on #2513). Never scored, counted or labelled. The list returns no account id.',
  },
  'reset_entries.reset_note': {
    tier: 'organization',
    enforcedBy: ['resetEntries.ts#assertResetAccess'],
    note: 'How the athlete reset, in the coach\'s words; the same entry and rule as reset_entries.what_happened.',
  },
  'confidence_entries.what_showed_it': {
    tier: 'organization',
    enforcedBy: [
      '../../../app/api/pilot/coach/confidence-entries/route.ts#GET',
      'confidenceEntries.ts#assertConfidenceAccess',
    ],
    note:
      'A coach\'s words on what they saw of how sure of themselves one athlete looked at one moment (CONF-1; CAP-J-003). '
      + 'Staff only: an active coach, organization_admin or admin membership here AND assertActorCanAccessAthlete, run '
      + 'with the membership role; the athlete, parent, volunteer, board and platform_owner roles are refused '
      + '(OD-2026-10-10-003 ruling 3); a guardian who also holds a staff seat here reads as staff, as for the sibling '
      + 'records (QUESTION FOR Jason on #2513). Never scored, counted, trended or labelled. The list returns no account id.',
  },
  'confidence_entries.context_note': {
    tier: 'organization',
    enforcedBy: ['confidenceEntries.ts#assertConfidenceAccess'],
    note: 'What was going on, in the coach\'s words; the same entry and rule as confidence_entries.what_showed_it.',
  },
  'workout_issue_steps.coach_note': {
    tier: 'organization',
    enforcedBy: [
      'workoutIssues.ts#listIssuedWorkoutsForAssignments',
      // The family projection sends the note as null (STEPNOTE-1, 31E-F1).
      'workoutIssues.ts#toFamilyIssuedWorkouts',
      '../../../app/api/pilot/progression/assignments/route.ts#GET',
      'access.ts#assertActorCanAccessAthlete',
      // The coach's card list: the same read, asked about listCoachCards' rows.
      '../../../app/api/pilot/coach/cards/route.ts#GET',
      'coachCards.ts#listCoachCards',
    ],
    note:
      'The note beside one step of a workout template, copied onto the workout when it is issued to one '
      + 'athlete (lane P7c, OD-2026-10-10-004 ruling 5). It is written for coaches: on the pilot workouts it '
      + 'is an instruction to the coach. Staff only. Families were shown it under App Overwatch\'s reading '
      + 'of OD-2026-10-10-004 ruling 5; App Overwatch changed that reading on 2026-12-12 (31E-F1), an AI '
      + 'decision, not Jason\'s own ruling. Now the athlete and a linked guardian are sent null in its place '
      + '(workoutIssues.ts#toFamilyIssuedWorkouts), so the tier is organization, not athlete_record. '
      + 'The read has no gate of its own: it answers only about assignment ids its caller has already read, '
      + 'and joins every step to its assignment on the organization. It has two callers. The assignments '
      + 'route passes ids it read behind assertActorCanAccessAthlete and sends the note to coaches, '
      + 'organization admins and admins only. The coach card list passes the rows of listCoachCards (a '
      + 'coach\'s own cards for athletes that coach currently reaches; the whole gym for an organization '
      + 'admin). On a seeded template the note is the template author\'s text, not a coach of this gym\'s. '
      + 'The same row carries the step\'s contact level, the coach\'s entry, shown as written; families '
      + 'are still sent that.',
  },
  'athlete_pathway_minor_allowances.reason': {
    tier: 'organization',
    enforcedBy: ['adultPathway.ts#assertPathwayAccess'],
    note:
      'Why a coach let a minor (or an athlete with no date of birth) onto the adult pathway '
      + '(OD-2026-10-04-010: a reason is required). Free text about a child. Staff only: an active '
      + 'coach, organization_admin or admin membership here AND assertActorCanAccessAthlete for that '
      + 'athlete, run with the membership role; athletes, guardians, board and platform_owner are refused. '
      + 'Whether the family sees the pathway is not decided, so nothing shows it to them. D3 (Jason '
      + '2026-10-24) replaced the allowance: the rows stay as history, and no route or screen reads them now.',
  },
  'athlete_pathway_stages.coach_note': {
    tier: 'organization',
    enforcedBy: ['adultPathway.ts#assertPathwayAccess'],
    note:
      'Free text a coach typed beside a stage placement. It is the short reason D3 asks for when an '
      + 'under-18 (or an athlete with no date of birth) is placed outside Y1-Y5, FT1 and RC1, so it is '
      + 'often about a child. Staff only, through the same gate as the allowance reason.',
  },
  'scheduler_attendance.note': {
    tier: 'organization',
    enforcedBy: [
      '../../../app/api/pilot/scheduler/attendance-summary/route.ts#inReach',
      '../../../app/api/pilot/scheduler/route.ts#familyAttendance',
      '../../../app/api/pilot/scheduler/route.ts#coachReachableAthleteIds',
    ],
    note:
      'Free text a coach typed about a child. Staff only: families never receive it, so the tier '
      + 'is organization, not athlete_record (which would admit the athlete and guardians). Within '
      + 'staff, org admins read the whole gym; a coach reads a note only for a class they own AND '
      + 'an athlete they reach -- since issue #1480 (OD-2026-10-11-007) any live athlete of their own '
      + 'gym (organizationActionableRoster). '
      + 'Class ownership alone was self-grantable through cover_class (CL-A2), so both readers '
      + 'filter by reach: the attendance-summary route (inReach) and GET /api/pilot/scheduler '
      + '(coachReachableAthleteIds). getClassAttendanceRoster is NOT itself a gate -- it returns '
      + 'the whole class, and any new caller must filter by reach. The public floor is separately '
      + 'held by the wall denylist (bare \'note\' in the forbidden columns).\n\n'
      + 'TWO GATES, NOT ONE. GET /api/pilot/scheduler is a second reader this entry named for a '
      + 'while and did not: it returned the column to parents and athletes until familyAttendance '
      + 'was added. That is why enforcedBy is a list -- an auditor reading only the first name '
      + 'would have checked the gate that was already right and missed the one that was not.',
  },
  'athlete_mental_skill_entries.cue_text': {
    tier: 'athlete_record',
    enforcedBy: ['athleteMentalSkills.ts#readMentalSkills', 'access.ts#assertActorCanAccessAthlete'],
    note:
      'A self-talk phrase the athlete typed in their own words, minors included (owner answers '
      + '2026-10-04). Every read goes through readMentalSkills, which calls assertActorCanAccessAthlete '
      + 'before selecting: self, linked guardian, any coach of the athlete\'s gym (issue #1480), org admin. '
      + 'Writes are self-only. The text is kept out of audit details.',
  },
  'intervention_executions.option_kind': EXECUTION_DELIVERY_TIER,
  'intervention_executions.option_lineage_id': EXECUTION_DELIVERY_TIER,
  'intervention_executions.option_version': EXECUTION_DELIVERY_TIER,
  'intervention_executions.option_demand_level': EXECUTION_DELIVERY_TIER,
  'intervention_executions.option_recorded_on': EXECUTION_DELIVERY_TIER,
  'intervention_executions.delivered_session_days': EXECUTION_DELIVERY_TIER,
  // The SHADOW knowledge ladder (build items 13 and 16): every column of both tables, one rule.
  'knowledge_ladder_snapshots.organization_id': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.snapshot_id': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.athlete_id': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.behaviour_key': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.policy_kind': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.policy_id': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.policy_version': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.calibration_policy_id': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.calibration_policy_version': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.evidence_cutoff': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.algorithm_version': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.admitted_observation_ids': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.tier': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.intervention_id': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.outcome_id': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.pattern_snapshot_id': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.lesson_label': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.ruling_c_verdict': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.mann_whitney_nap_verdict': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.dual_criterion_verdict': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.evaluation': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.created_at': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_snapshots.ladder_sequence': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_supersessions.organization_id': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_supersessions.superseded_snapshot_id': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_supersessions.superseding_snapshot_id': KNOWLEDGE_LADDER_TIER,
  'knowledge_ladder_supersessions.recorded_at': KNOWLEDGE_LADDER_TIER,
  ...Object.fromEntries(IMPROVEMENT_DRAFT_COLUMNS.map((column) => [`improvement_drafts.${column}`, IMPROVEMENT_DRAFT_TIER])),
  ...Object.fromEntries(IMPROVEMENT_ISSUE_COLUMNS.map((column) => [`improvement_issues.${column}`, IMPROVEMENT_ISSUE_TIER])),
};

/**
 * Tables that never appear on an unauthenticated surface: health, safety,
 * clinical, or conduct records. Promoted out of wallOfNamesPrivacy.test.ts
 * and wallDisplayPrivacy.test.ts (which now read this module), so the same
 * denylist governs the NEXT public surface without being rediscovered.
 */
export const PUBLIC_SURFACE_FORBIDDEN_TABLES: readonly string[] = [
  'pilot.readiness',
  'pilot.medical_intake',
  'pilot.coach_observations',
  'pilot.assessments',
  'pilot.emergency_contacts',
  'pilot.shadow_medical',
  'pilot.shadow_near_misses',
  'pilot.feedback',
  'pilot.intake_cases',
  'pilot.documents',
  'pilot.compliance_violations',
  'pilot.training_holds',
  'pilot.athlete_injuries',
  'pilot.athlete_contact_caps',
  // A coach's heat, weight-cut and supervision limits for one child.
  'pilot.athlete_minor_limits',
  // A child's standing height, coach-entered, coach-only (OD-2026-10-17-026 (b)).
  'pilot.athlete_heights',
  // A coach's own note on a child's session, in the coach's name.
  'pilot.session_staff_notes',
  // An athlete's own after-training log: quality and their own words (NUTRI-1 PR 3).
  'pilot.athlete_session_logs',
  // An athlete's own supplement entries, in their own words (NUTRI-1 PR 6a).
  'pilot.athlete_supplement_uses',
  // Coach-set nutrition and recovery rule settings (NUTRI-2 N2-2a).
  'pilot.nutrition_recovery_gym_rule_settings',
  'pilot.nutrition_recovery_athlete_rule_settings',
  // Coach-set nutrition targets, meal plans and sleep targets (NUTRI-2 N2-1).
  'pilot.athlete_nutrition_targets',
  'pilot.athlete_meal_plans',
  'pilot.athlete_sleep_targets',
  // Nutrition and recovery alerts, actions and the rule-run log (NUTRI-2 N2-2b).
  'pilot.nutrition_recovery_alerts',
  'pilot.nutrition_recovery_alert_actions',
  'pilot.nutrition_recovery_rule_runs',
  // An athlete's own food, fluid and tolerance notes for a gym day (NUTRI-1 PR 6b).
  'pilot.athlete_intake_logs',
  // A coach's weight-cut plan for one athlete (NUTRI-2 N2-4).
  'pilot.athlete_weight_cut_plans',
  // Athlete intake amounts, supplement doses and coach dose ranges (NUTRI-2 N2-3).
  'pilot.athlete_intake_amounts',
  'pilot.athlete_supplement_dose_amounts',
  'pilot.athlete_supplement_dose_ranges',
  // Which children a coach marked present in one session run (F-067). Staff only.
  'pilot.session_run_athletes',
  // A coach's plain-text capacity notes for one athlete (module 013 slice).
  'pilot.athlete_capacity_notes',
  // Days a coach marked a child as resting or away (lane R6-b1). Staff only;
  // no reason is recorded, but an absence pattern is still a child's record.
  'pilot.athlete_rest_marks',
  // Who on the staff marked that they reached out to an athlete on the stopped-coming list, and
  // when (lane W4-6, OW27-33 B). Staff only; no note is recorded, but it is still a child's record.
  'pilot.athlete_reached_out_marks',
  // Who on the staff marked a family's barrier report handled, and when (COACHNEED-1, 23B-F5).
  // Staff only; no note is recorded, but it says something was done about a child's home.
  'pilot.barrier_report_handled_marks',
  // A workout issued to one child: the coach's note and the contact level
  // beside each step (lane P7c). Two entries: neither name prefixes the other.
  'pilot.workout_issues',
  'pilot.workout_issue_steps',
  // Head-contact exposure per child: a safety record (overwatch 2026-10-04).
  'pilot.sparring_exposure',
  'pilot.athlete_pathway_minor_allowances',
  'pilot.athlete_pathway_stages',
  // A child's own period start dates: athlete-only (Jason 2026-10-18, cycle
  // tracking "C: Now"). Prefix: covers athlete_cycle_tracking and _entries.
  'pilot.athlete_cycle',
  // What a child ticked after sparring (head symptoms): a safety record.
  'pilot.sparring_symptom_reports',
  // A coach's report of what a child did in a drill, and why (lane L49). Staff only.
  'pilot.behaviour_observations',
  // A coach's list of options for one child, and what was chosen (ALGO-IMPROVE slice 12). Staff only.
  'pilot.improvement_drafts',
  // The work issued for an option a coach accepted for one child, with the limits shown (ALGO-IMPROVE slice 14). Staff only.
  'pilot.improvement_issues',
  // A staff member's words on what held and what did not in a child's attempt (FAIL-1).
  'pilot.training_attempt_partials',
  // A coach's words on what a session did for one objective (OUTCOME-1). Staff only.
  'pilot.session_run_objective_outcomes',
  // A staff member's note on a child's lower skill rating (SKREG-2). Staff only.
  'pilot.skill_rating_pair_reviews',
  // A coach's words on how a child responded to frustration (FRUST-1). Staff only.
  'pilot.frustration_responses',
  // A coach's words on how a child reset after something went wrong (RESET-1). Staff only.
  'pilot.reset_entries',
  // A coach's words on how sure of themselves a child looked at one moment (CONF-1). Staff only.
  'pilot.confidence_entries',
  // SHADOW knowledge ladder: a child's saved pattern and lesson evaluations (build item 13). Staff only.
  // Prefix: covers knowledge_ladder_snapshots and _supersessions, and any later knowledge_ladder_ table.
  'pilot.knowledge_ladder',
];

/**
 * Columns on tables a public surface legitimately reads, which must not be
 * selected from them. Union of both wall tests' lists -- each surface must
 * avoid all of them, whichever tables it happens to join.
 */
export const PUBLIC_SURFACE_FORBIDDEN_COLUMNS: readonly string[] = [
  'weight_class',
  'gym_status',
  'emergency_contact',
  'clearance_status',
  'signed_by_name',
  // Bare 'note', not 'waivers.notes': the wall modules select with
  // UNQUALIFIED column lists, so a qualified string can never match the
  // drift it exists to catch. As a substring, 'note' covers both
  // waivers.notes and scheduler_attendance.note in one entry.
  'note',
  'checked_in_by_account_id',
  'checked_in_by_role',
];

/**
 * Training-log tables the WALL OF NAMES must not read -- not because a
 * check-in is secret (the television reads scheduler_attendance), but
 * because a shared board that shows a per-person count ranks children
 * against each other, which achievementPaths.ts forbids platform-wide.
 * Kept separate from the forbidden tables above because the rule is about
 * RANKING, not sensitivity.
 */
export const PUBLIC_RANKING_FORBIDDEN_TABLES: readonly string[] = [
  'pilot.sessions',
  'pilot.attendance',
  'pilot.scheduler_attendance',
  'pilot.athlete_milestones',
  // A per-athlete practice log: a count of entries per child ranks them.
  'pilot.athlete_mental_skill_entries',
  // A per-athlete count of skills done on their own ranks children (SKILL-1).
  'pilot.independent_executions',
];
