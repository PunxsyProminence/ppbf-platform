# LOCKSCAN-1 plan: a lock-order test that reads all of its files

Plan only. Nothing is built. Measured at origin/main `721ae84`, 2026-12-13.

## Finding, confirmed

`apps/web/src/server/pilot/guardianLinkLockOrderSource.test.ts` parses every file
with `ts.ScriptKind.TSX` (`literals()`, line 49; `unguardedLinkInserts()`, line 118).
OBSERVED by running the TypeScript parser over every file under `src/`, `app/` and
`scripts/` that names `guardian_links`:

- `src/server/pilot/staffProvisioning.ts` parses with **308 errors** as TSX and **0**
  as TS. In TSX a `<T>` cast is read as a JSX tag, so the parser loses the file.
- No other scanned file has a parse error in either mode.
- What the test now sees that it did not: the `insert into pilot.guardian_links` at
  `staffProvisioning.ts:780` (inserts seen: 0 before, 1 after). Locks seen: 5 before
  and after (that file holds none; `select ... guardian_links` at :724 has no lock clause).
- That insert is preceded by `lockConsentSet(..., 'exclusive')` at :777, so with the
  fix the "every insert takes the exclusive lock first" test stays green. The code
  does not break the rule; no QUESTION needed.

## Other source-reading tests with the same mistake

Searched `apps/web` (grep for `createSourceFile` / `ScriptKind`, then for other
parsers: babel, acorn, estree, ts-morph, `createProgram`, `transpileModule`). Seven
files parse source with the TypeScript API:

| File | Script kind | Same mistake? |
|---|---|---|
| `guardianLinkLockOrderSource.test.ts` | TSX for every file | **yes** |
| `components/parentCopyNoDoubleHyphen.test.ts` | TSX | no: reads a fixed list, all `.tsx` |
| `scripts/css-layer-collisions.mjs` | TSX | no: walks `.tsx` files only |
| `components/escalationMedicalStopMark.test.tsx` | by extension | no |
| `components/mediaConsentWords.test.ts` | by extension | no |
| `src/server/pilot/guardianLinkAdultRefusal.test.ts` | by extension | no |
| `src/server/pilot/shadowChatSensitivity.test.ts` | inferred from file name | no |

So the fix is one file. Counts for the others: 0 files change what they see.
Not checked: tests that read source with a regex and no parser (not this mistake).

## Fix

In `guardianLinkLockOrderSource.test.ts` only:

1. One `parseSource(file, text)`: `.tsx` -> TSX, `.mjs` -> JS, otherwise TS (as
   `guardianLinkAdultRefusal.test.ts` already does).
2. It throws if the parse has any diagnostics (`parseDiagnostics`), so a file the
   parser cannot read fails the test with the file name and error count.
3. `literals`, `guardianLinkLocks` and `unguardedLinkInserts` take the file name.
4. New cases: a `.ts` fixture with a `<T>` cast before a lock and before an insert is
   read; a deliberately broken fixture makes `parseSource` throw; `staffProvisioning.ts`
   parses clean and its insert is counted (floor: at least 3 writers found, was 2).

I ran steps 1 to 3 on a scratch copy: all 6 existing tests pass.

## Named test and negative control

`npx jest src/server/pilot/guardianLinkLockOrderSource.test.ts` (run from `apps/web`).
Negative control: the new cases run against origin/main's TSX parse and must fail
(the `<T>` fixture reads as 0 locks/inserts; no parse error is raised; the
`staffProvisioning.ts` insert count is 0). Recorded in the build PR.

## Allowlist and size

- `apps/web/src/server/pilot/guardianLinkLockOrderSource.test.ts` only. Test file only,
  so 0 lines outside tests. No product code, no migration, no role/gate change.
- Not touched: the brief file, `docs/current/ACTIVE_WORK.md`.
- Open PRs checked: dependency bumps and plan PRs only; none lists this file.

## Questions

None. Checked, not answered in: the brief, CLOUD_LANE_RULES, AGENT_KERNEL.
