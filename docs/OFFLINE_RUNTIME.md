# PPBF offline runtime

Run a full local schema plus synthetic demo data:

```text
npm --workspace web run offline -- --reset --port 3111
```

Open `http://127.0.0.1:3111`. The seeded accounts cover every account role
except `board`: `offline-owner` (platform owner), `offline-admin`
(organization admin), `offline-program-admin` (legacy `admin`),
`offline-coach`, `offline-athlete`, `offline-parent`, `offline-volunteer`, and
`offline-staff`, plus `offline-coach-2` and `offline-athlete-2`, a second
coach and athlete so the denied coach-review path can be exercised locally.

`offline-admin`, the two coaches and the two athletes sign in with their account
id and the synthetic PIN `246810`. The other accounts hold that PIN too, but the
app refuses it (`OFFLINE_LOCAL_PIN_ROLES` in
`apps/web/src/server/pilot/credentialPolicy.ts`): the platform owner, the legacy
admin, the parent, the volunteer and the staff account cannot sign in by PIN. A
parent signs in with an email address and a password, or with an emailed link,
and sees a child only through a guardian link. The seed writes none of the three
for `offline-parent`; the walk script below makes parents that have them.

On Linux, PostgreSQL refuses to run as root. In a container that runs as root,
start the same command under another user number:

```text
unshare --user --map-user=1000 --map-group=1000 npm --workspace web run offline -- --reset --port 3111
```

The dependencies must be installed in this checkout with `npm ci`; a
`node_modules` that is a link to another checkout does not work.

## The walk: does every job still work?

`apps/web/e2e-walk/` walks the jobs that people do in the app (`jobs.ts`), on a
fresh offline copy, on the real screens, with real server answers only. A job
that saves something also reads back what was saved. Each ends as one line of a
list: PASS, FAIL or CANNOT TEST HERE, with the reason and the names of its
screenshots. A job in `jobs.ts` that did not run is listed NOT WRITTEN YET, so
none goes missing.

```text
node apps/web/e2e-walk/run.mjs               every job
node apps/web/e2e-walk/run.mjs AT3 CO2       only these jobs
node apps/web/e2e-walk/run.mjs --keep AT3    leave the copy running, or use the one that runs
```

- It starts the copy, walks, and stops the copy. It ends with 1 when a job failed.
  As root on Linux it changes to another user number by itself.
- A job that fails is tried once more. If it then passes it is listed PASS, with
  "only on try 2" and why the first try failed. `WALK_RETRIES=0` turns that off.
- It always starts from `--reset`, so it discards this checkout's offline data,
  except with `--keep` while a copy is running.
- The screenshots and the list (`WALK_LIST.md`) are in `.ppbf-offline/walk/`.
- Before `npm test` or `npm run lint` on this computer, delete
  `apps/web/.next-offline`: both would read the files the copy built there.
- The people are made up, and each job makes its own (`people.ts`). Every name,
  address and record exists only in the offline copy's own database.
- A job that a script cannot show here (an email that arrives, Microsoft sign-in,
  the real TV) is CANNOT TEST HERE, with what a person should check.
- The office jobs start with an admin already signed in: Microsoft sign-in cannot
  be done here, so the walk writes the session it would leave. The list says so.
- Do not start it in the last 20 minutes before midnight US Eastern. The jobs need
  a class that is today, and say so when there is no time left for one.
- As root, `stop` cannot signal a copy that `--keep` left running, because the copy
  runs under another user number. Run it the same way:
  `unshare --user --map-user=1000 --map-group=1000 node scripts/offline-runtime.mjs stop`
  in `apps/web`.

## Lifecycle

The launcher is scoped to the checkout that started it. Two worktrees can run
replicas at the same time; `stop` and `status` never target another checkout.

```text
npm --workspace web run offline -- --port 3111
npm --workspace web run offline -- status
npm --workspace web run offline -- stop
npm --workspace web run offline -- restart --port 3111
```

`--reset` deletes and recreates only this checkout's `.ppbf-offline/` directory,
including its database. It cannot be combined with `stop` or `status`, and it is
the only operation that discards an existing offline database.

An ordinary start reuses an existing cluster and never deletes one. Before
touching anything, start classifies the database directory: a genuine "not
found" means a first cluster is initialized; a directory holding the expected
`PG_VERSION`, `base` and `global` entries is reused as-is; anything else —
missing entries, or a directory that cannot be inspected because of a
permission or I/O failure — is treated as unverified. An unverified directory is
left exactly as it is and start fails with an error naming the path. Being
unable to verify a cluster is not the same as finding it damaged, so PPBF
neither deletes it nor initializes over it; recreating it is a deliberate choice
you make by rerunning with `--reset`.

