# Sign-off pack, 2026-12

**Lane SIGNOFF-PACK (records only, no code).** Started by App Overwatch 2026-12-06 under the approved finish plan (step 3: make the signed-in sign-off walks fast). Labels: OBSERVED (read in a file), INFERRED, UNVERIFIED.

**What this is.** The 53 modules that are `PENDING_SIGN_OFF` and BUILT, in walks of about 10, riskiest first. A person opens the page, signs in as the role named, and checks the row. Nothing here changes any module's status: **a module moves to `SIGNED_OFF` only on Jason's word** for that module, and the walk's Result is written in the walkthrough file, not here.

**Sources (all OBSERVED).**
- Which modules: `docs/current/COMPLETION_MEASUREMENT_2026-12-06.md`, all-items table, rows with source `M###`, BUILT column `YES`, signed-off column `PENDING_SIGN_OFF`: 53 rows. The 100 module files that had no `ManualVerification` row were all DRAFT (90) or MAPPED (10), so none of them is built; they are now `PENDING_SIGN_OFF` and are not in this pack. Modules already `SIGNED_OFF` are not in it either.
- What to check: `docs/capabilities/SIGN_OFF_WALKTHROUGH.md` (checked against code 2026-09-29), one row per module, numbered by module. Every one of the 53 has a row there, so each row below points to it instead of repeating it. The brief named `docs/current/SIGN_OFF_WALKTHROUGH.md`; the file is under `docs/capabilities/` (`docs/current/SIGN_OFF_GUIDE.md` is an archive pointer).
- Page and role: the walkthrough's "Where to try it" and "Sign in as", spot-checked against each page's `allowedRoles` on main (`apps/web/app/**/page.tsx`): all 13 pages the walkthrough names without a module `Code` page exist, the module-cited pages were read, and a fresh reviewer re-read 10 rows plus 14 other pages; not every one of the 53 was re-read, and the walkthrough itself is from 2026-09-29. Role names only: Coach, Org admin (the gym admin, not the platform account), Athlete, Guardian (the linked parent of a test athlete).

**Before any walk.** Use a test athlete and test guardian. These checks write real records, and some cannot be undone (126 milestones, 127 votes); approving a source (139, 141) changes the real SHADOW library; a Tell Us test (198) waits in the safeguarding queue until an org admin closes it (walkthrough, "These steps write real records").

**How the order was made (INFERRED; Jason can re-order).**
1. Minors' data: guardian- and athlete-facing pages, and any page that writes one athlete's or family's own record.
2. Safety: holds, safety gates, pain reports, safety review, compliance and escalations, readiness and contact restriction.
3. Money: **none.** No module in the 53 cites a payment, billing, checkout, invoice or donation file in its `Code` row (OBSERVED, search of the 53 `Code` rows).
4. The rest: coach tools, dashboards, governance, evidence, admin.
Each row carries its tier number. Inside a tier, guardian and athlete pages come first, then coach, then org admin, so a walk changes login as little as possible.

## Walks

### Walk 1 (11 items; tier 1)

| # | Tier | Module | Open | Sign in as | Check |
|---|------|--------|------|------------|-------|
| 084 | 1 | Guardian Safety Report Engine | `/parent/safety` | Guardian | Walkthrough row 084. |
| 087 | 1 | Guardian Observation Engine | `/parent/dashboard`, then `/coach/decision-loop` | Guardian, then Coach | Walkthrough row 087. |
| 090 | 1 | Family Communication Engine | `/coach/decision-loop`, then `/parent/dashboard` | Coach, then Guardian | Walkthrough row 090. |
| 094 | 1 | Parent Confirmation System | `/schedule` | Guardian | Walkthrough row 094. |
| 095 | 1 | Home Barrier Reporting System | `/parent/dashboard`, then `/coach/environment/intake-router` | Guardian, then Coach | Walkthrough row 095. |
| 096 | 1 | Transportation / Attendance Barrier Tracker | Same as 095 | Guardian, then Coach | Walkthrough row 096. |
| 198 | 1 | Athlete Voice Module | "Tell Us" in the header, then `/admin/escalations` | Athlete, then Org admin, then Coach | Walkthrough row 198. |
| 011 | 1 | Goal Management System | `/athlete/dashboard` | Athlete | Walkthrough row 011. |
| 039 | 1 | Punch Quality / Volume Engine | `/athlete/dashboard/sparring`, then `/coach/athlete-intelligence` | Athlete, then Coach | Walkthrough row 039. |
| 104 | 1 | Bodyweight Tracking | `/athlete/dashboard/sparring`, then `/coach/athlete-intelligence` | Athlete, then Coach | Walkthrough row 104. |
| 126 | 1 | Recognition / Achievement Engine | `/coach/recognition` | Coach | Walkthrough row 126. |

### Walk 2 (11 items; tier 1, 2)

