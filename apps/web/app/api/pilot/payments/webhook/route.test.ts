import { createHmac } from 'node:crypto';

import { NextRequest } from 'next/server';

import { POST } from './route';
import { writePilotAuditEvent } from '@/src/server/pilot/audit';
import {
  isStripeAccountDisconnectedOnFile,
  markAccountDisconnected,
  readPaymentPlatformConfig,
} from '@/src/server/pilot/paymentConnect';

jest.mock('@/src/server/pilot/audit', () => ({ writePilotAuditEvent: jest.fn() }));

jest.mock('@/src/server/pilot/paymentConnect', () => {
  const actual = jest.requireActual('@/src/server/pilot/paymentConnect');
  return {
    ...actual,
    readPaymentPlatformConfig: jest.fn(),
    markAccountDisconnected: jest.fn(),
    isStripeAccountDisconnectedOnFile: jest.fn(),
  };
});

const mockConfig = readPaymentPlatformConfig as jest.Mock;
const mockDisconnect = markAccountDisconnected as jest.Mock;
const mockAudit = writePilotAuditEvent as jest.Mock;
const mockDisconnectedOnFile = isStripeAccountDisconnectedOnFile as jest.Mock;

const SECRET = 'whsec_test';

afterEach(() => {
  jest.clearAllMocks();
});

function signedRequest(body: string, options: { signature?: string } = {}): NextRequest {
  const timestamp = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex');
  return new NextRequest('https://gym.example/api/pilot/payments/webhook', {
    method: 'POST',
    headers: { 'stripe-signature': options.signature ?? `t=${timestamp},v1=${v1}` },
    body,
  });
}

function configured() {
  mockConfig.mockReturnValue({ connectClientId: 'ca_1', platformSecretKey: 'sk_1', webhookSecret: SECRET });
}

test('an unconfigured webhook answers 503, not a silent 200', async () => {
  mockConfig.mockReturnValue({ connectClientId: null, platformSecretKey: null, webhookSecret: null });

  const response = await POST(signedRequest('{}'));

  expect(response.status).toBe(503);
});

test('a bad signature is a 400 and touches nothing', async () => {
  configured();

  const response = await POST(signedRequest('{"type":"account.application.deauthorized","account":"acct_1"}', {
    signature: 't=1,v1=deadbeef',
  }));

  expect(response.status).toBe(400);
  expect(mockDisconnect).not.toHaveBeenCalled();
  expect(mockDisconnectedOnFile).not.toHaveBeenCalled();
});

test('deauthorization marks every lane the account backed and audits each', async () => {
  configured();
  mockDisconnect.mockResolvedValue([
    { organization_id: 'org-1', lane: 'giving', stripe_account_id: 'acct_1' },
  ]);

  const response = await POST(signedRequest('{"type":"account.application.deauthorized","account":"acct_1"}'));
  const payload = await response.json();

  expect(response.status).toBe(200);
  expect(payload.handled).toBe(true);
  expect(mockDisconnect).toHaveBeenCalledWith('acct_1');
  expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({
    event_type: 'payment_account_disconnected',
    organization_id: 'org-1',
    actor_account_id: null,
  }));
});

// Previously an unguarded writePilotAuditEvent inside the loop, with no
// top-level try/catch in this route: markAccountDisconnected's write had
// already committed, so a throw here left Next.js returning an unhandled
// 500, Stripe retrying, and the retry's WHERE status='connected' clause
// matching zero rows -- reporting 400 "Account not on file" for an event
// that actually succeeded on the first delivery.
test('an audit-write failure does not turn a committed disconnection into a webhook failure', async () => {
  configured();
  mockDisconnect.mockResolvedValue([
    { organization_id: 'org-1', lane: 'giving', stripe_account_id: 'acct_1' },
  ]);
  mockAudit.mockRejectedValueOnce(new Error('connection pool exhausted'));

  const response = await POST(signedRequest('{"type":"account.application.deauthorized","account":"acct_1"}'));
  const payload = await response.json();

  expect(response.status).toBe(200);
  expect(payload.handled).toBe(true);
});

test('an account not on file is rejected, not guessed at', async () => {
  configured();
  mockDisconnect.mockResolvedValue([]);
  mockDisconnectedOnFile.mockResolvedValue(false);

  const response = await POST(signedRequest('{"type":"account.application.deauthorized","account":"acct_unknown"}'));

  expect(response.status).toBe(400);
  expect(mockAudit).not.toHaveBeenCalled();
});

// HALFSAVE-1, 14F-F8: Stripe redelivers events. A second deauthorization for
// an account the first one already disconnected is handled: 200, nothing
// changed, no audit row (nothing happened). An unknown account keeps its 400.
test('a redelivered disconnect for an account already disconnected answers 200 and writes nothing', async () => {
  configured();
  mockDisconnect.mockResolvedValue([]);
  mockDisconnectedOnFile.mockResolvedValue(true);

  const response = await POST(signedRequest('{"type":"account.application.deauthorized","account":"acct_1"}'));
  const payload = await response.json();

  expect(response.status).toBe(200);
  expect(payload).toEqual({ received: true, handled: true, lanes_disconnected: 0 });
  expect(mockDisconnectedOnFile).toHaveBeenCalledWith('acct_1');
  expect(mockAudit).not.toHaveBeenCalled();
});

test('an unknown account still answers 400 after the already-disconnected read', async () => {
  configured();
  mockDisconnect.mockResolvedValue([]);
  mockDisconnectedOnFile.mockResolvedValue(false);

  const response = await POST(signedRequest('{"type":"account.application.deauthorized","account":"acct_unknown"}'));
  const payload = await response.json();

  expect(response.status).toBe(400);
  expect(payload).toEqual({ ok: false, error: 'Account not on file.' });
  expect(mockDisconnectedOnFile).toHaveBeenCalledWith('acct_unknown');
  expect(mockAudit).not.toHaveBeenCalled();
});

test('a first disconnect never asks the already-disconnected read', async () => {
  configured();
  mockDisconnect.mockResolvedValue([
    { organization_id: 'org-1', lane: 'giving', stripe_account_id: 'acct_1' },
  ]);

  const response = await POST(signedRequest('{"type":"account.application.deauthorized","account":"acct_1"}'));

  expect(response.status).toBe(200);
  expect((await response.json()).lanes_disconnected).toBe(1);
  expect(mockDisconnectedOnFile).not.toHaveBeenCalled();
});

test('other event types are acknowledged and deliberately unhandled', async () => {
  configured();

  const response = await POST(signedRequest('{"type":"payment_intent.succeeded","account":"acct_1"}'));
  const payload = await response.json();

  expect(response.status).toBe(200);
  expect(payload.handled).toBe(false);
  expect(mockDisconnect).not.toHaveBeenCalled();
  expect(mockDisconnectedOnFile).not.toHaveBeenCalled();
});
