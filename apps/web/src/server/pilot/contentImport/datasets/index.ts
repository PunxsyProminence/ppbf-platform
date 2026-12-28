import type { DbClient, ImportActor } from '../actor';
import { DATASETS } from '../specs';
import type { DatasetName, DatasetSpec, Finding, ParsedFile, Warning } from '../types';
import type { UnitChanges } from '../unitChanges';
import type { ValidationResult } from '../validate';
import { ASSESSMENT_CATALOG_ENGINE } from './assessmentCatalog';
import { DRILL_LIBRARY_ENGINE } from './drills';
import { PATHWAY_CATALOG_ENGINE } from './pathwayCatalog';
import { REGISTRY_ENGINES } from './registries';
import { sessionScriptsEngine } from './sessionScripts';
import { workoutTemplatesEngine } from './templates';
import { trainingTracksEngine } from './trainingTracks';
import { UNIVERSAL_STOP_RULES_ENGINE } from './universalStopRules';

// THE DATASET REGISTRY OF THE DATABASE HALF. Each dataset module turns the
// validated rows of its files into a plan (what each item WOULD become) and
// writes that plan. plan.ts and apply.ts only orchestrate: they never know how
// a discipline differs from a drill.
//
// ONE LINE PER DATASET MODULE. A dataset with no module here (transfer
// claims) is refused at plan with dataset_not_loadable,
// rather than half-loaded.

/** The outcomes every plan counts, held or not. */
export type CountedOutcome = 'new' | 'new_version' | 'unchanged' | 'absent' | 'reject';

/**
 * held: in the database, and the package would revise it, but its current
 * version holds a coach's in-app edit (inAppEdits.ts), or it links a drill
 * that is held and would not fit that drill's kept version. Nothing is
 * written for it and nothing else waits on it; unlike reject it does not
 * block the package. Counted only when a plan has one, so every plan without
 * a held item reads exactly as before.
 */
export type UnitOutcome = CountedOutcome | 'held';

export const UNIT_OUTCOMES: readonly CountedOutcome[] = ['new', 'new_version', 'unchanged', 'absent', 'reject'];

/** One item's fate in a plan. */
export interface UnitPlan {
  dataset: DatasetName;
  /** The item's key in the database: the minted id for a new:<short-name>. */
  key: string;
  /** The key as written in the package, when it differs (new:<short-name>). */
  packageKey?: string;
  outcome: UnitOutcome;
  /** canonical.ts unit hash of the package content. */
  fileSha256?: string;
  /** canonical.ts unit hash of the current database content. */
  databaseSha256?: string;
  /** History-ledger versions: what the database content is recorded as, and what this import records. */
  fromVersion?: number;
  toVersion?: number;
  /** A revision first records the database row as fromVersion, because the ledger does not hold that content yet. */
  recordsBefore?: boolean;
  /** The revision only retires the row: the file leaves it out, so it is kept and marked inactive (pathway and assessment catalogs). */
  retires?: true;
  /** For a reject or a held item: why, in plain English. */
  reasons?: string[];
  /**
   * Why a held item is held: its current version holds a coach's in-app edit,
   * or it depends on a held item it cannot be written against (a template or
   * script step linking a held drill it would not fit; a track session naming
   * a template that is held and was never loaded).
   */
  heldBy?: 'in_app_edit' | 'held_dependency';
  /**
   * A unit that writes versioned rows (templates, scripts, tracks): sha256 of
   * the version id and every child id it writes, each with its row (27A-F2).
   * In the plan hash, so a child id changed after approval is a changed plan.
   */
  writeIdsSha256?: string;
  /**
   * 'lineage=drill_id' for each step drill this import does not write, pinned
   * to the head read at plan (27A-F3). In the plan hash, and apply writes the
   * pinned id or refuses: a drill revised since the check is a changed plan.
   */
  drillPins?: string[];
  /**
   * For a revision of a drill or a workout template: what differs from the
   * current version, for the preview (unitChanges.ts). Not in the plan hash.
   */
  detail?: UnitChanges;
}

export interface EngineContext {
  client: DbClient;
  organizationId: string;
  actor: ImportActor;
}

export interface DatasetPlan {
  dataset: DatasetName;
  units: UnitPlan[];
  /** Blocking findings this dataset adds beyond the validator's (e.g. ordinal_change). */
  findings: Finding[];
  /** Whatever the dataset module needs to write this plan; opaque to plan.ts and apply.ts. */
  state: unknown;
  /** Information for the person approving; never blocks. */
  warnings?: Warning[];
}

export interface DatasetWriteResult {
  inserted: string[];
  updated: string[];
  ledgerRows: number;
  /**
   * What was written, per kind of record (for the page; the audit row still
   * holds `inserted` / `updated`). Keys: drills_added, drills_revised,
   * label_sets, stage_links_added, stage_links_ended. A revised drill is
   * counted once, as revised.
   */
  counts?: Record<string, number>;
}

export interface DatasetEngine {
  readonly spec: DatasetSpec;
  /** The organization's current rows, as parsed files, so the validator judges uniqueness against the database. */
  readBaseline(ctx: EngineContext): Promise<ParsedFile[]>;
  /** SELECT ... FOR UPDATE on the rows these keys name (those that exist). */
  lockKeys(ctx: EngineContext, keys: readonly string[]): Promise<void>;
  /**
   * `files`: this dataset's; `all`: every file of the package (a catalog may
   * check a reference against another dataset's file); `held`: the keys the
   * datasets planned before this one hold, by dataset (a template step that
   * links a held drill is checked against the drill's kept version);
   * `written`: the keys those datasets will write (new or new_version).
   */
  plan(ctx: EngineContext, input: {
    files: readonly ParsedFile[];
    validation: ValidationResult;
    all?: readonly ParsedFile[];
    held?: ReadonlyMap<DatasetName, ReadonlySet<string>>;
    written?: ReadonlyMap<DatasetName, ReadonlySet<string>>;
  }): Promise<DatasetPlan>;
  /** Writes exactly what `plan` decided. Called only with a plan made inside the same transaction. */
  apply(ctx: EngineContext, plan: DatasetPlan, write: { importId: string }): Promise<DatasetWriteResult>;
}

// Applied in the specs' dependency order (specs/index.ts: a dataset only
// references datasets above it), whatever order the modules register in, so
// cohorts are written after the disciplines they point at in an 'all' load.
export const DATASET_ENGINES: readonly DatasetEngine[] = [
  PATHWAY_CATALOG_ENGINE,
  ...REGISTRY_ENGINES,
  DRILL_LIBRARY_ENGINE,
  UNIVERSAL_STOP_RULES_ENGINE,
  workoutTemplatesEngine,
  sessionScriptsEngine,
  trainingTracksEngine,
  ASSESSMENT_CATALOG_ENGINE,
].sort((a, b) => DATASETS.indexOf(a.spec) - DATASETS.indexOf(b.spec));

export function datasetEngine(name: DatasetName): DatasetEngine | undefined {
  return DATASET_ENGINES.find((engine) => engine.spec.name === name);
}

/** Dataset names the engine can load, in the order they are applied (a dataset only references those before it). */
export const LOADABLE_DATASETS: readonly DatasetName[] = DATASET_ENGINES.map((engine) => engine.spec.name);
