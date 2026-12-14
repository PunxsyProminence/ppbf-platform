import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import { query, queryOne } from './db';
import type { PaymentLane } from './paymentSetup';

// The Stripe Connect flow (docs/PAYMENT_SERVICE_SLOT.md): an admin presses
// "Connect Stripe account", completes Stripe-hosted onboarding, and the
// platform stores the returned ACCOUNT ID as a row in pilot.payment_accounts.
// No secret key ever passes through anyone's clipboard: the platform holds
// ONE credential set (env vars below), and connected accounts are rows.
// Adding a gym must never mean adding a secret.
//
// Nothing in this module moves money. Charging does not exist anywhere in
// this repository, and CAP-012 stays BLOCKED until the owner's compliance
// sign-off. What this module enables is exactly onboarding and revocation.

const STRIPE_AUTHORIZE_URL = 'https://connect.stripe.com/oauth/authorize';
const STRIPE_TOKEN_URL = 'https://connect.stripe.com/oauth/token';

/** The token exchange runs inline in the GET handler an admin's browser
 * lands on straight from Stripe. Without a bound, a stall on Stripe's side
 * hangs that redirect target indefinitely instead of failing fast into a
 * clear "exchange-failed" response. 10s matches the OIDC token-exchange
 * timeout used for the same class of call elsewhere in this codebase. */
const STRIPE_NETWORK_TIMEOUT_MS = 10_000;

/** How long a connect attempt's state token stays valid. Long enough to
 * complete Stripe onboarding in one sitting, short enough that a leaked link
 * goes stale. */
export const CONNECT_STATE_TTL_SECONDS = 30 * 60;

/** The one-time nonce cookie the start route sets and the callback consumes
 * (always cleared there, whatever the outcome). Path-scoped to the callback. */
export const CONNECT_NONCE_COOKIE = 'ppbf_payments_connect_nonce';
export const CONNECT_NONCE_COOKIE_PATH = '/api/pilot/payments/connect/callback';

/** How much clock skew the webhook signature check tolerates. Stripe's own
 * SDK default. */
const WEBHOOK_TOLERANCE_SECONDS = 5 * 60;

export interface PaymentPlatformConfig {
  connectClientId: string | null;
  platformSecretKey: string | null;
  webhookSecret: string | null;
}

export function readPaymentPlatformConfig(): PaymentPlatformConfig {
  return {
    connectClientId: process.env.PAYMENT_CONNECT_CLIENT_ID?.trim() || null,
    platformSecretKey: process.env.PAYMENT_PLATFORM_SECRET_KEY?.trim() || null,
    webhookSecret: process.env.PAYMENT_PLATFORM_WEBHOOK_SECRET?.trim() || null,
  };
}

export interface PaymentAccountRow {
  organization_id: string;
  lane: PaymentLane;
  stripe_account_id: string;
  status: 'connected' | 'disconnected';
  connected_by_account_id: string;
  connected_at: string;
  revoked_at: string | null;
}

const ACCOUNT_FIELDS = `organization_id, lane, stripe_account_id, status,
  connected_by_account_id, connected_at, revoked_at`;

// ---------------------------------------------------------------------------
// OAuth state: an HMAC-signed claim that THIS admin, on THIS browser session,
// started THIS lane's connect attempt, with an expiry and a one-time nonce.
// Verified on the callback so a forged, replayed or hand-carried redirect
// cannot attach a Stripe account: same organization is not enough (audit
// slice A, Q5). Single use comes from the nonce cookie, which only the
// starting browser holds and the callback always clears. No server-side
// used-nonce table on purpose (Overwatch 2026-10-08: no migration).
// ---------------------------------------------------------------------------

interface ConnectStateClaims {
  organizationId: string;
  lane: PaymentLane;
  accountId: string;
  /** sha256 of the session token -- the token itself never leaves its cookie. */
  sessionHash: string;
  nonce: string;
  expiresAtEpochSeconds: number;
}

function hashSessionToken(sessionToken: string): string {
  return createHash('sha256').update(sessionToken).digest('base64url');
}

export function newConnectNonce(): string {
  return randomBytes(32).toString('base64url');
}