| # | Tier | Module | Open | Sign in as | Check |
|---|------|--------|------|------------|-------|
| 001 | 1 | Athlete Profile System | `/coach/passbook-gaps` | Coach | Walkthrough row 001. |
| 002 | 1 | Raw Observation Intake System | `/coach/decision-loop` | Coach | Walkthrough row 002. |
| 006 | 1 | Training Assignment System | `/coach/progression-intelligence` | Coach | Walkthrough row 006. |
| 027 | 1 | Testing / Retest Engine | `/coach/assessments` | Coach | Walkthrough row 027. |
| 038 | 1 | Boxing Skill Tracking Engine | `/coach/assessments` | Coach | Walkthrough row 038. |
| 042 | 1 | Round Performance Engine | No screen listed in the walkthrough | - | Walkthrough row 042. NOT WALKABLE. Walkthrough: nothing to try (no round-by-round form). The measurement lists a caller at apps/web/app/athlete/dashboard/sparring/page.tsx:168, which the walkthrough (2026-09-29) predates; Jason decides whether it counts as a screen. |
| 076 | 2 | Pain / Symptom Flag Engine | `/athlete/dashboard`, then `/coach/environment/intake-router` | Athlete, then Coach | Walkthrough row 076. |
| 043 | 2 | Contact / Sparring Restriction Engine | `/athlete/dashboard/sparring`, then `/coach/decision-loop` | Athlete (no medical clearance on file), then Coach | Walkthrough row 043. |
| 082 | 2 | Stop / Hold / Regress Engine | `/coach/sports-medicine`, then `/athlete/dashboard` and `/schedule` | Coach, then Athlete | Walkthrough row 082. |
| 045 | 2 | Coach-Controlled Constraint Engine | `/coach/sports-medicine` | Coach | Walkthrough row 045. |
| 003 | 2 | Safety Gate System | `/coach/sports-medicine`, then `/schedule`, then `/admin/safety-review` | Coach, then Org admin | Walkthrough row 003. |

### Walk 3 (11 items; tier 2, 4)

| # | Tier | Module | Open | Sign in as | Check |
|---|------|--------|------|------------|-------|
| 026 | 2 | Intervention Tracking Engine | `/coach/intervention-protocols`, `/coach/intervention-executions`, `/coach/intervention-review` | Coach | Walkthrough row 026. |
| 169 | 2 | Readiness Dashboard | `/coach/environment/intake-router` | Coach | Walkthrough row 169. |
| 111 | 2 | Coach Intelligence Engine | `/coach/intelligence` | Coach | Walkthrough row 111. |
| 125 | 2 | Behavior Standard Engine | `/coach/behavior-standards` | Org admin, then Coach | Walkthrough row 125. |
| 075 | 2 | Safety Review Engine | `/admin/safety-review` | Org admin | Walkthrough row 075. |
| 170 | 2 | Safety Dashboard | `/admin/safety-flags` | Coach or Org admin | Walkthrough row 170. Walkthrough: no screen raises a flag, so the list may be empty. |
| 116 | 2 | Coach Compliance / Integrity Engine | `/admin/compliance-center` | Org admin | Walkthrough row 116. Walkthrough: no screen files a violation, so the list may be empty. |
| 113 | 4 | Coach Dashboard | `/coach/environment/intake-router` | Coach | Walkthrough row 113. |
| 114 | 4 | Coach Cue Library | `/coach/cue-library` | Coach | Walkthrough row 114. |
| 121 | 4 | Group Assignment Engine | `/coach/floor-groups` | Coach | Walkthrough row 121. |
| 123 | 4 | Station Rotation Engine | `/coach/floor-groups` | Coach | Walkthrough row 123. |

### Walk 4 (10 items; tier 4)

| # | Tier | Module | Open | Sign in as | Check |
|---|------|--------|------|------------|-------|
| 124 | 4 | Capacity Management Engine | `/schedule` | Coach | Walkthrough row 124. |
| 127 | 4 | 1% Club / Leadership Pathway Tracker | `/coach/one-percent-club` | Coach (other coaches and admins vote) | Walkthrough row 127. |
| 128 | 4 | Community Service Tracker | `/admin/community-service` | Coach or Org admin | Walkthrough row 128. Walkthrough: the page loads but nothing can add an entry. |
| 129 | 4 | Program Phase Engine | `/admin/program-phases` | Org admin (coaches read only) | Walkthrough row 129. |
| 131 | 4 | Confidence Score Engine | `/coach/athlete-intelligence` | Coach | Walkthrough row 131. |
| 133 | 4 | Source Reliability Engine | `/research/chat` | Coach | Walkthrough row 133. Walkthrough: setting a tier has no screen (API only). |
| 134 | 4 | Duplicate Detection Engine | `/admin/data-quality` | Org admin | Walkthrough row 134. |
| 136 | 4 | Version / Source Status Engine | `/evidence` | Org admin | Walkthrough row 136. |
| 139 | 4 | Approval Gate Engine | `/evidence` | Org admin | Walkthrough row 139. |
| 141 | 4 | Human Approval System | `/evidence` | Org admin | Walkthrough row 141. |

### Walk 5 (10 items; tier 4)

| # | Tier | Module | Open | Sign in as | Check |
|---|------|--------|------|------------|-------|
| 140 | 4 | App Governance Layer | `/admin` | Org admin | Walkthrough row 140. |
| 142 | 4 | Role Permission System | `/admin/people` | Org admin, then Coach | Walkthrough row 142. The coach step is a refusal test: the page lets in admin and platform owner only, so the coach is sent back (walkthrough). |
| 144 | 4 | Change Log System | `/audit` | Org admin | Walkthrough row 144. |
| 145 | 4 | File Status / Promotion System | `/coach/video-publications`, then `/admin/video-compliance` | Coach, then Org admin | Walkthrough row 145. |
| 053 | 4 | False Progress Detection Engine | `/coach/transfer-check` | Coach | Walkthrough row 053. |
| 158 | 4 | Progression Review Assistant | `/coach/progression-intelligence` | Coach | Walkthrough row 158. |
| 171 | 4 | Progression Dashboard | `/coach/progression-intelligence` | Coach | Walkthrough row 171. |
| 172 | 4 | Performance Trend Dashboard | `/coach/performance-analytics` | Coach | Walkthrough row 172. |
| 173 | 4 | Attendance Dashboard | `/admin/attendance` | Org admin or Coach | Walkthrough row 173. |
| 159 | 4 | Source-Audit Assistant | No screen | - | Walkthrough row 159. NOT WALKABLE. Walkthrough: nothing to try (citation and retraction routes have no page; API only). |
