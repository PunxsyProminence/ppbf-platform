import { NextResponse, type NextRequest } from 'next/server';

import { isOrganizationAdminRole, requireRole } from '@/src/server/pilot/access';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import { jsonError, requirePrincipal } from '@/src/server/pilot/http';
import {
  gearMargin,
  createGearProduct,
  gearValidationError,
  listGearForOrganization,
  parseSaveMode,
  updateGearProduct,
  type GearProductInput,
} from '@/src/server/pilot/gearCatalog';
import { getVendorForOrganization } from '@/src/server/pilot/gearVendors';

export const runtime = 'nodejs';

/**
 * The gym's own view of its equipment catalogue: what it paid, what it charges,
 * and what is on public sale.
 *
 * ORGANIZATION ADMIN ONLY, gym from the session. The wholesale cost is the
 * gym's negotiated position with a supplier -- not the platform owner's to
 * read across gyms, and not a coach's either. The same boundary the PIN
 * directory and the roster import hold, for a different reason: this one is
 * commercial confidence rather than a child's credentials.
 *
 * The board's Treasurer reads margin through the board summary, which is
 * organization-level aggregate and carries no athlete data -- not through this
 * route.
 */

function toCents(value: unknown): number {
  // Accepts cents as an integer, because a form that sends "12.99" and a server
  // that multiplies by 100 is how a catalogue acquires off-by-one-cent prices
  // (12.99 * 100 is 1298.9999999999998). The client does the conversion once,
  // deliberately, and sends whole cents.
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value)) {
    return NaN;
  }
  return value;
}

export async function GET(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin']);
    if (!isOrganizationAdminRole(principal.role)) {
      throw new Error('Forbidden: role not allowed');
    }

    const products = await listGearForOrganization(principal.organizationId);

    return NextResponse.json({
      ok: true,
      organization_id: principal.organizationId,
      items: products.map((product) => ({ ...product, ...gearMargin(product) })),
    });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const principal = await requirePrincipal(request);
    requireRole(principal, ['organization_admin']);
    if (!isOrganizationAdminRole(principal.role)) {
      throw new Error('Forbidden: role not allowed');
    }

    const body = (await request.json()) as Record<string, unknown>;

    // First, before anything is read or written: a request that does not say
    // whether it is adding or changing is a page left open across an update.
    const saveMode = parseSaveMode(body);

    const input: GearProductInput = {
      product_id: String(body.product_id ?? '').trim(),
      name: String(body.name ?? '').trim(),
      // Public. The brand printed on the product -- a different fact from the
      // supplier account below, with the opposite audience.
      brand: String(body.brand ?? '').trim(),
      description: String(body.description ?? '').trim(),
      category: String(body.category ?? '').trim(),
      // Internal. Which supplier account it was bought on; null when the gym
      // has not recorded one, which is a normal state.
      vendor_id: String(body.vendor_id ?? '').trim() || null,
      wholesale_cost_cents: toCents(body.wholesale_cost_cents),
      retail_price_cents: toCents(body.retail_price_cents),
      listed_publicly: body.listed_publicly === true,
      availability: String(body.availability ?? 'in_stock').trim(),
      checkout_url: String(body.checkout_url ?? '').trim(),
    };

    const invalid = gearValidationError(input);
    if (invalid) {
      throw new Error(invalid);
    }

    // Checked here as well as by the composite foreign key. The key is the
    // real boundary -- it makes naming another gym's supplier account
    // impossible rather than merely refused -- but a raw foreign-key violation
    // reaches jsonError() with no recognized prefix and comes back as a masked
    // 500 telling the admin the server broke. A named refusal tells them the
    // supplier is not one of theirs.
    if (input.vendor_id && !(await getVendorForOrganization(principal.organizationId, input.vendor_id))) {
      throw new Error('Unsupported vendor: no supplier with that id is recorded for this gym');
    }

    // The write itself refuses a taken id (create) or a row that changed since
    // it was opened (update), so the audit below is written only for a save
    // that changed a row, never for a refusal.
    if (saveMode.mode === 'create') {
      await createGearProduct(principal.organizationId, input);
    } else {
      await updateGearProduct(principal.organizationId, input, saveMode.expectedVersion);
    }

    // Listing a product publicly is the consequential act here -- it is the
    // moment a price becomes visible outside the gym -- so the audit records
    // that flag explicitly rather than only that a row changed. The cost is
    // NOT written into the audit detail: audit events are read on screens with
    // wider audiences than this route has.
    await writePilotAuditEvent({
      event_type: 'update',
      actor_account_id: principal.accountId,
      actor_role: principal.role,
      organization_id: principal.organizationId,
      entity_type: 'gear_product',
      entity_id: input.product_id,
      details: {
        action: 'gear_product_saved',
        mode: saveMode.mode,
        listed_publicly: input.listed_publicly,
        availability: input.availability,
        has_checkout_link: input.checkout_url !== '',
        // The vendor id is recorded because it is an id, and knowing which
        // supplier a product was attributed to is the point of the audit. The
        // account number and terms behind that id are not, and never reach
        // here -- see gear-vendors/route.ts.
        vendor_id: input.vendor_id,
      },
    });

    return NextResponse.json({ ok: true, product_id: input.product_id });
  } catch (error) {
    return jsonError(error);
  }
}
