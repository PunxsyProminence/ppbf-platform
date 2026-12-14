# SPARREC-1 plan, PR a: sparring records a coach can read and act on

Lane SPARREC-1 (App Overwatch brief, 2026-12-12; findings from the outside
review REVIEW-3P, round 29 ranking). Read-only plan; nothing is built before
"OVERWATCH: GO". The PR body carries the same text.

Every finding below was re-read at **origin/main `6cd0b926`** (2026-12-12).
Paths are under `apps/web/`. Labels: OBSERVED (read in code, file:line at
`6cd0b926`), INFERRED, UNVERIFIED.

## Findings, confirmed at origin/main

| Finding | At origin/main | Evidence (OBSERVED) |
|---|---|---|
| 5B-F1 stop rule never shown in the recent list | CONFIRMED | `app/coach/sparring-exposure/page.tsx:1180` prints only `Stopped early: {entry.stop_reason}`. `entry.stop_rule_id` is read (`:277`) and the gym's current rules arrive with the list (`:305`, route `:403`), but nothing maps the id to its words. A segment stopped by a rule with no typed reason reads "Stopped early: " with nothing after it. |
| 5B-F2 older segments can be recorded but get no incident | CONFIRMED | The save takes a session date up to 365 gym days back (`app/api/pilot/coach/sparring-exposure/route.ts:130`, `:237-239`, "anything accepted here can still be read back"), and GET reads up to 365 (`:374`). The page offers windows of 7, 28 and 90 days only (`app/coach/sparring-exposure/page.tsx:248`, `:1137`), and the incident panel's segment pick is the page's list (`:1222`, `components/SparringIncidentsPanel.tsx:594`). A segment 91 to 365 days old is never offered, though the panel tells the coach to "Widen the window" (`SparringIncidentsPanel.tsx:597`). |
| 5B-F7 incident history shows segment number and record date, not the sparring day | CONFIRMED | `components/SparringIncidentsPanel.tsx:495-496`: type, `segment {row.segment_number}`, `recorded {recorded_at}`. Segment numbers restart each day, so two incidents in segment 1 on different days look alike. The read does not carry the day: `src/server/pilot/sparringIncidents.ts:97-112` selects `e.segment_number` but not `e.sparring_day`/`session_date`, though it already joins `pilot.sparring_exposure e`. Its only reader is the coach route (`app/api/pilot/coach/sparring-incidents/route.ts:35`; grep of imports). |
| 18D-F6 backdated entry can push a later week over the cap unwarned | CONFIRMED | `app/api/pilot/coach/sparring-exposure/route.ts:475` checks a save against the 7 gym days ending on the saved day only (`capCheck(..., saved.session_date ?? gymToday(), ...)`; `src/server/pilot/sparringExposure.ts:639-659` counts `between ($3 - 6) and $3`). A hard/open day D also sits in the windows ending D+1..D+6; one of those can go over the coach-set most with no line said. |
| 24D-F3 log recovered after a lost reply loses its calculation-failed line | CONFIRMED | `app/athlete/dashboard/sparring/page.tsx:336-357`: a POST with no answer whose number the read-back finds is added to `stored` and counted saved (`confirmed`), but `calculationFailed` is read only from answered POSTs (`:315`, `:370`). The route runs the calculations after the store and says so only in its answer (`app/api/pilot/shadow/formulas/observations/route.ts:539-618`), so a recovered number whose calculations failed is told "Saved" with no `CALCULATION_NOT_RUN` line (`page.tsx:1118-1119`), and a retry never resends a stored key. SPAR-3: no open PR (open-PR list read 2026-12-12); its void work is on main (`page.tsx:278`). |

None is already fixed. No ruling in `docs/current/OWNER_DECISIONS.md` covers
or blocks any of them (searched: stop rule, sparring window, backdated, cap,
calculation, OBS-1, sparring_day).

## The fix per finding

### 5B-F1 (page.tsx)
- In the recent list, a stopped-early entry with `stop_rule_id` names the rule:
  "Stopped early: <rule words>" from `recent.stop_rules`, then the typed reason
  if any. A rule id no longer in the gym's current list reads "a stop rule no
  longer in the gym's list" (never blank, never a raw id). No rule and no reason:
  "Stopped early." (no dangling colon).

