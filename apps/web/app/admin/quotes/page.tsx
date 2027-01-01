'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import BackHome from '@/components/BackHome';
import { getRoleSessionSnapshot, subscribeRoleSession } from '@/components/roleSession';
import { useRoomLook } from '@/components/look/roomLook';

import { clearOfTheBars } from '../../coach/class-plans/clearOfTheBars';
import s from './PrintShop.module.css';

// The quotes library: the gym's own sayings, motivational lines and boxing
// quotes, kept per organization. A quote is switched off, never deleted -- what
// was on the wall stays on the record. Nothing here decides anything about an
// athlete.

type QuoteType = 'gym_saying' | 'motivational' | 'boxing_quote';
type QuoteShown = 'anywhere' | 'after-hard-session' | 'at-a-milestone';

interface QuoteRow {
  quote_id: string;
  quote_text: string;
  speaker: string;
  quote_type: QuoteType;
  source: string;
  shown: QuoteShown[];
  active: boolean;
}

const TYPE_LABELS: Record<QuoteType, string> = {
  gym_saying: 'Gym saying',
  motivational: 'Motivational',
  boxing_quote: 'Boxing quote',
};

const SHOWN_LABELS: Record<QuoteShown, string> = {
  anywhere: 'Anywhere',
  'after-hard-session': 'After a hard session',
  'at-a-milestone': 'At a milestone',
};

const EMPTY_FORM = {
  quote_text: '',
  speaker: '',
  quote_type: 'gym_saying' as QuoteType,
  source: '',
  shown: 'anywhere' as QuoteShown,
  active: true,
};

/** Each kind is set in a face of its own, and a long line in smaller type than a short one. The kind is always said in words as well. */
const FACES: Record<QuoteType, string> = { gym_saying: s.slab, motivational: s.gothic, boxing_quote: s.typed };
const sizeOf = (words: string) => (words.length <= 44 ? s.big : words.length <= 120 ? s.middling : s.small);

