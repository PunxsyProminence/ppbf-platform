'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';

import RoleSessionGate from '@/components/RoleSessionGate';
import { getRoleSessionSnapshot } from '@/components/roleSession';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';

import { useCodeInSight } from '../codeInSight';
import s from '../KeyBoard.module.css';

interface AthletePinItem {
  athlete_id: string;
  full_name: string;
  account_id: string | null;
  account_active: boolean | null;
  has_pin: boolean;
  account_updated_at: string | null;
}

/* THIS DESK STOPPED ISSUING PINS, AND THE PAGE HAD NOT NOTICED.
   ------------------------------------------------------------------------
   It used to POST {account_id, pin, mode} and tell the administrator to read
   the PIN out to the athlete. The shared-PIN retirement rewrote
   /api/pilot/admin/accounts/pin-reset to read ONLY account_id and answer with
   a one-time activation code; `pin` and `mode` are ignored.

   So every click here did this: the typed PIN was discarded, the athlete's
   account was DEACTIVATED and their sessions revoked (the route's reset path),
   an activation code was minted and returned -- and this page dropped it on
   the floor, because nothing in it read the response body. The athlete was
   locked out, the administrator was told "PIN activated. Tell the athlete this
   PIN", and the one credential that could have let them back in was gone.

   The page now does what the route does: it issues a code and shows it once. */
type IssuedCode = { code: string; expiresAt: string | null; athleteName: string };

/** How an athlete's key hangs, beside the words that say it: whole, taped over, not cut yet, or only the hook. */
const KEYS: Record<string, string> = { Active: s.cut, Inactive: s.taped, 'No PIN': s.uncut, 'No account': s.bare };

