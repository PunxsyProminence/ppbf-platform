import path from 'node:path';

import { closePool } from '../src/server/pilot/db';
import { REGISTER_LIST_FILE, runRegistration } from '../src/server/pilot/libraryR8Registration';
import { FEDERAL_WORKS_FILE, RIGHTS_LIST_FILE, RightsApplyRefusal, runRightsApply } from '../src/server/pilot/libraryRightsApply';
import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

// R8 rights apply (OD-2026-11-29-002 Q4; OD-2026-11-29-004; plan
// docs/current/R8_LICENSED_EXCERPTS_PLAN.md). Behaviour and reasoning live in
// src/server/pilot/libraryRightsApply.ts, where the tests reach it; this is the
// thin shell. Always the platform shelf (__platform__).
//
//   PPBF_RIGHTS_OPERATION              'rights' (the default) or 'register' (R8-2:
//                                      the 86 sources, libraryR8Registration.ts)
//   PPBF_RIGHTS_ACTOR_ID               the platform owner's exact account_id
//   PPBF_RIGHTS_APPLY                  'true' to write; anything else is a dry run
//   PPBF_RIGHTS_CONFIRM                apply only: APPLY LIBRARY RIGHTS (rights) or
//                                      REGISTER LIBRARY SOURCES (register)
//   PPBF_RIGHTS_EXPECT_FINGERPRINT     apply only: the dry run's plan_fingerprint
//   PPBF_RIGHTS_ALLOW_MISSING          'true' lets listed ids the shelf lacks pass
//                                      (staging); otherwise a missing row blocks
//
// It never reads a local env file: AZURE_POSTGRES_CONNECTION_STRING must come
// from the environment and must name the database declared in
// PPBF_EXPECTED_POSTGRES_HOSTNAME / _DATABASE (lib/postgres-write-target.mjs),
// in dry-run as well, so the plan an operator reviews is the target's plan.

const REPO_ROOT = path.resolve(__dirname, '../../..');
// The platform shelf: the one organization this run may write (the module
// refuses any other, by its actor check).
const PLATFORM_SHELF = '__platform__';

async function main(): Promise<void> {
  const connectionString = process.env.AZURE_POSTGRES_CONNECTION_STRING ?? '';
  const target = assertDeclaredWriteTargetFromEnv(connectionString);

  // Printed before anything is read, so a wrong target is visible at once.
  console.log(`target_hostname: ${target.hostname}`);
  console.log(`target_database: ${target.database}`);

  const operation = process.env.PPBF_RIGHTS_OPERATION?.trim() || 'rights';
  const common = {
    target: `${target.hostname}/${target.database}`,
    organizationId: PLATFORM_SHELF,
    actorAccountId: process.env.PPBF_RIGHTS_ACTOR_ID ?? '',
    apply: process.env.PPBF_RIGHTS_APPLY === 'true',
    confirm: process.env.PPBF_RIGHTS_CONFIRM,
    expectedFingerprint: process.env.PPBF_RIGHTS_EXPECT_FINGERPRINT?.trim(),
    log: (line: string) => console.log(line),
  };
  console.log(`operation: ${operation}`);
  if (operation === 'rights') {
    await runRightsApply({
      ...common,
      inputs: {
        rightsListFile: path.join(REPO_ROOT, RIGHTS_LIST_FILE),
        federalWorksFile: path.join(REPO_ROOT, FEDERAL_WORKS_FILE),
      },
      allowMissing: process.env.PPBF_RIGHTS_ALLOW_MISSING === 'true',
    });
  } else if (operation === 'register') {
    await runRegistration({ ...common, registerListFile: path.join(REPO_ROOT, REGISTER_LIST_FILE) });
  } else {
    throw new RightsApplyRefusal('UNKNOWN_OPERATION', 'PPBF_RIGHTS_OPERATION must be rights or register');
  }
}

main()
  .catch((error: unknown) => {
    // A refusal of this tool or of the actor check carries ids and codes only and
    // prints whole. Anything else (a database error) prints its name, code and
    // constraint only: a database error's message or detail can quote a row
    // (pilot-cleanup-audit-test-records.mjs, the same rule).
    const name = error instanceof Error ? error.name : 'UnknownError';
    const refusal = name === 'RightsApplyRefusal' || name === 'ContentImportRefusal' || /^[A-Z_]*POSTGRES[A-Z_]*$/.test(error instanceof Error ? error.message : '');
    const fields = error && typeof error === 'object' ? (error as { code?: unknown; constraint?: unknown }) : {};
    const reason = refusal
      ? (/^([A-Z_]+)/.exec((error as Error).message)?.[1] ?? name)
      : typeof fields.code === 'string' && /^[0-9A-Z]{5}$/.test(fields.code) ? 'DATABASE_ERROR' : name;
    if (refusal) console.error(`apply-library-rights: ${(error as Error).message}`);
    console.error(JSON.stringify({
      event: 'library_rights.refused',
      reason,
      code: !refusal && typeof fields.code === 'string' ? fields.code : undefined,
      constraint: !refusal && fields.constraint != null ? String(fields.constraint) : undefined,
    }));
    process.exitCode = 1;
  })
  .finally(() => closePool());
