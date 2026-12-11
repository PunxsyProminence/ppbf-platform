'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiBase } from '@/lib/apiBase';
import EmailAlertAddress, { type AddressState } from './EmailAlertAddress';

/**
 * EMAIL ALERTS: each person's own switch on /profile (lane W4-1, EM-2; the
 * adult athlete's part, EM-2b-3). OD-2026-11-19-019: an opt-in email that says
 * only "open the app"; OW27-10 A: one switch on each person's own settings page.
 *
 * WHO SEES IT. Only someone GET /api/pilot/email-alerts/me offers a switch to
 * (`offered: true`): staff, parents, and athletes 18 or over. Anyone else --
 * an athlete under 18 or with no date of birth (OW27-02 C; OD-2026-10-04-010),
 * a 'staff' or 'volunteer' login (403) -- gets nothing at all on this page:
 * no panel, no message, no warning (L1 rule).
 *
 * A FIRST READ THAT FAILS is not "not offered" (ALERTSW-1; App Overwatch's
 * ruling, 2026-12-11, replacing the earlier choice to show nothing). The panel
 * says one neutral line, "Couldn't load this setting.", with a Retry button
 * that runs the same read. A good read then shows the switch as usual; a read
 * that comes back not offered shows nothing. The L1 rule is the rule against
 * adding safety, medical or legal warnings; a load-failure line is not one.
 *
 * THE ADULT ATHLETE (EM-2b-3; OW27-38 B): their address is used only once
 * they enter the code emailed to it (EmailAlertAddress). GO condition 3: no
 * On until GET says an address is confirmed. Default 10: confirming never
 * switches on. Default 9: no answer holds an address, so this panel says only
 * that one is confirmed or a code is waiting. Their help text names the
 * address they confirm, not the one they sign in with.
 *
 * After a save: a refusal (403), or an answer that says no switch is offered,
 * takes the panel away at once, whoever is signed in by then, with nothing said
 * (a minor in a stale tab sees nothing new). A signed-out save (401), or a
 * signed-out read after a failed save, says so, and the choices then send
 * nothing until the page is reloaded. Any other failure -- a dropped
 * connection, a server error, a 409, or a success whose answer cannot be read
 * (a lost body, a captive portal's page) -- reads the setting again and shows
 * that: no error if the change did land, "not saved" only if it did not. An
 * unknown setting never looks like off: after a save and a read that both
 * failed, neither choice is pressed and the panel says so. An address or a
 * code is sent and answered the same way (send(), landedBy), its refusals in
 * fixed words chosen by error code, never the server's.
 *
 * The routes are self-scoped: nothing here names an account. The bodies are
 * exactly { switched_on }, { address } and { code }.
 */

type UserType = 'staff' | 'parent' | 'adult_athlete';

interface ShownSwitch {
  readonly userType: UserType;
  /** null: not known (a save and the read after it both failed). */
  readonly switchedOn: boolean | null;
  /** Adult athletes only, and always for them. */
  readonly address?: AddressState;
}

type Read = ShownSwitch | 'hidden' | 'signed_out' | 'failed';

const SHOWN_TO: readonly UserType[] = ['staff', 'parent', 'adult_athlete'];

const ROUTE = '/api/pilot/email-alerts/me';

/** One press: the switch (PUT /me), an address to send a code to, or a code. */
type Step =
  | { readonly kind: 'switch'; readonly switchedOn: boolean }
  | { readonly kind: 'address'; readonly address: string }
  | { readonly kind: 'code'; readonly code: string };

function requestFor(step: Step): { path: string; method: 'POST' | 'PUT'; body: object } {
  if (step.kind === 'switch') return { path: ROUTE, method: 'PUT', body: { switched_on: step.switchedOn } };
  return step.kind === 'address'
    ? { path: `${ROUTE}/address`, method: 'POST', body: { address: step.address } }
    : { path: `${ROUTE}/address`, method: 'PUT', body: { code: step.code } };
}

