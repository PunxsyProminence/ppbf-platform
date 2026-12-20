#!/usr/bin/env node
//
// HEALTH-1: the health check a release sends, kept in the repo (deploy/containerapp-probes.json) instead of set
// once by hand. (Built as #2846 and #2852; the plan PRs were closed as superseded. docs/AI_DELIVERY_PIPELINE.md,
// "Startup check (HEALTH-1)", says what the check does and does not guarantee.)
//
//   body     LIVE REPO   prints the PATCH body that sets REPO's probes on the app's container in LIVE (the app's
//                        template.containers, as `az containerapp show` prints it) and changes nothing else in it.
//   validate BODY LIVE REPO   exit 0 only when BODY, read BEFORE it is sent, is exactly what `body` would make
//                        from LIVE: the whole containers array, the same containers in the same order, the app's
//                        container carrying exactly REPO's check and otherwise as LIVE has it, every other
//                        container untouched, and nothing else in the body. Exit 2 (the release stops) otherwise.
//   same     LIVE REPO   exit 0 when LIVE's app container already carries exactly REPO's check; 1 when it does not.
//   check    LIVE REPO   the same test, for after a deploy: says what differs and exits 1.
//   foreign  LIVE REPO   lists (type, path, port) each probe on LIVE's app container that the repo's file does not
//                        name (by type, and for an httpGet check by path), and exits 1 when there is any. `body`
//                        replaces the whole set, so a release that must not drop a hand-set check asks this first.
//   login    URL         one real GET of URL/login with no cookie and no redirect followed: exit 0 only on exactly
//                        200. Azure counts anything from 200 up to 400 as healthy, so a /login that began to redirect
//                        would pass the startup check; this is the guard on the real build. Options: --attempts N
//                        (default 3), --wait-seconds S (default 5). A 3xx stops at once (it will not change).
//
// The app's container is picked BY NAME (--container NAME on every mode but `login`); it must be exactly one. With
// no name it is only allowed when the app has exactly one container, never "the first".
//
// "Exactly" means: the same number of probes, the same type of each, and every field REPO names equal in LIVE.
// Azure may add fields of its own to what it returns (defaults); those are not compared. Apart from `login`,
// nothing here reaches Azure or the network.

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

/** The app's container, picked by name: { index, container }. Throws unless it is exactly one. */
export function appContainer(containers, name) {
  if (!Array.isArray(containers) || containers.length === 0) throw new Error('the app has no container');
  if (name === undefined || name === '') {
    if (containers.length !== 1) throw new Error(`the app has ${containers.length} containers: name the one to use (--container NAME)`);
    if (!isObject(containers[0])) throw new Error('the app has no container');
    return { index: 0, container: containers[0] };
  }
  const hits = containers.flatMap((container, index) => (isObject(container) && container.name === name ? [{ index, container }] : []));
  if (hits.length !== 1) throw new Error(`expected exactly one container named ${name}, found ${hits.length}`);
  return hits[0];
}

export function probeDifferences(containers, wanted, name) {
  if (!Array.isArray(wanted) || wanted.length === 0) throw new Error('the repo check must be a non-empty list of probes');
  const { container } = appContainer(containers, name);
  const live = container.probes;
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

export function foreignProbes(containers, wanted, name) {
  if (!Array.isArray(wanted) || wanted.length === 0) throw new Error('the repo check must be a non-empty list of probes');
  const { container } = appContainer(containers, name);
  if (!Array.isArray(container.probes)) return [];
  // A live probe is the repo's own when the repo names its TYPE and, for an httpGet check, the same PATH (the timings
  // are the repo's to set: `body` replaces them). A different path, another kind of check or an unnamed type is one
  // this release did not write.
  const isRepos = (probe) => isObject(probe) && wanted.some((want) => {
    if (want.type !== probe.type) return false;
    if (isObject(want.httpGet)) return isObject(probe.httpGet) && probe.httpGet.path === want.httpGet.path;
    return true;
  });
  return container.probes
    .filter((probe) => !isRepos(probe))
    .map((probe) => {
      const kind = isObject(probe) ? probe : {};
      const target = isObject(kind.httpGet) ? kind.httpGet : isObject(kind.tcpSocket) ? kind.tcpSocket : {};
      return `${String(kind.type ?? 'unknown')} ${String(target.path ?? '-')} ${String(target.port ?? '-')}`;
    });
}

export function bodyWithProbes(containers, wanted, name) {
  if (!Array.isArray(wanted) || wanted.length === 0) throw new Error('the repo check must be a non-empty list of probes');
  const { index } = appContainer(containers, name);
  const next = containers.map((container, at) => (at === index ? { ...container, probes: wanted } : container));
  return { properties: { template: { containers: next } } };
}

const sameJson = (a, b) => {
  if (isObject(a) && isObject(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => sameJson(a[key], b[key]));
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, at) => sameJson(item, b[at]));
  return a === b;
};

