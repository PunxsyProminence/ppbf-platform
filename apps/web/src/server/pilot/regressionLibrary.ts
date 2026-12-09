import { query } from './db';
import { listEasierLinks, type EasierLink } from './drillEasierLinks';
import {
  drillFieldDrafts,
  getDrillWithDetail,
  listDrillLibrary,
  listReferenceLifecycles,
  type DrillLibraryRow,
  type DrillScaleLevel,
  type DrillScaleLevelRow,
  type DrillWithDetail,
  type ReferenceLifecycleState,
} from './drillLibraryV3';
import { FAMILY_MEMBER_CODES, SKILL_FAMILY_NAMES, SKILL_FAMILY_PREREQUISITES, type SkillFamilyId } from './skillFamilies';

// THE REGRESSION LIBRARY, AS RECORDED (CAP-D-011, lane REGLAD-1): for one drill,
// what the library records about easier options. Nothing written here; no order
// invented. The drill's own content records one easier step, its Easier (A) level (the
// v3 migration: the same lesson at reduced demand; A/B/C is not a difficulty
// ladder). Beside it, named as what they are: current drills of the same PRIMARY
// skill at an earlier difficulty band (the band is what a drill needs before it
// can be tried; its order is the schema check's and nothing more), and the
// registry families this skill's family needs first (SKILL_FAMILY_PREREQUISITES).
// Read through the drill page's own author readers (getDrillWithDetail,
// listDrillLibrary, listReferenceLifecycles), so a coach sees only what
// /coach/drills already opens for them; every read takes the caller's
// organization and no other. Beside those, the links coaches recorded on this
// drill (pilot.drill_easier_links, lane EASYLINK-1): listed as written, one step,
// never followed further.

/** The difficulty bands in the order of the schema's check (pilot_drill_library_difficulty_check). */
export const DIFFICULTY_BANDS = ['beginner', 'intermediate', 'advanced', 'elite'] as const;

type DrillFacts = Pick<DrillLibraryRow, 'drill_id' | 'name' | 'discipline' | 'category' | 'difficulty'>;
/** Draft states are the drill page's rule: true, false, or null (not checked); labelled: a label row, none, or read failed. */
type Marks = { difficulty_draft: boolean | null; labelled: boolean | null; lifecycle: ReferenceLifecycleState | null };

export type RecordedLevel = DrillScaleLevelRow & { draft: boolean | null };

export type BandDrill = DrillFacts & Marks;

export type EarlierBands =
  | { status: 'listed'; bands: { band: string; drills: BandDrill[] }[] }
  | { status: 'no_skill' }
  | { status: 'band_not_ordered' };

export type FamilyPrerequisites =
  | { status: 'no_skill' }
  | { status: 'no_family' }
  | { status: 'families'; family_id: SkillFamilyId; family_name: string; prerequisites: { family_id: SkillFamilyId; name: string }[] }
  | { status: 'across_all'; family_id: SkillFamilyId; family_name: string; registry_text: string };

export interface EasierOptions {
  drill: DrillFacts & Marks & { skill_id: string | null; current_version: boolean };
  as_designed: RecordedLevel | null;
  easier: RecordedLevel | null;
  earlier_bands: EarlierBands;
  family: FamilyPrerequisites;
  /** The live links coaches recorded on this drill (EASYLINK-1); null when the read failed (not checked, never "none"). */
  easier_links: (EasierLink & { lifecycle: ReferenceLifecycleState | null })[] | null;
}

/** The links recorded on one drill, by its lineage; a failed read is null, never "none recorded". */
async function readLinks(organizationId: string, lineageId: string): Promise<EasierLink[] | null> {
  try {
    return await listEasierLinks(organizationId, lineageId);
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    console.error({ event: 'regression-library-easier-links-read-failed', ...(typeof code === 'string' ? { code } : {}) });
    return null;
  }
}

/**
 * Same-skill drills at a band strictly before the drill's, nearest band first,
 * alphabetical inside a band, without the drill's own lineage (the same drill).
 * null when the drill's band is not one of the four.
 */
export function earlierBandDrills<T extends Pick<DrillLibraryRow, 'drill_id' | 'lineage_id' | 'name' | 'difficulty'>>(
  drill: Pick<DrillLibraryRow, 'lineage_id' | 'difficulty'>,
  rows: readonly T[],
): { band: string; drills: T[] }[] | null {
  const bands: readonly string[] = DIFFICULTY_BANDS;
  const at = bands.indexOf(drill.difficulty);
  if (at < 0) return null;
  const earlier = bands.slice(0, at).reverse();
  return earlier
    .map((band) => ({
      band,
      drills: rows
        .filter((row) => row.difficulty === band && row.lineage_id !== drill.lineage_id)
        .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.drill_id.localeCompare(b.drill_id)),
    }))
    .filter((group) => group.drills.length > 0);
}