function equalStrings(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** True only when the verified state was started by this caller: same
 * organization, same account, same session, and the nonce cookie the start
 * route set in this browser. */
export function connectStateBindsTo(
  claims: ConnectStateClaims,
  caller: { organizationId: string; accountId: string; sessionToken: string; cookieNonce: string | null },
): boolean {
  if (!caller.cookieNonce) return false;
  return claims.organizationId === caller.organizationId
    && claims.accountId === caller.accountId
    && equalStrings(claims.sessionHash, hashSessionToken(caller.sessionToken))
    && equalStrings(claims.nonce, caller.cookieNonce);
}

function stateSignature(payload: string, key: string): string {
  return createHmac('sha256', key).update(payload).digest('base64url');
}

export function signConnectState(
  claims: { organizationId: string; lane: PaymentLane; accountId: string; sessionToken: string; nonce: string },
  signingKey: string,
  nowEpochSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const payload = Buffer.from(JSON.stringify({
    organizationId: claims.organizationId,
    lane: claims.lane,
    accountId: claims.accountId,
    sessionHash: hashSessionToken(claims.sessionToken),
    nonce: claims.nonce,
    expiresAtEpochSeconds: nowEpochSeconds + CONNECT_STATE_TTL_SECONDS,
  } satisfies ConnectStateClaims)).toString('base64url');
  return `${payload}.${stateSignature(payload, signingKey)}`;
}

export function verifyConnectState(
  state: string,
  signingKey: string,
  nowEpochSeconds: number = Math.floor(Date.now() / 1000),
): ConnectStateClaims | null {
  const dot = state.lastIndexOf('.');
  if (dot <= 0) return null;
  const payload = state.slice(0, dot);
  const signature = state.slice(dot + 1);
  const expected = stateSignature(payload, signingKey);
  const signatureBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  if (signatureBuffer.length !== expectedBuffer.length) return null;
  if (!timingSafeEqual(signatureBuffer, expectedBuffer)) return null;

  let claims: ConnectStateClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as ConnectStateClaims;
  } catch {
    return null;
  }
  if (typeof claims.organizationId !== 'string' || !claims.organizationId) return null;
  if (claims.lane !== 'giving' && claims.lane !== 'program') return null;
  if (typeof claims.accountId !== 'string' || !claims.accountId) return null;
  if (typeof claims.sessionHash !== 'string' || !claims.sessionHash) return null;
  if (typeof claims.nonce !== 'string' || !claims.nonce) return null;
  if (typeof claims.expiresAtEpochSeconds !== 'number' || claims.expiresAtEpochSeconds < nowEpochSeconds) {
    return null;
  }
  return claims;
}

export function buildAuthorizeUrl(input: {
  connectClientId: string;
  state: string;
  redirectUri: string;
}): string {
  const url = new URL(STRIPE_AUTHORIZE_URL);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', input.connectClientId);
  url.searchParams.set('scope', 'read_write');
  url.searchParams.set('state', input.state);
  url.searchParams.set('redirect_uri', input.redirectUri);
  return url.toString();
}

/** Exchange the OAuth code for the connected account id. The platform secret
 * authenticates the exchange server-side; nothing is stored from the response
 * except the account id -- tokens for acting on connected accounts come from
 * the platform key at call time, per Stripe Connect's model. */
export async function exchangeCodeForAccountId(code: string, platformSecretKey: string): Promise<string> {
  const response = await fetch(STRIPE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_secret: platformSecretKey,
    }).toString(),
    signal: AbortSignal.timeout(STRIPE_NETWORK_TIMEOUT_MS),
  });
  const payload = (await response.json().catch(() => ({}))) as { stripe_user_id?: string; error?: string; error_description?: string };
  if (!response.ok || !payload.stripe_user_id) {
    // The description is Stripe's own wording about OUR request (bad code,
    // revoked client); it carries no card or account data.
    throw new Error(`PAYMENT_CONNECT_EXCHANGE_FAILED: ${payload.error ?? response.status}${payload.error_description ? ` (${payload.error_description})` : ''}`);
  }
  return payload.stripe_user_id;
}

// ---------------------------------------------------------------------------
// pilot.payment_accounts: the connect flow's whole state.
// ---------------------------------------------------------------------------

