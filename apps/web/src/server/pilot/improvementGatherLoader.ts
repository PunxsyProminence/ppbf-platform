/**
 * The reads behind improvementGather.ts (docs/current/SHADOW_IMPROVE_DESIGN.md section 5; slice 11 of section 10,
 * PR 2a; App Overwatch's GO 8227113102 on #3005). NOTHING IN THE APP CALLS IT YET.
 *
 * WHO, AND IN WHAT ORDER. Slice 1's loader reads the athlete's limits first, and its gate is the only one: staff
 * roles only, then the limits modules' check of an active staff membership here and the athlete chokepoint
 * (improvementLimitsLoader.ts). A refusal, or limits that stop the list, are returned before any other row is read
 * (change 9). Every statement after that names the actor's own gym, so another gym's rows never appear.
 *
 * WHAT IS READ. The behaviour's skill code; the current drills it matches, primary or secondary (listDrillLibrary's
 * relatedSkillId); or, for a harder option, the current drill as asked. Then the live easier links on either, every
 * version of each linked lineage (and, for a harder option, of the current drill's own, so its current version is
 * known when an older one was asked), the gym's current workouts with a step on one of those lineages, each step as an
 * issue would name it, the gym's own drills of those lineages, and the count of current drills with no code. Each
 * table is read once for the whole set of drill versions (change 10), and nothing is cut short.
 *
 * ONE READ OF THE VERSIONS (App Overwatch's ruling 2, 8233317809 on #3212, D-05). Every library row is read in one
 * REPEATABLE READ, read-only snapshot, one statement at a time, so a version published or retired while the list is
 * read cannot pair a step, link or level with a version it was not read with. A read that fails inside the snapshot
 * aborts it, and the next read throws, so the list is refused, never given wrong. This loader's own label read alone runs
 * under a savepoint, so its failure gives "not checked" marks and the list is still given. The issue rule's label read
 * (getDrillWithDetail, for a step on an older version) catches its own failure with no savepoint: that aborts the
 * snapshot, and the list is refused. The limits are read first, outside it, for the athlete asked; a reading that
 * names another athlete is refused, since the pure module has no athlete id to compare it with. The 7-day number
 * carries no id: it comes from the same call.
 *
 * EARLIER WORK (PR 2b; GO change 1). The athlete's current executions (slice 9's own reader, listExecutions, as the
 * privacy tier on its option columns asks), only those whose protocol version names the target's exact behaviour key,
 * every one. Each gives the option it names (none before slice 9) and its delivery: design 4.1's rule 1, delivered is
 * any adherence but not_delivered and unknown; unknown is unknown. No stored row is planned: an execution exists because
 * somebody started it, and an empty start only means the page could not vouch for its clock (ruling 8248499609). For each
 * option: every version of a drill's lineage, or a workout's version and its lineage's current one, with their steps,
 * gym drills and detail, in the same snapshot. A version the gym no longer holds is not supplied, and the pure module
 * counts it (C-11). A drill only work names adds no workout with a step on it (change 7); a workout work names is read
 * as its own (lineage, version) pair, with its lineage's current version. No protocol names energy, so energy's earlier work
 * "cannot be identified".
 */
import type { ActorIdentity } from './access';
import { gymToday } from './competenceCohorts';
import { query, queryOne, readOnClient, withTransaction } from './db';
import { type DrillLibraryRow, drillFieldDrafts, listDrillLibrary } from './drillLibraryV3';
import { NotFoundError } from './errors';
import {
  type Delivery, type GatherDrill, type GatherEasierLink, type GatherGymDrill, type GatherInput, type GatherResult, type GatherTemplate,
  type OptionIdentity, gatherImprovementOptions, limitsGate,
} from './improvementGather';
import type { ScaleLevel } from './improvementLimits';
import { type ImprovementLimitsReading, loadImprovementLimits } from './improvementLimitsLoader';
import { type InterventionExecutionRow, listExecutions } from './interventionExecutions';
import { NOT_PARKED } from './parkedDrills';
import { getWorkoutTemplateWithItems, listWorkoutTemplates, resolveTemplateStepsAsIssued } from './workoutTemplates';

export interface ImprovementGatherRequest {
  target: { kind: 'behaviour'; behaviourKey: string } | { kind: 'energy' };
  harderThan: GatherInput['harderThan'];
}