/** The board slides back to the athlete who is picked, unless they are in sight on it already. The page itself never moves. */
function toThePicked(list: HTMLUListElement | null) {
  const picked = list?.querySelector<HTMLElement>('[aria-pressed="true"]');
  if (!list || !picked) return;
  const top = picked.offsetTop - list.offsetTop;
  if (top < list.scrollTop || top + picked.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top - 12;
}

function PinManagementPageContent() {
  // The page's own drawing in the new look: the board of keys behind the front desk. One page, two drawings: the reads,
  // the actions and the words are the same lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('keyBoard') === 'new';
  const hang = (old: string, drawn: string, marks: object = {}) => (newLook ? { className: drawn, ...marks } : { className: old });
  const [items, setItems] = useState<AthletePinItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [selectedAthleteId, setSelectedAthleteId] = useState('');
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState('');
  const [createAccountId, setCreateAccountId] = useState('');
  const [createError, setCreateError] = useState('');
  const [createSuccess, setCreateSuccess] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [issuedRef, codeRef] = useCodeInSight(newLook, issued, saving);
  // The list is drawn again after every press at the bench, and the board can be slid away from the athlete who is picked:
  // it goes back to them each time, and whenever the bench is touched, because the first slip there does not name them.
  const board = useRef<HTMLUListElement | null>(null);
  const hungUp = useCallback((list: HTMLUListElement | null) => { board.current = list; toThePicked(list); }, []);
  const whoIsPicked = newLook ? () => toThePicked(board.current) : undefined;

  const selectedItem = useMemo(
    () => items.find((item) => item.athlete_id === selectedAthleteId) ?? null,
    [items, selectedAthleteId],
  );

  const loadDirectory = useCallback(async () => {
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/athlete-pin-directory`, {
        method: 'GET',
        credentials: 'include',
      });
      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        items?: AthletePinItem[];
        error?: string;
      };

      if (!response.ok || !payload.ok || !Array.isArray(payload.items)) {
        throw new Error(payload.error || 'Unable to load athlete list');
      }

      const nextItems = payload.items;
      setItems(nextItems);
      setLoadFailed(false);
      setSelectedAthleteId((previous) => previous || nextItems[0]?.athlete_id || '');
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load athlete list');
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadDirectory();
  }, [loadDirectory]);

  async function submitPinAction(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSuccess('');
    setIssued(null);

    if (!selectedItem?.account_id) {
      setError('This athlete does not have a linked account ID yet.');
      return;
    }

    setSaving(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/accounts/pin-reset`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        // account_id ONLY. The route ignores anything else, and sending a PIN
        // it will not store is how this page came to lie about what it did.
        body: JSON.stringify({ account_id: selectedItem.account_id }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        activation_code?: string;
        expires_at?: string | null;
      };

      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || 'Could not issue an activation code');
      }

      // The account has just been deactivated and its sessions revoked, and
      // this code is the only way back in. If it did not arrive, say so
      // loudly rather than reporting success -- an administrator who walks
      // away from this screen without the code has locked the athlete out.
      if (!payload.activation_code) {
        throw new Error(
          'The code did not come back. This athlete is now deactivated and cannot sign in. '
          + 'Issue another code from Activation Codes before they next come to the gym.',
        );
      }

      setIssued({
        code: payload.activation_code,
        expiresAt: payload.expires_at ?? null,
        athleteName: selectedItem.full_name,
      });
      setLoading(true);
      await loadDirectory();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Could not issue an activation code');
    } finally {
      setSaving(false);
    }
  }

  // The missing first step of the workflow this page always implied: an
  // athlete with no account row cannot have a PIN activated, and until now
  // creating that row had no UI at all (re-landed from PR #20).
  async function submitCreateAccount(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreateError('');
    setCreateSuccess('');

    const athleteId = selectedAthleteId.trim();
    const accountId = createAccountId.trim();

    if (!athleteId) {
      setCreateError('Select an athlete first.');
      return;
    }
    if (!accountId) {
      setCreateError('Account ID is required.');
      return;
    }
    if (selectedItem?.account_id) {
      setCreateError('This athlete already has a linked account. Use Issue Activation Code instead.');
      return;
    }

    setCreateBusy(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/athlete-accounts`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account_id: accountId,
          athlete_id: athleteId,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };

      if (!response.ok || !payload.ok) {
        throw new Error(payload.error || 'Unable to create athlete account');
      }

      setCreateAccountId('');
      setCreateSuccess('Athlete account created. Next step: Issue Activation Code.');
      setLoading(true);
      await loadDirectory();
    } catch (createAccountError) {
      setCreateError(createAccountError instanceof Error ? createAccountError.message : 'Unable to create athlete account');
    } finally {
      setCreateBusy(false);
    }
  }

  return (
    <main className="room room--office min-h-screen bg-[var(--hide-950)] px-[var(--s4)] py-[var(--s5)] text-[color:var(--bone-200)] sm:px-[var(--s5)]">
      <div {...hang('mx-auto w-full max-w-4xl space-y-[var(--s5)]', s.room)}>
        <header {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Gym Admin Credential Control</p>
          <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>Reset Athlete Sign-In</h1>
          <p className="t-body mt-[var(--s3)]">
            Select an athlete and issue a one-time code. They redeem it and choose a PIN only they
            know -- no administrator sets or sees an athlete&apos;s PIN.
          </p>
          {/* Gym Office is the one place a code is issued (lane AS-10, OFF-08;
              Overwatch Q5 A); this page keeps working. */}
          <p className="t-body mt-[var(--s3)]">
            <Link href="/admin/people" className="underline">Gym Office</Link> issues codes too, with the roster in
            view: Add Athlete for a new sign-in, or Issue New Activation Code on the athlete&apos;s row.
          </p>
        </header>

        <div {...hang('grid gap-[var(--s5)] lg:grid-cols-[1.618fr_1fr]', s.sides)}>
          <section {...hang('frame', s.board)}>
            <span className="rivet rivet--tl" />
            <span className="rivet rivet--tr" />
            <span className="rivet rivet--bl" />
            <span className="rivet rivet--br" />
            <div {...hang('frame-in mat-leather p-[var(--s4)]', s.painted)}>
            <h2 {...hang('t-eyebrow', s.sign)}>Athlete / User List</h2>
            {loading ? (
              <p {...hang('t-body mt-[var(--s4)]', s.note, { 'data-paper': true })}>Loading athletes...</p>
            ) : (
              <ul {...hang('mt-[var(--s3)] space-y-[var(--s2)]', `${s.hooks} ${s.within}`, { 'data-own': true })} ref={newLook ? hungUp : undefined}>
                {items.map((item) => {
                  const selected = selectedAthleteId === item.athlete_id;
                  const statusLabel = !item.account_id
                    ? 'No account'
                    : !item.account_active
                      ? 'Inactive'
                      : item.has_pin
                        ? 'Active'
                        : 'No PIN';
                  return (
                    <li key={item.athlete_id}>
                      <button
                        type="button"
                        onClick={() => setSelectedAthleteId(item.athlete_id)}
                        {...hang(`w-full rounded-[var(--r-md)] border px-[var(--s3)] py-[var(--s3)] text-left transition ${
                          selected
                            ? 'mat-leather--raised border-[color:var(--brass-400)] bg-[rgb(var(--brass-400-rgb)_/_.07)]'
                            : 'mat-leather border-[color:var(--hide-700)] hover:border-[color:var(--brass-700)]'
                        }`, `${s.plate} ${KEYS[statusLabel]}`, { 'aria-pressed': selected })}
                      >
                        <p {...hang('text-[length:var(--t-sm)] font-semibold text-[color:var(--bone-100)]', s.whose)}>{item.full_name}</p>
                        <p {...hang('t-data mt-[var(--s2)] text-[color:var(--bone-400)]', s.line)}>Athlete ID: {item.athlete_id}</p>
                        <p {...hang('t-data mt-[var(--s1)] text-[color:var(--bone-400)]', s.line)}>Account ID: {item.account_id ?? 'Unlinked'}</p>
                        <p {...hang('mt-[var(--s2)]', s.how)}>
                          {/* Credential states ride the badge ladder: a key
                              that works is cleared; a pending, missing or
                              switched-off key is restricted (an account state is
                              not a medical stop, OW25-48 A). */}
                          <span
                            className={`badge ${
                              statusLabel === 'Active' ? 'badge--cleared' : 'badge--restricted'
                            }`}
                          >
                            <i>{statusLabel === 'Active' ? '✓' : '▲'}</i>
                            {statusLabel}
                          </span>
                        </p>
                      </button>
                    </li>
                  );
                })}
                {/* A failed read is not an empty organization: say it could not be read. */}
                {items.length === 0 && (
                  <li {...hang('t-body', s.note, { 'data-paper': true })}>
                    {loadFailed
                      ? 'The athlete list could not be loaded, so this is not a list of who is in this organization.'
                      : 'No athletes found in this organization.'}
                  </li>
                )}
              </ul>
            )}
            </div>
          </section>

          <section {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]', s.bench, { 'data-paper': true })} onFocus={whoIsPicked} onPointerDown={whoIsPicked}>
            <h2 {...hang('t-eyebrow', s.head)}>PIN Action</h2>
            <form {...hang('mt-[var(--s3)] space-y-[var(--s3)] border-b border-[color:var(--hide-600)] pb-[var(--s4)]', `${s.slip} ${s.torn}`)} onSubmit={submitCreateAccount}>
              <h3 className="t-command" style={{ fontSize: 'var(--t-sm)' }}>Create Athlete Account</h3>
              <p className="t-muted">Creates a pending account for the selected athlete. Then press Issue Activation Code below.</p>
              <div className="field">
                <label htmlFor="create-account-id" className="t-label">
                  New Account ID
                </label>
                {/* F-102 (Jason: "B: Change the guidance (Recommended)"): the
                    sign-in ID outlives the athlete's record. Wording PROPOSED. */}
                <p className="t-muted mb-[var(--s2)]">
                  What the athlete types to sign in. Use their ring name or a number, not their real name.
                </p>
                <input
                  id="create-account-id"
                  type="text"
                  value={createAccountId}
                  onChange={(event) => setCreateAccountId(event.target.value)}
                  className="input font-mono"
                  placeholder="southpaw12"
                />
              </div>

              {createError && (
                <div role="alert" className="alert alert--warning alert--tight">
                  <span className="alert-icon" aria-hidden="true">▲</span>
                  <div className="alert-body">
                    <p className="alert-msg">{createError}</p>
                  </div>
                </div>
              )}
              {createSuccess && (
                <div className="alert alert--success alert--tight">
                  <span className="alert-icon" aria-hidden="true">✓</span>
                  <div className="alert-body">
                    <p className="alert-msg">{createSuccess}</p>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={createBusy || !selectedAthleteId || !!selectedItem?.account_id}
                className="btn btn--ghost w-full disabled:cursor-not-allowed disabled:opacity-50"
              >
                {createBusy ? 'Creating...' : 'Create Athlete Account'}
              </button>
            </form>

            <form {...hang('mt-[var(--s3)] space-y-[var(--s3)]', s.slip)} onSubmit={submitPinAction}>
              <p className="t-body">
                Issues a one-time activation code for{' '}
                <strong>{selectedItem?.full_name ?? 'the selected athlete'}</strong>. This
                deactivates the account and revokes every open session, so the athlete cannot
                sign in until they redeem the code and choose their own PIN.
              </p>
              <p className="t-body">
                You will never see their PIN. Nobody but the athlete ever knows it.
              </p>

              {error && (
                <div role="alert" className="alert alert--warning alert--tight">
                  <span className="alert-icon" aria-hidden="true">▲</span>
                  <div className="alert-body">
                    <p className="alert-msg">{error}</p>
                  </div>
                </div>
              )}
              {success && (
                <div className="alert alert--success alert--tight">
                  <span className="alert-icon" aria-hidden="true">✓</span>
                  <div className="alert-body">
                    <p className="alert-msg">{success}</p>
                  </div>
                </div>
              )}

              {/* THE CODE ITSELF. This block is the whole repair: the route has
                  been returning it all along and this page discarded it, so the
                  athlete was left deactivated with no way back.

                  role="status" and aria-live so a screen-reader administrator is
                  told it arrived -- it appears without any navigation, and an
                  announcement is the only way they learn it is on screen. */}
              {issued && (
                <div
                  ref={issuedRef}
                  role="status"
                  aria-live="polite"
                  {...hang('mat-leather--raised rounded-[var(--r-md)] border border-[color:var(--brass-400)] p-[var(--s4)]', s.issued)}
                >
                  <p {...hang('t-eyebrow', s.done)}>One-time code for {issued.athleteName}</p>
                  <p ref={codeRef} {...hang('t-data mt-[var(--s3)] select-all break-all text-[color:var(--bone-100)]', `${s.fob} ${s.code} select-all`, { 'data-own': true })} style={newLook ? undefined : { fontSize: 'var(--t-lg)' }}>
                    {issued.code}
                  </p>
                  <p {...hang('t-body mt-[var(--s3)]', s.once)}>
                    Write it down or hand it over now. It is shown once, it works once, and it
                    cannot be read back from anywhere.
                  </p>
                  {issued.expiresAt && (
                    <p {...hang('t-data mt-[var(--s2)] text-[color:var(--bone-400)]', s.line)}>
                      Expires {issued.expiresAt}
                    </p>
                  )}
                  <p {...hang('t-body mt-[var(--s3)]', s.after)}>
                    The athlete redeems it at <strong>/activate</strong> and chooses their own PIN.
                    Until they do, they cannot sign in.
                  </p>
                  <button
                    type="button"
                    onClick={() => setIssued(null)}
                    className="btn btn--ghost mt-[var(--s3)] w-full"
                  >
                    Done — I have written it down
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={saving || !selectedItem?.account_id}
                className="btn w-full disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? 'Issuing...' : 'Issue Activation Code'}
              </button>
            </form>
          </section>
        </div>
      </div>
    </main>
  );
}

/**
 * Shown to a platform owner who reaches this console. Every route behind it is
 * organization-scoped and refuses that role by design -- athlete credentials
 * belong to the gym's own administrator. Without this they would see a desk
 * whose every request failed, which is the pattern this codebase keeps having
 * to remove.
 */
function WrongRoleNotice() {
  return (
    <main className="room room--office room--lit-center grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
      <div className="mx-auto max-w-xl space-y-[var(--s5)] text-center">
        <p className="t-eyebrow">Different Desk</p>
        <h1 className="t-command" style={{ fontSize: 'var(--t-xl)' }}>Athlete PINs are managed per gym</h1>
        <p className="t-body">
          This desk issues and resets the credentials of individual athletes, which belongs to that
          gym&apos;s administrator. As platform owner you create organizations and appoint their admins.
        </p>
        <Link href="/admin/platform" className="btn btn--ghost">
          Omega
        </Link>
      </div>
    </main>
  );
}

// RoleSessionGate admits both admin flavours; this narrows to the one whose
// APIs will actually answer.
function PinConsoleRoleSwitch({ children }: Readonly<{ children: React.ReactNode }>) {
  const session = getRoleSessionSnapshot();

  if (session?.role === 'platform_owner') {
    return <WrongRoleNotice />;
  }

  return <>{children}</>;
}

export default function PinManagementPage() {
  return (
    <RoleSessionGate allowedRoles={['admin', 'platform_owner']}>
      <PinConsoleRoleSwitch>
      <PinManagementPageContent />
      </PinConsoleRoleSwitch>
    </RoleSessionGate>
  );
}