/** Reconnecting a lane is an UPDATE to its one row -- the primary key
 * (organization_id, lane) is what makes "swap accounts in and out" safe:
 * there is never a moment with two giving accounts and an ambiguous
 * destination. */
export async function upsertConnectedAccount(input: {
  organizationId: string;
  lane: PaymentLane;
  stripeAccountId: string;
  connectedByAccountId: string;
}): Promise<PaymentAccountRow> {
  const row = await queryOne<PaymentAccountRow>(
    `insert into pilot.payment_accounts
       (organization_id, lane, stripe_account_id, status, connected_by_account_id)
     values ($1, $2, $3, 'connected', $4)
     on conflict (organization_id, lane) do update set
       stripe_account_id = excluded.stripe_account_id,
       status = 'connected',
       connected_by_account_id = excluded.connected_by_account_id,
       connected_at = now(),
       revoked_at = null,
       updated_at = now()
     returning ${ACCOUNT_FIELDS}`,
    [input.organizationId, input.lane, input.stripeAccountId, input.connectedByAccountId],
  );
  if (!row) throw new Error('Unable to store the connected account.');
  return row;
}

export async function listPaymentAccounts(organizationId: string): Promise<PaymentAccountRow[]> {
  return query<PaymentAccountRow>(
    `select ${ACCOUNT_FIELDS} from pilot.payment_accounts
     where organization_id = $1
     order by lane asc`,
    [organizationId],
  );
}

/** The lanes that can currently settle money, for the setup checklist. */
export async function getConnectedLanes(organizationId: string): Promise<PaymentLane[]> {
  const rows = await query<{ lane: PaymentLane }>(
    `select lane from pilot.payment_accounts
     where organization_id = $1 and status = 'connected'`,
    [organizationId],
  );
  return rows.map((row) => row.lane);
}

/** Deauthorization: Stripe says the gym disconnected from its own dashboard.
 * Mark every lane that account backed as disconnected -- an integration that
 * only handles connection is one that keeps trying to charge through a
 * revoked account. Returns the affected rows so the caller can audit each. */
export async function markAccountDisconnected(stripeAccountId: string): Promise<PaymentAccountRow[]> {
  return query<PaymentAccountRow>(
    `update pilot.payment_accounts
     set status = 'disconnected', revoked_at = now(), updated_at = now()
     where stripe_account_id = $1 and status = 'connected'
     returning ${ACCOUNT_FIELDS}`,
    [stripeAccountId],
  );
}

/** Whether a lane on file is backed by this account and already disconnected:
 * Stripe redelivers events, so a second deauthorization for an account the
 * first one already disconnected is answered as handled, changing nothing
 * (HALFSAVE-1, 14F-F8). An account not on file at all is still refused. */
export async function isStripeAccountDisconnectedOnFile(stripeAccountId: string): Promise<boolean> {
  const row = await queryOne<{ on_file: boolean }>(
    `select exists (
       select 1 from pilot.payment_accounts
       where stripe_account_id = $1 and status = 'disconnected'
     ) as on_file`,
    [stripeAccountId],
  );
  return row?.on_file === true;
}

// ---------------------------------------------------------------------------
// Webhook signature (Stripe's t=...,v1=... scheme): HMAC-SHA256 of
// "<timestamp>.<raw body>" with the endpoint secret, plus a freshness window
// so a captured payload cannot be replayed later.
// ---------------------------------------------------------------------------

export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
  nowEpochSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!signatureHeader) return false;

  let timestamp: string | null = null;
  const candidateSignatures: string[] = [];
  for (const part of signatureHeader.split(',')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 't') timestamp = value;
    if (key === 'v1') candidateSignatures.push(value);
  }
  if (!timestamp || candidateSignatures.length === 0) return false;

  const timestampSeconds = Number(timestamp);
  if (!Number.isFinite(timestampSeconds)) return false;
  if (Math.abs(nowEpochSeconds - timestampSeconds) > WEBHOOK_TOLERANCE_SECONDS) return false;

  const expected = createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');
  const expectedBuffer = Buffer.from(expected);
  return candidateSignatures.some((candidate) => {
    const candidateBuffer = Buffer.from(candidate);
    return candidateBuffer.length === expectedBuffer.length
      && timingSafeEqual(candidateBuffer, expectedBuffer);
  });
}
