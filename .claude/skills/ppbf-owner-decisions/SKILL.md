---
name: ppbf-owner-decisions
description: Use before adding or editing an entry in docs/current/OWNER_DECISIONS.md.
---

If this skill and a repository source disagree, the source wins.

1. Record owner decisions only in docs/current/OWNER_DECISIONS.md, quoting the owner. See AGENT_KERNEL.md:456-466.
2. Use "## OD-YYYY-MM-DD-NNN -- <title>" with a spaced double hyphen or an em dash. Nonmatching headings are skipped by the index. See scripts/owner-decisions-index.mjs:34,68-74.
3. Take the next number from current main, not your branch. Check for malformed headings and duplicate IDs. See scripts/check-owner-decision-ids.mjs:7-10,22-23,55-56.
4. Insert the newest entry above the previous newest entry. End each entry with "---" on its own line. See docs/current/OWNER_DECISIONS.md:801,803,834,836.
5. Include "**Provenance: <WORD>.**". The index reads the first word. Words in use: PRIMARY, RECONSTRUCTED, App (as in "App Overwatch's own call"), REPORTED, DERIVED, APPLIED. See scripts/owner-decisions-index.mjs:78.
6. Quote the owner's words verbatim, keeping typos. Record where the words were typed, the UTC time and how they were observed.
7. If needed, use "**Status, YYYY-MM-DD:** replaced by OD-...", "partly replaced by OD-... (<part>)" or "withdrawn ...". No keyword sets status. See scripts/owner-decisions-index.mjs:35; docs/current/OWNER_DECISIONS.md:15-17.
8. Run node scripts/owner-decisions-index.mjs --write and commit the result. Never edit between the index markers by hand. See docs/current/OWNER_DECISIONS.md:8-9,19; scripts/owner-decisions-index.mjs:31.
9. Run node scripts/check-owner-decision-ids.mjs and node scripts/owner-decisions-index.mjs --check. All three commands must pass.
