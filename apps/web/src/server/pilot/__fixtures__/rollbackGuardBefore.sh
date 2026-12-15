# The run: body of deploy-production.yml "Refuse a Rollback Nobody Asked For"
# as it stood on origin/main 470ea387, before lane GOBACK-1. Read by
# releaseServingVersion.test.ts to show a normal release reads as it did.
set -euo pipefail

RUNNING_IMAGE="$(az containerapp show \
  --name "$CONTAINER_APP_NAME" \
  --resource-group "$RESOURCE_GROUP" \
  --query "properties.template.containers[0].image" -o tsv)"
RUNNING_DIGEST="${RUNNING_IMAGE##*@}"

# Recorded by this workflow on every deploy (see --set-env-vars
# below). Absent only on an app that has not been deployed since this
# guard shipped.
#
# THE `|| true` THAT USED TO BE HERE DISARMED THIS GUARD. It turned
# every az failure -- a throttled call, a transient 5xx, an expired
# token, a wrong resource group -- into an empty RUNNING_SHA, which
# falls into the `-z` branch below and exits 0 with a warning. So the
# ancestry check that exists because of the 2026-08-03 double-approval
# incident was contingent on one unrelated az call succeeding, and the
# stale-run failure mode it was written to catch is exactly the one it
# would have skipped.
#
# az distinguishes the two cases cleanly: a JMESPath that matches
# nothing exits 0 with empty output, while a call that FAILS exits
# non-zero. So "not recorded" stays a warning and "could not ask"
# becomes a refusal.
if ! RUNNING_SHA="$(az containerapp show \
  --name "$CONTAINER_APP_NAME" \
  --resource-group "$RESOURCE_GROUP" \
  --query "properties.template.containers[0].env[?name=='PPBF_RELEASE_SHA'].value | [0]" \
  -o tsv 2>/dev/null)"; then
  echo "::error::Could not read PPBF_RELEASE_SHA from ${CONTAINER_APP_NAME}. The" \
       "rollback guard cannot run without it, and skipping it silently is how a" \
       "stale deploy gets promoted. Re-run; if it persists, check the Azure" \
       "credentials and resource group before deploying."
  exit 1
fi

echo "running digest : ${RUNNING_DIGEST:-<none>}"
echo "incoming digest: ${INCOMING_DIGEST}"
echo "running commit : ${RUNNING_SHA:-<not recorded>}"
echo "incoming commit: ${INCOMING_SHA}"

if [ "$RUNNING_DIGEST" = "$INCOMING_DIGEST" ]; then
  echo "Same image already running. This is a re-apply, not a change."
  exit 0
fi

if [ -z "$RUNNING_SHA" ]; then
  echo "::warning::Production carries no PPBF_RELEASE_SHA, so this deploy cannot be" \
       "checked for being older than what is running. It will be recorded from now on."
  exit 0
fi

if ! git cat-file -e "${RUNNING_SHA}^{commit}" 2>/dev/null; then
  echo "::warning::The commit production runs (${RUNNING_SHA}) is not in this" \
       "repository's history -- force-push, or an image built elsewhere. Ancestry" \
       "cannot be checked; proceeding on the digest comparison alone."
  exit 0
fi

if [ "$RUNNING_SHA" = "$INCOMING_SHA" ]; then
  echo "Same commit, different image -- a rebuild of what is already live. Allowed."
  exit 0
fi

if git merge-base --is-ancestor "$INCOMING_SHA" "$RUNNING_SHA"; then
  if [ "$ALLOW_ROLLBACK" = "YES" ]; then
    echo "::warning::ROLLBACK: ${INCOMING_SHA} is an ancestor of the running" \
         "${RUNNING_SHA}. Proceeding because allow_rollback=YES."
    exit 0
  fi
  echo "::error::REFUSING A SILENT ROLLBACK."
  echo "::error::Production runs ${RUNNING_SHA}. This run would deploy ${INCOMING_SHA}," \
       "which is an ANCESTOR of it -- every change between the two would be reverted."
  echo "::error::If that is what you want, dispatch again with allow_rollback=YES."
  echo "::error::If it is not, this is probably a stale dispatch that has been sitting" \
       "at the approval gate while newer work shipped. Cancel it."
  exit 1
fi

echo "Incoming commit is not an ancestor of what is running. Proceeding."
