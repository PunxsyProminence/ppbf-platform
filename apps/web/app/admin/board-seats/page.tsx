'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';

import RoleSessionGate from '@/components/RoleSessionGate';
import { useRoomLook } from '@/components/look/roomLook';
import { isOrganizationAdminSessionRole, usePilotSession } from '@/components/usePilotSession';
import { apiBase } from '@/lib/apiBase';
// The same eight slugs the /board/[seat] pages route on and the
// pilot_board_seats_seat_check constraint admits. Reading them from the config
// rather than restating them keeps a seat this console can assign and a seat
// the database accepts from drifting apart.
import { boardSeatConfigs, type BoardSeatSlug } from '@/app/board/boardWorkspaceConfig';
import BackHome from '@/components/BackHome';
import { staffListLabels } from '@/src/shared/staffListNames';

import s from './BoardChairs.module.css';

/**
 * The roster read carries the appointment and nothing else about the person --
 * no email, no auth provider, no athlete identifier. A governance roster is not
 * a directory of personal data, so an account id is the identity here.
 */
interface SeatHolder {
  seat: string;
  account_id: string;
  is_primary: boolean;
  assigned_at: string | null;
}

interface DirectoryMember {
  account_id: string;
  login_email: string | null;
  staff_display_name: string | null;
  membership_active: boolean;
  role: string;
}

/** How a new holder joins a seat: outright, or alongside whoever holds it. */
type AssignmentKind = 'primary' | 'additional';

const SEATS_ENDPOINT = '/api/pilot/board/seats';
const PRESIDENT_SEAT = 'president';

const ASSIGNMENT_KINDS: Array<{ value: AssignmentKind; label: string; blurb: string }> = [
  {
    value: 'primary',
    label: 'Holds the seat',
    blurb: 'The officer of record. A seat has exactly one, and the database refuses a second.',
  },
  {
    value: 'additional',
    label: 'Additional holder',
    blurb: 'A co-chair, a successor shadowing an outgoing officer, or someone covering an absence. A seat may carry any number.',
  },
];

function normalizeHolders(raw: unknown): SeatHolder[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const record = entry as Record<string, unknown>;
    if (typeof record.seat !== 'string' || typeof record.account_id !== 'string') return [];
    return [{
      seat: record.seat,
      account_id: record.account_id,
      is_primary: record.is_primary === true,
      assigned_at: typeof record.assigned_at === 'string' ? record.assigned_at : null,
    }];
  });
}

function normalizeMembers(raw: unknown): DirectoryMember[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const record = entry as Record<string, unknown>;
    if (typeof record.account_id !== 'string') return [];
    return [{
      account_id: record.account_id,
      login_email: typeof record.login_email === 'string' ? record.login_email : null,
      staff_display_name: typeof record.staff_display_name === 'string' ? record.staff_display_name : null,
      membership_active: record.membership_active !== false,
      role: typeof record.role === 'string' ? record.role : '',
    }];
  });
}

async function readError(response: Response, fallback: string): Promise<string> {
  const payload = (await response.json().catch(() => ({}))) as { error?: string };
  return payload.error || fallback;
}

function seatLabelFor(slug: string): string {
  return boardSeatConfigs.find((config) => config.slug === slug)?.seatLabel ?? slug;
}

