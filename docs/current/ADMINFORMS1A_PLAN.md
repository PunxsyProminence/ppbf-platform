# ADMINFORMS-1 PR a: gear page plan (read-only)

Read at `origin/main` `8b62a91` on 2026-12-14. Nothing is built. Paths are under `apps/web`.

## Findings, confirmed at main

- **9C-F1 CONFIRMED.** `upsertGearProduct` (`src/server/pilot/gearCatalog.ts:210-250`) is `insert ... on conflict (organization_id, product_id) do update set` every column. `POST` in `app/api/pilot/admin/gear/route.ts:63-136` calls it with no check that the id is new or that the row is the one the admin opened. `app/admin/gear/page.tsx:141-184` `save()` posts the typed form and has no edit path: the list rows (`:371-401`) have no button. Typing an existing id overwrites cost, price, availability, listing and checkout link with whatever is in the box.
- **9C-F2 CONFIRMED.** The list row (`page.tsx:371-401`) shows category, on-sale mark, name, id, brand, supplier, cost, price, margin. It never shows availability, description or checkout link (it only flags "No checkout link"). `INTERNAL_FIELDS` (`gearCatalog.ts:58-60`) already returns all of them, so no read changes.
- **Vendor form, same fault CONFIRMED.** `app/admin/gear/vendors/page.tsx` has Edit (`:97-113`, fills the form from the list on screen), but `upsertGearVendor` (`src/server/pilot/gearVendors.ts:231-268`) is the same blind upsert and `POST /api/pilot/admin/gear-vendors` (`route.ts:80-146`) has no new-vs-existing or stale check. Typing an existing supplier id in the empty form overwrites account number, tier, terms and rep contact; an edit opened before another save overwrites that save. It is on a separate page (`/admin/gear/vendors`), not the gear page. The brief says check it and name it: I fix it in this PR, same mechanism (see Question 1).

## Fix

**Server (the real boundary).** The body gets `mode: 'create' | 'update'`. Update also carries `expected_version`.
- Version token: `updated_at::text` selected as `version` in `INTERNAL_FIELDS` (and the vendor list). Text, not a JS Date, because the driver turns timestamptz into a Date and drops microseconds, which would make every compare fail. **No migration.**
- `create`: `insert ... on conflict do nothing returning product_id`. No row back -> `ConflictError` (409) "That id is already in use". No write happens.
- `update`: `update ... where organization_id=$1 and product_id=$2 and updated_at::text = $expected returning`. No row back -> a second read tells missing from changed: missing -> 404 "That item no longer exists"; changed -> 409 "This item changed after you opened it. Open it again." Nothing written.
- A body with no `mode` is refused 400 (`Unsupported mode`), so an old page cannot blind-overwrite. Only this page posts here (checked by grep in the build).
- The vendor check on `vendor_id` and the audit row stay. Audit `details.action` stays `gear_product_saved`; I add `mode`. No cost in audit (unchanged).
- Same two changes for `upsertGearVendor` / `gear-vendors` route.

**Page.**
- Each row gets **Edit** (existing button classes copied from the vendor page). It fills every field from the row on screen, including availability, description, checkout link, listed, supplier, cost and price in dollars (cents/100 with two decimals), and remembers the item's `version`. Product id is read-only while editing. Heading changes to "Edit item" with a **Start a new item** button that clears the form.
- Rows also show availability, checkout link (as text) and a one-line description, so 9C-F2 is no longer hidden.
- Adding with an id already in the loaded list: the page says "That id is already in use" with **Open that item** (runs Edit on it) before sending. The server refuses it regardless.
- A 409 on update: shows the server's words and a **Reload this item** button that re-reads the list and refills the form with what is stored. The typed edit is not silently dropped: it stays in the form until the admin reloads.
- After a successful save the form clears as today.

**Lost reply / 5xx.** Today `save()` shows "That could not be saved." for everything. After this PR only a 4xx is a refusal and shows the server's words. A 5xx or dropped connection shows "It is not known whether this saved." and the page reads the list again, then says what the record shows: "The catalogue now shows this item with the values you sent" / "...unchanged" (by comparing the re-read row to what was sent) / "could not be read again" if that read fails.

