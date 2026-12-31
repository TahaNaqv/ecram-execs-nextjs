#!/usr/bin/env bash
# Update the app on the server. Run as the `ecram` user from /srv/ecram-execs:
#
#   ./scripts/deploy.sh                      # pull, install if needed, build aside, swap in, restart, check
#   APPLY_MIGRATIONS=1 ./scripts/deploy.sh   # …and apply pending migrations first, after you've read the list
#   ./scripts/deploy.sh --rollback           # put the previous build back (the one before the last deploy)
#   DEPLOY_REF=staging ./scripts/deploy.sh   # deploy the commit staging runs now, not the newest main (see below)
#   DEPLOY_REF=<commit> ./scripts/deploy.sh  # deploy that commit of main
#   DEPLOY_REF=hotfix/<name> ./scripts/deploy.sh  # deploy that branch, not on main (a fix main cannot carry yet)
#
# After a hotfix, every deploy that does not contain it is refused, the newest main included: merge the hotfix into main
# with a true merge (not squash or rebase, which make new commits), or main can never be deployed here again.
#
# Staging (/srv/ecram-staging) runs this same script. Its own .deploy.env (not in git) names its service, port and
# priority, so the script there can only ever restart staging; the live folder has no such file and keeps the defaults.
# Only one deploy runs at a time on the server (staging or live): a second one waits for the first, so two builds never
# share the one CPU and the live site's build is never starved by staging's.
#
# The site never serves from a build that is being written. The new version is built into .next-build while the running
# one keeps serving from .next; only when that build has succeeded are the folders swapped and the service restarted. If the
# build fails, nothing has changed: the site is still on the previous version. If the new version does not come up healthy
# (the service running, the home page answering, every script and stylesheet it links to fetchable), the previous build is put
# back and restarted. The previous build stays in .next-previous after a good deploy, for --rollback.
#
# Migrations are applied only when you say so, the same rule as `npm run db:migrate:prod`. If any are pending and you
# have not said so, the script stops before it builds or restarts anything: new code that expects a column the database
# does not have would fail on every page that reads it, so the site keeps running the previous version until you decide.
#
# Dependencies are installed only when package.json or package-lock.json changed since the last install (FORCE_INSTALL=1 to
# install anyway): `npm ci` empties node_modules first, and the running site reads from it.
set -euo pipefail

SERVICE=${SERVICE:-ecram-execs}
HEALTH_URL=${HEALTH_URL:-http://127.0.0.1:3000}
BUILD_DIR=.next-build
PREVIOUS_DIR=.next-previous
FAILED_DIR=.next-failed
MIN_FREE_MB=${MIN_FREE_MB:-1500}
DEPLOY_LOCK=${DEPLOY_LOCK:-$HOME/.ecram-deploy.lock}
LIVE_DIR=${LIVE_DIR:-/srv/ecram-execs}
LIVE_SERVICE=ecram-execs
STAGING_DIR=${STAGING_DIR:-/srv/ecram-staging}
DEPLOYED_FILE=.deployed-commit

# The folder's own settings, when it has a .deploy.env (staging does; the live folder does not). Only these names are read,
# so a stray line cannot change anything else about the deploy.
load_folder_settings() {
  [ -f .deploy.env ] || return 0
  local line key value
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|'#'*) continue ;; esac
    key=${line%%=*}; value=${line#*=}
    value=$(printf '%s' "$value" | tr -d '[:space:]"'"'"'')
    case "$key" in
      SERVICE) SERVICE=${value%.service} ;;
      HEALTH_URL) HEALTH_URL=$value ;;
      APPLY_MIGRATIONS) APPLY_MIGRATIONS=$value ;;
      DEPLOY_NICE) DEPLOY_NICE=$value ;;
    esac
  done < .deploy.env
}

# Refuses (before anything changes) when a folder other than the live one would restart the live service or use the live
# database: the staging folder without its .deploy.env, say, would otherwise build staging's code into the live site.
guard_folder() {
  local here live_db here_db
  here=$(pwd -P)
  if [ "$here" != "$(cd "$LIVE_DIR" 2>/dev/null && pwd -P)" ]; then
    if [ "${SERVICE%.service}" = "$LIVE_SERVICE" ]; then
      echo "✗ $here is not the live folder ($LIVE_DIR) but would restart the live service $LIVE_SERVICE." >&2
      echo "  Its .deploy.env must name its own service (SERVICE=…). Nothing was changed." >&2
      return 1
    fi
    if [ -f "$LIVE_DIR/.env" ] && [ -f .env ]; then
      live_db=$(grep -E '^DATABASE_URL=' "$LIVE_DIR/.env" | tail -1 || true)
      here_db=$(grep -E '^DATABASE_URL=' .env | tail -1 || true)
      if [ -n "$live_db" ] && [ "$live_db" = "$here_db" ]; then
        echo "✗ $here uses the live database (its .env has the live DATABASE_URL). Nothing was changed." >&2
        return 1
      fi
    fi
  fi
  return 0
}