function BoardSeatsConsole() {
  // One page, two drawings. In the new look the eight seats are eight chairs along the board room's wall, a brass plate
  // on each back; a seat nobody holds stands under its dust sheet. The reads, the writes and the words are the same
  // lines below, and only what they are drawn on is chosen here.
  const newLook = useRoomLook('boardSeats') === 'new';
  const draw = (old: string, oak: string, paper = false) =>
    newLook ? { className: oak, ...(paper ? { 'data-paper': true } : {}) } : { className: old };
  const session = usePilotSession();
  const [holders, setHolders] = useState<SeatHolder[]>([]);
  const [members, setMembers] = useState<DirectoryMember[]>([]);
  const [directoryAvailable, setDirectoryAvailable] = useState(false);
  const [organizationId, setOrganizationId] = useState('');
  const [loading, setLoading] = useState(true);
  const [rosterAvailable, setRosterAvailable] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const [draftSeat, setDraftSeat] = useState<BoardSeatSlug>(boardSeatConfigs[0].slug);
  const [draftAccountId, setDraftAccountId] = useState('');
  const [draftKind, setDraftKind] = useState<AssignmentKind>('primary');

  // What a press came to is said at the top of the page, and the chairs run a long way down a phone: the new look
  // brings that word into sight, each time.
  const [said, setSaid] = useState(0);
  const errorRef = useRef<HTMLDivElement | null>(null);
  const noticeRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (newLook && said > 0) (errorRef.current ?? noticeRef.current)?.scrollIntoView?.({ block: 'center' });
  }, [newLook, said]);

  const load = useCallback(async () => {
    setError('');
    try {
      const response = await fetch(`${apiBase()}${SEATS_ENDPOINT}`, {
        method: 'GET',
        credentials: 'include',
      });
      const payload = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        holders?: unknown;
        organization_id?: string;
        error?: string;
      };

      if (!response.ok || payload.ok === false) {
        throw new Error(payload.error || 'Unable to load the board roster');
      }

      setHolders(normalizeHolders(payload.holders));
      setOrganizationId(payload.organization_id || '');
      setRosterAvailable(true);

      // The roster names accounts, not people. The organization directory is
      // what turns an account id back into someone an admin recognises, and it
      // is readable only by an admin -- so the President gets a typed account
      // id instead, and can still seat anyone.
      // Its own catch: a directory that never answers must not mark the roster,
      // which did answer, as unread.
      try {
        const directoryResponse = await fetch(`${apiBase()}/api/pilot/admin/staff`, {
          method: 'GET',
          credentials: 'include',
        });
        const directoryPayload = (await directoryResponse.json().catch(() => ({}))) as {
          ok?: boolean;
          members?: unknown;
        };
        if (directoryResponse.ok && directoryPayload.ok !== false) {
          setMembers(normalizeMembers(directoryPayload.members));
          setDirectoryAvailable(true);
        } else {
          setDirectoryAvailable(false);
        }
      } catch {
        setDirectoryAvailable(false);
      }
    } catch (loadError) {
      setRosterAvailable(false);
      setError(loadError instanceof Error ? loadError.message : 'Unable to load the board roster');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // A member is named, never addressed: the name the gym typed, else the one
  // the login gives, and two who read the same are numbered "(1 of 2)"
  // (OD-2026-10-06-025, "Show coach name, hide ID"). A holder the directory
  // does not list, or no directory at all (the President's view), is still the
  // sign-in ID the roster carries.
  const memberLabels = useMemo(() => staffListLabels(members), [members]);

  const nameFor = useCallback(
    (accountId: string) => memberLabels.get(accountId) ?? accountId,
    [memberLabels],
  );

  const seatRoster = useMemo(
    () => boardSeatConfigs.map((config) => {
      const seated = holders.filter((holder) => holder.seat === config.slug);
      return {
        config,
        primary: seated.find((holder) => holder.is_primary) ?? null,
        additional: seated.filter((holder) => !holder.is_primary),
      };
    }),
    [holders],
  );

  // The same rule the server enforces in assertCanManageBoardSeats: the
  // organization's administrators, and whoever holds the President seat
  // outright. Computing it here decides what is worth showing; it is never what
  // stops a write, which the server refuses on its own reading of the seat.
  const presidentAccountId = holders.find(
    (holder) => holder.seat === PRESIDENT_SEAT && holder.is_primary,
  )?.account_id ?? null;
  const canManage = isOrganizationAdminSessionRole(session.role)
    || (session.role === 'board'
      && Boolean(session.accountId)
      && presidentAccountId === session.accountId);

  // Board accounts first: they are who a seat is given to, and the server
  // refuses an account that is not an active board member of this gym.
  const memberOptions = useMemo(() => {
    const boardMembers = members.filter((member) => member.role === 'board');
    const others = members.filter((member) => member.role !== 'board');
    return [...boardMembers, ...others];
  }, [members]);

  const filledSeatCount = seatRoster.filter((row) => row.primary).length;
  const draftSeatRow = seatRoster.find((row) => row.config.slug === draftSeat);
  const currentPrimary = draftSeatRow?.primary ?? null;
  const trimmedAccountId = draftAccountId.trim();
  const alreadyOnSeat = draftSeatRow
    ? [...(draftSeatRow.primary ? [draftSeatRow.primary] : []), ...draftSeatRow.additional]
      .some((holder) => holder.account_id === trimmedAccountId)
    : false;

  // The occupied-seat case, named before the request is sent. The database
  // refuses a second primary outright, and a bare rejection would not tell the
  // admin the one thing they need: who is in the seat right now.
  const primaryConflict = Boolean(
    draftKind === 'primary'
    && currentPrimary
    && trimmedAccountId
    && currentPrimary.account_id !== trimmedAccountId,
  );

  const canSubmit = Boolean(trimmedAccountId) && !alreadyOnSeat && !primaryConflict && canManage;

  async function request(
    method: 'POST' | 'PATCH' | 'DELETE',
    body: { seat: string; account_id: string; is_primary?: boolean },
    failureMessage: string,
  ) {
    const url = method === 'DELETE'
      ? `${apiBase()}${SEATS_ENDPOINT}?seat=${encodeURIComponent(body.seat)}&account_id=${encodeURIComponent(body.account_id)}`
      : `${apiBase()}${SEATS_ENDPOINT}`;

    const response = await fetch(url, {
      method,
      credentials: 'include',
      ...(method === 'DELETE'
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });

    if (!response.ok) {
      throw new Error(await readError(response, failureMessage));
    }

    const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (payload.ok === false) {
      throw new Error(payload.error || failureMessage);
    }
  }

  async function run(work: () => Promise<string>, failureMessage: string): Promise<boolean> {
    setBusy(true);
    setError('');
    setNotice('');

    try {
      const message = await work();
      await load();
      setNotice(message);
      setSaid((count) => count + 1);
      return true;
    } catch (workError) {
      // The roster may have moved under this action -- a 409 means someone else
      // took the seat -- so re-read before reporting, or the message names a
      // holder who is no longer there.
      await load();
      setError(workError instanceof Error ? workError.message : failureMessage);
      setSaid((count) => count + 1);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function assign(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }

    const isPrimary = draftKind === 'primary';
    const saved = await run(async () => {
      await request(
        'POST',
        { seat: draftSeat, account_id: trimmedAccountId, is_primary: isPrimary },
        'Could not record that seat assignment',
      );
      return isPrimary
        ? `${nameFor(trimmedAccountId)} now holds ${seatLabelFor(draftSeat)}.`
        : `${nameFor(trimmedAccountId)} was added to ${seatLabelFor(draftSeat)} as an additional holder.`;
    }, 'Could not record that seat assignment');

    if (saved) {
      setDraftAccountId('');
    }
  }

  /**
   * The handover. Promotion changes who holds a seat outright and does not seat
   * someone new, so an incoming holder from outside the seat joins it first --
   * and if the promotion then fails, they are visibly an additional holder
   * rather than having vanished.
   */
  async function handOver(seat: string, accountId: string, alreadySeated: boolean) {
    const saved = await run(async () => {
      if (!alreadySeated) {
        await request(
          'POST',
          { seat, account_id: accountId, is_primary: false },
          'Could not add that member to the seat',
        );
      }
      await request(
        'PATCH',
        { seat, account_id: accountId },
        'Could not hand that seat over',
      );
      return `${nameFor(accountId)} now holds ${seatLabelFor(seat)}.`;
    }, 'Could not hand that seat over');

    if (saved) {
      setDraftAccountId('');
    }
  }

  async function remove(seat: string, accountId: string) {
    await run(async () => {
      await request(
        'DELETE',
        { seat, account_id: accountId },
        'Could not remove that seat assignment',
      );
      return `${nameFor(accountId)} was removed from ${seatLabelFor(seat)}.`;
    }, 'Could not remove that seat assignment');
  }

  return (
    <main className="room room--board min-h-screen bg-[var(--hide-950)] px-[var(--s4)] py-[var(--s6)] text-[color:var(--bone-200)] sm:px-[var(--s5)]">
      <div {...draw('mx-auto w-full max-w-5xl space-y-[var(--s5)]', s.room)}>
        <header {...draw('mat-leather rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.22)] p-[var(--s5)]', s.top)}>
          <div className="flex flex-wrap items-start justify-between gap-[var(--s4)]">
            <div>
              <p className="t-eyebrow">Governance</p>
              <h1 className="t-command mt-[var(--s3)]" style={newLook ? undefined : { fontSize: 'var(--t-xl)' }}>Board Seats</h1>
              <p className="t-body mt-[var(--s3)] max-w-2xl">
                Who holds each of the eight governing seats.{' '}
                {rosterAvailable ? `${filledSeatCount} of ${boardSeatConfigs.length} filled.` : ''}
                {organizationId && (
                  <>
                    {' '}Gym: <span className="t-data text-[color:var(--bone-100)]">{organizationId}</span>
                  </>
                )}
              </p>
            </div>
            <BackHome />
          </div>
        </header>

        {error && (
          <div ref={errorRef} role="alert" className="alert alert--warning">
            <span className="alert-icon" aria-hidden="true">▲</span>
            <div className="alert-body">
              <p className="alert-msg">{error}</p>
            </div>
          </div>
        )}
        {notice && (
          <div ref={noticeRef} className="alert alert--success">
            <span className="alert-icon" aria-hidden="true">✓</span>
            <div className="alert-body">
              <p className="alert-msg">{notice}</p>
            </div>
          </div>
        )}

        {rosterAvailable && !canManage && (
          <p {...draw('mat-leather--raised rounded-[var(--r-md)] px-[var(--s4)] py-[var(--s3)] text-[length:var(--t-sm)] leading-6 text-[color:var(--bone-300)]', s.framed, true)}>
            You can see the roster but not change it. Seats are assigned by a gym admin, or by the board member holding
            the President seat.
          </p>
        )}

        <section {...draw('frame', s.wall)}>
          {newLook ? null : (
            <>
              <span className="rivet rivet--tl" />
              <span className="rivet rivet--tr" />
              <span className="rivet rivet--bl" />
              <span className="rivet rivet--br" />
            </>
          )}
          <div className={newLook ? undefined : 'frame-in mat-leather'}>
          {loading ? (
            <p {...draw('t-body p-[var(--s5)]', s.word, true)}>Loading the board roster...</p>
          ) : !rosterAvailable ? (
            /* A failed read is not eight empty seats: say it could not be read. */
            <p {...draw('t-body p-[var(--s5)]', s.word, true)}>
              The board roster could not be loaded, so who holds each seat is not known here.
            </p>
          ) : (
            <ul {...draw('divide-y divide-[color:var(--hide-700)]', s.chairs)}>
              {seatRoster.map(({ config, primary, additional }) => {
                const takeOff = primary && canManage && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void remove(config.slug, primary.account_id)}
                    {...draw('btn btn--ghost shrink-0 disabled:opacity-50', 'btn btn--ghost')}
                  >
                    Remove
                  </button>
                );
                return (
                <li key={config.slug} {...draw('px-[var(--s4)] py-[var(--s4)]', `${s.chair} ${primary ? '' : s.sheeted}`)}>
                  <div {...draw('flex flex-wrap items-start justify-between gap-[var(--s3)]', s.back)}>
                    <div {...draw('min-w-0 flex-1', s.who)}>
                      <p {...draw('t-command', s.brass, true)} style={newLook ? undefined : { fontSize: 'var(--t-sm)' }}>{config.seatLabel}</p>
                      {primary ? (
                        <p {...draw('mt-[var(--s2)] flex flex-wrap items-center gap-[var(--s2)]', s.card, true)}>
                          <span {...draw('t-data text-[color:var(--bone-100)]', s.name)}>{nameFor(primary.account_id)}</span>
                          <span className="badge badge--cleared"><i>✓</i>Holds the seat</span>
                          {/* On the holder's own card: whoever holds it with them has a card, and a Remove, right below. */}
                          {newLook && takeOff}
                        </p>
                      ) : (
                        <p {...draw('mt-[var(--s2)]', s.pinned)}>
                          <span className="badge badge--filed"><i>◌</i>Unfilled</span>
                        </p>
                      )}
                    </div>

                    {!newLook && takeOff}
                  </div>

                  {additional.length > 0 && (
                    <ul {...draw('mt-[var(--s3)] space-y-[var(--s2)] border-l-2 border-[color:var(--hide-600)] pl-[var(--s3)]', s.beside)}>
                      {additional.map((holder) => (
                        <li key={holder.account_id} {...draw('flex flex-wrap items-center justify-between gap-[var(--s2)]', s.other, true)}>
                          <p {...draw('text-[length:var(--t-sm)] text-[color:var(--bone-300)]', s.named)}>
                            <span {...draw('t-data', s.name)}>{nameFor(holder.account_id)}</span>
                            <span {...draw('t-label ml-[var(--s2)]', s.how)}>Additional holder</span>
                          </p>
                          {canManage && (
                            <div {...draw('flex flex-wrap gap-[var(--s2)]', s.presses)}>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handOver(config.slug, holder.account_id, true)}
                                className="btn btn--ghost disabled:opacity-50"
                              >
                                {primary ? 'Hand Seat Over' : 'Give The Seat'}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void remove(config.slug, holder.account_id)}
                                className="btn btn--ghost disabled:opacity-50"
                              >
                                Remove
                              </button>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
                );
              })}
            </ul>
          )}
          </div>
        </section>

        {/* Its seat picker would list every seat as unfilled on a failed read. */}
        {canManage && rosterAvailable && (
          <form onSubmit={assign} {...draw('mat-leather space-y-[var(--s5)] rounded-[var(--r-lg)] border border-[color:rgb(var(--brass-400-rgb)_/_.14)] p-[var(--s5)]', s.blotter, true)}>
            <div>
              <h2 className="t-command" style={newLook ? undefined : { fontSize: 'var(--t-lg)' }}>Assign a seat</h2>
              <p className="t-body mt-[var(--s3)]">
                A seat has one officer of record and any number of additional holders. Seats carry governance
                responsibility only — nothing here changes what a board member can see, which stays gym-wide figures.
              </p>
            </div>

            <div className="field">
              <label htmlFor="seat" className="t-label">Seat</label>
              <select
                id="seat"
                value={draftSeat}
                onChange={(event) => setDraftSeat(event.target.value as BoardSeatSlug)}
                className="select"
              >
                {seatRoster.map(({ config, primary }) => (
                  <option key={config.slug} value={config.slug}>
                    {config.seatLabel}{primary ? ` — held by ${nameFor(primary.account_id)}` : ' — unfilled'}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="member" className="t-label">Member</label>
              {directoryAvailable ? (
                <select
                  id="member"
                  required
                  value={draftAccountId}
                  onChange={(event) => setDraftAccountId(event.target.value)}
                  className="select"
                >
                  <option value="">Choose a member...</option>
                  {memberOptions.map((member) => (
                    <option key={member.account_id} value={member.account_id}>
                      {memberLabels.get(member.account_id) ?? member.account_id}
                      {member.role && member.role !== 'board' ? ` (${member.role})` : ''}
                    </option>
                  ))}
                </select>
              ) : (
                <>
                  <p className="t-muted mb-[var(--s2)]">
                    Type the sign-in ID of the board member taking the seat.
                  </p>
                  <input
                    id="member"
                    type="text"
                    required
                    value={draftAccountId}
                    onChange={(event) => setDraftAccountId(event.target.value.trim())}
                    placeholder="dana"
                    className="input font-mono"
                  />
                </>
              )}
              <p className="t-muted mt-[var(--s2)]">
                Only an active board member of this gym can be seated. Someone new to the board needs a board account
                first; the PPBF platform desk creates it.
              </p>
              {alreadyOnSeat && (
                <p {...draw('mat-leather--raised mt-[var(--s2)] rounded-[var(--r-md)] px-[var(--s3)] py-[var(--s2)] text-[length:var(--t-xs)] font-semibold text-[color:var(--bone-200)]', s.already)}>
                  {nameFor(trimmedAccountId)} is already on {seatLabelFor(draftSeat)}. Use the buttons on that seat to
                  change how they hold it.
                </p>
              )}
            </div>

            <fieldset>
              <legend className="t-label">How do they hold it?</legend>
              <div {...draw('mt-[var(--s2)] space-y-[var(--s2)]', s.ways)}>
                {ASSIGNMENT_KINDS.map((option) => (
                  <label
                    key={option.value}
                    {...draw(`flex cursor-pointer items-start gap-[var(--s3)] rounded-[var(--r-md)] border p-[var(--s3)] transition ${
                        draftKind === option.value
                          ? 'mat-leather--raised border-[color:var(--brass-400)] bg-[rgb(var(--brass-400-rgb)_/_.07)]'
                          : 'mat-leather border-[color:var(--hide-700)] hover:border-[color:var(--brass-700)]'
                      }`, `${s.way} ${draftKind === option.value ? s.picked : ''}`)}
                  >
                    <input
                      type="radio"
                      name="assignment-kind"
                      value={option.value}
                      checked={draftKind === option.value}
                      onChange={() => setDraftKind(option.value)}
                      className={newLook ? undefined : 'mt-1 accent-[var(--brass-500)]'}
                    />
                    <span>
                      <span {...draw('block text-[length:var(--t-sm)] font-semibold text-[color:var(--bone-100)]', s.wayName)}>{option.label}</span>
                      <span {...draw('t-muted mt-[var(--s1)] block', s.wayWords)}>{option.blurb}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            {primaryConflict && currentPrimary && (
              <div role="alert" {...draw('space-y-[var(--s3)] rounded-[var(--r-md)] border border-[color:var(--brass-700)] bg-[var(--rust-900)] p-[var(--s4)]', s.clash)}>
                <p {...draw('text-[length:var(--t-sm)] font-semibold text-[color:var(--restricted-ink)]', s.clashSays)}>
                  ▲ {seatLabelFor(draftSeat)} is held by {nameFor(currentPrimary.account_id)}. A seat has one officer of
                  record, so this cannot be a second — choose which one you meant.
                </p>
                <div className="flex flex-wrap gap-[var(--s2)]">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handOver(draftSeat, trimmedAccountId, false)}
                    className="btn disabled:opacity-50"
                  >
                    Hand The Seat Over
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setDraftKind('additional')}
                    className="btn btn--ghost disabled:opacity-50"
                  >
                    Add As Additional Holder
                  </button>
                </div>
                <p {...draw('text-[length:var(--t-xs)] leading-5 text-[color:var(--bone-300)]', s.clashNote)}>
                  Handing the seat over steps {nameFor(currentPrimary.account_id)} back to an additional holder in the
                  same action, so the seat is never held by two people at once.
                </p>
              </div>
            )}

            <button
              type="submit"
              disabled={busy || !canSubmit}
              className="btn w-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? 'Saving…' : 'Assign Seat'}
            </button>
          </form>
        )}

        {/* The one thing a governance surface must not imply. */}
        <p {...draw('mat-leather--raised t-muted rounded-[var(--r-lg)] px-[var(--s5)] py-[var(--s4)]', s.framed, true)}>
          A board seat records an adult board member&apos;s appointment. It carries no athlete record and grants no
          access to one: the board role sees gym-wide figures, and any figure covering fewer than five athletes is
          suppressed rather than shown.
        </p>

        {session.role === 'board' && (
          <div>
            <Link href="/board" className="btn btn--ghost">
              Board Hub
            </Link>
          </div>
        )}
      </div>
    </main>
  );
}

export default function BoardSeatsPage() {
  return (
    <RoleSessionGate allowedRoles={['admin', 'board']}>
      <BoardSeatsConsole />
    </RoleSessionGate>
  );
}
