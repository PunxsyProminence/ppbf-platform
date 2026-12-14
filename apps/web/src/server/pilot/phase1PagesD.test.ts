// P1CONTENT-1 PR d (batches 2 and 3) and its follow-up (batches 4 and 5): the 24 Phase 1 pages, 15 new and 9
// rewritten one-line pages, read from the committed CSVs through the content-import core's own parser.
//
// - No draft placeholder (`NEW-...`) reaches a seed file; each new page has the id every committed template has:
//   'wtp_' and the first 14 hex of sha256 of its name (contentImport/ids.ts MINT.template).
// - A step with no minutes is either live (controlled_sparring, OD-2026-11-17-002) or sits inside another step
//   of its own page (details.within_item_id), and that step has minutes (App Overwatch on #2748, 2026-12-14):
//   without it the plan puts the step after its parent and the session reads too long.
// - Every step links a drill at that drill's contact level, and a page without a live step adds up to its length.
// - Each rewritten page keeps its one-line steps in details.replaced_steps, and each names the committed page that
//   now does its work (now_on; PR d left one out until its batch 4 page landed), or says it is not carried.
// - A replaced live step is said to stay only on a page that has a live step; where the drafts drop the live work
//   (Scenario C Thursday, "Pads and footwork, nothing live"), it is marked not_carried instead.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { committedPath, datasetSpec } from './contentImport/specs';
import type { ParsedFile } from './contentImport/types';
import { parseFile } from './contentImport/validate';

const SEED_DATA = path.join(__dirname, '..', '..', '..', 'seed-data');

function committedFile(dataset: 'drill-library' | 'workout-templates', file: string): ParsedFile {
  const spec = datasetSpec(dataset).files.find((candidate) => candidate.file === file);
  if (!spec) throw new Error(`no spec for ${file}`);
  const relative = committedPath(spec);
  const { file: parsed, findings } = parseFile(relative, spec, fs.readFileSync(path.join(SEED_DATA, relative), 'utf8'));
  if (findings.length > 0) throw new Error(`${relative} did not parse: ${findings[0].message}`);
  return parsed;
}

type Row = Record<string, string>;
const templates = committedFile('workout-templates', 'seed_workout_templates.csv').rows.map(({ values }) => values);
const items = committedFile('workout-templates', 'seed_workout_template_items.csv').rows.map(({ values }) => values);
const drills = new Map(committedFile('drill-library', 'seed_drill_library.csv').rows.map(({ values }) => [values.drill_id, values]));

/** The 15 new pages, draft name in the comment (docs/content-review/phase1/PHASE1_PAGES_D_IDS.md). */
const NEW_PAGES = [
  'wtp_f56ec03e8566f4', // NEW-morning-mobility-10
  'wtp_5d852e1b01bd44', // NEW-mobility-and-neck-25
  'wtp_2a46bb0b7f2b98', // NEW-boxing-skill-slip-and-hook
  'wtp_98ea97d14080c3', // NEW-boxing-skill-rear-hook-and-uppercut
  'wtp_13859f719dd656', // NEW-strength-upper-explosive-70
  'wtp_42fb02a15e1899', // NEW-restoration-40
  'wtp_df6a83de907263', // NEW-sprints-40
  'wtp_3fddf4d7eaf797', // NEW-easy-run-40
  'wtp_ebc31b98ac5c5f', // NEW-boxing-skill-defend-then-answer
  'wtp_2b55206c7f8e1d', // NEW-boxing-skill-body-and-feints
  'wtp_b07ddcabcb0af1', // NEW-boxing-skill-longer-combinations
  'wtp_c4ec35325a9042', // NEW-boxing-skill-counterpunching
  'wtp_4d757fca541c2b', // NEW-boxing-skill-distance
  'wtp_0ee1b32c5dfe03', // NEW-boxing-skill-ring-control
  'wtp_9271c7076030f2', // NEW-boxing-skill-pivots-and-angles
];
const REWRITTEN = [
  'wtp_000d2b85b29bbb',
  'wtp_43010f10a6b0b3',
  'wtp_485b1e28f6cf9a',
  'wtp_5303f3ce867b0c',
  'wtp_6664906527b540',
  'wtp_73621edf20014a',
  'wtp_996aa8be552ed0',
  'wtp_c4ce7036fc104d',
  'wtp_d359ba85193b3b',
];
const PAGES = new Set([...NEW_PAGES, ...REWRITTEN]);
/**
 * Step in step, by each step's Clock line: the end-of-session reset is inside the cool-down before it
 * ("inside the last minute of step 7"), and on the sprints page step 4 is inside step 3.
 */