const BUSY_WORDS: Record<Step['kind'], string> = {
  switch: 'Saving…',
  address: 'Sending a code…',
  code: 'Checking the code…',
};

/** Fixed words for each refusal the address route names (me/address/route.ts); never the server's text. */
const NOT_SENT = 'The code email could not be sent. Try again.';
const ADDRESS_REFUSALS = new Map<string, string>([
  ['EMAIL_ALERT_CODE_WRONG', 'That code is not right. Check the email and try again.'],
  ['EMAIL_ALERT_CODE_EXPIRED', 'That code has expired. Ask for a new one.'],
  ['EMAIL_ALERT_CODE_TRIES_USED', 'That code has had too many tries. Ask for a new one.'],
  // Default 4: one answer for every limit, so these words name none of them.
  ['EMAIL_ALERT_CODE_LIMIT', 'Too many codes asked for. Try again later.'],
  ['EMAIL_ALERT_CODE_NOT_SENT', NOT_SENT],
]);

type AddressStep = Exclude<Step, { kind: 'switch' }>;

/** The re-read shows the aim met; a send the server refused never landed (a code waiting is another's). */
function landedBy(step: AddressStep, refused: boolean, before?: AddressState, read?: AddressState): boolean {
  if (!before || !read) return false;
  return step.kind === 'address' ? !refused && !before.codePending && read.codePending : !before.confirmed && read.confirmed;
}

/** Fixed words for an address step that did not land; read is null when the re-read failed. */
function addressFailure(step: AddressStep, status: number | null, code: unknown, read: AddressState | null): string {
  // Default 3: a wrong code that used the last try leaves no code to enter (GET says so).
  const named = code === 'EMAIL_ALERT_CODE_WRONG' && read && !read.codePending ? 'EMAIL_ALERT_CODE_TRIES_USED' : code;
  const refusal = typeof named === 'string' ? ADDRESS_REFUSALS.get(named) : undefined;
  if (refusal) return refusal;
  if (status === 400) return step.kind === 'address' ? 'Enter a valid email address.' : 'Enter the six-digit code from the email.';
  if (!read) return 'That may not have gone through, and your setting could not be read. Try again.';
  if (step.kind === 'address') {
    // A code was already waiting, so the re-read cannot tell whether a new one went.
    return read.codePending ? 'That may not have gone through. If no new email comes, send a new code.' : NOT_SENT;
  }
  if (read.codePending) return 'That code was not accepted. Try again.';
  // A new address was waiting: the old one confirmed now does not say which.
  return read.confirmed
    ? 'Your new address may not have been confirmed. To be sure, change it again.'
    : 'That code was not accepted. Ask for a new one.';
}

export interface EmailAlertSwitchStyles {
  readonly panel: string;
  readonly heading: string;
  readonly help: string;
  readonly choiceBase: string;
  readonly choiceOn: string;
  readonly choiceOff: string;
}

/** The route's answer as a switch shown here, or 'hidden'. */
function fromPayload(payload: unknown): ShownSwitch | 'hidden' {
  if (!payload || typeof payload !== 'object') return 'hidden';
  const body = payload as {
    ok?: unknown; offered?: unknown; user_type?: unknown; switched_on?: unknown;
    address_confirmed?: unknown; code_pending?: unknown;
  };
  if (body.ok !== true || body.offered !== true || typeof body.switched_on !== 'boolean') return 'hidden';
  const userType = SHOWN_TO.find((shown) => shown === body.user_type);
  if (!userType) return 'hidden';
  if (userType !== 'adult_athlete') return { userType, switchedOn: body.switched_on };
  // Without both address fields this panel could not say truly whether On may be offered.
  if (typeof body.address_confirmed !== 'boolean' || typeof body.code_pending !== 'boolean') return 'hidden';
  return {
    userType,
    switchedOn: body.switched_on,
    address: { confirmed: body.address_confirmed, codePending: body.code_pending },
  };
}

const SIGNED_OUT = 'You are signed out. Sign in again to see or change this.';

