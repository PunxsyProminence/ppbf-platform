// ASSESSVER-1 (28A-F2): a content import must never write a built-in ppbf-* protocol id, or the
// retired v1 would make every coach assessment save throw (ensurePpbfAssessmentProtocols).
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { isBuiltInProtocolId, PPBF_ASSESSMENT_PROTOCOLS } from '../../assessmentResults';
import { datasetSpec } from '../specs';
import { ASSESSMENT_PROTOCOLS_FILE } from '../specs/assessmentProtocols';
import type { ParsedFile } from '../types';
import { loadOfflineReferenceSets } from '../referenceSets';
import { validatePackage } from '../validate';
import { ASSESSMENT_CATALOG_ENGINE } from './assessmentCatalog';
import type { EngineContext } from './index';

jest.mock('../../db', () => ({ query: jest.fn(), queryOne: jest.fn() }));

function protocolFile(ids: string[]): ParsedFile {
  const spec = datasetSpec('assessment-catalog').files.find((f) => f.file === ASSESSMENT_PROTOCOLS_FILE)!;
  return {
    path: ASSESSMENT_PROTOCOLS_FILE,
    spec,
    header: ['protocol_id', 'name', 'measure_kind', 'protocol_summary'],
    rows: ids.map((id, i) => {
      const values = { protocol_id: id, name: `Test ${i}`, measure_kind: 'physical_test', protocol_summary: 'Do it.' };
      return { line: i + 2, raw: values, values };
    }),
  };
}

// Every read answers "tables ready" or "no rows": an organization with no protocols yet.
const ctx = {
  organizationId: 'org',
  client: { query: async (sql: string) => ({ rows: /as ready/.test(sql) ? [{ ready: true }] : [], rowCount: 0 }) },
  actor: {},
} as unknown as EngineContext;

async function plan(ids: string[]) {
  const file = protocolFile(ids);
  return ASSESSMENT_CATALOG_ENGINE.plan(ctx, { files: [file], all: [file], validation: { blocking: [], warnings: [] } as never });
}

const BUILT_IN = PPBF_ASSESSMENT_PROTOCOLS.map((p) => p.protocol_id);

describe('built-in assessment protocol ids', () => {
  it.each(BUILT_IN)('%s is recognised as built in', (id) => {
    expect(isBuiltInProtocolId(id)).toBe(true);
  });
  it('does not treat an imported id as built in', () => {
    expect(isBuiltInProtocolId('PP-T01')).toBe(false);
  });
  it.each(BUILT_IN)('refuses an import of %s with a plain reason and writes nothing', async (id) => {
    const result = await plan([id]);
    expect(result.units[0].outcome).toBe('reject');
    expect(result.units[0].reasons?.join(' ')).toContain('built-in assessment protocols');
  });
  it('still plans a non-built-in id as new', async () => {
    const result = await plan(['PP-T01']);
    expect(result.units[0].outcome).toBe('new');
  });
  // Honest scope: the file-shape check (validate.ts, ASSESSMENT_PROTOCOL_ID_PATTERN) already blocks these ids
  // for a real import; the guard above is the second wall if that pattern is ever loosened.
  it('is also already blocked by the id-shape check in the real validator', () => {
    const seed = path.resolve(__dirname, '../../../../../seed-data');
    const csv = readFileSync(path.join(seed, 'assessment-catalog/seed_assessment_protocols.csv'), 'utf8').replace('PP-T01', 'ppbf-shuttle-20m');
    const result = validatePackage([{ path: 'assessment-catalog/seed_assessment_protocols.csv', text: csv }], { references: loadOfflineReferenceSets(seed) });
    expect(result.blocking.some((f) => f.code === 'bad_id' && f.message.includes('ppbf-shuttle-20m'))).toBe(true);
  });
});