const DRILL_COLUMNS = 'drill_id, lineage_id, version, superseded_at, name, discipline, skill_id, contact_level, '
  + 'requires_coach_authorization, active';
type DrillRow = Pick<DrillLibraryRow, 'drill_id' | 'lineage_id' | 'version' | 'superseded_at' | 'name' | 'discipline'
  | 'skill_id' | 'contact_level' | 'requires_coach_authorization' | 'active'>;

export async function loadImprovementGather(
  actor: ActorIdentity,
  athleteId: string,
  request: ImprovementGatherRequest,
  today: string = gymToday(),
): Promise<GatherResult> {
  return (await loadImprovementGatherWithLimits(actor, athleteId, request, today)).result;
}

/** The same list, with the limits reading it was made from: the draft writer stores its rows (improvementDrafts.ts). */
export async function loadImprovementGatherWithLimits(
  actor: ActorIdentity,
  athleteId: string,
  request: ImprovementGatherRequest,
  today: string = gymToday(),
): Promise<{ result: GatherResult; limits: ImprovementLimitsReading }> {
  const read = await loadImprovementLimits(actor, athleteId, today);
  if (read.reading !== null && read.reading.athleteId !== athleteId) throw new Error('limits_not_this_athlete');
  const limits = { reading: read.reading, hardOpenDaysIn7: read.hardOpenDaysIn7 };
  const gate = limitsGate(limits);
  if (gate.kind === 'stopped') return { result: gate, limits: read };
  const input = await withTransaction(async (client) => {
    await client.query('set transaction isolation level repeatable read, read only');
    return readOnClient(client, () => readLibrary(actor.organizationId, athleteId, request, limits));
  });
  return { result: gatherImprovementOptions(input), limits: read };
}

/** Every library row the list needs, and the athlete's earlier work, in the caller's one snapshot. */
async function readLibrary(
  org: string, athleteId: string, request: ImprovementGatherRequest, limits: GatherInput['limits'],
): Promise<GatherInput> {
  const base = { harderThan: request.harderThan, limits, uncodedDrills: await countUncodedDrills(org) };
  if (request.target.kind === 'energy') {
    return {
      ...base, target: { kind: 'energy' }, drills: [], gymDrills: [], easierLinks: [], templates: [], earlierWork: { state: 'cannot_be_identified' },
    };
  }
  const { behaviourKey } = request.target;
  const key = await queryOne<{ skill_id: string }>(
    'select skill_id from pilot.behaviour_keys where organization_id = $1 and behaviour_key = $2',
    [org, behaviourKey],
  );
  if (!key) throw new NotFoundError('That behaviour was not found.', 'BEHAVIOUR_KEY_NOT_FOUND');
  const work = await earlierWorkOf(org, athleteId, behaviourKey);
  const named = (kind: OptionIdentity['kind']) => work.flatMap(({ option }) => (option?.kind === kind ? [option] : []));

  const rows = new Map<string, DrillRow>();
  const keep = (list: readonly DrillRow[]) => { for (const row of list) rows.set(row.drill_id, row); };
  let easierLinks: GatherEasierLink[];
  let linkedLineages: string[];
  const harder = request.harderThan;
  if (harder) {
    const current = await queryOne<DrillRow>(
      `select ${DRILL_COLUMNS} from pilot.drill_library where organization_id = $1 and lineage_id = $2 and version = $3`,
      [org, harder.lineage, harder.version],
    );
    if (!current) throw new NotFoundError('That drill was not found.', 'DRILL_NOT_FOUND');
    keep([current]);
    easierLinks = await liveLinks(org, 'easier_lineage_id', [harder.lineage]);
    linkedLineages = [harder.lineage, ...easierLinks.map((link) => link.drill_lineage_id)];
  } else {
    keep(await listDrillLibrary(org, { relatedSkillId: key.skill_id }));
    easierLinks = await liveLinks(org, 'drill_lineage_id', [...new Set([...rows.values()].map((row) => row.lineage_id))]);
    linkedLineages = easierLinks.map((link) => link.easier_lineage_id);
  }
  // Workouts come from the drills found and their links only (change 7); work's own lineages are read beside them.
  const stepLineages = new Set([...[...rows.values()].map((row) => row.lineage_id), ...linkedLineages]);
  keep(await query<DrillRow>(
    `select ${DRILL_COLUMNS} from pilot.drill_library where organization_id = $1 and lineage_id = any($2::text[])`,
    [org, [...new Set([...linkedLineages, ...named('drill').map((option) => option.lineage)])]],
  ));

  const templates = await templatesOn(org, stepLineages, rows, await workTemplates(org, named('workout')));
  const lineages = [...new Set([...rows.values()].map((row) => row.lineage_id))];
  const drills = await withDetail(org, [...rows.values()]);
  const gymDrills = await gymDrillsOf(org, lineages);
  return {
    ...base, target: { kind: 'behaviour', behaviourKey, skillId: key.skill_id }, drills, gymDrills, easierLinks, templates,
    earlierWork: { state: 'read', executions: work },
  };
}

