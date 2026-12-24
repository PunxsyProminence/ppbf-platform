import { type CellInput, canonicalRow, isContentColumn, sha256Hex, unitContentHash } from '../canonical';
import { hex14, isNewId } from '../ids';
import { heldReason, type InAppEditedHead, inAppEditedHeads } from '../inAppEdits';
import { type DrillHead, drillLineageHeads } from '../lineage';
import { ContentImportRefusal } from '../refusal';
import { rootFileSpec } from '../specs';
import type { ColumnSpec, DatasetName, DatasetSpec, FileSpec, Finding, ParsedFile, ParsedRow, RowValues } from '../types';
import { newIdKindOf, rowKey, type MintedIds, type ValidationResult } from '../validate';
import { fieldChanges, rowChanges, type UnitChanges } from '../unitChanges';
import { integerText, normalizeCell, numberText, parseBoolean, splitList } from '../values';
import { VOCABULARIES } from '../vocabularies';
import { isTableContent, overlayStoredLabels, withStoredLabels, writeItemLabels } from './contentLabels';
import type { DatasetEngine, DatasetPlan, DatasetWriteResult, EngineContext, UnitPlan } from './index';

// THE VERSIONED UNITS OF IMP-08: a workout template with its items, and a
// session script with its blocks and renderings (R2 for tables that DO hold
// versions: workout_templates_v2 migration :45-49, session_scripts migration
// :30-31, :59).
//
//   unchanged -> nothing is written. A re-import of the committed files must
//                leave every row exactly as it was (the old loaders' ON
//                CONFLICT DO NOTHING got this right: the retired
//                seed-workout-templates.mjs and seed-session-scripts.mjs).
//   changed   -> a NEW VERSION: v(n+1) under a new id, with every child row
//                re-minted under that id, and the old version kept as it is
//                -- its rows, its children, whatever points at it. Before this
//                engine a revision was skipped without a word (the same DO
//                NOTHING lines).
//   new       -> inserted as v1 under its key.
//   absent    -> a lineage the database holds and the root file does not name
//                is left alone and listed.
//   held      -> changed, but the current version holds a coach's in-app
//                edit (inAppEdits.ts), or a step links a HELD drill whose kept
//                version it would not fit (withdrawn, or less contact than the
//                step). Nothing is written; the rest of the package applies.
//                Session scripts are NOT guarded against in-app edits: their
//                authoring writes no in-app labels and sessionScripts.ts names
//                no audit entity, so only the held-drill check applies to them.
//
// ONE UNIT = the root row plus its child rows. A child file replaces a
// parent's rows only when it has at least one row for that parent; a parent
// with no rows in a child file keeps what its current version has (the
// contract's child-replacement rule, canonical.ts datasetUnits). So a package
// holding only seed_workout_template_items.csv still revises the templates it
// names.
//
// A PACKAGE NAMES LINEAGES, NEVER VERSIONS (contract "Identity"). The key of a
// template or script is its lineage key, and so is every drill_id an item or a
// block carries. Consequences:
//   - the content hash compares a stored child's drill by its LINEAGE (a join
//     to drill_library), so a template whose drill merely got a newer version
//     is UNCHANGED -- it keeps the drill version it was built with (the
//     owner-flagged default; the readers report uses_older_drill_version);
//   - a written child row stores the drill lineage's CURRENT head drill_id,
//     resolved at APPLY, after the drill library of the same import has been
//     written (datasets apply in dependency order, datasets/index.ts);
//   - a key that is some later VERSION's id is refused, rather than inserted
//     as a new lineage that collides with the primary key.
//
// NEW VERSION IDS are minted, not random: '<prefix>_' + the first 14 hex of
// sha256(lineage_id + '#v' + n), the formula the plan fixes for drill versions
// (intake plan, architecture section, "IDENTIFIERS"). The same plan re-made
// under lock therefore writes the same ids it showed, and v1 keeps its
// lineage key as its id. Child ids of a version are the ids.ts formulas fed
// the VERSION's id, so a new version's children can never collide with, or
// attach to, an older version's.
//
// A NEW LINEAGE KEEPS A CHILD ID ITS FILE GIVES (the committed files carry
// them, and the first load must write the ids the old loaders wrote). Nothing
// upstream checks such an id against the database: the validator sees only
// this package (validate.ts checkKeys) and the baseline holds root rows only
// (readBaseline). So the plan checks every child id it would insert, and a
// taken one is a blocking duplicate_id at its row -- otherwise a copied
// template's item ids plan clean and the apply dies on the primary key
// (pilot_workout_template_items_pkey, pilot_ssb_pkey, pilot_ssr_pkey are all
// (organization_id, <id>)).

// ---------------------------------------------------------------------------
// Configuration: what differs between templates and scripts.

export interface ChildTable {
  spec: FileSpec;
  table: string;
  /** The child's own id column (item_id, block_id, rendering_id). */
  idColumn: string;
  /** The id a child row gets under the version id `parentId` (the ids.ts formula). */
  mintId(parentId: string, row: RowValues): string;
  /**
   * A cell that names a sibling row of the same unit by its id (workout template items:
   * details.within_item_id, an owner's step placed inside another; lane W4-8 TL-ORD). Child ids are
   * re-minted for every new version, so a link is written as its sibling's new id, and is hashed as its
   * sibling's key, so that a stored version and the file it came from still compare equal. The dataset's
   * spec must refuse a link that names no row of the same unit in the file: only those are resolved.
   */
  siblingLink?: {
    read(cells: Readonly<Record<string, string>>): string | undefined;
    write(cells: Readonly<Record<string, string>>, value: string): Record<string, string>;
    key(cells: Readonly<Record<string, string>>): string;
  };
}

/** The current version of a lineage, as stored. */
export interface VersionHead {
  id: string;
  lineageId: string;
  version: number;
  row: Readonly<Record<string, CellInput>>;
}

export interface RootWrite {
  outcome: 'new' | 'new_version';
  /** The version being replaced, for a new_version. */
  head?: VersionHead;
  actorRole: string;
}

