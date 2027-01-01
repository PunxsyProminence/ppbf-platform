'use client';

import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import BackHome from '@/components/BackHome';
import RoleSessionGate from '@/components/RoleSessionGate';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateShort } from '@/src/lib/gymTime';

import s from '../disciplines/ChalkTalk.module.css';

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
  // The page's own drawing in the new look: a long framed board for each part of the doctrine, on the trainer's wall beside
  // the boards of /coach/disciplines. One page, two drawings: only what the same words are drawn on is chosen here.
  const newLook = useRoomLook('chalkTalk') === 'new';
  const hang = (old: string, wall: string, paper = false) =>
    newLook ? { className: wall, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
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
  const news = useRef<HTMLDivElement>(null);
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

  // What a press came to is said at the head of the page: whoever pressed further down is taken to it.
  useEffect(() => {
    if (newLook && (notice || writeError)) news.current?.scrollIntoView?.({ block: 'nearest' });
  }, [newLook, notice, writeError]);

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

  const writing = (
    <form onSubmit={submit} {...hang('mat-leather mb-[var(--s5)] rounded-[var(--r-lg)] p-[var(--s4)]', s.canvas, true)}>
      <h2 {...hang('t-label mb-[var(--s3)]', `t-command ${s.head}`)}>{editingId ? 'Change this entry' : 'Add an entry'}</h2>
      <div className="field">
        <label className="t-label" htmlFor="doctrine-title">Title</label>
        <input id="doctrine-title" ref={titleInput} className="input" maxLength={200} required value={form.title}
          onChange={(e) => setForm({ ...form, title: e.target.value })} />
      </div>
      <div className={newLook ? 'field' : 'field mt-[var(--s3)]'}>
        <label className="t-label" htmlFor="doctrine-body">Text</label>
        <textarea id="doctrine-body" className="textarea" rows={5} maxLength={8000} required value={form.body}
          // A browser going back to a long box shows its last line, not the box: the top bar would lie over it.
          onFocus={newLook ? (e) => e.currentTarget.scrollIntoView?.({ block: 'nearest' }) : undefined}
          onChange={(e) => setForm({ ...form, body: e.target.value })} />
      </div>
      <div className={newLook ? 'field' : 'field mt-[var(--s3)]'}>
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
      <div {...hang('mt-[var(--s4)] flex flex-wrap gap-[var(--s3)]', s.acts)}>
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
  );
  const showing = (
    <label {...hang('t-body mb-[var(--s4)] flex min-h-[var(--tap)] items-center gap-[var(--s2)]', s.tick)}>
      <input type="checkbox" checked={showRetired} disabled={busy}
        onChange={(e) => { setShowRetired(e.target.checked); setLoading(true); }} />
      Show retired entries
    </label>
  );
  const boards = loading ? (
      <div {...hang('flex justify-center py-[var(--s7)]', s.slip, true)}><span className="working">Loading the doctrine...</span></div>
    ) : !loadError && entries.length === 0 ? (
      <div {...hang('mat-leather rounded-[var(--r-lg)]', `${s.board} ${s.bare}`, true)}>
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
      <div {...hang('space-y-[var(--s4)]', `${s.wall} ${s.wide}`)}>
        {groups.map((group) => (
          <section key={group.key || 'none'} {...hang('mat-leather rounded-[var(--r-lg)] p-[var(--s4)]', s.board, true)}>
            <h2 className={newLook ? `t-command ${s.pennant}` : 't-command'} style={newLook ? undefined : { fontSize: 'var(--t-md)' }}>{group.key ? AREA_LABELS[group.key] ?? group.key : 'No area'}</h2>
            <ul {...hang('mt-[var(--s3)] space-y-[var(--s4)]', s.lines)}>
              {group.items.map((entry) => (
                <li key={entry.entry_id} className={newLook ? `${s.line} ${entry.active ? '' : s.retired}` : undefined}>
                  <p {...hang('t-body font-semibold text-[color:var(--bone-100)]', `t-body ${s.rule}`)}>
                    {entry.title}{entry.active ? '' : ' (retired)'}
                  </p>
                  <p {...hang('t-body whitespace-pre-wrap', `t-body ${s.written}`)}>{entry.body}</p>
                  <p {...hang('t-muted mt-[var(--s1)]', `t-muted ${s.by}`)}>
                    Written by {entry.created_by_name}, {formatGymDateShort(entry.created_at)}
                    {entry.updated_at && entry.updated_by_name
                      ? `. Last changed by ${entry.updated_by_name}, ${formatGymDateShort(entry.updated_at)}`
                      : ''}
                  </p>
                  {entry.active && (
                    <div {...hang('mt-[var(--s2)] flex flex-wrap gap-[var(--s3)]', s.acts)}>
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
    );

  return (
    <RoleSessionGate allowedRoles={['coach', 'admin']}>
      <main className="room room--floor min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div {...hang('mx-auto w-full max-w-4xl', s.room)}>
          <header {...hang('mb-[var(--s5)]', s.top)}>
            <p className="t-eyebrow">Coach Workspace</p>
            <h1 className="t-command mt-[var(--s3)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>Coach Doctrine</h1>
            <p {...hang('t-body mt-[var(--s3)] text-[color:var(--bone-300)]', 't-body')}>
              The principles and rules this gym coaches by, written by its coaches and admins.
              The coach on the floor still decides.
            </p>
          </header>

          {[loadError && `${loadError} Entries may exist that are not shown here.`, writeError]
            .filter((message): message is string => !!message)
            .map((message) => (
              <div key={message} className={newLook ? `alert alert--warning ${s.news}` : 'alert alert--warning mb-[var(--s4)]'} role="alert"
                ref={message === writeError ? news : undefined}>
                <span className="alert-icon" aria-hidden="true">▲</span>
                <div className="alert-body">
                  <p className="alert-title">Failed</p>
                  <p className="alert-msg">{message}</p>
                </div>
              </div>
            ))}
          {notice && (
            <div className={newLook ? `alert alert--success ${s.news}` : 'alert alert--success mb-[var(--s4)]'} role="status" ref={news}>
              <div className="alert-body"><p className="alert-msg">{notice}</p></div>
            </div>
          )}

          {newLook ? (
            // An empty doctrine sends its reader to the form "above", so the form stands beside the boards only when there are some.
            <div className={!loading && !loadError && entries.length === 0 ? s.sides : `${s.sides} ${s.two}`}>
              <div className={s.left}>{writing}{showing}</div>
              {boards}
            </div>
          ) : (
            <>{writing}{showing}{boards}</>
          )}

          <div className={newLook ? undefined : 'mt-[var(--s5)]'}><BackHome /></div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
