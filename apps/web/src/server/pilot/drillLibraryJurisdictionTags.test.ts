import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from './contentImport/csv';

// JURISRC-1: drill text that cited rules from another jurisdiction.
//
// The gym trains under US rules. These Library claims say in their own transfer_status that they
// are not US rules (England or UK only, Indiana only, or World Boxing's international rules). A
// drill sentence that is our own practice no longer carries their tag, and the drill no longer
// lists them in grounding_claim_ids; the sentence itself stays word for word. A sentence that names
// the foreign rule honestly (class B) keeps its tag, and the drill keeps that claim in
// grounding_claim_ids. A sentence that stated a foreign rule as ours (class C) was reworded as App
// Overwatch ruled, and lost its tag. Plan and rulings: the JURISRC-1 plan PR and its "OVERWATCH:"
// comments.

const LIBRARY = path.resolve(__dirname, '../../../seed-data/drill-library/seed_drill_library.csv');

const FOREIGN = [
  'A2-088', 'A5-149', 'A6-030', 'A6-084', 'A8-040', 'B1-043', 'B2-008', 'B2-009', 'B3-047', 'B4-017', 'B6-005', // England or UK
  'A6-066', // Indiana
  'A5-147', // World Boxing (international)
];

// Every coach- or athlete-facing tag of a claim above that stays, and why.
const KEPT_TAGS = [
  'drl_acf2fe66e284ff corrections A2-088', // Partner Drill Contract, class B (row 25)
  'drl_87f94622479ae5 corrections A6-030', // Rope Line Recovery, class B (row 28)
  'drl_87f94622479ae5 corrections B6-005', // Rope Line Recovery, class B (row 28)
].sort();

// Sentences that must read exactly so: the protective lines whose tag went (rows 4, 5, 7, 9, 20, 22),
// the class C lines as App Overwatch ruled them (rows 16, 17, 24), and the class B lines and row 27,
// which are unchanged.
const EXACT: Array<[string, string, string]> = [
  ['drl_d305c9e9ba7ddd', 'what_good_looks_like', 'Both boxers are registered as USA Boxing athlete members and have a current yearly physical on file before stepping in.'],
  ['drl_d305c9e9ba7ddd', 'what_good_looks_like', 'The USA Boxing certified coach is present and controlling the exchange, not just observing.'],
  ['drl_31f81811de1b2f', 'corrections', 'If a boxer takes a blow to the head or the session gets stopped for that reason, end sparring for that boxer and route through the concussion return protocol before any resumption; confirm registration and medical clearance are current before that boxer sparring resumes at all.'],
  ['drl_2d85a3b7a132a7', 'corrections', 'If the footage includes a minor, coach confirms written parental consent is on file and that the clip is stored and disposed of per club policy before it is reviewed or kept.'],
  ['drl_93b8eac77911a2', 'what_bad_looks_like', 'Sparring starts without a current yearly physical on file or with a boxer who is not registered as a USA Boxing athlete member.'],
  ['drl_93b8eac77911a2', 'what_good_looks_like', "Both boxers' USA Boxing athlete membership and current yearly physical are confirmed and on file before gloves touch."],
  ['drl_a8fcfc8f0a4c63', 'transfer', 'This is also a habit these boxers carry forward: guard control is exactly the kind of thing that shows up in behavioural analysis at higher levels, including guard-drop time [A2-060].'],
  ['drl_93b8eac77911a2', 'corrections', 'Before pairing, the coach checks that each boxer is registered as a USA Boxing athlete member and has a current yearly physical on file.'],
  ['drl_0ffe13585e6bdc', 'corrections', 'Coach confirms this conditioned contact work is running under the direct, authorized supervision of a USA Boxing certified coach before letting partner pressure continue.'],
  ['drl_acf2fe66e284ff', 'corrections', "the same authority England Boxing gives a supervisor to halt a skills bout that isn't running as intended [A2-088]."],
  ['drl_acf2fe66e284ff', 'transfer', 'Treating the stop signal as absolute builds the trust that closely matched live work depends on.'],
  ['drl_8c5a8a78b41320', 'corrections', 'given the severity governing bodies attach to head-blow outcomes [A5-150].'],
  ['drl_87f94622479ae5', 'corrections', "consistent with England Boxing's requirement that all sparring and contact drilling be run by a licensed supervising coach [A6-030][B6-005]."],
];

const TEXT_FIELDS = ['what_good_looks_like', 'what_bad_looks_like', 'corrections', 'transfer'];

// The 17 rows this change edits (the diff against the main it started from). The next tests hold them to the same rule beyond
// the non-US claims: every tag in their text is listed in their grounding, and the wording the review took out stays out.
const EDITED_DRILLS = [
  'drl_0c72ef57315f70', 'drl_b761c27849920e', 'drl_d54f831b93ec55', 'drl_a8fcfc8f0a4c63', 'drl_5c075cf813c4d8', 'drl_9e0e66daf70fed',
  'drl_403a46cda65935', 'drl_0ffe13585e6bdc', 'drl_acf2fe66e284ff', 'drl_31f81811de1b2f', 'drl_d305c9e9ba7ddd', 'drl_93b8eac77911a2',
  'drl_e1f757f0c3e703', 'drl_2d85a3b7a132a7', 'drl_b2fcf989112703', 'drl_39ed71de8c14cd', 'drl_ee5abe0d5aa056',
];

