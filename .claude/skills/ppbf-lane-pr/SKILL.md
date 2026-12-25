---
name: ppbf-lane-pr
description: Use before opening or updating any pull request in this repository.
---

If this skill and a repository source disagree, the source wins.

1. Work in a DRAFT PR. While you work, keep body line 1 current: STATUS: followed by one of WAITING-FOR-OVERWATCH, BUILDING, DONE <full head SHA> or BLOCKED. A draft gets light CI only (classify, static, unit) and its red validate is expected. See docs/current/CLOUD_LANE_RULES.md:7-8; AGENT_KERNEL.md:446.
2. Before every new step, read every PR comment, including review and inline comments, and CI. Overwatch's answers start "OVERWATCH:". See docs/current/CLOUD_LANE_RULES.md:9; AGENT_KERNEL.md:446.
3. Never merge, deploy, apply migrations or touch any database, staging or production. See docs/current/CLOUD_LANE_RULES.md:6.
4. Keep each PR to about 400 changed lines or fewer outside tests. Split before building if bigger. See docs/current/CLOUD_LANE_RULES.md:22.
5. Never rebase, amend or force-push anything already pushed. Resolve conflicts with main by merging origin/main with a merge commit. See docs/current/CLOUD_LANE_RULES.md:21; AGENT_KERNEL.md:144-146.
6. Keep email addresses, account IDs, secrets, member names and record details out of code, PRs and comments. See docs/current/CLOUD_LANE_RULES.md:33.
7. Ask questions in the PR. Use "QUESTION FOR <recipient>: <one line>" with the exact recipient labels and official form from docs/current/CLOUD_LANE_RULES.md:11. Put the recommended option first, then plain English, then "Checked, not answered in: <sources>". Before asking, search docs/current/OWNER_DECISIONS.md, docs/research/, docs/content-review/w4-sizing/W4_SIZING.md, the brief and the PR's OVERWATCH comments; never re-ask in another form. See docs/current/CLOUD_LANE_RULES.md:35.
8. Copy the five-line SESSION, MIGRATIONS, STACKED ON, CONTESTED, SCOPE block from .github/pull_request_template.md:18-24. Fill it using :10-16. Make it the first such block (:7-9). Every PR requires it (AGENT_KERNEL.md:471-475).
9. Set MIGRATIONS to bare NONE or the pilot:apply-<slug> list. Missing or blank is not NONE. See .github/pull_request_template.md:11-13; AGENT_KERNEL.md:477-485.
10. Check the first MIGRATIONS line. Only bare NONE means none; NONE. fails. See apps/web/scripts/check-migration-declaration.mjs:84-90,98.
11. Unless the line is bare NONE, check each declared slug against the pilot:apply-<slug> scripts in apps/web/package.json. See apps/web/scripts/check-migration-declaration.mjs:100-106,151-158; .github/workflows/migration-declaration.yml:71-78.
12. Copy the evidence applicability block from .github/pull_request_template.md:54-66. Put each field's text on its own field line. See docs/current/CLOUD_LANE_RULES.md:19.
13. Use one bare EVIDENCE LEVEL and one bare VERDICT from apps/web/scripts/check-evidence-applicability.mjs:86-98,141. LOCAL_RUNTIME, STAGING or PRODUCTION also needs SUBJECT to name the environment (:108, :342-347).
14. Never pair APPLICABLE with NONE. See apps/web/scripts/check-evidence-applicability.mjs:357-359.
15. Set SUBJECT to the full output of git rev-parse HEAD. Never pad a short SHA. See docs/current/CLOUD_LANE_RULES.md:19; .github/pull_request_template.md:59.
16. When the work is finished, run `gh pr ready <N>` yourself; that starts full CI. In a stack, the lower PRs stay drafts with light CI; when the chain is done, bring the top PR up to date with origin/main (merge commit), mark only the top PR ready, and report DONE there once its full CI is green, which covers the whole stack. App Overwatch merges only the top PR and closes the lower ones as included (OD-2026-11-27-004). Report STATUS: DONE <full head SHA> only when full CI is green at that exact head, reviewers are clean (two adversarial reviewers for anything touching migrations, minors' data, sign-in, permissions or safety; one otherwise) and the declaration block is present. If a review asks for changes, you may run `gh pr ready <N> --undo` while you fix, then `gh pr ready <N>` again; full CI must be green at the new head before DONE again. See docs/current/CLOUD_LANE_RULES.md:14-17.
17. Never write READY-FOR-MERGE-CHECK yourself. When App Overwatch pins your PR it puts "READY-FOR-MERGE-CHECK <full head SHA>" on body line 1 and your STATUS line moves to line 2; leave line 1 alone and keep STATUS current on line 2. You never merge. See docs/current/CLOUD_LANE_RULES.md:18.