## Reads the plan adds or repeats (required by the wave note)

| Read | What it takes off screen while it runs | What it makes the server do |
|---|---|---|
| `GET /api/pilot/admin/gear` after a save (repeated, today's behaviour) | Nothing: list stays until the answer. | One `select` of the gym's products, org from session. |
| Same GET after a 5xx or dropped save (new use of the same read) | Nothing while it runs. | Same select. |
| Same GET behind "Reload this item" (new use) | Nothing while it runs. | Same select. |
| Edit | No read: fills from the row on screen. | Nothing. |
| Server-side second read on a failed update (new) | n/a | One `select product_id` by primary key, to tell 404 from 409. |

When the list read fails, `load()` already empties `items` and sets `loadError` (`page.tsx:109-111`), and the heading count "(N, M on sale)" is hidden when `loadError` is set (`:360`). So no stale list stays on screen. Every place that uses the list, all verified in this PR: the heading count and on-sale count (`:360`), the empty line "Nothing in the catalogue yet" (`:366`, already hidden on error), the Edit buttons and the "id in use" check (they use `items`, so they vanish or find nothing on a failed read; the server still refuses a taken id), and the supplier names in rows (`vendors`, which is silent on failure and falls back to the id). One gap I will close: a failed read after Edit leaves the filled form; the form carries the version so a save is still refused by the server if stale.
On `/admin/gear/vendors`: same `load()` pattern (`:70-93`); I check its count line the same way.

## Allowlist and size

- `src/server/pilot/gearCatalog.ts`, `src/server/pilot/gearVendors.ts`
- `app/api/pilot/admin/gear/route.ts`, `app/api/pilot/admin/gear-vendors/route.ts`
- `app/admin/gear/page.tsx`, `app/admin/gear/vendors/page.tsx`
- tests: `app/api/pilot/admin/gear/route.test.ts`, `app/api/pilot/admin/gear-vendors/route.test.ts`, `app/admin/gear/page.test.tsx` (new), `app/admin/gear/vendors/page.test.tsx` (new or extend), `src/server/pilot/gearCatalog.test.ts` if present.

Estimate: about 330 changed lines outside tests (catalog 45, vendors 45, routes 50, gear page 130, vendor page 60). If it passes 400 I split the vendor half into its own PR before pushing. Open PRs checked with `gh api` at `8b62a91` (#2738 to #2734, #2557 to #2553, #2479, #2408, #2364): none touches these files. No migration, no new route, no new message, no AI. No role, gate or audience change: both routes stay `requireRole(['organization_admin'])`, org from the session, cost never in audit.

## Tests (named, shown failing on main first)

`app/api/pilot/admin/gear/route.test.ts` ("ADMINFORMS-1a" cases) and `app/admin/gear/page.test.tsx`:
1. create with an id that exists -> 409, `upsert` writes nothing, audit not written.
2. update with a stale version -> 409, nothing written; with the current version -> saved.
3. update for a deleted id -> 404.
4. body with no `mode` -> 400.
5. page: Edit fills availability, description, checkout link, vendor, listed, and dollars; id box read-only.
6. page: new item with a listed id shows "id in use" and Open that item; no POST sent.
7. page: 5xx on save shows "not known", re-reads, then shows what the record shows; 4xx shows the server words.
8. vendor route and page: cases 1, 2, 5, 6 repeated.
Negative control: the same cases run against `origin/main` source (reverted source, new tests kept) and are shown red.

## Questions

QUESTION FOR App Overwatch: Fix the supplier form in this PR (recommended) or a separate PR? Option A (recommended): in this PR, same mechanism, about 100 of the 330 lines. Option B: separate PR b2 after this merges. Checked, not answered in: `docs/current/OWNER_DECISIONS.md` (searched gear, vendor, supplier), `docs/research/`, `W4_SIZING.md`, `CLOUD_LANE_RULES.md`, the wave 5 brief ("Check the vendor form on the same page for the same fault and name it").

Note: the brief says the vendor form is "on the same page". In code it is a separate page, `app/admin/gear/vendors/page.tsx`.
