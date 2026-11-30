#!/usr/bin/env node
// DOC-154 SHEETS 3 AND 4: THE 5-DAYS AND 6-DAYS FIGHT-WEEK WEIGH-IN CHECKLISTS (lane PL2).
//
//   node scripts/doc154-weigh-in-sheets-load.mjs [--check] [--seed <seed-data folder>]
//
// OD-2026-11-29-002: PL2 J1 A (the two sheets load verbatim as sheets 3 and 4 of the DOC-154
// library track; OD-2026-11-16-002 ruling 2 makes the 6-days sheet DOC-154), O1 A (a new version
// of the DOC-154 track), O3 A (a repo-side load; lane YR's frozen exporter is not changed).
//
// A REPO-SIDE LOAD, KEPT APART FROM THE FROZEN EXPORTER. It reads the two sheets' text from the
// source-text file committed for this lane (SOURCE_FILE; App Overwatch checked it word for word
// against the 5-days SharePoint PDF and the 6-days Library Intake PDF) and stops unless that file's
// sha256 is SOURCE_SHA256. It adds the two sheets to the committed DOC-154 row of
// seed_training_tracks.csv and changes nothing else in the file.
//
// A NEW VERSION, NOT A NEW ROW. A package row's version is decided by the content-import tool: a
// changed track becomes the next version at load and the old version is kept as it was
// (CONTENT_PACKAGE_CONTRACT.md, training tracks). So the row keeps its id and version 1 here, and
// a gym that holds lane YR's row gets version 2 when App Overwatch loads it. Lane HW edited a lane
// YR track row the same way (#1980). Lane YR's exporter refuses to overwrite a row edited in the
// repo, so a rerun of it names this row and writes nothing unless --allow-overwrite.
//
// LANE YR'S ROW STAYS UNDER IT. Taking this lane's additions back out of the committed row must
// give lane YR's row byte for byte (V1_ROW_SHA256); otherwise the load stops. Sheets 1 and 2 and
// the two USA Boxing lines beside them are not touched.
//
// COPY, NEVER REWORD. Each line of a sheet is one block, in order: the title is the group's
// heading (as on sheets 1 and 2); a line starting with the checkbox mark "[ ] " is a checkbox
// block and a line starting "• " a bullet block (the mark is the block's type, as across the
// library); a header line with blanks ("____") is a text block, kept as printed, blanks blank; an
// all-capitals line is a subheading. Any other line stops the load. Nothing is drafted.
//
// --check writes nothing: it exits 1 if the committed file is not what this load writes.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ExportError, readCsv, sortedJson, writeCsv } from './backbone-export-ft1-track.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '../../..');
export const SOURCE_FILE = 'docs/research/claude-science/2026-11-30-pl2-doc154-sheets-3-4-source-text.md';
export const SOURCE_SHA256 = 'a2288610872fa75e9aed5c170bfd657139e5a16937d88b1e1cdee12a02dc47e3';
export const TRACKS_FILE = 'training-tracks/seed_training_tracks.csv';
export const DOC154_TRACK_ID = 'trk_98f1b755dce913';
/** sha256 of lane YR's DOC-154 row as committed (main 9a16d32, line 31), written as one CSV line with its newline. */
export const V1_ROW_SHA256 = '295aabb7f57ef45127e4b99fe9f90a359b78812a4385f64942bbe9c0fc274ca0';
const RULING = 'OD-2026-11-29-002';