export interface VersionedDatasetConfig {
  dataset: DatasetSpec;
  table: string;
  idColumn: string;
  idPrefix: string;
  /**
   * What "current" means (lineage.ts): templates carry superseded_at and one
   * head per lineage by index; a script's current version is its highest.
   */
  head: 'not_superseded' | 'highest_version';
  children: readonly ChildTable[];
  /** A revision carries what differs for the preview (UnitPlan.detail): a child row is named `noun` and its ordinal. */
  showChanges?: { noun: string };
  /** Root columns that are lifecycle, not content: excluded from the content hash. */
  lifecycleColumns?: readonly string[];
  /** Only rows for which this holds occupy their name (a partial unique index); undefined = every row. */
  holdsName?(row: Readonly<Record<string, CellInput>>): boolean;
  /**
   * Values for tool-decided root columns, and any column whose written value
   * is not simply the file's. Applied over the content values.
   */
  rootOverrides(write: RootWrite): Record<string, unknown>;
  /**
   * Take the old head out of "current" BEFORE its successor is inserted.
   * Templates need it (the one-head-per-lineage and one-active-name indexes
   * refuse the other order); scripts supersede by existing, so they omit it.
   */
  supersede?(ctx: EngineContext, head: VersionHead): Promise<void>;
  /** pilot.audit_events entity_type an in-app edit of this table is recorded under (inAppEdits.ts (b)); undefined = labels only. */
  inAppEditAuditEntity?: string;
  /**
   * For a unit that WILL be written only: what follows from the content it
   * writes but the package left to the stored version (a script's renderings
   * made from its blocks, and its stated length: IMPORT-1 27B-F1, 27B-F2).
   * Returns the root and children to write; the inputs are not changed.
   */
  deriveWritten?(unit: {
    root: Readonly<Record<string, string>>;
    children: ReadonlyMap<FileSpec, readonly Readonly<Record<string, string>>[]>;
    rootFromPackage: boolean;
    childrenFromPackage: ReadonlySet<FileSpec>;
    /** The stored version's children, when there is one. */
    storedChildren?: ReadonlyMap<FileSpec, readonly Readonly<Record<string, string>>[]>;
  }): { root: Record<string, string>; children: Map<FileSpec, Record<string, string>[]> };
}

/** A dataset's child file by name; a renamed file fails at import time, not mid-load. */
export function childFile(dataset: DatasetSpec, file: string): FileSpec {
  const found = dataset.files.find((spec) => spec.file === file && spec.parent);
  if (!found) throw new Error(`content-import: ${dataset.name} has no child file ${file}`);
  return found;
}

export function versionId(prefix: string, lineageId: string, version: number): string {
  return `${prefix}_${hex14(`${lineageId}#v${version}`)}`;
}

// ---------------------------------------------------------------------------
// Database <-> cell text (the conventions registries.ts uses, for the same
// reasons: one canonical text for file rows and database rows).

interface ColumnInfo {
  nullable: boolean;
  /** information_schema data_type: only 'jsonb' and 'ARRAY' change how a cell is read and written. */
  dataType: string;
}

// JSONB AND TEXT[] COLUMNS (lane FT1a; Overwatch, option A). A table of this
// engine may hold a jsonb column (a JSON cell) or a text[] column (a JSON-array
// cell: a list whose items may hold any character, so no separator applies).
// Only the LIVE column's data_type decides it; every other column takes the
// path it took before. Both sides of the hash read the same text: a file cell
// parsed and key-sorted, a stored value key-sorted -- jsonb hands its keys
// back in its own order, and a text[] comes back as a JavaScript array. A jsonb
// cell is written as that key-sorted text (Postgres reads it into jsonb); a
// text[] cell is written as the array it lists.
const isJsonColumn = (info: ColumnInfo | undefined) => info?.dataType === 'jsonb' || info?.dataType === 'ARRAY';

