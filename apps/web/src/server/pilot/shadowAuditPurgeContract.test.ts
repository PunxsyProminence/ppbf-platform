/**
 * What SHADOW's decision log (pilot.shadow_audit_entries) keeps, writer by
 * writer, so the purge keeps pace with it. After a purge the log keeps its
 * rows, and scripts/pilot-cleanup-deleted-data.mjs#deidentifyShadowAuditEntries
 * takes out the ids in them that lead to the athlete (ALGO-IMPROVE slice 13,
 * 8275279160), and deletes the entries an athlete's own login wrote as an
 * athlete (8281747181). It knows the keys below, so a writer that keeps something new,
 * or a new writer, fails here until someone has checked the purge for it and
 * docs/DATA_RETENTION.md says so.
 *
 * It parses non-test source under src/, app/ and scripts/: each call of
 * writeShadowAuditEntry, with the keys of its afterState and beforeState
 * (nested object literals by their own keys, a spread by its name) and the
 * expression it takes its actor from; readMedicalStatusOnFile's returned keys,
 * which are spread into entries as `onFile`; and every literal that inserts
 * into the table. A call that passes its state in a variable is recorded as
 * that variable's name, which would have to be added here by hand.
 */

import fs from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

const WEB_ROOT = path.resolve(__dirname, '../../..');
const SCAN_ROOTS = ['src', 'app', 'scripts'].map((dir) => path.join(WEB_ROOT, dir));
const CHECK = 'check that deidentifyShadowAuditEntries (scripts/pilot-cleanup-deleted-data.mjs) takes out every id in it that leads to an athlete, and that docs/DATA_RETENTION.md says so; then update this list';

function parseSource(file: string, text: string): ts.SourceFile {
  const kind = /\.tsx$/.test(file) ? ts.ScriptKind.TSX : /\.mjs$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const errors = (source as unknown as { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics;
  if (errors.length > 0) throw new Error(`${file}: ${errors.length} parse errors`);
  return source;
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(full);
    return /\.(?:tsx?|mjs)$/.test(entry.name) && !/\.test\.(?:tsx?|mjs)$/.test(entry.name) ? [full] : [];
  });
}

/** An object literal as its keys, `{a, ...b, c: {d}}`; anything else as its own text. */
function shape(node: ts.Expression): string {
  if (!ts.isObjectLiteralExpression(node)) return node.getText().replace(/\s+/g, ' ');
  const parts = node.properties.map((property) => {
    if (ts.isSpreadAssignment(property)) return `...${property.expression.getText()}`;
    const name = property.name?.getText() ?? '?';
    return ts.isPropertyAssignment(property) && ts.isObjectLiteralExpression(property.initializer)
      ? `${name}: ${shape(property.initializer)}` : name;
  });
  return `{${parts.join(', ')}}`;
}

function scan(file: string, text: string) {
  const entries: string[] = [];
  const onFile: string[] = [];
  const inserts: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.expression.getText() === 'writeShadowAuditEntry') {
      const input = node.arguments[1];
      if (!input || !ts.isObjectLiteralExpression(input)) {
        entries.push(`unread: ${input?.getText() ?? 'none'}`);
      } else {
        const field = (name: string) => input.properties.find(
          (property): property is ts.PropertyAssignment => ts.isPropertyAssignment(property) && property.name.getText() === name);
        const part = (name: string) => {
          const found = field(name);
          return found ? `${name} ${shape(found.initializer)}` : null;
        };
        entries.push([part('entityType'), part('actorAccountId'), part('beforeState'), part('afterState')].filter(Boolean).join('; '));
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'readMedicalStatusOnFile') {
      const visitReturn = (inner: ts.Node) => {
        if (ts.isReturnStatement(inner) && inner.expression) onFile.push(shape(inner.expression));
        ts.forEachChild(inner, visitReturn);
      };
      visitReturn(node);
    }
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node))
      && /insert\s+into\s+pilot\.shadow_audit_entries\b/i.test(node.text)) {
      inserts.push(path.relative(WEB_ROOT, file));
    }
    ts.forEachChild(node, visit);
  };
  visit(parseSource(file, text));
  return { entries, onFile, inserts };
}

