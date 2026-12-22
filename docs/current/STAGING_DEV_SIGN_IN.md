# Staging development sign-in (temporary)

Owner request, 2026-12-22: "let do the back door while we are developing the app we will close it later".

`POST /api/pilot/auth/dev-sign-in` signs an automated browser in to **staging** as a named **test** account, without a mailbox, a PIN or Microsoft. It mints the same session row and cookie a real sign-in does. It is linked from no page. Code: `apps/web/src/server/pilot/devSignIn.ts` and `apps/web/app/api/pilot/auth/dev-sign-in/route.ts`.

## Why staging only

Production holds real athletes, minors among them. A sign-in bypass there would break the owner's hard floor (authorization, minors' privacy). The route refuses unless the runtime is staging by two facts production cannot have, both required:

1. `CONTAINER_APP_NAME` is `app-ppbf-staging`. Azure Container Apps sets this to the app's own name; production's app is `app-ppbf-production`.
2. `AZURE_POSTGRES_CONNECTION_STRING`, read with pg's own parser (the one the pool uses), points at database `ppbf_staging` on a `ppbf-pg-staging-*` server. Production's is `postgres` on `ppbf-pg-195892`. A query parameter that could name another target (`host`, `hostaddr`, `port`, `database`, `dbname`) refuses, whatever its value.

Copying the variables below onto production changes neither fact, so production still refuses. Off staging the route reads and writes nothing: no rate-limit row, no audit row.

## Every gate (all must hold; any refusal is a bare 404)

The first five gates are the door itself. If any fails, the route answers 404 before anything is read or written (no rate-limit row, no audit row), the same as off staging; the reason goes to the server log only. From the per-IP budget on, the door is open and each refusal is audited.

| Gate | Refusal reason (server log; audit row from `bad_secret` on) |
|---|---|
| Staging, by the two facts above | `not_staging` |
| `PPBF_DEV_SIGNIN_ENABLED` is exactly `true` | `disabled` |
| `PPBF_DEV_SIGNIN_EXPIRES_AT` is an ISO 8601 time with a zone (for example `2027-01-05T23:00:00Z`), more than 60 minutes ahead, and at most 31 days ahead | `expiry_unset`, `expired`, `expiry_too_close`, `expiry_too_far` |
| `PPBF_DEV_SIGNIN_SECRET` is at least 32 bytes | `secret_unset` |
| `PPBF_DEV_SIGNIN_ACCOUNT_IDS` names at least one account; `PPBF_DEV_SIGNIN_ORGANIZATION_IDS`, if present at all (even empty), names at least one gym | `allowlist_unset` |
| Per-IP attempt budget (durable and in-memory, as the other sign-in routes), counted before the secret is compared | `rate_limited` (logged, not audited, so the per-IP budget also bounds the audit rows one IP can cause) |
| Header `x-ppbf-dev-signin-secret` equals the secret (constant-time compare) | `bad_secret` |
| Body `{"account_id": "..."}` names an account in `PPBF_DEV_SIGNIN_ACCOUNT_IDS` (exact, case-sensitive) | `no_account_id`, `not_allowlisted` |
| The account exists, is active, not deleted, not a platform owner, has no master SHADOW access, its organization is active (and on `PPBF_DEV_SIGNIN_ORGANIZATION_IDS` when that is set) and it has an active membership | `unknown_or_inactive_account`, `deleted_account`, `platform_admin`, `master_shadow_access`, `no_organization`, `organization_not_allowlisted`, `organization_not_active`, `no_membership` |
| The account could sign in that way itself: an athlete is a local (PIN) account, an admin is a Microsoft account, a coach, staff member, volunteer or parent is not a local account | `credential_mismatch` |

There is no test-account flag in the schema, so the allowlist is how test accounts are named. Name only test accounts. `PPBF_DEV_SIGNIN_ORGANIZATION_IDS` is optional: set it to the test gym's id so an account moved into another gym is refused. Absent, any gym is allowed; present but empty, only spaces or only commas, the door stays shut.

The session records the sign-in method the account's own sign-in would (`pin`, `microsoft`, `magic_link`; `password` for a parent, so a dev session can never set a password). It lasts the normal 24 hours, or until 60 minutes before `PPBF_DEV_SIGNIN_EXPIRES_AT` if that comes first. The hour is one labelling mode: a coach or admin signed in this way can start labelling mode, which lasts 60 minutes from its start (OD-2026-10-03-001 H7, unchanged), and can start it only while the dev session is live, so it still ends by the door's expiry. That is also why an expiry less than 60 minutes ahead counts as a closed door.

