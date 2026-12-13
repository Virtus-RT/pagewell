#!/usr/bin/env bash
# Rebuild the one migration this branch adds. Lanes each generated their own
# 0037; the branch ships a single one generated from the merged schema.
set -euo pipefail
cd "$(dirname "$0")/../apps/website" || exit 1
base=${BASELINE:?set BASELINE to the commit that added meta/0036_snapshot.json}
git rm -rq --cached drizzle >/dev/null 2>&1 || true
rm -rf drizzle
git checkout -q "$base" -- drizzle
npx drizzle-kit generate --name hardening_and_notifications 2>&1 | tail -1
ls drizzle | tail -2

# drizzle-kit drops the ON UPDATE / ON DELETE clause from a foreign key added
# with ALTER TABLE ... ADD. Put each known one back, and fail on any new one.
sql=drizzle/0037_hardening_and_notifications.sql
perl -pi -e 's/(ADD `team_notification_id` text REFERENCES team_notification\(id\));/$1 ON UPDATE no action ON DELETE set null;/' "$sql"
if grep -nE '^ALTER TABLE .* ADD .* REFERENCES [a-zA-Z_]+\([a-z_]+\);' "$sql"; then
  echo "an added foreign key lost its ON DELETE clause; patch it above" >&2
  exit 1
fi
