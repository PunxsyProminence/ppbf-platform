// Readiness sweep (lane RS, pilot dry-run blocker B3): every workout template
// in the COMMITTED seed data, run through the issue's own read-only plan.
//
// WHAT IS REAL HERE. planTemplateIssue (workoutTemplates.ts) runs unchanged:
// the issue's own plan, the one the issue writer and the pre-issue list
// (U1-ISSUE) both call. With it run the plan's refusal rules: typed steps
// (TYPED_STEP_REASON), adoptionReadiness with the floor test taken as met
// (Jason 2026-10-11 "B", #1473), the difficulty vocabulary, and two drills of
// one template sharing a name. Nothing of that logic is restated in this file.
// The writer (issueWorkoutTemplate) also refuses two things before the plan:
// a template that is not current, which a fresh load never leaves, and a
// template with no steps, which a case below rules out in the committed data.
//
// WHAT IS FAKED, AND WHY IT IS THE STATE OF A FRESH LOAD. The plan reads the
// gym's library through drillLibraryV3 and ./db. Those reads are answered from
// the committed CSVs under apps/web/seed-data/, as the content-import core
// would leave them after loading those files into an empty gym:
//   - getDrillWithDetail: the committed drill row with its committed scale
//     levels, own stop rules and cues. `active` and `superseded_at` are system
//     columns the loader decides (specs/drills.ts systemColumn('active', 'true'));
//     a drill loaded for the first time is active and current.
//   - listReferenceLifecycles: 'available' (no gym drill adopted from it) for
//     every library drill; a drill id not in the library has no lifecycle, as
//     the real read returns none, and the plan names it unreadable.
//   - getOtherVersionAdoption: none; the gym runs no drill yet.
//   - the plan's one read of pilot.drills (names the gym's active drills hold):
//     none.
// What this does NOT establish: the state of any real database. A gym that
// has adopted, retired or edited drills in the app (staging, production) can
// be refused for reasons a fresh load cannot show (the cue rule on an adopted
// drill, a retired adoption, a name already held), and a drill whose current
// version holds a coach's in-app edit is not revised by a load (inAppEdits.ts).
//
// THE GUARD. Every refusal found must be listed in ALLOWED_REFUSALS below,
// template by template and drill by drill, with its reason. A new refusal
// fails this test; so does an allowlisted refusal that no longer happens,
// so the list cannot go stale and hide a later regression behind an entry
// nobody needs.

jest.mock('./db', () => ({
  query: jest.fn(async () => []),
  queryOne: jest.fn(async () => null),
  withTransaction: jest.fn(async () => {
    throw new Error('the sweep plans only; nothing may open a transaction');
  }),
}));

jest.mock('./drillLibraryV3', () => ({
  getDrillWithDetail: jest.fn(),
  getOtherVersionAdoption: jest.fn(),
  listReferenceLifecycles: jest.fn(),
}));

jest.mock('./drillFloorValidations', () => ({
  listFloorValidations: jest.fn(async () => ({})),
}));

jest.mock('./progression', () => {
  const actual = jest.requireActual('./progression');
  return {
    ...actual,
    // Asked only for a drill the gym already runs; a fresh load runs none.
    assertNewAssignmentMeetsCueRule: jest.fn(async () => {
      throw new Error('the sweep models an empty gym: no step may resolve to an operational drill');
    }),
  };
});

import fs from 'node:fs';
import path from 'node:path';

import { isConditioningLabel, NO_CUE_READINESS_MESSAGE } from '../../lib/drillCueRule';

import { committedPath, datasetSpec } from './contentImport/specs';
import type { ParsedFile } from './contentImport/types';
import { parseFile } from './contentImport/validate';
import { parseBoolean } from './contentImport/values';
import { query, queryOne } from './db';
import { getDrillWithDetail, getOtherVersionAdoption, listReferenceLifecycles } from './drillLibraryV3';
import { planTemplateIssue, type WorkoutTemplateItemWithDrillHead } from './workoutTemplates';

const SEED_DATA = path.join(__dirname, '..', '..', '..', 'seed-data');
const ORG = '{{PPBF_ORG_ID}}';

