'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

import RoleSessionGate from '@/components/RoleSessionGate';
import { getRoleSessionSnapshot } from '@/components/roleSession';
import { useRoomLook } from '@/components/look/roomLook';
import { apiBase } from '@/lib/apiBase';
import { DEFAULT_ACTIVATION_TTL_HOURS } from '@/src/server/pilot/activationPolicy';
import { formatGymStamp } from '@/src/lib/gymTime';
import { STAFF_LIST_NAME_FLOOR } from '@/src/shared/staffListNames';

import { useCodeInSight } from '../codeInSight';
import s from '../KeyBoard.module.css';

interface OutstandingActivationCodeItem {
  account_id: string;
  athlete_id: string | null;
  organization_id: string;
  issued_by_account_id: string;
  /** Who issued it, by name; the screen prints this and never the account id. */
  issued_by_name?: string;
  created_at: string;
  expires_at: string;
  is_expired: boolean;
}

interface IssuedCodeState {
  account_id: string;
  activation_code: string;
  expires_at: string;
}

function ActivationCodesConsoleContent() {
  // The page's own drawing in the new look: the board of keys behind the front desk. One page, two drawings: the reads,
  // the actions and the words are the same lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('keyBoard') === 'new';
  const hang = (old: string, drawn: string, marks: object = {}) => (newLook ? { className: drawn, ...marks } : { className: old });
  const [codes, setCodes] = useState<OutstandingActivationCodeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);

  // Issue form state
  const [accountId, setAccountId] = useState('');
  const [ttlHours, setTtlHours] = useState<number>(DEFAULT_ACTIVATION_TTL_HOURS);
  const [issuing, setIssuing] = useState(false);
  const [issuedCode, setIssuedCode] = useState<IssuedCodeState | null>(null);
  const [issueError, setIssueError] = useState('');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [issuedRef, codeRef] = useCodeInSight(newLook, issuedCode, issuing);

  /**
   * Puts the one-time code on the clipboard.
   *
   * Failure is reported rather than swallowed. navigator.clipboard is undefined
   * outside a secure context and writeText rejects when the document is not
   * focused or permission is refused, and on this screen a silent failure is
   * the worst outcome available: the admin walks away believing they have a
   * code that is shown once, is never stored in plaintext, and cannot be
   * recovered. The failure label tells them to select it by hand instead.
   */
  async function copyIssuedCode(code: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(code);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  }

  const loadCodes = useCallback(async () => {
    setError('');
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/activation-codes`, {
        method: 'GET',
        credentials: 'include',
      });

      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        codes?: OutstandingActivationCodeItem[];
        error?: string;
      };

      if (!response.ok || !payload.ok || !Array.isArray(payload.codes)) {
        throw new Error(payload.error || 'Unable to load outstanding activation codes');
      }

      setCodes(payload.codes);
      setLoadFailed(false);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unable to load activation codes');
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadCodes();
  }, [loadCodes]);

  async function submitIssueCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIssueError('');
    setIssuedCode(null);

    const targetAccountId = accountId.trim();
    if (!targetAccountId) {
      setIssueError('Account ID is required.');
      return;
    }

    setIssuing(true);
    try {
      const response = await fetch(`${apiBase()}/api/pilot/admin/activation-codes`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          account_id: targetAccountId,
          ttl_hours: ttlHours,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        account_id?: string;
        activation_code?: string;
        expires_at?: string;
        error?: string;
      };

      if (!response.ok || !payload.ok || !payload.activation_code) {
        throw new Error(payload.error || 'Failed to issue activation code');
      }

      setIssuedCode({
        account_id: payload.account_id || targetAccountId,
        activation_code: payload.activation_code,
        expires_at: payload.expires_at || '',
      });
      // Without this the previous code's "✓ Copied" label sits above the new
      // one, telling the admin they hold a copy of a code they have never seen.
      setCopyState('idle');
      setAccountId('');
      setLoading(true);
      await loadCodes();
    } catch (submitErr) {
      setIssueError(submitErr instanceof Error ? submitErr.message : 'Failed to issue activation code');
    } finally {
      setIssuing(false);
    }
  }

  return (
    <main className="room room--office min-h-screen bg-[var(--hide-950)] px-[var(--s4)] py-[var(--s5)] text-[color:var(--bone-200)] sm:px-[var(--s5)]">
      <div {...hang('mx-auto w-full max-w-4xl space-y-[var(--s5)]', s.room)}>
        <header {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', s.top)}>
          <p className="t-eyebrow">Gym Admin Activation Control</p>
          <h1 className="t-command mt-[var(--s3)]" style={{ fontSize: 'var(--t-xl)' }}>
            Activation Codes
          </h1>
          <p className="t-body mt-[var(--s3)]">
            Issue one-time 12-character activation codes for pending athlete accounts. The code is shown exactly once and cannot be re-displayed later.
          </p>
          {/* Gym Office is the one place a code is issued (lane AS-10, OFF-08;
              Overwatch Q5 A); this page keeps working. */}
          <p className="t-body mt-[var(--s3)]">
            <Link href="/admin/people" className="underline">Gym Office</Link> issues codes too, with the roster in
            view: Add Athlete for a new sign-in, or Issue New Activation Code on the athlete&apos;s row.
          </p>
        </header>

        {error && (
          <div
            {...hang('rounded-[var(--r-md)] border border-[color:var(--brass-700)] bg-[var(--rust-900)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-sm)] text-[color:var(--restricted-ink)]', s.refused, { 'data-paper': true })}
            role="alert"
          >
            {error}
          </div>
        )}

        <div {...hang('grid gap-[var(--s5)] lg:grid-cols-[1.618fr_1fr]', `${s.sides} ${s.cutFirst}`)}>
          <section {...hang('frame', s.board)}>
            <span className="rivet rivet--tl" />
            <span className="rivet rivet--tr" />
            <span className="rivet rivet--bl" />
            <span className="rivet rivet--br" />
            <div {...hang('frame-in mat-leather p-[var(--s4)]', s.painted)}>
              <h2 {...hang('t-eyebrow', s.sign)}>Outstanding Activation Codes</h2>
              {loading ? (
                <p {...hang('t-body mt-[var(--s4)]', s.note, { 'data-paper': true })}>Loading activation codes...</p>
              ) : (
                <ul {...hang('mt-[var(--s3)] space-y-[var(--s2)]', s.hooks, { 'data-own': true })}>
                  {codes.map((item) => {
                    const statusLabel = item.is_expired ? 'Expired' : 'Pending Redemption';
                    return (
                      <li
                        key={item.account_id}
                        {...hang('mat-leather rounded-[var(--r-md)] border border-[color:var(--hide-700)] p-[var(--s3)]', `${s.tied} ${item.is_expired ? s.snapped : s.cut}`, { 'data-paper': true })}
                      >
                        <p {...hang('text-[length:var(--t-sm)] font-semibold text-[color:var(--bone-100)]', s.whose)}>
                          Account: {item.account_id}
                        </p>
                        {item.athlete_id && (
                          <p {...hang('t-data mt-[var(--s1)] text-[color:var(--bone-400)]', s.line)}>
                            Athlete Record: {item.athlete_id}
                          </p>
                        )}
                        <p {...hang('t-data mt-[var(--s1)] text-[color:var(--bone-400)]', s.line)}>
                          Issued by: {item.issued_by_name ?? STAFF_LIST_NAME_FLOOR}
                        </p>
                        <p {...hang('t-data mt-[var(--s1)] text-[color:var(--bone-400)]', s.line)}>
                          Expires: {formatGymStamp(item.expires_at)}
                        </p>
                        <p {...hang('mt-[var(--s2)]', s.how)}>
                          <span
                            className={`badge ${item.is_expired ? 'badge--restricted' : 'badge--cleared'}`}
                          >
                            <i>{item.is_expired ? '▲' : '✓'}</i>
                            {statusLabel}
                          </span>
                        </p>
                      </li>
                    );
                  })}
                  {codes.length === 0 && (
                    /* A failed read is not an empty list: say it could not be read. */
                    <li {...hang('t-body mt-[var(--s2)]', s.note, { 'data-paper': true })}>
                      {loadFailed
                        ? 'Outstanding activation codes could not be loaded, so this is not a list of what is still open.'
                        : 'No outstanding activation codes for this organization.'}
                    </li>
                  )}
                </ul>
              )}
            </div>
          </section>

          <section {...hang('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s4)]', s.bench, { 'data-paper': true })}>
            <h2 {...hang('t-eyebrow', s.head)}>Issue New Code</h2>
            <form {...hang('mt-[var(--s3)] space-y-[var(--s3)]', s.slip)} onSubmit={submitIssueCode}>
              <div className="field">
                <label htmlFor="issue-account-id" className="t-label">
                  Athlete Account ID
                </label>
                <input
                  id="issue-account-id"
                  type="text"
                  value={accountId}
                  onChange={(event) => setAccountId(event.target.value)}
                  className="input font-mono"
                  placeholder="e.g. ath-001"
                />
              </div>

              <div className="field">
                <label htmlFor="issue-ttl-hours" className="t-label">
                  Expiration (Hours)
                </label>
                <input
                  id="issue-ttl-hours"
                  type="number"
                  min={1}
                  max={2160}
                  value={ttlHours}
                  onChange={(event) => setTtlHours(Number.parseInt(event.target.value, 10) || DEFAULT_ACTIVATION_TTL_HOURS)}
                  className="input font-mono"
                />
              </div>

              {issueError && (
                <p
                  {...hang('rounded-[var(--r-md)] border border-[color:var(--brass-700)] bg-[var(--rust-900)] px-[var(--s3)] py-[var(--s2)] text-[length:var(--t-sm)] text-[color:var(--restricted-ink)]', s.refused)}
                  role="alert"
                >
                  {issueError}
                </p>
              )}

              {issuedCode && (
                /* role="status" and aria-live, matching the panel /admin/pin
                   grew in #682. This block appears in response to a submit that
                   moves no focus, so a screen-reader administrator was never
                   told the code had arrived -- on the one screen where missing
                   it is unrecoverable, because the code is shown once and the
                   plaintext is never stored. */
                <div
                  ref={issuedRef}
                  role="status"
                  aria-live="polite"
                  {...hang('rounded-[var(--r-md)] border border-[color:var(--cleared)] bg-[color-mix(in_srgb,var(--cleared)_16%,var(--hide-950))] p-[var(--s4)] space-y-[var(--s2)]', s.issued)}
                >
                  <p {...hang('text-[length:var(--t-sm)] font-semibold text-[color:var(--cleared-ink)]', s.done)}>
                    ✓ Code Issued Successfully
                  </p>
                  <p {...hang('t-data text-[color:var(--bone-300)]', s.line)}>Account: {issuedCode.account_id}</p>
                  <div {...hang('rounded-[var(--r-sm)] border border-[color:rgba(255,255,255,.2)] bg-[var(--hide-950)] p-[var(--s3)] text-center', s.fob, { 'data-own': true })}>
                    <p {...hang('t-label text-[color:var(--brass-500)]', s.etched)}>Activation Code</p>
                    <p ref={codeRef} {...hang('mt-[var(--s1)] font-mono text-[length:var(--t-lg)] font-bold tracking-widest text-[color:var(--bone-100)]', s.code)}>
                      {issuedCode.activation_code}
                    </p>
                  </div>
                  {/* The instruction below used to say "write down or print",
                      and this screen offered neither. Copy is the one of the
                      two that can be honoured here: window.print() would print
                      the whole console, roster table included, which is not a
                      slip anyone can hand an athlete. */}
                  <button
                    type="button"
                    onClick={() => void copyIssuedCode(issuedCode.activation_code)}
                    className="btn btn--ghost w-full"
                  >
                    {copyState === 'copied' ? '✓ Copied' : copyState === 'failed' ? 'Copy failed — select it by hand' : 'Copy code'}
                  </button>
                  <p {...hang('text-[length:var(--t-xs)] text-[color:var(--brass-400)] font-semibold', s.once)}>
                    ▲ Copy or write down this code now. It is shown ONCE and cannot be recovered later.
                  </p>
                </div>
              )}

              <button
                type="submit"
                disabled={issuing || !accountId.trim()}
                className="btn w-full disabled:cursor-not-allowed disabled:opacity-50"
              >
                {issuing ? 'Issuing...' : 'Issue Activation Code'}
              </button>
            </form>
          </section>
        </div>
      </div>
    </main>
  );
}

function WrongRoleNotice() {
  return (
    <main className="room room--office room--lit-center grid min-h-screen place-items-center bg-[var(--hide-950)] px-[var(--s5)] text-[color:var(--bone-200)]">
      <div className="mx-auto max-w-xl space-y-[var(--s5)] text-center">
        <p className="t-eyebrow">Different Console</p>
        <h1 className="t-command" style={{ fontSize: 'var(--t-xl)' }}>
          Activation codes are managed per gym
        </h1>
        <p className="t-body">
          This console issues activation codes for individual athletes, which belongs to that gym&apos;s administrator. As platform owner you create organizations and appoint their admins.
        </p>
        <Link href="/admin/platform" className="btn btn--ghost">
          Omega
        </Link>
      </div>
    </main>
  );
}

function ActivationCodesRoleSwitch({ children }: Readonly<{ children: React.ReactNode }>) {
  const session = getRoleSessionSnapshot();

  if (session?.role === 'platform_owner') {
    return <WrongRoleNotice />;
  }

  return <>{children}</>;
}

export default function ActivationCodesManagementPage() {
  return (
    <RoleSessionGate allowedRoles={['admin', 'platform_owner']}>
      <ActivationCodesRoleSwitch>
        <ActivationCodesConsoleContent />
      </ActivationCodesRoleSwitch>
    </RoleSessionGate>
  );
}
