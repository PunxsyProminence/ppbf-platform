/**
 * What SHADOW's decision log (pilot.shadow_audit_entries) keeps, writer by
 * writer, so the purge keeps pace with it. After a purge the log keeps its
 * rows, and scripts/pilot-cleanup-deleted-data.mjs#deidentifyShadowAuditEntries
 * takes out the ids in them that lead to the athlete (ALGO-IMPROVE slice 13,
 * 8275279160, 8283870291), and deletes the entries an athlete's own login wrote as an
 * athlete (8281747181). It knows the keys below, so a writer that keeps something new,
 * or a new writer, fails here until someone has checked the purge for it and
 * docs/DATA_RETENTION.md says so.
 *
 * It parses non-test source under src/, app/ and scripts/: each call of
 * writeShadowAuditEntry, with the keys of its afterState and beforeState
 * (nested object literals by their own keys, a `.map()` by the keys of the
 * object it returns, a spread by its name) and the expressions it takes its
 * entity id, actor and actor's role from; readMedicalStatusOnFile's returned keys,
 * which are spread into entries as `onFile`; every literal that inserts
 * into, updates or deletes from the table; and what an update there sets,
 * so the purge's fresh id for a decision entry stays random (8283870291). The helper is found by its name,
 * called alone or as a property (`mod.writeShadowAuditEntry`); an import of it
 * under another name fails the test. A call that passes its state in a
 * variable is recorded as that variable's name, which would have to be added
 * here by hand. SQL outside these directories (infra/) is not read.
 */

import fs from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

const WEB_ROOT = path.resolve(__dirname, '../../..');
const SCAN_ROOTS = ['src', 'app', 'scripts'].map((dir) => path.join(WEB_ROOT, dir));
const CHECK = 'check that deidentifyShadowAuditEntries (scripts/pilot-cleanup-deleted-data.mjs) takes out every id in it that leads to an athlete and what their medical status was, and that docs/DATA_RETENTION.md says so; then update this list';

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

/** What `xs.map((x) => ...)` returns for each item, when its function has an expression body. */
function mapped(node: ts.Expression): ts.Expression | null {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'map') return null;
  const fn = node.arguments[0];
  if (!fn || !ts.isArrowFunction(fn) || ts.isBlock(fn.body)) return null;
  let body: ts.Expression = fn.body;
  while (ts.isParenthesizedExpression(body)) body = body.expression;
  return body;
}

/** An object literal as its keys, `{a, ...b, c: {d}, e: [{f}]}` (e a `.map()`); anything else as its own text. */
function shape(node: ts.Expression): string {
  if (!ts.isObjectLiteralExpression(node)) return node.getText().replace(/\s+/g, ' ');
  const parts = node.properties.map((property) => {
    if (ts.isSpreadAssignment(property)) return `...${property.expression.getText()}`;
    const name = property.name?.getText() ?? '?';
    if (!ts.isPropertyAssignment(property)) return name;
    if (ts.isObjectLiteralExpression(property.initializer)) return `${name}: ${shape(property.initializer)}`;
    const item = mapped(property.initializer);
    return item ? `${name}: [${shape(item)}]` : name;
  });
  return `{${parts.join(', ')}}`;
}

