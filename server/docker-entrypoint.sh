#!/bin/sh
set -e

echo "Running the boot steps (migrations, admin seed)..."
node dist/server/src/run-boot-steps.js

echo "Starting application..."
# The server logs in with the roles of its data sources. The passwords of the
# administrators and of the replication role stay with the boot steps.
exec env -u DB_PASSWORD -u SETTINGS_DB_PASSWORD -u SETTINGS_REPLICATION_PASSWORD -u SETTINGS_PRIMARY_URL node dist/server/src/main
