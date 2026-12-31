import fs from 'node:fs';
import path from 'node:path';

import {
  FAMILY_MEMBER_CODES,
  SKILL_FAMILY_IDS,
  SKILL_FAMILY_NAMES,
  SKILL_FAMILY_PREREQUISITES,
  UNMAPPED_SKILL_CODES,
  isSkillFamilyId,
  memberCodesForFamily,
  type SkillFamilyId,
} from './skillFamilies';
import { drillFieldDrafts } from './drillLibraryV3';

/*
  The crosswalk in skillFamilies.ts is static authority. Static authority drifts
  from the data it describes unless something holds the two together, and the
  data here is a CSV that a content pass edits -- so the failure mode is a new
  skill code arriving in the library with no family decision attached to it,
  silently.

  This is a SOURCE-LEVEL test on purpose: it reads the shipped seed CSV and
  needs no database, so it runs in the fast suite rather than behind the pg
  chain. drillSeedPrerequisite.test.ts ties the same CSV to its migration the
  same way and for the same reason.
*/

const SEED_CSV = path.resolve(
  __dirname,
  '../../../seed-data/drill-library/seed_drill_library.csv',
);

/**
 * RFC4180, not split('\n').
 *
 * seed_drill_library.csv is 1342 PHYSICAL LINES and 119 RECORDS -- quoted
 * fields carry embedded newlines throughout. A line-based reader does not
 * merely miscount here, it manufactures skill_id values out of the middle of
 * prose fields, which would fail this suite for a reason that does not exist.
 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else if (char !== '\r') {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

function seededSkillCodes(): string[] {
  const rows = parseCsv(fs.readFileSync(SEED_CSV, 'utf8'));
  const header = rows[0];
  const skillIdColumn = header.indexOf('skill_id');
  const drillIdColumn = header.indexOf('drill_id');

  if (skillIdColumn === -1 || drillIdColumn === -1) {
    throw new Error('seed_drill_library.csv is missing skill_id or drill_id -- this parser needs updating');
  }

  const codes = rows
    .slice(1)
    .filter((r) => r.length >= header.length && r[drillIdColumn] !== '')
    .map((r) => r[skillIdColumn].trim())
    .filter((code) => code !== '');

  return Array.from(new Set(codes)).sort();
}

const SEEDED_CODES = seededSkillCodes();
const MAPPED_CODES = Object.values(FAMILY_MEMBER_CODES).flatMap((codes) => [...(codes ?? [])]);

describe('the seed library and the crosswalk describe the same vocabulary', () => {
  it('finds skill codes in the CSV at all, so the cases below cannot pass vacuously', () => {
    // A broken parser returning [] would satisfy every "is mapped or unmapped"
    // assertion below by having nothing to check.
    expect(SEEDED_CODES.length).toBeGreaterThan(0);
    expect(SEEDED_CODES).toContain('SK-STANCE-01');
  });

  it('accounts for every seeded skill code as MAPPED or EXPLICITLY_UNMAPPED', () => {
    // THE POINT OF THIS FILE. A code added to the CSV lands on neither list and
    // fails here, which is the only thing standing between a content edit and a
    // skill code with no family decision behind it.
    const accounted = new Set([...MAPPED_CODES, ...UNMAPPED_SKILL_CODES]);
    const unaccounted = SEEDED_CODES.filter((code) => !accounted.has(code));

    expect(unaccounted).toEqual([]);
  });

  it('carries no crosswalk entry for a code the library does not use', () => {
    // The other direction. A code removed from the CSV, or a typo in either
    // list, leaves a stale entry that would otherwise sit here forever looking
    // authoritative.
    const seeded = new Set(SEEDED_CODES);
    const stale = [...MAPPED_CODES, ...UNMAPPED_SKILL_CODES].filter((code) => !seeded.has(code));

    expect(stale).toEqual([]);
  });

  it('never lists a code as both mapped and unmapped', () => {
    const unmapped = new Set(UNMAPPED_SKILL_CODES);
    expect(MAPPED_CODES.filter((code) => unmapped.has(code))).toEqual([]);
  });

  it('lists each code once', () => {
    expect(new Set(MAPPED_CODES).size).toBe(MAPPED_CODES.length);
    expect(new Set(UNMAPPED_SKILL_CODES).size).toBe(UNMAPPED_SKILL_CODES.length);
  });
});

describe('family ids and operational codes are separate namespaces', () => {
  it('stores no family id in the library skill_id column', () => {
    // D2-B, checked against the data rather than trusted. If a SKILL-* value
    // ever reaches a skill column, the two taxonomy levels have been mixed and
    // related_skill_id has silently become two questions.
    const familyShaped = SEEDED_CODES.filter((code) => /^SKILL-\d+$/i.test(code));
    expect(familyShaped).toEqual([]);
  });

  it('recognises exactly the twelve promoted families', () => {
    expect(SKILL_FAMILY_IDS).toHaveLength(12);
    expect(SKILL_FAMILY_IDS).toContain('SKILL-01');
    expect(SKILL_FAMILY_IDS).toContain('SKILL-12');
    expect(SKILL_FAMILY_NAMES['SKILL-01']).toBe('Stance / Guard / Reset');

    expect(isSkillFamilyId('SKILL-01')).toBe(true);
    expect(isSkillFamilyId('SK-STANCE-01')).toBe(false);
    expect(isSkillFamilyId('SKILL-13')).toBe(false);
  });
});

describe('SKILL-01 expands to exactly the approved six', () => {
  it('holds the owner-approved member set and nothing else', () => {
    // Written out rather than derived. Deriving the expectation from the map
    // would make this a comparison of one literal with itself.
    expect([...memberCodesForFamily('SKILL-01')].sort()).toEqual([
      'SK-GUARD-01',
      'SK-GUARD-02',
      'SK-STANCE-01',
      'SK-STANCE-02',
      'SK-STANCE-03',
      'SK-WT-01',
    ]);
  });

  it('excludes the two codes whose exclusion was a finding', () => {
    // SK-RET-01/02 share the word "reset" with SKILL-01 and mean something
    // else. Named here so a future reader does not "fix" the apparent gap.
    const members = memberCodesForFamily('SKILL-01');
    expect(members).not.toContain('SK-RET-01');
    expect(members).not.toContain('SK-RET-02');
  });

  // Fifteen until slice 5 of SHADOW_IMPROVE_DESIGN section 10 coded seven head_movement drills into
  // SKILL-01 (six SK-STANCE-02, one SK-GUARD-02; lane ALGO-IMPROVE-S5-SKILLCODES), then eleven footwork drills
  // (seven SK-STANCE-01, four SK-STANCE-02; lane ALGO-IMPROVE-S5B-FOOTWORK), then four technical drills
  // (one SK-STANCE-01, three SK-STANCE-02; lane ALGO-IMPROVE-S5C-TECHNICAL), then one tactical drill
  // (SK-STANCE-02; lane ALGO-IMPROVE-S5D-TACTICAL), then fourteen defense drills (six SK-GUARD-01, five
  // SK-STANCE-02, three SK-WT-01; lane ALGO-IMPROVE-S5E-DEFENSE), then five padwork and punch_integration
  // drills (SK-STANCE-02; lane ALGO-IMPROVE-S5F-REST).
  it('covers fifty-seven drills in the shipped library', () => {
    const rows = parseCsv(fs.readFileSync(SEED_CSV, 'utf8'));
    const header = rows[0];
    const skillIdColumn = header.indexOf('skill_id');
    const drillIdColumn = header.indexOf('drill_id');
    const members = new Set(memberCodesForFamily('SKILL-01'));

    const drills = rows
      .slice(1)
      .filter((r) => r.length >= header.length && r[drillIdColumn] !== '')
      .filter((r) => members.has(r[skillIdColumn].trim()));

    expect(drills).toHaveLength(57);
  });
});

/*
  Slice 5 of SHADOW_IMPROVE_DESIGN section 10 gives library drills a skill code, one category per PR.
  Each code is an AI judgment, and the drill's field_labels says so. Three things are held here:
  a drafted code sits in a family (a behaviour name can only sit under a code skillFamilies.ts
  lists, behaviourObservations.ts createBehaviourKey), and the label is whole: its lane's marker,
  the drill's own text, and every established drill under the code the row carries, so a later
  edit of the code cannot keep a label written for another one; and which drill has which code is
  written out, for the drafts and for the 91 codes that were there before.
*/
describe('skill codes drafted for slice 5 (lanes ALGO-IMPROVE-S5-SKILLCODES, -S5B-FOOTWORK, -S5C-TECHNICAL, -S5D-TACTICAL, -S5E-DEFENSE, -S5F-REST)', () => {
  // By the slice's lane names (S5-, S5B-, ...), not the whole marker: a later PR of the slice, in a lane or on a date of
  // its own, is checked too.
  const isS5Draft = (draft: unknown) => typeof draft === 'string' && /^AI draft, lane ALGO-IMPROVE-S5[A-Z]?-[A-Z]+, /.test(draft);
  const read = () => {
    const rows = parseCsv(fs.readFileSync(SEED_CSV, 'utf8'));
    const header = rows[0];
    const at = (name: string) => header.indexOf(name);
    const library = rows.slice(1).filter((r) => r.length >= header.length && r[at('drill_id')] !== '');
    const labelOf = (r: string[]) =>
      (JSON.parse(r[at('field_labels')] || '{}') as Record<string, { draft?: unknown; status?: unknown; sources?: unknown }>).skill_id;
    return { at, library, labelOf };
  };

  // The two tables below read code -> drills and are compared as `drill_id code` pairs, so a drill whose code changes, and
  // two drills that swap codes and labels, fail by name (App Overwatch's ruling on R3211-06, #3211).
  const pairs = (table: Record<string, string[]>) =>
    Object.entries(table).flatMap(([code, ids]) => ids.map((id) => `${id} ${code}`)).sort();

  // The 91 codes the library had before slice 5, in every category. They are what each code means. Written out, so a
  // code given to any other drill in the library with no label is found.
  const ESTABLISHED: Record<string, string[]> = {
    'SK-ANG-01': ['drl_22a255209c1c9b'],
    'SK-BAG-01': ['drl_b755caac79e37e'],
    'SK-BAG-02': ['drl_3c2aad1eb8baa9'],
    'SK-BODY-01': ['drl_5c075cf813c4d8'],
    'SK-COMBO-01': ['drl_3e2e2cb0a54792', 'drl_5c3353db6cc6ab'],
    'SK-COMBO-02': ['drl_3554c55ab8b584'],
    'SK-COMBO-03': ['drl_2d0193a7c52e58', 'drl_4700995bab7b07'],
    'SK-CROSS-01': ['drl_3df01682e604dd', 'drl_45d9662ee44c36'],
    'SK-CTR-01': ['drl_e9d88bb256a70c'],
    'SK-CTR-02': ['drl_c30d15370004ba'],
    'SK-DEF-01': ['drl_2713ad55cfcbf0'],
    'SK-DEF-02': ['drl_badeec66ed769d'],
    'SK-DEF-03': ['drl_464b8ff7d556f9'],
    'SK-DEF-04': ['drl_2268ec918e08c5'],
    'SK-DEF-05': ['drl_f9e5a58017fd10'],
    'SK-DEF-06': ['drl_87d9424cc9f2a3'],
    'SK-DEF-07': ['drl_f0b1aab1457617'],
    'SK-DEF-08': ['drl_480bb9dea67e50'],
    'SK-DIST-01': ['drl_61b0f5ffcdff04'],
    'SK-DIST-02': ['drl_ec1217050c15b0'],
    'SK-DIST-03': ['drl_8c5a8a78b41320'],
    'SK-DRILL-01': ['drl_3c9cf54f121e59'],
    'SK-FEINT-01': ['drl_c8fa1590a8649a'],
    'SK-FILM-01': ['drl_2d85a3b7a132a7'],
    'SK-FILM-02': ['drl_1f5bf3a2ca967b'],
    'SK-FW-01': ['drl_4347e2c1a20806', 'drl_b37c52526817b7'],
    'SK-FW-02': ['drl_1d6e36f12d7c87', 'drl_d79b33ee316e09'],
    'SK-FW-03': ['drl_087353a71f3b4e', 'drl_c339eeabf109d4'],
    'SK-FW-04': ['drl_7f812fecacfee4', 'drl_cae76c934d4067', 'drl_e0428b3066b8c2'],
    'SK-FW-05': ['drl_87f94622479ae5', 'drl_d54f831b93ec55'],
    'SK-FW-06': ['drl_e87143cad096a4', 'drl_ff1c5f67a3635b'],
    'SK-FW-07': ['drl_47e30881c7b416'],
    'SK-GUARD-01': ['drl_7e09f9990ea721', 'drl_d418eb017730d7'],
    'SK-GUARD-02': ['drl_01fa10cd503857', 'drl_f44b6b2f12ba97'],
    'SK-HAND-01': ['drl_39ed71de8c14cd'],
    'SK-HOOK-01': ['drl_0af42a73a6878f', 'drl_1ad44e91b32842'],
    'SK-HOOK-02': ['drl_da603edd55075d'],
    'SK-IN-01': ['drl_9e0e66daf70fed'],
    'SK-IN-02': ['drl_403a46cda65935'],
    'SK-JAB-01': ['drl_160ff16df2a668', 'drl_a8fcfc8f0a4c63'],
    'SK-JAB-02': ['drl_9994cbb4a19315', 'drl_9b6c91030876ae'],
    'SK-JAB-03': ['drl_15847de4920418'],
    'SK-OUT-01': ['drl_08c95a746f83e9', 'drl_0ffe13585e6bdc'],
    'SK-PAD-01': ['drl_111f0a8ae15fc3'],
    'SK-PARTNER-01': ['drl_acf2fe66e284ff'],
    'SK-RET-01': ['drl_a1b0aa882e6719'],
    'SK-RET-02': ['drl_dbde0fe502575d'],
    'SK-REV-01': ['drl_e3362ef055ceff'],
    'SK-REV-02': ['drl_70d70c8e6af657'],
    'SK-RHY-01': ['drl_c16cda24f9fce2'],
    'SK-SAFE-01': ['drl_e1f757f0c3e703'],
    'SK-SAFE-02': ['drl_cb54d49d71c270'],
    'SK-SELF-01': ['drl_1315b52f037c2a'],
    'SK-SHADOW-01': ['drl_e7587c167c1ebd'],
    'SK-SPAR-01': ['drl_31f81811de1b2f'],
    'SK-SPAR-02': ['drl_d305c9e9ba7ddd'],
    'SK-SPAR-03': ['drl_93b8eac77911a2'],
    'SK-SPAR-04': ['drl_367b662564784e'],
    'SK-STANCE-01': ['drl_0485b7a8023ef4', 'drl_9de5719225a39c', 'drl_c256be2f4f5fab'],
    'SK-STANCE-02': ['drl_43da0d1ce221fe', 'drl_7af719b3b85e94', 'drl_e3a1b88c8d90a6'],
    'SK-STANCE-03': ['drl_7908566cc70d14', 'drl_b761c27849920e'],
    'SK-TAC-01': ['drl_81c1dc6ae59852'],
    'SK-TAC-02': ['drl_006134ad264754'],
    'SK-TAC-03': ['drl_225e5d543beb1f'],
    'SK-TAC-04': ['drl_0c72ef57315f70', 'drl_b2fcf989112703'],
    'SK-UPPER-01': ['drl_484dc64b436811'],
    'SK-WT-01': ['drl_105923e88c4fff', 'drl_8590c60fd782a8', 'drl_f98704fda3b068'],
  };

  // The marker of the lane that drafted each category's codes, and the drafts themselves. A later category's PR adds its
  // own line and its own table.
  const MARKERS: Record<string, string> = {
    head_movement: 'AI draft, lane ALGO-IMPROVE-S5-SKILLCODES, 2026-12-29 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
    footwork: 'AI draft, lane ALGO-IMPROVE-S5B-FOOTWORK, 2026-12-30 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
    technical: 'AI draft, lane ALGO-IMPROVE-S5C-TECHNICAL, 2026-12-30 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
    tactical: 'AI draft, lane ALGO-IMPROVE-S5D-TACTICAL, 2026-12-30 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
    defense: 'AI draft, lane ALGO-IMPROVE-S5E-DEFENSE, 2026-12-30 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
    sparring: 'AI draft, lane ALGO-IMPROVE-S5F-REST, 2026-12-31 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
    shadow: 'AI draft, lane ALGO-IMPROVE-S5F-REST, 2026-12-31 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
    film: 'AI draft, lane ALGO-IMPROVE-S5F-REST, 2026-12-31 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
    craft: 'AI draft, lane ALGO-IMPROVE-S5F-REST, 2026-12-31 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
    padwork: 'AI draft, lane ALGO-IMPROVE-S5F-REST, 2026-12-31 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
    punch_integration: 'AI draft, lane ALGO-IMPROVE-S5F-REST, 2026-12-31 (SHADOW_IMPROVE_DESIGN section 10, slice 5; OD-2026-11-15-011)',
  };
  const DRAFTED: Record<string, Record<string, string[]>> = {
    head_movement: {
      'SK-DEF-03': ['drl_18ad51de202998', 'drl_1a52ed01c90646', 'drl_2970403ca76ea3', 'drl_989a9ccf4d20d5',
        'drl_b7fefd1d00bf64', 'drl_bae413a2338d17', 'drl_d21b7f5ad30817', 'drl_d4fcaf8feca2db', 'drl_f2ac7bda9131cb',
        'drl_fb2e0145f160f4'],
      'SK-DEF-04': ['drl_97147e99cea1e7'],
      'SK-DEF-08': ['drl_3137281f565d1e'],
      'SK-GUARD-02': ['drl_16474d27ad2e2b'],
      'SK-STANCE-02': ['drl_2bc36663440bcc', 'drl_56ad4892501e40', 'drl_7a4ff70fc0fe8c', 'drl_93e4dd386a5d09',
        'drl_a00981153c82f6', 'drl_df744af9260a5c'],
    },
    footwork: {
      'SK-COMBO-03': ['drl_8c42877a38946f'],
      'SK-FW-01': ['drl_248b0c4e9b65bb', 'drl_7aa21f53d3f8dd', 'drl_c03f5a5387fef1'],
      'SK-FW-02': ['drl_9bdfbd473dc228'],
      'SK-FW-03': ['drl_3b4912298fcc7d', 'drl_3f49ec223f945f', 'drl_bbf178262859b4', 'drl_bda0f1282cadaf',
        'drl_e1d122595da5f1', 'drl_f0156a0b5388f7'],
      'SK-FW-04': ['drl_9772ebdbf4df1c'],
      'SK-FW-05': ['drl_48f8f22c831619', 'drl_a44542f9c1d9c2', 'drl_b2b68427f3f9d4', 'drl_e27266e197f9b4'],
      'SK-FW-07': ['drl_21471eb3988596', 'drl_6e7f02beb67617', 'drl_9a7d4a896bd9b9', 'drl_b48b377e96a343',
        'drl_fa246bf3c4e076'],
      'SK-OUT-01': ['drl_55ceaa36d2ecec', 'drl_d4f43917646ac7'],
      'SK-STANCE-01': ['drl_166bb3f59507ae', 'drl_65b9bb5fb0ae72', 'drl_79538b5ffad0d9', 'drl_80d84e68fc04c3',
        'drl_a62e2a39fb784b', 'drl_c2ebf0ee081771', 'drl_c4f9950bffb389'],
      'SK-STANCE-02': ['drl_3c101d81e1d371', 'drl_9851444d9d672e', 'drl_a275f9fb6f9811', 'drl_f2ae3305eecbd3'],
    },
    technical: {
      'SK-BODY-01': ['drl_e1fb33d27969c6', 'drl_e6287d27087f43'],
      'SK-COMBO-03': ['drl_45e3aa3d653dec'],
      'SK-CROSS-01': ['drl_28a5de0def862e', 'drl_7288d58dc1ed47', 'drl_fe922e22017bd0'],
      'SK-CTR-02': ['drl_3a97c9c9fe1e9d', 'drl_4b7253cfe8577a', 'drl_a144ad94d6f48d'],
      'SK-DIST-01': ['drl_23835f8d11d82c', 'drl_dd2ea2579a20a3'],
      'SK-FEINT-01': ['drl_094befdb483578'],
      'SK-FW-03': ['drl_4b07e8c1f3c6b1', 'drl_5ff7db8ae359c1'],
      'SK-IN-02': ['drl_e90c6f58aa44eb'],
      'SK-JAB-01': ['drl_73fdc4c1546d8f', 'drl_bd94a18badaf22', 'drl_c5d3ce0676247e'],
      'SK-JAB-02': ['drl_1d6dcdeb8b8013', 'drl_74ec4aa5a0ef22', 'drl_c933404c933b35'],
      'SK-JAB-03': ['drl_29aa8015de9e60'],
      'SK-RHY-01': ['drl_2d52b4641cafa6'],
      'SK-STANCE-01': ['drl_47f8b78c42171a'],
      'SK-STANCE-02': ['drl_4803fcc892043a', 'drl_97a8551d02514a', 'drl_f842afc719f2c6'],
    },
    tactical: {
      'SK-COMBO-03': ['drl_7b3072bdcc91f6', 'drl_930b1bf20b997a', 'drl_d3d85f78276536'],
      'SK-DIST-01': ['drl_04a676403515ae'],
      'SK-FEINT-01': [
        'drl_3dc78e96160ee8', 'drl_5c41d88c641246', 'drl_5e8d1e08db9348', 'drl_659a3e3609094a', 'drl_94ddb11b6696e2',
        'drl_9e2321080691bd'],
      'SK-FW-04': ['drl_81950b7109357f', 'drl_c4b5ebd78d7c93'],
      'SK-RHY-01': ['drl_21a751e31b9c94'],
      'SK-STANCE-02': ['drl_7474ad3b744c34'],
      'SK-TAC-04': ['drl_2e8fe39dcf7746'],
    },
    defense: {
      'SK-BAG-01': ['drl_0b1820269d1cab'],
      'SK-CTR-02': [
        'drl_1e5bca7ee0270c', 'drl_88c64045e530a3', 'drl_b97ad47142a90d', 'drl_c3b5b4d2fd7983',
        'drl_d45a13b4456944',
      ],
      'SK-DEF-03': ['drl_c35acff94e6251'],
      'SK-DEF-04': ['drl_98b7d553578b2f'],
      'SK-DEF-05': ['drl_5483e1e36c7bf1'],
      'SK-DEF-06': ['drl_d3bad3855a66cd'],
      'SK-DEF-07': ['drl_49141fcde606c6'],
      'SK-FW-03': ['drl_75f1fbf4b9b6e7'],
      'SK-FW-05': ['drl_11c347a25d9617'],
      'SK-GUARD-01': [
        'drl_2ae484acae2fb7', 'drl_6bb81739aa4d60', 'drl_89000197ac8ac9', 'drl_a092995ff57bef',
        'drl_bae5f9fe620c2e', 'drl_f06b8bfcc4e803',
      ],
      'SK-STANCE-02': [
        'drl_2e88d61ccab1ed', 'drl_4f85b148d496cc', 'drl_5be76200976f7b', 'drl_7c4bb31c9915ba',
        'drl_8a98f90d1aae77'],
      'SK-WT-01': ['drl_61f70e344129a1', 'drl_6a6ba18e74cd8c', 'drl_c08aba5603edbb'],
    },
    sparring: {
      'SK-COMBO-03': ['drl_e61aed2ffe38b6'],
      'SK-DEF-07': ['drl_96dbaf61d33325'],
      'SK-FW-05': ['drl_51897d282e13dd'],
      'SK-JAB-01': ['drl_d9284ee48844bf'],
    },
    shadow: {
      'SK-HOOK-01': ['drl_47c74661807ae5'],
      'SK-UPPER-01': ['drl_f9bd51a246ea63'],
    },
    film: {
      'SK-FILM-02': ['drl_169e4fb4d3d47c'],
      'SK-SPAR-04': ['drl_d50b21c5fba8cb'],
    },
    craft: {
      'SK-SPAR-04': ['drl_a5db6a80e4690e'],
    },
    padwork: {
      'SK-FEINT-01': ['drl_a0b7be41edc96c', 'drl_cdf4a0da01fbe6', 'drl_ea6069c6667eeb', 'drl_f1d3d0341858b9'],
      'SK-STANCE-02': ['drl_2bb0239b1feb98', 'drl_85801e46148875', 'drl_8a53a7fe52bfd9'],
    },
    punch_integration: {
      'SK-STANCE-02': ['drl_3e601393f0859c', 'drl_6a469dc081920c'],
    },
  };

  it('the 91 established drills keep their codes, and no other drill in the library has a code without the slice-5 label', () => {
    const { at, library, labelOf } = read();
    const unlabelled = library.filter((r) => r[at('skill_id')] !== '' && !isS5Draft(labelOf(r)?.draft));
    expect(unlabelled.map((r) => `${r[at('drill_id')]} ${r[at('skill_id')]}`).sort()).toEqual(pairs(ESTABLISHED));
    expect(unlabelled).toHaveLength(91);
  });

  it('each drill drafted in slice 5 has the code it was given, and no other drill has the label', () => {
    const { at, library, labelOf } = read();
    const drafted: Record<string, string[]> = {};
    for (const r of library) {
      if (!isS5Draft(labelOf(r)?.draft)) continue;
      (drafted[r[at('category')]] ??= []).push(`${r[at('drill_id')]} ${r[at('skill_id')]}`);
    }
    for (const category of Object.keys(drafted)) drafted[category].sort();
    expect(drafted).toEqual(Object.fromEntries(Object.entries(DRAFTED).map(([category, table]) => [category, pairs(table)])));
  });

  it('each drill it coded carries a family code, labelled as its lane\'s AI draft, from its own text and every established drill under the code', () => {
    const { at, library, labelOf } = read();
    // Every category's drafts, the ones DRAFTED names.
    const drafted = library.filter((r) => isS5Draft(labelOf(r)?.draft));
    expect(drafted.length).toBeGreaterThan(0);

    const problems: string[] = [];
    for (const r of drafted) {
      const id = r[at('drill_id')];
      const code = r[at('skill_id')];
      const label = labelOf(r)!;
      if (!MAPPED_CODES.includes(code)) problems.push(`${id}: ${code || '(blank)'} is in no family`);
      // Exactly these three keys (D-01 on #3215): nothing else, such as a confirmed_by, sits in a draft label.
      const keys = Object.keys(label).sort().join(' ');
      if (keys !== 'draft sources status') problems.push(`${id}: label keys ${keys}`);
      if (label.status !== 'INFERRED') problems.push(`${id}: status ${JSON.stringify(label.status)}`);
      if (label.draft !== MARKERS[r[at('category')]]) problems.push(`${id}: ${r[at('category')]} drill marked ${JSON.stringify(label.draft)}`);
      // The whole list (R3215-06): the drill's own text, then every established drill that carries the code, by its name in
      // the library and in the library's order, and nothing else, so never another draft of this slice.
      const established = library.filter((d) => d[at('skill_id')] === code && !isS5Draft(labelOf(d)?.draft));
      if (established.length === 0) problems.push(`${id}: no established drill carries ${code || '(blank)'}`);
      const expected = [
        "this drill's own target_behavior, purpose and exit_condition",
        `${code} as the library drills already under it use it: ${established.map((d) => `${d[at('drill_id')]} (${d[at('name')]})`).join('; ')}`,
      ];
      if (JSON.stringify(label.sources) !== JSON.stringify(expected)) {
        problems.push(`${id}: sources ${JSON.stringify(label.sources)}, expected ${JSON.stringify(expected)}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('the coach\'s drill screen reads each code it drafted as an AI draft (R3190-01)', () => {
    // drillFieldDrafts is the reader behind the mark on the Skill line (DrillDetail.tsx).
    const { at, library, labelOf } = read();
    const drafted = library.filter((r) => isS5Draft(labelOf(r)?.draft));
    expect(drafted.length).toBeGreaterThan(0);
    const unmarked = drafted.filter((r) => drillFieldDrafts(JSON.parse(r[at('field_labels')])).skill_id !== true);
    expect(unmarked.map((r) => r[at('drill_id')])).toEqual([]);
  });
});

describe('SKILL-02..SKILL-12 expand to the list Jason approved on 2026-10-05', () => {
  // Written out rather than derived, for the same reason as SKILL-01 above.
  // Approved as drafted, AskUserQuestion toolu_01MYKQUdWWwaWnpRAyXej5Cp.
  const APPROVED: Record<Exclude<SkillFamilyId, 'SKILL-01'>, string[]> = {
    'SKILL-02': ['SK-DIST-01', 'SK-DIST-02', 'SK-DIST-03', 'SK-JAB-01', 'SK-JAB-02', 'SK-JAB-03'],
    'SKILL-03': ['SK-CROSS-01', 'SK-CTR-01'],
    'SKILL-04': ['SK-HOOK-01', 'SK-HOOK-02'],
    'SKILL-05': ['SK-IN-01', 'SK-IN-02', 'SK-UPPER-01'],
    'SKILL-06': [
      'SK-CTR-02',
      'SK-DEF-01',
      'SK-DEF-02',
      'SK-DEF-03',
      'SK-DEF-04',
      'SK-DEF-05',
      'SK-DEF-06',
      'SK-DEF-07',
      'SK-DEF-08',
    ],
    'SKILL-07': [
      'SK-ANG-01',
      'SK-COMBO-03',
      'SK-FW-01',
      'SK-FW-02',
      'SK-FW-03',
      'SK-FW-04',
      'SK-FW-05',
      'SK-FW-06',
      'SK-OUT-01',
      'SK-TAC-02',
    ],
    'SKILL-08': ['SK-TAC-01', 'SK-TAC-04'],
    'SKILL-09': ['SK-FEINT-01', 'SK-RHY-01'],
    'SKILL-10': ['SK-BODY-01'],
    'SKILL-11': ['SK-BAG-01', 'SK-FW-07'],
    'SKILL-12': ['SK-FILM-01', 'SK-FILM-02', 'SK-SELF-01', 'SK-SPAR-04'],
  };

  it.each(Object.entries(APPROVED))('%s holds exactly its approved codes', (familyId, codes) => {
    expect([...memberCodesForFamily(familyId)].sort()).toEqual(codes);
  });

  it('leaves exactly the eighteen approved codes unmapped', () => {
    expect([...UNMAPPED_SKILL_CODES].sort()).toEqual([
      'SK-BAG-02',
      'SK-COMBO-01',
      'SK-COMBO-02',
      'SK-DRILL-01',
      'SK-HAND-01',
      'SK-PAD-01',
      'SK-PARTNER-01',
      'SK-RET-01',
      'SK-RET-02',
      'SK-REV-01',
      'SK-REV-02',
      'SK-SAFE-01',
      'SK-SAFE-02',
      'SK-SHADOW-01',
      'SK-SPAR-01',
      'SK-SPAR-02',
      'SK-SPAR-03',
      'SK-TAC-03',
    ]);
  });

  it('gives every family at least one drill in the shipped library', () => {
    // A family whose codes all exist but match no drill would show an empty
    // shelf, which is the failure memberCodesForFamily refuses to produce.
    const seeded = new Set(SEEDED_CODES);
    for (const id of SKILL_FAMILY_IDS) {
      expect(memberCodesForFamily(id).some((code) => seeded.has(code))).toBe(true);
    }
  });
});

describe('a new skill code is added by one line, and cannot arrive silently', () => {
  // Jason's condition on the 2026-10-05 approval: "we ill need to make sure we
  // can add to as moreskills become available". The test above that accounts
  // for every seeded code is what makes adding safe; these pin that it works
  // in both directions for a code that does not exist yet.
  const unaccounted = (seeded: string[], crosswalk: Record<string, readonly string[]>, unmapped: readonly string[]) => {
    const known = new Set([...Object.values(crosswalk).flat(), ...unmapped]);
    return seeded.filter((code) => !known.has(code));
  };

  it('flags a new seed code that nobody has placed', () => {
    expect(unaccounted([...SEEDED_CODES, 'SK-NEW-01'], { ...FAMILY_MEMBER_CODES } as Record<string, readonly string[]>, UNMAPPED_SKILL_CODES))
      .toEqual(['SK-NEW-01']);
  });

  it('accepts it once it is added to a family list, and expands it', () => {
    const extended = {
      ...FAMILY_MEMBER_CODES,
      'SKILL-04': [...(FAMILY_MEMBER_CODES['SKILL-04'] ?? []), 'SK-NEW-01'],
    };
    expect(unaccounted([...SEEDED_CODES, 'SK-NEW-01'], extended as Record<string, readonly string[]>, UNMAPPED_SKILL_CODES))
      .toEqual([]);
    expect(memberCodesForFamily('SKILL-04', extended)).toContain('SK-NEW-01');
  });
});

describe('an unexpandable family refuses instead of returning nothing', () => {
  it('reconciles all twelve families today', () => {
    expect(SKILL_FAMILY_IDS.filter((id) => !FAMILY_MEMBER_CODES[id])).toEqual([]);
  });

  it('refuses a family that is real but has no crosswalk', () => {
    // THE CASE THAT MATTERS MOST. An empty array here would reach the caller as
    // an empty drill list, which reads as "this family has no drills" and is
    // false. No family is in this state today, so the guard is exercised
    // against a crosswalk with SKILL-07 withdrawn.
    const withoutSeven = { ...FAMILY_MEMBER_CODES };
    delete withoutSeven['SKILL-07'];
    expect(() => memberCodesForFamily('SKILL-07', withoutSeven)).toThrow(/no approved code crosswalk yet/);

    try {
      memberCodesForFamily('SKILL-07', withoutSeven);
      throw new Error('expected memberCodesForFamily to throw');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('SKILL_FAMILY_NOT_RECONCILED');
      expect((error as { status?: number }).status).toBe(400);
    }
  });

  it('refuses an id that is not a family at all, and says so differently', () => {
    // Distinct from the case above: "you named a non-family" is not the same
    // problem as "that family is not mapped yet", and a caller correcting the
    // request needs to know which one they hit.
    expect(() => memberCodesForFamily('SK-STANCE-01')).toThrow(/Unknown skill family/);

    try {
      memberCodesForFamily('SKILL-99');
      throw new Error('expected memberCodesForFamily to throw');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('UNKNOWN_SKILL_FAMILY');
      expect((error as { status?: number }).status).toBe(400);
    }
  });
});

describe('SKILL_FAMILY_PREREQUISITES', () => {
  /*
    Pinned to the Prerequisites column of the Skill_Index sheet in
    00_MASTER_SKILL_REGISTRY.xlsx, as read 2026-10-03 and confirmed by Jason
    as the D1-A source the same day. A change here is a change to which skill
    an athlete is told comes first, and must arrive as a deliberate edit to
    this table, not a side effect.
  */
  test('matches the registry, family by family', () => {
    expect(SKILL_FAMILY_PREREQUISITES).toEqual({
      'SKILL-01': { kind: 'families', families: [] },
      'SKILL-02': { kind: 'families', families: ['SKILL-01'] },
      'SKILL-03': { kind: 'families', families: ['SKILL-01', 'SKILL-02'] },
      'SKILL-04': { kind: 'families', families: ['SKILL-01'] },
      'SKILL-05': { kind: 'families', families: ['SKILL-01', 'SKILL-03', 'SKILL-04'] },
      'SKILL-06': { kind: 'families', families: ['SKILL-01'] },
      'SKILL-07': { kind: 'families', families: ['SKILL-01', 'SKILL-02'] },
      'SKILL-08': { kind: 'families', families: ['SKILL-01', 'SKILL-02'] },
      'SKILL-09': { kind: 'families', families: ['SKILL-02', 'SKILL-08'] },
      'SKILL-10': { kind: 'families', families: ['SKILL-01', 'SKILL-02', 'SKILL-03', 'SKILL-04', 'SKILL-05'] },
      'SKILL-11': { kind: 'across_all', registryText: 'core skills seeded' },
      'SKILL-12': { kind: 'across_all', registryText: 'registry + film inputs' },
    });
  });

  test('every family has an entry and no family needs itself', () => {
    for (const id of SKILL_FAMILY_IDS) {
      const entry = SKILL_FAMILY_PREREQUISITES[id];
      expect(entry).toBeDefined();
      if (entry.kind === 'families') {
        expect(entry.families).not.toContain(id);
        for (const p of entry.families) expect(isSkillFamilyId(p)).toBe(true);
      }
    }
  });
});