/** The athlete's current executions on the target's exact behaviour key, each with its option and delivery (change 1). */
async function earlierWorkOf(org: string, athleteId: string, behaviourKey: string): Promise<Array<{ option: OptionIdentity | null; delivery: Delivery }>> {
  const executions = await listExecutions(org, athleteId);
  // listExecutions reads the whole gym for a falsy athlete id: every row must be this athlete's, or nothing is listed.
  if (executions.some((execution) => execution.athlete_id !== athleteId)) throw new Error('executions_not_this_athlete');
  if (executions.length === 0) return [];
  const protocols = await query<{ protocol_id: string; behaviour_key: string | null }>(
    // The column itself, never through to_jsonb: on a database without it, every row would read as on no key and
    // every option as "not tried yet". The read throws instead.
    `select p.protocol_id, p.behaviour_key from pilot.intervention_protocols p
      where p.organization_id = $1 and p.protocol_id = any($2::text[])`,
    [org, [...new Set(executions.map((execution) => execution.protocol_id))]],
  );
  const onTarget = new Set(protocols.filter((row) => row.behaviour_key === behaviourKey).map((row) => row.protocol_id));
  return executions.filter((execution) => onTarget.has(execution.protocol_id)).map((execution) => ({
    option: execution.option && {
      kind: execution.option.kind, lineage: execution.option.lineage_id, version: execution.option.version, demandLevel: execution.option.demand_level,
    },
    delivery: deliveryOf(execution),
  }));
}

/** Design 4.1, rule 1: delivered is any adherence but not_delivered and unknown. Unknown is unknown: never planned (ruling 8248499609). */
function deliveryOf(execution: Pick<InterventionExecutionRow, 'adherence'>): Delivery {
  const { adherence } = execution;
  switch (adherence) {
    case 'delivered_as_planned':
    case 'delivered_with_deviations':
    case 'under_delivered':
      return 'delivered';
    case 'not_delivered':
      return 'not_delivered';
    case 'unknown':
      return 'unknown';
    default: {
      const never: never = adherence;
      throw new Error(`execution_adherence_not_known: ${String(never)}`);
    }
  }
}

/** The template rows of each workout version work names, and each named lineage's current one. */
async function workTemplates(org: string, options: OptionIdentity[]): Promise<string[]> {
  if (options.length === 0) return [];
  const found = await query<{ template_id: string }>(
    `select template_id from pilot.workout_templates
      where organization_id = $1 and lineage_id = any($2::text[])
        and (superseded_at is null or (lineage_id, version) in (select * from unnest($2::text[], $3::int[])))
      order by template_id`,
    [org, options.map((option) => option.lineage), options.map((option) => option.version)],
  );
  return found.map((row) => row.template_id);
}

/** Current drills (listDrillLibrary's terms, hidden ones left out) with no primary code and no secondary one: no target can match them. */
async function countUncodedDrills(org: string): Promise<number> {
  const row = await queryOne<{ count: number }>(
    `select count(*)::int as count from pilot.drill_library d
      where d.organization_id = $1 and d.active and d.superseded_at is null and d.skill_id is null
        and not exists (select 1 from pilot.drill_secondary_skills s where s.organization_id = d.organization_id and s.drill_id = d.drill_id)
        and${NOT_PARKED}`,
    [org],
  );
  if (!row) throw new Error('uncoded_drills_not_counted');
  return row.count;
}

