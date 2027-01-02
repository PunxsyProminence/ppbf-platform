import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from './contentImport/csv';

// R7: the drafted "Move on when" (exit_condition) and "If it breaks" (correction_path) cells of the drill
// library (OD-2026-11-29-002 R7 Q1 to Q5; OD-2026-11-15-011; plan docs/content-review/r7-drill-exit-correction/R7_PLAN.md).
// Pinned from the committed CSV alone, one group per PR:
//
//   1. The 19 owner-written drills keep their 24 written cells byte for byte (hashes taken from main).
//   2. Every drill in a merged group has both cells written; a cell that is not an owner cell is a draft and says so
//      in field_labels (the R7 `draft` marker, status INFERRED with sources or UNVERIFIED with none, no approval source).
//   3. Drafted "Move on when" text never unlocks contact, a round count, or an age or calendar gate; it names level B
//      and says the count is the coach's to change (Q5 A); warm-up, cool-down and mobility drills open "Done when:" (Q3 A).
//   4. Drafted "If it breaks" text for a drill at conditioned contact or above opens with the stop.
//   5. Row count, names, contact levels and requires_coach_authorization are as on main.

const DRAFT_MARK = 'AI draft, lane R7, 2026-11-30 (OD-2026-11-29-002 R7 Q1; OD-2026-11-15-011)';
// Lane N72 batches 3 and 2 (2026-12-17; App Overwatch's answer A on #2833): its 68 + 77 drills meet R7's shape in full
// and carry N72's own draft mark instead of R7's. They are found by that mark and pinned by count and an id fingerprint.
const N72_DRILL_MARK = 'AI draft, lane N72 (written by ChatGPT, applied and checked by Claude), 2026-12-16 (OD-2026-11-19-030; OD-2026-11-20-001 OW27-09; OD-2026-11-15-011)';
const N72_COUNT = 68 + 77;
const N72_IDS_SHA = '15d22da4ad191bf9';
// Lane BT-1 (2026-12-17; App Overwatch's answer A on BT-1 and #2833): its 12 drills meet R7's shape in full.
// Only the row count and the draft mark change; the new ids are pinned by count and fingerprint.
const BT_DRILL_MARK = 'AI draft, lane BT, 2026-12-16 (OD-2026-11-19-030; OD-2026-11-20-001 OW27-09; OD-2026-09-18-001; BT-RULINGS-1 R12; OD-2026-11-15-011)';
const BT_COUNT = 12;
const BT_IDS_SHA = '5c9683a3fb7f074f';
// Lane CAMP-1 (2026-12-17; App Overwatch's answer A on CAMP-1 and #2833): its 28 drills meet R7's shape in full.
// Only the row count and the draft mark change; the new ids are pinned by count and fingerprint.
const CAMP_DRILL_MARK = 'AI draft, camp lane, 2026-12-16 (OD-2026-11-19-030; OD-2026-11-20-001 OW27-09; OD-2026-09-18-001; BT-RULINGS-1 R12; CAMP-RULINGS-1 round 3)';
const CAMP_COUNT = 28;
const CAMP_IDS_SHA = 'c5e395182e9b908e';
const APPROVAL = /^Jason \d{4}-\d{2}-\d{2} \(OD-/;
const LIBRARY = path.resolve(__dirname, '../../../seed-data/drill-library/seed_drill_library.csv');
const COACH_SENTENCE = "The count is a suggestion for the coach to change.";

/** Groups merged so far (R7_PLAN.md section 2); each later PR adds its name. */
const DONE_GROUPS = ['r7-2', 'r7-3', 'r7-4', 'r7-5'] as const;

/** The owner-written cells on main before R7: drill id -> column -> first 16 hex of sha256 of the cell. */
const OWNER: Record<string, Record<string, string>> = {
  "drl_094a6c7e0ee5f2": {
    "exit_condition": "cd55b6f27306ee7a"
  },
  "drl_14eeed32358d0a": {
    "exit_condition": "22d317206d5aeb25"
  },
  "drl_399d6a9854ebc4": {
    "exit_condition": "f9dfb37ebffa503e"
  },
  "drl_3b1ec1fb7207bc": {
    "exit_condition": "020e90e0361e5bcf",
    "correction_path": "c22db639ce33007c"
  },
  "drl_4698397d9a30a6": {
    "exit_condition": "3ec320421911fc74",
    "correction_path": "9d00c750e8f9167f"
  },
  "drl_631ca619421980": {
    "exit_condition": "23fbf594399b6a7a"
  },
  "drl_81950b7109357f": {
    "exit_condition": "37d63177dd95d36f",
    "correction_path": "ff334ac9a01c7f00"
  },
  "drl_81a64caa3bbf52": {
    "exit_condition": "1f2b505e9ebbd30c"
  },
  "drl_9e2321080691bd": {
    "exit_condition": "f13a8cda87811799"
  },
  "drl_cff7d38654e1ca": {
    "exit_condition": "a9de2a61887602f6"
  },
  "drl_d19b5fad4e54b0": {
    "exit_condition": "8f11c86823348d93"
  },
  "drl_d48de12ba7bd0c": {
    "exit_condition": "9d057d6192c6a4bc",
    "correction_path": "68599ecd0b30363f"
  },
  "drl_d6f7d5926df898": {
    "correction_path": "b8df53de808dd5e4"
  },
  "drl_dcc881eb38f12e": {
    "exit_condition": "e68245fdc9d0b7ce"
  },
  "drl_e6442ec28937a7": {
    "exit_condition": "94f6a5eaa9558b2a"
  },
  "drl_e8f8769a5c0832": {
    "correction_path": "b1bc90b50bc84575"
  },
  "drl_e90c6f58aa44eb": {
    "exit_condition": "5a69f54dc6b7b860"
  },
  "drl_f842afc719f2c6": {
    "exit_condition": "4d7d73d5d94b85f0"
  },
  "drl_ff0b0e297519b0": {
    "exit_condition": "ab297cb946f8133f",
    "correction_path": "9dc07fe38d7be882"
  }
};
/** Owner drills with both cells written; they belong to no R7 group. */
const COMPLETE = new Set(['drl_3b1ec1fb7207bc', 'drl_4698397d9a30a6', 'drl_81950b7109357f', 'drl_d48de12ba7bd0c', 'drl_ff0b0e297519b0']);
/** sha256 (first 16 hex) of "id|name|contact_level|requires_coach_authorization" lines on main. */
const IDENTITY_HASH = '7c20c5379a9347e8';

type Row = Record<string, string>;
type Label = { status?: unknown; sources?: unknown; draft?: unknown };

const table = readCsv(fs.readFileSync(LIBRARY, 'utf8'));
expect(table.problems).toEqual([]);
const rows: Row[] = table.records.map(({ cells }) => Object.fromEntries(table.header.map((name, i) => [name, cells[i] ?? ''])));
const btIds = new Set(
  rows
    .filter((row) => row.field_labels !== '')
    .filter((row) => Object.values(JSON.parse(row.field_labels) as Record<string, Label>).some((label) => label?.draft === BT_DRILL_MARK))
    .map((row) => row.drill_id),
);
const campIds = new Set(
  rows
    .filter((row) => row.field_labels !== '')
    .filter((row) => Object.values(JSON.parse(row.field_labels) as Record<string, Label>).some((label) => label?.draft === CAMP_DRILL_MARK))
    .map((row) => row.drill_id),
);
const n72Ids = new Set(
  rows
    .filter((row) => row.field_labels !== '')
    .filter((row) => Object.values(JSON.parse(row.field_labels) as Record<string, Label>).some((label) => label?.draft === N72_DRILL_MARK))
    .map((row) => row.drill_id),
);
function childRows(file: string): Row[] {
  const child = readCsv(fs.readFileSync(path.join(path.dirname(LIBRARY), file), 'utf8'));
  expect(child.problems).toEqual([]);
  return child.records.map(({ cells }) => Object.fromEntries(child.header.map((name, i) => [name, cells[i] ?? ''])));
}
const stopRulesOf = new Map<string, Row[]>();
for (const rule of childRows('seed_drill_stop_rules.csv')) stopRulesOf.set(rule.drill_id, [...(stopRulesOf.get(rule.drill_id) ?? []), rule]);
const cuesOf = new Map<string, string[]>();
for (const cue of childRows('seed_drill_cues.csv')) cuesOf.set(cue.drill_id, [...(cuesOf.get(cue.drill_id) ?? []), cue.cue_text]);
/** Everything the drill itself says at its three levels and in its stop rules: a word the draft quotes must be among it or be one of its cues. */
const levelTextOf = new Map<string, string>();
for (const level of childRows('seed_drill_scale_levels.csv')) {
  levelTextOf.set(level.drill_id, `${levelTextOf.get(level.drill_id) ?? ''} ${level.demand_description} ${level.constraint_applied} ${level.coach_watch_point}`.toLowerCase());
}
/** The partner, feeder or contact drills: their path opens with the stop (3.7 point 6; reviewers' finding on R7-2). */
const opensWithStop = (row: Row) =>
  row.contact_level !== 'none' || (stopRulesOf.get(row.drill_id) ?? []).some((rule) => /\bpair\b|\bfeeder\b|\bpartner\b|\bfeeds?\b/i.test(rule.condition_text));
const ownTextOf = (row: Row) =>
  [row.purpose, row.execution, row.what_good_looks_like, row.what_bad_looks_like, row.common_errors, row.corrections, ...(stopRulesOf.get(row.drill_id) ?? []).map((rule) => rule.condition_text)].join(' ').toLowerCase();
const sha = (value: string) => crypto.createHash('sha256').update(value).digest('hex').slice(0, 16);

const isFt1 = (row: Row) => row.stage_keys.split('|').includes('FT1');
const isContactTier = (row: Row) => ['conditioned', 'controlled_sparring', 'open_sparring'].includes(row.contact_level);
const isContactOrYouth = (row: Row) => isContactTier(row) || /\bY[1-5]\b/.test(row.stage_keys) || row.content_class.toLowerCase().includes('youth');
const isWarmCoolMobility = (row: Row) => ['warmup', 'cooldown', 'mobility'].includes(row.category);

function groupRows(name: (typeof DONE_GROUPS)[number]): Row[] {
  const rest = rows.filter((row) => !isFt1(row) && !isContactOrYouth(row) && !COMPLETE.has(row.drill_id));
  const boxing = rest.filter((row) => row.discipline === 'boxing');
  const other = rest.filter((row) => row.discipline !== 'boxing');
  switch (name) {
    case 'r7-2': return rows.filter(isFt1);
    case 'r7-3': return rows.filter((row) => !isFt1(row) && isContactOrYouth(row) && !COMPLETE.has(row.drill_id));
    case 'r7-4': return boxing.slice(0, 139);
    case 'r7-5': return [...boxing.slice(139), ...other];
    default: return [...boxing, ...other];
  }
}

const drafted = (row: Row, column: 'exit_condition' | 'correction_path') => !OWNER[row.drill_id]?.[column];
const doneRows = DONE_GROUPS.flatMap((name) => groupRows(name));

describe('R7 drafted exit conditions and correction paths', () => {
  it('keeps the 19 owner-written drills\' 24 written cells byte for byte', () => {
    const byId = new Map(rows.map((row) => [row.drill_id, row]));
    let checked = 0;
    for (const [id, cells] of Object.entries(OWNER)) {
      for (const [column, hash] of Object.entries(cells)) {
        expect(sha(byId.get(id)?.[column] ?? '')).toBe(hash);
        checked += 1;
      }
    }
    expect(checked).toBe(24);
  });

  it('leaves the row count, names, contact levels and coach-authorization flags of the 583 drills before lanes N72, BT-1 and CAMP-1 as on main, and pins the three new sets of ids', () => {
    expect(rows).toHaveLength(583 + N72_COUNT + BT_COUNT + CAMP_COUNT);
    expect(n72Ids.size).toBe(N72_COUNT);
    expect(sha([...n72Ids].sort().join('\n'))).toBe(N72_IDS_SHA);
    expect(btIds.size).toBe(BT_COUNT);
    expect(sha([...btIds].sort().join('\n'))).toBe(BT_IDS_SHA);
    expect(campIds.size).toBe(CAMP_COUNT);
    expect(sha([...campIds].sort().join('\n'))).toBe(CAMP_IDS_SHA);
    const identity = rows.filter((row) => !n72Ids.has(row.drill_id) && !btIds.has(row.drill_id) && !campIds.has(row.drill_id)).map((row) => `${row.drill_id}|${row.name}|${row.contact_level}|${row.requires_coach_authorization}`).join('\n');
    expect(sha(identity)).toBe(IDENTITY_HASH);
  });

  it('writes both cells for every drill in the merged groups', () => {
    expect(doneRows.length).toBeGreaterThan(0);
    for (const row of doneRows) {
      expect({ id: row.drill_id, exit: row.exit_condition.trim() !== '' }).toEqual({ id: row.drill_id, exit: true });
      expect({ id: row.drill_id, fix: row.correction_path.trim() !== '' }).toEqual({ id: row.drill_id, fix: true });
    }
  });

  it('labels every drafted cell as an AI draft: INFERRED with sources or UNVERIFIED with none, never an approval', () => {
    for (const row of doneRows) {
      const labels = JSON.parse(row.field_labels) as Record<string, Label>;
      for (const column of ['exit_condition', 'correction_path'] as const) {
        if (!drafted(row, column)) continue;
        const label = labels[column];
        expect({ id: row.drill_id, column, has: label !== undefined }).toEqual({ id: row.drill_id, column, has: true });
        // Lane CONTENT-FIX-7 rewrote the correction path of one lane N72 drill, so its mark is its own (App Overwatch on #3263, item 12).
        if (row.drill_id === 'drl_5f0863db9b8293' && column === 'correction_path') expect(label.draft).toMatch(/^AI draft, lane CONTENT-FIX-7, 2027-01-02 /);
        // Lane CONTENT-FIX-9 rewrote both cells of its drills (contentFix9.test.ts pins which) and its label names the mark of the text it replaced.
        else if (/^AI draft, lane CONTENT-FIX-9, 2027-01-02 /.test(String(label.draft ?? ''))) {
          const before = campIds.has(row.drill_id) ? CAMP_DRILL_MARK : btIds.has(row.drill_id) ? BT_DRILL_MARK : n72Ids.has(row.drill_id) ? N72_DRILL_MARK : DRAFT_MARK;
          expect(String((label as { basis?: unknown }).basis)).toContain(`the text it replaces was marked: ${before}`);
        } else expect(label.draft).toBe(campIds.has(row.drill_id) ? CAMP_DRILL_MARK : btIds.has(row.drill_id) ? BT_DRILL_MARK : n72Ids.has(row.drill_id) ? N72_DRILL_MARK : DRAFT_MARK);
        expect(['INFERRED', 'UNVERIFIED']).toContain(label.status);
        const sources = label.sources as string[];
        if (label.status === 'INFERRED') expect(sources.length).toBeGreaterThan(0);
        else expect(sources).toEqual([]);
        for (const source of sources) expect(source).not.toMatch(APPROVAL);
      }
    }
  });

  it('never gives an owner-written cell a draft label', () => {
    for (const row of doneRows) {
      const labels = row.field_labels ? (JSON.parse(row.field_labels) as Record<string, Label>) : {};
      for (const column of ['exit_condition', 'correction_path'] as const) {
        if (drafted(row, column)) continue;
        expect(labels[column]?.draft).toBeUndefined();
      }
    }
  });

  it('drafted "Move on when" text names level B, leaves out the line that the count is the coach\'s to change (Jason, 2027-01-02), and unlocks no contact, round count, age or calendar gate', () => {
    for (const row of doneRows) {
      if (!drafted(row, 'exit_condition')) continue;
      const text = row.exit_condition;
      const id = row.drill_id;
      if (isWarmCoolMobility(row)) {
        expect({ id, ok: text.startsWith('Done when:') }).toEqual({ id, ok: true });
      } else {
        expect({ id, ok: /\blevel B\b/.test(text) }).toEqual({ id, ok: true });
        expect({ id, ok: !text.includes(COACH_SENTENCE) }).toEqual({ id, ok: true });
        expect({ id, ok: text.includes('Level C is a separate coach decision; it is not the next step after this count, and this count does not unlock it.') }).toEqual({ id, ok: true });
      }
      expect({ id, hit: /\b(live work|more contact|heavier contact|harder contact|step up to spar\w*|add(?:ing)? (?:contact|sparring))\b/i.exec(text)?.[0] }).toEqual({ id, hit: undefined });
      expect({ id, hit: /\b(weeks?|months?|years?|age)\b/i.exec(text)?.[0] }).toEqual({ id, hit: undefined });
      expect({ id, hit: /\b(\d+|one|two|three|four|five|six)\s+(full\s+)?rounds?\b/i.exec(text)?.[0] }).toEqual({ id, hit: undefined });
      expect(text.length).toBeLessThanOrEqual(640);
    }
  });

  it('drafted "If it breaks" text is numbered, each line ends with a full stop, cites only stop rules and cues the drill has, and opens with the stop on a contact, partner or feeder drill', () => {
    for (const row of doneRows) {
      if (!drafted(row, 'correction_path')) continue;
      const lines = row.correction_path.split('\n');
      const id = row.drill_id;
      expect({ id, ok: lines.every((line, i) => line.startsWith(`${i + 1}. `)) }).toEqual({ id, ok: true });
      expect({ id, ok: lines.every((line) => /[.]['"\u201d]?$/.test(line)) }).toEqual({ id, ok: true });
      expect({ id, nested: /\([^()]*\(/.test(row.correction_path) }).toEqual({ id, nested: false });
      // (The warm-up, cool-down and mobility drills have their own two-line shape; a "pair" of exercises is not a partner.)
      if (opensWithStop(row) && !isWarmCoolMobility(row)) expect({ id, ok: lines[0].startsWith('1. Stop first:') }).toEqual({ id, ok: true });
      const ownRules = new Set((stopRulesOf.get(id) ?? []).map((rule) => rule.ordinal));
      for (const [, numbers] of row.correction_path.matchAll(/stop rules? ([\d, and]+)/gi)) {
        for (const number of numbers.match(/\d+/g) ?? []) expect({ id, number, exists: ownRules.has(number) }).toEqual({ id, number, exists: true });
      }
      const cited = new Set([...row.correction_path.matchAll(/stop rules? ([\d, and]+)/gi)].flatMap(([, numbers]) => numbers.match(/\d+/g) ?? []));
      if (!isWarmCoolMobility(row)) for (const number of ownRules) expect({ id, number, cited: cited.has(number) }).toEqual({ id, number, cited: true });
      // Stop rules that stop the work at once (no "one cue first" condition) are quoted on line 1; conditional ones may follow a fix.
      const conditional = /one (?:cue|reminder|brief|short|correction)|does not (?:fix|change|bring|stop|settle)|not fix|reset does not/i;
      if (!isWarmCoolMobility(row) && lines[0].startsWith('1. Stop first:')) {
        for (const rule of stopRulesOf.get(id) ?? []) {
          if (!conditional.test(rule.condition_text)) expect({ id, rule: rule.ordinal, onLine1: lines[0].includes(`(stop rule ${rule.ordinal})`) }).toEqual({ id, rule: rule.ordinal, onLine1: true });
        }
      }
      // From R7-3 on, a contact drill (any contact level above none; the 14 light-technical FT1 drills of R7-2 predate this rule) quotes every one of its stop rules on line 1, conditions kept (3.7 point 6).
      if (!isWarmCoolMobility(row) && row.contact_level !== 'none' && !isFt1(row)) {
        for (const rule of stopRulesOf.get(id) ?? []) expect({ id, rule: rule.ordinal, onLine1: lines[0].includes(`(stop rule ${rule.ordinal})`) }).toEqual({ id, rule: rule.ordinal, onLine1: true });
      }
      for (const [, quoted] of row.correction_path.matchAll(/"([^"]+)"/g)) {
        const bare = (text: string) => text.replace(/^"|"$/g, '').replace(/[.]$/, '');
        const own = (cuesOf.get(id) ?? []).some((cue) => bare(cue) === bare(quoted)) || (levelTextOf.get(id) ?? '').includes(quoted.toLowerCase()) || ownTextOf(row).includes(quoted.toLowerCase());
        expect({ id, quoted, isCueOrOwnWord: own }).toEqual({ id, quoted, isCueOrOwnWord: true });
      }
      if (!isWarmCoolMobility(row)) expect(lines[lines.length - 1]).toBe(`${lines.length}. When the coach sees the Move on when points at level A on 3 in a row (the coach can change that count), the coach decides about going back to level B.`);
      expect(row.correction_path.length).toBeLessThanOrEqual(1500);
    }
  });

  it('a drafted "Move on when" for a contact, youth or partner drill says level C adds no contact', () => {
    for (const row of doneRows) {
      if (!drafted(row, 'exit_condition') || isWarmCoolMobility(row)) continue;
      if (isContactOrYouth(row) || row.contact_level !== 'none') expect({ id: row.drill_id, ok: /\bno (extra effort or )?contact\b/i.test(row.exit_condition) }).toEqual({ id: row.drill_id, ok: true });
    }
  });

  it('puts the head-contact stop from the drill\'s own corrections on line 1 of the ten drills that have one', () => {
    // R7-3's review found five; Codex found the sixth on #2295 (the open-sparring drill whose own text says "Coach stops the session on sight of any head-blow stoppage criteria").
    const HEAD_CONTACT_DRILLS: Record<string, string> = {
      drl_c30d15370004ba: 'Stop the drill immediately on any head contact',
      drl_403a46cda65935: 'If a head clashes or an accidental blow lands during a failed break',
      drl_31f81811de1b2f: 'If a boxer takes a blow to the head or the session gets stopped for that reason',
      drl_d305c9e9ba7ddd: 'Coach applies the concussion protocol',
      drl_8c5a8a78b41320: 'Coach pulls either athlete and reassigns the pairing',
      drl_0c72ef57315f70: "If the partner's disorder tips into unintended head contact, coach stops the drill immediately and follows the standard head-contact suspension protocol before any restart.",
      drl_5c075cf813c4d8: 'If heads clash during the level change, coach stops the drill immediately. Any sign of a head injury ends training for the day.',
      drl_e1f757f0c3e703: 'Stop the drill outright and reset both athletes to neutral before any contact work is allowed to start or continue.',
      drl_acf2fe66e284ff: 'Coach stops the pair on the spot and resets both to standing still, hands down.',
      drl_93b8eac77911a2: 'Coach stops the session on sight of any head-blow stoppage criteria. Any sign of a head injury ends training for the day, and that boxer returns only through the medical return steps. Coach removes a suspended boxer from all sparring for the full suspension period',
    };
    const byId = new Map(rows.map((row) => [row.drill_id, row]));
    for (const [id, sentence] of Object.entries(HEAD_CONTACT_DRILLS)) {
      const row = byId.get(id);
      expect({ id, inOwnCorrections: (row?.corrections ?? '').replace(/\s+/g, ' ').includes(sentence.split('. ')[0].replace(/[.]$/, '')) }).toEqual({ id, inOwnCorrections: true });
      expect({ id, onLine1: (row?.correction_path ?? '').split('\n')[0].includes(sentence) }).toEqual({ id, onLine1: true });
    }
  });

  it('does not say "no word or prompt from the coach" where the drill\'s own stimulus is the coach\'s call or count', () => {
    // Codex on #2298 (Step-Drag on Call): a call-driven drill cannot be passed "with no word or prompt from the coach".
    const call = /\b(on call|on the call|on (?:a|the) (?:coach'?s? )?(?:call|cue|signal)|(?:coach|partner|feeder|athlete|boxer|assistant)(?:'s)?\s+(?:calls?|called|calling|cues?|signals?|shouts?|counts?)\b|called|calls? (?:out|the|a|each|an|it)\b|call-?and-?response|react(?:s|ing)? to (?:a |the )?(?:call|cue|signal))/i;
    for (const row of doneRows) {
      if (!drafted(row, 'exit_condition')) continue;
      const own = [row.name, row.execution, row.purpose, ...(cuesOf.get(row.drill_id) ?? [])].join(' ');
      if (call.test(own)) expect({ id: row.drill_id, ok: !row.exit_condition.includes('with no word or prompt from the coach') }).toEqual({ id: row.drill_id, ok: true });
    }
  });
});
