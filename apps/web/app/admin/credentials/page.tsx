'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import { apiBase } from '@/lib/apiBase';
import Link from 'next/link';
import BackHome from '@/components/BackHome';
import { gymDayIso } from '@/src/lib/gymTime';
import { useRoomLook } from '@/components/look/roomLook';

import s from './StampCounter.module.css';

// Admin verification queue for staff credentials. This is also where
// "alerts" live -- there is no cron in this codebase (trainingHolds.ts's
// house style), so expiry is a read-time sweep: the route recomputes each
// row's band from today's date on every GET, and this page just styles what
// it is handed. Verifying is the only path that can move a submission to
// 'current'; a self-upload never does.

interface QueueRow {
  clearance_id: string;
  person_account_id: string;
  person_display_name: string;
  person_role: string;
  clearance_type_id: string;
  clearance_name: string;
  issuing_authority: string;
  validity_months: number | null;
  status: string;
  band: string;
  issued_on: string | null;
  expires_on: string | null;
  has_document: boolean;
  verified_by_account_id: string | null;
  verified_at: string | null;
  verification_note: string | null;
}

function addMonths(dateStr: string, months: number): string {
  const date = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return '';
  const result = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, date.getUTCDate()));
  return result.toISOString().slice(0, 10);
}

// The gym's day: the UTC day is tomorrow after 8 PM gym time (UXB-30).
const today = () => gymDayIso(new Date()) ?? new Date().toISOString().slice(0, 10);

/** Where a failed read of the whole queue is said, beside what is said of one paper by its own key. */
const THE_READ = 'the read';

/** What each standing does to the paper it is stamped on. Only a paper this page calls current is ever drawn as good. */
const PAPER_OF_BAND: Record<string, string> = {
  current: s.current, expiring_soon: s.ending, expired: s.over, submitted: s.waiting, revoked: s.refused,
};

/** `inSight`: it lies under the buttons of a paper anywhere down the counter, so it is brought into sight as it is said. */
function Failed({ message, inSight = false }: { readonly message: string; readonly inSight?: boolean }) {
  const said = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (inSight) said.current?.scrollIntoView?.({ block: 'nearest' });
  }, [inSight, message]);
  return (
    <div ref={said} className="alert alert--warning" role="alert">
      <span className="alert-icon" aria-hidden="true">▲</span>
      <div className="alert-body">
        <p className="alert-title">Failed</p>
        <p className="alert-msg">{message}</p>
      </div>
    </div>
  );
}

interface VerifyForm { issued_on: string; expires_on: string; note: string }
const rowKey = (row: Pick<QueueRow, 'person_account_id' | 'clearance_type_id'>) =>
  `${row.person_account_id}::${row.clearance_type_id}`;
const isReviewable = (row: QueueRow) => row.status === 'submitted' || row.band === 'expired' || row.band === 'expiring_soon';

/** `head`: the one at the head of the page, which is read out. The one on a paper is not green: only a paper that is current has green on it. */
function Recorded({ says, head }: { readonly says: string; readonly head?: RefObject<HTMLDivElement | null> }) {
  return (
    <div ref={head} className={head ? 'alert alert--success' : 'alert alert--info'} role={head ? 'status' : undefined}>
      <span className="alert-icon" aria-hidden="true">✓</span>
      <div className="alert-body">
        <p className="alert-title">Recorded</p>
        <p className="alert-msg">{says}</p>
      </div>
    </div>
  );
}

