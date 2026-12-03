# TDT Platform — running the platform

This document lets a third party reproduce the deployment from an empty machine.

## 1. Requirements

| Tool | Version | Why |
| --- | --- | --- |
| Node.js | 24 or newer | Backend and build tooling (the repo pins `engines.node >= 24`) |
| npm | 11 or newer | Workspaces |
| Docker | any recent | Local MongoDB replica set and Redis |

No third-party data feed is required to run the platform. The catalogue import
reads a file you supply; the guide import reads a file you supply.

## 2. Development mode

```bash
npm run dev             # backend (:4010) + frontend (:4200), one command
npm run dev:backend     # backend only, restarts on source changes
npm run dev:frontend    # frontend only (Angular dev server)
npm run stop:dev        # stops whatever `npm run dev` left behind
```

`npm run dev` starts both servers with prefixed output (`[api]` / `[web]`), waits
until each one answers, and stops both on Ctrl+C. The Angular dev server proxies
`/api/v1` to the backend (`frontend/proxy.conf.json`), so the browser sees a
single origin — the same topology as production.

**Ports are taken.** If 4010 or 4200 is in use, the command says so and suggests
`npm run stop:dev`: on Windows the children of a killed shell survive and keep
their ports. `npm run dev` records the PIDs it started in `.dev-pids.json`
(ignored by Git) so they can always be found again. Other ports:

```bash
PORT=4020 WEB_PORT=4201 npm run dev                # bash
$env:PORT=4020; $env:WEB_PORT=4201; npm run dev    # PowerShell
```

`dev:backend` and `dev` use the same backend launcher, `backend/dev.mjs`, and
load the same server entry as production. Node's `ExperimentalWarning: Transform
Types` is expected in development. If Redis is configured but unavailable at
startup, the API logs a warning and serves requests backed by MongoDB.

## 3. First start

```bash
git clone <repository> streaming && cd streaming

# 1. Infrastructure: MongoDB (replica set) on 127.0.0.1:27117, Redis on 27118
docker compose -f infra/docker-compose.yml up -d

# 2. Dependencies and build
npm install
npm run build --workspace @tdt/contracts
npm run build --workspace @tdt/api-client
npm run build --workspace @tdt/backend

# 3. Configuration
cp backend/.env.example backend/.env
# edit backend/.env if your ports differ

# 4. Schema (idempotent) and the editorial guide source
node backend/dist/migrations/run.js

# 5. Optionally: a catalogue and a guide
node backend/dist/scripts/import-catalogue.js --file /path/to/tv.json \
     --report audits/catalogue-import-report.json
node backend/dist/scripts/import-guide.js --file /path/to/TV.epg.json \
     --source-name "Guía de referencia" --kind json-tdtchannels \
     --licence Apache-2.0

# 6. Serve
node backend/dist/server/main.js        # http://127.0.0.1:4010/api/v1/health
```

The replica set advertises `127.0.0.1:27117`, so a host client connects through
the published port. Do not change that address to the container name: outside the
compose network the name does not resolve.

## 4. First administrator

The administrative API is never reachable with a key shipped to a browser. The
first account is created once, from a token that exists only in the environment:

```bash
export ADMIN_BOOTSTRAP_TOKEN=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
export ADMIN_BOOTSTRAP_EMAIL=editor@example.invalid
node backend/dist/server/main.js &

curl -s -X POST http://127.0.0.1:4010/api/v1/auth/bootstrap \
  -H 'content-type: application/json' \
  -d "{\"email\":\"$ADMIN_BOOTSTRAP_EMAIL\",\"password\":\"<12+ chars>\",\"bootstrapToken\":\"$ADMIN_BOOTSTRAP_TOKEN\",\"roles\":[\"admin\"]}"