export default function QuotesPage() {
  // The page's own drawing in the new look: the gym's print shop. One page, two drawings: the reads, the actions and the
  // words are the same lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('sayings') === 'new';
  const print = (old: string, shop: string, paper = false) =>
    newLook ? { className: shop, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const formName = useRef<HTMLHeadingElement>(null);
  const [items, setItems] = useState<QuoteRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Set once the person touches the Shown choice while editing. The form shows one
  // moment, so a quote stored with several is only rewritten when they change it.
  const [shownChanged, setShownChanged] = useState(false);
  const inFlight = useRef(false);
  // What a press could not do is said above the form, and the press can be far down the list: in the new look the notice
  // is brought into sight. Counted, and done in an effect, so it is on the page before it is looked for, each time it is said.
  const notice = useRef<HTMLDivElement>(null);
  const [failuresSaid, setFailuresSaid] = useState(0);
  const sayFailure = (words: string) => { setErrorMessage(words); setFailuresSaid((said) => said + 1); };
  useEffect(() => {
    if (newLook && failuresSaid > 0) notice.current?.scrollIntoView?.({ block: 'nearest' });
  }, [newLook, failuresSaid]);
  // A coach adds quotes; only the gym admin edits or switches one off (the route
  // refuses a coach's PATCH). Hide the two controls rather than offer a dead button.
  const isCoach = useSyncExternalStore(
    subscribeRoleSession,
    () => getRoleSessionSnapshot()?.role === 'coach',
    () => false,
  );

  const reload = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch(`${apiBase()}/api/pilot/quotes`, { credentials: 'include', signal });
    if (!response.ok) throw new Error('Unable to load the quotes.');
    const payload = (await response.json()) as { quotes?: QuoteRow[] };
    setItems(payload.quotes ?? []);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        await reload(controller.signal);
        if (controller.signal.aborted) return;
        setErrorMessage(null);
        setLoading(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Unable to load the quotes.');
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [reload]);

  async function send(method: 'POST' | 'PATCH', body: Record<string, unknown>, failure: string) {
    // A ref, not the busy state: two quick clicks can both pass a state check.
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/quotes`, {
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `${failure} (${response.status})`);
      }
    } catch (error) {
      sayFailure(error instanceof Error ? error.message : failure);
      inFlight.current = false;
      setBusy(false);
      return false;
    }
    // The write went through. A failed refresh is reported on its own and never as a failed write.
    try {
      await reload();
      setErrorMessage(null);
    } catch {
      sayFailure('Saved, but the list could not be refreshed. Reload the page.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
    return true;
  }

  const handleSave = async () => {
    if (!form.quote_text.trim()) {
      sayFailure('A quote needs its words.');
      return;
    }
    const fields = {
      quote_text: form.quote_text,
      speaker: form.speaker,
      quote_type: form.quote_type,
      source: form.source,
    };
    const saved = editingId
      ? await send(
          'PATCH',
          { quote_id: editingId, ...fields, ...(shownChanged ? { shown: [form.shown] } : {}) },
          'Unable to save the quote.',
        )
      : await send('POST', { ...fields, shown: [form.shown], active: form.active }, 'Unable to add the quote.');
    if (saved) {
      setForm(EMPTY_FORM);
      setEditingId(null);
      setShownChanged(false);
    }
  };

  const startEdit = (quote: QuoteRow) => {
    setEditingId(quote.quote_id);
    setShownChanged(false);
    setForm({
      quote_text: quote.quote_text,
      speaker: quote.speaker,
      quote_type: quote.quote_type,
      source: quote.source,
      // The form picks one moment; a quote stored with several keeps the broadest.
      shown: quote.shown.includes('anywhere') ? 'anywhere' : quote.shown[0] ?? 'anywhere',
      active: quote.active,
    });
    // The form is above the list: the new look brings it into sight, so a press on Edit is seen to do something.
    if (newLook) formName.current?.scrollIntoView?.({ block: 'nearest' });
  };

  return (
    <RoleSessionGate allowedRoles={['admin', 'coach']}>
      <main className="room room--office min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div {...print('mx-auto w-full max-w-4xl', s.room)} onKeyUp={newLook ? clearOfTheBars : undefined}>
          <header {...print('mb-[var(--s5)]', s.bill, true)} {...(newLook ? { 'data-own': true } : {})}>
            <p className="t-eyebrow">Admin</p>
            <h1 {...print('t-command mt-[var(--s3)]', 't-command')} style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>Quotes</h1>
            <p {...print('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', 't-body')}>
              The gym&apos;s own sayings, motivational lines and boxing quotes. Only quotes switched on
              can be shown. A quote is switched off, never deleted, so what was on the wall stays on the
              record.
            </p>
          </header>

          {errorMessage && (
            <div ref={notice} className={newLook ? `alert alert--warning ${s.failed}` : 'alert alert--warning'} role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Failed</p>
                <p className="alert-msg">{errorMessage}</p>
              </div>
            </div>
          )}

          <section {...print('mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]', s.bench, true)}>
            <h2 ref={formName} {...print('t-label mb-[var(--s3)]', s.job)}>{editingId ? 'Edit quote' : 'Add a quote'}</h2>
            <div {...print('grid gap-[var(--s3)] md:grid-cols-2', s.fields)}>
              <div {...print('field md:col-span-2', `field ${s.wide}`)}>
                <label className="t-label" htmlFor="quote-text">Quote</label>
                <textarea id="quote-text" className={newLook ? `input ${s.stick} ${FACES[form.quote_type]}` : 'input'} rows={2} value={form.quote_text}
                  onChange={(e) => setForm((f) => ({ ...f, quote_text: e.target.value }))} />
              </div>
              <div className="field">
                <label className="t-label" htmlFor="quote-speaker">Said by (optional)</label>
                <input id="quote-speaker" className="input" value={form.speaker}
                  onChange={(e) => setForm((f) => ({ ...f, speaker: e.target.value }))} />
              </div>
              <div className="field">
                <label className="t-label" htmlFor="quote-source">Source or citation (optional)</label>
                <input id="quote-source" className="input" value={form.source}
                  onChange={(e) => setForm((f) => ({ ...f, source: e.target.value }))} />
              </div>
              <div className="field">
                <label className="t-label" htmlFor="quote-type">Type</label>
                <select id="quote-type" className="input" value={form.quote_type}
                  onChange={(e) => setForm((f) => ({ ...f, quote_type: e.target.value as QuoteType }))}>
                  {(Object.keys(TYPE_LABELS) as QuoteType[]).map((type) => (
                    <option key={type} value={type}>{TYPE_LABELS[type]}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="t-label" htmlFor="quote-shown">Shown</label>
                <select id="quote-shown" className="input" value={form.shown}
                  onChange={(e) => {
                    setShownChanged(true);
                    setForm((f) => ({ ...f, shown: e.target.value as QuoteShown }));
                  }}>
                  {(Object.keys(SHOWN_LABELS) as QuoteShown[]).map((moment) => (
                    <option key={moment} value={moment}>{SHOWN_LABELS[moment]}</option>
                  ))}
                </select>
              </div>
              {!editingId && (
                <label {...print('t-body flex items-center gap-[var(--s2)] md:col-span-2', `t-body ${s.wide} ${s.now}`)} htmlFor="quote-active">
                  <input id="quote-active" type="checkbox" checked={form.active}
                    onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))} />
                  Switch it on now
                </label>
              )}
            </div>
            <div {...print('mt-[var(--s4)] flex gap-[var(--s2)]', s.press)}>
              <button type="button" className="btn" disabled={busy} onClick={() => void handleSave()}>
                {busy ? 'Saving…' : editingId ? 'Save changes' : 'Add quote'}
              </button>
              {editingId && (
                <button type="button" className="btn btn--ghost" disabled={busy}
                  onClick={() => { setEditingId(null); setShownChanged(false); setForm(EMPTY_FORM); }}>
                  Cancel
                </button>
              )}
            </div>
          </section>

          {loading ? (
            <div {...print('flex justify-center py-[var(--s6)]', s.waiting, true)}>
              <span className="working">Loading quotes...</span>
            </div>
          ) : items.length === 0 && !errorMessage ? (
            <div {...print('mat-leather rounded-[var(--r-lg)]', `${s.tray} ${s.bare}`)}>
              <div className="empty">
                <div className="empty-title">No quotes yet</div>
                <p className="empty-msg mx-auto">An empty library is an honest blank. Add the first line above.</p>
              </div>
            </div>
          ) : (
            <ul {...print('space-y-[var(--s2)]', s.sayings)}>
              {items.map((quote) => (
                /* On: a poster pulled from the type and hung up. Off: the type, still set and kept in its tray. */
                <li key={quote.quote_id} {...print('mat-leather rounded-[var(--r-md)] p-[var(--s3)]', `${quote.active ? s.poster : s.tray} ${FACES[quote.quote_type]}`, quote.active)}>
                  <div {...print('flex flex-wrap items-center gap-[var(--s3)]', s.line)}>
                    {quote.active ? (
                      <span className="badge badge--cleared"><i aria-hidden="true">●</i>on</span>
                    ) : (
                      <span className="badge badge--filed"><i aria-hidden="true">▣</i>off</span>
                    )}
                    <span {...print('t-data', `t-data ${s.kind}`)} style={newLook ? undefined : { fontSize: 'var(--t-xs)' }}>
                      {TYPE_LABELS[quote.quote_type]} · {quote.shown.map((m) => SHOWN_LABELS[m]).join(', ')}
                    </span>
                    {!isCoach && (<>
                    <button type="button" className="btn btn--ghost" disabled={busy}
                      aria-label={`Edit: ${quote.quote_text}`}
                      onClick={() => startEdit(quote)}>
                      Edit
                    </button>
                    <button type="button" className="btn btn--ghost" disabled={busy}
                      aria-label={`${quote.active ? 'Switch off' : 'Switch on'}: ${quote.quote_text}`}
                      onClick={() => void send('PATCH', { quote_id: quote.quote_id, active: !quote.active }, 'Unable to change the quote.')}>
                      {quote.active ? 'Switch off' : 'Switch on'}
                    </button>
                    </>)}
                  </div>
                  <p {...print('t-body mt-[var(--s2)] font-semibold text-[color:var(--bone-100)]', `${s.says} ${sizeOf(quote.quote_text)}`)}>{quote.quote_text}</p>
                  {quote.speaker || quote.source ? (
                    <p {...print('t-body mt-[var(--s1)] text-[color:var(--bone-300)]', s.by)} style={newLook ? undefined : { fontSize: 'var(--t-sm)' }}>
                      {[quote.speaker, quote.source].filter(Boolean).join(' — ')}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          <div {...print('mt-[var(--s5)]', s.out)}>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
