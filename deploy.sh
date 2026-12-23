#!/bin/bash
set -euo pipefail

# ==============================================================================
# SPT Quotation & Invoice Maker - Hardened Production VPS Deployment Script
# ==============================================================================

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"
}

fail_and_restore() {
    local exit_code=$?
    log "✖ ERROR: Deployment failed at line $1 (exit code: $exit_code)."
    if [ -d "$APP_DIR/.next.backup" ]; then
        log "↺ Restoring previous .next build directory to preserve running production app..."
        rm -rf "$APP_DIR/.next"
        mv "$APP_DIR/.next.backup" "$APP_DIR/.next"
        log "✔ Previous .next build restored. PM2 was NOT restarted."
    fi
    log "ℹ Database backup (if created) is preserved in: $APP_DIR/backups/"
    exit "$exit_code"
}

trap 'fail_and_restore $LINENO' ERR

log "=== [1/7] Validating environment configuration ==="
if [ ! -f "$APP_DIR/.env" ]; then
    log "✖ ERROR: .env file not found in $APP_DIR. Production deployment aborted."
    exit 1
fi

set -a
# shellcheck disable=SC1091
source "$APP_DIR/.env"
set +a

if [ -z "${DATABASE_URL:-}" ]; then
    log "✖ ERROR: DATABASE_URL is not set in .env."
    exit 1
fi

if [ -z "${JWT_SECRET:-}" ] || [ "${#JWT_SECRET}" -lt 32 ]; then
    log "✖ ERROR: JWT_SECRET must be set in .env and at least 32 characters long."
    exit 1
fi
log "✔ Environment variables validated (production .env preserved)."

log "=== [2/7] Backing up live SQLite database ==="
mkdir -p "$APP_DIR/backups"
TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
BACKUP_FILE="$APP_DIR/backups/dev_backup_${TIMESTAMP}.db"

if [ -f "$APP_DIR/prisma/dev.db" ]; then
    if command -v sqlite3 >/dev/null 2>&1; then
        sqlite3 "$APP_DIR/prisma/dev.db" "PRAGMA wal_checkpoint(TRUNCATE);" 2>/dev/null || true
        sqlite3 "$APP_DIR/prisma/dev.db" ".backup '$BACKUP_FILE'"
    else
        cp "$APP_DIR/prisma/dev.db" "$BACKUP_FILE"
    fi
    log "✔ Live database safely backed up to: $BACKUP_FILE"
    ls -tp "$APP_DIR/backups"/dev_backup_*.db 2>/dev/null | tail -n +31 | xargs -I {} rm -- {} 2>/dev/null || true
else
    log "ℹ No existing prisma/dev.db found to back up."
fi

log "=== [3/7] Pulling latest changes from git ==="
git config core.fileMode false
git fetch origin main
git reset --hard origin/main

log "=== [4/7] Installing dependencies & generating Prisma client ==="
npm ci --include=dev || npm install --include=dev
npx prisma generate

log "=== [5/7] Applying backward-compatible schema updates & ownership backfill ==="
npx prisma db push --skip-generate
node scripts/backfill-ownership.js

if command -v sqlite3 >/dev/null 2>&1 && [ -f "$APP_DIR/prisma/dev.db" ]; then
    sqlite3 "$APP_DIR/prisma/dev.db" "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA mmap_size = 268435456; PRAGMA cache_size = -64000;" 2>/dev/null || true
    log "✔ Applied SQLite WAL & performance PRAGMAs"
fi

log "=== [6/7] Typechecking, building, and running mandatory verification tests ==="
if [ -d "$APP_DIR/.next" ]; then
    rm -rf "$APP_DIR/.next.backup"
    cp -a "$APP_DIR/.next" "$APP_DIR/.next.backup"
fi

npx tsc --noEmit
npx next build
npm run test:audit
npm run test:backend

rm -rf "$APP_DIR/.next.backup"
log "✔ Build and all mandatory verification tests passed!"

log "=== [7/7] Ensuring permissions & reloading PM2 ==="
chmod -R u+rw "$APP_DIR/prisma"

if command -v pm2 >/dev/null 2>&1; then
    pm2 reload ecosystem.config.cjs --update-env || pm2 start ecosystem.config.cjs
    log "✔ PM2 process reloaded successfully!"
else
    log "⚠ PM2 is not installed globally. Restart the service manually if needed."
fi

log "=============================================================================="
log "✔ Deployment completed successfully! Live data preserved and backup secured."
log "=============================================================================="