const WITHIN_LINKS = [
  'wtp_0ee1b32c5dfe03 7 in 6',
  'wtp_2a46bb0b7f2b98 8 in 7',
  'wtp_2b55206c7f8e1d 8 in 7',
  'wtp_43010f10a6b0b3 8 in 7',
  'wtp_4d757fca541c2b 7 in 6',
  'wtp_6664906527b540 7 in 6',
  'wtp_9271c7076030f2 7 in 6',
  'wtp_98ea97d14080c3 8 in 7',
  'wtp_996aa8be552ed0 8 in 7',
  'wtp_b07ddcabcb0af1 7 in 6',
  'wtp_c4ec35325a9042 7 in 6',
  'wtp_d359ba85193b3b 9 in 8',
  'wtp_df6a83de907263 4 in 3',
  'wtp_ebc31b98ac5c5f 8 in 7',
];

const stepsOf = (all: readonly Row[], templateId: string) => all
  .filter((item) => item.template_id === templateId)
  .sort((a, b) => Number(a.ordinal) - Number(b.ordinal));
const within = (item: Row): unknown => (item.details ? JSON.parse(item.details).within_item_id : undefined);

type Replaced = { ordinal: number; contact_level: string; now_on?: string; not_carried?: string };
const replacedOf = (rows: readonly Row[], templateId: string): Replaced[] =>
  (JSON.parse(rows.find((row) => row.template_id === templateId)!.details).replaced_steps ?? []) as Replaced[];
const LIVE = ['controlled_sparring', 'open_sparring'];

/** Replaced live steps said to be done on a page that has no live step. */
function liveClaims(rows: readonly Row[]): string[] {
  return REWRITTEN.flatMap((templateId) => replacedOf(rows, templateId)
    .filter((step) => LIVE.includes(step.contact_level) && step.now_on !== undefined)
    .filter((step) => !stepsOf(items, step.now_on!).some((item) => LIVE.includes(item.contact_level)))
    .map((step) => `${templateId} ${step.ordinal}`));
}

/** Steps with no minutes that are neither live nor inside a step with minutes on the same page. */
function unplaced(all: readonly Row[]): string[] {
  const out: string[] = [];
  for (const templateId of PAGES) {
    const steps = stepsOf(all, templateId);
    for (const step of steps.filter((candidate) => candidate.duration_minutes === '' && candidate.contact_level !== 'controlled_sparring')) {
      const parent = steps.find((candidate) => candidate.item_id === within(step));
      if (!parent || parent.duration_minutes === '' || parent.item_id === step.item_id) out.push(`${templateId} ${step.ordinal}`);
    }
  }
  return out;
}

