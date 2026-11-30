import path from 'node:path';

import { closePool } from '../src/server/pilot/db';
import { FEDERAL_WORKS_FILE, RIGHTS_LIST_FILE, runRightsApply } from '../src/server/pilot/libraryRightsApply';
import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// R8 rights apply (OD-2026-11-29-002 Q4; OD-2026-11-29-004; plan
// docs/current/R8_LICENSED_EXCERPTS_PLAN.md). Behaviour and reasoning live in
// src/server/pilot/libraryRightsApply.ts, where the tests reach it; this is the
// thin shell. Always the platform shelf (__platform__).
//
//   PPBF_RIGHTS_ACTOR_ID               the platform owner's exact account_id
//   PPBF_RIGHTS_APPLY                  'true' to write; anything else is a dry run
//   PPBF_RIGHTS_CONFIRM                apply only: APPLY LIBRARY RIGHTS
//   PPBF_RIGHTS_EXPECT_FINGERPRINT     apply only: the dry run's plan_fingerprint
//   PPBF_RIGHTS_ALLOW_MISSING          'true' lets listed ids the shelf lacks pass
//                                      (staging); otherwise a missing row blocks
//
// It never reads a local env file: AZURE_POSTGRES_CONNECTION_STRING must come
// from the environment and must name the database declared in
// PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE (lib/postgres-write-target.mjs),
// in dry-run as well, so the plan an operator reviews is the target's plan.

const REPO_ROOT = path.resolve(__dirname, '../../..');

async function main(): Promise<void> {
  const connectionString = process.env.AZURE_POSTGRES_CONNECTION_STRING ?? '';
  const target = assertDeclaredWriteTargetFromEnv(connectionString);

  // Printed before anything is read, so a wrong target is visible at once.
  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);

  await runRightsApply({
    target: `${target.hostname}/${target.database}`,
    actorAccountId: process.env.PPBF_RIGHTS_ACTOR_ID ?? '',
    inputs: {
      rightsListFile: path.join(REPO_ROOT, RIGHTS_LIST_FILE),
      federalWorksFile: path.join(REPO_ROOT, FEDERAL_WORKS_FILE),
    },
    allowMissing: process.env.PPBF_RIGHTS_ALLOW_MISSING === 'true',
    apply: process.env.PPBF_RIGHTS_APPLY === 'true',
    confirm: process.env.PPBF_RIGHTS_CONFIRM,
    expectedFingerprint: process.env.PPBF_RIGHTS_EXPECT_FINGERPRINT?.trim(),
    log: (line) => console.log(line),
  });
}

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const code = /^([A-Z_]+):/.exec(message)?.[1] ?? 'FAILED';
    console.error(`apply-library-rights: ${message}`);
    console.error(JSON.stringify({ event: 'library_rights.refused', reason: code }));
    process.exitCode = 1;
  })
  .finally(() => closePool());
