import { BLOCK_RENDERED_FORMATS } from '@/src/lib/sessionScriptWords';

import { renderingFromBlocks, statedLength } from '../../sessionScriptRendering';
import { MINT } from '../ids';
import { datasetSpec } from '../specs';
import type { FileSpec } from '../types';
import { integerText, isIntegerText, parseBoolean } from '../values';
import type { DatasetEngine } from './index';
import { childFile, versionedDatasetEngine } from './templateScriptVersions';

// SESSION SCRIPTS (IMP-08): pilot.session_scripts + session_script_blocks +
// session_script_renderings (session_scripts migration :27-124), versioned
// under R2 by the shared engine in templateScriptVersions.ts.
//
// A REVISION IS version + 1 UNDER NEW IDS: a new script_id, and every block
// and rendering re-minted under it. Nothing is updated. The table has no
// superseded_at; a higher version in the lineage IS what supersedes
// (lineage.ts, sessionScriptLineageHeads), so there is no supersede step.
//
// RUNS KEEP THE VERSION THEY PINNED. A run stores script_id and
// script_version (session_scripts migration :133-151; sessionScriptRuns.ts
// startSessionScriptRun pins the version it started on), and its
// current_block_id names a block of that version. Because a revision never
// touches the old version's rows, a run started on v1 still reads v1's blocks.
//
// authoring_state IS LIFECYCLE, NOT CONTENT (draft / coach_reviewed / in_use /
// retired). The critique's point: counted as content, a file saying 'retired'
// would make a NEW VERSION instead of retiring anything. So:
//   - it is left out of the content hash: a difference in authoring_state
//     alone never makes a new version, and writes nothing;
//   - a package can never say 'retired' (a blocking row rule in
//     specs/sessionScripts.ts, so `content:validate` reports it before a PR);
//   - what a package writes for it -- on a new script, or on the new version
//     a content change makes -- is the file's value (blank = draft), because
//     handing files over counts as Jason's approval of their content; except
//     that a script already retired stays retired, since a package can
//     neither retire a script nor bring one back.
//
// A SCRIPT A COACH EDITED OR MADE IN THE APP IS HELD (lane GD, GD-4; the rule
// lane IG made for drills and templates, inAppEdits.ts). The app's script
// edit and its making-from-a-template write no in-app label; the audit row
// each writes on the current version's id (entity_type 'session_script') is
// the record, read by inAppEdits.ts (b).

// WHAT FOLLOWS FROM THE BLOCKS (IMPORT-1, 27B-F1, 27B-F2). A package may
// send a script's blocks and leave its renderings, or its root row, to the
// stored version. The in-app edit re-renders the coach renderings made from the
// blocks and keeps the stated length no shorter than the blocks
// (sessionScriptAuthoring.ts rerenderFromBlocks, statedLength); a version an
// import writes follows the same two rules, with the same code
// (sessionScriptRendering.ts):
//   - renderings carried from the stored version: each one made from the
//     blocks (generated_from_blocks, a block-rendered format) gets its body
//     re-rendered from the blocks this version writes, under its name; a
//     hand-written one, or one of another format, is kept as stored. A package
//     that sends renderings for the script is written as sent.
//   - a root row carried from the stored version, when the package sends
//     blocks whose minutes differ from the stored ones (the in-app edit's
//     "minutes changed", sessionScriptAuthoring.ts): total_minutes =
//     statedLength(stored, last block's end). A root row in the package is
//     written as the file says.
// Only for a version that will be written (templateScriptVersions.ts
// deriveWritten): an unchanged script stays unchanged.

const LIFECYCLE_COLUMNS = ['authoring_state'] as const;

const dataset = datasetSpec('session-scripts');
const BLOCKS = childFile(dataset, 'seed_session_script_blocks.csv');
const RENDERINGS = childFile(dataset, 'seed_session_script_renderings.csv');
const RENDERED_FORMATS: ReadonlySet<string> = new Set(BLOCK_RENDERED_FORMATS);

type Cells = Record<string, string>;

const minute = (text: string | undefined): number => Number(integerText(text ?? '0'));

function deriveFromBlocks(unit: {
  root: Readonly<Cells>;
  children: ReadonlyMap<FileSpec, readonly Readonly<Cells>[]>;
  rootFromPackage: boolean;
  childrenFromPackage: ReadonlySet<FileSpec>;
  storedChildren?: ReadonlyMap<FileSpec, readonly Readonly<Cells>[]>;
}): { root: Cells; children: Map<FileSpec, Cells[]> } {
  // Rows are kept as the same objects (the engine locates a package row's
  // finding by it); only a rendering whose body changes is a new object.
  const root: Cells = { ...unit.root };
  const children = new Map<FileSpec, Cells[]>([...unit.children].map(([spec, rows]) => [spec, [...rows] as Cells[]]));
  const blocks = [...(children.get(BLOCKS) ?? [])].sort((a, b) => minute(a.block_order) - minute(b.block_order));

  const minutes = (rows: readonly Readonly<Cells>[]) =>
    rows.map((block) => `${minute(block.block_order)}:${minute(block.start_offset_min)}-${minute(block.end_offset_min)}`).sort().join('|');
  const minutesMoved = minutes(blocks) !== minutes(unit.storedChildren?.get(BLOCKS) ?? []);
  if (!unit.rootFromPackage && unit.childrenFromPackage.has(BLOCKS) && blocks.length > 0 && minutesMoved) {
    const lastEnd = blocks.reduce((last, block) => Math.max(last, minute(block.end_offset_min)), 0);
    const stated = root.total_minutes ? minute(root.total_minutes) : null;
    const length = statedLength(stated, lastEnd);
    root.total_minutes = length === null ? '' : String(length);
  }

  if (!unit.childrenFromPackage.has(RENDERINGS)) {
    const body = renderingFromBlocks(root.name ?? '', blocks.map((block) => ({
      start_offset_min: minute(block.start_offset_min),
      end_offset_min: minute(block.end_offset_min),
      block_label: block.block_label ?? '',
      what_to_say: block.what_to_say || null,
      what_to_explain: block.what_to_explain || null,
      what_to_watch: block.what_to_watch || null,
      what_to_fix: block.what_to_fix || null,
    })));
    children.set(RENDERINGS, (children.get(RENDERINGS) ?? []).map((rendering) =>
      (parseBoolean(rendering.generated_from_blocks || 'false') === true && RENDERED_FORMATS.has(rendering.format) ? { ...rendering, body } : rendering)));
  }
  return { root, children };
}

export const sessionScriptsEngine: DatasetEngine = versionedDatasetEngine({
  dataset,
  table: 'session_scripts',
  idColumn: 'script_id',
  idPrefix: 'scr',
  head: 'highest_version',
  lifecycleColumns: LIFECYCLE_COLUMNS,
  inAppEditAuditEntity: 'session_script',
  children: [
    {
      spec: BLOCKS,
      table: 'session_script_blocks',
      idColumn: 'block_id',
      mintId: (scriptId, row) => MINT.block(scriptId, isIntegerText(row.block_order) ? integerText(row.block_order) : row.block_order),
    },
    {
      spec: RENDERINGS,
      table: 'session_script_renderings',
      idColumn: 'rendering_id',
      mintId: (scriptId, row) => MINT.rendering(scriptId, row.format),
    },
  ],
  deriveWritten: deriveFromBlocks,
  rootOverrides: ({ outcome, head }) =>
    outcome === 'new_version' && head?.row.authoring_state === 'retired' ? { authoring_state: 'retired' } : {},
});
