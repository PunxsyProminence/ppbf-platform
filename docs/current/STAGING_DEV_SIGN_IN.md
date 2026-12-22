# Staging development sign-in (temporary)

Owner request, 2026-12-22: "let do the back door while we are developing the app we will close it later".

`POST /api/pilot/auth/dev-sign-in` signs an automated browser in to **staging** as a named **test** account, without a mailbox, a PIN or Microsoft. It mints the same session row and cookie a real sign-in does. It is linked from no page. Code: `apps/web/src/server/pilot/devSignIn.ts` and `apps/web/app/api/pilot/auth/dev-sign-in/route.ts`.

## Why staging only

Production holds real athletes, minors among them. A sign-in bypass there would break the owner's hard floor (authorization, minors' privacy). The route refuses unless the runtime is staging by two facts production cannot have, both required:

1. `CONTAINER_APP_NAME` is `app-ppbf-staging`. Azure Container Apps sets this to the app's own name; production's app is `app-ppbf-production`.
2. `AZURE_POSTGRES_CONNECTION_STRING` points at database `ppbf_staging` on a `ppbf-pg-staging-*` server. Production's is `postgres` on `ppbf-pg-195892`.

Copying the variables below onto production changes neither fact, so production still refuses. Off staging the route reads and writes nothing: no rate-limit row, no audit row.

## Every gate (all must hold; any refusal is a bare 404)

| Gate | Refusal reason in the audit row |
|---|---|
| Staging, by the two facts above | `not_staging` (not audited: nothing is written off staging) |
| Per-IP attempt budget (durable and in-memory, as the other sign-in routes), counted before every gate below and before the secret is compared | `rate_limited` (logged, not audited, so the budget also bounds audit rows) |
| `PPBF_DEV_SIGNIN_ENABLED` is exactly `true` | `disabled` |
| `PPBF_DEV_SIGNIN_EXPIRES_AT` is an ISO 8601 time with a zone (for example `2027-01-05T23:00:00Z`), in the future, and at most 31 days ahead | `expiry_unset`, `expired`, `expiry_too_far` |
| `PPBF_DEV_SIGNIN_SECRET` is at least 32 bytes | `secret_unset` |
| `PPBF_DEV_SIGNIN_ACCOUNT_IDS` names at least one account | `allowlist_unset` |
| Header `x-ppbf-dev-signin-secret` equals the secret (constant-time compare) | `bad_secret` |
| Body `{"account_id": "..."}` names an account in `PPBF_DEV_SIGNIN_ACCOUNT_IDS` (exact, case-sensitive) | `no_account_id`, `not_allowlisted` |
| The account exists, is active, not deleted, not a platform owner, its organization is active and it has an active membership | `unknown_or_inactive_account`, `deleted_account`, `platform_admin`, `no_organization`, `organization_not_active`, `no_membership` |
| The account could sign in that way itself: an athlete is a local (PIN) account, an admin is a Microsoft account, a coach, staff member, volunteer or parent is not a local account | `credential_mismatch` |

There is no test-account flag in the schema, so the allowlist is how test accounts are named. Name only test accounts.

The session records the sign-in method the account's own sign-in would (`pin`, `microsoft`, `magic_link`; `password` for a parent, so a dev session can never set a password). It lasts the normal 24 hours, or until `PPBF_DEV_SIGNIN_EXPIRES_AT` if that comes first.

Every use on staging writes a `pilot.audit_events` row with `event_type = 'dev_signin'`: `details.outcome` is `issued` (with the sign-in method and session end) or `refused` (with the reason). No secret is ever written. A session is never minted without its audit row.

## Opening it on staging (App Overwatch)

1. Apply migration `audit-event-vocabulary` on staging (it admits the `dev_signin` event). Production needs it too before its next release, because the schema check compares the constraint; the route never runs there.
2. On `app-ppbf-staging` only, set a Container App secret holding a random value of at least 32 bytes, then the variables `PPBF_DEV_SIGNIN_ENABLED`, `PPBF_DEV_SIGNIN_SECRET` (as a `secretref:` to that secret), `PPBF_DEV_SIGNIN_EXPIRES_AT` and `PPBF_DEV_SIGNIN_ACCOUNT_IDS`. The staging deploy's `--set-env-vars` leaves variables it does not list in place.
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

- It closes itself at `PPBF_DEV_SIGNIN_EXPIRES_AT`, and every session it minted ends then too.
- To close it sooner: remove the four variables and the secret from `app-ppbf-staging`. Any unset or wrong value refuses.
- To remove it for good: delete `apps/web/app/api/pilot/auth/dev-sign-in/`, `apps/web/src/server/pilot/devSignIn.ts`, `devSignIn.test.ts`, this file, its row in `apiRouteInventory.json` and its entry in `routeGateDeclaration.convention.test.ts`. Keep `dev_signin` in the audit vocabulary so the history stays readable.