# Low priority for CPU, disk and memory (the kernel kills this build first if memory runs out), when the folder asks for it
lower_priority() {
  [ -n "${DEPLOY_NICE:-}" ] || return 0
  renice -n "$DEPLOY_NICE" -p $$ >/dev/null 2>&1 || true
  ionice -c3 -p $$ >/dev/null 2>&1 || true
  { echo 1000 > /proc/self/oom_score_adj; } 2>/dev/null || true
}

# The commit to deploy: the newest main by default; DEPLOY_REF=staging is the commit staging runs now; DEPLOY_REF=hotfix/<name>
# is that branch's newest commit (fetched first, see main), for a fix that has to go live before main can (30 Dec 2026: main
# holds work not ready for live); any other DEPLOY_REF is a commit, which must be on main. Whatever it is, it must not be older
# than what this folder runs (going back is --rollback's job), so after a hotfix the newest main is refused until the hotfix is
# merged into main, instead of quietly taking the fix off the site.
is_hotfix_ref() { case "${1:-}" in hotfix/?*) [[ "$1" =~ ^hotfix/[A-Za-z0-9._/-]+$ && "$1" != *..* ]] ;; *) return 1 ;; esac; }

deploy_target() {
  local ref=${DEPLOY_REF:-}
  local hotfix=0
  if [ -z "$ref" ]; then ref=origin/main; fi
  if is_hotfix_ref "$ref"; then hotfix=1; ref="origin/$ref"; fi
  if [ "$ref" = "staging" ]; then
    if [ ! -s "$STAGING_DIR/$DEPLOYED_FILE" ]; then
      echo "✗ Staging has no deployed commit on record ($STAGING_DIR/$DEPLOYED_FILE)." >&2
      return 1
    fi
    ref=$(tr -d '[:space:]' < "$STAGING_DIR/$DEPLOYED_FILE")
  fi
  local sha
  if ! sha=$(git rev-parse --verify --quiet "${ref}^{commit}"); then
    echo "✗ $ref is not a commit this folder knows (after fetching)." >&2
    return 1
  fi
  if [ "$hotfix" = 0 ] && ! git merge-base --is-ancestor "$sha" origin/main; then
    echo "✗ $ref is not on main." >&2
    return 1
  fi
  # A hotfix deploy that stopped early (before the build, or with a failed build) leaves the checkout on the hotfix while the
  # deployed commit on record is still the one before it: that checkout is not on main, so only a target containing it goes.
  local head
  head=$(git rev-parse HEAD)
  if [ "$hotfix" = 0 ] && ! git merge-base --is-ancestor "$head" origin/main && ! git merge-base --is-ancestor "$head" "$sha"; then
    echo "✗ This folder is checked out at $(git rev-parse --short "$head"), which is not on main (a hotfix deploy that stopped early?)." >&2
    echo "  Run the same hotfix again (DEPLOY_REF=hotfix/<name>), or merge it into main first. Nothing was changed." >&2
    return 1
  fi
  # What runs here is the deployed commit on record; the checkout may be ahead of it after a deploy that stopped early
  local running
  running=""
  if [ -s "$DEPLOYED_FILE" ]; then running=$(tr -d '[:space:]' < "$DEPLOYED_FILE"); fi
  if [ -z "$running" ] || ! git rev-parse --verify --quiet "${running}^{commit}" >/dev/null; then running=$(git rev-parse HEAD); fi
  if ! git merge-base --is-ancestor "$running" "$sha"; then
    if git merge-base --is-ancestor "$sha" "$running"; then
      echo "✗ $ref is older than what runs here ($(git rev-parse --short "$running")). To go back, use --rollback." >&2
    else
      echo "✗ $ref does not contain what runs here ($(git rev-parse --short "$running"), a hotfix?)." >&2
      echo "  Merge that commit into $ref first, or it would be taken off the site. Nothing was changed." >&2
    fi
    return 1
  fi
  printf '%s\n' "$sha"
}