/** The two sheets, as the source-text file names them, and where each source file is. */
export const SHEETS = [
  {
    order: 3,
    section: 'DOC-154 sheet 3',
    heading: '## Sheet 3: 5 DAYS OUT FROM WEIGH-IN',
    source: 'DOC-154 (5_Days_Out_Weigh_In_Checklist.pdf, SharePoint PPBFOperationsHub/Shared Documents/COACH__Standards)',
    source_read: 'One Microsoft 365 read by App Overwatch on Jason\'s approval, 2026-11-30 (OD-2026-11-29-002 PL2 J2; OD-2026-11-16-002); file last modified 2026-02-02T18:08:26Z',
    counts: { text: 2, subheading: 4, checkbox: 14, bullet: 3 },
  },
  {
    order: 4,
    section: 'DOC-154 sheet 4',
    heading: '## Sheet 4: 6 DAYS OUT FROM WEIGH-IN',
    source: 'DOC-154 (6_Days_Out_Weigh_In_Checklist_USA_Boxing.pdf, Library Intake/R01 - Boxing and Athlete Development)',
    source_read: 'pdftotext -layout from the PDF, sha256[:16] 0a644d4388988c95; the title\'s two PDF lines joined',
    counts: { text: 2, subheading: 4, checkbox: 15, bullet: 3 },
  },
];
export const SECTIONS = SHEETS.map((sheet) => sheet.section);
const STORAGE = 'verbatim text on the record (Jason 2026-11-09 (D-OQ195); OD-2026-11-29-002 PL2 J1 A)';
const SOURCE_TEXT = `${SOURCE_FILE} (sha256[:16] ${SOURCE_SHA256.slice(0, 16)})`;
/** Added to field_labels.groups.sources; the status stays OBSERVED. */
export const GROUP_LABEL_SOURCES = [
  ...SHEETS.map((sheet) => sheet.source),
  'Jason 2026-11-16 (OD-2026-11-16-002)',
  `${RULING} (PL2 J1 A, O1 A, O3 A)`,
  SOURCE_TEXT,
];

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const CHECKBOX = '[ ] ';
const BULLET = '• ';

/** The fenced text of one sheet's section of the source-text file, one entry per line. */
export function sheetLines(sourceText, heading) {
  const start = sourceText.indexOf(`\n${heading}\n`);
  if (start < 0) throw new ExportError(`${SOURCE_FILE} has no section "${heading}"`);
  const fence = sourceText.indexOf('```text\n', start);
  const end = sourceText.indexOf('\n```', fence + 8);
  if (fence < 0 || end < 0) throw new ExportError(`${SOURCE_FILE} section "${heading}" has no text block`);
  return sourceText.slice(fence + 8, end).split('\n');
}

/** One source line as a block, or a stop. */
export function blockOf(line, where) {
  if (line !== line.trim() || line === '') throw new ExportError(`${where}: a blank line or one with outer spaces: ${JSON.stringify(line)}`);
  if (line.startsWith(CHECKBOX)) return { text: line.slice(CHECKBOX.length), type: 'checkbox' };
  if (line.startsWith(BULLET)) return { text: line.slice(BULLET.length), type: 'bullet' };
  if (/_{3,}/.test(line)) return { text: line, type: 'text' };
  if (line === line.toUpperCase() && /[A-Z]/.test(line)) return { text: line, type: 'subheading' };
  throw new ExportError(`${where}: a line this load does not know how to keep: ${JSON.stringify(line)}`);
}

/** A block back as its source line: the inverse of blockOf. */
export function sourceLineOf(block) {
  return block.type === 'checkbox' ? `${CHECKBOX}${block.text}` : block.type === 'bullet' ? `${BULLET}${block.text}` : block.text;
}

/** Sheets 3 and 4 as DOC-154 groups, read from the source-text file (`expectedSha` is for tests only). */
export function buildGroups(sourceText, expectedSha = SOURCE_SHA256) {
  if (sha256(sourceText) !== expectedSha) {
    throw new ExportError(`${SOURCE_FILE} has changed: sha256 ${sha256(sourceText)}, expected ${expectedSha}. Nothing is written.`);
  }
  return SHEETS.map((sheet) => {
    const [title, ...rest] = sheetLines(sourceText, sheet.heading);
    const blocks = rest.map((line, index) => blockOf(line, `${sheet.section} line ${index + 2}`));
    const counts = Object.fromEntries(Object.keys(sheet.counts).map((type) => [type, blocks.filter((block) => block.type === type).length]));
    if (sortedJson(counts) !== sortedJson(sheet.counts) || blocks.length !== Object.values(sheet.counts).reduce((a, b) => a + b, 0)) {
      throw new ExportError(`${sheet.section}: block counts ${sortedJson(counts)} (${blocks.length}), expected ${sortedJson(sheet.counts)}`);
    }
    return {
      blocks,
      drill_refs: [],
      heading: title,
      order: sheet.order,
      section: sheet.section,
      source: sheet.source,
      source_read: sheet.source_read,
      source_text: SOURCE_TEXT,
      storage: STORAGE,
    };
  });
}