async function liveLinks(org: string, end: 'drill_lineage_id' | 'easier_lineage_id', lineages: string[]): Promise<GatherEasierLink[]> {
  return query<GatherEasierLink>(
    `select drill_lineage_id, easier_lineage_id, removed_at from pilot.drill_easier_links
      where organization_id = $1 and removed_at is null and ${end} = any($2::text[])
      order by drill_lineage_id, easier_lineage_id`,
    [org, lineages],
  );
}

/**
 * The gym's current workouts with a step on one of these drill lineages (a superset of those the list names; the pure
 * module chooses), and the template rows earlier work needs, each step as an issue would name it (change 5). A version
 * moves within its lineage, so the lineage a step is on is the one it was written on. A step's drill version not read
 * yet is added to `rows`.
 */
async function templatesOn(org: string, lineages: Set<string>, rows: Map<string, DrillRow>, alsoIds: string[]): Promise<GatherTemplate[]> {
  const current = (await listWorkoutTemplates(org)).filter((template) => template.superseded_at === null);
  const on = current.length === 0 || lineages.size === 0 ? [] : await query<{ template_id: string }>(
    `select distinct i.template_id from pilot.workout_template_items i
       join pilot.drill_library d on d.organization_id = i.organization_id and d.drill_id = i.drill_id
      where i.organization_id = $1 and i.template_id = any($2::text[]) and d.lineage_id = any($3::text[])
      order by i.template_id`,
    [org, current.map((template) => template.template_id), [...lineages]],
  );
  const templates: GatherTemplate[] = [];
  for (const templateId of [...new Set([...on.map((row) => row.template_id), ...alsoIds])]) {
    const read = await getWorkoutTemplateWithItems(org, templateId);
    if (!read) throw new Error('template_not_read');
    templates.push({ ...read.template, items: (await resolveTemplateStepsAsIssued(org, read.items)).map((item) => ({
      ordinal: item.ordinal, drill_id: item.drill_id, drill_lineage_id: null, free_text_drill: item.free_text_drill,
      scale_level: item.scale_level as ScaleLevel | null, contact_level: item.contact_level,
    })) });
  }
  const missing = templates.flatMap((t) => t.items.map((item) => item.drill_id)).filter((id): id is string => id !== null && !rows.has(id));
  if (missing.length > 0) {
    for (const row of await query<DrillRow>(
      `select ${DRILL_COLUMNS} from pilot.drill_library where organization_id = $1 and drill_id = any($2::text[])`,
      [org, [...new Set(missing)]],
    )) rows.set(row.drill_id, row);
  }
  return templates.map((template) => ({ ...template, items: template.items.map((item) => {
    const drill = item.drill_id === null ? null : rows.get(item.drill_id);
    if (drill === undefined) throw new Error('step_drill_not_read');
    return { ...item, drill_lineage_id: drill?.lineage_id ?? null };
  }) }));
}

async function gymDrillsOf(org: string, lineages: string[]): Promise<GatherGymDrill[]> {
  return query<GatherGymDrill>(
    `select g.drill_id, l.lineage_id as reference_lineage_id, l.version as reference_version, g.active, g.cues
       from pilot.drills g
       join pilot.drill_library l on l.organization_id = g.organization_id and l.drill_id = g.reference_drill_id
      where g.organization_id = $1 and l.lineage_id = any($2::text[])
      order by l.lineage_id, l.version, g.drill_id`,
    [org, lineages],
  );
}

/**
 * The detail getDrillWithDetail gives each drill, read once for the whole set: its scale levels, its own stop rules,
 * the gym's current universal ones for its contact level (readUniversalStopRules' terms), its cues, its secondary
 * codes and its draft marks (readDrillFieldLabels' terms: a failed read is "not checked"). The PostgreSQL suite holds
 * each field equal to getDrillWithDetail's.
 */
