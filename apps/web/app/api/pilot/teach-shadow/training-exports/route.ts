import { NextResponse, type NextRequest } from 'next/server';

import { requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { withPoolClient, withTransaction } from '@/src/server/pilot/db';
import { ConflictError } from '@/src/server/pilot/errors';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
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
 */

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0' } as const;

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
    }));
    return NextResponse.json({ ok: true, exports }, { headers: PRIVATE_NO_STORE });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin']);

    const built = await withTransaction(async (client) => {
      // First statement of the transaction: the module reads the split and the gold from one snapshot.
      await client.query('set transaction isolation level repeatable read');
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
    return jsonError(error);
  }
}