function scan(file: string, text: string) {
  const entries: string[] = [];
  const onFile: string[] = [];
  const writes: string[] = [];
  const sets: string[] = [];
  const aliases: string[] = [];
  const visit = (node: ts.Node) => {
    const callee = ts.isCallExpression(node) ? node.expression : null;
    if (callee && (ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '') === 'writeShadowAuditEntry') {
      const call = node as ts.CallExpression;
      const input = call.arguments[1];
      if (!input || !ts.isObjectLiteralExpression(input)) {
        entries.push(`unread: ${input?.getText() ?? 'none'}`);
      } else {
        const field = (name: string) => input.properties.find(
          (property): property is ts.PropertyAssignment => ts.isPropertyAssignment(property) && property.name.getText() === name);
        const part = (name: string) => {
          const found = field(name);
          return found ? `${name} ${shape(found.initializer)}` : null;
        };
        entries.push(['entityType', 'entityId', 'actorAccountId', 'actorRole', 'beforeState', 'afterState']
          .map(part).filter(Boolean).join('; '));
      }
    }
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'readMedicalStatusOnFile') {
      const visitReturn = (inner: ts.Node) => {
        if (ts.isReturnStatement(inner) && inner.expression) onFile.push(shape(inner.expression));
        ts.forEachChild(inner, visitReturn);
      };
      visitReturn(node);
    }
    if (ts.isImportSpecifier(node) && (node.propertyName ?? node.name).text === 'writeShadowAuditEntry' && node.propertyName) {
      aliases.push(`${node.propertyName.text} as ${node.name.text}`);
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node)
      || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      for (const match of node.text.matchAll(/\b(insert\s+into|update|delete\s+from)\s+pilot\.shadow_audit_entries\b/gi)) {
        writes.push(`${path.relative(WEB_ROOT, file)}: ${match[1].toLowerCase().replace(/\s+/g, ' ')}`);
      }
      for (const match of node.text.matchAll(/\bupdate\s+pilot\.shadow_audit_entries\b[\s\S]*?\bset\b([\s\S]*?)(?:\bfrom\b|\bwhere\b|$)/gi)) {
        sets.push(`${path.relative(WEB_ROOT, file)}: ${match[1].trim().replace(/\s+/g, ' ')}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parseSource(file, text));
  return { entries, onFile, writes, sets, aliases };
}

const F2 = '{draftId, generatedBy, modelUsed, requestedByAccountId, sourceFormulaResultId, sourceComputedAt, inputObservationIds, '
  + 'citations: [{chunkId, sourceTitle, documentName, contentHash}], coachSetLimitIds, limitsFingerprint, semanticSupportVerified}';

// Writer by writer, in source order. The purge takes out athleteId, all three keys of `onFile`, a medical status entry's
// status and expiresAt (a recommendation's own stay), decisionId, and
// f2's draftId, sourceFormulaResultId, inputObservationIds, citations, coachSetLimitIds and limitsFingerprint; and it
// gives a decision entry, whose entity id is the decision's, a fresh one. The actors are staff, except a near miss,
// which can be written under an athlete's own login and role (painReportAlert.ts, contactClearanceGate.ts,
// trainingHolds.ts); the purge deletes an entry written as an athlete, whoever the writer, by its actorRole.
const EXPECTED: Record<string, string[]> = {
  'src/server/pilot/painReportNotes.ts': [
    "entityType 'near_miss'; entityId updated.rows[0].near_miss_id; actorAccountId input.actorAccountId; actorRole input.actorRole; "
      + 'afterState {reviewed}',
  ],
  'src/server/pilot/shadowCoachRecommendation.ts': [
    "entityType 'recommendation'; entityId recommendation.recommendation_id; actorAccountId input.actor.accountId; actorRole input.actor.role; "
      + `afterState {status, expiresAt, ...onFile, f2: ${F2}}`,
  ],
  'src/server/pilot/shadowDecisionOutcomes.ts': [
    "entityType 'outcome'; entityId row.outcome_id; actorAccountId input.evaluatedByAccountId; actorRole input.evaluatedByRole; "
      + 'afterState {decisionId, matchState}',
  ],
  'src/server/pilot/shadowDecisions.ts': [
    "entityType 'decision'; entityId row.decision_id; actorAccountId input.decidedByAccountId; actorRole input.decidedByRole; "
      + 'afterState {recommendationId, status, ...onFile}',
  ],
  'src/server/pilot/shadowMedicalStatus.ts': [
    "entityType 'medical_status'; entityId row.status_id; actorAccountId input.setByAccountId; actorRole input.setByRole; "
      + 'afterState {status, athleteId, expiresAt}',
  ],
  'src/server/pilot/shadowNearMisses.ts': [
    "entityType 'near_miss'; entityId row.near_miss_id; actorAccountId input.detectedByAccountId; actorRole input.detectedByRole; "
      + 'afterState {severity, decisionId}',
  ],
  'src/server/pilot/shadowRecommendations.ts': [
    "entityType 'recommendation'; entityId row.recommendation_id; actorAccountId input.createdByAccountId; actorRole input.createdByRole; "
      + 'afterState {status, expiresAt, ...onFile}',
    "entityType 'recommendation'; entityId row.recommendation_id; actorAccountId input.decidedByAccountId; actorRole input.decidedByRole; "
      + 'beforeState {status}; afterState {status, ...onFile}',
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
    expect(scan('c.mjs', "q('insert into pilot.shadow_audit_entries (a) values ($1)');").writes).toEqual(['c.mjs: insert into']);
    expect(scan('d.ts', 'q(`select ${a} from x; update pilot.shadow_audit_entries set b = 1`);').writes).toEqual(['d.ts: update']);
    expect(scan('e.ts', "mod.writeShadowAuditEntry(client, { entityType: 'y', afterState: { a } });").entries).toEqual(["entityType 'y'; afterState {a}"]);
    expect(scan('g.ts', "writeShadowAuditEntry(c, { entityId: row.id, actorRole: who.role, afterState: { e: xs.map(({ f }) => ({ f, g: 1 })), h: xs.map((x) => x.i) } });").entries)
      .toEqual(['entityId row.id; actorRole who.role; afterState {e: [{f, g}], h: [x.i]}']);
    expect(scan('f.ts', "import { writeShadowAuditEntry as log } from './shadowAuditEntries';").aliases).toEqual(['writeShadowAuditEntry as log']);
    expect(scan('h.mjs', "q(`update pilot.shadow_audit_entries e\n  set a = 1,\n  b = f(x) from t where y`);").sets).toEqual(['h.mjs: a = 1, b = f(x)']);
  });

  test(`each writer keeps what the purge knows; if this fails, ${CHECK}`, () => {
    const writers = Object.fromEntries(found.filter((row) => row.entries.length > 0).map((row) => [row.file, row.entries]));
    expect(writers).toEqual(EXPECTED);
  });

  test(`the status spread into entries keeps its three keys; if this fails, ${CHECK}`, () => {
    const spread = found.flatMap((row) => row.onFile.map((text) => `${row.file}: ${text}`));
    expect(spread).toEqual(['src/server/pilot/shadowRecommendations.ts: {medicalStatusOnFile, medicalStatusId, medicalStatusExpiresAt}']);
  });

  test(`only the helper writes an entry, only the purge changes one, and nothing calls the helper by another name; if this fails, ${CHECK}`, () => {
    expect(found.flatMap((row) => row.writes).sort()).toEqual([
      'scripts/pilot-cleanup-deleted-data.mjs: delete from',
      'scripts/pilot-cleanup-deleted-data.mjs: update',
      'src/server/pilot/shadowAuditEntries.ts: insert into',
    ]);
    expect(found.flatMap((row) => row.aliases)).toEqual([]);
  });

  test(`the purge sets only the kept state and, for a decision entry, a random id; if this fails, ${CHECK}`, () => {
    expect(found.flatMap((row) => row.sets)).toEqual([
      'scripts/pilot-cleanup-deleted-data.mjs: after_state = t.kept, entity_id = case when t.renamed then gen_random_uuid()::text else e.entity_id end',
    ]);
  });
});