describe('the Phase 1 pages of batches 2 to 5 (P1CONTENT-1 PR d and its follow-up)', () => {
  it('are all committed, the new ones under the id minted from their name, with no draft placeholder anywhere', () => {
    const byId = new Map(templates.map((row) => [row.template_id, row]));
    for (const id of PAGES) expect({ id, present: byId.has(id) }).toEqual({ id, present: true });
    for (const id of NEW_PAGES) {
      const name = byId.get(id)!.name.normalize('NFC').trim();
      expect({ id, minted: `wtp_${createHash('sha256').update(name, 'utf8').digest('hex').slice(0, 14)}` }).toEqual({ id, minted: id });
    }
    const placeholder = /NEW-[a-z]/;
    expect([...templates, ...items].filter((row) => Object.values(row).some((value) => placeholder.test(value))).map((row) => row.template_id)).toEqual([]);
  });

  it('place every step with no minutes: live, or inside a step with minutes on its own page', () => {
    expect(unplaced(items)).toEqual([]);
    const pageSteps = items.filter((item) => PAGES.has(item.template_id));
    // Each link is to the step its Clock line names, and that step sits inside nothing.
    const links = pageSteps.filter((item) => within(item) !== undefined).map((item) => {
      const parent = items.find((candidate) => candidate.item_id === within(item))!;
      expect({ step: `${item.template_id} ${item.ordinal}`, nested: within(parent) }).toEqual({ step: `${item.template_id} ${item.ordinal}`, nested: undefined });
      return `${item.template_id} ${item.ordinal} in ${parent.ordinal}`;
    }).sort();
    expect(links).toEqual(WITHIN_LINKS);
    // A live step sits inside nothing.
    expect(pageSteps.filter((item) => item.contact_level === 'controlled_sparring' && within(item) !== undefined)).toEqual([]);
  });

  it('name, for every replaced one-line step, the committed page that now does its work, unless it is not carried', () => {
    const ids = new Set(templates.map((row) => row.template_id));
    for (const templateId of REWRITTEN) {
      const replaced = replacedOf(templates, templateId);
      expect({ templateId, steps: replaced.length > 0 }).toEqual({ templateId, steps: true });
      for (const step of replaced) {
        expect({ templateId, ordinal: step.ordinal, placed: step.not_carried ? !step.now_on : ids.has(step.now_on ?? '') })
          .toEqual({ templateId, ordinal: step.ordinal, placed: true });
      }
    }
  });

  it('keep a replaced live step only where live work stays: on a page with a live step, or marked not carried', () => {
    expect(liveClaims(templates)).toEqual([]);
    const notCarried = REWRITTEN.flatMap((templateId) => replacedOf(templates, templateId).filter((step) => step.not_carried).map((step) => `${templateId} ${step.ordinal}`));
    expect(notCarried).toEqual(['wtp_43010f10a6b0b3 2']); // Scenario C Thursday: "Pads and footwork, nothing live"
    // Negative control: the same step said to stay on its own page, as this PR's first build had it.
    const claimed = templates.map((row) => (row.template_id !== 'wtp_43010f10a6b0b3' ? row : {
      ...row,
      details: JSON.stringify({ ...JSON.parse(row.details), replaced_steps: replacedOf(templates, row.template_id).map((step) => (step.ordinal === 2 ? { ...step, not_carried: undefined, now_on: row.template_id } : step)) }),
    }));
    expect(liveClaims(claimed)).toEqual(['wtp_43010f10a6b0b3 2']);
  });

  it('would name a step that lost its link (negative control)', () => {
    const reset = items.find((item) => PAGES.has(item.template_id) && within(item) !== undefined)!;
    const broken = items.map((item) => (item === reset ? { ...item, details: '' } : item));
    expect(unplaced(broken)).toEqual([`${reset.template_id} ${reset.ordinal}`]);
  });

  it('link a drill on every step, at that drill\'s contact level, and add up to the page length when nothing is live', () => {
    for (const templateId of PAGES) {
      const steps = stepsOf(items, templateId);
      expect(steps.map((step) => Number(step.ordinal))).toEqual(steps.map((_, index) => index + 1));
      for (const step of steps) {
        expect({ step: `${templateId} ${step.ordinal}`, typed: step.free_text_drill, contact: step.contact_level })
          .toEqual({ step: `${templateId} ${step.ordinal}`, typed: '', contact: drills.get(step.drill_id)?.contact_level });
      }
      const template = templates.find((row) => row.template_id === templateId)!;
      if (!steps.some((step) => step.contact_level === 'controlled_sparring')) {
        const minutes = steps.reduce((sum, step) => sum + Number(step.duration_minutes || 0), 0);
        expect({ templateId, minutes }).toEqual({ templateId, minutes: Number(template.duration_minutes) });
      }
    }
  });
});
