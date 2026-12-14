import { NextRequest } from 'next/server';

import { POST } from './route';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import type { PilotPrincipal } from '@/src/server/pilot/auth';
import { ConflictError, NotFoundError } from '@/src/server/pilot/errors';
import { createGearProduct, updateGearProduct } from '@/src/server/pilot/gearCatalog';
import { getVendorForOrganization } from '@/src/server/pilot/gearVendors';
import { requirePrincipal } from '@/src/server/pilot/http';

/**
 * Merged file: the cent and role hardening from #193, and the brand/vendor
 * cases from the vendor-records slice. Both were written against this route at
 * the same time and neither set is redundant -- #193 pins the money and the
 * role boundary, this slice pins the public/confidential split between the
 * brand on a product and the gym's account with that supplier.
 */

jest.mock('@/src/server/pilot/http', () => {
  const actual = jest.requireActual('@/src/server/pilot/http');
  return { ...actual, requirePrincipal: jest.fn() };
});

jest.mock('@/src/server/pilot/gearCatalog', () => {
  const actual = jest.requireActual('@/src/server/pilot/gearCatalog');
  return { ...actual, createGearProduct: jest.fn(), updateGearProduct: jest.fn(), listGearForOrganization: jest.fn() };
});

jest.mock('@/src/server/pilot/gearVendors', () => ({ getVendorForOrganization: jest.fn() }));

jest.mock('@/src/server/pilot/audit', () => ({
  writePilotAuditEvent: jest.fn(),
}));

const mockRequirePrincipal = requirePrincipal as jest.Mock;
const mockUpsert = createGearProduct as jest.Mock;
const mockUpdate = updateGearProduct as jest.Mock;
const mockGetVendor = getVendorForOrganization as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;

const VALID_BODY = {
  mode: 'create',
  product_id: 'gloves-12oz',
  name: 'Training gloves',
  brand: 'Everlast',
  description: '',
  category: 'gloves',
  vendor_id: 'everlast',
  wholesale_cost_cents: 2000,
  retail_price_cents: 4000,
  listed_publicly: true,
  availability: 'in_stock',
  checkout_url: 'https://checkout.example.test/gloves',
};

function principal(overrides: Partial<PilotPrincipal> = {}): PilotPrincipal {
  return {
    accountId: 'admin-1',
    role: 'organization_admin',
    organizationId: 'org-1',
    athleteId: null,
    sessionToken: 'token',
    authProvider: 'microsoft',
    ...overrides,
  } as PilotPrincipal;
}

function post(overrides: Record<string, unknown> = {}) {
  return POST(
    new NextRequest('http://localhost/api/pilot/admin/gear', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...VALID_BODY, ...overrides }),
    }),
  );
}

beforeEach(() => {
  jest.resetAllMocks();
  mockRequirePrincipal.mockResolvedValue(principal());
  mockUpsert.mockResolvedValue(undefined);
  mockUpdate.mockResolvedValue(undefined);
  mockGetVendor.mockResolvedValue({ vendor_id: 'everlast', vendor_name: 'Everlast' });
  mockAudit.mockResolvedValue(undefined);
});

// ---------------------------------------------------------------------------
// Money and roles (#193)
// ---------------------------------------------------------------------------

