import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { withPoolClient, withTransaction } from '@/src/server/pilot/db';
import { ConflictError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { tryTakeTrainingExportLock } from '@/src/server/pilot/teachShadow/exportLock';
import { exportTrainingData, listTrainingExports } from '@/src/server/pilot/teachShadow/trainingExport';

export const runtime = 'nodejs';

/**
 * The governed export (lane PUNCH-1, PR 8b-2; item 8 design comment 7412497158,
 * GO 7412772776). Body points leave the app only through an export the
 * organization admin runs while signed in (OD-2026-12-03-016, Q6 A).
 *
 *   POST  builds one export (trainingExport.ts), writes its log, items and audit
 *         row in one REPEATABLE READ transaction, and returns the manifest as
 *         the exact text whose hash was logged, with the takes left out counted
 *         by reason. Nothing to export is a 409 carrying those counts.
 *   GET   this gym's exports: date, versions, files per split, and whether
 *         footage was withdrawn since or a take is no longer confirmed
 *         adults-only. export_id is the one id: the manifest carries no date,
 *         so it is what ties a listed export to a manifest kept elsewhere.
 *
 * WHO: an organization admin only (requireRole reads the legacy 'admin' as the
 * same role); no coach, no platform_owner. No account id is returned; who ran
 * an export is the audit row's actor (8-Q1 A).
 *
 * ONE AT A TIME: POST holds a pool client for its transaction while the module
 * takes a second (bodyPoints.ts listBodyDataForSet), and the pool is ten
 * clients with no connect timeout (db.ts), so ten exports at once would wedge
 * it. So one export per server process (refused before any client is taken),
 * and one per gym across processes (an advisory lock), which also stops a
 * double click making two exports. Both refusals are the same 409.
 */

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0' } as const;

/** Refusals too, as media-consent's noStore: an error about this gym's export is still this gym's. */
function noStore(response: NextResponse): NextResponse {
  response.headers.set('Cache-Control', PRIVATE_NO_STORE['Cache-Control']);
  return response;
}

/* The per-gym lock is teachShadow/exportLock.ts, shared with a hold-out (11F-F2), which holds it while it runs:
   so "busy" names both (Q1 A on #2746). */
const busy = () => new ConflictError('An export or a hold-out is running. Try again when it finishes.', 'TEACH_TRAINING_EXPORT_BUSY');
/** Serialization failure and deadlock: something the export read changed before it committed. */
const FOOTAGE_CHANGED = new Set(['40001', '40P01']);
let exportRunning = false;

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin']);

    const rows = await withPoolClient((client) => listTrainingExports(client, principal.organizationId));
    const exports = rows.map((row) => ({
      export_id: row.export_id,
      exported_at: row.exported_at,
      ontology_versions: row.ontology_versions,
      files_by_split: row.files_by_split,
      footage_withdrawn_since: row.footage_withdrawn_since,
      no_longer_confirmed_adults_only: row.no_longer_confirmed_adults_only,
      held_out_since_in_training: row.held_out_since_in_training,
    }));
    return NextResponse.json({ ok: true, exports }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return noStore(jsonError(error));
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin']);

    if (exportRunning) throw busy();
    exportRunning = true;
    let built;
    try {
      built = await withTransaction(async (client) => {
        // First statement of the transaction: the module reads the split and the gold from one snapshot.
        await client.query('set transaction isolation level repeatable read');
        // REPEATABLE READ takes its snapshot at the first statement after the SET, this select, a moment
        // before the lock is known to be held: an export of this gym committed in that moment is not seen
        // by this one. Accepted: both are kept, and the next export sees both. The same moment lets a hold-out
        // committed just before the lock is granted go unseen: exportLock.ts says so, and the list marks it.
        if (!(await tryTakeTrainingExportLock(client, principal.organizationId))) throw busy();
        const result = await exportTrainingData(client, principal.organizationId);
        await writePilotAuditEvent({
          event_type: 'create',
          actor_account_id: principal.accountId,
          actor_role: principal.role,
          organization_id: principal.organizationId,
          entity_type: 'teach_training_export',
          entity_id: result.exportId,
          details: { ontology_versions: result.ontologyVersions, files_by_split: result.filesBySplit },
          shadow_mirror: false,
        }, client);
        return result;
      });
    } finally {
      exportRunning = false;
    }
    return NextResponse.json(
      { ok: true, manifest_json: built.manifestJson, left_out: built.leftOut },
      { headers: PRIVATE_NO_STORE },
    );
  } catch (error) {
    if (error instanceof ConflictError && 'leftOut' in error) {
      return NextResponse.json(
        { error: error.message, code: error.code, left_out: error.leftOut },
        { status: 409, headers: PRIVATE_NO_STORE },
      );
    }
    if (FOOTAGE_CHANGED.has((error as { code?: unknown } | null)?.code as string)) {
      return noStore(jsonError(new ConflictError('The footage changed while the export was being built. Try again.', 'TEACH_TRAINING_EXPORT_CHANGED')));
    }
    return noStore(jsonError(error));
  }
}
