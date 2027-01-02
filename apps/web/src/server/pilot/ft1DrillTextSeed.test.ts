import fs from 'node:fs';
import path from 'node:path';

import { readCsv } from './contentImport/csv';

// Lane DRILLTEXT-1: the FT1 drills carry their own target line and purpose
// (docs/content-review/ft1-drill-text/FT1-DRILL-TEXT-2026-12-11.md). This test
// pins the rules, not the words, so a later coach edit to one drill's text does
// not fail it. The full value-by-value comparison is the PR's proof script.

const LIBRARY = path.resolve(__dirname, '../../../seed-data/drill-library/seed_drill_library.csv');
const DRAFT_PREFIX = 'AI draft, lane DRILLTEXT-1, 2026-12-12';

type Row = Record<string, string>;
type Label = { status?: string; draft?: string; sources?: string[] };

const table = readCsv(fs.readFileSync(LIBRARY, 'utf8'));
const library: Row[] = table.records.map(({ cells }) => Object.fromEntries(table.header.map((name, i) => [name, cells[i] ?? ''])));
const ft1 = library.filter((row) => row.field_provenance === 'PPBF owner-authored' && row.source_ref.startsWith('DOC-123'));
const labelsOf = (row: Row) => JSON.parse(row.field_labels) as Record<string, Label>;

// The three optional punch introductions had one-line fragments for setup and steps.
const OPTIONAL = ft1.filter((row) => /^Optional punch introduction/.test(row.name));

describe('FT1 drill text (lane DRILLTEXT-1)', () => {
  it('finds the 131 FT1 drills and the 3 optional punch drills', () => {
    expect(table.problems).toEqual([]);
    expect(ft1).toHaveLength(131);
    expect(OPTIONAL).toHaveLength(3);
  });

  it('target line and purpose of every one of the 131 are an AI draft: INFERRED with a draft entry and a source', () => {
    const problems: string[] = [];
    for (const row of ft1) {
      const labels = labelsOf(row);
      const fields = ['target_behavior', 'purpose', ...(OPTIONAL.includes(row) ? ['standard_setup', 'execution'] : [])];
      for (const field of fields) {
        const label = labels[field];
        if (label?.status !== 'INFERRED') problems.push(`${row.drill_id} ${field}: status ${JSON.stringify(label?.status)}`);
        // Lane CONTENT-FIX-9 rewrote the purpose of seven of them and its label names the DRILLTEXT-1 mark it replaced.
        const rewritten = field === 'purpose' && String(label?.draft ?? '').startsWith('AI draft, lane CONTENT-FIX-9, 2027-01-02 ')
          && String((label as { basis?: unknown }).basis ?? '').includes(`the text it replaces was marked: ${DRAFT_PREFIX}`);
        if (!rewritten && (typeof label?.draft !== 'string' || !label.draft.startsWith(DRAFT_PREFIX))) problems.push(`${row.drill_id} ${field}: no DRILLTEXT-1 draft entry`);
        if (!Array.isArray(label?.sources) || label.sources.length === 0) problems.push(`${row.drill_id} ${field}: no sources`);
        if (!row[field].trim()) problems.push(`${row.drill_id} ${field}: blank`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('no target line is shared by two of the 131 drills, and no purpose is', () => {
    for (const field of ['target_behavior', 'purpose']) {
      const seen = new Map<string, string>();
      const shared: string[] = [];
      for (const row of ft1) {
        const text = row[field].trim().toLowerCase();
        const first = seen.get(text);
        if (first) shared.push(`${first} and ${row.drill_id} share a ${field}`);
        else seen.set(text, row.drill_id);
      }
      expect(shared).toEqual([]);
    }
  });

  it('none of the 131 still says "not create more it"', () => {
    const left = ft1.filter((row) => /not create more it\b/i.test(row.what_good_looks_like)).map((row) => row.drill_id);
    expect(left).toEqual([]);
  });

  // 32D-F3: a drill whose setup says there is no target must not tell the athlete to rise through one.
  it('no drill whose setup says "no target" says "through the target" in its target line or good list', () => {
    const left = library
      .filter((row) => /\bno target\b/i.test(row.standard_setup))
      .filter((row) => /through the target/i.test(`${row.target_behavior} ${row.what_good_looks_like}`))
      .map((row) => row.drill_id);
    expect(left).toEqual([]);
    const row = library.find((r) => r.drill_id === 'drl_f9bd51a246ea63');
    expect(row?.target_behavior).toBe('Throws each shadow uppercut from a set, knees loading, rising and returning on the same path');
  });
});
