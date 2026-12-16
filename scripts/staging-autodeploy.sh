#!/usr/bin/env bash
# Keeps staging on the newest main. Run by cron as the `ecram` user every 10 minutes:
#
#   */10 * * * * bash -lc /srv/ecram-staging/scripts/staging-autodeploy.sh >> /home/ecram/staging-deploy.log 2>&1
#
# When main has a commit staging does not run yet, it deploys it with scripts/deploy.sh, which reads staging's .deploy.env
# (service ecram-staging, port 3001, migrations applied, low priority) and waits for any other deploy on the server. A commit
# whose deploy fails is tried at most three times; after that only a newer commit on main is. It refuses to run anywhere but
# a folder whose .deploy.env names a service other than the live one, and deploy.sh refuses again before changing anything
# if this folder would restart the live service or use the live database.
set -euo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin:$PATH
cd "$(dirname "$0")/.."

if [ ! -f .deploy.env ] || ! grep -q '^SERVICE=' .deploy.env \
  || grep -Eq "^SERVICE=[\"']?ecram-execs(\.service)?[\"']?[[:space:]]*$" .deploy.env; then
  echo "✗ $(date -Is) $(pwd) is not a staging folder (no .deploy.env naming a staging service). Not deploying."
  exit 1
fi

# One run at a time in this folder, so a run never moves the checkout under another run's build
exec 8>>.autodeploy.lock
flock -n 8 || exit 0

ATTEMPTS=.autodeploy-attempted   # "<commit> <tries>"
MAX_TRIES=3
git fetch -q origin main
newest=$(git rev-parse origin/main)
if [ "$newest" = "$(cat .deployed-commit 2>/dev/null || true)" ]; then exit 0; fi
tried=0
if [ -s "$ATTEMPTS" ]; then read -r last_sha last_tries < "$ATTEMPTS" || true; fi
if [ "${last_sha:-}" = "$newest" ]; then tried=${last_tries:-0}; fi
if [ "$tried" -ge "$MAX_TRIES" ]; then exit 0; fi

echo "== $(date -Is) main is at $(git rev-parse --short "$newest"): deploying it to staging (try $((tried + 1)) of $MAX_TRIES)"
# Move the checkout before bash reads deploy.sh, so a change to deploy.sh in this commit is read whole, not half-way.
git checkout -q main
git merge --ff-only -q "$newest"
printf '%s %s\n' "$newest" "$((tried + 1))" > "$ATTEMPTS"
# deploy.sh inherits fd 8, so this folder stays locked until it ends
exec bash scripts/deploy.sh
