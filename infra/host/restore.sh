#!/usr/bin/env bash
# Restore the Pagewell database from the Litestream replica in S3.
#   /opt/pagewell/restore.sh [--force] [litestream restore flags, e.g. -timestamp 2026-10-22T10:00:00Z]
# Refuses to replace an existing database unless --force is given; with --force
# the current files are moved aside (pagewell.sqlite*.pre-restore-<time>), not deleted.
# The restore is integrity-checked; if it fails, the moved files are put back and
# pagewell and litestream stay stopped (nothing starts on a missing database).
# On a fresh host, just run deploy.sh: it restores automatically when the DB is missing.
#
#   /opt/pagewell/restore.sh --drill
# Restore drill (PagewellRestoreDrill, daily): restores the latest replica into a
# scratch file without stopping anything, runs a full integrity check, checks the
# health_heartbeat row is at most DRILL_MAX_AGE_SECONDS old, deletes the scratch
# copy and publishes RestoreDrillSuccess (1 or 0) to CloudWatch namespace Pagewell.
set -euo pipefail

PAGEWELL_DIR=/opt/pagewell
cd "$PAGEWELL_DIR"
export HOME=${HOME:-/root}

force=false
drill=false
if [[ "${1:-}" == "--drill" ]]; then
  drill=true
  shift
elif [[ "${1:-}" == "--force" ]]; then
  force=true
  shift
fi

if [[ ! -f "$PAGEWELL_DIR/compose.env" ]]; then
  echo "No $PAGEWELL_DIR/compose.env yet: run deploy.sh first (it restores a missing DB itself)." >&2
  exit 1
fi

compose() {
  docker compose --env-file "$PAGEWELL_DIR/compose.env" -f "$PAGEWELL_DIR/compose.yaml" "$@"
}

# A subshell, so its EXIT trap removes the scratch copy however it ends.
run_drill() (
  scratch=$(mktemp -d /var/tmp/pagewell-drill.XXXXXX) || exit 1
  trap 'rm -rf "$scratch"' EXIT
  # The litestream container runs as the node user (1000).
  chown 1000:1000 "$scratch" || exit 1
  echo "==> Restoring the latest replica into $scratch"
  compose run --rm --no-deps -T -v "$scratch:/drill" litestream \
    restore -config /etc/litestream.yml -integrity-check full "$@" \
    -o /drill/pagewell.sqlite /data/pagewell.sqlite </dev/null || exit 1
  echo "==> Checking the restored database"
  python3 - "$scratch/pagewell.sqlite" "${DRILL_MAX_AGE_SECONDS:-900}" <<'PY' || exit 1
import sqlite3, sys, time

path, max_age = sys.argv[1], int(sys.argv[2])
db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
result = db.execute("pragma integrity_check").fetchone()[0]
if result != "ok":
    sys.exit(f"integrity_check: {result}")
row = db.execute("select beat_at from health_heartbeat where id = 'server'").fetchone()
if row is None:
    sys.exit("no health_heartbeat row in the replica")
age = int(time.time() - row[0] / 1000)
print(f"integrity ok; newest heartbeat is {age}s old (limit {max_age}s)")
if age > max_age:
    sys.exit("the replica is older than the limit")
PY
)

if [[ "$drill" == true ]]; then
  # shellcheck source=/dev/null
  source "$PAGEWELL_DIR/instance.env"
  if run_drill "$@"; then success=1; else success=0; fi
  aws cloudwatch put-metric-data --region "$AWS_REGION" --namespace Pagewell \
    --metric-name RestoreDrillSuccess --value "$success" --unit Count
  if [[ "$success" == 1 ]]; then echo "==> Restore drill passed"; else echo "==> Restore drill FAILED" >&2; fi
  [[ "$success" == 1 ]]
  exit
fi

# pagewell.sqlite is not a stable copy while either process has it open.
echo "==> Stopping pagewell and litestream"
compose stop pagewell litestream
# Until the restore has succeeded, leaving the services stopped is the safe
# failure: nothing can start on a missing or half-restored database.
trap 'echo "Restore did not complete; pagewell and litestream are left stopped." >&2' EXIT

stamp=
if compose run --rm --no-deps -T pagewell test -e /data/pagewell.sqlite </dev/null; then
  if [[ "$force" != true ]]; then
    echo "/data/pagewell.sqlite exists; re-run with --force to move it aside and restore." >&2
    trap - EXIT
    echo "==> Starting pagewell and litestream"
    compose up -d pagewell litestream
    exit 1
  fi
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  echo "==> Moving the current database aside (suffix .pre-restore-$stamp)"
  # shellcheck disable=SC2016 # expanded by the container's shell
  compose run --rm --no-deps -T -e "STAMP=$stamp" pagewell sh -c '
    set -eu
    for f in pagewell.sqlite pagewell.sqlite-wal pagewell.sqlite-shm .pagewell.sqlite-litestream; do
      if [ -e "/data/$f" ]; then mv "/data/$f" "/data/$f.pre-restore-$STAMP"; fi
    done
  ' </dev/null
fi

echo "==> Restoring from the replica"
failed=$(date -u +%Y%m%dT%H%M%SZ)
if ! compose run --rm --no-deps -T litestream \
  restore -config /etc/litestream.yml -integrity-check quick "$@" /data/pagewell.sqlite </dev/null; then
  echo "Restore failed; moving its output aside (suffix .failed-restore-$failed)." >&2
  # shellcheck disable=SC2016 # expanded by the container's shell
  compose run --rm --no-deps -T -e "STAMP=$stamp" -e "FAILED=$failed" pagewell sh -c '
    set -eu
    for f in pagewell.sqlite pagewell.sqlite-wal pagewell.sqlite-shm .pagewell.sqlite-litestream; do
      if [ -e "/data/$f" ]; then mv "/data/$f" "/data/$f.failed-restore-$FAILED"; fi
      if [ -n "$STAMP" ] && [ -e "/data/$f.pre-restore-$STAMP" ]; then
        mv "/data/$f.pre-restore-$STAMP" "/data/$f"
      fi
    done
  ' </dev/null
  if [[ -n "$stamp" ]]; then
    echo "The previous database is back in place. Start it with:" >&2
    echo "  sudo docker compose --env-file $PAGEWELL_DIR/compose.env -f $PAGEWELL_DIR/compose.yaml up -d pagewell litestream" >&2
  fi
  exit 1
fi
echo "==> Restored /data/pagewell.sqlite"

trap - EXIT
echo "==> Starting pagewell and litestream"
compose up -d pagewell litestream
