import { query } from './db';
import { type LongRoadCell, type LongRoadRule, normaliseLongRoadPick, parseLongRoadTable } from './longRoadDoseRule';

/**
 * The Long Road's supplement table, read at run time for the dose check (lane NUTRI-2, N2-7 part c1; docs/current/NUTRI2_PLAN.md section 2.5).
 *
 * WHERE IT LIVES. Only inside the `details` JSON of the gym's current training-tracks row that cites the source LR-160 (OBSERVED in
 * seed_training_tracks.csv: the track "Nutrition, Body Composition and Supplementation"): a table block whose rows have a Supplement and a Dosing cell.
 * The rule parser (longRoadDoseRule.ts) turns each Dosing cell into a range. This module only finds the table and hands the cells to it.
 *
 * FAILS CLOSED, NEVER GUESSES. Anything unexpected gives NO rules and a reason, never a number: no current row that cites LR-160, a table that is missing, a
 * second table (ambiguous), a row whose Supplement or Dosing is not text, a Dosing cell the parser cannot read (it throws on a number it does not
 * understand), or a table that parses to no numeric row at all. The caller then shows "no Long Road dose" and checks nothing. The reason is returned so the
 * screen can say the table could not be read, not that the dose is fine.
 *
 * READS ONE TABLE, ONE COLUMN. It selects only `details` of current, active rows citing LR-160 in one organization; no athlete, no account. It is a content
 * read, not athlete data. The organization comes from the caller's own sign-in.
 */

export type LongRoadTableUnavailable = 'no_current_track' | 'no_supplement_table' | 'ambiguous_table' | 'malformed_table' | 'no_numeric_rows';

export type LongRoadRules =
  | { readonly available: true; readonly rules: readonly LongRoadRule[] }
  | { readonly available: false; readonly reason: LongRoadTableUnavailable };

/** The source key the supplement table's track carries (docs/current/NUTRI2_PLAN.md S25). */
export const LONG_ROAD_SUPPLEMENT_SOURCE = 'LR-160';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The cells of the one supplement table in these `details` objects, or the reason there are none. Pure. A table is a block of type "table" whose rows carry both a
 * "Supplement" and a "Dosing" key; a block that only has one of them is not it.
 */
export function supplementCellsIn(detailsList: readonly unknown[]): { cells: LongRoadCell[] } | { unavailable: LongRoadTableUnavailable } {
  const found = supplementRowsIn(detailsList);
  if ('unavailable' in found) return found;
  const cells: LongRoadCell[] = [];
  for (const row of found.rows) {
    if (typeof row.Supplement !== 'string' || typeof row.Dosing !== 'string' || row.Supplement.trim() === '') return { unavailable: 'malformed_table' };
    cells.push({ supplement: row.Supplement, dosing: row.Dosing });
  }
  return { cells };
}

/**
 * The rows of the one supplement table, as they are stored (every column), or the reason there is none. Pure. The ONE place the table is found, so the dose check and the
 * information screen can never read different tables: no table, or more than one, or a row that is not an object, is unavailable.
 */
/** Whether a block is the supplement table: a table whose rows carry both a Supplement and a Dosing key. The ONE predicate for the dose check, the table and the readings' exclusion. */
export function isSupplementTableBlock(block: unknown): block is { type: 'table'; rows: unknown[] } {
  return isRecord(block) && block.type === 'table' && Array.isArray(block.rows) && block.rows.some((row) => isRecord(row) && 'Supplement' in row && 'Dosing' in row);
}

export function supplementRowsIn(detailsList: readonly unknown[]): { rows: Array<Record<string, unknown>> } | { unavailable: LongRoadTableUnavailable } {
  const tables: Array<readonly unknown[]> = [];
  for (const details of detailsList) {
    if (!isRecord(details) || !Array.isArray(details.groups)) continue;
    for (const group of details.groups) {
      if (!isRecord(group) || !Array.isArray(group.blocks)) continue;
      for (const block of group.blocks) {
        if (isSupplementTableBlock(block)) tables.push(block.rows);
      }
    }
  }
  if (tables.length === 0) return { unavailable: 'no_supplement_table' };
  if (tables.length > 1) return { unavailable: 'ambiguous_table' };
  const rows: Array<Record<string, unknown>> = [];
  for (const row of tables[0]) {
    if (!isRecord(row)) return { unavailable: 'malformed_table' };
    rows.push(row);
  }
  return { rows };
}

