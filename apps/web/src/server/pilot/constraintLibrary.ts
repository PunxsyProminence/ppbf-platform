import { query } from './db';
import {
  drillFieldDrafts,
  listReferenceLifecycles,
  type DrillScaleLevel,
  type ReferenceLifecycle,
  type ReferenceLifecycleState,
} from './drillLibraryV3';
import { NOT_PARKED } from './parkedDrills';

// THE CONSTRAINT LIBRARY (CAP-F-007, lane CONSTR-1): the constraints the gym's
// drills already use, browsable in one place instead of locked inside one drill
// level at a time. The Cue Library's pattern (drillLibraryV3.ts listCueLibrary):
// no store of its own, no invented content, read-only. Every constraint is a
// pilot.drill_scale_levels.constraint_applied of a pilot.drill_library version
// (the gym's operational pilot.drills rows carry no scale levels, and an in-app
// edit is v(n+1) of the library lineage, drillLibraryEdit.ts).
//
// WHICH ROWS. The caller's organization and no other, and the CURRENT version of
// each drill only (active and superseded_at is null) -- the set listDrillLibrary
// and listCueLibrary show a coach -- so an edited constraint never appears twice.
//
// GROUPING. Texts equal after trimming the ends and ignoring letter case are one
// entry; any other difference in wording is a different entry. No categories, no
// count of use, no ranking: entries are in alphabetical order of their text.

export interface ConstraintUse {
  drill_id: string;
  drill_name: string;
  discipline: string;
  category: string;
  scale_level: DrillScaleLevel;
  /** 'authored', or a draft state: the drill page says "draft, not floor-validated". */
  authoring_state: string;
  /** Where the drill stands in this gym, as the drill page's list reads it; null when not derived. */
  lifecycle: ReferenceLifecycleState | null;
  /**
   * The level's AI-draft state by the drill page's rule (drillFieldDrafts):
   * true a draft, false not, null not checked.
   */
  draft: boolean | null;
  /** Whether the version has a label row (true), none (false), or the read failed (null). */
  labelled: boolean | null;
}

export interface ConstraintEntry {
  /** The first spelling in alphabetical order. */
  text: string;
  /** Every other spelling grouped with it (letter case or end spaces only). */
  also_written: string[];
  uses: ConstraintUse[];
}

export interface ConstraintLibrary {
  entries: ConstraintEntry[];
  /** Current drill levels with no constraint written: an empty text is not a constraint. */
  levels_without_constraint: number;
}

export interface ConstraintLevelRow {
  drill_id: string;
  drill_name: string;
  discipline: string;
  category: string;
  lineage_id: string;
  version: number;
  scale_level: DrillScaleLevel;
  constraint_applied: string | null;
  authoring_state: string;
}

type ToUse = (row: ConstraintLevelRow) => ConstraintUse;

/** The grouping, pure: exported for its test. */
export function groupConstraints(rows: readonly ConstraintLevelRow[], toUse: ToUse): ConstraintLibrary {
  const groups = new Map<string, { spellings: Set<string>; uses: ConstraintUse[] }>();
  let blank = 0;
  for (const row of rows) {
    const text = (row.constraint_applied ?? '').trim();
    if (!text) {
      blank += 1;
      continue;
    }
    const key = text.toLowerCase();
    const group = groups.get(key) ?? { spellings: new Set<string>(), uses: [] };
    group.spellings.add(text);
    group.uses.push(toUse(row));
    groups.set(key, group);
  }
  const entries = [...groups.values()].map((group) => {
    const [text, ...also] = [...group.spellings].sort(byText);
    const uses = group.uses.sort((a, b) => byText(a.drill_name, b.drill_name)
      || a.drill_id.localeCompare(b.drill_id)
      || a.scale_level.localeCompare(b.scale_level));
    return { text, also_written: also, uses };
  });
  entries.sort((a, b) => byText(a.text, b.text));
  return { entries, levels_without_constraint: blank };
}

function byText(a: string, b: string): number {
  return a.localeCompare(b, 'en', { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * The label rows of the listed drill versions, in one read: the table, the
 * target kind and the failure rule of drillLibraryV3.ts readDrillFieldLabels.
 * A table not there yet (42P01) means no version has a row; any other failure
 * means not checked (null) for every version, never "not a draft".
 */
async function readLabelRows(
  organizationId: string,
  versions: readonly { lineage_id: string; version: number }[],
): Promise<{ rows: Map<string, unknown>; failed: boolean }> {
  const rows = new Map<string, unknown>();
  if (versions.length === 0) return { rows, failed: false };
  try {
    const found = await query<{ target_lineage_id: string; target_version: number; field_labels: unknown }>(
      `select l.target_lineage_id, l.target_version, l.field_labels
       from pilot.content_record_labels l
       join unnest($2::text[], $3::int[]) as v(lineage_id, version)
         on l.target_lineage_id = v.lineage_id and l.target_version = v.version
       where l.organization_id = $1 and l.target_kind = 'drill'`,
      [organizationId, versions.map((v) => v.lineage_id), versions.map((v) => v.version)],
    );
    for (const row of found) rows.set(versionKey(row.target_lineage_id, row.target_version), row.field_labels);
    return { rows, failed: false };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === '42P01') return { rows, failed: false };
    console.error({ event: 'constraint-library-labels-read-failed', ...(typeof code === 'string' ? { code } : {}) });
    return { rows, failed: true };
  }
}

function versionKey(lineageId: string, version: number): string {
  return `${lineageId}\u0000${version}`;
}

export async function listConstraintLibrary(organizationId: string): Promise<ConstraintLibrary> {
  const levels = await query<ConstraintLevelRow>(
    `select d.drill_id, d.name as drill_name, d.discipline, d.category, d.lineage_id, d.version,
            s.scale_level, s.constraint_applied, s.authoring_state
     from pilot.drill_scale_levels s
     join pilot.drill_library d
       on d.organization_id = s.organization_id and d.drill_id = s.drill_id
     where s.organization_id = $1
       and d.active = true
       and d.superseded_at is null
       and${NOT_PARKED}`,
    [organizationId],
  );
  const used = levels.filter((row) => (row.constraint_applied ?? '').trim());
  const versions = [...new Map(used.map((row) => [versionKey(row.lineage_id, row.version), row])).values()];
  const [lifecycles, labels] = await Promise.all([
    used.length
      ? listReferenceLifecycles(organizationId, [...new Set(used.map((row) => row.drill_id))])
      : Promise.resolve({} as Record<string, ReferenceLifecycle>),
    readLabelRows(organizationId, versions),
  ]);
  return groupConstraints(levels, (row) => {
    const key = versionKey(row.lineage_id, row.version);
    const labelled = labels.failed ? null : labels.rows.has(key);
    const draft = labels.failed
      ? null
      : drillFieldDrafts(labels.rows.get(key) ?? null, [row.scale_level], labelled).scale_levels?.[row.scale_level] ?? null;
    return {
      drill_id: row.drill_id,
      drill_name: row.drill_name,
      discipline: row.discipline,
      category: row.category,
      scale_level: row.scale_level,
      authoring_state: row.authoring_state,
      lifecycle: lifecycles[row.drill_id]?.state ?? null,
      draft,
      labelled,
    };
  });
}
