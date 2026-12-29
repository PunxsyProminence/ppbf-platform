'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';

import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import {
  GEAR_INTRO, buyWords, canBuyOnline, gearPriceLine, gearShelves, isWholeStore, noBuyLine, stockLine, type GearAvailability,
} from '@/src/shared/publicGear';

import { StoreCases } from '../StoreRoom';

/**
 * One gym's public store.
 *
 * Public: no session, no gate. Every price shown here is the retail price. The
 * wholesale cost is never fetched by the route behind this page -- it is not
 * hidden in the payload, it is absent from the query -- because what the gym
 * paid its supplier is not the public's to see and may be something the
 * supplier agreement forbids disclosing.
 *
 * Checkout is hosted elsewhere. This page links out; it never collects a card,
 * an address or a name. That keeps the platform's PCI scope where the payment
 * slot doc requires it and means a shopper hands their details to a processor
 * rather than to a youth sports application.
 *
 * A product with no checkout link is shown and marked as not purchasable
 * online, which is the honest state before a processor account exists rather
 * than a dead button.
 */

interface StoreProduct {
  product_id: string;
  name: string;
  /**
   * The brand printed on the product, and public on purpose: a parent buying
   * gloves wants to know they are Everlast. This is NOT the gym's Everlast
   * account -- that is a separate, confidential record the route behind this
   * page does not select and this page has no field for.
   */
  brand: string;
  description: string;
  category: string;
  retail_price_cents: number;
  availability: GearAvailability;
  checkout_url: string;
}

export default function GymStorePage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = use(params);
  const [products, setProducts] = useState<StoreProduct[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  // The gym's name, from the public list of shops (app scrub FAM-22; AS-9
  // Q12 = A, no server change). Until it answers, or if it cannot, the
  // heading says "Gear Store" and names no gym.
  const [gymName, setGymName] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        const response = await fetch(
          `${apiBase()}/api/public/store?organization_id=${encodeURIComponent(organizationId)}`,
          { method: 'GET', credentials: 'omit' },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          error?: string;
          products?: StoreProduct[];
        };
        if (!response.ok) {
          throw new Error(payload.error || 'The shop could not be loaded.');
        }
        setProducts(payload.products ?? []);
        setErrorMessage('');
      } catch (error) {
        setProducts([]);
        setErrorMessage(error instanceof Error ? error.message : 'The shop could not be loaded.');
      } finally {
        setIsLoaded(true);
      }
    })();
  }, [organizationId]);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const response = await fetch(`${apiBase()}/api/public/store`, { method: 'GET', credentials: 'omit' });
        if (!response.ok) return;
        const payload = (await response.json().catch(() => ({}))) as {
          stores?: Array<{ organization_id?: string; organization_name?: string }>;
        };
        const name = payload.stores?.find((store) => store.organization_id === organizationId)?.organization_name?.trim();
        if (live && name) setGymName(name);
      } catch {
        // The heading stays "Gear Store"; the products read is the page.
      }
    })();
    return () => {
      live = false;
    };
  }, [organizationId]);

  if (useRoomLook('gearStore') === 'new') {
    return <StoreCases gymName={gymName} products={products} isLoaded={isLoaded} errorMessage={errorMessage} />;
  }

  return (
    <main className="min-h-screen bg-[var(--canvas-tan)] px-4 py-10 text-[var(--black)]">
      <div className="mx-auto max-w-3xl">
        <Link
          href="/store"
          className="inline-flex min-h-[44px] items-center text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]"
        >
          &larr; All shops
        </Link>

        <h1 className="mt-2 font-display text-3xl font-black tracking-tight">
          {gymName ? `${gymName} Gear Store` : 'Gear Store'}
        </h1>
        <p className="mt-2 text-sm leading-6 text-[var(--gray-dark)]">
          {GEAR_INTRO}
        </p>

        {/* Not blank while the read is out (app scrub FAM-22). */}
        {!isLoaded ? (
          <p className="mt-6 text-sm leading-6 text-[var(--gray-dark)]" role="status">
            Loading this gym&apos;s shop...
          </p>
        ) : null}

        {errorMessage ? (
          <p className="mt-6 border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] px-3 py-2 text-sm">
            {errorMessage}
          </p>
        ) : null}

        {isLoaded && !errorMessage && products.length === 0 ? (
          <p className="mt-6 text-sm leading-6 text-[var(--gray-dark)]">
            Nothing is on sale from this gym just now.
          </p>
        ) : null}

        {gearShelves(products).map((shelf) => (
          <section key={shelf.name} aria-label={shelf.name} className="mt-8">
            <h2 className="font-display text-2xl font-black tracking-tight">{shelf.name}</h2>
            <ul className="mt-3 grid gap-4 sm:grid-cols-2">
              {shelf.items.map((product) => {
                return (
                  <li
                    key={product.product_id}
                    className="flex flex-col border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] p-4"
                  >
                    {product.brand ? (
                      <p className="mt-1 text-[11px] font-mono uppercase tracking-[0.12em] text-[color:var(--brass-800)]">
                        {product.brand}
                      </p>
                    ) : null}
                    <h3 className="mt-1 font-display text-lg font-black tracking-tight">{product.name}</h3>
                    {product.description ? (
                      <p className="mt-2 text-sm leading-6 text-[var(--gray-dark)]">{product.description}</p>
                    ) : null}

                    <p className={isWholeStore(product) ? 'mt-3 text-sm' : 'mt-3 font-display text-2xl font-black'}>
                      {gearPriceLine(product)}
                    </p>
                    {stockLine(product) ? <p className="text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--gray-dark)]">{stockLine(product)}</p> : null}

                    <div className="mt-auto pt-4">
                      {canBuyOnline(product) ? (
                        <a
                          href={product.checkout_url}
                          // Opens the processor's own hosted checkout. noopener is
                          // not optional on a target=_blank link: without it the
                          // opened page can reach back through window.opener.
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-h-[44px] w-full min-w-0 items-center justify-center border-2 border-[var(--black)] bg-[color:var(--brass-800)] px-4 py-2 text-center text-xs [overflow-wrap:anywhere] font-black uppercase tracking-[0.12em] text-[var(--white)]"
                        >
                          {buyWords(product)}<span className="sr-only">: {product.name}</span>
                        </a>
                      ) : (
                        /* FAM-21 (lane U1): a line of text, not a button. It was drawn
                           as a 44px bordered plate beside real Buy buttons, so it
                           read as a control that did nothing when tapped. */
                        <p className="text-center text-sm text-[var(--gray-dark)]">{noBuyLine(product)}</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </main>
  );
}
