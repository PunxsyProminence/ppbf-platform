import { listPublicGear, type PublicGearProduct } from './gearCatalog';
import { OPERATING_ORGANIZATION_ID } from './organizationProfileStore';

/**
 * What the operating gym has on public sale, for its homepage.
 *
 * Reads through listPublicGear, so it can only carry what the public shop
 * already carries: no cost, no supplier.
 *
 * THE SHOP NEVER TAKES THE HOMEPAGE DOWN. This never throws. A read that fails
 * or runs past READ_TIMEOUT_MS answers "nothing to show", and is not tried
 * again for FAILURE_HOLD_MS, so a hung database costs one visitor a short wait
 * and not every visitor. The footer still links the shop, which says for
 * itself when it could not load.
 *
 * A PRICE IS AT MOST A MINUTE OLD. The list is held for CACHE_MS and then read
 * again before it is shown. The gym's profile may be served stale while it
 * refreshes; a price, or an item the gym has taken off sale, may not.
 */
const CACHE_MS = 60_000;
export const READ_TIMEOUT_MS = 2_500;
const FAILURE_HOLD_MS = 20_000;

let held: { products: PublicGearProduct[]; until: number } | null = null;
let inFlight: Promise<PublicGearProduct[]> | null = null;

/** Test seam: forget the held list and any read in flight. */
export function clearHomepageGearCache(): void {
  held = null;
  inFlight = null;
}

function startRead(): Promise<PublicGearProduct[]> {
  const read: Promise<PublicGearProduct[]> = listPublicGear(OPERATING_ORGANIZATION_ID)
    .then(
      (products) => {
        // An item the gym cannot supply just now stays in the shop, and off the front page.
        const onSale = products.filter((product) => product.availability !== 'unavailable');
        if (inFlight === read) held = { products: onSale, until: Date.now() + CACHE_MS };
        return onSale;
      },
      (error: unknown) => {
        console.error('HOMEPAGE_GEAR_UNAVAILABLE', error instanceof Error ? error.message : 'unknown');
        if (inFlight === read) held = { products: [], until: Date.now() + FAILURE_HOLD_MS };
        return [];
      },
    )
    .finally(() => {
      if (inFlight === read) inFlight = null;
    });
  return read;
}

export async function getHomepageGear(): Promise<PublicGearProduct[]> {
  // Outside production with no database configured (the e2e dev server, a fresh
  // checkout) there is no shop to read, and asking logs an error on every render.
  if (process.env.NODE_ENV !== 'production' && !process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim()) return [];
  if (held && Date.now() < held.until) return held.products;

  inFlight ??= startRead();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<PublicGearProduct[]>((resolve) => {
    timer = setTimeout(() => {
      // Everyone after this visitor is answered at once. If the read does land, it replaces this.
      held = { products: [], until: Date.now() + FAILURE_HOLD_MS };
      resolve([]);
    }, READ_TIMEOUT_MS);
    (timer as { unref?: () => void }).unref?.();
  });
  return Promise.race([inFlight, gaveUp]).finally(() => clearTimeout(timer));
}
