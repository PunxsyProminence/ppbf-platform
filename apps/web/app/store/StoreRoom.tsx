import Link from 'next/link';
import type { CSSProperties, ReactNode } from 'react';

import {
  GEAR_INTRO, buyWords, canBuyOnline, gearPriceLine, gearShelves, isWholeStore, noBuyLine, stockLine, type GearAvailability,
} from '@/src/shared/publicGear';

import s from './StoreRoom.module.css';

/**
 * THE GEAR STORE in the new look, for both of its pages: the painted board that
 * lists the gyms with a store, and one gym's lit display cases. They only draw:
 * what was read, and whether it was, is handed to them by the pages.
 */

/** What stands where the goods would be: a read still out, a read that failed, or a store with nothing in it. Three facts, never one for another. */
interface StoreRead {
  readonly isLoaded: boolean;
  readonly errorMessage: string;
}
interface Words { readonly loading: string; readonly empty: string }

function Notice({ isLoaded, errorMessage, isEmpty, words }: StoreRead & { readonly isEmpty: boolean; readonly words: Words }) {
  return (
    <>
      {!isLoaded ? <p className={s.notice} data-paper role="status">{words.loading}</p> : null}
      {errorMessage ? <p className={`${s.notice} ${s.failed}`} data-paper>{errorMessage}</p> : null}
      {isLoaded && !errorMessage && isEmpty ? <p className={s.notice} data-paper>{words.empty}</p> : null}
    </>
  );
}

export interface StoreBoardProps extends StoreRead {
  readonly back: ReactNode;
  readonly stores: readonly { readonly organization_id: string; readonly organization_name: string; readonly listed_product_count: number }[];
}

export function StoreBoard({ back, stores, ...read }: StoreBoardProps) {
  return (
    <main>
      <div className={s.shop}>
        <div className={s.back}>{back}</div>
        <h1>Gear Store</h1>
        <p>Buying gear here supports the gym directly.</p>
        <Notice {...read} isEmpty={stores.length === 0} words={{ loading: 'Loading the shops...', empty: 'Nothing is on sale just now. Check back.' }} />
        {stores.length > 0 ? (
          <ul className={s.board} data-own>
            {stores.map((store) => (
              <li key={store.organization_id}>
                <Link href={`/store/${encodeURIComponent(store.organization_id)}`} className={s.gym}>
                  <span>{store.organization_name}</span>
                  <span className={s.count}>{store.listed_product_count} item{store.listed_product_count === 1 ? '' : 's'}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </main>
  );
}

interface Ware {
  readonly product_id: string;
  readonly name: string;
  readonly brand: string;
  readonly description: string;
  readonly category: string;
  readonly retail_price_cents: number;
  readonly availability: GearAvailability;
  readonly checkout_url: string;
}

function OnTheShelf({ ware }: { readonly ware: Ware }) {
  const stock = stockLine(ware);
  return (
    <li>
      {ware.brand ? <p className={s.brand}>{ware.brand}</p> : null}
      <h3>{ware.name}</h3>
      {ware.description ? <p>{ware.description}</p> : null}
      <p className={isWholeStore(ware) ? s.elsewhere : s.ticket}>{gearPriceLine(ware)}</p>
      {stock ? <p>{stock}</p> : null}
      {canBuyOnline(ware) ? (
        // The seller's own checkout, in its own tab. Without noopener that page could reach back into this one.
        <a href={ware.checkout_url} target="_blank" rel="noopener noreferrer" className={s.buy}>
          {buyWords(ware)}<span className="sr-only">: {ware.name}</span>
        </a>
      ) : <p className={s.ask}>{noBuyLine(ware)}</p>}
    </li>
  );
}

export interface StoreCasesProps extends StoreRead {
  readonly gymName: string;
  readonly products: readonly Ware[];
}

export function StoreCases({ gymName, products, ...read }: StoreCasesProps) {
  return (
    <main>
      <div className={s.shop}>
        <div className={s.back}><Link href="/store">&larr; All shops</Link></div>
        <h1>{gymName ? `${gymName} Gear Store` : 'Gear Store'}</h1>
        <p>{GEAR_INTRO}</p>
        <Notice {...read} isEmpty={products.length === 0} words={{ loading: "Loading this gym's shop...", empty: 'Nothing is on sale from this gym just now.' }} />
        <div className={s.cases}>
          {gearShelves(products).map((shelf) => (
            <section key={shelf.name} aria-label={shelf.name} className={s.case} style={{ '--n': Math.min(shelf.items.length, 3) } as CSSProperties} data-own>
              <h2>{shelf.name}</h2>
              <ul>{shelf.items.map((ware) => <OnTheShelf key={ware.product_id} ware={ware} />)}</ul>
            </section>
          ))}
        </div>
      </div>
    </main>
  );
}