function committedFile(dataset: 'drill-library' | 'workout-templates', file: string): ParsedFile {
  const spec = datasetSpec(dataset).files.find((candidate) => candidate.file === file);
  if (!spec) throw new Error(`no spec for ${file}`);
  const relative = committedPath(spec);
  const { file: parsed, findings } = parseFile(relative, spec, fs.readFileSync(path.join(SEED_DATA, relative), 'utf8'));
  if (findings.length > 0) throw new Error(`${relative} did not parse: ${findings[0].message}`);
  return parsed;
}

function groupBy(file: ParsedFile, column: string): Map<string, Record<string, string>[]> {
  const out = new Map<string, Record<string, string>[]>();
  for (const row of file.rows) {
    const key = row.values[column];
    out.set(key, [...(out.get(key) ?? []), { ...row.values }]);
  }
  return out;
}

const drillRows = committedFile('drill-library', 'seed_drill_library.csv');
// The gym's stored-once rules, when a file is committed: what getDrillWithDetail reads for a drill is the
// rules that apply to its contact level (blank = every drill). No file, no rule (a fresh load before the first).
const universalRules: Record<string, string>[] = fs.existsSync(path.join(SEED_DATA, 'drill-library/seed_universal_stop_rules.csv'))
  ? (() => {
      const spec = datasetSpec('universal-stop-rules').files[0];
      const relative = committedPath(spec);
      const { file: parsed, findings } = parseFile(relative, spec, fs.readFileSync(path.join(SEED_DATA, relative), 'utf8'));
      if (findings.length > 0) throw new Error(`${relative} did not parse: ${findings[0].message}`);
      return parsed.rows.map((row) => ({ ...row.values }));
    })()
  : [];
const universalFor = (contactLevel: string) =>
  universalRules.filter((rule) => {
    const levels = (rule.applies_to_contact_levels ?? '').split('|').filter(Boolean);
    return levels.length === 0 || levels.includes(contactLevel);
  });
const scaleByDrill = groupBy(committedFile('drill-library', 'seed_drill_scale_levels.csv'), 'drill_id');
const stopByDrill = groupBy(committedFile('drill-library', 'seed_drill_stop_rules.csv'), 'drill_id');
const cuesByDrill = groupBy(committedFile('drill-library', 'seed_drill_cues.csv'), 'drill_id');
const templateRows = committedFile('workout-templates', 'seed_workout_templates.csv');
const itemsByTemplate = groupBy(committedFile('workout-templates', 'seed_workout_template_items.csv'), 'template_id');

/**
 * A drill as the fake getDrillWithDetail returns it: the committed row's text
 * columns (every column the readiness check reads among them), plus what the
 * loader decides and the drill's child rows.
 */
type LibraryDrill = Record<string, unknown> & {
  drill_id: string;
  discipline: string;
  cues: Record<string, string>[];
};

/** The library a fresh load leaves: lineage key -> the drill as getDrillWithDetail returns it. */
const library = new Map<string, LibraryDrill>(
  drillRows.rows.map(({ values }): [string, LibraryDrill] => [
    values.drill_id,
    {
      ...values,
      drill_id: values.drill_id,
      discipline: values.discipline,
      organization_id: ORG,
      version: 1,
      superseded_at: null,
      active: true,
      scale_levels: (scaleByDrill.get(values.drill_id) ?? []).map((level) => ({
        ...level,
        is_starting_point: parseBoolean(level.is_starting_point) === true,
      })),
      stop_rules: stopByDrill.get(values.drill_id) ?? [],
      universal_stop_rules: universalFor(values.contact_level),
      cues: cuesByDrill.get(values.drill_id) ?? [],
      secondary_skills: [],
    },
  ]),
);

beforeAll(() => {
  (query as jest.Mock).mockResolvedValue([]);
  (queryOne as jest.Mock).mockResolvedValue(null);
  (getOtherVersionAdoption as jest.Mock).mockResolvedValue(null);
  (getDrillWithDetail as jest.Mock).mockImplementation(async (_org: string, id: string) => library.get(id) ?? null);
  (listReferenceLifecycles as jest.Mock).mockImplementation(async (_org: string, ids: string[]) =>
    Object.fromEntries(ids.filter((id) => library.has(id)).map((id) => [id, { state: 'available', operational_drill_id: null }])));
});

