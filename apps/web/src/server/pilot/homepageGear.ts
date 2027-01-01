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
 * and not every visitor. One query is out at a time; one that has not settled
 * after ABANDON_MS is given up for a new one, so a dead connection cannot keep
 * the shop off the page. The footer still links the shop, which says for
 * itself when it could not load.
 *
 * A PRICE IS AT MOST A MINUTE OLD. The list is held until CACHE_MS after its
 * read began, and then read again before it is shown. The gym's profile may be
 * served stale while it refreshes; a price, or an item the gym has taken off
 * sale, may not.
 */
const CACHE_MS = 60_000;
export const READ_TIMEOUT_MS = 2_500;
const FAILURE_HOLD_MS = 20_000;
const ABANDON_MS = 5 * 60_000;

let held: { products: PublicGearProduct[]; until: number } | null = null;
let inFlight: { read: Promise<PublicGearProduct[]>; startedAt: number } | null = null;

/** Test seam: forget the held list and any read in flight. */
export function clearHomepageGearCache(): void {
  held = null;
  inFlight = null;
}

function startRead(): { read: Promise<PublicGearProduct[]>; startedAt: number } {
  const startedAt = Date.now();
  const read: Promise<PublicGearProduct[]> = listPublicGear(OPERATING_ORGANIZATION_ID)
    .then(
      (products) => {
        // An item the gym cannot supply just now stays in the shop, and off the front page.
        const onSale = products.filter((product) => product.availability !== 'unavailable');
        if (inFlight?.read === read) held = { products: onSale, until: startedAt + CACHE_MS };
        return onSale;
      },
      (error: unknown) => {
        console.error('HOMEPAGE_GEAR_UNAVAILABLE', error instanceof Error ? error.message : 'unknown');
        if (inFlight?.read === read) held = { products: [], until: Date.now() + FAILURE_HOLD_MS };
        return [];
      },
    )
    .finally(() => {
      if (inFlight?.read === read) inFlight = null;
    });
  return { read, startedAt };
}

export async function getHomepageGear(): Promise<PublicGearProduct[]> {
  // Outside production with no database configured (the e2e dev server, a fresh
  // checkout) there is no shop to read, and asking logs an error on every render.
  if (process.env.NODE_ENV !== 'production' && !process.env.AZURE_POSTGRES_CONNECTION_STRING?.trim()) return [];
  if (held && Date.now() < held.until) return held.products;

  if (!inFlight || Date.now() - inFlight.startedAt >= ABANDON_MS) inFlight = startRead();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<PublicGearProduct[]>((resolve) => {
    timer = setTimeout(() => {
      // Everyone after this visitor is answered at once. If the read does land, it replaces this.
      console.error('HOMEPAGE_GEAR_UNAVAILABLE', `no answer after ${READ_TIMEOUT_MS} ms`);
      held = { products: [], until: Date.now() + FAILURE_HOLD_MS };
      resolve([]);
    }, READ_TIMEOUT_MS);
    (timer as { unref?: () => void }).unref?.();
  });
  return Promise.race([inFlight.read, gaveUp]).finally(() => clearTimeout(timer));
}