test.each([
  ['wholesale_cost_cents', 12.5],
  ['retail_price_cents', 99.5],
])('rejects fractional cents in %s', async (field, value) => {
  const response = await post({ [field]: value });
  const body = await response.json();

  expect(response.status).toBe(400);
  expect(body.error).toMatch(/whole number of cents/i);
  expect(mockUpsert).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('writes whole cents only to the organization from the session', async () => {
  const response = await post();
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body).toEqual({ ok: true, product_id: 'gloves-12oz' });
  expect(mockUpsert).toHaveBeenCalledWith(
    'org-1',
    expect.objectContaining({
      wholesale_cost_cents: 2000,
      retail_price_cents: 4000,
    }),
  );
  expect(mockAudit).toHaveBeenCalledTimes(1);
});

test('refuses the platform owner and does not write', async () => {
  mockRequirePrincipal.mockResolvedValue(
    principal({
      accountId: 'platform-owner',
      role: 'platform_owner',
      organizationId: 'platform',
    }),
  );

  const response = await post();

  expect(response.status).toBe(403);
  expect(mockUpsert).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

test('refuses a coach and does not write', async () => {
  // Refused for a different reason than the platform owner above: the cost and
  // the supplier account are commercial confidence, not coaching information.
  mockRequirePrincipal.mockResolvedValue(principal({ accountId: 'coach-1', role: 'coach' }));

  const response = await post();

  expect(response.status).toBe(403);
  expect(mockUpsert).not.toHaveBeenCalled();
  expect(mockGetVendor).not.toHaveBeenCalled();
  expect(mockAudit).not.toHaveBeenCalled();
});

// ---------------------------------------------------------------------------
// Brand and supplier: the public/confidential split
// ---------------------------------------------------------------------------

describe('brand and supplier on a product', () => {
  it('saves both, and looks the supplier up within the gym', async () => {
    const response = await post();

    expect(response.status).toBe(200);
    expect(mockGetVendor).toHaveBeenCalledWith('org-1', 'everlast');
    expect(mockUpsert).toHaveBeenCalledWith('org-1', expect.objectContaining({
      brand: 'Everlast',
      vendor_id: 'everlast',
    }));
  });

  it('accepts a product with no supplier recorded', async () => {
    // A normal state -- most of the catalogue predates the vendor table, and a
    // gym may know what it has before it records where it came from.
    await post({ vendor_id: '' });

    expect(mockGetVendor).not.toHaveBeenCalled();
    expect(mockUpsert).toHaveBeenCalledWith('org-1', expect.objectContaining({ vendor_id: null }));
  });

  it('accepts a product with no brand', async () => {
    await post({ brand: '' });

    expect(mockUpsert).toHaveBeenCalledWith('org-1', expect.objectContaining({ brand: '' }));
  });

  it('refuses a brand long enough to be a description', async () => {
    const response = await post({ brand: 'E'.repeat(200) });
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(payload.error).toMatch(/^Unsupported brand/);
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});

describe('a product cannot name another gym supplier account', () => {
  it('refuses a vendor that is not this gym own, with a reason rather than a 500', async () => {
    // The composite foreign key is the real boundary. This is the named
    // refusal in front of it: a raw foreign-key violation reaches jsonError()
    // with no recognized prefix and comes back as "Internal server error",
    // which tells the admin nothing.
    mockGetVendor.mockResolvedValue(null);

    const response = await post();
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(payload.error).toMatch(/^Unsupported vendor/);
    expect(payload.error).not.toMatch(/internal server error/i);
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it('looks the supplier up against the session gym, never a gym named in the body', async () => {
    mockRequirePrincipal.mockResolvedValue(principal({ organizationId: 'org-2' }));

    await post({ organization_id: 'org-1' });

    expect(mockGetVendor).toHaveBeenCalledWith('org-2', 'everlast');
    expect(mockUpsert.mock.calls[0]?.[0]).toBe('org-2');
  });
});

describe('the audit trail', () => {
  it('records the supplier id and nothing behind it', async () => {
    await post();

    const event = mockAudit.mock.calls[0][0];

    // The id is the point of the record. The account number, tier and terms
    // live in gear_vendors and are never written into an audit detail -- see
    // gear-vendors/route.ts.
    expect(event.details).toMatchObject({ action: 'gear_product_saved', vendor_id: 'everlast' });
    expect(JSON.stringify(event)).not.toMatch(/account_number|discount_tier|net_terms/);
  });
});

// ---------------------------------------------------------------------------
// ADMINFORMS-1a: a save cannot overwrite what the admin did not open
// ---------------------------------------------------------------------------

const VERSION = '2026-12-14 02:35:11.123456+00';

describe('ADMINFORMS-1a: add versus change', () => {
  it('refuses a new item on an id that exists: 409, no audit row', async () => {
    mockUpsert.mockRejectedValue(new ConflictError('That id is already in use. Open that item to change it.'));

    const response = await post();

    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/already in use/i);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('saves a change made to the version that was opened, with the version passed through', async () => {
    const response = await post({ mode: 'update', expected_version: VERSION });

    expect(response.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledWith('org-1', expect.objectContaining({ product_id: 'gloves-12oz' }), VERSION);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockAudit).toHaveBeenCalledTimes(1);
    expect(mockAudit.mock.calls[0][0].details).toMatchObject({ action: 'gear_product_saved', mode: 'update' });
  });

  it('refuses a change to an item that moved on since it was opened: 409, no audit row', async () => {
    mockUpdate.mockRejectedValue(new ConflictError('This item changed after you opened it, possibly by your own last save. Open it again to see what is stored.'));

    const response = await post({ mode: 'update', expected_version: VERSION });

    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/possibly by your own last save/i);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('answers 404 for a change to an item that was removed', async () => {
    mockUpdate.mockRejectedValue(new NotFoundError('That item no longer exists.'));
    const response = await post({ mode: 'update', expected_version: VERSION });
    expect(response.status).toBe(404);
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it.each([
    ['no mode', { mode: undefined }],
    ['an unknown mode', { mode: 'upsert' }],
    ['update without a version', { mode: 'update' }],
    ['update with a malformed version', { mode: 'update', expected_version: "x'; drop table" }],
  ])('answers 400 "out of date" and writes nothing for %s', async (_label, overrides) => {
    const response = await post(overrides);

    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('This page is out of date. Reload it and try again.');
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockAudit).not.toHaveBeenCalled();
  });

  it('answers 400 "out of date", not a masked 500, for a body that is not an object', async () => {
    const response = await POST(
      new NextRequest('http://localhost/api/pilot/admin/gear', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'null',
      }),
    );
    expect(response.status).toBe(400);
    expect(mockUpsert).not.toHaveBeenCalled();
  });
});
