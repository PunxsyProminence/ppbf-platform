'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';

import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { START_SHELF, isWholeStore } from '@/src/shared/publicGear';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';

import s from './GearDesk.module.css';
import Needed from './Needed';

/**
 * The gym's equipment catalogue: what it paid, what it charges, what is on sale.
 *
 * This is the gym admin's side of the store. It is the only place the
 * wholesale cost appears, and it is organization-admin only -- the cost is the
 * gym's negotiated position with a supplier, not the platform owner's to read
 * across gyms and not a coach's either.
 *
 * A product can live here and never be for sale. That is the normal case: most
 * equipment a gym buys at wholesale is for its own use, and the cost register
 * is worth having whether or not anything is sold on.
 *
 * MONEY IS ENTERED IN DOLLARS AND SENT AS WHOLE CENTS. The conversion happens
 * once, here, deliberately: a form that posts "12.99" to a server that
 * multiplies by 100 produces 1298.9999999999998, and a catalogue that drifts a
 * cent per edit gives a Treasurer a margin report that will not reconcile.
 */

interface GearProduct {
  product_id: string;
  name: string;
  /** Public. What is printed on the product; the shop shows it. */
  brand: string;
  description: string;
  category: string;
  /** Internal. Which supplier account it was bought on, or null. */
  vendor_id: string | null;
  wholesale_cost_cents: number;
  retail_price_cents: number;
  listed_publicly: boolean;
  availability: string;
  checkout_url: string;
  margin_cents: number;
  margin_percent: number | null;
  /** What the item was when this list was read. Sent back so a save can be refused if it changed since. */
  version: string;
}

/**
 * Just enough of a supplier record to fill the picker. The account number,
 * discount tier and terms are deliberately not read here -- they belong on
 * /admin/gear/vendors, which is the one screen that shows them.
 */
interface VendorOption {
  vendor_id: string;
  vendor_name: string;
  active: boolean;
}

const AVAILABILITY = [
  { value: 'in_stock', label: 'In stock' },
  { value: 'order_only', label: 'To order' },
  { value: 'unavailable', label: 'Not available' },
];

/** Offered under Category: the store is laid out by them. */
const STORE_SHELVES = [START_SHELF, 'Gloves and wraps', 'Mouthguards and headgear', 'Shirts and hoodies', 'Bags and training'];