/**
 * The problems with a PATCH body, read before it is sent; [] when it is exactly what bodyWithProbes makes from LIVE.
 * RFC 7396 (JSON Merge Patch) replaces an array whole, so a body that carried a partial containers array, another
 * container's probes, or a second startup probe would change the app in ways nobody asked for.
 */
export function bodyProblems(body, containers, wanted, name) {
  if (!Array.isArray(wanted) || wanted.length === 0) throw new Error('the repo check must be a non-empty list of probes');
  const { index } = appContainer(containers, name);
  const found = [];
  const template = body?.properties?.template;
  if (!isObject(body) || Object.keys(body).join() !== 'properties' || !isObject(body.properties) || Object.keys(body.properties).join() !== 'template'
    || !isObject(template) || Object.keys(template).join() !== 'containers') {
    return ['the body is not exactly { properties: { template: { containers } } }'];
  }
  const sent = template.containers;
  if (!Array.isArray(sent)) return ['the body has no containers array'];
  if (sent.length !== containers.length) found.push(`containers: sent ${sent.length}, the app has ${containers.length}`);
  containers.forEach((live, at) => {
    const got = sent[at];
    if (!isObject(got)) { found.push(`container ${at}: missing from the body`); return; }
    if (got.name !== live.name) found.push(`container ${at}: named ${JSON.stringify(got.name)}, the app has ${JSON.stringify(live.name)}`);
    if (at !== index) {
      if (!sameJson(got, live)) found.push(`container ${JSON.stringify(live.name)}: not the app's own, and it is not the one being changed`);
      return;
    }
    const { probes: sentProbes, ...restSent } = got;
    const { probes: _liveProbes, ...restLive } = live;
    if (!sameJson(restSent, restLive)) found.push(`container ${JSON.stringify(live.name)}: something other than its probes differs from the app's`);
    if (!Array.isArray(sentProbes) || sentProbes.length !== wanted.length) {
      found.push(`container ${JSON.stringify(live.name)}: sent ${Array.isArray(sentProbes) ? sentProbes.length : 'no'} probes, expected ${wanted.length}`);
      return;
    }
    for (const want of wanted) {
      const ofType = sentProbes.filter((probe) => isObject(probe) && probe.type === want.type);
      if (ofType.length !== 1) { found.push(`container ${JSON.stringify(live.name)}: ${ofType.length} ${want.type} probes sent, expected exactly 1`); continue; }
      // EXACTLY the repo's probe, both ways: the body is built with the repo's probes whole, so (unlike what Azure hands back) it carries no extra field.
      if (!sameJson(want, ofType[0])) found.push(`${live.name}.${want.type}: expected ${JSON.stringify(want)}, sent ${JSON.stringify(ofType[0])}`);
    }
  });
  return found;
}

/** One real GET of BASE/login, no cookie, no redirect followed. */
export async function loginAnswer(base, fetchImpl = fetch) {
  const url = `${String(base).replace(/\/+$/, '')}/login`;
  const response = await fetchImpl(url, { method: 'GET', redirect: 'manual', headers: {}, signal: AbortSignal.timeout(10_000) });
  return { url, status: response.status, location: response.headers.get('location') };
}