interface Refusal {
  template_id: string;
  template: string;
  /** The refusing drill's lineage key, or `typed:<ordinal>` for a typed step. */
  key: string;
  name: string;
  steps: number[];
  reason: string;
  /** Whether every step of the template is typed (the coach-run reading, OD-2026-11-15-001). */
  all_typed: boolean;
}

type CommittedItem = Record<string, string>;

async function sweep(
  editItems: (templateId: string, items: CommittedItem[]) => CommittedItem[] = (_id, items) => items,
): Promise<{ checked: number; refusals: Refusal[] }> {
  const refusals: Refusal[] = [];
  let planned = 0;
  // Every template a fresh load leaves current: the loader writes active = true
  // for a new template (specs/templates.ts systemColumn('active', 'true')).
  for (const { values: template } of templateRows.rows) {
    const items = editItems(template.template_id, itemsByTemplate.get(template.template_id) ?? []).map((item) => ({
      ...item,
      ordinal: Number(item.ordinal),
      drill_id: item.drill_id || null,
      free_text_drill: item.free_text_drill || null,
      // Every committed drill is its lineage's first and only version, so the
      // head a step names is its own drill (asserted below).
      head_drill_id: item.drill_id || null,
      head_drill_name: null,
      drill_name: null,
      uses_older_drill_version: false,
    })) as unknown as WorkoutTemplateItemWithDrillHead[];
    const allTyped = items.length > 0 && items.every((item) => item.drill_id === null);
    const plan = await planTemplateIssue(ORG, items);
    planned += 1;
    for (const refused of plan.refused) {
      refusals.push({
        template_id: template.template_id,
        template: template.name,
        key: refused.drill_id ?? `typed:${refused.steps.join(',')}`,
        name: refused.name,
        steps: refused.steps,
        reason: refused.reason,
        all_typed: allTyped,
      });
    }
  }
  return { checked: planned, refusals };
}

// ---------------------------------------------------------------------------
// THE ALLOWLIST: every refusal a fresh load of the committed data gives today
// (lane RS sweep, measured on main 0752bb485908d259880925521f1a8672a75abe4f).
// Each group says why it is allowed. Nothing outside these lists may refuse,
// and every entry must still refuse.
// ---------------------------------------------------------------------------

/**
 * Every step typed text, so every step is refused (TYPED_STEP_REASON). Class
 * plans reads such a template as "Coach-run day: nothing to issue"
 * (OD-2026-11-15-001, ruling and reach); coaches run it from the plan. Template
 * id -> its typed steps (ordinals).
 */