/** The registry family that owns a skill code, by the approved crosswalk; null when none does. */
export function familyOfSkill(skillId: string): SkillFamilyId | null {
  for (const [familyId, codes] of Object.entries(FAMILY_MEMBER_CODES) as [SkillFamilyId, readonly string[]][]) {
    if (codes.includes(skillId)) return familyId;
  }
  return null;
}

export function familyPrerequisites(skillId: string | null): FamilyPrerequisites {
  if (!skillId) return { status: 'no_skill' };
  const familyId = familyOfSkill(skillId);
  if (!familyId) return { status: 'no_family' };
  const recorded = SKILL_FAMILY_PREREQUISITES[familyId];
  const familyName = SKILL_FAMILY_NAMES[familyId];
  return recorded.kind === 'across_all'
    ? { status: 'across_all', family_id: familyId, family_name: familyName, registry_text: recorded.registryText }
    : { status: 'families', family_id: familyId, family_name: familyName,
      prerequisites: recorded.families.map((id) => ({ family_id: id, name: SKILL_FAMILY_NAMES[id] })) };
}

/**
 * The listed versions' label rows in one read, by readDrillFieldLabels' table and
 * failure rule (as the Constraint Library reads them): no table (42P01) is no
 * row; any other failure is not checked, never "not a draft".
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
    for (const row of found) rows.set(`${row.target_lineage_id}\u0000${row.target_version}`, row.field_labels);
    return { rows, failed: false };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === '42P01') return { rows, failed: false };
    console.error({ event: 'regression-library-labels-read-failed', ...(typeof code === 'string' ? { code } : {}) });
    return { rows, failed: true };
  }
}

/** One level as the drill-library route already hands it to the same two roles, with its draft state. */
function recordedLevel(drill: DrillWithDetail, level: DrillScaleLevel): RecordedLevel | null {
  const row = drill.scale_levels.find((candidate) => candidate.scale_level === level);
  return row ? { ...row, draft: drill.field_drafts?.scale_levels?.[level] ?? null } : null;
}

/** What the library records for one drill; null when this gym's drill page would not open it. */
export async function readEasierOptions(organizationId: string, drillId: string): Promise<EasierOptions | null> {
  const drill = await getDrillWithDetail(organizationId, drillId);
  if (!drill) return null;

  const [skillRows, links] = await Promise.all([
    drill.skill_id ? listDrillLibrary(organizationId, { skillId: drill.skill_id }) : Promise.resolve([]),
    readLinks(organizationId, drill.lineage_id),
  ]);
  const groups = drill.skill_id ? earlierBandDrills(drill, skillRows) : null;
  const listed = (groups ?? []).flatMap((group) => group.drills);

  const [lifecycles, labels] = await Promise.all([
    listReferenceLifecycles(organizationId, [
      drill.drill_id, ...listed.map((row) => row.drill_id), ...(links ?? []).map((link) => link.drill_id),
    ]),
    readLabelRows(organizationId, listed),
  ]);
  const toBandDrill = (row: DrillLibraryRow): BandDrill => {
    const key = `${row.lineage_id}\u0000${row.version}`;
    const labelled = labels.failed ? null : labels.rows.has(key);
    return {
      drill_id: row.drill_id,
      name: row.name,
      discipline: row.discipline,
      category: row.category,
      difficulty: row.difficulty,
      lifecycle: lifecycles[row.drill_id]?.state ?? null,
      difficulty_draft: labelled === null ? null : drillFieldDrafts(labels.rows.get(key) ?? null, [], labelled).difficulty ?? null,
      labelled,
    };
  };

  const drafts = drill.field_drafts;
  return {
    drill: {
      drill_id: drill.drill_id,
      name: drill.name,
      discipline: drill.discipline,
      category: drill.category,
      difficulty: drill.difficulty,
      difficulty_draft: drafts?.difficulty ?? null,
      labelled: drafts?.labelled ?? null,
      skill_id: drill.skill_id,
      lifecycle: lifecycles[drill.drill_id]?.state ?? null,
      current_version: drill.active && drill.superseded_at === null,
    },
    as_designed: recordedLevel(drill, 'B'),
    easier: recordedLevel(drill, 'A'),
    earlier_bands: !drill.skill_id
      ? { status: 'no_skill' }
      : groups === null
        ? { status: 'band_not_ordered' }
        : { status: 'listed', bands: groups.map((group) => ({ band: group.band, drills: group.drills.map(toBandDrill) })) },
    family: familyPrerequisites(drill.skill_id),
    easier_links: links && links.map((link) => ({ ...link, lifecycle: lifecycles[link.drill_id]?.state ?? null })),
  };
}
