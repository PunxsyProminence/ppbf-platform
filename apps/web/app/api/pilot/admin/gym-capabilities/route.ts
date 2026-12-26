import { NextResponse, type NextRequest } from 'next/server';
import type { PoolClient } from 'pg';

import { requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { queryOne, withTransaction } from '@/src/server/pilot/db';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import { isPlatformLibraryOrganization } from '@/src/server/pilot/platformLibraryScope';

export const runtime = 'nodejs';

function toCapabilityAccess(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const source = value as Record<string, unknown>;
  const result: Record<string, boolean> = {};

  for (const [key, rawValue] of Object.entries(source)) {
    if (typeof rawValue === 'boolean') {
      result[key] = rawValue;
    }
  }

  return result;
}

// A gym's capability flags are that gym's own, read and saved from /admin by
// its admin for the gym of the session. That is gym work, and platform_owner
// is refused there (OD-2026-10-10-004 ruling 3).
//
// One use is platform work and stays: seeding a new gym, where the platform
// owner sets the first flags of a gym that has none. (No screen sends it today:
// the new-gym wizard's feature step was removed.) So platform_owner is
// refused on GET (it reads a gym's flags through platform/gym-summary), and
// admitted on POST only when the body names the gym with organization_id.
// Without that id the write would land on the gym of its own session, which is
// exactly the gym work the ruling removes, so it is refused. And it only seeds:
// a gym that already has a capability row, its own session gym included, is
// refused by the write itself (seedGymCapabilities). Every seed is audited
// under the gym acted on. Every other role keeps resolving strictly from its
// own session; an organization_id it sends is ignored.
const GYM_ADMIN_ROLES = ['organization_admin', 'admin'] as const;

function resolveWriteOrganizationId(
  principal: { role: string; organizationId: string },
  requestedOrganizationId: unknown,
): string {
  if (principal.role !== 'platform_owner') {
    return principal.organizationId;
  }
  const named = typeof requestedOrganizationId === 'string' ? requestedOrganizationId.trim() : '';
  if (!named) {
    throw new Error('Forbidden: the platform owner sets capabilities only for a gym it names');
  }
  // The platform evidence shelf is not a gym and has no features to switch on.
  if (isPlatformLibraryOrganization(named)) {
    throw new Error('Unsupported organization_id');
  }
  return named;
}

// The platform owner's only write: the first flags of a gym that has none. The
// check and the write are one statement, decided by the table's primary key on
// organization_id, so there is no gap between "has it a row?" and the insert:
// of two seeds at once the second waits for the first to finish, and inserts
// only if the first rolled back. Anything but one inserted row is refused, with
// the same answer a role this route does not admit gets.
async function seedGymCapabilities(
  client: PoolClient,
  organizationId: string,
  capabilityAccess: Record<string, boolean>,
  accountId: string,
): Promise<void> {
  const inserted = await client.query(
    `insert into pilot.admin_gym_capability_access (
       organization_id,
       capability_access,
       updated_by_account_id,
       updated_at
     ) values ($1, $2, $3, now())
     on conflict (organization_id) do nothing`,
    [organizationId, JSON.stringify(capabilityAccess), accountId],
  );
  if (inserted.rowCount !== 1) {
    throw new Error('Forbidden: role not allowed');
  }
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, [...GYM_ADMIN_ROLES]);

    const row = await queryOne<{ capability_access: unknown }>(
      `select capability_access
       from pilot.admin_gym_capability_access
       where organization_id = $1`,
      [principal.organizationId],
    );

    return NextResponse.json({
      ok: true,
      capabilityAccess: toCapabilityAccess(row?.capability_access),
    });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['platform_owner', ...GYM_ADMIN_ROLES]);

    // A body that is not a JSON object is refused rather than read as "no
    // flags": an array or a string used to store an empty set over the gym's
    // flags, and null answered 500.
    const body = (await request.json().catch(() => null)) as
      | { capabilityAccess?: unknown; organization_id?: unknown }
      | null;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('Request body must be a JSON object');
    }
    const organizationId = resolveWriteOrganizationId(principal, body.organization_id);
    // The flags must be sent as an object. A missing or misspelled field used
    // to be read as "no flags" and stored an empty set over the gym's own; an
    // explicit {} still clears them.
    const sentAccess = body.capabilityAccess;
    if (!sentAccess || typeof sentAccess !== 'object' || Array.isArray(sentAccess)) {
      throw new Error('Request body must carry capabilityAccess as a JSON object');
    }
    const capabilityAccess = toCapabilityAccess(sentAccess);

    // One transaction, so the platform owner's write to a gym always has its
    // record and a failed record leaves the gym's flags unchanged.
    await withTransaction(async (client) => {
      if (principal.role === 'platform_owner') {
        await seedGymCapabilities(client, organizationId, capabilityAccess, principal.accountId);
        await writePilotAuditEvent(
          {
            event_type: 'update',
            actor_account_id: principal.accountId,
            actor_role: principal.role,
            // The organization acted ON, not the actor's own: the row has to
            // appear in the log of the gym whose flags were set.
            organization_id: organizationId,
            entity_type: 'gym_capability_access',
            entity_id: organizationId,
            details: { capability_access: capabilityAccess },
          },
          client,
        );
        return;
      }

      await client.query(
        `insert into pilot.admin_gym_capability_access (
           organization_id,
           capability_access,
           updated_by_account_id,
           updated_at
         ) values ($1, $2, $3, now())
         on conflict (organization_id) do update
         set capability_access = excluded.capability_access,
             updated_by_account_id = excluded.updated_by_account_id,
             updated_at = now()`,
        [organizationId, JSON.stringify(capabilityAccess), principal.accountId],
      );
    });

    return NextResponse.json({ ok: true });
  } catch (error) {
    return jsonError(error);
  }
}
