'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';

import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import BackHome from '@/components/BackHome';
import { useRoomLook } from '@/components/look/roomLook';

import s from '../GearDesk.module.css';
import Needed from '../Needed';

/**
 * The gym's supplier accounts: who it buys from, on what account, on what
 * terms, and who to call.
 *
 * ORGANIZATION ADMIN ONLY. Everything on this screen is the gym's negotiated
 * commercial position -- the same confidence as the wholesale cost on the
 * catalogue page next door, and refused to the platform owner and to coaches
 * for the same reason.
 *
 * THIS IS NOT THE BRAND. The brand printed on a product ("Everlast") is public
 * and lives on the product, where the store shows it to a shopper. What lives
 * here is the gym's ACCOUNT with Everlast, which is a different fact with the
 * opposite audience.
 *
 * NO PASSWORD FIELD, AND THERE MUST NEVER BE ONE. A supplier portal login held
 * in this application would be a credential nobody rotates, readable by anyone
 * with an admin session, in a system built for youth records. What the gym admin
 * needs on a screen to place an order is which account, where the portal is
 * and who to call -- so those are the fields, and the note below the form says
 * why the obvious missing one is missing. The route refuses a credential
 * outright rather than dropping it, so a form that grew one would fail loudly.
 */

interface Vendor {
  vendor_id: string;
  vendor_name: string;
  account_number: string;
  discount_tier: string;
  net_terms_days: number | null;
  portal_url: string;
  rep_name: string;
  rep_email: string;
  rep_phone: string;
  notes: string;
  active: boolean;
  product_count: number;
  /** What the supplier was when this list was read. Sent back so a save can be refused if it changed since. */
  version: string;
}

const FIELD_CLASS =
  'mt-1 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 text-sm normal-case tracking-normal';
const LABEL_CLASS =
  'block text-[11px] font-mono uppercase tracking-[0.14em] text-[var(--gray-dark)]';

/** The server stores trimmed text, so a sent body is compared with the stored row as sent. */
function sameAsStored(vendor: Vendor, sent: Record<string, unknown>): boolean {
  return vendor.vendor_name === sent.vendor_name
    && vendor.account_number === sent.account_number
    && vendor.discount_tier === sent.discount_tier
    && vendor.net_terms_days === sent.net_terms_days
    && vendor.portal_url === sent.portal_url
    && vendor.rep_name === sent.rep_name
    && vendor.rep_email === sent.rep_email
    && vendor.rep_phone === sent.rep_phone
    && vendor.notes === sent.notes
    && vendor.active === sent.active;
}

