/**
 * THE LESSON HOLD IN THE APP (D2, D5; OD-2026-12-20-001). While this is true, knowledgeLadderWriter.ts refuses every
 * athlete_lesson row before any SQL. Two more stand behind it, and neither does as much: the table refuses a row with a label or a
 * decided ruling C verdict (pilot_knowledge_ladder_snapshots_lesson_hold_check) and would take one with neither, and the reader lists
 * a lesson row to staff as one that does not count (knowledgeLadderReader.ts LESSON_BAR_HELD). Lifting the three is a change of its own.
 *
 * One constant in a module of its own (#3005 comment 8149339760, F6): no option, environment variable or argument sets it aside
 * in the app, and knowledgeLadderWriter.test.ts scans for one. A database test stands in for this whole module instead.
 */
export const LESSON_ROWS_HELD: boolean = true;
