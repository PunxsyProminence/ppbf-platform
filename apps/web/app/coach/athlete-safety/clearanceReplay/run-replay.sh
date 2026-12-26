#!/usr/bin/env bash
# Replays the 123 aimed and 366 general timelines of #3028 (comment 8064633439) on versions of Athlete Safety.
#   run-replay.sh [ref ...]     git refs, or "." for the working tree (the default). Several are compared.
#   HOOK=<ref> run-replay.sh …  uses that version's useRereadOnReturn.ts instead of the working tree's.
# The totals posted on #3028 are of: HOOK=d3886f70 run-replay.sh 4e36997b d3886f70
#   (git fetch origin pull/3028/head brings those commits). Minutes, not seconds: each version is about 1 core-minute
#   per 60 timelines. Writes only ./versions/, which it removes.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
web=$(cd "$here/../../../.." && pwd)
page=apps/web/app/coach/athlete-safety/page.tsx
hook=apps/web/components/useRereadOnReturn.ts
cd "$web/../.."
out=$(mktemp -d)
trap 'rm -rf "$here/versions" "$out"' EXIT
mkdir "$here/versions"
at() { if [ "$1" = . ]; then cat "$2"; else git show "$1:$2"; fi; }
at "${HOOK:-.}" "$hook" > "$here/versions/useRereadOnReturn.ts"
names=()
for ref in "${@:-.}"; do
  name=v_${ref//[^a-zA-Z0-9]/_}
  names+=("$name")
  at "$ref" "$page" | sed -e 's/^function TrainingHoldSection(/export function TrainingHoldSection(/' \
    -e "s#'@/components/useRereadOnReturn'#'./useRereadOnReturn'#" > "$here/versions/$name.tsx"
done
export VERSIONS=$(IFS=,; echo "${names[*]}") OUT=$out
cd "$web"
printf '%s\n' "fail 1 46" "fail 47 46" "fail 93 46" "fail 139 45" "fail 5001 46" "fail 5047 46" "fail 5093 46" "fail 5139 45" \
  "healT 1 31" "healT 32 31" "healT 3001 31" "healT 3032 30" |
  xargs -P "${JOBS:-$(nproc)}" -L1 bash -c 'MODE=$0 FROM=$1 N=$2 npx jest --testMatch "**/clearanceReplay/replay.fuzz.tsx" --reporters=default --forceExit > "$OUT/$0_$1" 2>&1 || { cat "$OUT/$0_$1" >&2; exit 255; }'
[ -z "${KEEP:-}" ] || cat "$out"/* > "$KEEP"
cat "$out"/* | node -e '
  const all = require("fs").readFileSync(0, "utf8").split("\n").filter((l) => l.startsWith("REPLAY ")).map((l) => JSON.parse(l.slice(7)));
  const time = (k) => !["seeds", "requests", "requestsAfterUnmount", "changes"].includes(k);
  for (const mode of ["healT", "fail"]) {
    const sum = {};
    let errors = 0;
    for (const part of all.filter((p) => p.mode === mode)) {
      errors += part.errors;
      for (const [v, t] of Object.entries(part.totals)) for (const [k, n] of Object.entries(t)) (sum[k] ??= {})[v] = (sum[k][v] ?? 0) + (time(k) ? n / 1000 : n);
    }
    console.log(`\n${mode === "healT" ? "Aimed" : "General"} (times in seconds; console errors: ${errors})`);
    console.table(sum);
  }'
