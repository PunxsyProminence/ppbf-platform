import Link from 'next/link';

import type { PublicGearProduct } from '@/src/server/pilot/gearCatalog';
import { GEAR_AVAILABILITY_LABEL, canBuyOnline, formatGearPrice, noBuyLine } from '@/src/shared/publicGear';

/** Two rows on a computer. The rest are one tap away in the shop. */
const SHOWN = 6;

/**
 * The gym's shop on its own front page. The homepage renders it only when
 * something is for sale: an empty shelf on the front page reads as a broken
 * one (gearCatalog.ts says the same of an empty shop).
 *
 * It links out to the hosted checkout, like the shop page, and never takes a
 * card, a name or an address.
 */
export default function HomeShopSection({
  products,
  organizationId,
}: {
  readonly products: readonly PublicGearProduct[];
  readonly organizationId: string;
}) {
  return (
    <section
      id="shop"
      aria-labelledby="shop-heading"
      className="mx-auto w-full max-w-[1000px] px-[var(--s5)] py-[var(--s7)] lg:px-[var(--s6)]"
    >
      <h2 id="shop-heading" className="t-command" style={{ fontSize: 'var(--t-xl)' }}>
        Equipment Store
      </h2>
      <p className="t-body mt-[var(--s3)] max-w-[68ch]">
        Every purchase supports the gym. Checkout is handled by our payment provider &mdash; your card details are
        never entered on this site.
      </p>
      <ul className="mt-[var(--s6)] grid list-none gap-[var(--s4)] p-0 sm:grid-cols-2 lg:grid-cols-3">
        {products.slice(0, SHOWN).map((product) => (
          <li
            key={product.product_id}
            className="mat-paper flex flex-col rounded-[var(--r-md)] border border-[color:rgb(var(--brass-800-rgb)_/_0.34)] p-[var(--s5)]"
          >
            {product.brand ? <p className="t-label mb-[var(--s2)]">{product.brand}</p> : null}
            <h3 className="t-command" style={{ fontSize: 'var(--t-md)' }}>
              {product.name}
            </h3>
            <p className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-lg)' }}>
              {formatGearPrice(product.retail_price_cents)}
            </p>
            <p className="t-body">{GEAR_AVAILABILITY_LABEL[product.availability]}</p>
            <div className="mt-auto pt-[var(--s4)]">
              {canBuyOnline(product) ? (
                <a
                  href={product.checkout_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  // Starts with the visible word, so a voice command for "Buy" still finds it.
                  aria-label={`Buy ${product.name}`}
                  className="btn text-sm sm:text-base"
                >
                  Buy
                </a>
              ) : (
                <p className="t-body">{noBuyLine(product)}</p>
              )}
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-[var(--s5)]">
        <Link href={`/store/${encodeURIComponent(organizationId)}`} className="btn btn--ghost text-sm sm:text-base">
          {products.length > SHOWN ? `See all ${products.length} items` : 'Open the store'}
        </Link>
      </p>
    </section>
  );
}