const COACH_RUN: Record<string, number[]> = {
  // Lane N72 batch 3 (2026-12-17) linked every typed step of 12 owner pages to library drills, so they left this list.
  // Lane N72 batch 2 (2026-12-17) did the same for 9 more, which left this list too.
  // Lane BT-1 (2026-12-17) linked every step of the 14 Block Templates pages to library drills, so they left this list.
  // Lane CAMP-1 (2026-12-17) linked every step of the eight-week camp's bout-day page to library drills, so it left this list.
  wtp_010bb6fbf7c731: [1, 2, 3, 4, 5, 6], // The First 90 Days — A Concrete Start — Weeks 1–4 Thursday
  wtp_060d401d23d474: [1, 2], // Phase 4 — Elite / Champion-tier — Mid-camp week Tuesday
  wtp_06679961df65bb: [1, 2], // Phase 4 — Elite / Champion-tier — Mid-camp week Friday
  wtp_08589f20aec776: [1], // Phase 1 — Foundation / Novice — Scenario A Saturday
  wtp_08e72f7394aefe: [1], // The First 90 Days — A Concrete Start — Weeks 1–4 Tuesday
  wtp_10c6082f9d5089: [1, 2, 3], // Phase 3 — Advanced — Peak-specific week Wednesday
  wtp_15fd46693aae7e: [1, 2], // Phase 4 — Elite / Champion-tier — Mid-camp week Saturday
  wtp_1745f8a78ac098: [1], // The First 90 Days — A Concrete Start — Weeks 1–4 Saturday
  wtp_1881d8b08576e5: [1, 2], // Phase 3 — Advanced — Peak-specific week Sunday
  wtp_1e77dabdfa54f8: [1], // Phase 1 — Foundation / Novice — Scenario A Wednesday
  wtp_23849b29f8592f: [1, 2], // Phase 4 — Elite / Champion-tier — Mid-camp week Sunday
  wtp_2759a2e4865091: [1, 2, 3], // Phase 3 — Advanced — Peak-specific week Monday
  wtp_305c9d8653ae3c: [1], // Phase 1 — Foundation / Novice — Scenario A Friday
  wtp_4d5eb0ed94d617: [1, 2], // Phase 1 — Foundation / Novice — Scenario C Friday
  wtp_588adc80b308df: [1, 2], // Phase 4 — Elite / Champion-tier — Mid-camp week Monday
  wtp_58f38298573058: [1], // Phase 1 — Foundation / Novice — Scenario A Thursday
  wtp_5df3589b9085d2: [1], // The First 90 Days — A Concrete Start — Weeks 1–4 Sunday
  wtp_650f015252583e: [1], // Phase 1 — Foundation / Novice — Scenario A Monday
  wtp_66bc4949709320: [1], // Phase 1 — Foundation / Novice — Scenario A Tuesday
  wtp_6bd117a9ae1263: [1, 2], // Phase 4 — Elite / Champion-tier — Mid-camp week Thursday
  wtp_6bdab8e5169726: [1], // Phase 1 — Foundation / Novice — Scenario B Monday
  wtp_70dc2415bd2c93: [1, 2], // Phase 3 — Advanced — Peak-specific week Saturday
  wtp_7e4b1fcacf2a9b: [1, 2, 3], // Phase 3 — Advanced — Peak-specific week Tuesday
  wtp_84cb2cf887a94a: [1], // Phase 1 — Foundation / Novice — Scenario A Sunday
  wtp_aa6e79d35d0ec7: [1], // The First 90 Days — A Concrete Start — Weeks 1–4 Wednesday
  wtp_b52e6a56afea4b: [1, 2], // Phase 4 — Elite / Champion-tier — Mid-camp week Wednesday
  wtp_b604cd74564a8c: [1, 2], // Phase 1 — Foundation / Novice — Scenario B Tuesday
  wtp_c90799996823b7: [1], // The First 90 Days — A Concrete Start — Weeks 1–4 Friday
  wtp_cfa42f86002f98: [1, 2, 3], // Phase 3 — Advanced — Peak-specific week Thursday
  wtp_e33a4f20bca215: [1, 2, 3, 4, 5, 6], // The First 90 Days — A Concrete Start — Weeks 1–4 Monday
  wtp_e3aa9cda9f1675: [1, 2], // Phase 1 — Foundation / Novice — Scenario C Monday
  wtp_f3d74ccca9cc85: [1, 2, 3], // 8-Week Non-Contact Boxing Pilot Program — Friday Protocol
  wtp_f448464103ec0a: [1, 2, 3], // Phase 3 — Advanced — Peak-specific week Friday
};

/**
 * Typed steps beside library drills. The typed steps refuse the whole issue,
 * and OD-2026-11-15-001's reach says such a template "is not covered and still
 * reads 'Not ready'". Jason's card OW26-05 ("Mixed templates"): "B: Turn typed
 * lines into library drills" (OD-2026-11-19-030). The typed steps are to become library drills
 * (in PPBF words, AI-draft labelled) after the pilot, in a separate lane; until
 * then they are refused at issue. The app diverges from the frozen Backbone
 * here (D-OQ44 keeps DOC-151's lines as free text). An entry leaves this list
 * when its template's typed steps are drills. Template id -> its typed steps
 * (ordinals).
 */
// Empty since lane W4-8's TL-5b: every typed step of the 11 mixed templates links a library drill.
const TYPED_IN_MIXED: Record<string, number[]> = {};

