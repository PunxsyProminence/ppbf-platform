/**
 * THE LESSON HOLD IN THE APP (D2, D5; OD-2026-12-20-001). While this is true, knowledgeLadderWriter.ts refuses every
 * athlete_lesson row before any SQL. The table holds them too (pilot_knowledge_ladder_snapshots_lesson_hold_check), and the
 * reader never counts one (knowledgeLadderReader.ts LESSON_BAR_HELD). Lifting the three is a change of its own.
 *
 * One constant in a module of its own (#3005 comment 8149339760, F6): no option, environment variable or argument sets it aside
 * in the app, and knowledgeLadderWriter.test.ts scans for one. A database test stands in for this whole module instead.
 */
export const LESSON_ROWS_HELD: boolean = true;
