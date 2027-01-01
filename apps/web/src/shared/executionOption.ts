/* Pure, so a screen checks an option exactly as the server does before it offers one (the live console, slice 10;
   Overwatch 8283854445, 1). Moved unchanged from src/server/pilot/interventionExecutions.ts, which still re-exports it. */

const OPTION_KEYS = ['kind', 'lineage_id', 'version', 'demand_level'];
const DEMAND_LEVELS = ['A', 'B', 'C'];
const INTEGER_MAX = 2147483647;

/** Returns the reason an option is refused, or null (design 7.2, Deliver). A drill is named at A, B or C,
 * and a workout at no level. Whether the gym's library has it is the writer's to check. */
export function executionOptionError(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'option must be {kind, lineage_id, version, demand_level}.';
  }
  const option = value as Record<string, unknown>;
  const unknown = Object.keys(option).filter((key) => !OPTION_KEYS.includes(key));
  if (unknown.length > 0) return `option does not take ${unknown.join(', ')}.`;
  if (option.kind !== 'drill' && option.kind !== 'workout') return "option.kind must be 'drill' or 'workout'.";
  const { lineage_id: lineage, version, demand_level: level } = option;
  if (typeof lineage !== 'string' || !lineage.trim() || lineage.includes(String.fromCharCode(0))) {
    return 'option.lineage_id must name a library lineage.';
  }
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > INTEGER_MAX) {
    return 'option.version must be a whole number from 1.';
  }
  if (option.kind === 'drill' && !DEMAND_LEVELS.includes(level as string)) return "A drill's option.demand_level must be A, B or C.";
  if (option.kind === 'workout' && level !== undefined && level !== null) return 'A workout has no option.demand_level.';
  return null;
}