const FILE_MODES = { body: 2, same: 2, check: 2, foreign: 2, validate: 3 };

/** Splits `--name value` options out of the arguments; the rest are the positional ones. */
function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let at = 0; at < argv.length; at += 1) {
    if (argv[at].startsWith('--')) { options[argv[at].slice(2)] = argv[at + 1]; at += 1; } else positional.push(argv[at]);
  }
  return { positional, options };
}

async function main(argv) {
  const { positional, options } = parseArgs(argv);
  const [mode, first, second, third] = positional;
  if (mode === 'login') {
    if (!first) { console.error('usage: release-probes.mjs login BASE_URL [--attempts N] [--wait-seconds S]'); return 2; }
    const attempts = Math.max(1, Number(options.attempts ?? 3) || 3);
    const wait = Math.max(0, Number(options['wait-seconds'] ?? 5) || 0);
    let last = 'no answer';
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const answer = await loginAnswer(first);
        if (answer.status === 200) { console.log(`GET ${answer.url} with no cookie answered exactly 200 (no redirect followed).`); return 0; }
        if (answer.status >= 300 && answer.status < 400) {
          console.error(`::error::GET ${answer.url} with no cookie answered ${answer.status}${answer.location ? ` (Location: ${answer.location})` : ''}, not 200: /login must never redirect. Azure's startup check would still call this healthy.`);
          return 1;
        }
        last = `answered ${answer.status}`;
      } catch (error) {
        last = `failed (${error?.name ?? 'error'})`;
      }
      console.error(`  login attempt ${attempt} of ${attempts}: ${last}`);
      if (attempt < attempts) await new Promise((resolve) => { setTimeout(resolve, wait * 1000); });
    }
    console.error(`::error::GET ${String(first).replace(/\/+$/, '')}/login ${last} after ${attempts} attempts: it must answer exactly 200.`);
    return 1;
  }
  const files = FILE_MODES[mode];
  if (!files || !first || !second || (files === 3 && !third)) {
    console.error('usage: release-probes.mjs body|same|check|foreign LIVE_CONTAINERS.json REPO_PROBES.json [--container NAME]\n       release-probes.mjs validate BODY.json LIVE_CONTAINERS.json REPO_PROBES.json [--container NAME]\n       release-probes.mjs login BASE_URL');
    return 2;
  }
  const name = options.container;
  try {
    const live = readJson(mode === 'validate' ? second : first, 'the app\'s containers');
    const wanted = readJson(mode === 'validate' ? third : second, 'the repo check');
    if (mode === 'validate') {
      const body = readJson(first, 'the PATCH body');
      const problems = bodyProblems(body, live, wanted, name);
      for (const line of problems) console.error(`::error::the PATCH body is not what was meant to be sent: ${line}`);
      if (problems.length > 0) return 2;
      console.log('The PATCH body is exactly the app\'s containers with the repo\'s startup check on its own container.');
      return 0;
    }
    if (mode === 'body') {
      process.stdout.write(`${JSON.stringify(bodyWithProbes(live, wanted, name))}\n`);
      return 0;
    }
    if (mode === 'foreign') {
      const found = foreignProbes(live, wanted, name);
      for (const line of found) console.error(`::error::a health check on the serving version that this release does not send: ${line}`);
      return found.length === 0 ? 0 : 1;
    }
    const differences = probeDifferences(live, wanted, name);
    if (mode === 'same') return differences.length === 0 ? 0 : 1;
    if (differences.length === 0) { console.log('The startup check on this version is exactly the repo\'s.'); return 0; }
    for (const line of differences) console.error(`::error::startup check differs: ${line}`);
    return 1;
  } catch (error) {
    console.error(`::error::${error.message}`);
    return 2;
  }
}

if (process.argv[1]?.endsWith('release-probes.mjs')) main(process.argv.slice(2)).then((code) => process.exit(code));