function formatMoney(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}$${Math.trunc(abs / 100)}.${(abs % 100).toString().padStart(2, '0')}`;
}

function centsToDollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** What the server will store for a sent body: text trimmed, empty category 'general', empty supplier none. */
function sameAsStored(item: GearProduct, sent: Record<string, unknown>): boolean {
  return item.name === sent.name
    && item.brand === sent.brand
    && item.description === sent.description
    && item.category === (String(sent.category).trim() || 'general')
    && (item.vendor_id ?? '') === (String(sent.vendor_id).trim())
    && item.wholesale_cost_cents === sent.wholesale_cost_cents
    && item.retail_price_cents === sent.retail_price_cents
    && item.listed_publicly === sent.listed_publicly
    && item.availability === sent.availability
    && item.checkout_url === sent.checkout_url;
}

/** Dollars typed by a person to whole cents. Rounded, never truncated. */
function dollarsToCents(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : NaN;
}

/** What an item lacks before a shopper can buy it online. A link to another company's whole store needs no price. */
function missingFrom(item: { retail_price_cents: number; checkout_url: string }) {
  return { price: !(item.retail_price_cents > 0) && !isWholeStore(item), link: item.checkout_url === '' };
}

/** The stockroom's shelves, what needs somebody first. The three that begin "On sale" add up to the heading's own count. */
const SHELVES = [
  { key: 'missing', name: 'On sale, something missing' },
  { key: 'ready', name: 'On sale, ready to buy' },
  { key: 'out', name: 'On sale, not available' },
  { key: 'club', name: 'Club use, not in the shop' },
] as const;

function shelfOf(item: GearProduct): (typeof SHELVES)[number]['key'] {
  if (!item.listed_publicly) return 'club';
  const missing = missingFrom(item);
  if (missing.price || missing.link) return 'missing';
  return item.availability === 'unavailable' ? 'out' : 'ready';
}

function GearCatalogueConsole() {
  const newLook = useRoomLook('gearDesk') === 'new';
  // Only the new look has it: Edit is far below the form, so the form is brought to the person.
  const formTop = useRef<HTMLHeadingElement>(null);
  const [items, setItems] = useState<GearProduct[]>([]);
  const [vendors, setVendors] = useState<VendorOption[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [productId, setProductId] = useState('');
  const [name, setName] = useState('');
  const [brand, setBrand] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [cost, setCost] = useState('');
  const [price, setPrice] = useState('');
  const [listed, setListed] = useState(false);
  const [availability, setAvailability] = useState('in_stock');
  const [checkoutUrl, setCheckoutUrl] = useState('');

  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState('');
  // The version of the item being edited, or null when adding a new one.
  const [editingVersion, setEditingVersion] = useState<string | null>(null);
  // An item the last refusal points at: opening it shows what is stored.
  const [conflictId, setConflictId] = useState<string | null>(null);

  // Returns the list it read, or null when the read failed, so a caller that
  // needs to know what the record shows does not depend on state that has not
  // updated yet.
  const load = useCallback(async (): Promise<GearProduct[] | null> => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/gear`, {
        method: 'GET',
        credentials: 'include',
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string; items?: GearProduct[] };
      if (!response.ok) {
        throw new Error(payload.error || 'The catalogue could not be loaded.');
      }
      setItems(payload.items ?? []);
      setLoadError('');
      return payload.items ?? [];
    } catch (error) {
      setItems([]);
      setLoadError(error instanceof Error ? error.message : 'The catalogue could not be loaded.');
      return null;
    } finally {
      setIsLoaded(true);
    }
  }, []);

  // Separate from the catalogue load and deliberately silent on failure: a gym
  // with no suppliers recorded yet, or a request that fails, should leave the
  // picker empty rather than block the page that records equipment. Attributing
  // a product to a supplier is optional.
  const loadVendors = useCallback(async () => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/gear-vendors`, {
        method: 'GET',
        credentials: 'include',
      });
      const payload = (await response.json().catch(() => ({}))) as { vendors?: VendorOption[] };
      setVendors(response.ok ? payload.vendors ?? [] : []);
    } catch {
      setVendors([]);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await load();
      await loadVendors();
    })();
  }, [load, loadVendors]);

  function resetForm() {
    setProductId('');
    setName('');
    setBrand('');
    setDescription('');
    setCategory('');
    setVendorId('');
    setCost('');
    setPrice('');
    setCheckoutUrl('');
    setListed(false);
    setAvailability('in_stock');
    setEditingVersion(null);
    setConflictId(null);
  }

  /** Fills the form with everything stored for one item, and remembers which version it was. */
  function openItem(item: GearProduct) {
    setProductId(item.product_id);
    setName(item.name);
    setBrand(item.brand);
    setDescription(item.description);
    setCategory(item.category);
    setVendorId(item.vendor_id ?? '');
    setCost(centsToDollars(item.wholesale_cost_cents));
    setPrice(centsToDollars(item.retail_price_cents));
    setListed(item.listed_publicly);
    setAvailability(item.availability);
    setCheckoutUrl(item.checkout_url);
    setEditingVersion(item.version);
    setConflictId(null);
    setSaved('');
    setSaveError('');
    formTop.current?.focus();
  }

  // Reads the catalogue again and opens what is stored for this id.
  async function openStored(id: string) {
    const fresh = await load();
    const item = fresh?.find((entry) => entry.product_id === id);
    if (item) {
      openItem(item);
    } else {
      setConflictId(null);
      setSaveError(fresh ? 'That item is not in the catalogue.' : 'The catalogue could not be read, so what is stored is not known.');
    }
  }

  async function save() {
    setSaveError('');
    setSaved('');
    setConflictId(null);
    const id = productId.trim();
    // The server refuses this as well; this only saves the trip and offers the item.
    if (editingVersion === null && items.some((item) => item.product_id === id)) {
      setSaveError('That id is already in use.');
      setConflictId(id);
      return;
    }
    setIsSaving(true);
    const sent = {
      product_id: id,
      name: name.trim(),
      brand: brand.trim(),
      description: description.trim(),
      category: category.trim(),
      vendor_id: vendorId,
      wholesale_cost_cents: dollarsToCents(cost || '0'),
      retail_price_cents: dollarsToCents(price || '0'),
      listed_publicly: listed,
      availability,
      checkout_url: checkoutUrl.trim(),
    };
    try {
      let response: Response | null = null;
      let payload: { error?: string } = {};
      try {
        response = await fetch(`${apiBase()}/api/pilot/admin/gear`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            editingVersion === null
              ? { ...sent, mode: 'create' }
              : { ...sent, mode: 'update', expected_version: editingVersion },
          ),
        });
        payload = (await response.json().catch(() => ({}))) as { error?: string };
      } catch {
        response = null;
      }

      if (response && response.ok) {
        setSaved('Saved.');
        resetForm();
        await load();
        return;
      }
      if (response && response.status < 500) {
        // Only a 4xx is a refusal: the server read the request and said no.
        setSaveError(payload.error || 'That could not be saved.');
        if (response.status === 409) setConflictId(id);
        return;
      }
      // A 5xx or a dropped connection: the result is not known. Read again and
      // say what the record shows, compared with what the server would store.
      const fresh = await load();
      const stored = fresh?.find((item) => item.product_id === id);
      if (!fresh) {
        setSaveError('It is not known whether this saved, and the catalogue could not be read again to check.');
      } else if (!stored) {
        setSaveError('It is not known whether this saved. The catalogue does not show this item.');
      } else if (sameAsStored(stored, sent)) {
        setSaveError('It is not known whether this saved. The catalogue now shows this item with the values you sent.');
      } else {
        setSaveError('It is not known whether this saved. The catalogue shows this item with other values than you sent.');
      }
      setConflictId(stored ? id : null);
    } finally {
      setIsSaving(false);
    }
  }

  // While an item is being edited, the supplier picker must hold the item's own
  // supplier even when the supplier list did not load: otherwise the form would
  // show "Not recorded" and a save would wipe the supplier.
  const vendorOptions = vendors.some((vendor) => vendor.vendor_id === vendorId) || vendorId === ''
    ? vendors
    : [...vendors, { vendor_id: vendorId, vendor_name: vendorId, active: true }];

  const canSave = productId.trim() !== '' && name.trim() !== '' && !isSaving;
  const listedCount = items.filter((item) => item.listed_publicly).length;

  if (newLook) {
    const lacks = missingFrom({ retail_price_cents: dollarsToCents(price || '0'), checkout_url: checkoutUrl.trim() });
    const shelves = SHELVES.map((shelf) => ({ ...shelf, items: items.filter((item) => shelfOf(item) === shelf.key) }));
    return (
      <main className="min-h-screen px-4 py-8">
        <div className={s.room}>
          <header>
            <h1>Equipment and margin</h1>
            <p>
              What the gym paid, what it charges, and what is on public sale. The cost is visible only
              here &mdash; the public store never receives it.
            </p>
            <div className={s.ways}>
              <BackHome />
              <Link href="/admin/gear/vendors" className="btn btn--ghost">Suppliers</Link>
              <Link href="/store" className="btn btn--ghost">See the public shop</Link>
            </div>
          </header>

          {/* Only of a list that was read, and has something in it: a count is a claim. */}
          {items.length > 0 ? (
            <ul className={s.tally} aria-label="What is on each shelf">
              {shelves.map((shelf) => (
                <li key={shelf.key} className={shelf.key === 'missing' && shelf.items.length > 0 ? s.look : undefined} data-own>
                  {shelf.items.length > 0
                    ? <a href={`#shelf-${shelf.key}`}><b>{shelf.items.length}</b> <span>{shelf.name}</span></a>
                    : <span><b>0</b> {shelf.name}</span>}
                </li>
              ))}
            </ul>
          ) : null}

          <div className={s.floor}>
            <section className={s.box}>
              <div className={s.form} data-paper>
                <h2 ref={formTop} tabIndex={-1}>{editingVersion === null ? 'Add an item' : 'Edit item'}</h2>
                {editingVersion !== null ? (
                  <button type="button" className="btn btn--ghost" disabled={isSaving} onClick={() => { resetForm(); formTop.current?.focus(); }}>
                    Start a new item
                  </button>
                ) : null}
                {/* Closed while a save runs, so nothing typed after pressing Save is lost when the form clears. */}
                <fieldset disabled={isSaving} className={s.fields}>
                  <label>
                    Product id
                    <input
                      type="text" className="input" aria-label="Product id" value={productId}
                      autoCapitalize="none" autoCorrect="off" spellCheck={false}
                      readOnly={editingVersion !== null}
                      onChange={(e) => setProductId(e.target.value)}
                      placeholder="gloves-12oz"
                    />
                  </label>
                  <label>
                    Name
                    <input type="text" className="input" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label>
                    Brand (shown in the shop)
                    <input
                      type="text" className="input" aria-label="Brand" value={brand}
                      onChange={(e) => setBrand(e.target.value)}
                      placeholder="Everlast"
                    />
                  </label>
                  <label>
                    Bought from (never shown)
                    <select className="select" aria-label="Bought from" value={vendorId} onChange={(e) => setVendorId(e.target.value)}>
                      <option value="">Not recorded</option>
                      {vendorOptions.map((vendor) => (
                        <option key={vendor.vendor_id} value={vendor.vendor_id}>
                          {vendor.vendor_name}{vendor.active ? '' : ' (past supplier)'}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className={s.half}>
                    What we pay
                    <input
                      type="number" step="0.01" min="0" inputMode="decimal" className="input" aria-label="What we pay" value={cost}
                      onChange={(e) => setCost(e.target.value)}
                    />
                  </label>
                  <label className={s.half}>
                    What we charge
                    <input
                      type="number" step="0.01" min="0" inputMode="decimal" className="input" aria-label="What we charge" value={price}
                      onChange={(e) => setPrice(e.target.value)} aria-describedby="price-hint"
                    />
                  </label>
                  <p id="price-hint" className={s.hint}>For a link to another company&apos;s whole store, leave this at 0.</p>
                  <label>
                    Category
                    <input
                      type="text" className="input" aria-label="Category" value={category} list="gear-shelves"
                      onChange={(e) => setCategory(e.target.value)}
                    />
                    {/* The store is laid out by these. "Start here" stands first: a newcomer's kit. */}
                    <datalist id="gear-shelves">
                      {STORE_SHELVES.map((shelf) => <option key={shelf} value={shelf} />)}
                    </datalist>
                  </label>
                  <label>
                    Availability
                    <select className="select" aria-label="Availability" value={availability} onChange={(e) => setAvailability(e.target.value)}>
                      {AVAILABILITY.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                  <p className={s.note}>
                    <strong>Brand and supplier are different things.</strong> The brand is printed on the
                    product and the shop shows it &mdash; a parent buying gloves wants to know they are
                    Everlast. Who we buy from, on what account and at what discount is ours alone and never
                    leaves this console.
                  </p>
                  <label className={s.wide}>
                    Description
                    <textarea
                      // Tabbing in brings only its first line into view, which on a phone is under the foot bar.
                      onFocus={(e) => e.currentTarget.scrollIntoView?.({ block: 'nearest' })}
                      className="textarea" aria-label="Description" value={description}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                  </label>
                  <label className={s.wide}>
                    Checkout link (from the payment provider)
                    <input
                      type="url" className="input" aria-label="Checkout link" value={checkoutUrl}
                      autoCapitalize="none" autoCorrect="off" spellCheck={false}
                      onChange={(e) => setCheckoutUrl(e.target.value)}
                      placeholder="https://..."
                    />
                  </label>
                  <label className={s.tick}>
                    <input type="checkbox" aria-label="Sell this on the public shop" checked={listed} onChange={(e) => setListed(e.target.checked)} />
                    <span>
                      Sell this on the public shop
                      <small>Leave unticked for equipment the gym buys for its own use.</small>
                    </span>
                  </label>
                </fieldset>

                <div className={s.needs}>
                  <Needed what="To save it" list={[['Product id', productId.trim() !== ''], ['Name', name.trim() !== '']]} />
                  <Needed
                    what="To sell it online"
                    list={[
                      ['What we charge', !lacks.price], ['Availability', availability !== 'unavailable'],
                      ['Checkout link', !lacks.link], ['Sell this on the public shop', listed],
                    ]}
                  />
                </div>
                <button type="button" className={`btn ${s.save}`} disabled={!canSave} onClick={() => { void save(); }}>
                  {isSaving ? 'Saving…' : 'Save item'}
                </button>

                {saveError ? <div className="alert alert--warning" role="alert"><p className="alert-msg">{saveError}</p></div> : null}
                {conflictId ? (
                  <button type="button" className="btn btn--ghost" onClick={() => { void openStored(conflictId); }}>
                    {editingVersion === null ? 'Open that item' : 'Open it again'}
                  </button>
                ) : null}
                {saved ? <div className="alert alert--success" role="status"><p className="alert-msg">{saved}</p></div> : null}
              </div>
            </section>

            <section className={s.stock}>
              <h2>The catalogue{isLoaded && !loadError ? ` (${items.length}, ${listedCount} on sale)` : ''}</h2>
              {loadError ? <div className="alert alert--warning" role="alert"><p className="alert-msg">{loadError}</p></div> : null}
              {isLoaded && !loadError && items.length === 0 ? (
                <div className={`${s.rack} ${s.bare}`}><p className={s.card} data-paper>Nothing in the catalogue yet.</p></div>
              ) : null}

              {items.length > 0 ? (
                <div className={s.rack}>
                  {shelves.filter((shelf) => shelf.items.length > 0).map((shelf) => (
                    <section key={shelf.key} aria-labelledby={`shelf-${shelf.key}`}>
                      <div className={s.beam} data-own><h3 id={`shelf-${shelf.key}`} data-paper>{shelf.name} ({shelf.items.length})</h3></div>
                      <ul className={s.bay}>
                        {shelf.items.map((item) => {
                          const missing = missingFrom(item);
                          const flag = item.listed_publicly ? 'badge badge--restricted' : `badge badge--filed ${s.quiet}`;
                          const mark = item.listed_publicly ? <i aria-hidden="true">▲</i> : null;
                          return (
                            <li key={item.product_id} className={`${s.carton} ${s[shelf.key]}`} data-paper>
                              <div className={s.tags}>
                                <span className="badge badge--filed">{item.category}</span>
                                <span className={`badge ${item.listed_publicly ? 'badge--cleared' : 'badge--filed'}`}>
                                  {item.listed_publicly ? 'On sale' : 'Club use'}
                                </span>
                                {missing.link ? <span className={flag}>{mark}No checkout link</span> : null}
                                {missing.price ? <span className={flag}>{mark}No price</span> : null}
                              </div>
                              <div className={s.label}>
                                <p>
                                  <strong className={s.name}>{item.name}</strong> &middot; {item.product_id}
                                  {item.brand ? <> &middot; {item.brand}</> : null}
                                </p>
                                <p>
                                  {item.vendor_id
                                    ? `From ${vendors.find((v) => v.vendor_id === item.vendor_id)?.vendor_name ?? item.vendor_id}`
                                    : 'Supplier not recorded'}
                                </p>
                                <p className={s.money}>
                                  <span>Paid <b>{formatMoney(item.wholesale_cost_cents)}</b></span>&nbsp;&middot;{' '}
                                  <span>charging <b>{formatMoney(item.retail_price_cents)}</b></span>&nbsp;&middot;{' '}
                                  <strong className={item.margin_cents < 0 ? s.loss : undefined}>
                                    {formatMoney(item.margin_cents)}
                                    {item.margin_percent !== null ? ` (${item.margin_percent}%)` : ''}
                                  </strong>
                                </p>
                                <p>
                                  {AVAILABILITY.find((option) => option.value === item.availability)?.label ?? item.availability}
                                  {item.checkout_url ? <> &middot; Checkout link: {item.checkout_url}</> : null}
                                </p>
                                {item.description ? <p>{item.description}</p> : null}
                                <button type="button" className="btn btn--ghost" aria-label={`Edit ${item.name}`} disabled={isSaving} onClick={() => openItem(item)}>
                                  Edit
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  ))}
                </div>
              ) : null}
            </section>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[var(--canvas-tan)] px-4 py-8 text-[var(--black)]">
      <div className="mx-auto max-w-4xl">
        {/* No "Treasurer" eyebrow (lane BT, BOA-16): this page admits the gym
            admin only (RoleSessionGate ['admin'] below), not a board seat. */}
        <h1 className="font-display text-3xl font-black tracking-tight">Equipment and margin</h1>
        <p className="mt-2 text-sm leading-6 text-[var(--gray-dark)]">
          What the gym paid, what it charges, and what is on public sale. The cost is visible only
          here &mdash; the public store never receives it.
        </p>

        <div className="mt-4 flex flex-wrap gap-3">
          <BackHome className="inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] px-4 text-xs font-bold uppercase tracking-[0.12em]" />
          <Link
            href="/admin/gear/vendors"
            className="inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] px-4 text-xs font-bold uppercase tracking-[0.12em]"
          >
            Suppliers
          </Link>
          <Link
            href="/store"
            className="inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] px-4 text-xs font-bold uppercase tracking-[0.12em]"
          >
            See the public shop
          </Link>
        </div>

        <section className="mt-6 border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] p-4">
          <h2 className="font-display text-xl font-black tracking-tight">
            {editingVersion === null ? 'Add an item' : 'Edit item'}
          </h2>
          {editingVersion !== null ? (
            <button
              type="button" onClick={resetForm} disabled={isSaving}
              className="mt-2 inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-3 text-xs font-bold uppercase tracking-[0.12em]"
            >
              Start a new item
            </button>
          ) : null}
          {/* Closed while a save runs, so nothing typed after pressing Save is
              lost when the form clears. Border and padding off: the look is
              unchanged. */}
          <fieldset disabled={isSaving} className="m-0 min-w-0 border-0 p-0">
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <label className="block text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]">
              Product id
              <input
                type="text" aria-label="Product id" value={productId}
                readOnly={editingVersion !== null}
                onChange={(e) => setProductId(e.target.value)}
                placeholder="gloves-12oz"
                className="mt-1 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 text-sm normal-case tracking-normal"
              />
            </label>
            <label className="block text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]">
              Name
              <input
                type="text" aria-label="Name" value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 text-sm normal-case tracking-normal"
              />
            </label>
            <label className="block text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]">
              Brand (shown in the shop)
              <input
                type="text" aria-label="Brand" value={brand}
                onChange={(e) => setBrand(e.target.value)}
                placeholder="Everlast"
                className="mt-1 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 text-sm normal-case tracking-normal"
              />
            </label>
            <label className="block text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]">
              Bought from (never shown)
              <select
                aria-label="Bought from" value={vendorId}
                onChange={(e) => setVendorId(e.target.value)}
                className="mt-1 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 text-sm normal-case tracking-normal"
              >
                <option value="">Not recorded</option>
                {vendorOptions.map((vendor) => (
                  <option key={vendor.vendor_id} value={vendor.vendor_id}>
                    {vendor.vendor_name}{vendor.active ? '' : ' (past supplier)'}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]">
              What we pay
              <input
                type="number" step="0.01" min="0" aria-label="What we pay" value={cost}
                onChange={(e) => setCost(e.target.value)}
                className="mt-1 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 text-sm normal-case tracking-normal"
              />
            </label>
            <label className="block text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]">
              What we charge
              <input
                type="number" step="0.01" min="0" aria-label="What we charge" value={price}
                onChange={(e) => setPrice(e.target.value)} aria-describedby="price-hint"
                className="mt-1 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 text-sm normal-case tracking-normal"
              />
              <span id="price-hint" className="mt-1 block text-sm normal-case tracking-normal">For a link to another company&apos;s whole store, leave this at 0.</span>
            </label>
            <label className="block text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]">
              Category
              <input
                type="text" aria-label="Category" value={category} list="gear-shelves"
                onChange={(e) => setCategory(e.target.value)}
                className="mt-1 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 text-sm normal-case tracking-normal"
              />
              {/* The store is laid out by these. "Start here" stands first: a newcomer's kit. */}
              <datalist id="gear-shelves">
                {STORE_SHELVES.map((shelf) => <option key={shelf} value={shelf} />)}
              </datalist>
            </label>
            <label className="block text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]">
              Availability
              <select
                aria-label="Availability" value={availability}
                onChange={(e) => setAvailability(e.target.value)}
                className="mt-1 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 text-sm normal-case tracking-normal"
              >
                {AVAILABILITY.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
          </div>

          {/* The distinction the whole slice turns on, said where the two
              fields sit next to each other. An admin who cannot tell them
              apart is the person who would put the account number in the
              brand box. */}
          <p className="mt-4 border-l-4 border-[var(--black)] bg-[var(--canvas-tan)] px-3 py-2 text-sm leading-6">
            <strong>Brand and supplier are different things.</strong> The brand is printed on the
            product and the shop shows it &mdash; a parent buying gloves wants to know they are
            Everlast. Who we buy from, on what account and at what discount is ours alone and never
            leaves this console.
          </p>

          <label className="mt-4 block text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]">
            Description
            <textarea
              aria-label="Description" value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="mt-1 h-20 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-3 py-2 text-sm normal-case tracking-normal"
            />
          </label>

          <label className="mt-4 block text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]">
            Checkout link (from the payment provider)
            <input
              type="url" aria-label="Checkout link" value={checkoutUrl}
              onChange={(e) => setCheckoutUrl(e.target.value)}
              placeholder="https://..."
              className="mt-1 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 text-sm normal-case tracking-normal"
            />
          </label>

          <label className="mt-4 flex items-center gap-3 text-sm">
            <input
              type="checkbox" aria-label="Sell this on the public shop" checked={listed}
              onChange={(e) => setListed(e.target.checked)}
              className="h-5 w-5 border-2 border-[var(--black)]"
            />
            <span>
              Sell this on the public shop
              <span className="block text-[11px] text-[var(--gray-dark)]">
                Leave unticked for equipment the gym buys for its own use.
              </span>
            </span>
          </label>

          </fieldset>

          <button
            type="button" disabled={!canSave}
            onClick={() => { void save(); }}
            className="mt-4 min-h-[44px] w-full border-2 border-[var(--black)] bg-[color:var(--brass-800)] px-4 text-xs font-black uppercase tracking-[0.12em] text-[var(--white)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSaving ? 'Saving…' : 'Save item'}
          </button>

          {saveError ? (
            <p className="mt-3 border-l-4 border-[color:var(--rust-500)] bg-[var(--canvas-tan)] px-3 py-2 text-sm">{saveError}</p>
          ) : null}
          {conflictId ? (
            <button
              type="button" onClick={() => { void openStored(conflictId); }}
              className="mt-2 inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-3 text-xs font-bold uppercase tracking-[0.12em]"
            >
              {editingVersion === null ? 'Open that item' : 'Open it again'}
            </button>
          ) : null}
          {saved ? (
            <p className="mt-3 border-l-4 border-[var(--black)] bg-[var(--canvas-tan)] px-3 py-2 text-sm">{saved}</p>
          ) : null}
        </section>

        <section className="mt-6">
          <h2 className="font-display text-xl font-black tracking-tight">
            The catalogue{isLoaded && !loadError ? ` (${items.length}, ${listedCount} on sale)` : ''}
          </h2>

          {loadError ? (
            <p className="mt-2 border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] px-3 py-2 text-sm">{loadError}</p>
          ) : null}
          {isLoaded && !loadError && items.length === 0 ? (
            <p className="mt-2 text-sm leading-6 text-[var(--gray-dark)]">Nothing in the catalogue yet.</p>
          ) : null}

          <ul className="mt-3 grid gap-3">
            {items.map((item) => (
              <li key={item.product_id} className="border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--gray-dark)]">
                  <span className="border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 py-1 text-[var(--black)]">{item.category}</span>
                  <span className="border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 py-1 text-[var(--black)]">
                    {item.listed_publicly ? 'On sale' : 'Club use'}
                  </span>
                  {item.listed_publicly && !item.checkout_url ? (
                    <span className="border-2 border-[color:var(--rust-500)] bg-[var(--canvas-tan)] px-2 py-1 text-[color:var(--rust-500)]">
                      No checkout link
                    </span>
                  ) : null}
                </div>
                <p className="mt-2">
                  <strong>{item.name}</strong> &middot; {item.product_id}
                  {item.brand ? <> &middot; {item.brand}</> : null}
                </p>
                <p className="mt-1 text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--gray-dark)]">
                  {item.vendor_id
                    ? `From ${vendors.find((v) => v.vendor_id === item.vendor_id)?.vendor_name ?? item.vendor_id}`
                    : 'Supplier not recorded'}
                </p>
                <p className="mt-1 leading-6">
                  Paid {formatMoney(item.wholesale_cost_cents)} &middot; charging {formatMoney(item.retail_price_cents)} &middot;{' '}
                  <strong className={item.margin_cents < 0 ? 'text-[color:var(--rust-500)]' : undefined}>
                    {formatMoney(item.margin_cents)}
                    {item.margin_percent !== null ? ` (${item.margin_percent}%)` : ''}
                  </strong>
                </p>
                <p className="mt-1 text-[length:var(--t-xs)] font-mono uppercase tracking-[0.12em] text-[var(--gray-dark)]">
                  {AVAILABILITY.find((option) => option.value === item.availability)?.label ?? item.availability}
                  {item.checkout_url ? <> &middot; Checkout link: {item.checkout_url}</> : null}
                </p>
                {item.description ? <p className="mt-1 leading-6">{item.description}</p> : null}
                <button
                  type="button" aria-label={`Edit ${item.name}`}
                  disabled={isSaving}
                  onClick={() => openItem(item)}
                  className="mt-2 inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-3 text-xs font-bold uppercase tracking-[0.12em]"
                >
                  Edit
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}

export default function GearCataloguePage() {
  // Matches the route: organization_admin only. The wholesale cost is
  // commercial confidence, and the platform owner is refused it across gyms for
  // the same reason it is refused athlete records.
  return (
    <RoleSessionGate allowedRoles={['admin']}>
      <GearCatalogueConsole />
    </RoleSessionGate>
  );
}