function VendorConsole() {
  const newLook = useRoomLook('gearDesk') === 'new';
  // Only the new look has it: Edit is far below the form, so the form is brought to the person.
  const formTop = useRef<HTMLHeadingElement>(null);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [vendorId, setVendorId] = useState('');
  const [vendorName, setVendorName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [discountTier, setDiscountTier] = useState('');
  const [netTerms, setNetTerms] = useState('');
  const [portalUrl, setPortalUrl] = useState('');
  const [repName, setRepName] = useState('');
  const [repEmail, setRepEmail] = useState('');
  const [repPhone, setRepPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [active, setActive] = useState(true);

  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState('');
  // The version of the supplier being edited, or null when adding a new one.
  const [editingVersion, setEditingVersion] = useState<string | null>(null);
  // A supplier the last refusal points at: opening it shows what is stored.
  const [conflictId, setConflictId] = useState<string | null>(null);

  // Returns the list it read, or null when the read failed.
  const load = useCallback(async (): Promise<Vendor[] | null> => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/gear-vendors`, {
        method: 'GET',
        credentials: 'include',
      });
      const payload = (await response.json().catch(() => ({}))) as { error?: string; vendors?: Vendor[] };
      if (!response.ok) {
        throw new Error(payload.error || 'The supplier list could not be loaded.');
      }
      setVendors(payload.vendors ?? []);
      setLoadError('');
      return payload.vendors ?? [];
    } catch (error) {
      setVendors([]);
      setLoadError(error instanceof Error ? error.message : 'The supplier list could not be loaded.');
      return null;
    } finally {
      setIsLoaded(true);
    }
  }, []);

  useEffect(() => {
    void (async () => { await load(); })();
  }, [load]);

  /** Load an existing supplier into the form, so this screen can edit and not only add. */
  function edit(vendor: Vendor) {
    setVendorId(vendor.vendor_id);
    setVendorName(vendor.vendor_name);
    setAccountNumber(vendor.account_number);
    setDiscountTier(vendor.discount_tier);
    setNetTerms(vendor.net_terms_days === null ? '' : String(vendor.net_terms_days));
    setPortalUrl(vendor.portal_url);
    setRepName(vendor.rep_name);
    setRepEmail(vendor.rep_email);
    setRepPhone(vendor.rep_phone);
    setNotes(vendor.notes);
    setActive(vendor.active);
    setEditingVersion(vendor.version);
    setConflictId(null);
    setSaved('');
    setSaveError('');
    formTop.current?.focus();
  }

  function resetForm() {
    setVendorId('');
    setVendorName('');
    setAccountNumber('');
    setDiscountTier('');
    setNetTerms('');
    setPortalUrl('');
    setRepName('');
    setRepEmail('');
    setRepPhone('');
    setNotes('');
    setActive(true);
    setEditingVersion(null);
    setConflictId(null);
  }

  // Reads the list again and opens what is stored for this id.
  async function openStored(id: string) {
    const fresh = await load();
    const vendor = fresh?.find((entry) => entry.vendor_id === id);
    if (vendor) {
      edit(vendor);
    } else {
      setConflictId(null);
      setSaveError(fresh ? 'That supplier is not in the list.' : 'The supplier list could not be read, so what is stored is not known.');
    }
  }

  async function save() {
    setSaveError('');
    setSaved('');
    setConflictId(null);
    const id = vendorId.trim();
    // The server refuses this as well; this only saves the trip and offers the supplier.
    if (editingVersion === null && vendors.some((vendor) => vendor.vendor_id === id)) {
      setSaveError('That id is already in use.');
      setConflictId(id);
      return;
    }
    // Whole days only. parseInt would turn "1e2" into 1 and text into null, and
    // save terms the admin did not type.
    if (netTerms.trim() !== '' && !/^\d+$/.test(netTerms.trim())) {
      setSaveError('Net terms must be a whole number of days.');
      return;
    }
    setIsSaving(true);
    const sent = {
      vendor_id: id,
      vendor_name: vendorName.trim(),
      account_number: accountNumber.trim(),
      discount_tier: discountTier.trim(),
      // Empty stays null: "we have not recorded the terms" and "due on
      // receipt" are different facts, and sending 0 for both would tell the
      // gym admin the second when the first is true.
      net_terms_days: netTerms.trim() === '' ? null : Number.parseInt(netTerms, 10),
      portal_url: portalUrl.trim(),
      rep_name: repName.trim(),
      rep_email: repEmail.trim(),
      rep_phone: repPhone.trim(),
      notes: notes.trim(),
      active,
    };
    try {
      let response: Response | null = null;
      let payload: { error?: string } = {};
      try {
        response = await fetch(`${apiBase()}/api/pilot/admin/gear-vendors`, {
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
      // say what the record shows.
      const fresh = await load();
      const stored = fresh?.find((vendor) => vendor.vendor_id === id);
      if (!fresh) {
        setSaveError('It is not known whether this saved, and the supplier list could not be read again to check.');
      } else if (!stored) {
        setSaveError('It is not known whether this saved. The list does not show this supplier.');
      } else if (sameAsStored(stored, sent)) {
        setSaveError('It is not known whether this saved. The list now shows this supplier with the values you sent.');
      } else {
        setSaveError('It is not known whether this saved. The list shows this supplier with other values than you sent.');
      }
      setConflictId(stored ? id : null);
    } finally {
      setIsSaving(false);
    }
  }

  const canSave = vendorId.trim() !== '' && vendorName.trim() !== '' && !isSaving;
  const activeCount = vendors.filter((vendor) => vendor.active).length;

  if (newLook) {
    return (
      <main className="min-h-screen px-4 py-8">
        <div className={s.room}>
          <header>
            <h1>Suppliers and accounts</h1>
            <p>
              Who the gym buys from, on what account and on what terms. Everything on this page is
              confidential and stays inside the gym &mdash; the public shop shows the brand on a
              product, never the account behind it.
            </p>
            <div className={s.ways}>
              <Link href="/admin/gear" className="btn btn--ghost">Back to equipment</Link>
              <BackHome />
            </div>
          </header>

          <div className={s.floor}>
            <section className={s.pad}>
              <div className={s.form} data-paper>
                <h2 ref={formTop} tabIndex={-1}>{editingVersion === null ? 'Add a supplier' : 'Edit supplier'}</h2>
                {editingVersion !== null ? (
                  <button type="button" className="btn btn--ghost" disabled={isSaving} onClick={() => { resetForm(); formTop.current?.focus(); }}>
                    Start a new supplier
                  </button>
                ) : null}
                {/* Closed while a save runs, so nothing typed after pressing Save is lost when the form clears. */}
                <fieldset disabled={isSaving} className={s.fields}>
                  <label>
                    Supplier id
                    <input
                      type="text" className="input" aria-label="Supplier id" value={vendorId}
                      autoCapitalize="none" autoCorrect="off" spellCheck={false}
                      readOnly={editingVersion !== null}
                      onChange={(e) => setVendorId(e.target.value)}
                      placeholder="everlast"
                    />
                  </label>
                  <label>
                    Supplier name
                    <input
                      type="text" className="input" aria-label="Supplier name" value={vendorName}
                      onChange={(e) => setVendorName(e.target.value)}
                      placeholder="Everlast"
                    />
                  </label>
                  <label>
                    Our account number
                    <input type="text" className="input" aria-label="Our account number" value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} />
                  </label>
                  <label>
                    Discount tier
                    <input
                      type="text" className="input" aria-label="Discount tier" value={discountTier}
                      onChange={(e) => setDiscountTier(e.target.value)}
                      placeholder="Tier 2 - 35% off list"
                    />
                  </label>
                  <label>
                    Net terms (days)
                    <input
                      type="number" min="0" max="365" step="1" inputMode="numeric" className="input" aria-label="Net terms in days" value={netTerms}
                      onChange={(e) => setNetTerms(e.target.value)}
                    />
                    <small>Leave blank if the terms are not recorded. Zero means due on receipt.</small>
                  </label>
                  <label>
                    Ordering portal
                    <input
                      type="url" className="input" aria-label="Ordering portal" value={portalUrl}
                      autoCapitalize="none" autoCorrect="off" spellCheck={false}
                      onChange={(e) => setPortalUrl(e.target.value)}
                      placeholder="https://..."
                    />
                  </label>
                  <label>
                    Rep name
                    <input type="text" className="input" aria-label="Rep name" value={repName} onChange={(e) => setRepName(e.target.value)} />
                  </label>
                  <label>
                    Rep email
                    <input type="email" className="input" aria-label="Rep email" value={repEmail} onChange={(e) => setRepEmail(e.target.value)} />
                  </label>
                  <label>
                    Rep phone
                    <input type="tel" className="input" aria-label="Rep phone" value={repPhone} onChange={(e) => setRepPhone(e.target.value)} />
                  </label>
                  <label className={s.wide}>
                    Notes
                    <textarea
                      // Tabbing in brings only its first line into view, which on a phone is under the foot bar.
                      onFocus={(e) => e.currentTarget.scrollIntoView?.({ block: 'nearest' })}
                      className="textarea" aria-label="Notes" value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                    />
                  </label>
                  <label className={s.tick}>
                    <input type="checkbox" aria-label="We still buy from this supplier" checked={active} onChange={(e) => setActive(e.target.checked)} />
                    <span>
                      We still buy from this supplier
                      <small>Untick rather than delete. The products bought on this account still reference it.</small>
                    </span>
                  </label>
                  {/* Stated on the screen, so an admin looking for the password field learns why there is not one. */}
                  <p className={s.note}>
                    <strong>No portal password.</strong> This platform never stores a supplier login. A
                    password saved here would be readable by everyone with an admin account and would sit
                    in the same database as our athletes&rsquo; records. Keep it wherever the gym already
                    keeps its passwords, and sign in at the portal link above.
                  </p>
                </fieldset>

                <div className={s.needs}>
                  <Needed what="To save it. The rest can wait." list={[['Supplier id', vendorId.trim() !== ''], ['Supplier name', vendorName.trim() !== '']]} />
                </div>
                <button type="button" className={`btn ${s.save}`} disabled={!canSave} onClick={() => { void save(); }}>
                  {isSaving ? 'Saving…' : 'Save supplier'}
                </button>

                {saveError ? <div className="alert alert--warning" role="alert"><p className="alert-msg">{saveError}</p></div> : null}
                {conflictId ? (
                  <button type="button" className="btn btn--ghost" onClick={() => { void openStored(conflictId); }}>
                    {editingVersion === null ? 'Open that supplier' : 'Open it again'}
                  </button>
                ) : null}
                {saved ? <div className="alert alert--success" role="status"><p className="alert-msg">{saved}</p></div> : null}
              </div>
            </section>

            <section className={s.stock}>
              <h2>Suppliers{isLoaded && !loadError ? ` (${vendors.length}, ${activeCount} current)` : ''}</h2>
              {loadError ? <div className="alert alert--warning" role="alert"><p className="alert-msg">{loadError}</p></div> : null}
              {isLoaded && !loadError && vendors.length === 0 ? <p className={s.card} data-paper>No suppliers recorded yet.</p> : null}

              <ul className={s.orders}>
                {vendors.map((vendor) => (
                  <li key={vendor.vendor_id} className={vendor.active ? s.order : `${s.order} ${s.past}`} data-paper>
                    <div className={s.stub}>
                      <span className={`badge ${vendor.active ? 'badge--cleared' : 'badge--filed'}`}>{vendor.active ? 'Current' : 'Past supplier'}</span>
                      <span className="badge badge--filed">{vendor.product_count} {vendor.product_count === 1 ? 'product' : 'products'}</span>
                    </div>
                    <div className={s.lines}>
                      <p><strong className={s.name}>{vendor.vendor_name}</strong> &middot; {vendor.vendor_id}</p>
                      <p>
                        {vendor.account_number ? `Account ${vendor.account_number}` : 'No account number recorded'}
                        {vendor.discount_tier ? ` - ${vendor.discount_tier}` : ''}
                        {vendor.net_terms_days === null
                          ? ' - terms not recorded'
                          : ` - net ${vendor.net_terms_days} days`}
                      </p>
                      {vendor.rep_name || vendor.rep_email || vendor.rep_phone ? (
                        <p>{[vendor.rep_name, vendor.rep_email, vendor.rep_phone].filter(Boolean).join(' - ')}</p>
                      ) : null}
                      {vendor.notes ? <p>{vendor.notes}</p> : null}
                      <div className={s.ways}>
                        {vendor.portal_url ? (
                          // noopener is not optional on target=_blank: without it the opened page can reach back through window.opener.
                          <a href={vendor.portal_url} target="_blank" rel="noopener noreferrer" className="btn btn--ghost">Open portal</a>
                        ) : null}
                        <button type="button" className="btn btn--ghost" aria-label={`Edit ${vendor.vendor_name}`} disabled={isSaving} onClick={() => edit(vendor)}>
                          Edit
                        </button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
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
            admin only, not a board seat. */}
        <h1 className="font-display text-3xl font-black tracking-tight">Suppliers and accounts</h1>
        <p className="mt-2 text-sm leading-6 text-[var(--gray-dark)]">
          Who the gym buys from, on what account and on what terms. Everything on this page is
          confidential and stays inside the gym &mdash; the public shop shows the brand on a
          product, never the account behind it.
        </p>

        <div className="mt-4 flex flex-wrap gap-3">
          <Link
            href="/admin/gear"
            className="inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] px-4 text-xs font-bold uppercase tracking-[0.12em]"
          >
            Back to equipment
          </Link>
          <BackHome className="inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] px-4 text-xs font-bold uppercase tracking-[0.12em]" />
        </div>

        <section className="mt-6 border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] p-4">
          <h2 className="font-display text-xl font-black tracking-tight">
            {editingVersion === null ? 'Add a supplier' : 'Edit supplier'}
          </h2>
          {editingVersion !== null ? (
            <button
              type="button" onClick={resetForm} disabled={isSaving}
              className="mt-2 inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-3 text-xs font-bold uppercase tracking-[0.12em]"
            >
              Start a new supplier
            </button>
          ) : null}

          {/* Closed while a save runs, so nothing typed after pressing Save is
              lost when the form clears. Border and padding off: the look is
              unchanged. */}
          <fieldset disabled={isSaving} className="m-0 min-w-0 border-0 p-0">
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <label className={LABEL_CLASS}>
              Supplier id
              <input
                type="text" aria-label="Supplier id" value={vendorId}
                readOnly={editingVersion !== null}
                onChange={(e) => setVendorId(e.target.value)}
                placeholder="everlast"
                className={FIELD_CLASS}
              />
            </label>
            <label className={LABEL_CLASS}>
              Supplier name
              <input
                type="text" aria-label="Supplier name" value={vendorName}
                onChange={(e) => setVendorName(e.target.value)}
                placeholder="Everlast"
                className={FIELD_CLASS}
              />
            </label>
            <label className={LABEL_CLASS}>
              Our account number
              <input
                type="text" aria-label="Our account number" value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value)}
                className={FIELD_CLASS}
              />
            </label>
            <label className={LABEL_CLASS}>
              Discount tier
              <input
                type="text" aria-label="Discount tier" value={discountTier}
                onChange={(e) => setDiscountTier(e.target.value)}
                placeholder="Tier 2 - 35% off list"
                className={FIELD_CLASS}
              />
            </label>
            <label className={LABEL_CLASS}>
              Net terms (days)
              <input
                type="number" min="0" max="365" step="1" aria-label="Net terms in days" value={netTerms}
                onChange={(e) => setNetTerms(e.target.value)}
                className={FIELD_CLASS}
              />
              <span className="mt-1 block text-[11px] normal-case tracking-normal">
                Leave blank if the terms are not recorded. Zero means due on receipt.
              </span>
            </label>
            <label className={LABEL_CLASS}>
              Ordering portal
              <input
                type="url" aria-label="Ordering portal" value={portalUrl}
                onChange={(e) => setPortalUrl(e.target.value)}
                placeholder="https://..."
                className={FIELD_CLASS}
              />
            </label>
            <label className={LABEL_CLASS}>
              Rep name
              <input
                type="text" aria-label="Rep name" value={repName}
                onChange={(e) => setRepName(e.target.value)}
                className={FIELD_CLASS}
              />
            </label>
            <label className={LABEL_CLASS}>
              Rep email
              <input
                type="email" aria-label="Rep email" value={repEmail}
                onChange={(e) => setRepEmail(e.target.value)}
                className={FIELD_CLASS}
              />
            </label>
            <label className={LABEL_CLASS}>
              Rep phone
              <input
                type="tel" aria-label="Rep phone" value={repPhone}
                onChange={(e) => setRepPhone(e.target.value)}
                className={FIELD_CLASS}
              />
            </label>
          </div>

          <label className={`mt-4 ${LABEL_CLASS}`}>
            Notes
            <textarea
              aria-label="Notes" value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="mt-1 h-20 w-full border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-3 py-2 text-sm normal-case tracking-normal"
            />
          </label>

          <label className="mt-4 flex items-center gap-3 text-sm">
            <input
              type="checkbox" aria-label="We still buy from this supplier" checked={active}
              onChange={(e) => setActive(e.target.checked)}
              className="h-5 w-5 border-2 border-[var(--black)]"
            />
            <span>
              We still buy from this supplier
              <span className="block text-[11px] text-[var(--gray-dark)]">
                Untick rather than delete. The products bought on this account still reference it.
              </span>
            </span>
          </label>

          {/* Stated on the screen, not only in the code, so an admin looking
              for the password field learns why there is not one instead of
              concluding the form is unfinished. */}
          <p className="mt-4 border-l-4 border-[var(--black)] bg-[var(--canvas-tan)] px-3 py-2 text-sm leading-6">
            <strong>No portal password.</strong> This platform never stores a supplier login. A
            password saved here would be readable by everyone with an admin account and would sit
            in the same database as our athletes&rsquo; records. Keep it wherever the gym already
            keeps its passwords, and sign in at the portal link above.
          </p>

          </fieldset>

          <button
            type="button" disabled={!canSave}
            onClick={() => { void save(); }}
            className="mt-4 min-h-[44px] w-full border-2 border-[var(--black)] bg-[color:var(--brass-800)] px-4 text-xs font-black uppercase tracking-[0.12em] text-[var(--white)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSaving ? 'Saving…' : 'Save supplier'}
          </button>

          {saveError ? (
            <p className="mt-3 border-l-4 border-[color:var(--rust-500)] bg-[var(--canvas-tan)] px-3 py-2 text-sm">{saveError}</p>
          ) : null}
          {conflictId ? (
            <button
              type="button" onClick={() => { void openStored(conflictId); }}
              className="mt-2 inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-3 text-xs font-bold uppercase tracking-[0.12em]"
            >
              {editingVersion === null ? 'Open that supplier' : 'Open it again'}
            </button>
          ) : null}
          {saved ? (
            <p className="mt-3 border-l-4 border-[var(--black)] bg-[var(--canvas-tan)] px-3 py-2 text-sm">{saved}</p>
          ) : null}
        </section>

        <section className="mt-6">
          <h2 className="font-display text-xl font-black tracking-tight">
            Suppliers{isLoaded && !loadError ? ` (${vendors.length}, ${activeCount} current)` : ''}
          </h2>

          {loadError ? (
            <p className="mt-2 border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] px-3 py-2 text-sm">{loadError}</p>
          ) : null}
          {isLoaded && !loadError && vendors.length === 0 ? (
            <p className="mt-2 text-sm leading-6 text-[var(--gray-dark)]">
              No suppliers recorded yet.
            </p>
          ) : null}

          <ul className="mt-3 grid gap-3">
            {vendors.map((vendor) => (
              <li key={vendor.vendor_id} className="border-2 border-[var(--black)] bg-[var(--canvas-tan-light)] p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono uppercase tracking-[0.12em] text-[var(--gray-dark)]">
                  <span className="border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 py-1 text-[var(--black)]">
                    {vendor.active ? 'Current' : 'Past supplier'}
                  </span>
                  <span className="border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-2 py-1 text-[var(--black)]">
                    {vendor.product_count} {vendor.product_count === 1 ? 'product' : 'products'}
                  </span>
                </div>

                <p className="mt-2"><strong>{vendor.vendor_name}</strong> &middot; {vendor.vendor_id}</p>
                <p className="mt-1 leading-6">
                  {vendor.account_number ? `Account ${vendor.account_number}` : 'No account number recorded'}
                  {vendor.discount_tier ? ` - ${vendor.discount_tier}` : ''}
                  {vendor.net_terms_days === null
                    ? ' - terms not recorded'
                    : ` - net ${vendor.net_terms_days} days`}
                </p>
                {vendor.rep_name || vendor.rep_email || vendor.rep_phone ? (
                  <p className="mt-1 leading-6">
                    {[vendor.rep_name, vendor.rep_email, vendor.rep_phone].filter(Boolean).join(' - ')}
                  </p>
                ) : null}
                {vendor.notes ? (
                  <p className="mt-1 leading-6 text-[var(--gray-dark)]">{vendor.notes}</p>
                ) : null}

                <div className="mt-3 flex flex-wrap gap-3">
                  {vendor.portal_url ? (
                    <a
                      href={vendor.portal_url}
                      target="_blank"
                      // noopener is not optional on target=_blank: without it
                      // the opened page can reach back through window.opener.
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-3 text-xs font-bold uppercase tracking-[0.12em]"
                    >
                      Open portal
                    </a>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => edit(vendor)}
                    disabled={isSaving}
                    aria-label={`Edit ${vendor.vendor_name}`}
                    className="inline-flex min-h-[44px] items-center border-2 border-[var(--black)] bg-[var(--canvas-tan)] px-3 text-xs font-bold uppercase tracking-[0.12em]"
                  >
                    Edit
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}

export default function GearVendorsPage() {
  // Matches the route: organization_admin only. An account number and a
  // negotiated discount tier are the gym's commercial position, and the
  // platform owner is refused them across gyms for the same reason it is
  // refused athlete records.
  return (
    <RoleSessionGate allowedRoles={['admin']}>
      <VendorConsole />
    </RoleSessionGate>
  );
}
