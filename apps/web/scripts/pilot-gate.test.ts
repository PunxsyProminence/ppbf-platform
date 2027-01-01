/**
 * @jest-environment node
 */

// pilot-gate.mjs creates a goal and reads it back. The server picks the goal id
// (A-013), so the script must verify with the returned id, not one of its own.
// The script is run for real against a stub on localhost.

import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

const SERVER_ID = 'server-picked-goal-id';
const seen: Array<{ path: string; body: Record<string, unknown> }> = [];
let server: Server;

const answers: Record<string, unknown> = {
  '/api/pilot/goals': { ok: true, goal_id: SERVER_ID },
  '/api/pilot/auth/session': { authenticated: true },
  '/api/pilot/athletes/get': { found: true, athlete: { athlete_id: 'athlete_001' } },
  '/api/pilot/sessions/get': { found: true, session: { session_id: 'session_001', athlete_id: 'athlete_001' } },
  '/api/pilot/coach-reviews/get': {
    found: true, review: { review_id: 'review_001', session_id: 'session_001' }, athlete_id: 'athlete_001',
  },
};

beforeAll((done) => {
  server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; });
    request.on('end', () => {
      const path = request.url ?? '';
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      seen.push({ path, body });
      const answer = path === '/api/pilot/goals/get'
        ? { found: body.goal_id === SERVER_ID, goal: { goal_id: body.goal_id, athlete_id: 'athlete_001' } }
        : answers[path] ?? { ok: true };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(answer));
    });
  });
  server.listen(0, '127.0.0.1', done);
});

afterAll((done) => { server.close(done); });

test('sends no goal id and verifies the goal by the id the server returned', async () => {
  const env = {
    PATH: process.env.PATH,
    NODE_ENV: 'test' as const,
    PILOT_GATE_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    PILOT_ADMIN_ACCOUNT_ID: 'admin_test',
    PILOT_ADMIN_PIN: '000000',
    PILOT_ATHLETE_PIN: '000000',
  };
  const failure = await new Promise<string>((resolve) => {
    execFile(process.execPath, [join(__dirname, 'pilot-gate.mjs')], { env }, (error, _out, stderr) => {
      resolve(error ? stderr || error.message : '');
    });
  });

  expect(failure).toBe('');
  expect(seen.find((call) => call.path === '/api/pilot/goals')?.body).not.toHaveProperty('goal_id');
  expect(seen.find((call) => call.path === '/api/pilot/goals/get')?.body).toEqual({ goal_id: SERVER_ID });
}, 30000);