async function withDetail(org: string, drills: DrillRow[]): Promise<GatherDrill[]> {
  const ids = drills.map((drill) => drill.drill_id);
  const of = <T extends { drill_id: string }>(list: T[], id: string) => list.filter((row) => row.drill_id === id);
  const [scales, stops, universal, cues, secondary] = await Promise.all([
    query<{ drill_id: string; scale_level: string; contact_level: string; authoring_state: string }>(
      `select drill_id, scale_level, contact_level, authoring_state from pilot.drill_scale_levels
        where organization_id = $1 and drill_id = any($2::text[]) order by drill_id, scale_level`,
      [org, ids],
    ),
    query<{ drill_id: string; stop_rule_id: string; condition_text: string; rule_kind: string }>(
      `select drill_id, stop_rule_id, condition_text, rule_kind from pilot.drill_stop_rules
        where organization_id = $1 and drill_id = any($2::text[]) order by drill_id, ordinal`,
      [org, ids],
    ),
    query<{ universal_rule_id: string; condition_text: string; rule_kind: string; applies_to_contact_levels: string[] | null }>(
      `select universal_rule_id, condition_text, rule_kind, applies_to_contact_levels from pilot.universal_stop_rules
        where organization_id = $1 and active and superseded_at is null order by ordinal`,
      [org],
    ),
    query<{ drill_id: string; cue_text: string }>(
      'select drill_id, cue_text from pilot.drill_cues where organization_id = $1 and drill_id = any($2::text[]) order by drill_id, cue_id',
      [org, ids],
    ),
    query<{ drill_id: string; skill_id: string }>(
      `select drill_id, skill_id from pilot.drill_secondary_skills
        where organization_id = $1 and drill_id = any($2::text[]) order by drill_id, skill_id`,
      [org, ids],
    ),
  ]);
  const labels = await fieldLabels(org, drills);
  return drills.map((drill) => {
    const levels = of(scales, drill.drill_id).map(({ scale_level, contact_level, authoring_state }) => ({ scale_level, contact_level, authoring_state }));
    const label = labels.state === 'read' ? labels.rows.get(JSON.stringify([drill.lineage_id, drill.version])) : undefined;
    const labelled = labels.state === 'read' ? label !== undefined : labels.state === 'no_table' ? false : null;
    return {
      ...drill,
      scale_levels: levels as GatherDrill['scale_levels'],
      stop_rules: of(stops, drill.drill_id).map(({ stop_rule_id, condition_text, rule_kind }) => ({ stop_rule_id, condition_text, rule_kind, origin: 'drill' as const })),
      universal_stop_rules: universal
        .filter((rule) => rule.applies_to_contact_levels === null || rule.applies_to_contact_levels.includes(drill.contact_level))
        .map(({ universal_rule_id, condition_text, rule_kind }) => ({ universal_rule_id, condition_text, rule_kind, origin: 'universal' as const })),
      cues: of(cues, drill.drill_id).map(({ cue_text }) => ({ cue_text })),
      secondary_skills: of(secondary, drill.drill_id).map(({ skill_id }) => ({ skill_id })),
      field_drafts: drillFieldDrafts(label ?? null, levels.map((level) => level.scale_level), labelled),
    };
  });
}

type Labels = { state: 'read'; rows: Map<string, unknown> } | { state: 'no_table' } | { state: 'not_checked' };

/** Under a savepoint, so a failed label read leaves the snapshot the other reads share. */
async function fieldLabels(org: string, drills: DrillRow[]): Promise<Labels> {
  try {
    await query('savepoint gather_labels');
    const found = await query<{ target_lineage_id: string; target_version: number; field_labels: unknown }>(
      `select target_lineage_id, target_version, field_labels from pilot.content_record_labels
        where organization_id = $1 and target_kind = 'drill'
          and (target_lineage_id, target_version) in (select * from unnest($2::text[], $3::int[]))`,
      [org, drills.map((drill) => drill.lineage_id), drills.map((drill) => drill.version)],
    );
    await query('release savepoint gather_labels');
    return { state: 'read', rows: new Map(found.map((row) => [JSON.stringify([row.target_lineage_id, row.target_version]), row.field_labels ?? null])) };
  } catch (error) {
    await query('rollback to savepoint gather_labels').catch(() => undefined);
    const code = (error as { code?: unknown } | null)?.code;
    if (code === '42P01') return { state: 'no_table' };
    console.error({ event: 'improvement-gather-field-drafts-read-failed', ...(typeof code === 'string' ? { code } : {}) });
    return { state: 'not_checked' };
  }
}