async function readSwitch(): Promise<Read> {
  try {
    const response = await fetch(`${apiBase()}${ROUTE}`, { credentials: 'include' });
    // A refusal (a role with no switch) is not a fault: there is nothing to show.
    if (response.status === 403) return 'hidden';
    if (response.status === 401) return 'signed_out';
    if (!response.ok) return 'failed';
    return fromPayload(await response.json());
  } catch {
    return 'failed';
  }
}

export default function EmailAlertSwitch({ styles }: { styles: EmailAlertSwitchStyles }) {
  const [current, setCurrent] = useState<ShownSwitch | null>(null);
  const [busy, setBusy] = useState<Step['kind'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const section = useRef<HTMLElement | null>(null);
  const [switchSettled, setSwitchSettled] = useState(0);

  // A save that leaves focus nowhere (On and Off taken away, or a Safari
  // click) hands it to the code field, else the address field, if drawn.
  useEffect(() => {
    const active = document.activeElement;
    if (!switchSettled || (active && active !== document.body)) return;
    (section.current?.querySelector<HTMLElement>('input[inputmode="numeric"]') ?? section.current?.querySelector('input'))?.focus();
  }, [switchSettled]);

  /** The first read failed (not "not offered"): one line and Retry. */
  const [loadFailed, setLoadFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const mounted = useRef(true);

  const apply = useCallback((read: Read) => {
    if (!mounted.current) return;
    setRetrying(false);
    setLoadFailed(read === 'failed');
    if (read !== 'hidden' && read !== 'signed_out' && read !== 'failed') setCurrent(read);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void readSwitch().then(apply);
    return () => {
      mounted.current = false;
    };
  }, [apply]);

  /** Sends one press; true only when it is known to have landed. */
  const send = useCallback(async (before: ShownSwitch, step: Step): Promise<boolean> => {
    setBusy(step.kind);
    setError(null);
    let status: number | null = null;
    let saved: ShownSwitch | 'hidden' | null = null;
    let code: unknown;
    try {
      const { path, method, body } = requestFor(step);
      const response = await fetch(`${apiBase()}${path}`, {
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      status = response.status;
      // A success whose answer cannot be read is not known to be saved: it is
      // read again below, never taken as "not offered".
      const answer: unknown = await response.json().catch(() => undefined);
      if (response.ok && answer !== undefined) saved = fromPayload(answer);
      if (!response.ok && answer && typeof answer === 'object') code = (answer as { code?: unknown }).code;
    } catch {
      saved = null;
    }
    const signOut = () => {
      // Nothing was saved, and with no session the setting cannot be read.
      setCurrent({ ...before, switchedOn: null });
      setError(SIGNED_OUT);
      setSignedOut(true);
    };
    let landed = false;
    if (saved && saved !== 'hidden') {
      setCurrent(saved);
      landed = true;
    } else if (saved === 'hidden' || status === 403) {
      // Refused, or answered as not offered: no switch for whoever is signed
      // in now, so the panel goes, and nothing more is said (L1 rule).
      setCurrent(null);
    } else if (status === 401) {
      signOut();
    } else {
      // Not known to be saved: show what the server holds now, not what was
      // asked for, and say "not saved" only if it really was not.
      const read = await readSwitch();
      if (read === 'hidden') {
        setCurrent(null);
      } else if (read === 'signed_out') {
        signOut();
      } else if (step.kind !== 'switch') {
        if (read === 'failed') {
          setCurrent({ ...before, switchedOn: null });
          setError(addressFailure(step, status, code, null));
        } else {
          setCurrent(read);
          const refused = code !== undefined || [400, 409, 429, 503].includes(status ?? 0);
          landed = landedBy(step, refused, before.address, read.address);
          // A panel now of another user type has no address step to speak of.
          if (!landed && read.address) setError(addressFailure(step, status, code, read.address));
        }
      } else if (read === 'failed') {
        setCurrent({ ...before, switchedOn: null });
        setError('That change may not have been saved, and your setting could not be read. Try again.');
      } else {
        setCurrent(read);
        if (read.switchedOn !== step.switchedOn) setError('That change was not saved.');
      }
    }
    setBusy(null);
    if (step.kind === 'switch') setSwitchSettled((count) => count + 1);
    return landed;
  }, []);

  if (!current) {
    if (!loadFailed) return null;
    return (
      <section className={styles.panel} aria-labelledby="email-alerts-heading">
        <h2 id="email-alerts-heading" className={styles.heading}>Email alerts</h2>
        <p role="status" className={styles.help}>Couldn&rsquo;t load this setting.</p>
        <button
          type="button"
          // aria-disabled, not disabled, so focus stays on the button.
          aria-disabled={retrying}
          className={`${styles.choiceBase} ${styles.choiceOff}`}
          onClick={() => {
            if (retrying) return;
            setRetrying(true);
            void readSwitch().then(apply);
          }}
        >
          {retrying ? 'Retrying…' : 'Retry'}
        </button>
      </section>
    );
  }

  const saving = busy !== null;
  const address = current.address;
  // GO condition 3: an adult athlete gets On only once an address is
  // confirmed; a switch somehow on can always be turned off.
  const showChoices = !address || address.confirmed || current.switchedOn === true;
  // The state in words, saving or not, so the pressed colour is never the
  // only thing that says which choice is in force.
  const inForce = current.switchedOn === null
    ? 'Your setting could not be read.'
    : current.switchedOn ? 'Email alerts are on.' : 'Email alerts are off.';
  // Default 9: whether an address is confirmed or a code waits, never which
  // address. Unread (signed out, or a read that failed), nothing is said of it.
  const addressWords = !address || current.switchedOn === null ? null
    : address.confirmed && address.codePending ? 'Your address is confirmed. A code for a new address is waiting.'
      : address.confirmed ? 'Your address is confirmed.'
        : address.codePending ? 'A code was sent. Enter it to confirm your address.' : 'No address is confirmed yet.';
  const status = [busy && BUSY_WORDS[busy], inForce, addressWords].filter(Boolean).join(' ');

  return (
    <section ref={section} className={styles.panel} aria-labelledby="email-alerts-heading">
      <h2 id="email-alerts-heading" className={styles.heading}>Email alerts</h2>
      <p className={styles.help}>
        Off unless you turn it on. When it is on, an email can go to
        {address ? ' the address you confirm here ' : ' the address you sign in with '}
        when certain new things arrive for you in the app. It says only &ldquo;open the
        app&rdquo;, with the gym&rsquo;s name. It never says what happened or who it is about.
      </p>
      {showChoices && (
        <div className="flex flex-wrap gap-[var(--s3)]" role="group" aria-label="Email alerts" aria-busy={saving}>
          {[false, true].map((on) => (
            <button
              key={on ? 'on' : 'off'}
              type="button"
              aria-pressed={current.switchedOn === on}
              // aria-disabled, not disabled: a disabled button drops the
              // keyboard focus of the person who just pressed it.
              aria-disabled={saving || signedOut}
              className={`${styles.choiceBase} ${current.switchedOn === on ? styles.choiceOn : styles.choiceOff}`}
              onClick={() => {
                // Signed out: a press could only be refused again (no control that does nothing).
                if (!saving && !signedOut && current.switchedOn !== on) void send(current, { kind: 'switch', switchedOn: on });
              }}
            >
              {on ? 'On' : 'Off'}
            </button>
          ))}
        </div>
      )}
      {address && (
        <EmailAlertAddress
          state={address}
          saving={saving}
          unavailable={saving || signedOut}
          helpClass={styles.help}
          onSendCode={(typed) => send(current, { kind: 'address', address: typed })}
          onConfirm={(typed) => send(current, { kind: 'code', code: typed })}
        />
      )}
      <p className={styles.help} aria-live="polite">{status}</p>
      {error && (
        <p role="alert" className="text-[length:var(--t-xs)] text-[color:var(--restricted-ink)]">
          <span aria-hidden="true">▲ </span>
          <span>{error}</span>
        </p>
      )}
    </section>
  );
}
