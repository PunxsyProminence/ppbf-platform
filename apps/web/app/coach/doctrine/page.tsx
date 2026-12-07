'use client';

import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import BackHome from '@/components/BackHome';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateShort } from '@/src/lib/gymTime';

// Coach doctrine (core capability CAP-O-002; lane DOC-1, PR DOC-1b). The gym's
// own written coaching principles, by its coaches and admins, for its coaches.
// Information only: an entry blocks, gates or warns nothing. "Safety" is a
// plain area label here, never the red medical-stop mark (OD-2026-09-29-001).
// Everyone this page admits may also write (the route's readers and writers
// are the same three roles), so the controls are shown to every viewer.

interface Entry {
  entry_id: string;
  title: string;
  body: string;
  area: string | null;
  active: boolean;
  created_at: string;
  created_by_name: string;
  updated_at: string | null;
  updated_by_name: string | null;
}

// The list the server holds in COACH_DOCTRINE_AREAS (coachDoctrine.ts), in the
// same order; the server refuses anything else.
const AREAS = ['boxing', 'conditioning', 'safety', 'conduct'] as const;
const AREA_LABELS: Record<string, string> = {
  boxing: 'Boxing', conditioning: 'Conditioning', safety: 'Safety', conduct: 'Conduct',
};

const EMPTY_FORM = { title: '', body: '', area: '' };
const ENDPOINT = () => `${apiBase()}/api/pilot/coach/doctrine`;

async function readError(response: Response, fallback: string): Promise<string> {
  const payload = (await response.json().catch(() => null)) as { error?: string } | null;
  return payload?.error ?? fallback;
}