export default function AdminCredentialsPage() {
  // One page, two drawings. In the new look the queue is the office counter where papers are stamped in: each record is a
  // paper on it. The read, the two requests, the refusals and the words are the same lines below.
  const newLook = useRoomLook('stampCounter') === 'new';
  const lay = (old: string, counter: string, paper = false) =>
    newLook ? { className: counter, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const [items, setItems] = useState<QueueRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  // By paper: two can be on their way at once, and neither lets go of the other's buttons.
  const [busyRows, setBusyRows] = useState<Record<string, 'verify' | 'reject'>>({});
  const newestRead = useRef(0);
  const lastRead = useRef<QueueRow[]>([]);
  // What was recorded since the queue was last read, with what was sent. Until a read shows it, the paper on the page is
  // the one from before: it keeps what was sent, and cannot be sent a second time over what is now on file.
  const [recorded, setRecorded] = useState<Record<string, { says: string; form?: VerifyForm; reason?: string }>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Which paper each refusal is about: several can be open at once, and on the counter a refusal lies on its own.
  const [refusals, setRefusals] = useState<Record<string, string>>({});
  const saidRef = useRef<HTMLDivElement | null>(null);
  const [verifyForms, setVerifyForms] = useState<Record<string, VerifyForm>>({});
  const [rejectNotes, setRejectNotes] = useState<Record<string, string>>({});

  const reload = useCallback(async (signal?: AbortSignal) => {
    const thisRead = (newestRead.current += 1);
    const response = await fetch(`${apiBase()}/api/pilot/admin/credentials`, { credentials: 'include', signal });
    if (!response.ok) throw new Error('Unable to load the credential queue.');
    const payload = (await response.json()) as { items?: QueueRow[] };
    // An older answer that comes in after a newer one would put a paper back where it was.
    if (thisRead !== newestRead.current) return;
    const fresh = payload.items ?? [];
    // A refusal stands for as long as its paper does. One that has changed since, or needs nobody any more, was recorded
    // after all (an answer can be lost on the way back), and a "Failed" on it would be false.
    const before = new Map(lastRead.current.map((row) => [rowKey(row), JSON.stringify(row)]));
    const asItWas = new Set(fresh.filter((row) => isReviewable(row) && before.get(rowKey(row)) === JSON.stringify(row)).map(rowKey));
    lastRead.current = fresh;
    setItems(fresh);
    setLoadFailed(false);
    setRecorded({});
    setRefusals((all) => Object.fromEntries(Object.entries(all).filter(([key]) => asItWas.has(key))));
  }, []);

  const say = (key: string, message: string | null) => {
    setErrorMessage(message);
    setRefusals((all) => {
      const next = { ...all };
      if (message === null) delete next[key];
      else next[key] = message;
      return next;
    });
  };
  const couldNotRead = (error: unknown) => {
    say(THE_READ, error instanceof Error ? error.message : 'Unable to load the credential queue.');
    setLoadFailed(true);
  };
  /** After a paper was recorded. A read that fails now says so for the queue: the paper stays recorded, and the rest stay on the page with what was typed on them. */
  const readAgain = async () => {
    const thisRead = newestRead.current + 1;
    try {
      await reload();
    } catch (error) {
      if (thisRead === newestRead.current) couldNotRead(error);
    }
  };
  const letGo = (key: string) => setBusyRows((all) => { const next = { ...all }; delete next[key]; return next; });

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        await reload(controller.signal);
        if (!controller.signal.aborted) setLoading(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        couldNotRead(error);
        setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [reload]); // eslint-disable-line react-hooks/exhaustive-deps -- couldNotRead only sets state

  // What was recorded is said at the head of the counter, and the paper it is about has moved: bring the word into sight,
  // but never pull the page from under somebody who is typing.
  useEffect(() => {
    if (!newLook || !notice || document.activeElement?.matches('input')) return;
    saidRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [newLook, notice]);

  const post = async (key: string, body: Record<string, unknown>, failure: string) => {
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/credentials`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        const err = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `${failure} (${response.status})`);
      }
      say(key, null);
      return true;
    } catch (error) {
      say(key, error instanceof Error ? error.message : failure);
      return false;
    }
  };

  const handleVerify = async (row: QueueRow) => {
    const key = rowKey(row);
    const form = verifyForms[key] ?? { issued_on: today(), expires_on: '', note: '' };
    if (!form.issued_on) {
      say(key, 'Verifying needs the date you confirmed this clearance was issued.');
      return;
    }
    setBusyRows((all) => ({ ...all, [key]: 'verify' }));
    const ok = await post(key, {
      action: 'verify',
      person_account_id: row.person_account_id,
      clearance_type_id: row.clearance_type_id,
      issued_on: form.issued_on,
      expires_on: form.expires_on || undefined,
      note: form.note || undefined,
    }, 'Unable to verify this credential.');
    if (ok) {
      const says = `${row.person_display_name}'s ${row.clearance_name} is now current.`;
      setNotice(says);
      setRecorded((all) => ({ ...all, [key]: { says, form } }));
      setVerifyForms((f) => { const next = { ...f }; delete next[key]; return next; });
      await readAgain();
    }
    letGo(key);
  };

  const handleReject = async (row: QueueRow) => {
    const key = rowKey(row);
    const note = rejectNotes[key]?.trim();
    if (!note) {
      say(key, 'A rejection needs a note so the person knows what to fix.');
      return;
    }
    setBusyRows((all) => ({ ...all, [key]: 'reject' }));
    const ok = await post(key, {
      action: 'reject',
      person_account_id: row.person_account_id,
      clearance_type_id: row.clearance_type_id,
      note,
    }, 'Unable to reject this submission.');
    if (ok) {
      const says = `${row.person_display_name}'s ${row.clearance_name} was sent back for resubmission.`;
      setNotice(says);
      setRecorded((all) => ({ ...all, [key]: { says, reason: rejectNotes[key] } }));
      setRejectNotes((f) => { const next = { ...f }; delete next[key]; return next; });
      await readAgain();
    }
    letGo(key);
  };

  const alertRowClass = (band: string) =>
    band === 'expired' || band === 'revoked' || band === 'expiring_soon' ? 'alert alert--warning' : '';

  const bandLabel: Record<string, string> = {
    current: 'Current', expiring_soon: 'Expiring soon', expired: 'Expired', submitted: 'Awaiting review',
    revoked: 'Revoked', not_required: 'Not required', missing: 'Not on file',
  };

  const needsAttention = items.filter((row) => ['submitted', 'expired', 'expiring_soon', 'revoked'].includes(row.band));
  const others = items.filter((row) => !['submitted', 'expired', 'expiring_soon', 'revoked'].includes(row.band));

  // On the counter only the read's own failure stands at the head: a refused paper has its refusal on it.
  const headError = newLook ? refusals[THE_READ] : errorMessage;

  /* A failed read is not an empty queue: say it could not be read. */
  const notRead = <p {...lay('empty-msg', `${s.word} ${s.unread}`, true)}>The credential queue could not be loaded, so this is not a list of what is on file.</p>;

  const renderRow = (row: QueueRow) => {
    const key = rowKey(row);
    const busy = busyRows[key] !== undefined;
    const verifying = newLook ? busyRows[key] === 'verify' : busy;
    const done = recorded[key];
    const shut = busy || done !== undefined;
    const form = done?.form ?? verifyForms[key] ?? { issued_on: today(), expires_on: '', note: '' };
    const suggestedExpiry = form.issued_on && row.validity_months
      ? addMonths(form.issued_on, row.validity_months)
      : '';

    const wrapperClass = alertRowClass(row.band);

    return (
      /* Each row carries its own three-field review form, which is what makes
         this a card surface and not a register: a form does not fit in a ruled
         cell. So it stays a card and becomes the paper form it always was --
         "paper forms" is this room's Feel line, and .mat-paper restates the
         t-* inks for the light ground. The flagged bands keep the alert
         chassis they had; only the ordinary rows move to paper. */
      <li key={key} {...lay(wrapperClass ? `${wrapperClass} mb-[var(--s3)]` : 'mat-paper mb-[var(--s3)] rounded-[var(--r-lg)] p-[var(--s5)]', `${s.paper} ${PAPER_OF_BAND[row.band] ?? s.none}`, true)}>
        {wrapperClass && <span className={newLook ? s.glyph : 'alert-icon'} aria-hidden="true">{row.band === 'expiring_soon' ? '!' : '▲'}</span>}
        <div className={newLook ? s.sheet : wrapperClass ? 'alert-body' : ''}>
          {/* All three flagged bands share the warning rung (none is a medical
              stop, OW25-48 A), so the band's own word leads the card. */}
          {wrapperClass && <p className={newLook ? s.mark : 'alert-title'}>{bandLabel[row.band] ?? row.band}</p>}
          <div {...lay('flex flex-wrap items-baseline gap-[var(--s3)]', s.head)}>
            <span {...lay('t-body font-semibold', s.person)}>{row.person_display_name}</span>
            {/* .t-data pins bone-200, a dark-ground ink; .t-label is restated
                for paper and is the same mono record voice at label size. */}
            <span className="t-label">{row.person_role}</span>
            <span {...lay('t-body font-semibold', s.what)}>{row.clearance_name}</span>
            <span className={newLook && row.band === 'current' ? 'badge badge--cleared' : 'badge badge--filed'}><i aria-hidden="true">▣</i>{bandLabel[row.band] ?? row.band}</span>
          </div>
          <p className="t-body mt-[var(--s2)]" style={newLook ? undefined : { fontSize: 'var(--t-sm)' }}>
            {row.issuing_authority}
            {row.expires_on ? ` — ${row.band === 'expired' ? 'expired' : 'expires'} ${row.expires_on}` : ''}
          </p>
          {row.verification_note && (
            <p className="t-body mt-[var(--s2)]" style={newLook ? undefined : { fontSize: 'var(--t-sm)' }}>Note: {row.verification_note}</p>
          )}
          {row.has_document && (
            <p className="mt-[var(--s2)]">
              <a
                className="btn--lever hover:no-underline"
                href={`${apiBase()}/api/pilot/credentials/document/${row.person_account_id}/${row.clearance_type_id}`}
                target="_blank"
                rel="noreferrer"
              >
                View document
              </a>
            </p>
          )}

          {isReviewable(row) && (
            <div {...lay('mt-[var(--s3)] grid gap-[var(--s3)] md:grid-cols-3', s.dates)}>
              <div className="field">
                <label className="t-label" htmlFor={`issued-${key}`}>Issued on</label>
                <input
                  id={`issued-${key}`}
                  type="date"
                  className="input"
                  readOnly={newLook ? shut : done !== undefined}
                  value={form.issued_on}
                  onChange={(e) => setVerifyForms((f) => ({ ...f, [key]: { ...form, issued_on: e.target.value } }))}
                />
              </div>
              <div className="field">
                <label className="t-label" htmlFor={`expires-${key}`}>Expires on{suggestedExpiry ? ` (suggested ${suggestedExpiry})` : ''}</label>
                <input
                  id={`expires-${key}`}
                  type="date"
                  className="input"
                  placeholder={suggestedExpiry}
                  readOnly={newLook ? shut : done !== undefined}
                  value={form.expires_on}
                  onChange={(e) => setVerifyForms((f) => ({ ...f, [key]: { ...form, expires_on: e.target.value } }))}
                />
              </div>
              <div className="field">
                <label className="t-label" htmlFor={`note-${key}`}>Note (optional)</label>
                <input
                  id={`note-${key}`}
                  className="input"
                  readOnly={newLook ? shut : done !== undefined}
                  value={form.note}
                  onChange={(e) => setVerifyForms((f) => ({ ...f, [key]: { ...form, note: e.target.value } }))}
                />
              </div>
            </div>
          )}

          {isReviewable(row) && (
            <div {...lay('mt-[var(--s3)] flex flex-wrap items-center gap-[var(--s3)]', s.press)}>
              <button type="button" className="btn" disabled={shut} onClick={() => void handleVerify(row)}>
                {verifying ? 'Verifying…' : 'Verify'}
              </button>
              <input
                className="input"
                placeholder="Reason for rejecting (required)"
                readOnly={newLook ? shut : done !== undefined}
                value={done?.reason ?? rejectNotes[key] ?? ''}
                onChange={(e) => setRejectNotes((f) => ({ ...f, [key]: e.target.value }))}
              />
              <button type="button" className="btn--lever" disabled={shut} onClick={() => void handleReject(row)}>
                Reject
              </button>
            </div>
          )}
          {newLook && refusals[key] ? <Failed message={refusals[key]} inSight /> : null}
          {/* Said aloud once, at the head of the counter; here it is why this paper is shut. */}
          {newLook && done && !busy ? <Recorded says={done.says} /> : null}
        </div>
      </li>
    );
  };

  return (
    <RoleSessionGate allowedRoles={['admin']}>
      <main className="room room--office min-h-screen bg-[var(--hide-950)] p-[var(--s5)] text-[color:var(--bone-200)]">
        <div {...lay('mx-auto w-full max-w-4xl', s.room)}>
          <header {...lay('mb-[var(--s5)]', s.window)}>
            <p className="t-eyebrow">Front Office</p>
            <h1 className="t-command mt-[var(--s3)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>Staff Credentials</h1>
            <p className="t-body mt-[var(--s3)] text-[color:var(--bone-300)]">
              Review submitted documents and confirm issue/expiry dates. Verifying is the only thing that
              moves a submission to &ldquo;current&rdquo; -- an upload never does that on its own. Expired
              and revoked credentials are flagged critical; anything expiring within 30 days is flagged for
              attention. There is no automatic notification here -- this page recomputes on every load.
            </p>
          </header>

          {headError && <Failed message={headError} />}

          {notice && <Recorded says={notice} head={saidRef} />}

          {loading ? (
            <div {...lay('flex justify-center py-[var(--s6)]', s.word, true)}>
              <span className={newLook ? undefined : 'working'}>Loading the credential queue...</span>
            </div>
          ) : loadFailed && items.length === 0 ? (
            notRead
          ) : items.length === 0 ? (
            <p {...lay('empty-msg', s.word, true)}>No staff credential records yet.</p>
          ) : (
            <>
              {/* After a save: what was there before stays, under a word that it is not what is on file now. */}
              {loadFailed && notRead}
              <h2 {...lay('t-label mb-[var(--s3)]', s.plate)}>Needs attention</h2>
              {needsAttention.length === 0 ? (
                <p {...lay('t-body mb-[var(--s4)]', s.word, true)}>Nothing needs review right now.</p>
              ) : (
                <ul {...lay('mb-[var(--s5)]', s.counter)}>{needsAttention.map(renderRow)}</ul>
              )}

              {others.length > 0 && (
                <>
                  <h2 {...lay('t-label mb-[var(--s3)]', s.plate)}>Everything else</h2>
                  <ul className={newLook ? s.tray : undefined}>{others.map(renderRow)}</ul>
                </>
              )}
            </>
          )}

          <div {...lay('mt-[var(--s5)] flex flex-wrap gap-[var(--s3)]', s.doors)}>
            {/* Who covers which athlete is set there (lane AS-10, OFF-17). */}
            <Link href="/admin/coach-coverage" className="btn btn--ghost">Coach Coverage</Link>
            <BackHome />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