### 5B-F2 (page.tsx, SparringIncidentsPanel.tsx)
- Add a 365-day window: `WINDOWS = [7, 28, 90, 365]`, the route's own read bound
  (`MAX_WINDOW_DAYS`), so every segment the save accepts can be picked for an
  incident. The panel's "Widen the window" line stays true; at 365 it says the
  oldest a segment can be. A window of 365 can hit the existing 100-entry list
  cap; that is already said on screen ("Showing the latest N entries", `:1155`)
  and left as is.

### 5B-F7 (SparringIncidentsPanel.tsx, + sparringIncidents.ts: see the question)
- The read adds the segment's day, `coalesce(e.session_date, linked.occurred_on)`
  as the list read already does (`sparringExposure.ts` list), returned as
  `sparring_day`; the row reads "<type> · <sparring day> · segment N · recorded
  <date>". A row without a day (older server) keeps today's words.

### 18D-F6 (route.ts, sparringExposure.ts)
- New read `worstHardOrOpenWeekThrough(org, athlete, fromDay, toDay)` in
  `sparringExposure.ts`: for each end day from the saved day to
  min(saved day + 6, today), the same count as `countHardOrOpenSparringDays`,
  returning the highest count and its end day (earliest on a tie). One query
  (generate_series over the end days).
- On POST, for a hard/open entry only, the cap check uses that worst window: the
  existing `hard_open_days_over_cap` warning, unchanged words, naming the window
  that went over ("in the 7 gym days ending <that day>"). Not a new warning kind;
  a today entry is unchanged (its only window is today's). A count that fails is
  null and says "could not be counted", as now. `hard_open_days_in_7` /
  `through_day` keep meaning the saved day. GET unchanged.

### 24D-F3 (athlete dashboard sparring page.tsx)
- A lost non-contact number the read-back finds is sent once more in the same
  press with its same key (contact numbers already go again, `:349-351`). The
  route answers a stored key with the stored row and runs the context's
  calculations again (`route.ts:597-608`, idempotent by calculation key), so its
  answer carries the true `calculation.failed`. If that answer comes back, it
  counts saved and its calculation line is said; if it is lost too, the number
  stays unconfirmed and goes again on the next press, as a lost contact number
  does now. No new message: the existing `CALCULATION_NOT_RUN` line.

## Who reads and writes: unchanged
No role, gate, `requireRole`, reader, consent rule or audit row changes. 5B-F7
adds one column (the sparring day of a segment the coach can already read) to
a coach-only read.

## Question

QUESTION FOR App Overwatch: may PR a also edit `src/server/pilot/sparringIncidents.ts` (one select column and one type field) for 5B-F7?
- **A (recommended): yes, add it to the allowlist.** The day comes from the stored segment, so every incident shows its day, in or out of the window on screen. About 4 lines.
- **B: no; the panel looks the day up in the segments the page has read.** Only incidents whose segment is in the window on screen get a day; others keep today's words.
PLAIN: the incident list needs the day of the sparring, and the file that reads incidents is not on this lane's list.
Checked, not answered in: docs/current/OWNER_DECISIONS.md, docs/current/CLOUD_LANE_RULES.md, this lane's brief, PR comments (none yet).

## PR split, allowlist, size
One PR (a). Files: `app/coach/sparring-exposure/page.tsx`,
`components/SparringIncidentsPanel.tsx`,
`app/api/pilot/coach/sparring-exposure/route.ts`,
`src/server/pilot/sparringExposure.ts`, `app/athlete/dashboard/sparring/page.tsx`,
(A) `src/server/pilot/sparringIncidents.ts`, and their tests. No migration.
Size: about 120 changed lines outside tests. No open PR holds these files
(open-PR list read 2026-12-12).

## Named test
`npx jest app/coach/sparring-exposure app/athlete/dashboard/sparring app/api/pilot/coach/sparring-exposure components/SparringIncidentsPanel`
with new cases per finding, plus the pg case for the worst-week read in
`src/server/pilot/sparringExposureSessionDate.pg.test.ts` (and the incident day in
`sparringIncidents.pg.test.ts` under A), run by CI. Negative control: the new
cases run against origin/main's source and fail.

MIGRATIONS: NONE
