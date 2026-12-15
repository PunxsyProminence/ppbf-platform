#!/usr/bin/env node
// release-serving-version: which version of the Container App is serving, and
// has the app gone back from a later release? (lane GOBACK-1, PR a)
//
// WHY THIS EXISTS. The rollback guard of the two production release workflows
// read the running image and release label from the app's own settings
// (`az containerapp show ... properties.template`), which are the NEWEST
// version's. App Overwatch saw on staging (2026-12-14) that the newest version
// can be one that never started while an older one serves every request: it
// read trafficWeight 100 and Provisioned the whole time. So "what runs" has to
// come from the version list, and only a version that is Running AND Healthy
// serves.
//
// It also answers a second question the guard never asked. After a go-back
// from a bad commit Y to an older X, main's newest commit still contains Y,
// and to the guard it looked like an ordinary step forward from X. Here: a
// version made BEFORE the serving one whose label is a commit that strictly
// descends from the serving label means the app went back from that commit.
// The version list is the record, so a go-back by hand
// (`az containerapp revision copy`) is seen too, and nothing has to be cleared:
// once a commit containing Y is serving again, no earlier version descends
// from it.
//
// INPUT. stdin: a JSON array, one object per version, exactly the fields the
// workflow asks Azure for and no others (the full answer holds every setting
// of the app, so it is never asked for, printed or saved):
//   { name, created, running, health, image, label }
// `label` is the PPBF_RELEASE_SHA env value list ([value] or [] or null).
// Argument: --latest <name>, the app's latestRevisionName.
//
// OUTPUT. stdout, KEY=value lines and nothing else:
//   REF_SOURCE      serving | newest
//   REF_NAME        the version the guard compares with
//   REF_IMAGE       its image
//   REF_SHA         its label, or empty
//   NEWEST_NAME     the newest version (latestRevisionName)
//   NEWEST_SHA      its label, or empty
//   NEWEST_STATE    its runningState/healthState
//   WENT_BACK_FROM  the commit the app went back from, or empty
// A field holding a line break is a refusal: one value must not be able to
// write another.
// stderr: what was read, in words. Exit 1 is a refusal, and says why.
//
// THE RULES (App Overwatch on #2799, 2026-12-14):
//   - Serving = runningState starting "Running" with healthState "Healthy".
//     Azure also has a "running at its largest size" state; its spelling was
//     not seen (the SDK enum in azure-mgmt-appcontainers 5.1.0 lists only
//     Running, Processing, Stopped, Degraded, Failed, Unknown, and the CLI
//     passes the service's string through), so a state that BEGINS with
//     "Running" counts. Degraded does not.
//   - Exactly one serving: it is the reference.
//   - None serving: a version reads unhealthy as soon as one copy fails its
//     readiness check, so this is not a refusal. The reference is the newest
//     version (latestRevisionName), which is what the guard compared with
//     before this change, so a repair can still go out. The go-back test
//     still runs against it.
//   - Two or more serving, or a list that cannot be read: refused, showing
//     the states read.
//   - A newest version not in the list: refused, whether or not a version
//     serves, with the same words. The list and latestRevisionName are two
//     separate reads, so a version made between them can do this, and the
//     newest-version check must never be skipped without a word.
//   - Went back: among versions created before the reference whose label is a
//     40-hex commit in this repository that strictly descends from the
//     reference label, the newest by creation time. Labels that are not such a
//     commit are ignored and named.
//
// It runs only git (merge-base, cat-file) with argument lists, never a shell.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;

function refuse(message, versions) {
  process.stdout.write(`::error::${message}\n`);
  if (versions) {
    process.stderr.write('States read (name, created, runningState, healthState):\n');
    for (const v of versions) {
      process.stderr.write(`  ${v.name} ${v.created ?? '-'} ${v.running ?? '-'} ${v.health ?? '-'}\n`);
    }
  }
  process.exit(1);
}

function labelOf(version) {
  const raw = Array.isArray(version.label) ? version.label[0] : version.label;
  return typeof raw === 'string' ? raw : '';
}