/**
 * Library drills that refuse the issue, each waiting on coach text: no
 * committed source holds a cue for it, so none is filled in. The cue rule is
 * OD-2026-10-06-026 ruling 2 (the Overwatch note recorded in OD-2026-11-19-005 keeps it). Template id -> the
 * refusing drills' lineage keys. An entry leaves this list when its drill can
 * be adopted. Lane RS (#2008) gave sourced cues to Wrap Under Supervision,
 * Seated Combination Work and Technique-Only Fitness Session, which took four
 * templates off this list. Lane DRILLCUES-5 gave Technique Hold Under Volume
 * the two cues the owner picked (OD-2026-12-03-019 ruling 3; in the app before
 * a coach approves them under OD-2026-12-11-005, OD-2026-12-14-007 item 1),
 * which took Intermediate Combinations — Random Practice (step 6) off it, and
 * cues to Bag Work With Stated Purpose and Pad Round With Called Sequences,
 * which took the five rewritten Phase 1 workouts (lane P1CONTENT-1) off it.
 */
const DRILL_REFUSALS: Record<string, string[]> = {};

function bySignature(refusals: readonly Refusal[]) {
  const out: Record<string, { typed: number[]; drills: string[] }> = {};
  for (const refusal of refusals) {
    const entry = (out[refusal.template_id] ??= { typed: [], drills: [] });
    if (refusal.key.startsWith('typed:')) entry.typed.push(...refusal.steps);
    else entry.drills.push(refusal.key);
  }
  for (const entry of Object.values(out)) {
    entry.typed.sort((a, b) => a - b);
    entry.drills.sort();
  }
  return out;
}

function expectedSignature() {
  const out: Record<string, { typed: number[]; drills: string[] }> = {};
  const add = (id: string) => (out[id] ??= { typed: [], drills: [] });
  for (const [id, steps] of Object.entries({ ...COACH_RUN, ...TYPED_IN_MIXED })) add(id).typed.push(...steps);
  for (const [id, drills] of Object.entries(DRILL_REFUSALS)) add(id).drills.push(...drills);
  for (const entry of Object.values(out)) {
    entry.typed.sort((a, b) => a - b);
    entry.drills.sort();
  }
  return out;
}