Every use past the closed-door and rate-limit checks writes a `pilot.audit_events` row with `event_type = 'dev_signin'`: `details.outcome` is `issued` (with the sign-in method, the session end and `session_token_hash_prefix`, the first 16 characters of the session's `token_hash`) or `refused` (with the reason). A refusal records the account id only when the allowlist names it; any other submitted value is recorded as `unlisted` with `details.submitted_length`, never the value. No secret or whole token hash is ever written. A session is never minted without its audit row.

**A master SHADOW grant ends the account's live sessions** (`auth.ts` `setAccountMasterShadowAccess`, for every account, not only these): it revokes them in the grant's own transaction, so a session never gains cross-organization access after it was issued; the account signs in again to use it.

## Opening it on staging (App Overwatch)

1. Apply migration `audit-event-vocabulary` on staging (it admits the `dev_signin` event). Until it is applied, the staging deploy's schema check fails and the route refuses every sign-in (no audit row, no session). Production needs it too before its next release, because the schema check compares the constraint; the route never runs there.
2. On `app-ppbf-staging` only, set a Container App secret holding a random value of at least 32 bytes, then the variables `PPBF_DEV_SIGNIN_ENABLED`, `PPBF_DEV_SIGNIN_SECRET` (as a `secretref:` to that secret), `PPBF_DEV_SIGNIN_EXPIRES_AT`, `PPBF_DEV_SIGNIN_ACCOUNT_IDS` and, optionally, `PPBF_DEV_SIGNIN_ORGANIZATION_IDS`. The staging deploy's `--set-env-vars` leaves variables it does not list in place.
3. From a page on the staging site:

```js
await fetch('/api/pilot/auth/dev-sign-in', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-ppbf-dev-signin-secret': SECRET },
  body: JSON.stringify({ account_id: TEST_ACCOUNT_ID }),
});
```

The response sets the normal session cookie; reload the page.

## Closing it

- It closes itself at `PPBF_DEV_SIGNIN_EXPIRES_AT`. By then every session it minted has ended, labelling modes started from one included (each dev session ends an hour before the door).
- Closing the door does not end sessions already issued. To close it now, all four steps, in order (App Overwatch; the database steps on the **staging** database only, through its approved staging write path, never against production):
  1. Remove the variables, then the secret, from `app-ppbf-staging` (resource group `rg-ppbf-enterprise-staging`): `az containerapp update -n app-ppbf-staging -g rg-ppbf-enterprise-staging --remove-env-vars PPBF_DEV_SIGNIN_ENABLED PPBF_DEV_SIGNIN_SECRET PPBF_DEV_SIGNIN_EXPIRES_AT PPBF_DEV_SIGNIN_ACCOUNT_IDS PPBF_DEV_SIGNIN_ORGANIZATION_IDS`, then `az containerapp secret remove -n app-ppbf-staging -g rg-ppbf-enterprise-staging --secret-names <secret name>`. Any unset or wrong value refuses, before anything is read or written.
  2. Confirm no running revision still holds the variables. Removing them makes a new revision; list the active ones with `az containerapp revision list -n app-ppbf-staging -g rg-ppbf-enterprise-staging --query "[?properties.active].{name:name, created:properties.createdTime, traffic:properties.trafficWeight}" -o table`. Deactivate every active revision other than the new one with `az containerapp revision deactivate -n app-ppbf-staging -g rg-ppbf-enterprise-staging --revision <name>`, then check the one left: `az containerapp revision show -n app-ppbf-staging -g rg-ppbf-enterprise-staging --revision <name> --query "properties.template.containers[].env[].name" -o tsv` lists no `PPBF_DEV_SIGNIN_` name.
  3. Revoke every live session of every account the door ever issued a session to, read from the `issued` audit rows (not from the current variable, which may have changed while the door was open), and every labelling mode one of them started:

```sql
with door_accounts as (
  select distinct entity_id as account_id
    from pilot.audit_events
   where event_type = 'dev_signin' and details->>'outcome' = 'issued'
)
update pilot.session_tokens
   set revoked_at = now()
 where revoked_at is null
   and (account_id in (select account_id from door_accounts)
        or labelling_mode_id in (
          select labelling_mode_id from pilot.session_tokens
           where account_id in (select account_id from door_accounts)
             and labelling_mode_id is not null));
```

  4. Prove none is left, with exactly step 3's predicates (the same `door_accounts` list and the same `where`), counting what step 3 would still revoke. This must return `0`:

```sql
with door_accounts as (
  select distinct entity_id as account_id
    from pilot.audit_events
   where event_type = 'dev_signin' and details->>'outcome' = 'issued'
)
select count(*)::int as live
  from pilot.session_tokens
 where revoked_at is null
   and (account_id in (select account_id from door_accounts)
        or labelling_mode_id in (
          select labelling_mode_id from pilot.session_tokens
           where account_id in (select account_id from door_accounts)
             and labelling_mode_id is not null));
```

  If it is not `0`, a revision still holding the variables may have issued a session after step 3: confirm step 2 again (no active revision holds a `PPBF_DEV_SIGNIN_` variable), then repeat step 3 and this check until it reads `0`.

  To find one issued session from its audit row: `select account_id, expires_at, revoked_at from pilot.session_tokens where left(token_hash, 16) = '<session_token_hash_prefix>'`.
- To remove it for good: delete `apps/web/app/api/pilot/auth/dev-sign-in/`, `apps/web/src/server/pilot/devSignIn.ts`, `devSignIn.test.ts`, this file, its row in `apiRouteInventory.json` and its entry in `routeGateDeclaration.convention.test.ts`. Keep `dev_signin` in the audit vocabulary so the history stays readable.
