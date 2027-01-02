/**
 * Saves the SHADOW knowledge ladder for every gym, once, at the last review point (SIA-02). The work is
 * src/server/pilot/knowledgeLadderSweep.ts; .github/workflows/knowledge-ladder-save.yml runs this nightly.
 *
 *   SWITCH        PPBF_SHADOW_KNOWLEDGE_LADDER_WRITER, checked first. Anything but exactly true: says it is off, opens no
 *                 connection and ends green, whatever else is set.
 *   TARGET GUARD  Refuses unless PPBF_EXPECTED_POSTGRES_HOSTNAME and PPBF_EXPECTED_POSTGRES_DATABASE match the connection
 *                 string (scripts/lib/postgres-write-target.mjs).
 *   DRY RUN       Default. Evaluates everything and saves nothing. PPBF_KNOWLEDGE_LADDER_SAVE_APPLY=true saves.
 *   ONE LINE OUT  One JSON line of counts and machine codes. The log is public and the athletes are minors, so no id and no
 *                 error text, the connection string least of all. db.ts may add its own line, a fixed sentence and a code,
 *                 when an idle connection drops.
 *
 * Usage: npm run pilot:save-knowledge-ladder
 */

import { assertDeclaredWriteTargetFromEnv } from './lib/postgres-write-target.mjs';

function emit(line: Record<string, unknown>, stream: NodeJS.WriteStream = process.stdout): void {
  stream.write(`${JSON.stringify(line)}\n`);
}

async function main(): Promise<void> {
  // These modules open no connection when imported; the pool opens on first use.
  const [{ failureCode, runKnowledgeLadderSweep }, { isKnowledgeLadderWriterEnabled }, { closePool }] = await Promise.all([
    import('../src/server/pilot/knowledgeLadderSweep'),
    import('../src/server/pilot/knowledgeLadderWriter'),
    import('../src/server/pilot/db'),
  ]);
  if (!isKnowledgeLadderWriterEnabled()) {
    emit({ event: 'knowledge_ladder.save.off' });
    return;
  }
  const apply = process.env.PPBF_KNOWLEDGE_LADDER_SAVE_APPLY === 'true';
  try {
    assertDeclaredWriteTargetFromEnv(process.env.AZURE_POSTGRES_CONNECTION_STRING ?? '');
  } catch (error) {
    emit({ event: 'knowledge_ladder.save.refused', reason: failureCode(error) }, process.stderr);
    process.exitCode = 1;
    return;
  }
  try {
    const done = apply ? 'applied' : 'dry_run';
    // Two lines, the patterns' before the lessons begin, so a run that ends among the lessons has still said what it saved.
    const summary = await runKnowledgeLadderSweep({ apply, patternsDone: (patterns) => emit({ event: `knowledge_ladder.save.${done}`, ...patterns }) });
    emit({ event: `knowledge_ladder.lessons.${done}`, ...summary.lessons });
    // Everything was tried; one failure still fails the run.
    if (summary.failed + summary.lessons.failed > 0) process.exitCode = 1;
  } catch (error) {
    emit({ event: 'knowledge_ladder.save.failed', reason: failureCode(error) }, process.stderr);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}

// A connection lost during a plain query() is an 'error' event that nothing hears (the writer hears its own; db.ts listens on
// idle connections only). Without this, node would print the error itself. The run ends here; what it had saved stays saved.
process.on('uncaughtException', () => {
  emit({ event: 'knowledge_ladder.save.failed', reason: 'CONNECTION_LOST_OR_UNCAUGHT' }, process.stderr);
  process.exit(1);
});

main().catch(() => {
  emit({ event: 'knowledge_ladder.save.failed', reason: 'UNKNOWN' }, process.stderr);
  process.exit(1);
});
