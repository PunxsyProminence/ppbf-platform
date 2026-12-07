'use client';

import { type FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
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
  const [loadFailed, setLoadFailed] = useState(false);
  const [showRetired, setShowRetired] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(`${ENDPOINT()}${showRetired ? '?include_retired=true' : ''}`, {
        credentials: 'include',
        signal,
      });
      if (!response.ok) throw new Error(await readError(response, 'Unable to load the doctrine.'));
      const payload = (await response.json()) as { items?: Entry[] };
      if (signal?.aborted) return;
      setEntries(payload.items ?? []);
      setLoadFailed(false);
    } catch (error) {
      // An aborted load is the page moving on (unmount, or the retired toggle), not a failure.
      if (signal?.aborted) return;
      setLoadFailed(true);
      setErrorMessage(error instanceof Error ? error.message : 'Unable to load the doctrine.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [showRetired]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      await load(controller.signal);
    })();
    return () => controller.abort();
  }, [load]);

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

  async function send(method: 'POST' | 'PATCH', body: Record<string, unknown>, done: string) {
    setBusy(true);
    setErrorMessage(null);
    setNotice(null);
    try {
      const response = await fetch(ENDPOINT(), {
        method,
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(await readError(response, 'That did not save.'));
      setNotice(done);
      setForm(EMPTY_FORM);
      setEditingId(null);
      await load();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'That did not save.');
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const content = { title: form.title, body: form.body, area: form.area || null };
    if (editingId) void send('PATCH', { action: 'edit', entry_id: editingId, ...content }, 'Entry changed.');
    else void send('POST', content, 'Entry added.');
  }

  function startEdit(entry: Entry) {
    setEditingId(entry.entry_id);
    setForm({ title: entry.title, body: entry.body, area: entry.area ?? '' });
    setNotice(null);
  }

  function retire(entry: Entry) {
    if (!window.confirm(`Retire "${entry.title}"? It leaves the doctrine; it is kept, not deleted.`)) return;
    void send('PATCH', { action: 'retire', entry_id: entry.entry_id }, 'Entry retired.');
  }

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div className="mx-auto w-full max-w-4xl">
          <header className="mb-[var(--s5)]">
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Coach doctrine</h1>
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              The principles and rules this gym coaches by, written by its coaches and admins.
              The coach on the floor still decides.
            </p>
          </header>

          {errorMessage && (
            <div className="alert alert--warning mb-[var(--s4)]" role="alert">
              <span className="alert-icon" aria-hidden="true">▲</span>
              <div className="alert-body">
                <p className="alert-title">Failed</p>
                <p className="alert-msg">
                  {errorMessage}{loadFailed ? ' Entries may exist that are not shown here.' : ''}
                </p>
              </div>
            </div>
          )}
          {notice && (
            <div className="alert alert--success mb-[var(--s4)]" role="status">
              <div className="alert-body"><p className="alert-msg">{notice}</p></div>
            </div>
          )}

          <form onSubmit={submit} className="mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]">
            <h2 className="t-label mb-[var(--s3)]">{editingId ? 'Change this entry' : 'Add an entry'}</h2>
            <div className="field">
              <label className="t-label" htmlFor="doctrine-title">Title</label>
              <input id="doctrine-title" className="input" maxLength={200} required value={form.title}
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
            <input type="checkbox" checked={showRetired} onChange={(e) => setShowRetired(e.target.checked)} />
            Show retired entries
          </label>

          {loading ? (
            <div className="flex justify-center py-[var(--s7)]"><span className="working">Loading the doctrine...</span></div>
          ) : !loadFailed && entries.length === 0 ? (
            <div className="mat-leather rounded-[var(--r-lg)]">
              <div className="empty">
                <div className="empty-title">No entries yet</div>
                <p className="empty-msg mx-auto">Nobody has written this gym&rsquo;s doctrine down yet. Add the first entry above.</p>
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
                              onClick={() => startEdit(entry)}>Edit</button>
                            <button type="button" className="btn btn--ghost btn--tap" disabled={busy}
                              onClick={() => retire(entry)}>Retire</button>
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
