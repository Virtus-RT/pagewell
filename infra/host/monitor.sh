#!/usr/bin/env bash
# Publishes the host metrics the stack alarms on, to CloudWatch namespace Pagewell.
# Run every 5 minutes by pagewell-monitor.timer (bootstrap.sh installs it).
#   DiskUsedPercent    percent of / in use
#   ReplicaAgeSeconds  seconds since Litestream last wrote a level-0 file to S3
# The server writes health_heartbeat every minute, so a healthy replica is never
# more than a minute or two old. A silent monitor also alarms: the replica
# alarm treats missing data as breaching.
set -euo pipefail

PAGEWELL_DIR=/opt/pagewell
# StateDirectory=pagewell-monitor in the unit; keeps the newest key seen, so
# each run lists only the files written since.
STATE=${STATE_DIRECTORY:-/var/lib/pagewell-monitor}/newest-l0
# Litestream 0.5 keeps each level under a four-digit directory; 0000 is level 0.
L0_PREFIX=pagewell.sqlite/0000/

# shellcheck source=/dev/null
source "$PAGEWELL_DIR/instance.env"
: "${LITESTREAM_BUCKET:?missing in instance.env}" "${AWS_REGION:?missing in instance.env}"

disk_used=$(df --output=pcent / | tail -n 1 | tr -dc '0-9')

last_key='' last_modified=''
if [[ -f "$STATE" ]]; then
  read -r last_key last_modified <"$STATE" || true
fi
# Level-0 names are zero-padded hex TXIDs, so the last key listed is the newest.
# With text output the CLI runs the query on each page of 1000 keys and prints one
# line per page, so the newest key is on the last line.
newest=$(aws s3api list-objects-v2 --region "$AWS_REGION" --bucket "$LITESTREAM_BUCKET" \
  --prefix "$L0_PREFIX" ${last_key:+--start-after "$last_key"} \
  --query 'Contents[-1].[Key, LastModified]' --output text | tail -n 1)
if [[ "$newest" != "None" && -n "$newest" ]]; then
  read -r last_key last_modified <<<"$newest"
  printf '%s %s\n' "$last_key" "$last_modified" >"$STATE.tmp"
  mv -f "$STATE.tmp" "$STATE"
fi

if [[ -n "$last_modified" ]]; then
  replica_age=$(($(date -u +%s) - $(date -u -d "$last_modified" +%s)))
else
  # No replica at all: report it as infinitely stale rather than not at all.
  replica_age=999999
fi

aws cloudwatch put-metric-data --region "$AWS_REGION" --namespace Pagewell --metric-data \
  "MetricName=DiskUsedPercent,Value=${disk_used},Unit=Percent" \
  "MetricName=ReplicaAgeSeconds,Value=${replica_age},Unit=Seconds"
echo "disk ${disk_used}%, replica ${replica_age}s old"