function isCommit(sha) {
  if (!SHA.test(sha)) return false;
  return spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`], { stdio: 'ignore' }).status === 0;
}

/** true / false; anything but git's own 0 or 1 is a refusal, not a "no". */
function isAncestor(older, newer) {
  const r = spawnSync('git', ['merge-base', '--is-ancestor', older, newer], { stdio: 'ignore' });
  if (r.status === 0) return true;
  if (r.status === 1) return false;
  refuse(`git could not say whether ${older} is an ancestor of ${newer}. Refusing rather than guessing.`);
  return false;
}

export function isServing(version) {
  return typeof version.running === 'string' && version.running.startsWith('Running')
    && version.health === 'Healthy';
}

function main() {
  const at = process.argv.indexOf('--latest');
  const latest = at === -1 ? '' : (process.argv[at + 1] ?? '');
  if (!latest) refuse('No newest version name was given (--latest). Refusing.');

  let versions;
  try {
    versions = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    refuse('The version list could not be read as JSON. Refusing: not looking is not the same as nothing there.');
  }
  if (!Array.isArray(versions) || versions.length === 0) {
    refuse('The version list came back empty or was not a list. Refusing.');
  }
  for (const v of versions) {
    if (v && typeof v === 'object'
      && [v.name, v.created, v.running, v.health, v.image, labelOf(v)].some((x) => typeof x === 'string' && /[\r\n]/.test(x))) {
      refuse('A field in the version list holds a line break. Refusing.');
    }
    // A state is text or nothing. Anything else (a list, an object) would be
    // written out as text below, line breaks and all.
    if (v && typeof v === 'object' && [v.running, v.health].some((x) => x !== undefined && x !== null && typeof x !== 'string')) {
      refuse('A version in the list has a state that is not text. Refusing.');
    }
    if (!v || typeof v !== 'object' || typeof v.name !== 'string' || !v.name
      || typeof v.created !== 'string' || Number.isNaN(Date.parse(v.created))) {
      refuse('A version in the list has no name or no creation time. Refusing.', versions.filter((x) => x && typeof x === 'object'));
    }
  }

  const serving = versions.filter(isServing);
  if (serving.length > 1) {
    refuse(`${serving.length} versions read Running and Healthy at once (${serving.map((v) => v.name).join(', ')}). `
      + 'Which one serves cannot be told. Read again in a few minutes and dispatch again.', versions);
  }

  const newest = versions.find((v) => v.name === latest);
  if (!newest) {
    refuse(`The newest version ${latest} is not in the list. A version may have been made between the two reads. `
      + 'Read again and dispatch again. Refusing.', versions);
  }

  let ref;
  let source;
  if (serving.length === 1) {
    [ref] = serving;
    source = 'serving';
  } else {
    ref = newest;
    source = 'newest';
    process.stdout.write(`::warning::No version reads Running and Healthy. Comparing with the newest version, ${latest}, as this guard did before.\n`);
    process.stderr.write('States read (name, created, runningState, healthState):\n');
    for (const v of versions) process.stderr.write(`  ${v.name} ${v.created} ${v.running ?? '-'} ${v.health ?? '-'}\n`);
  }

  const refSha = labelOf(ref);
  const counts = {};
  for (const v of versions) counts[`${v.running ?? '-'}/${v.health ?? '-'}`] = (counts[`${v.running ?? '-'}/${v.health ?? '-'}`] ?? 0) + 1;
  process.stderr.write(`Read ${versions.length} versions: ${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ')}.\n`);
  process.stderr.write(`Comparing with ${ref.name} (${source}), label ${refSha || '<none>'}.\n`);

  let wentBackFrom = '';
  if (isCommit(refSha)) {
    const refTime = Date.parse(ref.created);
    const ignored = [];
    const later = [];
    for (const v of versions) {
      if (v === ref || Date.parse(v.created) >= refTime) continue;
      const label = labelOf(v);
      if (!label || label === refSha) continue;
      if (!isCommit(label)) { ignored.push(`${v.name} (${label})`); continue; }
      if (isAncestor(refSha, label)) later.push(v);
    }
    if (ignored.length) process.stderr.write(`Labels that are not a commit here, ignored: ${ignored.join(', ')}.\n`);
    later.sort((a, b) => Date.parse(b.created) - Date.parse(a.created) || b.name.localeCompare(a.name));
    if (later.length) {
      wentBackFrom = labelOf(later[0]);
      process.stderr.write(`Made before ${ref.name}, with a later commit: ${later.map((v) => `${v.name} ${labelOf(v)}`).join(', ')}.\n`);
    }
  } else {
    process.stderr.write('The reference version has no label that is a commit here, so the go-back test cannot run.\n');
  }

  const image = typeof ref.image === 'string' ? ref.image : '';
  // The newest version too: the guard still refuses a release older than it
  // when an older version is the one serving (a stale dispatch while the
  // newer release is still starting must not slip past).
  const newestSha = labelOf(newest);
  const newestState = `${newest.running ?? '-'}/${newest.health ?? '-'}`;
  const fields = [['REF_SOURCE', source], ['REF_NAME', ref.name], ['REF_IMAGE', image], ['REF_SHA', refSha],
    ['NEWEST_NAME', newest.name], ['NEWEST_SHA', newestSha], ['NEWEST_STATE', newestState], ['WENT_BACK_FROM', wentBackFrom]];
  // The last word on "one value cannot write another": every value, as written.
  if (fields.some(([, value]) => /[\r\n]/.test(String(value)))) refuse('A value to be written holds a line break. Refusing.');
  process.stdout.write(fields.map(([key, value]) => `${key}=${value}\n`).join(''));
}

// Importable for tests without reading stdin.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  main();
}