describe('committed workout templates against the issue plan (fresh load)', () => {
  it('holds no template without steps, which the issue refuses before its plan (WORKOUT_TEMPLATE_EMPTY)', () => {
    // workoutTemplates.ts issueWorkoutTemplate: "This workout template has no steps to issue." The plan this
    // suite runs never sees that refusal, so the committed data is held to having none instead.
    const empty = templateRows.rows.filter(({ values }) => (itemsByTemplate.get(values.template_id) ?? []).length === 0);
    expect(empty.map(({ values }) => values.template_id)).toEqual([]);
  });

  it('reads committed drills that are each the first version of their own lineage', () => {
    // The head rule (a step names its lineage's newest version) needs no
    // resolving while this holds; a committed second version would need it.
    for (const { values } of drillRows.rows) {
      expect({ id: values.drill_id, lineage: values.lineage_id, superseded: values.superseded_at })
        .toEqual({ id: values.drill_id, lineage: values.drill_id, superseded: '' });
    }
  });

  it('refuses exactly the allowlisted steps and drills, and nothing else', async () => {
    const result = await sweep();
    const out = process.env.SWEEP_REPORT;
    if (out) fs.writeFileSync(out, JSON.stringify(result, null, 2));
    expect(result.checked).toBe(templateRows.rows.length);
    expect(bySignature(result.refusals)).toEqual(expectedSignature());
  });

  it('allowlists as coach-run only templates whose every step is typed, and as mixed only templates that are not', async () => {
    const { refusals } = await sweep();
    const allTyped = new Map(refusals.map((refusal) => [refusal.template_id, refusal.all_typed]));
    for (const id of Object.keys(COACH_RUN)) expect({ id, allTyped: allTyped.get(id) }).toEqual({ id, allTyped: true });
    for (const id of Object.keys(TYPED_IN_MIXED)) expect({ id, allTyped: allTyped.get(id) }).toEqual({ id, allTyped: false });
  });

  it('refuses every allowlisted drill for the cue rule alone', async () => {
    const { refusals } = await sweep();
    for (const refusal of refusals.filter((candidate) => !candidate.key.startsWith('typed:'))) {
      expect({ drill: refusal.key, reason: refusal.reason }).toEqual({ drill: refusal.key, reason: NO_CUE_READINESS_MESSAGE });
    }
  });

  // Lane Y48-1 (2026-12-16): the 48-session youth manual's 12 weekly pages (docs/content-review/y48/Y48_IDS.md) are
  // on no list above, so each issues on a fresh load; named here so a later refusal names the page. The one drill
  // they use with no cue, Strict 1-Minute Rest Intervals (drl_7c236b9eb91129, weeks 9 to 12 step 11), is a
  // conditioning drill, which the cue rule does not ask a cue of (OD-2026-10-06-026 ruling 2).
  const Y48_PAGES = [
    'wtp_43c793b8f90e77', 'wtp_81f0ab5581a3b3', 'wtp_2b7c8ac59ea433', 'wtp_8bfa845493a84f',
    'wtp_ed57bea28de0f7', 'wtp_f217d6d136229b', 'wtp_bc55dbbcbf167d', 'wtp_b94816e33f8881',
    'wtp_d861f584584788', 'wtp_710a694c45709c', 'wtp_fa12736d4b250c', 'wtp_2c8a405f33ba20',
  ];

  it('issues each of the 48-session youth manual\'s 12 weekly pages, every step a library drill', async () => {
    const { refusals } = await sweep();
    for (const id of Y48_PAGES) {
      const steps = itemsByTemplate.get(id) ?? [];
      expect({ id, steps: steps.length > 0, typed: steps.filter((item) => !item.drill_id).length, refused: refusals.filter((refusal) => refusal.template_id === id) })
        .toEqual({ id, steps: true, typed: 0, refused: [] });
    }
    expect(isConditioningLabel(library.get('drl_7c236b9eb91129')?.discipline)).toBe(true);
    // Its negative control: the same page refuses once one of its steps is typed text.
    const broken = await sweep((id, items) => (id === Y48_PAGES[1]
      ? items.map((item, index) => (index === 0 ? { ...item, drill_id: '', free_text_drill: 'Typed by the sweep' } : item))
      : items));
    expect(broken.refusals).toContainEqual(expect.objectContaining({ template_id: Y48_PAGES[1], key: 'typed:1' }));
  });

  // Lane CAMP-1 (2026-12-17; App Overwatch's answer A on CAMP-1): the eight-week camp's 19 pages (docs/content-review/camp/CAMP1_IDS.md),
  // the bout-day page rewritten in place and 18 new, are on no list above, so each issues on a fresh load; named here so a later
  // refusal names the page.
  const CAMP_PAGES = [
    'wtp_00341d6779d8a3', // new:camp-d6-sparring: Eight-week camp — Day 6 — Sparring (weeks 1 to 4 and 7)
    'wtp_04a930e185b4b4', // new:camp-6-days-out: Eight-week camp — 6 days out — Strength / Pads (week 8, 6 days out)
    'wtp_138c9303388f12', // new:camp-d1-wk3-6: Eight-week camp — Day 1 — HIIT / Skill sharpening (weeks 3 and 6)
    'wtp_139e12d5ddd3c4', // new:camp-d7: Eight-week camp — Day 7 — Rest / Film review and weekly review (weeks 
    'wtp_48cc724a1f156c', // new:camp-d1-wk2: Eight-week camp — Day 1 — Buffering / Skill acquisition (week 2)
    'wtp_583ad018ccd5a5', // new:camp-d4-wk1-4: Eight-week camp — Day 4 — Buffering / Strength B (weeks 1 to 4)
    'wtp_6ac2062d547071', // new:camp-7-days-out: Eight-week camp — 7 days out — Movement rounds / Pads (week 8, 7 days 
    'wtp_8ba57eef012922', // new:camp-d2-wk3-7: Eight-week camp — Day 2 — Strength A / Tactical live (weeks 3 to 7)
    'wtp_99da235b7b650d', // new:camp-d4-wk5-6: Eight-week camp — Day 4 — Speed endurance / Strength B (weeks 5 and 6)
    'wtp_a17754a392a3b2', // new:camp-d3: Eight-week camp — Day 3 — Recovery / Light skill (weeks 1 to 7)
    'wtp_aa7a1b3eb97990', // new:camp-4-and-3-days-out: Eight-week camp — 4 and 3 days out — Very short, very sharp (week 8, 4
    'wtp_b60f8ac7591265', // new:camp-2-days-out: Eight-week camp — 2 days out — Weigh-in day: light movement (week 8, 2
    'wtp_bc317f14c880d9', // new:camp-d2-wk1-2: Eight-week camp — Day 2 — Strength A / Constrained live (weeks 1 and 2
    'wtp_c0c9286e8bc870', // bout day: Eight-week camp — Competition-day warm-up, 35–40 min
    'wtp_cab1866257f7c6', // new:camp-d1-wk4-5-7: Eight-week camp — Day 1 — Speed endurance / Skill sharpening (weeks 4,
    'wtp_d73185e2f7d8b8', // new:camp-11-days-out: Eight-week camp — 11 days out — Short intense conditioning / Strength 
    'wtp_d965c3e8b300a5', // new:camp-d1-wk1: Eight-week camp — Day 1 — Aerobic base / Skill acquisition (week 1)
    'wtp_e4f283a353a62f', // new:camp-d5: Eight-week camp — Day 5 — Primer: sharp skill (weeks 1 to 7)
    'wtp_f84dd525569400', // new:camp-d6-compsim: Eight-week camp — Day 6 — Competition simulation (weeks 5 and 6)
  ];

  it('issues each of the eight-week camp\'s 19 pages, every step a library drill', async () => {
    const { refusals } = await sweep();
    for (const id of CAMP_PAGES) {
      const steps = itemsByTemplate.get(id) ?? [];
      expect({ id, steps: steps.length > 0, typed: steps.filter((item) => !item.drill_id).length, refused: refusals.filter((refusal) => refusal.template_id === id) })
        .toEqual({ id, steps: true, typed: 0, refused: [] });
    }
    // Its negative control: the same page refuses once one of its steps is typed text.
    const broken = await sweep((id, items) => (id === CAMP_PAGES[0]
      ? items.map((item, index) => (index === 0 ? { ...item, drill_id: '', free_text_drill: 'Typed by the sweep' } : item))
      : items));
    expect(broken.refusals).toContainEqual(expect.objectContaining({ template_id: CAMP_PAGES[0], key: 'typed:1' }));
  });

  // NEGATIVE CONTROLS: the sweep has to be able to see a refusal in a template
  // that issues today, or a green run above would prove nothing.
  describe('sees a new refusal in a template that issues today', () => {
    const issuable = () => {
      const refused = new Set(Object.keys(expectedSignature()));
      const template = templateRows.rows.find(({ values }) => !refused.has(values.template_id)
        && (itemsByTemplate.get(values.template_id) ?? []).some((item) => {
          const drill = item.drill_id ? library.get(item.drill_id) : undefined;
          return drill !== undefined && !isConditioningLabel(drill.discipline);
        }));
      if (!template) throw new Error('no issuable template with a technique drill to break');
      return template.values.template_id;
    };

    it('a technique drill that loses its cues', async () => {
      const templateId = issuable();
      const item = (itemsByTemplate.get(templateId) ?? []).find((candidate) =>
        candidate.drill_id && !isConditioningLabel(library.get(candidate.drill_id)?.discipline));
      const drill = library.get(item?.drill_id ?? '');
      if (!drill) throw new Error('unreachable: issuable() picked a template with a technique drill');
      const cues = drill.cues;
      drill.cues = [];
      try {
        const { refusals } = await sweep();
        expect(refusals).toContainEqual(expect.objectContaining({
          template_id: templateId,
          key: drill.drill_id,
          reason: NO_CUE_READINESS_MESSAGE,
        }));
      } finally {
        drill.cues = cues;
      }
    });

    it('a step that becomes typed text', async () => {
      const templateId = issuable();
      const { refusals } = await sweep((id, items) => (id === templateId
        ? items.map((item, index) => (index === 0 ? { ...item, drill_id: '', free_text_drill: 'Typed by the sweep' } : item))
        : items));
      expect(refusals).toContainEqual(expect.objectContaining({ template_id: templateId, key: expect.stringMatching(/^typed:/) }));
    });
  });
});