const rowLine = (header, row) => writeCsv(header, [header.map((name) => row[name] ?? '')]).split('\n')[1] + '\n';

/** The committed row with this lane's additions taken out: lane YR's row. */
export function withoutSheets(row) {
  const details = JSON.parse(row.details);
  const labels = JSON.parse(row.field_labels);
  details.groups = details.groups.filter((group) => !SECTIONS.includes(group.section));
  labels.groups.sources = labels.groups.sources.filter((source) => !GROUP_LABEL_SOURCES.includes(source));
  return { ...row, details: sortedJson(details), field_labels: sortedJson(labels) };
}

/** The row with sheets 3 and 4 after sheets 1 and 2, and their sources on the groups label. */
export function withSheets(row, groups) {
  const details = JSON.parse(row.details);
  const labels = JSON.parse(row.field_labels);
  details.groups = [...details.groups, ...groups];
  labels.groups.sources = [...labels.groups.sources, ...GROUP_LABEL_SOURCES];
  return { ...row, details: sortedJson(details), field_labels: sortedJson(labels) };
}

/** The tracks file as this load writes it, from the committed file and the source text. */
export function loadSheets(tracksText, sourceText, expectedSha = SOURCE_SHA256) {
  const table = readCsv(tracksText);
  const rows = table.rows.map((cells) => Object.fromEntries(table.header.map((name, index) => [name, cells[index] ?? ''])));
  if (writeCsv(table.header, table.rows) !== tracksText) throw new ExportError(`${TRACKS_FILE} does not read back byte for byte; nothing is written`);
  const at = rows.findIndex((row) => row.track_id === DOC154_TRACK_ID);
  if (at < 0 || rows.filter((row) => row.track_id === DOC154_TRACK_ID).length !== 1) throw new ExportError(`${TRACKS_FILE} must hold the DOC-154 track ${DOC154_TRACK_ID} once`);
  const base = withoutSheets(rows[at]);
  if (sha256(rowLine(table.header, base)) !== V1_ROW_SHA256) {
    throw new ExportError(`the DOC-154 row without sheets 3 and 4 is not lane YR's row (sha256 ${sha256(rowLine(table.header, base))}, expected ${V1_ROW_SHA256}); nothing is written`);
  }
  const next = withSheets(base, buildGroups(sourceText, expectedSha));
  return writeCsv(table.header, rows.map((row, index) => table.header.map((name) => (index === at ? next : row)[name] ?? '')));
}

/** A file as text with LF line ends (a Windows checkout may hold CRLF); a missing file stops the load. */
function readText(file) {
  if (!fs.existsSync(file)) throw new ExportError(`${file} not found; nothing is written`);
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

export function main(argv) {
  const known = new Set(['--check', '--seed']);
  const seedAt = argv.indexOf('--seed');
  const seedValue = seedAt >= 0 ? argv[seedAt + 1] : undefined;
  if (seedAt >= 0 && (!seedValue || seedValue.startsWith('--'))) throw new ExportError('--seed needs a seed-data folder');
  const unknown = argv.filter((arg, index) => !known.has(arg) && !(seedAt >= 0 && index === seedAt + 1));
  if (unknown.length > 0) throw new ExportError(`unknown argument(s): ${unknown.join(' ')}`);
  const check = argv.includes('--check');
  const seedDir = seedAt >= 0 ? path.resolve(seedValue) : path.join(REPO_ROOT, 'apps/web/seed-data');
  const tracksPath = path.join(seedDir, TRACKS_FILE);
  const current = readText(tracksPath);
  const next = loadSheets(current, readText(path.join(REPO_ROOT, SOURCE_FILE)));
  if (check) {
    if (next !== current) {
      process.stderr.write(`${TRACKS_FILE} is not what the DOC-154 sheets 3-4 load writes; run it without --check\n`);
      return 1;
    }
    process.stdout.write(`${TRACKS_FILE}: DOC-154 sheets 3 and 4 as loaded; nothing written\n`);
    return 0;
  }
  if (next !== current) fs.writeFileSync(tracksPath, next);
  process.stdout.write(`${TRACKS_FILE}: DOC-154 sheets 3 and 4 ${next === current ? 'already loaded; nothing written' : 'written'}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof ExportError)) throw error;
    process.stderr.write(`stopped: ${error.message}\n`);
    process.exitCode = 2;
  }
}
