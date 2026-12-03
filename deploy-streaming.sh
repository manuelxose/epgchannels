#!/bin/bash
# Deploys the streaming platform on the GuíaTV host (D-027). Run as root:
#   sudo /var/www/streaming/deploy-streaming.sh [branch]        (default: main)
#
# Releases live in /var/www/streaming/releases/<sha>; `current` is a symlink.
# Order: build (nothing live changes) → backup → publish → migrate + converge →
# restart → health + smoke. Any failure after publishing repoints `current` at the
# previous release and restarts it. Exit 75: another deploy holds the lock.
#
# First install (once): see docs/RUNBOOK.md §1 (user, mongod, /etc/streaming/api.env).
set -euo pipefail
IFS=$'\n\t'

APP_DIR="${APP_DIR:-/var/www/streaming}"
BRANCH="${1:-main}"
REPO_DIR="${APP_DIR}/repo"
RELEASES_DIR="${APP_DIR}/releases"
CURRENT="${APP_DIR}/current"
ENV_FILE="${ENV_FILE:-/etc/streaming/api.env}"
API="http://127.0.0.1:4020/api/v1"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
EL33_SLUG="${EL33_SLUG:-canal-33}"
SERVICES=(streaming-api streaming-worker)

[ "${EUID:-$(id -u)}" -eq 0 ] || { echo "Run as root"; exit 1; }
[ -f "${ENV_FILE}" ] || { echo "Missing ${ENV_FILE} (see infra/env/api.env.example)"; exit 1; }

exec 9>"${DEPLOY_LOCK_FILE:-/var/lock/streaming-deploy.lock}"
flock -n 9 || { echo "Another deploy is running; aborting without changes"; exit 75; }

# Runs a command as the service user with exactly the environment the units get.
as_app() {
  systemd-run --quiet --wait --pipe --collect --uid=streaming --gid=streaming \
    -p EnvironmentFile="${ENV_FILE}" -p WorkingDirectory="${PWD}" "$@"
}
# The host runs GuíaTV on its own Node; this platform needs 24 (docs/RUNBOOK.md §9).
export PATH="${NODE_HOME:-/opt/node24}/bin:${PATH}"
NODE="$(command -v node)"
"${NODE}" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" || { echo "Node >= 24 required at ${NODE_HOME:-/opt/node24}"; exit 1; }

wait_http() {
  local url="$1" i code
  for i in {1..30}; do
    code=$(curl --max-time 5 -s -o /dev/null -w "%{http_code}" "$url" || true)
    [[ "$code" =~ ^2 ]] && return 0
    sleep 2
  done
  return 1
}

expect_status() {
  local expected="$1" url="$2" code
  code=$(curl --max-time 10 -s -o /dev/null -w "%{http_code}" "$url" || true)
  [ "$code" = "$expected" ] || { echo "SMOKE FAIL: ${url} → ${code}, expected ${expected}"; return 1; }
  echo "smoke ok: ${url} → ${code}"
}

smoke() {
  wait_http "${API}/health" || { echo "SMOKE FAIL: API health"; return 1; }
  # Server-to-server and operator surfaces must refuse anonymous callers.
  expect_status 401 "${API}/integration/guiatv/channels"
  expect_status 401 "http://127.0.0.1:4020/metrics"
  # El 33 is the owner's regression (D-026).
  local status
  status=$(curl --max-time 10 -s "${API}/channels/${EL33_SLUG}/playback" | node -e \
    'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).data.playback.status)}catch{console.log("unparseable")}})')
  [ "${status}" = "available" ] || { echo "SMOKE FAIL: El 33 playback is '${status}'"; return 1; }
  echo "smoke ok: El 33 available"
}

PREVIOUS_RELEASE="$(readlink -f "${CURRENT}" 2>/dev/null || true)"
PUBLISH_STARTED=0
rollback_on_failure() {
  local status=$?
  trap - EXIT
  if [ "${status}" -ne 0 ] && [ "${PUBLISH_STARTED}" = "1" ] && [ -n "${PREVIOUS_RELEASE}" ] && [ -d "${PREVIOUS_RELEASE}" ]; then
    echo "Deploy failed (exit ${status}); rolling back to ${PREVIOUS_RELEASE}"
    ln -sfn "${PREVIOUS_RELEASE}" "${CURRENT}.rollback" && mv -Tf "${CURRENT}.rollback" "${CURRENT}"
    systemctl restart "${SERVICES[@]}" || true
    wait_http "${API}/health" || echo "Rollback: API did not recover"
  fi
  exit "${status}"
}
trap rollback_on_failure EXIT