# then unset both variables: the endpoint refuses a second bootstrap
```

```bash
TOKEN=$(curl -s -X POST http://127.0.0.1:4010/api/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"editor@example.invalid","password":"<same password>"}' | jq -r .data.token)
```

## 5. Frontend

```bash
cd frontend
npm install
npx ng build --configuration production
node scripts/serve-dist.mjs         # serves dist/ and proxies /api to :4010
```

The build requests `/api/v1` on its own origin. Set `TDT_API_BASE_URL` at build
time to point a build at an absolute API instead.

## 6. Verification commands

| Command | What it proves |
| --- | --- |
| `npm run typecheck` | Every package compiles under TypeScript strict |
| `npm test --workspace @tdt/backend` | 49 unit + 73 integration + 15 independence tests |
| `npm test --workspace @tdt/api-client` | 14 SDK tests |
| `cd frontend && npx ng test --watch=false` | 318 client unit tests |
| `cd frontend && npx playwright test` | 75 end-to-end tests, including the real-backend suite |
| `node backend/dist/scripts/bootstrap-audit.js --snapshot … --guide …` | The platform boots from an empty database |
| `node backend/scripts/load-test.mjs` | Latency and error budgets |
| `node backend/dist/scripts/export-openapi.js` | The OpenAPI 3.1 document |
| `node scripts/audit-tdt-api-01.mjs` | The independent acceptance audit |

`npm run audit:bootstrap`, `npm run openapi:export` and `npm run test:load` are
the short forms once the backend is built.

## 7. Configuration reference

All values are read from the nearest `.env` (`backend/.env`, then the repository
root) or the process environment; the process environment wins. In production
there is no `.env`: systemd loads `/etc/streaming/api.env` (§9).

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4010` | HTTP port |
| `HOST` | `127.0.0.1` | Bind address |
| `MONGODB_URI` | `mongodb://127.0.0.1:27117/?replicaSet=rs0` | Database |
| `MONGODB_DB` | `tdt_platform` | Database name |
| `REDIS_URL` | unset | Optional cache; unset means the cache is disabled, never broken |
| `CORS_ORIGINS` | local dev origins | Browser origins allowed to call the API |
| `RATE_LIMIT_WINDOW_SECONDS` / `RATE_LIMIT_MAX_REQUESTS` | `60` / `300` | Per-client budget |
| `CACHE_TTL_SECONDS` | `60` | `Cache-Control` max-age and the response cache window |
| `ADMIN_BOOTSTRAP_TOKEN` | unset | One-shot first-administrator token |
| `JOBS_ENABLED` | `false` | Scheduled guide refresh and source verification |
| `EGRESS_GUARD_ENABLED` / `BLOCKED_EGRESS_HOSTS` | `false` / empty | Blocks outbound hosts (used by the independence test) |
| `YOUTUBE_API_KEY` | unset | Optional: resolves a `/channel/<id>/live` page to its current video |
| `SERVICE_API_KEY_SHA256` | empty | Comma-separated SHA-256 of server-to-server keys; required on `/integration/guiatv/*`. Empty = open (refused in production) |
| `SERVICE_RATE_LIMIT_MAX_REQUESTS` | `6000` | Per-window budget of one valid service key (its own bucket, not the caller IP) |
| `METRICS_TOKEN` | unset | Bearer for `/metrics` (min 24 chars). Required in production |
| `TRUST_PROXY` | `loopback` | Express `trust proxy`: `loopback`, a hop count, or a CIDR list |
| `CATALOGUE_OWNER` | unset | Who took D-024/D-026; read by `npm run catalogue:converge` |

## 8. Operations

- **Health**: `GET /api/v1/health` reports the database, the cache and the real
  record counts; it answers `503` when the database is unreachable.
- **Metrics**: `GET /metrics` (Prometheus text) with `Authorization: Bearer $METRICS_TOKEN`
  when the token is set. Labels are route patterns, never raw paths.
- **Logs**: one JSON object per line; `x-request-id` correlates a log line with
  the error body a client received.
- **Migrations**: `node dist/migrations/run.js` applies pending steps and reports
  the ledger; it is safe to run on every deploy.
- **Backups**: any MongoDB snapshot covers the whole platform. There is no
  derived state that a restore would have to rebuild. Production: §9.5.
- **Catalogue convergence**: `CATALOGUE_OWNER=… npm run catalogue:converge`
  (migrate → open iptv-org → open TDTChannels → unify duplicates). Idempotent;
  `catalogue:unify -- --dry-run` previews the safe merges alone.

## 9. Production: on the GuíaTV host (D-027)

One VPS (Linux) runs GuíaTV and this platform side by side. Port 4010 is
taken on that host, so production listens on **4020**; GuíaTV runs on the
system Node 22 and this platform on its own Node 24 in `/opt/node24`.
GuíaTV calls the API on `127.0.0.1:4020` with its service key; only the admin
console is published (`tv-admin.<domain>`). Viewers' video goes from the
emitter's CDN straight to the browser.

| Unit | What | Notes |
| --- | --- | --- |
| `streaming-mongod` | MongoDB `rs0`, `127.0.0.1:27117`, `/var/lib/streaming-mongo` | Separate from GuíaTV's standalone `mongod` (27017); initiates the replica set itself |
| `streaming-api` | API, `127.0.0.1:4020` | `JOBS_ENABLED=false`, `MemoryMax=1G` |
| `streaming-worker` | Scheduled jobs, no port | The only process that runs jobs |
| `streaming-epg-refresh.timer` | `scripts/refresh-epg.mjs` at 01/07/13/19:15 | Cache in `/var/lib/streaming/epg-cache` |
| `streaming-backup.timer` | `mongodump` daily 04:20, 14 days | `/var/backups/streaming`, optional off-host copy |

All run as the unprivileged `streaming` user with `/etc/streaming/api.env`.
Failures land in `/var/log/streaming/health-alerts.log` and the journal
(`journalctl -u streaming-api`).

### 9.1 First install (once, as root)

```bash
apt-get install -y mongodb-org mongodb-database-tools   # same major as GuíaTV's mongod is fine
# Node 24 next to the system Node (GuíaTV keeps its own):
v=$(curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | grep -o 'node-v[0-9.]*-linux-x64.tar.xz' | head -1)
curl -fsSLO "https://nodejs.org/dist/latest-v24.x/$v" && curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | grep " $v\$" | sha256sum -c -
mkdir -p /opt/node24 && tar -xJf "$v" -C /opt/node24 --strip-components=1 && rm "$v"
useradd --system --home /var/lib/streaming --shell /usr/sbin/nologin streaming
install -d -o streaming -g streaming /var/lib/streaming-mongo /var/lib/streaming /var/log/streaming /var/backups/streaming
install -d -m 0750 -g streaming /etc/streaming
install -m 0640 -g streaming infra/env/api.env.example /etc/streaming/api.env   # then fill it in
install -d /var/www/streaming/releases
git clone <repo-url> /var/www/streaming/repo
install -m 0755 /var/www/streaming/repo/deploy-streaming.sh /var/www/streaming/deploy-streaming.sh
```

Secrets, generated on the host:

```bash
key=$(openssl rand -hex 32)               # give $key to GuíaTV (TDT_API_KEY in /etc/guiatv/api.env)
printf %s "$key" | sha256sum              # → SERVICE_API_KEY_SHA256
openssl rand -hex 24                      # → METRICS_TOKEN
```

### 9.2 Seed the curated database (once)

From the machine that holds the curated catalogue:

```bash
mongodump --uri "mongodb://127.0.0.1:27117/?replicaSet=rs0" --db tdt_platform --gzip --archive=tdt_platform.archive.gz
scp tdt_platform.archive.gz <host>:/var/backups/streaming/
# on the host, with streaming-mongod running and api/worker stopped:
mongorestore --uri "mongodb://127.0.0.1:27117/?replicaSet=rs0" --gzip --archive=/var/backups/streaming/tdt_platform.archive.gz --drop
```

After that, every deploy runs `catalogue:converge`: no environment depends on a
manual step.

### 9.3 Deploy

```bash
sudo ADMIN_HOST=tv-admin.<domain> /var/www/streaming/deploy-streaming.sh main
```

or the manual **Deploy to the GuíaTV host** workflow. The script builds in a
new release directory (nothing live changes), backs up, publishes, runs
`catalogue:converge`, restarts, and smoke-tests: health 200, `/integration/*`
and `/metrics` 401 without credentials, El 33 `available`. Any failure after
publishing rolls back to the previous release. Exit 75 means another deploy
holds the lock.

### 9.4 Admin console

`infra/nginx/streaming-admin.conf` (installed by the deploy when `ADMIN_HOST`
is set). Keep the DNS record unproxied and list operator addresses in
`/etc/nginx/snippets/streaming-admin-allow.conf` (`allow <ip>;`). TLS:
`certbot certonly --webroot -w /var/www/letsencrypt -d tv-admin.<domain>`.

### 9.5 Backup and restore

```bash
systemctl start streaming-backup.service             # on demand
systemctl stop streaming-api streaming-worker
mongorestore --uri "$MONGODB_URI" --gzip --archive=/var/backups/streaming/<file> --drop --nsInclude "tdt_platform.*"
systemctl start streaming-api streaming-worker
```

Each backup is read back (`mongorestore --dryRun`) before it is kept. Set
`BACKUP_OFFSITE_CMD` in `/etc/streaming/backup.env` to copy it off the host.

### 9.6 Rotating GuíaTV's key

1. Append the new hash to `SERVICE_API_KEY_SHA256` (comma-separated); `systemctl restart streaming-api`.
2. Deploy GuíaTV with the new `TDT_API_KEY`.
3. Remove the old hash; restart again.
