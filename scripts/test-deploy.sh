#!/usr/bin/env bash
# Tries the build / swap / rollback steps of scripts/deploy.sh in a scratch folder, with stand-ins for npm, git, systemctl and the
# health check, so the safety rules can be checked without a server:   bash scripts/test-deploy.sh
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
source "$here/deploy.sh"   # only defines the functions: main runs when the script is executed
set +e                      # (the script stops on any error; here a step is expected to fail now and then)

pass=0 fail=0
check() { # check "description" command...
  local what=$1; shift
  if "$@"; then pass=$((pass + 1)); echo "  ok   $what"; else fail=$((fail + 1)); echo "  FAIL $what"; fi
}
marker() { cat "$1/marker" 2>/dev/null; }

# Stand-ins
RESTARTS=0
restart_service() { RESTARTS=$((RESTARTS + 1)); }
git() { return 0; }
HEALTHY=1
healthy() { [ "$HEALTHY" = 1 ] && [ "$(marker .next)" = "new" ]; }  # the stand-in site is healthy when the new build is live
BUILD_WORKS=1
SAW_LIVE_TYPES=0
npm() { # `npm run build` writes a build to the folder it was told to use, or fails halfway like a broken build
  if [ -e .next/types ] || [ -e .next/dev/types ]; then SAW_LIVE_TYPES=1; fi  # what the type check would have read
  mkdir -p "$NEXT_DIST_DIR"
  if [ "$BUILD_WORKS" = 1 ]; then echo new > "$NEXT_DIST_DIR/marker"; else echo broken > "$NEXT_DIST_DIR/marker"; return 1; fi
}

fresh() { # a scratch app folder whose live build is "old", with an image cache in it
  work=$(mktemp -d); cd "$work"
  mkdir -p .next/cache/images; echo old > .next/marker; echo resized > .next/cache/images/a.webp
  RESTARTS=0; HEALTHY=1; BUILD_WORKS=1
}

echo "A build that fails changes nothing"
fresh; BUILD_WORKS=0
build_aside; status=$?
check "the build reports failure" test "$status" -ne 0
check "the live build is untouched" test "$(marker .next)" = old
check "the half-built folder is removed" test ! -e "$BUILD_DIR"
check "the service was not restarted" test "$RESTARTS" -eq 0

echo "A good build is swapped in, and the old one kept"
fresh
build_aside; status=$?
check "the build reports success" test "$status" -eq 0
check "the live build is still the old one until the swap" test "$(marker .next)" = old
swap_in; restart_service
check "the new build is live" test "$(marker .next)" = new
check "the old build is kept for a rollback" test "$(marker "$PREVIOUS_DIR")" = old
check "the resized pictures came along" test -f .next/cache/images/a.webp
check "the build folder is gone" test ! -e "$BUILD_DIR"
check "the service was restarted once" test "$RESTARTS" -eq 1
check "the new version counts as healthy" healthy

echo "The running build's route types are hidden from the new build's type check"
for outcome in 1 0; do
  fresh; BUILD_WORKS=$outcome; SAW_LIVE_TYPES=0
  mkdir -p .next/types .next/dev/types; echo stale > .next/types/validator.ts; echo stale > .next/dev/types/routes.d.ts
  build_aside
  label=$([ "$outcome" = 1 ] && echo "good" || echo "failed")
  check "the $label build did not see .next/types" test "$SAW_LIVE_TYPES" -eq 0
  check "they are back in the live build after a $label build" test "$(cat .next/types/validator.ts 2>/dev/null)" = stale
  check "the dev types are back too after a $label build" test "$(cat .next/dev/types/routes.d.ts 2>/dev/null)" = stale
  check "nothing is left in the folder they waited in" test -z "$LIVE_TYPES_ASIDE"
done

echo "A first deploy with no live build yet"
fresh; rm -rf .next
build_aside; status=$?
check "it builds" test "$status" -eq 0
swap_in
check "the new build is live" test "$(marker .next)" = new

echo "A new version that does not come up is rolled back"
fresh
build_aside; swap_in; restart_service
HEALTHY=0
if healthy; then check "unhealthy is detected" false; else check "unhealthy is detected" true; fi
rollback
check "the old build is live again" test "$(marker .next)" = old
check "the bad build is kept for inspection" test "$(marker "$FAILED_DIR")" = new
check "the previous-build slot is empty again" test ! -e "$PREVIOUS_DIR"
check "the service was restarted for the rollback too" test "$RESTARTS" -eq 2

echo "A rollback with nothing to go back to says so"
fresh
rollback >/dev/null; status=$?
check "it fails" test "$status" -ne 0
check "the live build is untouched" test "$(marker .next)" = old
check "the service was not restarted" test "$RESTARTS" -eq 0

echo "A second deploy replaces the kept build, not the live one"
fresh
build_aside; swap_in
build_aside; swap_in
check "the live build is the newest" test "$(marker .next)" = new
check "only one previous build is kept" test "$(ls -d .next-* | wc -l | tr -d ' ')" -eq 1

echo "The disk check refuses when too little is free"
fresh
MIN_FREE_MB=999999999 enough_disk; status=$?
check "not enough disk is refused" test "$status" -ne 0
MIN_FREE_MB=1 enough_disk; status=$?
check "enough disk is accepted" test "$status" -eq 0

