// Unsafe-behaviour flag types (CAP-K-007; lane SAFE-1, App Overwatch's GO on
// PR #2481). A fixed list in code, not a table: each type is a flag_code on
// pilot.safety_flags under one reserved prefix, so pilot.v_flag_calibration
// (which groups by flag_code) counts each type on its own.
//
// No repository document defines a list of unsafe behaviours. Overwatch
// accepted these four as the first list; each is worded from a safety stop
// rule already in the drill library
// (seed-data/drill-library/seed_drill_stop_rules.csv, rule_kind = safety) or
// a Friday Sparring Coach Sheet safety reminder as quoted in the repository.
//
// A flag of one of these types is raised by a person, never by SHADOW:
// raiseSafetyFlag (safetyFlags.ts) refuses an unsafe_behavior.* code that is
// not on this list or not triggered_by = 'human_entry'. A code without the
// prefix is untouched, so free-text flags keep working exactly as before.
//
// Pure: no database, nothing that reads athlete data. The safety-flags queue
// page imports it for the type picker and the queue label.

export const UNSAFE_BEHAVIOR_FLAG_PREFIX = 'unsafe_behavior.';

export const UNSAFE_BEHAVIOR_TYPES = [
  {
    // seed_drill_stop_rules.csv:319 "Stop the round when contact rises above
    // the level the coach set for this drill." (63 safety rules); :441
    // "touches turn into pushes or strikes".
    code: 'unsafe_behavior.contact_above_level',
    label: 'Contact above the level set',
  },
  {
    // seed_drill_stop_rules.csv:454 "Stop the round when punches stop being
    // controlled or emotion takes over the exchanges..."; :477 "exchange
    // escalates on ego"; DOC-091 Safety reminders "controlled punches".
    code: 'unsafe_behavior.uncontrolled_punching',
    label: 'Punches not controlled / emotion took over',
  },
  {
    // seed_drill_stop_rules.csv:533 "the partner's work rises above the pace
    // and contact set for the round"; :323 "the partner's pressure rises above
    // the pace".
    code: 'unsafe_behavior.partner_role_broken',
    label: 'Partner went past the pace or role set',
  },
  {
    // Friday sheet Safety reminders: "follow coach commands immediately"
    // (docs/content-review/typed-lines/TL-3a.md:48).
    code: 'unsafe_behavior.ignored_coach_command',
    label: "Did not follow the coach's command",
  },
] as const;

export type UnsafeBehaviorFlagCode = (typeof UNSAFE_BEHAVIOR_TYPES)[number]['code'];

const LABELS: ReadonlyMap<string, string> = new Map(
  UNSAFE_BEHAVIOR_TYPES.map((type) => [type.code, type.label]),
);

/** True when the code sits under the reserved prefix, listed or not, in any
 * letter case or after leading spaces. Other spellings (unsafe_behaviour.,
 * Unicode look-alikes) are ordinary free-text codes, as any code was before:
 * they get no label and no type. */
export function hasUnsafeBehaviorPrefix(code: string): boolean {
  return code.trimStart().toLowerCase().startsWith(UNSAFE_BEHAVIOR_FLAG_PREFIX);
}

/** True only for one of the listed types. */
export function isUnsafeBehaviorFlagCode(code: string): code is UnsafeBehaviorFlagCode {
  return LABELS.has(code);
}

/** The type's label, or null when the code is not a listed type. */
export function unsafeBehaviorLabel(code: string): string | null {
  return LABELS.get(code) ?? null;
}