The launcher writes `.ppbf-offline/runtime-state.json` with the worktree path
and process ids. `stop` never signals a process on the strength of a recorded
process id alone. For every candidate it first reads that process's current
metadata and requires the command line or executable to contain both this
checkout path and an offline runtime marker (`offline-runtime.mjs`,
`.ppbf-offline`, `.next-offline`, `embedded-postgres`, or `node_modules/next/`).
It does not match a hardcoded machine path. How that metadata is read differs by
platform — a process query on Windows, `ps` elsewhere — but the ownership rule
itself is the same everywhere, and a lookup that fails, times out, returns
nothing, or returns too little leaves ownership unproven. Unproven is never
treated as owned. Force termination repeats the check immediately beforehand, so
a process id recycled during the shutdown window is not killed.

On Windows, `stop` additionally discovers whatever process is listening on the
recorded app port and applies the same ownership rule to it.

The launcher itself is usually stopped indirectly: it runs `node
scripts/offline-runtime.mjs`, whose command line carries no checkout path, so it
cannot be proven owned and is never signalled. Stopping its Next child triggers
the launcher's own exit path, which stops PostgreSQL, restores generated files,
removes the runtime state and exits.

If a process id recorded in runtime state is still alive once that has settled,
and PPBF could not prove it belongs to this checkout, `stop` fails, the state
file is preserved, and `start` and `restart` are blocked. PPBF cannot tell an
unprovable PPBF process apart from an unrelated process that has inherited the
same id, so it refuses to guess in either direction. Recover in one of two ways:
end the process yourself if it is this checkout's offline runtime and rerun the
command; or, only after positively checking the live process and confirming it
is unrelated to this checkout, delete `.ppbf-offline/runtime-state.json` by hand.
Being unable to prove ownership is not the same as having shown the process is
unrelated, so do not delete the state file merely because the situation is
unclear — that is the one record of which processes this checkout started.

## Safety boundary

The launcher supplies its own loopback PostgreSQL string, disables TLS only
for that embedded database in `NODE_ENV=development`, clears the configured
Azure/Google/Microsoft/Azure AI/payment credentials, disables Next telemetry,
and starts Node with `offline-network-guard.cjs`. The guard rejects all
non-loopback outbound sockets and HTTP(S) requests before an external client
can send a request. Consequently the offline instance cannot write to
production or an external service; its only writable service is its own local
Postgres cluster.

Next still discovers `apps/web/.env.local` by its normal precedence rules, but
the launcher overrides every runtime value it uses and the network guard
remains the final boundary. It never modifies that file.

## Inventory: production-to-local gaps closed here

| Production dependency | Existing gap | Offline handling |
| --- | --- | --- |
| Azure PostgreSQL | The app requires `AZURE_POSTGRES_CONNECTION_STRING`; default TLS rejects embedded Postgres. | Embedded PostgreSQL with every checked-in migration; `PPBF_OFFLINE_RUNTIME=true` in development is the sole local TLS exception. |
| Windows database encoding | The host default was Windows-1252, while checked-in migrations include UTF-8. | The local cluster is initialized explicitly with UTF-8. |
| Azure Blob Storage | Profile, video, credential, and SHADOW blob paths expect a configured Azure service. | Configuration is blank and non-loopback calls are rejected. |
| Microsoft/Google/OAuth, Azure AI, payments | These features are configured from environment values and may call external providers. | Credentials are cleared and the process-level guard blocks every external socket/request. |
| Existing normal dev server | Next's default `.next` directory conflicted with an active app server. | Offline mode uses `.next-offline` only. |
| Real tenant data and sessions | The live app has no portable local fixture. | One synthetic organization (`ppbf-offline-demo`), ten accounts across eight roles (no `board`), two synthetic athletes, a goal, and a session; the normal local PIN login flow remains in use. |
| Multiple local checkouts | A process killer keyed to one machine path would stop the wrong replica, or fail to stop this one. | Start/stop/status match this checkout's path and write state under its `.ppbf-offline/`. |

The runtime intentionally does not simulate an external provider, and it does
not claim that empty synthetic fixtures exercise every role-specific screen.
Those screens run against the complete local schema and can be populated only
with further synthetic records.