echo "A folder's .deploy.env sets only the names it may set"
fresh
SERVICE=ecram-execs HEALTH_URL=http://127.0.0.1:3000
load_folder_settings
check "no file: the live service stays" test "$SERVICE" = ecram-execs
printf '# staging\nSERVICE=ecram-staging\nHEALTH_URL=http://127.0.0.1:3001\nPATH=/nowhere\nDEPLOY_NICE=15\n' > .deploy.env
load_folder_settings
check "the service is staging's" test "$SERVICE" = ecram-staging
check "the health check uses staging's port" test "$HEALTH_URL" = http://127.0.0.1:3001
check "the priority is read" test "$DEPLOY_NICE" = 15
check "other names are ignored" test "$PATH" != /nowhere
SERVICE=ecram-execs HEALTH_URL=http://127.0.0.1:3000; unset DEPLOY_NICE

echo "A folder that is not the live one may not restart the live service or use the live database"
fresh
mkdir -p live && printf 'DATABASE_URL=postgres://live\n' > live/.env
r=0; LIVE_DIR=$PWD/live SERVICE=ecram-execs guard_folder >/dev/null 2>&1 || r=$?
check "another folder naming the live service: refused" test "$r" -ne 0
r=0; LIVE_DIR=$PWD/live SERVICE=ecram-execs.service guard_folder >/dev/null 2>&1 || r=$?
check "…also written as ecram-execs.service" test "$r" -ne 0
r=0; LIVE_DIR=$PWD SERVICE=ecram-execs guard_folder >/dev/null 2>&1 || r=$?
check "the live folder itself: allowed" test "$r" -eq 0
printf 'DATABASE_URL=postgres://live\n' > .env
r=0; LIVE_DIR=$PWD/live SERVICE=ecram-staging guard_folder >/dev/null 2>&1 || r=$?
check "another folder with the live database: refused" test "$r" -ne 0
printf 'DATABASE_URL=postgres://staging\n' > .env
r=0; LIVE_DIR=$PWD/live SERVICE=ecram-staging guard_folder >/dev/null 2>&1 || r=$?
check "staging with its own service and database: allowed" test "$r" -eq 0
printf 'SERVICE="ecram-execs.service" \n' > .deploy.env; SERVICE=x
load_folder_settings
check "quotes, spaces and .service are taken off a .deploy.env value" test "$SERVICE" = ecram-execs
SERVICE=ecram-execs; rm -f .env .deploy.env

echo "The commit to deploy"
fresh
(
  unset -f git
  export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
  git init -q -b main . && for c in a b c; do git commit -q --allow-empty -m "$c"; done
  a=$(git rev-parse HEAD~2) b=$(git rev-parse HEAD~1) c=$(git rev-parse HEAD)
  git update-ref refs/remotes/origin/main "$c"
  git checkout -q -b side "$a" && git commit -q --allow-empty -m side && side=$(git rev-parse HEAD)
  git checkout -q main && git reset -q --hard "$b"   # this folder runs b; main has moved on to c
  r=0; t=$(DEPLOY_REF= deploy_target 2>/dev/null) || r=$?
  check "by default, the newest main" test "$r$t" = "0$c"
  r=0; t=$(DEPLOY_REF=$c deploy_target 2>/dev/null) || r=$?
  check "a newer commit of main is accepted" test "$r$t" = "0$c"
  r=0; DEPLOY_REF=$a deploy_target >/dev/null 2>&1 || r=$?
  check "an older commit is refused (that is --rollback)" test "$r" -ne 0
  r=0; DEPLOY_REF=$side deploy_target >/dev/null 2>&1 || r=$?
  check "a commit not on main is refused" test "$r" -ne 0
  r=0; DEPLOY_REF=nonsense deploy_target >/dev/null 2>&1 || r=$?
  check "something that is not a commit is refused" test "$r" -ne 0
  mkdir -p staging && printf '%s\n' "$c" > staging/.deployed-commit
  r=0; t=$(STAGING_DIR=$PWD/staging DEPLOY_REF=staging deploy_target 2>/dev/null) || r=$?
  check "DEPLOY_REF=staging is the commit staging runs" test "$r$t" = "0$c"
  r=0; STAGING_DIR=$PWD/nowhere DEPLOY_REF=staging deploy_target >/dev/null 2>&1 || r=$?
  check "DEPLOY_REF=staging with no staging record is refused" test "$r" -ne 0
  git checkout -q main && git reset -q --hard "$c" && printf '%s\n' "$b" > .deployed-commit   # checkout ahead, b runs
  r=0; t=$(DEPLOY_REF=$b deploy_target 2>/dev/null) || r=$?
  check "the commit that runs is the baseline, not a checkout that went ahead" test "$r$t" = "0$b"
  rm -f .deployed-commit
  echo "$pass $fail" > "$work/.counts"
)
read -r pass fail < "$work/.counts"

echo "The staging auto-deploy refuses to run in the live folder"
fresh
mkdir -p scripts && cp "$here/staging-autodeploy.sh" scripts/
r=0; bash scripts/staging-autodeploy.sh >/dev/null 2>&1 || r=$?
check "no .deploy.env: refused" test "$r" -ne 0
printf 'SERVICE=ecram-execs\n' > .deploy.env
r=0; bash scripts/staging-autodeploy.sh >/dev/null 2>&1 || r=$?
check "a .deploy.env naming the live service: refused" test "$r" -ne 0
printf "SERVICE='ecram-execs.service'\n" > .deploy.env
r=0; bash scripts/staging-autodeploy.sh >/dev/null 2>&1 || r=$?
check "…also quoted and with .service" test "$r" -ne 0

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