# ── 1. Source ────────────────────────────────────────────────────────────────
git -C "${REPO_DIR}" fetch --quiet origin "${BRANCH}"
SHA="$(git -C "${REPO_DIR}" rev-parse "origin/${BRANCH}")"
RELEASE="${RELEASES_DIR}/${SHA}"
if [ "${RELEASE}" = "${PREVIOUS_RELEASE}" ]; then echo "Already live: ${SHA}"; trap - EXIT; exit 0; fi
echo "Deploying ${BRANCH} @ ${SHA}"
rm -rf "${RELEASE}.tmp" && mkdir -p "${RELEASE}.tmp"
git -C "${REPO_DIR}" archive "${SHA}" | tar -x -C "${RELEASE}.tmp"

# ── 2. Build (nothing live changes yet) ──────────────────────────────────────
(
  cd "${RELEASE}.tmp"
  npm ci --no-audit --no-fund
  npm run build
  npm --prefix frontend ci --no-audit --no-fund
  npm --prefix frontend run build
  printf '{"gitSha":"%s","branch":"%s","builtAt":"%s"}\n' "${SHA}" "${BRANCH}" "$(date -u +%FT%TZ)" > release.json
)
test -f "${RELEASE}.tmp/backend/dist/server/main.js"
test -f "${RELEASE}.tmp/backend/dist/server/worker.js"
test -f "${RELEASE}.tmp/frontend/dist/tdt-player-rebuild/browser/index.html"
# The guide cache outlives releases.
mkdir -p /var/lib/streaming/epg-cache "${RELEASE}.tmp/data"
ln -sfn /var/lib/streaming/epg-cache "${RELEASE}.tmp/data/epg-cache"
# Code only (secrets live in /etc/streaming): readable by the services and nginx, writable by root.
chown -R root:root "${RELEASE}.tmp" && chmod -R a+rX,go-w "${RELEASE}.tmp"
rm -rf "${RELEASE}" && mv "${RELEASE}.tmp" "${RELEASE}"

# ── 3. System files (units, mongod config, nginx snippet) ────────────────────
install -m 0644 "${RELEASE}"/infra/systemd/*.service "${RELEASE}"/infra/systemd/*.timer /etc/systemd/system/
install -m 0644 "${RELEASE}/infra/mongod/streaming-mongod.conf" /etc/streaming/mongod.conf
install -m 0644 "${RELEASE}/infra/mongod/rs-init.js" /etc/streaming/rs-init.js
install -m 0644 "${RELEASE}/infra/nginx/streaming_proxy.conf" /etc/nginx/snippets/streaming_proxy.conf
mkdir -p /var/log/streaming && chown streaming:streaming /var/log/streaming
systemctl daemon-reload
systemctl enable --now streaming-mongod.service >/dev/null
systemctl enable streaming-api.service streaming-worker.service >/dev/null
systemctl enable --now streaming-epg-refresh.timer streaming-backup.timer >/dev/null
if [ -n "${ADMIN_HOST:-}" ]; then
  sed "s/tv-admin\.example\.org/${ADMIN_HOST}/g" "${RELEASE}/infra/nginx/streaming-admin.conf" > /etc/nginx/sites-available/streaming-admin.conf
  ln -sfn /etc/nginx/sites-available/streaming-admin.conf /etc/nginx/sites-enabled/streaming-admin.conf
  nginx -t && systemctl reload nginx
fi

# ── 4. Backup before touching data ───────────────────────────────────────────
# From its own home: as_app keeps the caller's directory, which may be root-only.
( cd /var/lib/streaming && as_app "${RELEASE}/infra/scripts/streaming-backup.sh" )

# ── 5. Publish, migrate, converge, restart ───────────────────────────────────
PUBLISH_STARTED=1
ln -sfn "${RELEASE}" "${CURRENT}.next" && mv -Tf "${CURRENT}.next" "${CURRENT}"
( cd "${CURRENT}" && as_app "${NODE}" scripts/converge-catalogue.mjs )
systemctl restart "${SERVICES[@]}"

# ── 6. Verify ────────────────────────────────────────────────────────────────
smoke
systemctl is-active --quiet streaming-worker || { echo "streaming-worker is not running"; exit 1; }

# ── 7. Prune old releases (never the live or the previous one) ───────────────
ls -1dt "${RELEASES_DIR}"/*/ 2>/dev/null | tail -n "+$((KEEP_RELEASES + 1))" | while read -r old; do
  old="${old%/}"
  [ "${old}" = "${RELEASE}" ] || [ "${old}" = "${PREVIOUS_RELEASE}" ] || rm -rf "${old}"
done
echo "Deployed ${SHA}"