/** The Long Road rules for a set of `details` objects. Pure; the database read is `readLongRoadRules`. */
export function longRoadRulesFrom(detailsList: readonly unknown[]): LongRoadRules {
  if (detailsList.length === 0) return { available: false, reason: 'no_current_track' };
  const found = supplementCellsIn(detailsList);
  if ('unavailable' in found) return { available: false, reason: found.unavailable };
  let rules: readonly LongRoadRule[];
  try {
    rules = parseLongRoadTable(found.cells);
  } catch {
    // The parser throws on a Dosing cell with a number it cannot read: the whole table is untrusted, not just that row.
    return { available: false, reason: 'malformed_table' };
  }
  if (rules.length === 0) return { available: false, reason: 'no_numeric_rows' };
  // Two numeric rows for the same supplement: matchLongRoadPick takes the first, so the dose check would use a number nobody can vouch for. Ambiguous, not guessed.
  if (new Set(rules.map((rule) => normaliseLongRoadPick(rule.supplement))).size !== rules.length) return { available: false, reason: 'ambiguous_table' };
  return { available: true, rules };
}

/** The columns of the table, in the Long Road's own order; the screen shows these headings. */
export const LONG_ROAD_TABLE_COLUMNS = ['Supplement', 'Evidence', 'Boxing relevance', 'Dosing', 'Practical notes'] as const;

export interface LongRoadTableRow {
  readonly supplement: string;
  readonly evidence: string;
  readonly boxing_relevance: string;
  readonly dosing: string;
  readonly practical_notes: string;
}

export type LongRoadTable =
  | { readonly available: true; readonly columns: readonly string[]; readonly rows: readonly LongRoadTableRow[] }
  | { readonly available: false; readonly reason: LongRoadTableUnavailable };

/**
 * The whole supplement table, all five columns, for the information screen. It is available ONLY when the dose check's own reading of the same table is available
 * (longRoadRulesFrom), so the screen shows a table exactly when the check has numbers to compare with, and the rows are the rows the check reads. Anything else is the
 * same reason code the check reports, and no table. A row whose five cells are not all text is malformed: the whole table is untrusted. Pure.
 */
export function longRoadTableFrom(detailsList: readonly unknown[]): LongRoadTable {
  const rules = longRoadRulesFrom(detailsList);
  if (!rules.available) return { available: false, reason: rules.reason };
  const found = supplementRowsIn(detailsList);
  if ('unavailable' in found) return { available: false, reason: found.unavailable };
  const rows: LongRoadTableRow[] = [];
  for (const row of found.rows) {
    const cells = LONG_ROAD_TABLE_COLUMNS.map((column) => row[column]);
    if (!cells.every((cell): cell is string => typeof cell === 'string')) return { available: false, reason: 'malformed_table' };
    rows.push({ supplement: cells[0], evidence: cells[1], boxing_relevance: cells[2], dosing: cells[3], practical_notes: cells[4] });
  }
  return { available: true, columns: LONG_ROAD_TABLE_COLUMNS, rows };
}

export async function readTrackDetails(organizationId: string): Promise<unknown[]> {
  const rows = await query<{ details: unknown }>(
    `select details from pilot.training_tracks
      where organization_id = $1 and active = true and superseded_at is null and $2 = any(sources)`,
    [organizationId, LONG_ROAD_SUPPLEMENT_SOURCE],
  );
  return rows.map((row) => row.details);
}

/** The gym's Long Road rules, from its current training-tracks row(s) that cite LR-160. The organization is the caller's own. */
export async function readLongRoadRules(organizationId: string): Promise<LongRoadRules> {
  return longRoadRulesFrom(await readTrackDetails(organizationId));
}

/** The gym's whole Long Road supplement table (five columns), from the same rows the dose check reads. The organization is the caller's own. */
export async function readLongRoadTable(organizationId: string): Promise<LongRoadTable> {
  return longRoadTableFrom(await readTrackDetails(organizationId));
}
