#!/usr/bin/env node
//
// HEALTH-1 PR 1 (docs/current/HEALTH1_PLAN.md, #2845): the health check a release
// sends, kept in the repo (deploy/containerapp-probes.json) instead of set once by
// hand.
//
//   body  LIVE REPO    prints the PATCH body that sets REPO's probes on the first
//                      container of LIVE (the app's template.containers, as
//                      `az containerapp show` prints it) and changes nothing else in it.
//   same  LIVE REPO    exit 0 when LIVE's first container already carries exactly REPO's
//                      check; 1 when it does not.
//   check LIVE REPO    the same test, for after a deploy: says what differs and exits 1.
//   foreign LIVE REPO  lists (type, path, port) each probe on LIVE's first container that the repo's file does not
//                      name (by type, and for an httpGet check by path), and exits 1 when there is any. `body` replaces the whole set, so a release that must
//                      not drop a hand-set check asks this first.
//
// "Exactly" means: the same number of probes, the same type of each, and every field
// REPO names equal in LIVE. Azure may add fields of its own to what it returns (defaults);
// those are not compared. Nothing here reaches Azure or the network.

import fs from 'node:fs';

const readJson = (file, what) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) {
    throw new Error(`cannot read ${what} (${file}): ${error.message}`);
  }
};

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// Every field `want` names is equal in `have`, however deep. `have` may carry more.
export function covers(want, have, path = '') {
  if (isObject(want)) {
    if (!isObject(have)) return [`${path || 'value'}: expected an object`];
    return Object.keys(want).flatMap((key) => covers(want[key], have[key], `${path}.${key}`.replace(/^\./, '')));
  }
  return want === have ? [] : [`${path || 'value'}: expected ${JSON.stringify(want)}, found ${JSON.stringify(have)}`];
}

export function probeDifferences(containers, wanted) {
  if (!Array.isArray(wanted) || wanted.length === 0) throw new Error('the repo check must be a non-empty list of probes');
  if (!Array.isArray(containers) || !isObject(containers[0])) return ['the app has no container to read probes from'];
  const live = containers[0].probes;
  if (!Array.isArray(live)) return ['the container carries no probes'];
  const found = [];
  if (live.length !== wanted.length) found.push(`probe count: expected ${wanted.length}, found ${live.length}`);
  for (const want of wanted) {
    const match = live.find((probe) => isObject(probe) && probe.type === want.type);
    if (!match) { found.push(`no ${want.type} probe`); continue; }
    found.push(...covers(want, match, want.type));
  }
  return found;
}

export function foreignProbes(containers, wanted) {
  if (!Array.isArray(wanted) || wanted.length === 0) throw new Error('the repo check must be a non-empty list of probes');
  if (!Array.isArray(containers) || !isObject(containers[0]) || !Array.isArray(containers[0].probes)) return [];
  // A live probe is the repo's own when the repo names its TYPE and, for an httpGet check, the same PATH (the timings
  // are the repo's to set: `body` replaces them). A different path, another kind of check or an unnamed type is one
  // this release did not write.
  const isRepos = (probe) => isObject(probe) && wanted.some((want) => {
    if (want.type !== probe.type) return false;
    if (isObject(want.httpGet)) return isObject(probe.httpGet) && probe.httpGet.path === want.httpGet.path;
    return true;
  });
  return containers[0].probes
    .filter((probe) => !isRepos(probe))
    .map((probe) => {
      const kind = isObject(probe) ? probe : {};
      const target = isObject(kind.httpGet) ? kind.httpGet : isObject(kind.tcpSocket) ? kind.tcpSocket : {};
      return `${String(kind.type ?? 'unknown')} ${String(target.path ?? '-')} ${String(target.port ?? '-')}`;
    });
}

export function bodyWithProbes(containers, wanted) {
  if (!Array.isArray(containers) || !isObject(containers[0])) throw new Error('the app has no container to set probes on');
  if (!Array.isArray(wanted) || wanted.length === 0) throw new Error('the repo check must be a non-empty list of probes');
  const next = containers.map((container, index) => (index === 0 ? { ...container, probes: wanted } : container));
  return { properties: { template: { containers: next } } };
}

function main(argv) {
  const [mode, liveFile, repoFile] = argv;
  if (!['body', 'same', 'check', 'foreign'].includes(mode) || !liveFile || !repoFile) {
    console.error('usage: release-probes.mjs body|same|check|foreign LIVE_CONTAINERS.json REPO_PROBES.json');
    return 2;
  }
  let live;
  let wanted;
  try {
    live = readJson(liveFile, 'the app\'s containers');
    wanted = readJson(repoFile, 'the repo check');
    if (mode === 'body') {
      process.stdout.write(`${JSON.stringify(bodyWithProbes(live, wanted))}\n`);
      return 0;
    }
    if (mode === 'foreign') {
      const found = foreignProbes(live, wanted);
      for (const line of found) console.error(`::error::a health check on the serving version that this release does not send: ${line}`);
      return found.length === 0 ? 0 : 1;
    }
    const differences = probeDifferences(live, wanted);
    if (mode === 'same') return differences.length === 0 ? 0 : 1;
    if (differences.length === 0) { console.log('The startup check on this version is exactly the repo\'s.'); return 0; }
    for (const line of differences) console.error(`::error::startup check differs: ${line}`);
    return 1;
  } catch (error) {
    console.error(`::error::${error.message}`);
    return 2;
  }
}

if (process.argv[1]?.endsWith('release-probes.mjs')) process.exit(main(process.argv.slice(2)));
