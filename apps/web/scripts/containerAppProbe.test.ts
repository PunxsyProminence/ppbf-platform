// The research bridge's real-image liveness probe must send a Host header the
// bridge accepts. createMcpExpressApp installs the MCP SDK host-header check
// before /health (apps/research-bridge/src/server.ts), and the probe's default
// Host is the pod IP, which is not in MCP_ALLOWED_HOSTS: the probe got 403 and
// the replica was stopped (#2150). A text contract on the bicep, because no
// deploy runs in CI.
import fs from 'node:fs';
import path from 'node:path';

const bicep = fs.readFileSync(path.resolve(__dirname, '../../../infra/modules/container-app.bicep'), 'utf8');

function realImageProbe(): string {
  const start = bicep.indexOf("path: '/health'");
  expect(start).toBeGreaterThan(-1);
  const end = bicep.indexOf('failureThreshold', start);
  return bicep.slice(start, end);
}

describe('research bridge liveness probe', () => {
  test('sends a Host header', () => {
    expect(realImageProbe()).toMatch(/httpHeaders:\s*\[\s*\{\s*name:\s*'Host'/);
  });

  test('the Host value is one MCP_ALLOWED_HOSTS lists', () => {
    const host = /name:\s*'Host'\s*value:\s*'([^']+)'/.exec(realImageProbe())?.[1];
    expect(host).toBeDefined();
    const allowed = /name:\s*'MCP_ALLOWED_HOSTS'\s*value:\s*'([^']+)'/.exec(bicep)?.[1] ?? '';
    expect(allowed.split(',')).toContain(host);
  });
});