/** JSON with object keys sorted at every depth (the canonical.ts sortedJson rule). */
function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(sortedJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${sortedJson((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** A jsonb or text[] value, or a JSON cell, as key-sorted JSON text. Unparsable text is kept as written (the spec refuses it). */
function jsonText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') return sortedJson(value);
  const text = normalizeCell(value);
  if (!text) return '';
  try {
    return sortedJson(JSON.parse(text));
  } catch {
    return text;
  }
}

/** Identifiers come from specs and constants, never input; this keeps it that way. */
function ident(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`content-import: '${name}' is not a plain SQL identifier`);
  return name;
}

function cellText(value: CellInput | Date, column: ColumnSpec | undefined, info?: ColumnInfo): string {
  if (isJsonColumn(info)) return jsonText(value);
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => normalizeCell(String(item))).join(column?.list ?? '|');
  return normalizeCell(String(value));
}

/**
 * The value written for a cell. A blank means the column's blankDefault, and
 * otherwise NULL -- or '' for a NOT NULL text column such as
 * session_scripts.theme, whose old loader wrote '' (the retired
 * seed-session-scripts.mjs, `record.theme || ''`). Nullability is read from the live table.
 */
function databaseValue(column: ColumnSpec, value: string, info: ColumnInfo): unknown {
  const text = value || column.blankDefault || '';
  if (info.dataType === 'ARRAY') {
    if (!text) return info.nullable ? null : [];
    const items: unknown = JSON.parse(text);
    if (!Array.isArray(items) || !items.every((item) => typeof item === 'string')) {
      throw new Error(`content-import: ${column.name} must be a JSON list of text to be written to a text[] column`);
    }
    return items;
  }
  if (!text) return info.nullable || column.type !== 'text' ? null : '';
  switch (column.type) {
    case 'boolean':
      return parseBoolean(text);
    case 'integer':
      return Number(integerText(text));
    case 'number':
      return Number(numberText(text));
    default:
      return column.list ? splitList(text, column.list).join(column.list) : text;
  }
}

/**
 * A package row with every new:<short-name> it carries replaced by the id
 * minted for it, and every jsonb or text[] cell of its table as key-sorted JSON.
 */
function resolvedCells(spec: FileSpec, values: RowValues, minted: MintedIds, table?: ReadonlyMap<string, ColumnInfo>): Record<string, string> {
  const cells: Record<string, string> = {};
  for (const column of spec.columns) {
    const value = values[column.name] ?? '';
    const kind = value && isNewId(value) ? newIdKindOf(spec, column) : undefined;
    const resolved = (kind && minted.get(kind)?.get(value)) || value;
    cells[column.name] = isJsonColumn(table?.get(column.name)) ? jsonText(resolved) : resolved;
  }
  return cells;
}

function withoutColumns(dataset: DatasetSpec, names: readonly string[]): DatasetSpec {
  if (names.length === 0) return dataset;
  return {
    ...dataset,
    files: dataset.files.map((file) => (file.parent ? file : { ...file, columns: file.columns.filter((column) => !names.includes(column.name)) })),
  };
}

// ---------------------------------------------------------------------------

type Cells = Record<string, string>;

export interface VersionedItem {
  unit: UnitPlan;
  /** The unit as it would be written: root cells and child cells per child file. */
  root?: Cells;
  children?: Map<FileSpec, Cells[]>;
  head?: VersionHead;
  /** For a unit to be written: the id of the version row, and each child row's id, index for index with `children`. */
  writeId?: string;
  childIds?: Map<FileSpec, string[]>;
}

export interface VersionedState {
  items: VersionedItem[];
  columns: Map<string, Map<string, ColumnInfo>>;
}

/** A step's drill as the preview names it: a stored step's version, or the one this import would write. */
interface DrillShown {
  name: string;
  version: number;
}

export function versionedDatasetEngine(config: VersionedDatasetConfig): DatasetEngine {
  const rootSpec = rootFileSpec(config.dataset);
  const table = `pilot.${ident(config.table)}`;
  const idColumn = ident(config.idColumn);
  const hashDataset = withoutColumns(config.dataset, config.lifecycleColumns ?? []);
  const childByFile = new Map(config.children.map((child) => [child.spec, child]));
  for (const file of config.dataset.files) {
    if (file.parent && !childByFile.has(file)) throw new Error(`content-import: ${file.file} has no child table configured`);
  }
  const drillColumnOf = (spec: FileSpec) => spec.columns.find((column) => column.references === 'drill' && column.role === 'reference');
  const headFilter = config.head === 'not_superseded' ? 'and superseded_at is null' : '';

  async function columnInfo(ctx: EngineContext): Promise<Map<string, Map<string, ColumnInfo>>> {
    const tables = [config.table, ...config.children.map((child) => child.table)];
    const { rows } = await ctx.client.query<{ table_name: string; column_name: string; is_nullable: string; data_type: string }>(
      `select table_name, column_name, is_nullable, data_type
         from information_schema.columns
        where table_schema = 'pilot' and table_name = any($1::text[])`,
      [tables],
    );
    const info = new Map<string, Map<string, ColumnInfo>>(tables.map((name) => [name, new Map()]));
    for (const row of rows) info.get(row.table_name)?.set(row.column_name, { nullable: row.is_nullable === 'YES', dataType: row.data_type });
    // The spec and the tables must agree on every column written; a column
    // the table lacks would otherwise fail mid-load.
    const check = (name: string, columns: readonly string[]) => {
      const missing = columns.filter((column) => !info.get(name)?.has(column));
      if (missing.length > 0) throw new Error(`content-import: pilot.${name} has no column(s) ${missing.join(', ')} that the ${config.dataset.name} engine writes`);
    };
    check(config.table, [idColumn, 'lineage_id', 'version', 'created_by_account_id', ...rootSpec.columns.filter(isTableContent).map((c) => c.name)]);
    for (const child of config.children) {
      check(child.table, [child.idColumn, child.spec.parent?.column ?? '', ...child.spec.columns.filter(isContentColumn).map((c) => c.name)]);
    }
    return info;
  }

  async function readHeads(ctx: EngineContext): Promise<Map<string, VersionHead>> {
    const sql = config.head === 'not_superseded'
      ? `select * from ${table} where organization_id = $1 and superseded_at is null`
      : `select distinct on (lineage_id) * from ${table} where organization_id = $1 order by lineage_id, version desc`;
    const { rows } = await ctx.client.query<Record<string, CellInput>>(sql, [ctx.organizationId]);
    return new Map(
      rows.map((row) => [
        String(row.lineage_id),
        { id: String(row[idColumn]), lineageId: String(row.lineage_id), version: Number(row.version), row },
      ]),
    );
  }

  /** Keys that are a stored VERSION's id but not a lineage key: a package must name the lineage. */
  async function versionsNamed(ctx: EngineContext, keys: readonly string[]): Promise<Map<string, { lineageId: string; version: number }>> {
    const candidates = keys.filter((key) => key && !isNewId(key));
    if (candidates.length === 0) return new Map();
    const { rows } = await ctx.client.query<{ id: string; lineage_id: string; version: number }>(
      `select ${idColumn} as id, lineage_id, version from ${table}
        where organization_id = $1 and ${idColumn} = any($2::text[]) and ${idColumn} <> lineage_id`,
      [ctx.organizationId, candidates],
    );
    return new Map(rows.map((row) => [row.id, { lineageId: row.lineage_id, version: Number(row.version) }]));
  }

  async function maxVersions(ctx: EngineContext, lineages: readonly string[]): Promise<Map<string, number>> {
    if (lineages.length === 0) return new Map();
    const { rows } = await ctx.client.query<{ lineage_id: string; max_version: number }>(
      `select lineage_id, max(version)::int as max_version from ${table}
        where organization_id = $1 and lineage_id = any($2::text[])
        group by lineage_id`,
      [ctx.organizationId, [...lineages]],
    );
    return new Map(rows.map((row) => [row.lineage_id, Number(row.max_version)]));
  }

  /** Child rows of the given version ids, as cells, with a stored drill_id replaced by its drill's LINEAGE key. */
  async function readChildren(
    ctx: EngineContext,
    versionIds: readonly string[],
    columns: ReadonlyMap<string, ReadonlyMap<string, ColumnInfo>>,
    /** Filled with the drill VERSION each returned row names: the cells below carry only its lineage. */
    storedDrills: WeakMap<Cells, DrillShown>,
  ): Promise<Map<FileSpec, Map<string, Cells[]>>> {
    const out = new Map<FileSpec, Map<string, Cells[]>>();
    for (const child of config.children) {
      const byParent = new Map<string, Cells[]>();
      out.set(child.spec, byParent);
      if (versionIds.length === 0) continue;
      const parentColumn = ident(child.spec.parent?.column ?? '');
      const drill = drillColumnOf(child.spec);
      const drillColumn = drill ? ident(drill.name) : undefined;
      const { rows } = await ctx.client.query<Record<string, CellInput>>(
        drillColumn
          ? `select c.*, d.lineage_id as content_import_drill_lineage, d.name as content_import_drill_name, d.version as content_import_drill_version
               from pilot.${ident(child.table)} c
               left join pilot.drill_library d on d.organization_id = c.organization_id and d.drill_id = c.${drillColumn}
              where c.organization_id = $1 and c.${parentColumn} = any($2::text[])`
          : `select c.* from pilot.${ident(child.table)} c where c.organization_id = $1 and c.${parentColumn} = any($2::text[])`,
        [ctx.organizationId, [...versionIds]],
      );
      for (const row of rows) {
        const cells: Cells = {};
        const info = columns.get(child.table);
        for (const column of child.spec.columns) cells[column.name] = column.role === 'placeholder' ? '' : cellText(row[column.name], column, info?.get(column.name));
        if (drillColumn && row.content_import_drill_lineage) cells[drillColumn] = String(row.content_import_drill_lineage);
        if (row.content_import_drill_lineage) {
          storedDrills.set(cells, { name: String(row.content_import_drill_name), version: Number(row.content_import_drill_version) });
        }
        const parent = String(row[parentColumn]);
        byParent.set(parent, [...(byParent.get(parent) ?? []), cells]);
      }
    }
    return out;
  }

  function rootCells(row: Readonly<Record<string, CellInput>>, columns: ReadonlyMap<string, ReadonlyMap<string, ColumnInfo>>): Cells {
    const info = columns.get(config.table);
    const cells: Cells = {};
    for (const column of rootSpec.columns) cells[column.name] = column.role === 'placeholder' ? '' : cellText(row[column.name], column, info?.get(column.name));
    return cells;
  }

  function unitHash(root: Cells, children: Map<FileSpec, Cells[]>): string {
    return unitContentHash(hashDataset, {
      root,
      children: Object.fromEntries(config.children.map((child) => [child.spec.file, linksByKey(child, children.get(child.spec) ?? [])])),
    });
  }

  /** A child's sibling links (ChildTable.siblingLink) read as their sibling's key: ids differ per version, keys do not. */
  function linksByKey(child: ChildTable, rows: Cells[]): Cells[] {
    const link = child.siblingLink;
    if (!link) return rows;
    const keyOf = new Map(rows.filter((cells) => cells[child.idColumn]).map((cells) => [cells[child.idColumn], link.key(cells)]));
    return rows.map((cells) => {
      const value = link.read(cells);
      const key = value === undefined ? undefined : keyOf.get(value);
      return key === undefined ? cells : link.write(cells, `key:${key}`);
    });
  }

  /** A child's sibling links moved to the ids its rows are written under (`ids`, index for index with `rows`). */
  function linksToIds(child: ChildTable, rows: Cells[], ids: readonly string[]): Cells[] {
    const link = child.siblingLink;
    if (!link) return rows;
    const idOf = new Map(rows.flatMap((cells, index) => (cells[child.idColumn] ? [[cells[child.idColumn], ids[index]] as const] : [])));
    return rows.map((cells) => {
      const value = link.read(cells);
      const id = value === undefined ? undefined : idOf.get(value);
      return id === undefined || id === value ? cells : link.write(cells, id);
    });
  }

  /**
   * A step stores a drill VERSION, but is compared (and hashed) by the drill's
   * lineage. Apply writes the lineage's current head, so a new version can move
   * a step to a newer drill though no cell of it changed. The preview therefore
   * reads each step with the drill's name and version on both sides.
   */
  function itemChanges(
    noun: string,
    before: { root: Cells; children: ReadonlyMap<FileSpec, Cells[]> },
    after: { root: Cells; children: ReadonlyMap<FileSpec, Cells[]> },
    storedDrills: WeakMap<Cells, DrillShown>,
    writtenDrill: (lineage: string) => DrillShown | undefined,
  ): UnitChanges {
    // A sibling link by the step it names.
    const shown = (_field: string, value: string) => value.replace(/"within_item_id":"key:/, `"within_item_id":"${noun} `);
    const rows = config.children.flatMap((child) => {
      const drill = drillColumnOf(child.spec);
      // The preview's own column: which version of its drill the step is on.
      const spec: FileSpec = drill
        ? { ...child.spec, columns: [...child.spec.columns, { name: 'drill_version', role: 'content', type: 'text', description: '' }] }
        : child.spec;
      const named = (stored: Cells[], drillOf: (cells: Cells, lineage: string) => DrillShown | undefined) =>
        linksByKey(child, stored).map((cells, index) => {
          const lineage = drill ? cells[drill.name] : undefined;
          const found = lineage ? drillOf(stored[index], lineage) : undefined;
          return drill && found ? { ...cells, [drill.name]: `${found.name} (${lineage})`, drill_version: String(found.version) } : cells;
        });
      return rowChanges(
        spec,
        named(before.children.get(child.spec) ?? [], (cells) => storedDrills.get(cells)),
        named(after.children.get(child.spec) ?? [], (_cells, lineage) => writtenDrill(lineage)),
        (cells) => `${noun} ${integerText(String(cells.ordinal))}`,
        shown,
      );
    });
    return { changes: fieldChanges(rootSpec, before.root, after.root), rows };
  }

  /** The ids a unit planned as new / new_version would be written under. Decided here so apply writes what the plan checked. */
  function assignWriteIds(item: VersionedItem): void {
    const { unit } = item;
    const isNew = unit.outcome === 'new';
    const id = isNew ? unit.key : versionId(config.idPrefix, unit.key, unit.toVersion as number);
    item.writeId = id;
    item.childIds = new Map(
      config.children.map((child) => [
        child.spec,
        // A new lineage keeps a child id its file gave; a new version always
        // re-mints, because an id in the file names a row of an OLDER version.
        (item.children?.get(child.spec) ?? []).map((cells) => (isNew && cells[child.idColumn] ? cells[child.idColumn] : child.mintId(id, cells))),
      ]),
    );
    // The content hash leaves child ids out (canonical.ts), so the plan hash
    // binds them here: the version id and each child id with the row it is
    // written for, sorted, so a reordered file is the same write and an id
    // changed or moved to another row after approval is not (27A-F2).
    unit.writeIdsSha256 = sha256Hex(JSON.stringify([
      id,
      config.children.map((child) => {
        const ids = item.childIds?.get(child.spec) ?? [];
        const rows = (item.children?.get(child.spec) ?? []).map((cells, index) => JSON.stringify([ids[index], canonicalRow(child.spec, cells)]));
        return [child.spec.file, rows.sort()];
      }),
    ]));
  }

  /**
   * Every child id this plan would insert must be free: not held by any row of
   * the organization (the primary key is (organization_id, <id>)), and not
   * planned twice. A clash rejects its unit with a duplicate_id at the child
   * row, so the plan shown is one the apply can write.
   */
  async function refuseTakenChildIds(
    ctx: EngineContext,
    items: readonly VersionedItem[],
    located: ReadonlyMap<Cells, { file: string; line: number }>,
    rootPath: string | undefined,
    findings: Finding[],
  ): Promise<void> {
    for (const child of config.children) {
      const childIdColumn = ident(child.idColumn);
      const parentColumn = ident(child.spec.parent?.column ?? '');
      const planned = new Map<string, { item: VersionedItem; cells: Cells }>();
      const clashes: { item: VersionedItem; cells: Cells; id: string; holder: string }[] = [];
      for (const item of items) {
        const rows = item.children?.get(child.spec) ?? [];
        (item.childIds?.get(child.spec) ?? []).forEach((id, index) => {
          const earlier = planned.get(id);
          if (earlier) clashes.push({ item, cells: rows[index], id, holder: `${earlier.item.unit.key} in this same plan` });
          else planned.set(id, { item, cells: rows[index] });
        });
      }
      if (planned.size > 0) {
        const { rows } = await ctx.client.query<{ id: string; parent: string }>(
          `select ${childIdColumn} as id, ${parentColumn} as parent from pilot.${ident(child.table)}
            where organization_id = $1 and ${childIdColumn} = any($2::text[])
            order by ${childIdColumn}`,
          [ctx.organizationId, [...planned.keys()]],
        );
        for (const row of rows) {
          const owner = planned.get(row.id) as { item: VersionedItem; cells: Cells };
          clashes.push({ ...owner, id: row.id, holder: `${parentColumn} ${row.parent} (pilot.${child.table})` });
        }
      }

      for (const { item, cells, id, holder } of clashes) {
        // A new lineage is written under its own key (assignWriteIds); only there does a file-given id survive.
        const fromFile = item.writeId === item.unit.key && cells[child.idColumn] === id;
        const message = fromFile
          ? `${child.idColumn} ${id} is already used by ${holder}, so ${item.unit.key} cannot be written with it. Leave ${child.idColumn} blank on this row and the tool mints one.`
          : `${child.idColumn} ${id}, minted for ${item.unit.key}, is already used by ${holder}; the database holds a row this plan did not expect.`;
        // A child row carried over from the stored version has no line; it is
        // located at the root row's file, or at the table it was read from.
        const at = located.get(cells);
        item.unit.outcome = 'reject';
        delete item.unit.fromVersion;
        delete item.unit.toVersion;
        item.unit.reasons = [...(item.unit.reasons ?? []), message];
        findings.push({
          code: 'duplicate_id',
          file: at?.file ?? rootPath ?? `database:pilot.${child.table}`,
          line: at?.line,
          column: child.idColumn,
          key: rowKey(child.spec, cells) || undefined,
          message,
        });
      }
    }
  }

  return {
    spec: config.dataset,

    async readBaseline(ctx): Promise<ParsedFile[]> {
      // The CURRENT version of every lineage, under its LINEAGE key: that is
      // what a package names, so it is what uniqueness and minted-id
      // collisions are judged against.
      const heads = await readHeads(ctx);
      const columns = await columnInfo(ctx);
      const rows: ParsedRow[] = [...heads.values()].map((head) => {
        const values = rootCells(head.row, columns);
        values[rootSpec.key[0]] = head.lineageId;
        const raw = { ...values };
        // A row that does not hold its name under the partial unique index
        // (a withdrawn template: pilot_workout_templates_one_active_name is
        // `where active`) must not make a new template's name look taken.
        // `raw` keeps the stored name, so a minted_id_exists message can still
        // say which item it is (validate.ts mintIds): a template id comes
        // from its name (ids.ts MINT.template), so a new: template named like
        // a withdrawn one mints the withdrawn one's id and is refused.
        if (config.holdsName && rootSpec.nameColumn && !config.holdsName(head.row)) values[rootSpec.nameColumn] = '';
        return { line: 0, raw, values };
      });
      return [{ path: `database:${table}`, spec: rootSpec, header: rootSpec.columns.map((column) => column.name), rows }];
    },

    async lockKeys(ctx, keys): Promise<void> {
      const existing = keys.filter((key) => key && !isNewId(key));
      if (existing.length === 0) return;
      await ctx.client.query(
        `select 1 from ${table}
          where organization_id = $1 and lineage_id = any($2::text[]) ${headFilter}
          order by ${idColumn}
          for update`,
        [ctx.organizationId, [...existing].sort()],
      );
    },

    async plan(ctx, input: {
      files: readonly ParsedFile[];
      validation: ValidationResult;
      all?: readonly ParsedFile[];
      held?: ReadonlyMap<DatasetName, ReadonlySet<string>>;
      written?: ReadonlyMap<DatasetName, ReadonlySet<string>>;
    }): Promise<DatasetPlan> {
      const { minted } = input.validation;
      const columns = await columnInfo(ctx);
      const rootFile = input.files.find((file) => file.spec === rootSpec);
      const childFiles = config.children
        .map((child) => input.files.find((file) => file.spec === child.spec))
        .filter((file): file is ParsedFile => file !== undefined);
      if (!rootFile && childFiles.length === 0) {
        return { dataset: config.dataset.name, units: [], findings: [], state: { items: [], columns } satisfies VersionedState };
      }

      // Blocking findings, located. A header problem or an unreadable file
      // makes every row of that file suspect, so it rejects every unit.
      const present = new Set([rootFile, ...childFiles].filter(Boolean).map((file) => (file as ParsedFile).path));
      const fileFindings = input.validation.blocking.filter((finding) => present.has(finding.file));
      const wholeFile = fileFindings.filter((finding) => finding.line === undefined || finding.line <= 1).map((finding) => finding.message);
      const byLine = new Map<string, string[]>();
      for (const finding of fileFindings) {
        if (finding.line === undefined || finding.line <= 1) continue;
        const at = `${finding.file}\u0000${finding.line}`;
        byLine.set(at, [...(byLine.get(at) ?? []), finding.message]);
      }
      const rowReasons = (file: ParsedFile, row: ParsedRow) => byLine.get(`${file.path}\u0000${row.line}`) ?? [];

      // The package, resolved: keys in file order, then parents named only by child rows.
      const keys: string[] = [];
      const packageKeys = new Map<string, { raw: string; file: string }>();
      const packageRoots = new Map<string, { cells: Cells; reasons: string[] }>();
      const addKey = (key: string, raw: string, file: string) => {
        if (!packageKeys.has(key)) {
          keys.push(key);
          packageKeys.set(key, { raw, file });
        }
      };
      for (const row of rootFile?.rows ?? []) {
        const cells = resolvedCells(rootSpec, row.values, minted, columns.get(config.table));
        const key = cells[rootSpec.key[0]];
        addKey(key, row.values[rootSpec.key[0]], (rootFile as ParsedFile).path);
        packageRoots.set(key, { cells, reasons: rowReasons(rootFile as ParsedFile, row) });
      }
      const packageChildren = new Map<FileSpec, Map<string, Cells[]>>();
      const childReasons = new Map<string, string[]>();
      const childRowAt = new Map<Cells, { file: string; line: number }>();
      for (const file of childFiles) {
        const byParent = new Map<string, Cells[]>();
        packageChildren.set(file.spec, byParent);
        const parentColumn = file.spec.parent?.column ?? '';
        const table = columns.get(childByFile.get(file.spec)?.table ?? '');
        for (const row of file.rows) {
          const cells = resolvedCells(file.spec, row.values, minted, table);
          childRowAt.set(cells, { file: file.path, line: row.line });
          const parent = cells[parentColumn];
          addKey(parent, row.values[parentColumn], file.path);
          byParent.set(parent, [...(byParent.get(parent) ?? []), cells]);
          childReasons.set(parent, [...(childReasons.get(parent) ?? []), ...rowReasons(file, row)]);
        }
      }

      const heads = await readHeads(ctx);
      await overlayStoredLabels(ctx, config.dataset.name, [...heads.values()].map((head) => ({ lineage: head.lineageId, version: head.version, row: head.row })));
      const named = await versionsNamed(ctx, keys.filter((key) => !heads.has(key)));
      const versions = await maxVersions(ctx, keys.filter((key) => heads.has(key)));
      const storedDrills = new WeakMap<Cells, DrillShown>();
      const storedChildren = await readChildren(
        ctx,
        keys.map((key) => heads.get(key)?.id).filter((id): id is string => id !== undefined),
        columns,
        storedDrills,
      );

      // The current versions this package names that a coach edited in the app.
      const edited = await inAppEditedHeads(
        ctx.client,
        ctx.organizationId,
        config.inAppEditAuditEntity,
        keys.flatMap((key) => {
          const head = heads.get(key);
          return head ? [{ lineage: head.lineageId, id: head.id, fieldLabels: head.row.field_labels }] : [];
        }),
      );
      // A step's drill is written as the lineage's head at apply. A HELD drill
      // keeps the coach's version, which the validator did not judge the step
      // against (it read the package's drill row), so it is judged here.
      const heldDrills = input.held?.get('drill-library') ?? new Set<string>();
      const hasDrillSteps = config.children.some((child) => drillColumnOf(child.spec));
      const drillHeads: Map<string, DrillHead> = heldDrills.size > 0 || hasDrillSteps ? await drillLineageHeads(ctx.client, ctx.organizationId) : new Map();
      // A step drill this import writes is resolved at apply (its new head);
      // every other one is pinned to the version read now, and the pin is in
      // the plan hash: a drill revised between check and apply is a changed
      // plan (27A-F3).
      const writtenDrills = input.written?.get('drill-library') ?? new Set<string>();
      const drillPinsOf = (children: ReadonlyMap<FileSpec, Cells[]>): string[] => {
        const pins = new Set<string>();
        for (const child of config.children) {
          const drill = drillColumnOf(child.spec);
          if (!drill) continue;
          for (const cells of children.get(child.spec) ?? []) {
            const lineage = cells[drill.name];
            if (!lineage || writtenDrills.has(lineage)) continue;
            const head = drillHeads.get(lineage);
            // No current version: apply refuses it as before (headDrill).
            if (head) pins.add(`${lineage}=${head.drillId}`);
          }
        }
        return [...pins].sort();
      };
      const ladder: readonly string[] = VOCABULARIES.contact_level.values;
      const misfitWithHeldDrill = (children: ReadonlyMap<FileSpec, Cells[]>): string | undefined => {
        for (const child of config.children) {
          const drill = drillColumnOf(child.spec);
          if (!drill) continue;
          const carriesContact = child.spec.columns.some((column) => column.name === 'contact_level');
          for (const [index, cells] of (children.get(child.spec) ?? []).entries()) {
            const lineage = cells[drill.name];
            if (!lineage || !heldDrills.has(lineage)) continue;
            const at = `${child.spec.file} row ${cells.ordinal || cells.block_order || index + 1}`;
            const head = drillHeads.get(lineage);
            const kept = `drill ${lineage} is held (its in-app-edited version is kept)`;
            if (!head) return `${at} links ${kept}, and that version could not be read`;
            if (!head.active) return `${at} links ${kept}, and that version is withdrawn, so the step cannot link it`;
            const step = cells.contact_level || 'none';
            if (carriesContact && ladder.includes(step) && ladder.includes(head.contactLevel)
              && ladder.indexOf(step) > ladder.indexOf(head.contactLevel)) {
              return `${at} links ${kept}, whose contact_level is ${head.contactLevel}, below the step's ${step}`;
            }
          }
        }
        return undefined;
      };
      // A step carried from the stored version (its child file has no row for
      // this item) is written again in the new version, so it gets the check a
      // submitted step gets (validate.ts withdrawn_drill): it may not link a
      // withdrawn drill (IMPORT-1 27B-F3). A held drill is judged above.
      const carriedWithdrawn = (children: ReadonlyMap<FileSpec, Cells[]>, fromPackage: ReadonlySet<FileSpec>) => {
        for (const child of config.children) {
          const drill = drillColumnOf(child.spec);
          if (!drill || fromPackage.has(child.spec)) continue;
          for (const [index, cells] of (children.get(child.spec) ?? []).entries()) {
            const lineage = cells[drill.name];
            const head = lineage ? drillHeads.get(lineage) : undefined;
            if (!lineage || heldDrills.has(lineage) || !head || head.active) continue;
            return { child, drill, lineage, step: cells.ordinal || cells.block_order || String(index + 1) };
          }
        }
        return undefined;
      };

      const findings: Finding[] = [];
      const items: VersionedItem[] = [];
      for (const key of keys) {
        const from = packageKeys.get(key) as { raw: string; file: string };
        const unit: UnitPlan = { dataset: config.dataset.name, key, outcome: 'reject' };
        if (from.raw !== key) unit.packageKey = from.raw;
        const head = heads.get(key);
        const packageRoot = packageRoots.get(key);
        const reasons = [...wholeFile, ...(packageRoot?.reasons ?? []), ...(childReasons.get(key) ?? [])];

        const version = named.get(key);
        if (version) {
          const message = `${key} is version ${version.version} of ${version.lineageId}. A package names the lineage: write ${version.lineageId}, and the tool decides the version.`;
          reasons.push(message);
          findings.push({ code: 'bad_id', file: from.file, column: rootSpec.key[0], key, message });
        }

        // A label column the root file leaves out keeps the stored value (contentLabels.ts).
        let root = packageRoot
          ? withStoredLabels((rootFile as ParsedFile).header, packageRoot.cells, head?.row)
          : head ? rootCells(head.row, columns) : undefined;
        if (!root && reasons.length === 0) {
          // The validator reports a child row whose parent is nowhere as an
          // orphan; this is the backstop if it ever does not.
          reasons.push(`${key} has child rows but is neither in this package nor in the database`);
        }
        let children = new Map<FileSpec, Cells[]>();
        const childrenFromPackage = new Set<FileSpec>();
        for (const child of config.children) {
          const fromPackage = packageChildren.get(child.spec)?.get(key);
          if (fromPackage) childrenFromPackage.add(child.spec);
          children.set(child.spec, fromPackage ?? (head ? storedChildren.get(child.spec)?.get(head.id) ?? [] : []));
        }

        if (root) unit.fileSha256 = unitHash(root, children);
        if (head) {
          const storedRoot = rootCells(head.row, columns);
          const stored = new Map(config.children.map((child) => [child.spec, storedChildren.get(child.spec)?.get(head.id) ?? []]));
          unit.databaseSha256 = unitHash(storedRoot, stored);
        }

        if (reasons.length > 0) {
          unit.reasons = reasons;
        } else if (!head) {
          unit.outcome = 'new';
          unit.toVersion = 1;
        } else if (unit.fileSha256 === unit.databaseSha256) {
          unit.outcome = 'unchanged';
        } else if (edited.has(key)) {
          unit.outcome = 'held';
          unit.heldBy = 'in_app_edit';
          unit.reasons = [heldReason(head.version, edited.get(key) as InAppEditedHead)];
        } else {
          unit.outcome = 'new_version';
          unit.fromVersion = head.version;
          unit.toVersion = (versions.get(key) ?? head.version) + 1;
        }
        if (unit.outcome === 'new' || unit.outcome === 'new_version') {
          const misfit = misfitWithHeldDrill(children);
          if (misfit) {
            unit.outcome = 'held';
            unit.heldBy = 'held_dependency';
            unit.reasons = [`${head ? 'kept' : 'not loaded'}: ${misfit}`];
            delete unit.fromVersion;
            delete unit.toVersion;
          }
        }
        if (unit.outcome === 'new' || unit.outcome === 'new_version') {
          const carried = carriedWithdrawn(children, childrenFromPackage);
          if (carried) {
            const message = `${carried.child.spec.file} row ${carried.step} of ${key}, kept from the stored version because the package sends no ${carried.child.spec.file} rows for it, `
              + `links drill '${carried.lineage}', which is withdrawn (its current version is inactive), so the new version cannot link it. `
              + `Send this item's ${carried.child.spec.file} rows with a current drill from the gym's library in its place, or restore the drill first.`;
            unit.outcome = 'reject';
            unit.reasons = [message];
            delete unit.fromVersion;
            delete unit.toVersion;
            // No column: the step is not in the package, and neither file this can name holds its drill column.
            findings.push({ code: 'withdrawn_drill', file: from.file, key, message });
          }
        }
        if ((unit.outcome === 'new' || unit.outcome === 'new_version') && root && config.deriveWritten) {
          // Decided on the package as given (so an unchanged item stays
          // unchanged); then what it writes is derived, and the hash re-taken on
          // that, so the plan hash binds what is written.
          const derived = config.deriveWritten({
            root,
            children,
            rootFromPackage: packageRoot !== undefined,
            childrenFromPackage,
            storedChildren: head ? new Map(config.children.map((child) => [child.spec, storedChildren.get(child.spec)?.get(head.id) ?? []])) : undefined,
          });
          root = derived.root;
          children = derived.children;
          unit.fileSha256 = unitHash(root, children);
        }
        const item: VersionedItem = { unit, root, children, head };
        if (unit.outcome === 'new' || unit.outcome === 'new_version') {
          assignWriteIds(item);
          const pins = drillPinsOf(children);
          if (pins.length > 0) unit.drillPins = pins;
        }
        items.push(item);
      }
      await refuseTakenChildIds(ctx, items, childRowAt, rootFile?.path, findings);
      if (config.showChanges) {
        // A drill this import writes is the next version, under the name its file row gives it.
        const newNames = new Map((input.all ?? [])
          .filter((file) => file.spec.file === 'seed_drill_library.csv')
          .flatMap((file) => file.rows)
          .map((row) => [minted.get('drill')?.get(row.values.drill_id) ?? row.values.drill_id, row.values.name]));
        const writtenDrill = (lineage: string): DrillShown | undefined => {
          const head = drillHeads.get(lineage);
          if (!writtenDrills.has(lineage)) return head;
          const name = newNames.get(lineage) || head?.name;
          return name ? { name, version: (head?.version ?? 0) + 1 } : undefined;
        };
        for (const item of items) {
          const { unit, head, root, children } = item;
          if (unit.outcome !== 'new_version' || !head || !root || !children) continue;
          const stored = new Map(config.children.map((child) => [child.spec, storedChildren.get(child.spec)?.get(head.id) ?? []]));
          unit.detail = itemChanges(config.showChanges.noun, { root: rootCells(head.row, columns), children: stored }, { root, children }, storedDrills, writtenDrill);
        }
      }

      // A lineage the database holds that the ROOT file does not name. A
      // package of child rows only is not a statement about which templates
      // exist, so it lists nothing as absent.
      if (rootFile) {
        for (const lineage of heads.keys()) {
          if (packageKeys.has(lineage)) continue;
          items.push({ unit: { dataset: config.dataset.name, key: lineage, outcome: 'absent' } });
        }
      }

      const state: VersionedState = { items, columns };
      return { dataset: config.dataset.name, units: items.map((item) => item.unit), findings, state };
    },

    async apply(ctx, plan, write): Promise<DatasetWriteResult> {
      const state = plan.state as VersionedState;
      const result: DatasetWriteResult = { inserted: [], updated: [], ledgerRows: 0 };
      const writes = state.items.filter((item) => item.unit.outcome === 'new' || item.unit.outcome === 'new_version');
      if (writes.length === 0) return result;
      const info = (tableName: string, column: ColumnSpec) => state.columns.get(tableName)?.get(column.name) as ColumnInfo;

      // Resolved NOW, not at plan: a drill revised or added earlier in this
      // same import is already written, and its new head is what a template
      // or script version written today should run.
      // A drill this import does not write was pinned at plan (27A-F3): it is
      // written as the pinned version, and only if that is still the head.
      const drillHeads = await drillLineageHeads(ctx.client, ctx.organizationId);
      const headDrill = (lineage: string, where: string, pins: ReadonlyMap<string, string>) => {
        const head = drillHeads.get(lineage);
        if (!head) throw new Error(`content-import: ${where} names drill ${lineage}, which has no current version in ${ctx.organizationId}`);
        const pinned = pins.get(lineage);
        if (pinned !== undefined && pinned !== head.drillId) {
          throw new ContentImportRefusal(
            'STALE_PLAN',
            `drill ${lineage}, which ${where} links, was revised after the plan was made; nothing was written. Plan again and review the new plan.`,
          );
        }
        return head.drillId;
      };

      // 1. Every old head out of "current" FIRST, then every insert. The
      //    indexes refuse the other order (one head per lineage; one active
      //    name), and doing all of them first also lets two templates in one
      //    package swap names.
      if (config.supersede) {
        for (const item of writes) {
          if (item.unit.outcome === 'new_version') {
            if (!item.head) throw new Error(`content-import: ${config.dataset.name} ${item.unit.key} was planned as a revision without its current version`);
            await config.supersede(ctx, item.head);
          }
        }
      }

      // 2. Insert v1 of each new lineage and v(n+1) of each revised one, with their children.
      for (const item of writes) {
        const { unit, root, children, head } = item;
        if (!root || !children || unit.toVersion === undefined) {
          throw new Error(`content-import: ${config.dataset.name} ${unit.key} was planned without its content`);
        }
        const isNew = unit.outcome === 'new';
        const id = item.writeId;
        const childIds = item.childIds;
        // 'lineage=drill_id': split at the first '=' only.
        const pins = new Map((unit.drillPins ?? []).map((pin) => [pin.slice(0, pin.indexOf('=')), pin.slice(pin.indexOf('=') + 1)] as const));
        if (!id || !childIds) throw new Error(`content-import: ${config.dataset.name} ${unit.key} was planned without the ids it writes`);

        const values = new Map<string, unknown>([
          ['organization_id', ctx.organizationId],
          [idColumn, id],
          ['lineage_id', unit.key],
          ['version', unit.toVersion],
          ['created_by_account_id', ctx.actor.accountId],
        ]);
        for (const column of rootSpec.columns.filter(isTableContent)) {
          values.set(ident(column.name), databaseValue(column, root[column.name] ?? '', info(config.table, column)));
        }
        const overrides = config.rootOverrides({ outcome: isNew ? 'new' : 'new_version', head, actorRole: ctx.actor.role });
        for (const [name, value] of Object.entries(overrides)) values.set(ident(name), value);
        const names = [...values.keys()];
        await ctx.client.query(
          `insert into ${table} (${names.join(', ')}) values (${names.map((_, i) => `$${i + 1}`).join(', ')})`,
          [...values.values()],
        );

        for (const child of config.children) {
          const parentColumn = ident(child.spec.parent?.column ?? '');
          const drill = drillColumnOf(child.spec);
          const ids = childIds.get(child.spec) ?? [];
          for (const [index, cells] of linksToIds(child, children.get(child.spec) ?? [], ids).entries()) {
            // The id the plan checked was free (assignWriteIds, refuseTakenChildIds).
            const childId = ids[index];
            const row = new Map<string, unknown>([
              ['organization_id', ctx.organizationId],
              [ident(child.idColumn), childId],
              [parentColumn, id],
            ]);
            for (const column of child.spec.columns.filter(isContentColumn)) {
              const cell = cells[column.name] ?? '';
              const value = column === drill && cell ? headDrill(cell, `${config.dataset.name} ${unit.key}`, pins) : cell;
              row.set(ident(column.name), databaseValue(column, value, info(child.table, column)));
            }
            const childNames = [...row.keys()];
            await ctx.client.query(
              `insert into pilot.${ident(child.table)} (${childNames.join(', ')}) values (${childNames.map((_, i) => `$${i + 1}`).join(', ')})`,
              [...row.values()],
            );
          }
        }

        if (isNew) result.inserted.push(unit.key);
        else result.updated.push(`${id} (v${unit.toVersion} of ${unit.key})`);
      }
      await writeItemLabels(
        ctx,
        config.dataset.name,
        write.importId,
        writes.map((item) => ({ lineage: item.unit.key, version: item.unit.toVersion as number, cells: item.root ?? {} })),
        result,
      );
      return result;
    },
  };
}