const F2 = '{draftId, generatedBy, modelUsed, requestedByAccountId, sourceFormulaResultId, sourceComputedAt, inputObservationIds, '
  + 'citations, coachSetLimitIds, limitsFingerprint, semanticSupportVerified}';

// Writer by writer, in source order. The purge takes out athleteId, medicalStatusId (from `onFile`), and f2's
// draftId, sourceFormulaResultId, inputObservationIds, coachSetLimitIds and limitsFingerprint. The actors are staff,
// except a near miss, which an athlete's own pain report can flag (painReportAlert.ts); the purge deletes an entry
// written as an athlete, whoever the writer.
const EXPECTED: Record<string, string[]> = {
  'src/server/pilot/painReportNotes.ts': [
    "entityType 'near_miss'; actorAccountId input.actorAccountId; afterState {reviewed}",
  ],
  'src/server/pilot/shadowCoachRecommendation.ts': [
    `entityType 'recommendation'; actorAccountId input.actor.accountId; afterState {status, expiresAt, ...onFile, f2: ${F2}}`,
  ],
  'src/server/pilot/shadowDecisionOutcomes.ts': [
    "entityType 'outcome'; actorAccountId input.evaluatedByAccountId; afterState {decisionId, matchState}",
  ],
  'src/server/pilot/shadowDecisions.ts': [
    "entityType 'decision'; actorAccountId input.decidedByAccountId; afterState {recommendationId, status, ...onFile}",
  ],
  'src/server/pilot/shadowMedicalStatus.ts': [
    "entityType 'medical_status'; actorAccountId input.setByAccountId; afterState {status, athleteId, expiresAt}",
  ],
  'src/server/pilot/shadowNearMisses.ts': [
    "entityType 'near_miss'; actorAccountId input.detectedByAccountId; afterState {severity, decisionId}",
  ],
  'src/server/pilot/shadowRecommendations.ts': [
    "entityType 'recommendation'; actorAccountId input.createdByAccountId; afterState {status, expiresAt, ...onFile}",
    "entityType 'recommendation'; actorAccountId input.decidedByAccountId; beforeState {status}; afterState {status, ...onFile}",
  ],
};

describe("what SHADOW's decision log keeps, for the purge", () => {
  const files = SCAN_ROOTS.flatMap(sourceFiles);
  const found = files.map((file) => {
    const text = fs.readFileSync(file, 'utf8');
    return /shadow_audit_entries|writeShadowAuditEntry|readMedicalStatusOnFile/.test(text)
      ? { file: path.relative(WEB_ROOT, file), ...scan(file, text) } : null;
  }).filter((row): row is NonNullable<typeof row> => row !== null);

  test('the scanner reads an entry by its keys, a spread by its name, and a state it cannot read as unread', () => {
    expect(scan('a.ts', "writeShadowAuditEntry(client, { entityType: 'x', actorAccountId: who, afterState: { a: 1, ...b, c: { d: 2 } } });").entries)
      .toEqual(["entityType 'x'; actorAccountId who; afterState {a, ...b, c: {d}}"]);
    expect(scan('b.ts', 'writeShadowAuditEntry(client, input);').entries).toEqual(['unread: input']);
    expect(scan('c.mjs', "q('insert into pilot.shadow_audit_entries (a) values ($1)');").inserts).toEqual(['c.mjs']);
  });

  test(`each writer keeps what the purge knows; if this fails, ${CHECK}`, () => {
    const writers = Object.fromEntries(found.filter((row) => row.entries.length > 0).map((row) => [row.file, row.entries]));
    expect(writers).toEqual(EXPECTED);
  });

  test(`the status spread into entries keeps its three keys; if this fails, ${CHECK}`, () => {
    const spread = found.flatMap((row) => row.onFile.map((text) => `${row.file}: ${text}`));
    expect(spread).toEqual(['src/server/pilot/shadowRecommendations.ts: {medicalStatusOnFile, medicalStatusId, medicalStatusExpiresAt}']);
  });

  test(`only the helper inserts into the log; if this fails, ${CHECK}`, () => {
    expect(found.flatMap((row) => row.inserts)).toEqual(['src/server/pilot/shadowAuditEntries.ts']);
  });
});
