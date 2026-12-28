import Link from 'next/link';

import type { PublicGearProduct } from '@/src/server/pilot/gearCatalog';
import { GEAR_INTRO, buyWords, canBuyOnline, gearPriceLine, gearShelves, isWholeStore, noBuyLine, stockLine } from '@/src/shared/publicGear';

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
        Gear Store
      </h2>
      <p className="t-body mt-[var(--s3)] max-w-[68ch]">
        {GEAR_INTRO}
      </p>
      <ul className="mt-[var(--s6)] grid list-none gap-[var(--s4)] p-0 sm:grid-cols-2 lg:grid-cols-3">
        {gearShelves(products).flatMap((shelf) => shelf.items).slice(0, SHOWN).map((product) => (
          <li
            key={product.product_id}
            className="mat-paper flex flex-col rounded-[var(--r-md)] border border-[color:rgb(var(--brass-800-rgb)_/_0.34)] p-[var(--s5)]"
          >
            {product.brand ? <p className="t-label mb-[var(--s2)]">{product.brand}</p> : null}
            <h3 className="t-command" style={{ fontSize: 'var(--t-md)' }}>
              {product.name}
            </h3>
            <p className={isWholeStore(product) ? 't-body mt-[var(--s3)]' : 't-command mt-[var(--s3)]'} style={isWholeStore(product) ? undefined : { fontSize: 'var(--t-lg)' }}>
              {gearPriceLine(product)}
            </p>
            {stockLine(product) ? <p className="t-body">{stockLine(product)}</p> : null}
            <div className="mt-auto pt-[var(--s4)]">
              {canBuyOnline(product) ? (
                <a
                  href={product.checkout_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  // Starts with the visible words, so a voice command for them still finds it.
                  aria-label={`${buyWords(product)}: ${product.name}`}
                  className="btn min-w-0 max-w-full text-sm [overflow-wrap:anywhere] sm:text-base"
                >
                  {buyWords(product)}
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
          {products.length > SHOWN ? 'See more in the store' : 'Open the store'}
        </Link>
      </p>
    </section>
  );
}
