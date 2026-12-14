/**
 * pilot-duplicate-reference-drills.mjs against a fake client (no database): the report's
 * reader counts, the refusal of a pair read on both sides, the fingerprint check, and that an
 * apply deletes only the unread side of a clean pair. Run in a child node process, as
 * check-source-retractions.test.ts does for an .mjs module.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const webRoot = path.resolve(__dirname, '..');
const moduleUrl = pathToFileURL(path.join(webRoot, 'scripts/pilot-duplicate-reference-drills.mjs')).href;

const HARNESS = `
import * as m from ${JSON.stringify(moduleUrl)};
const A = 'org-a', B = 'org-b';
const base = () => ({
  ids: { [A]: ['d1', 'd2', 'd3', 'd4', 'onlyA'], [B]: ['d1', 'd2', 'd3', 'd4'] },
  // drills rows: [org, drill_id (adopted), reference_drill_id]
  adopted: [[A, 'x1', 'd1'], [B, 'x2', 'd2'], [A, 'x3', 'd3'], [B, 'x4', 'd4']],
  templateItems: [[B, 'd3']],
  assignments: [[A, 'x1', 2]],
  libraryFks: [
    { tbl: 'drill_scale_levels', conname: 'pilot_drill_scale_drill_fk', on_delete: 'c', cols: ['organization_id', 'drill_id'] },
    { tbl: 'drills', conname: 'drills_ref_fk', on_delete: 'a', cols: ['organization_id', 'reference_drill_id'] },
    { tbl: 'drill_floor_validations', conname: 'pilot_drill_floor_validations_drill_fk', on_delete: 'c', cols: ['organization_id', 'drill_id'] },
    { tbl: 'workout_template_items', conname: 'pilot_wti_drill_fk', on_delete: 'a', cols: ['organization_id', 'drill_id'] },
  ],
  drillFks: [{ tbl: 'assignments', conname: 'assign_drill_fk', on_delete: 'a', cols: ['organization_id', 'drill_id'] }],
  floorValidations: [], trackBlocks: [], digests: {}, triggers: [], locks: [],
  log: [],
});
function fake(s) {
  return {
    async query(sql, params = []) {
      s.log.push(sql.trim().split(/\\s+/).slice(0, 3).join(' '));
      if (sql.startsWith('lock table')) { s.locks.push(sql); return { rows: [] }; }
      if (/^(begin|set local|rollback|commit|lock table)/i.test(sql.trim())) return { rows: [] };
      if (sql.includes('from pilot.organizations')) return { rows: params[0].map((o) => ({ organization_id: o })) };
      if (sql.includes('to_regclass')) return { rows: [{ present: true }] };
      if (sql.includes('current_database')) return { rows: [{ name: 'db1' }] };
      if (sql.includes('track_blocks b')) return { rows: s.trackBlocks.map(([org, id]) => ({ org, id, n: 1 })) };
      if (sql.includes('pg_constraint')) return { rows: params[0] === 'pilot.drill_library' ? s.libraryFks : s.drillFks };
      if (sql.includes('pg_trigger')) {
        // the real query keeps only triggers that fire on delete (tgtype & 8)
        const keep = sql.includes('tgtype & 8') ? s.triggers.filter((t) => t.onDelete) : s.triggers;
        return { rows: keep.map((t) => ({ name: t.name })) };
      }
      if (sql.includes('from pilot."drill_floor_validations"')) return { rows: s.floorValidations.map(([org, id]) => ({ org, id, n: 1 })) };
      if (sql.includes('from pilot.drill_library d where organization_id = any')) {
        return { rows: params[0].flatMap((o) => s.ids[o].map((id) => ({ org: o, id, digest: s.digests[o + id] ?? 'same' }))) };
      }
      if (sql.includes('from pilot.drills where')) return { rows: s.adopted.map(([org, id, ref]) => ({ org, id, ref })) };
      if (sql.includes('from pilot."workout_template_items"')) return { rows: s.templateItems.map(([org, id]) => ({ org, id, n: 1 })) };
      if (sql.includes('from pilot."assignments"')) return { rows: s.assignments.map(([org, id, n]) => ({ org, id, n })) };
      if (sql.includes('select count(*)::int as n from pilot.drill_library')) return { rows: [{ n: s.ids[params[0]].length }] };
      if (sql.startsWith('delete from pilot.drill_library')) {
        const before = s.ids[params[0]].length;
        s.ids[params[0]] = s.ids[params[0]].filter((id) => !params[1].includes(id));
        s.deleted = { org: params[0], ids: params[1] };
        return { rowCount: before - s.ids[params[0]].length, rows: [] };
      }
      if (sql.includes('insert into pilot.audit_events')) { s.audit = JSON.parse(params[2]); return { rows: [] }; }
      throw new Error('unexpected query: ' + sql.slice(0, 60));
    },
  };
}
const quiet = () => {};
const out = {};
const opts = (extra = {}) => ({ copyA: A, copyB: B, ...extra });
const applyOpts = (fp, extra = {}) => opts({ keep: A, apply: true, confirm: m.CONFIRM_PHRASE, expectFingerprint: fp, ...extra });

// 1. Report, no keep named.
let s = base();
const report = await m.reportDuplicateReferenceDrills(fake(s), opts(), { log: quiet });
out.report = { status: report.status, by: report.drill_ids, onlyA: report.only_in_copy_a, fp: report.plan_fingerprint, noWrites: !s.log.some((q) => /^(delete|insert)/i.test(q)),
  d3: report.read_pairs.find((p) => p.drill_id === 'd3'), d1: report.read_pairs.find((p) => p.drill_id === 'd1') };

// 2. Apply with keep A and the reviewed fingerprint.
s = base();
const keepReport = await m.reportDuplicateReferenceDrills(fake(s), opts({ keep: A }), { log: quiet });
out.keepReport = { by: keepReport.drill_ids, fp: keepReport.plan_fingerprint };
const applied = await m.applyDuplicateReferenceDrills(fake(s), applyOpts(keepReport.plan_fingerprint), { log: quiet });
out.applied = { status: applied.status, deleted: applied.deleted, refused: applied.refused_pairs, call: s.deleted, aCount: s.ids[A].length, audit: s.audit };

// 3. Wrong fingerprint: refused before any delete.
s = base();
const wrong = await m.applyDuplicateReferenceDrills(fake(s), applyOpts('sha256:' + '0'.repeat(64)), { log: quiet });
out.wrong = { status: wrong.status, reason: wrong.reason, deleted: s.deleted ?? null, rolledBack: s.log.includes('rollback') && !s.log.includes('commit') };

// 4. A reader appears after the reviewed report: the fingerprint no longer matches.
s = base();
const reviewed = await m.reportDuplicateReferenceDrills(fake(s), opts({ keep: A }), { log: quiet });
s.templateItems.push([B, 'd1']);
const changed = await m.applyDuplicateReferenceDrills(fake(s), applyOpts(reviewed.plan_fingerprint), { log: quiet });
out.changed = { reason: changed.reason, deleted: s.deleted ?? null };

// 5. Keep names the other side: d1 is read on A only, so deleting from A is refused for d1.
s = base();
const keepB = await m.reportDuplicateReferenceDrills(fake(s), opts({ keep: B }), { log: quiet });
out.keepB = keepB.drill_ids;

// 6. Every pair read on both sides: nothing to apply, nothing deleted.
s = base();
s.adopted = ['d1', 'd2', 'd3', 'd4'].flatMap((d) => [[A, 'a' + d, d], [B, 'b' + d, d]]);
const allRead = await m.reportDuplicateReferenceDrills(fake(s), opts({ keep: A }), { log: quiet });
const none = await m.applyDuplicateReferenceDrills(fake(s), applyOpts(allRead.plan_fingerprint), { log: quiet });
out.allRead = { status: none.status, by: none.by_status, deleted: s.deleted ?? null };

// 7. A foreign key the tool does not know refuses.
s = base();
s.libraryFks.push({ tbl: 'mystery', conname: 'mystery_fk', on_delete: 'c', cols: ['organization_id', 'drill_id'] });
const unknown = await m.reportDuplicateReferenceDrills(fake(s), opts(), { log: quiet });
out.unknown = { reason: unknown.reason, fks: unknown.foreign_keys };

// 7b. Review findings: floor-test marks and track blocks are readers; content and triggers bind the plan.
s = base();
s.adopted = [];
s.floorValidations.push([B, 'd1']);
s.trackBlocks.push([B, 'd2']);
const readers = await m.reportDuplicateReferenceDrills(fake(s), opts({ keep: A }), { log: quiet });
out.readers = { by: readers.drill_ids };
s = base();
const sameContent = await m.reportDuplicateReferenceDrills(fake(s), opts({ keep: A }), { log: quiet });
s.digests[B + 'd1'] = 'different';
const diffContent = await m.reportDuplicateReferenceDrills(fake(s), opts({ keep: A }), { log: quiet });
out.content = { differs: diffContent.content_differs, sameFp: sameContent.plan_fingerprint === diffContent.plan_fingerprint };
s = base();
const lockRun = await m.applyDuplicateReferenceDrills(fake(s), applyOpts(sameContent.plan_fingerprint), { log: quiet });
out.lock = { status: lockRun.status, sql: s.locks[0] };
s = base();
s.triggers.push({ name: 'drill_scale_levels.t1', onDelete: true });
const trig = await m.applyDuplicateReferenceDrills(fake(s), applyOpts(sameContent.plan_fingerprint), { log: quiet });
out.trigger = { reason: trig.reason, deleted: s.deleted ?? null };
s = base();
s.triggers.push({ name: 'drills.pilot_drills_default_lineage_id', onDelete: false });
const insertTrig = await m.applyDuplicateReferenceDrills(fake(s), applyOpts(sameContent.plan_fingerprint), { log: quiet });
out.insertTrigger = insertTrig.status;
s = base();
s.triggers.push({ name: 'drill_scale_levels.t1', onDelete: true });
const trigReport = await m.reportDuplicateReferenceDrills(fake(s), opts(), { log: quiet });
out.trigReport = trigReport.reason;

// 8. Option checks.
out.options = {
  noPhrase: m.validateOptions(applyOpts('sha256:' + 'a'.repeat(64), { confirm: 'delete' })),
  noFingerprint: m.validateOptions(applyOpts('')),
  badFingerprint: m.validateOptions(applyOpts('abc')),
  noKeep: m.validateOptions({ ...applyOpts('sha256:' + 'a'.repeat(64)), keep: undefined }),
  keepOther: m.validateOptions(opts({ keep: 'org-c' })),
  same: m.validateOptions({ copyA: A, copyB: A }),
  ok: m.validateOptions(applyOpts('sha256:' + 'a'.repeat(64))),
  parseDry: m.parseOptions({}, ['--copy-a', A, '--copy-b', B]).ok,
  parseApplyNoPhrase: m.parseOptions({ PPBF_DRILL_DUPLICATES_APPLY: 'true' }, ['--copy-a', A, '--copy-b', B, '--keep', A]).refusal.reason,
};
console.log(JSON.stringify(out));
`;

const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', HARNESS], { cwd: webRoot, encoding: 'utf8' }));

describe('duplicate reference drills: report', () => {
  test('counts readers per copy and writes nothing', () => {
    expect(out.report.status).toBe('report');
    expect(out.report.noWrites).toBe(true);
    expect(out.report.onlyA).toEqual(['onlyA']);
    expect(out.report.by['read-copy-a-only']).toEqual(['d1']);
    expect(out.report.by['read-copy-b-only']).toEqual(['d2', 'd4']);
    expect(out.report.d1.copy_a).toEqual({ adopted: 1, direct: {}, downstream: { assignments: 2 } });
  });

  test('a pair read on both sides is refused and reported', () => {
    expect(out.report.by['refused-read-both-sides']).toEqual(['d3']);
    expect(out.report.d3.copy_a.adopted).toBe(1);
    expect(out.report.d3.copy_b.direct).toEqual({ workout_template_items: 1 });
  });

  test('an unknown foreign key into the library refuses', () => {
    expect(out.unknown.reason).toBe('UNKNOWN_FOREIGN_KEY');
    expect(out.unknown.fks).toEqual(['mystery.mystery_fk']);
  });
});

describe('duplicate reference drills: review findings', () => {
  test('floor-test marks and track-block references count as readers', () => {
    expect(out.readers.by['refused-delete-side-is-read']).toEqual(['d1', 'd2', 'd3']);
    expect(out.readers.by.deletable).toEqual(['d4']);
  });

  test('a content difference between copies is reported and changes the fingerprint', () => {
    expect(out.content.differs).toEqual(['d1']);
    expect(out.content.sameFp).toBe(false);
  });

  test('the lock covers the cascaded tables and the track blocks', () => {
    expect(out.lock.status).toBe('applied');
    for (const t of ['drill_scale_levels', 'drill_floor_validations', 'track_blocks', 'assignments', 'drills']) {
      expect(out.lock.sql).toContain('pilot."' + t + '"');
    }
  });

  test('a trigger on any locked table refuses before a delete', () => {
    expect(out.trigger).toEqual({ reason: 'UNKNOWN_TRIGGER', deleted: null });
    expect(out.trigReport).toBe('UNKNOWN_TRIGGER');
  });

  test('a before-insert trigger (drills default lineage id) does not refuse', () => {
    expect(out.insertTrigger).toBe('applied');
  });
});

describe('duplicate reference drills: apply', () => {
  test('which copy is kept decides which side may be deleted', () => {
    expect(out.keepReport.by.deletable).toEqual(['d1']);
    expect(out.keepReport.by['refused-delete-side-is-read']).toEqual(['d2', 'd4']);
    expect(out.keepReport.by['refused-read-both-sides']).toEqual(['d3']);
    expect(out.keepB.deletable).toEqual(['d2', 'd4']);
    expect(out.keepB['refused-delete-side-is-read']).toEqual(['d1']);
  });

  test('with the reviewed fingerprint it deletes only the unread copy of the clean pair', () => {
    expect(out.applied.status).toBe('applied');
    expect(out.applied.deleted).toBe(1);
    expect(out.applied.call).toEqual({ org: 'org-b', ids: ['d1'] });
    expect(out.applied.aCount).toBe(5); // the kept copy is untouched
    expect(out.applied.refused.map((p: { drill_id: string }) => p.drill_id)).toEqual(['d2', 'd3', 'd4']);
    expect(out.applied.audit.drill_ids_deleted).toEqual(['d1']);
  });

  test('a wrong fingerprint refuses before any delete and rolls back', () => {
    expect(out.wrong).toEqual({ status: 'refused', reason: 'PLAN_FINGERPRINT_MISMATCH', deleted: null, rolledBack: true });
  });

  test('a reader that appears after the reviewed report changes the fingerprint and stops the apply', () => {
    expect(out.changed).toEqual({ reason: 'PLAN_FINGERPRINT_MISMATCH', deleted: null });
  });

  test('pairs read on both sides are never deleted: nothing to apply', () => {
    expect(out.allRead.status).toBe('nothing-to-apply');
    expect(out.allRead.by).toEqual({ 'refused-read-both-sides': 4 });
    expect(out.allRead.deleted).toBeNull();
  });

  test('the phrase, the fingerprint and the kept copy are all required', () => {
    expect(out.options.noPhrase).toBe('APPLY_WITHOUT_CONFIRM_PHRASE');
    expect(out.options.noFingerprint).toBe('APPLY_WITHOUT_EXPECTED_FINGERPRINT');
    expect(out.options.badFingerprint).toBe('INVALID_EXPECTED_FINGERPRINT');
    expect(out.options.noKeep).toBe('APPLY_WITHOUT_KEEP');
    expect(out.options.keepOther).toBe('KEEP_NOT_ONE_OF_THE_TWO');
    expect(out.options.same).toBe('ORGANIZATIONS_NOT_DIFFERENT');
    expect(out.options.ok).toBeNull();
    expect(out.options.parseDry).toBe(true);
    expect(out.options.parseApplyNoPhrase).toBe('APPLY_WITHOUT_CONFIRM_PHRASE');
  });
});
