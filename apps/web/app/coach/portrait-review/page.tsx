"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import RoleSessionGate from '@/components/RoleSessionGate';
import BackHome from '@/components/BackHome';
import { apiBase } from '@/lib/apiBase';
import { formatGymDateTimeShort } from '@/src/lib/gymTime';

/**
 * THE COACH'S PORTRAIT REVIEW (lane PRIV).
 *
 * OD-2026-12-03-015, Jason: "A: Build the coach screen (Recommended)", which replaces
 * the 2026-08-29 "portrait review stays admin-only" decision for the screen.
 * The rules are the server's, unchanged: every coach of the athlete's gym may
 * release or block an athlete's portrait after looking at it
 * (OD-2026-10-09-002, "A: view-first for kids"; OD-2026-10-12-016 status note
 * Q5). The organization admin keeps /admin/portrait-review.
 *
 * Three existing routes, no new one:
 *   - the list: profile/roster?scope=organization, whose rows carry
 *     portrait_pending_since for a coach (the photograph's photo_uploaded_at);
 *   - the look: admin/portrait-review/photo/[accountId], which admits a coach
 *     for their gym's athletes, serves only a pending portrait and records the
 *     look before it sends the bytes;
 *   - the decision: profile/photo/review, which refuses a release without that
 *     look at THIS photograph and binds the write to it.
 * The lock on Release below is a convenience; the server is the guarantee.
 */

interface WaitingPortrait {
  readonly account_id: string;
  readonly full_name: string;
  readonly pending_since: string;
}

type Decision = 'release' | 'block';

interface RosterRow {
  account_id?: string | null;
  full_name?: string;
  portrait_pending_since?: string;
}

const TAP = 'min-h-[var(--tap)] text-[length:var(--t-md)]';

// The look is keyed on the photograph, not the athlete: a member can replace a
// waiting photo while this list is open, and a look at the first must not
// unlock releasing the second.
function portraitKey(item: WaitingPortrait): string {
  return `${item.account_id}::${item.pending_since}`;
}

// The review-only route, never profile/photo/[accountId] (that one serves only
// released portraits). `v` names the photograph so a replacement is a new
// request, not a cached copy of the old one; the route ignores it.
function reviewPortraitUrl(item: WaitingPortrait): string {
  return `${apiBase()}/api/pilot/admin/portrait-review/photo/${encodeURIComponent(item.account_id)}?v=${encodeURIComponent(item.pending_since)}`;
}