restart_service() {
  sudo systemctl restart "$SERVICE"
}

# 0 when the service runs, the home page answers, and every script and stylesheet it links to can be fetched: a build whose
# files are missing answers the page but not the files, which is what a broken deploy looks like to a visitor.
healthy() {
  local tries=${1:-10} html asset ok i
  for ((i = 1; i <= tries; i++)); do
    if systemctl is-active --quiet "$SERVICE" && html=$(curl -fsS --max-time 15 "$HEALTH_URL/en" 2>/dev/null); then
      ok=1
      for asset in $(printf '%s' "$html" | grep -o '/_next/static/[^"]*\.\(js\|css\)' | sort -u); do
        curl -fsS -o /dev/null --max-time 15 "$HEALTH_URL$asset" 2>/dev/null || { ok=0; break; }
      done
      if [ "$ok" = 1 ]; then return 0; fi
    fi
    sleep 2
  done
  return 1
}

enough_disk() {
  local free
  free=$(df -Pm . | awk 'NR==2 { print $4 }')
  [ "${free:-0}" -ge "$MIN_FREE_MB" ]
}

lock_sum() {
  cat package.json package-lock.json | { sha256sum 2>/dev/null || shasum -a 256; } | cut -d' ' -f1
}

install_dependencies() {
  local sum
  sum=$(lock_sum)
  if [ "${FORCE_INSTALL:-0}" != "1" ] && [ -f node_modules/.deploy-lock-sum ] && [ "$(cat node_modules/.deploy-lock-sum)" = "$sum" ]; then
    echo "→ Dependencies unchanged"
    return 0
  fi
  echo "→ Installing dependencies"
  npm ci --no-audit --no-fund 9>&-
  printf '%s' "$sum" > node_modules/.deploy-lock-sum
}

# tsconfig.json lists the running build's route types (.next/types, .next/dev/types), so the new build's type check reads them
# too, and a page deleted since the last deploy fails it ("Cannot find module '…/route.js'"). Those files are only for type
# checking and are never served, so they wait outside the project while the new version builds, and come back afterwards.
# (Not into a folder inside the project: tsconfig's "**/*.ts" would find them there.)
LIVE_TYPES_ASIDE=""
hide_live_types() {
  LIVE_TYPES_ASIDE=$(mktemp -d "${TMPDIR:-/tmp}/ecram-live-types.XXXXXX")
  if [ -d .next/types ]; then mv .next/types "$LIVE_TYPES_ASIDE/types"; fi
  if [ -d .next/dev/types ]; then mv .next/dev/types "$LIVE_TYPES_ASIDE/dev-types"; fi
}

restore_live_types() {
  [ -n "$LIVE_TYPES_ASIDE" ] || return 0
  if [ -d .next ] && [ -d "$LIVE_TYPES_ASIDE/types" ]; then mv "$LIVE_TYPES_ASIDE/types" .next/types; fi
  if [ -d .next/dev ] && [ -d "$LIVE_TYPES_ASIDE/dev-types" ]; then mv "$LIVE_TYPES_ASIDE/dev-types" .next/dev/types; fi
  rm -rf "$LIVE_TYPES_ASIDE"
  LIVE_TYPES_ASIDE=""
}

# Builds into $BUILD_DIR. Next adds that folder to tsconfig.json while it does; that file is put back either way.
build_aside() {
  rm -rf "$BUILD_DIR"
  hide_live_types
  if NEXT_DIST_DIR="$BUILD_DIR" npm run build 9>&-; then
    restore_live_types
    git checkout -- tsconfig.json
    return 0
  fi
  restore_live_types
  git checkout -- tsconfig.json 2>/dev/null || true
  rm -rf "$BUILD_DIR"
  return 1
}

# The new build becomes .next, the one it replaces becomes .next-previous. The pictures the image optimiser has already resized
# come along, so the first visitors after a deploy do not all wait for them.
swap_in() {
  rm -rf "$PREVIOUS_DIR" "$FAILED_DIR"
  if [ -d .next ]; then mv .next "$PREVIOUS_DIR"; fi
  mv "$BUILD_DIR" .next
  if [ -d "$PREVIOUS_DIR/cache/images" ]; then
    mkdir -p .next/cache
    cp -a "$PREVIOUS_DIR/cache/images" .next/cache/images
  fi
}