// Wording a review took out, and why it must not come back: a number or an absolute with no US source (the 12 months, the
// "no exceptions"), and a claim that every full-contact session should be supervised that no source stated.
const REMOVED_WORDING = ['within the last 12 months', 'with no exceptions', 'as every full-contact session should be'];

function rows(): Array<Record<string, string>> {
  const table = readCsv(fs.readFileSync(LIBRARY, 'utf8'));
  expect(table.problems).toEqual([]);
  return table.records.map(({ cells }) => Object.fromEntries(table.header.map((name, i) => [name, cells[i] ?? ''])));
}

function tagsIn(text: string): string[] {
  return [...text.matchAll(/\[([AB][0-9]-[0-9]{3})\]/g)].map((m) => m[1]);
}

describe('drill library: tags of non-US rules (JURISRC-1)', () => {
  test('only the class B and C lines still tag a non-US claim, in any text field', () => {
    const kept: string[] = [];
    for (const row of rows()) {
      for (const [field, value] of Object.entries(row)) {
        if (field === 'grounding_claim_ids') continue;
        for (const claim of tagsIn(value)) if (FOREIGN.includes(claim)) kept.push(`${row.drill_id} ${field} ${claim}`);
      }
    }
    expect(kept.sort()).toEqual(KEPT_TAGS);
  });

  test('a drill lists a non-US claim in grounding_claim_ids only while a kept line tags it', () => {
    for (const row of rows()) {
      const listed = row.grounding_claim_ids.split('|').filter((id) => FOREIGN.includes(id));
      const tagged = new Set(TEXT_FIELDS.flatMap((field) => tagsIn(row[field] ?? '')).filter((id) => FOREIGN.includes(id)));
      expect({ drill: row.drill_id, listed: listed.sort() }).toEqual({ drill: row.drill_id, listed: [...tagged].sort() });
    }
  });

  test('the protective lines, and the class B and C lines, read exactly as planned', () => {
    const byId = new Map(rows().map((row) => [row.drill_id, row]));
    for (const [drillId, field, sentence] of EXACT) {
      expect({ drillId, field, holds: (byId.get(drillId)?.[field] ?? '').includes(sentence) }).toEqual({ drillId, field, holds: true });
    }
  });

  test('on the edited rows every tag in the text is listed in that row\'s grounding (no tag without a claim, any jurisdiction)', () => {
    const byId = new Map(rows().map((row) => [row.drill_id, row]));
    for (const drillId of EDITED_DRILLS) {
      const row = byId.get(drillId);
      expect({ drillId, found: row !== undefined }).toEqual({ drillId, found: true });
      const grounded = new Set((row?.grounding_claim_ids ?? '').split('|').filter(Boolean));
      const tagged = TEXT_FIELDS.flatMap((field) => tagsIn(row?.[field] ?? ''));
      for (const claim of tagged) expect({ drillId, claim, listed: grounded.has(claim) }).toEqual({ drillId, claim, listed: true });
    }
  });

  test('the wording the review took out is gone from every row', () => {
    for (const row of rows()) {
      for (const field of TEXT_FIELDS) {
        for (const phrase of REMOVED_WORDING) {
          expect({ drill: row.drill_id, field, phrase, present: (row[field] ?? '').includes(phrase) }).toEqual({
            drill: row.drill_id,
            field,
            phrase,
            present: false,
          });
        }
      }
    }
  });

  test('a drill left with no grounding claim does not carry the LITERATURE-GROUNDED label (it is a coaching-craft draft until a US source is found)', () => {
    const byId = new Map(rows().map((row) => [row.drill_id, row]));
    for (const drillId of EDITED_DRILLS) {
      const row = byId.get(drillId);
      if (!row || row.grounding_claim_ids.trim() !== '') continue;
      expect({ drillId, literature: row.field_provenance.startsWith('LITERATURE-GROUNDED DRAFT') }).toEqual({ drillId, literature: false });
    }
    // The five drills this change left ungrounded.
    for (const drillId of ['drl_d54f831b93ec55', 'drl_9e0e66daf70fed', 'drl_0ffe13585e6bdc', 'drl_d305c9e9ba7ddd', 'drl_2d85a3b7a132a7']) {
      expect({ drillId, grounding: byId.get(drillId)?.grounding_claim_ids, craft: byId.get(drillId)?.field_provenance.startsWith('COACHING-CRAFT DRAFT') }).toEqual({
        drillId,
        grounding: '',
        craft: true,
      });
    }
  });

  test('the sparring rows state the check in USA Boxing\'s own terms: athlete membership and a current yearly physical', () => {
    const byId = new Map(rows().map((row) => [row.drill_id, row]));
    const open = byId.get('drl_93b8eac77911a2');
    expect(open?.corrections).toContain('registered as a USA Boxing athlete member and has a current yearly physical on file');
    expect(byId.get('drl_0ffe13585e6bdc')?.corrections).toContain('a USA Boxing certified coach');
    expect(byId.get('drl_d305c9e9ba7ddd')?.what_good_looks_like).toContain('The USA Boxing certified coach is present');
  });
});