export default function CoachDoctrinePage() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  // Only the newest load may set the list: the first load and a write's reload
  // can overlap, and the older must not land last (reviewer finding on #2488).
  const loadSeq = useRef(0);

  const load = useCallback(async (includeRetired: boolean, signal?: AbortSignal) => {
    const seq = ++loadSeq.current;
    const current = () => seq === loadSeq.current && !signal?.aborted;
    try {
      const response = await fetch(`${ENDPOINT()}${includeRetired ? '?include_retired=true' : ''}`, {
        credentials: 'include',
        signal,
      });
      if (!response.ok) throw new Error(await readError(response, 'Unable to load the doctrine.'));
      const payload = (await response.json()) as { items?: Entry[] };
      if (!current()) return;
      setEntries(payload.items ?? []);
      setLoadError(null);
    } catch (error) {
      if (!current()) return;
      setLoadError(error instanceof Error ? error.message : 'Unable to load the doctrine.');
    } finally {
      if (current()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      await load(showRetired, controller.signal);
    })();
    return () => controller.abort();
  }, [load, showRetired]);

  // Grouped by area, in the list's order; an area no longer on the list (the
  // server shows it as stored) gets its own group under its stored name; entries
  // with no area last.
  const groups = useMemo(() => {
    const listed = AREAS as readonly string[];
    const unlisted = [...new Set(entries.map((e) => e.area).filter((a): a is string => !!a && !listed.includes(a)))];
    const keys = [...AREAS, ...unlisted, ''];
    return keys
      .map((key) => ({ key, items: entries.filter((entry) => (entry.area ?? '') === key) }))
      .filter((group) => group.items.length > 0);
  }, [entries]);

  /**
   * fromForm: the form's own add or edit. Only that clears the form, so retiring
   * another entry never throws away a draft (reviewer finding on #2488).
   */
  async function send(method: 'POST' | 'PATCH', body: Record<string, unknown>, done: string, fromForm: boolean) {
    setBusy(true);
    setWriteError(null);
    setNotice(null);
    try {
      const response = await fetch(ENDPOINT(), {
        method,
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (response.status === 404) {
        // Retired elsewhere since the list loaded: it can no longer be changed.
        const editing = body.entry_id === editingId;
        if (editing) setEditingId(null);
        throw new Error(`That entry was retired elsewhere.${editing ? ' Your text is kept in the form.' : ''}`);
      }
      if (!response.ok) throw new Error(await readError(response, 'That did not save.'));
      setNotice(done);
      if (fromForm || body.entry_id === editingId) {
        setForm(EMPTY_FORM);
        setEditingId(null);
      }
    } catch (error) {
      setWriteError(error instanceof Error ? error.message : 'That did not save.');
    } finally {
      // Reload after a failure too: a write that saved before an error shows,
      // so it is not added twice.
      await load(showRetired);
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const content = { title: form.title, body: form.body, area: form.area || null };
    if (editingId) void send('PATCH', { action: 'edit', entry_id: editingId, ...content }, 'Entry changed.', true);
    else void send('POST', content, 'Entry added.', true);
  }

  function startEdit(entry: Entry) {
    setEditingId(entry.entry_id);
    setForm({ title: entry.title, body: entry.body, area: entry.area ?? '' });
    setNotice(null);
    titleInput.current?.focus();
  }

  function retire(entry: Entry) {
    if (!window.confirm(`Retire "${entry.title}"? It leaves the doctrine; it is kept, not deleted.`)) return;
    void send('PATCH', { action: 'retire', entry_id: entry.entry_id }, 'Entry retired.', false);
  }

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div className="mx-auto w-full max-w-4xl">
          <header className="mb-[var(--s5)]">
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Coach Doctrine</h1>
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              The principles and rules this gym coaches by, written by its coaches and admins.
              The coach on the floor still decides.
            </p>
          </header>

          {[loadError && `${loadError} Entries may exist that are not shown here.`, writeError]
            .filter((message): message is string => !!message)
            .map((message) => (
              <div key={message} className="alert alert--warning mb-[var(--s4)]" role="alert">
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-title">Failed</p>
                  <p className="alert-msg">{message}</p>
                </div>
              </div>
            ))}
          {notice && (
            <div className="alert alert--success mb-[var(--s4)]" role="status">
              <div className="alert-body"><p className="alert-msg">{notice}</p></div>
            </div>
          )}

          <form onSubmit={submit} className="mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]">
            <h2 className="t-label mb-[var(--s3)]">{editingId ? 'Change this entry' : 'Add an entry'}</h2>
            <div className="field">
              <label className="t-label" htmlFor="doctrine-title">Title</label>
              <input id="doctrine-title" ref={titleInput} className="input" maxLength={200} required value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </div>
            <div className="field mt-[var(--s3)]">
              <label className="t-label" htmlFor="doctrine-body">Text</label>
              <textarea id="doctrine-body" className="textarea" rows={5} maxLength={8000} required value={form.body}
                onChange={(e) => setForm({ ...form, body: e.target.value })} />
            </div>
            <div className="field mt-[var(--s3)]">
              <label className="t-label" htmlFor="doctrine-area">Area</label>
              <select id="doctrine-area" className="select" value={form.area}
                onChange={(e) => setForm({ ...form, area: e.target.value })}>
                <option value="">No area</option>
                {AREAS.map((area) => <option key={area} value={area}>{AREA_LABELS[area]}</option>)}
                {/* An entry being changed keeps its stored area in view even when it
                    is no longer on the list, so the select never silently shows
                    "No area" for it; the server asks for a listed area on save. */}
                {form.area && !(AREAS as readonly string[]).includes(form.area) && (
                  <option value={form.area}>{form.area} (no longer on the list)</option>
                )}
              </select>
            </div>
            <div className="mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]">
              <button type="submit" className="btn btn--tap" disabled={busy}>
                {editingId ? 'Save changes' : 'Add entry'}
              </button>
              {editingId && (
                <button type="button" className="btn btn--ghost btn--tap" disabled={busy}
                  onClick={() => { setEditingId(null); setForm(EMPTY_FORM); }}>
                  Cancel
                </button>
              )}
            </div>
          </form>

          <label className="t-body mb-[var(--s4)] flex min-h-[var(--tap)] items-center gap-[var(--s2)]">
            <input type="checkbox" checked={showRetired} disabled={busy}
              onChange={(e) => { setShowRetired(e.target.checked); setLoading(true); }} />
            Show retired entries
          </label>

          {loading ? (
            <div className="flex justify-center py-[var(--s7)]"><span className="working">Loading the doctrine...</span></div>
          ) : !loadError && entries.length === 0 ? (
            <div className="mat-leather rounded-[var(--r-lg)]">
              {/* Without retired entries an empty list does not mean none was
                  ever written (reviewer finding on #2488). */}
              <div className="empty">
                <div className="empty-title">{showRetired ? 'No entries yet' : 'No entries in use'}</div>
                <p className="empty-msg mx-auto">
                  {showRetired
                    ? 'Nobody has written this gym\u2019s doctrine down yet. Add the first entry above.'
                    : 'None has been written yet, or every entry has been retired. Show retired entries to see those.'}
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-[var(--s4)]">
              {groups.map((group) => (
                <section key={group.key || 'none'} className="mat-leather rounded-[var(--r-lg)] p-[var(--s4)]">
                  <h2 className="t-command" style={{ fontSize: 'var(--t-md)' }}>{group.key ? AREA_LABELS[group.key] ?? group.key : 'No area'}</h2>
                  <ul className="mt-[var(--s3)] space-y-[var(--s4)]">
                    {group.items.map((entry) => (
                      <li key={entry.entry_id}>
                        <p className="t-body font-semibold text-[color:var(--bone-100)]">
                          {entry.title}{entry.active ? '' : ' (retired)'}
                        </p>
                        <p className="t-body whitespace-pre-wrap">{entry.body}</p>
                        <p className="t-muted mt-[var(--s1)]">
                          Written by {entry.created_by_name}, {formatGymDateShort(entry.created_at)}
                          {entry.updated_at && entry.updated_by_name
                            ? `. Last changed by ${entry.updated_by_name}, ${formatGymDateShort(entry.updated_at)}`
                            : ''}
                        </p>
                        {entry.active && (
                          <div className="mt-[var(--s2)] flex flex-wrap gap-[var(--s3)]">
                            <button type="button" className="btn btn--ghost btn--tap" disabled={busy}
                              aria-label={`Edit "${entry.title}"`} onClick={() => startEdit(entry)}>Edit</button>
                            <button type="button" className="btn btn--ghost btn--tap" disabled={busy}
                              aria-label={`Retire "${entry.title}"`} onClick={() => retire(entry)}>Retire</button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}

          <div className="mt-[var(--s5)]"><BackHome /></div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