# The previous build back in place (the one that was just swapped in is kept as .next-failed) and the service restarted.
rollback() {
  if [ ! -d "$PREVIOUS_DIR" ]; then
    echo "✗ There is no previous build to go back to ($PREVIOUS_DIR)."
    return 1
  fi
  rm -rf "$FAILED_DIR"
  if [ -d .next ]; then mv .next "$FAILED_DIR"; fi
  mv "$PREVIOUS_DIR" .next
  restart_service
}

main() {
  cd "$(dirname "$0")/.."
  load_folder_settings
  guard_folder || exit 1
  lower_priority

  # One deploy at a time on this server: the lock is held until the script ends, however it ends.
  exec 9>>"$DEPLOY_LOCK"
  if ! flock -n 9; then
    echo "→ Another deploy is running on this server; waiting for it to finish"
    flock -w 1800 9 || { echo "✗ Gave up after 30 minutes waiting for the other deploy. Nothing was changed."; exit 1; }
  fi
  echo "→ Deploying $(pwd) (service $SERVICE)"

  if [ "${1:-}" = "--rollback" ]; then
    echo "→ Putting the previous build back"
    rollback
    # Which commit the previous build came from is not recorded, so there is no deployed commit on record any more
    rm -f "$DEPLOYED_FILE"
    if healthy; then
      echo "✓ $SERVICE is running on the previous build"
    else
      echo "✗ The previous build does not come up cleanly either: see  journalctl -u $SERVICE"
      exit 1
    fi
    return 0
  fi

  echo "→ Fetching main"
  git fetch origin main
  if is_hotfix_ref "${DEPLOY_REF:-}"; then
    echo "→ Fetching $DEPLOY_REF"
    git fetch origin "+refs/heads/$DEPLOY_REF:refs/remotes/origin/$DEPLOY_REF"
  elif [[ "${DEPLOY_REF:-}" == hotfix/* ]]; then
    echo "✗ $DEPLOY_REF is not a usable branch name. Nothing was changed." >&2
    exit 1
  fi
  git checkout main
  local target
  target=$(deploy_target) || exit 1
  if [ -n "${DEPLOY_REF:-}" ]; then echo "→ Deploying $(git rev-parse --short "$target") ($DEPLOY_REF), not the newest main"; fi
  if git merge-base --is-ancestor HEAD "$target"; then
    git merge --ff-only "$target"
  else
    # The checkout went past the target in a deploy that stopped before the build: move it back to the target
    git checkout -q -B main "$target"
  fi
  local deploying
  deploying=$(git rev-parse HEAD)

  install_dependencies

  echo "→ Pending migrations (dry run)"
  PLAN=$(mktemp)
  trap 'rm -f "$PLAN"' EXIT
  npm run db:migrate:prod 2>&1 | tee "$PLAN"

  if [ "${APPLY_MIGRATIONS:-0}" = "1" ]; then
    echo "→ Applying migrations"
    npm run db:migrate:prod -- --apply
  elif grep -q '^ *pending:' "$PLAN"; then
    echo
    echo "✗ Stopping before the build. The migrations listed above are pending and this code needs them."
    echo "  Nothing was built or restarted: the site is still running the previous version."
    echo "  Read the list, then run:  APPLY_MIGRATIONS=1 ./scripts/deploy.sh"
    exit 1
  fi

  if ! enough_disk; then
    echo "✗ Less than ${MIN_FREE_MB} MB of disk is free: not building. The site is still running the previous version."
    exit 1
  fi

  echo "→ Building into $BUILD_DIR (the site keeps running from .next meanwhile)"
  if ! build_aside; then
    echo
    echo "✗ The build failed. Nothing was changed: the site is still running the previous version."
    exit 1
  fi

  echo "→ Swapping in the new build and restarting"
  swap_in
  restart_service

  if healthy; then
    printf '%s\n' "$deploying" > "$DEPLOYED_FILE"
    echo "✓ $SERVICE is running ($(git rev-parse --short HEAD))"
    curl -fsS -o /dev/null -w "✓ homepage answered %{http_code}\n" "$HEALTH_URL/en"
    echo "  The previous build is kept in $PREVIOUS_DIR:  ./scripts/deploy.sh --rollback  puts it back."
  else
    echo
    echo "✗ The new version did not come up cleanly. Putting the previous build back."
    if rollback && healthy; then
      echo "✓ $SERVICE is running on the previous build again. The new build is in $FAILED_DIR for inspection."
    else
      echo "✗ The previous build does not come up cleanly either: see  journalctl -u $SERVICE"
    fi
    exit 1
  fi
}

# Run only when executed, so scripts/test-deploy.sh can load the functions above and try them with stand-ins
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
