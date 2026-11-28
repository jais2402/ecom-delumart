#!/usr/bin/env bash
# Runs every browser test, one after another, against a running dev server, then prints a summary.
#
#   pnpm e2e                                   (BASE_URL defaults to http://localhost:3000)
#   BASE_URL=http://localhost:3100 pnpm e2e
#
# Prerequisites
#   1. A fresh dev database:            pnpm dev:setup
#   2. The dev server running, with the rate limits relaxed (the specs sign in many accounts):
#                                        RATE_LIMIT_MULTIPLIER=50 pnpm dev
#      (AUTH_PROVIDER=dev, and DATABASE_URL_JOBS / JOBS_SIGNING_KEY in apps/web/.env.local so listings publish.)
#   3. The `playwright` package and a Chromium for it installed for node (the specs `require("playwright")`).
#
# Order and the Super Admin
#   Only one account can be the Super Admin at a time (`pnpm dev:setup` with SUPER_ADMIN_EMAIL moves the
#   role). Specs that need one make their own and take the role, so analytics.spec.mjs, which wants a live
#   Super Admin (ADMIN_EMAIL), runs after the others: merchant.spec.mjs is given E2E_ADMIN_EMAIL so that
#   account exists, the role is handed back to it with `SUPER_ADMIN_EMAIL=... pnpm dev:setup`, then analytics
#   runs with ADMIN_EMAIL. The accessibility audit (tests/a11y/audit.js) runs last.
#
# Environment: BASE_URL, E2E_ADMIN_EMAIL (default merge-admin@example.com), DEV_DB_NAME (as the server uses),
# SHOT_DIR (screenshots, default a temp directory; one folder per spec), SKIP_ADMIN=1 (audit only).
# Exit code: 0 when every spec passed, 1 otherwise.
set -u

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO" || exit 1

export BASE_URL="${BASE_URL:-http://localhost:3000}"
BASE_URL="${BASE_URL%/}"
ADMIN_EMAIL="${E2E_ADMIN_EMAIL:-merge-admin@example.com}"
SHOT_ROOT="${SHOT_DIR:-${TMPDIR:-/tmp}/delulu-e2e-$(date +%s)}"
LOG_DIR="$SHOT_ROOT/logs"
mkdir -p "$LOG_DIR"

if ! curl -fsS -o /dev/null --max-time 10 "$BASE_URL/api/v1/auth/csrf"; then
  echo "No dev server answering at $BASE_URL (start it: RATE_LIMIT_MULTIPLIER=50 pnpm dev)." >&2
  exit 1
fi

names=()
results=()
steps=()
durations=()

# run_one <name> <command...>: output goes to the console and to a log; the last "N of M steps passed" /
# "N/M steps passed" / "Total issues: N" line becomes the steps column.
run_one() {
  local name="$1"
  shift
  local log="$LOG_DIR/$name.log"
  local started=$SECONDS
  echo
  echo "=== $name"
  SHOT_DIR="$SHOT_ROOT/$name" "$@" 2>&1 | tee "$log"
  local code=${PIPESTATUS[0]}
  local summary
  summary="$(grep -E '[0-9]+ ?(of|/) ?[0-9]+ steps passed|Total issues: [0-9]+' "$log" | tail -n 1 | sed -E 's/^ +//')"
  names+=("$name")
  durations+=("$((SECONDS - started))s")
  steps+=("${summary:--}")
  if [ "$code" -eq 0 ]; then results+=("PASS"); else results+=("FAIL"); fi
}

# 1. every spec except analytics, alphabetical; merchant gets the named admin account
for spec in tests/e2e/*.spec.mjs; do
  name="$(basename "$spec" .spec.mjs)"
  [ "$name" = "analytics" ] && continue
  if [ "$name" = "merchant" ]; then
    E2E_ADMIN_EMAIL="$ADMIN_EMAIL" run_one "$name" node "$spec"
  else
    # the other specs make their own admin accounts
    run_one "$name" env -u E2E_ADMIN_EMAIL node "$spec"
  fi
done

# 2. analytics: hand the Super Admin role back to the account merchant made, then run with ADMIN_EMAIL
if [ -f tests/e2e/analytics.spec.mjs ]; then
  if SUPER_ADMIN_EMAIL="$ADMIN_EMAIL" pnpm dev:setup >"$LOG_DIR/analytics-admin-setup.log" 2>&1; then
    run_one analytics env ADMIN_EMAIL="$ADMIN_EMAIL" node tests/e2e/analytics.spec.mjs
  else
    echo
    echo "=== analytics: could not make $ADMIN_EMAIL the Super Admin (see $LOG_DIR/analytics-admin-setup.log);"
    echo "    running with the mocked screens only"
    run_one analytics node tests/e2e/analytics.spec.mjs
  fi
fi

# 3. accessibility audit
if [ -f tests/a11y/audit.js ]; then
  run_one a11y-audit node tests/a11y/audit.js
fi

echo
echo "=== Summary ($BASE_URL)"
printf '%-22s %-6s %-8s %s\n' "SPEC" "RESULT" "TIME" "STEPS"
printf '%-22s %-6s %-8s %s\n' "----" "------" "----" "-----"
failed=0
for i in "${!names[@]}"; do
  printf '%-22s %-6s %-8s %s\n' "${names[$i]}" "${results[$i]}" "${durations[$i]}" "${steps[$i]}"
  if [ "${results[$i]}" = "FAIL" ]; then failed=$((failed + 1)); fi
done
echo
echo "$((${#names[@]} - failed)) of ${#names[@]} passed. Logs and screenshots: $SHOT_ROOT"
[ "$failed" -eq 0 ]