export default function CoachPortraitReviewPage() {
  const [items, setItems] = useState<WaitingPortrait[] | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [busy, setBusy] = useState<Set<string>>(new Set());
  // One face on screen at a time, and none until the coach asks. Keyed on the
  // photograph: a replacement arriving on a reload stays hidden until asked
  // for, because opening it records a look.
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [inspected, setInspected] = useState<Set<string>>(new Set());
  const [unavailable, setUnavailable] = useState<Set<string>>(new Set());
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    // Only the newest read lands: two decisions each reload, and an older
    // answer arriving last must not bring back a row already decided.
    const seq = ++loadSeq.current;
    try {
      const response = await fetch(`${apiBase()}/api/pilot/profile/roster?scope=organization`, { credentials: 'include' });
      const payload = (await response.json().catch(() => ({}))) as { items?: RosterRow[]; error?: string };
      if (seq !== loadSeq.current) return;
      if (!response.ok || !Array.isArray(payload.items)) {
        throw new Error(payload.error || 'Unable to load the portraits waiting for review.');
      }
      setItems(payload.items.flatMap((row) => (
        row.account_id && row.portrait_pending_since
          ? [{ account_id: row.account_id, full_name: row.full_name ?? '', pending_since: row.portrait_pending_since }]
          : []
      )));
      setErrorMessage('');
    } catch (error) {
      if (seq !== loadSeq.current) return;
      setItems([]);
      setErrorMessage(error instanceof Error ? error.message : 'Unable to load the portraits waiting for review.');
    }
  }, []);

  useEffect(() => {
    void (async () => {
      await load();
    })();
  }, [load]);

  async function decide(item: WaitingPortrait, decision: Decision) {
    // A second lock behind the disabled button, so no future control can send
    // a release for an unseen photograph. Block is never slowed.
    if (decision === 'release' && !inspected.has(portraitKey(item))) return;
    const accountId = item.account_id;
    setBusy((prev) => new Set(prev).add(accountId));
    try {
      const response = await fetch(`${apiBase()}/api/pilot/profile/photo/review`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account_id: accountId, decision }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error || 'Unable to record the decision.');
      }
      setActionMessage(decision === 'release' ? 'Portrait released.' : 'Portrait blocked.');
    } catch (error) {
      // A refused decision leaves the face up while it is still the same
      // photograph: the coach is still working on it.
      setActionMessage(error instanceof Error ? error.message : 'Unable to record the decision.');
    } finally {
      setBusy((prev) => {
        const next = new Set(prev);
        next.delete(accountId);
        return next;
      });
      // Read again either way: a decided portrait leaves the list, and a
      // replaced one comes back as a new photograph that needs a new look.
      await load();
    }
  }

  return (
    <RoleSessionGate allowedRoles={['coach']}>
      <main className="room room--office min-h-screen bg-[var(--hide-950)] text-[color:var(--bone-200)]">
        <div className="mx-auto w-full max-w-6xl px-[var(--s5)] py-[var(--s6)] lg:px-[var(--s6)]">
          <header className="mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]">
            <p className="t-eyebrow">Safety</p>
            <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Portrait Review</h1>
            <p className="t-body mt-[var(--s3)] max-w-4xl text-[length:var(--t-md)]">
              Photos your gym&rsquo;s athletes upload wait here until a coach or the gym admin decides. Show a portrait
              and look at it, then release or block it. Blocking deletes the photo.
            </p>
            {errorMessage ? (
              <p role="alert" className="alert alert--warning mt-[var(--s3)]">
                <span className="alert-icon">▲</span>
                <span className="alert-msg">{errorMessage}</span>
              </p>
            ) : null}
            {actionMessage ? (
              <p role="status" className="t-body mt-[var(--s3)] text-[length:var(--t-md)] font-semibold text-[color:var(--brass-300)]">{actionMessage}</p>
            ) : null}
          </header>

          {items === null ? (
            <div className="empty mt-[var(--s5)]">
              <div className="empty-glyph" aria-hidden="true">◌</div>
              <div className="empty-title">Loading…</div>
            </div>
          ) : errorMessage ? (
            <div className="empty mt-[var(--s5)]">
              <div className="empty-glyph" aria-hidden="true">✕</div>
              <div className="empty-title">The list could not be loaded</div>
              <div className="empty-msg">The list above is unavailable, not empty. Reload to retry.</div>
            </div>
          ) : items.length === 0 ? (
            <div className="empty mt-[var(--s5)]">
              <div className="empty-glyph" aria-hidden="true">◌</div>
              <div className="empty-title">Nothing waiting</div>
              <div className="empty-msg">No portraits are waiting for review right now.</div>
            </div>
          ) : (
            <section className="mat-paper mt-[var(--s5)] overflow-x-auto rounded-[var(--r-lg)] p-[var(--s5)]">
              <table className="ledger text-[length:var(--t-md)]">
                <caption className="text-left">Portraits waiting for review</caption>
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Uploaded</th>
                    <th scope="col">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => {
                    const key = portraitKey(item);
                    const isShown = shownKey === key;
                    const isInspected = inspected.has(key);
                    const isBusy = busy.has(item.account_id);
                    return (
                      <Fragment key={item.account_id}>
                        <tr>
                          <td>{item.full_name}</td>
                          <td>{formatGymDateTimeShort(item.pending_since) ?? item.pending_since}</td>
                          <td>
                            <div className="flex flex-col gap-[var(--s2)]">
                              <button
                                type="button"
                                onClick={() => setShownKey(isShown ? null : key)}
                                className={`btn--lever ${TAP}`}
                              >
                                {isShown ? 'Hide portrait' : 'Show portrait'}
                              </button>
                              {isInspected ? null : (
                                <>
                                  <span className="stamp stamp--sm stamp--flat">Not viewed</span>
                                  <p className="t-body max-w-[34ch] text-[length:var(--t-md)]">
                                    Look at this portrait before releasing it. Blocking does not require it.
                                  </p>
                                </>
                              )}
                              <button
                                type="button"
                                disabled={isBusy || !isInspected}
                                onClick={() => void decide(item, 'release')}
                                className={`btn--lever ${TAP} disabled:opacity-50`}
                              >
                                Release
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void decide(item, 'block')}
                                className={`btn--lever ${TAP} disabled:opacity-50`}
                              >
                                Block
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isShown ? (
                          <tr>
                            <td colSpan={3}>
                              <div className="rounded-[var(--r-md)] border border-[color:rgb(var(--brass-800-rgb)_/_.28)] p-[var(--s4)]">
                                <p className="t-label">Portrait under review — {item.full_name}</p>
                                {/* A bare <img>, never next/image: the optimizer would keep a
                                    server-side copy of an undecided athlete's face. */}
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={reviewPortraitUrl(item)}
                                  alt={`Portrait submitted for ${item.full_name}, awaiting review`}
                                  decoding="async"
                                  className="mt-[var(--s3)] block max-h-[420px] w-auto rounded-[var(--r-sm)] border border-[color:var(--hide-700)]"
                                  // A look is the bytes painted, not the click: a failed
                                  // request or an undecodable file is not a look.
                                  onLoad={() => {
                                    setInspected((prev) => new Set(prev).add(key));
                                    setUnavailable((prev) => {
                                      const next = new Set(prev);
                                      next.delete(key);
                                      return next;
                                    });
                                  }}
                                  // A photo that no longer loads locks Release again, even after
                                  // an earlier look: the page says it cannot be released.
                                  onError={() => {
                                    setUnavailable((prev) => new Set(prev).add(key));
                                    setInspected((prev) => {
                                      const next = new Set(prev);
                                      next.delete(key);
                                      return next;
                                    });
                                  }}
                                />
                                {unavailable.has(key) ? (
                                  <div className="mt-[var(--s3)] flex flex-col gap-[var(--s2)]">
                                    <span className="stamp stamp--sm stamp--flat">Portrait unavailable</span>
                                    <p className="t-body max-w-[60ch] text-[length:var(--t-md)]">
                                      This photo could not be loaded, so it cannot be released. Someone may already
                                      have decided it. Reload; if it is still here, block it rather than release a
                                      photo nobody has seen.
                                    </p>
                                  </div>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </section>
          )}

          <div className="mt-[var(--s6)] flex flex-wrap gap-[var(--s3)]">
            <BackHome className={`btn btn--ghost ${TAP}`} />
          </div>
        </div>
      </main>
    </RoleSessionGate>
  );
}
