# Self-hosting a Synap pod

This directory holds everything a pod runs in production: the Compose stack
(`docker-compose.yml`), the Caddy edge, the environment schema (`env.schema`),
and the scripts the `synap` operator CLI calls. The CLI itself is the
[`synap`](../synap) script at the repository root.

The same guide is published in the Run section of the documentation:
<https://doc.synap.live/docs/run>.

Two tools are both called `synap`. Do not mix them up:

| Tool                                     | Where it runs     | What it does                                              |
| ---------------------------------------- | ----------------- | --------------------------------------------------------- |
| `synap` (the script in this repository)  | On the pod's host | Install, update, back up, restore and operate the pod     |
| `@synap-core/cli` (npm package, `synap`) | On your laptop    | Connect AI agents and tools to a pod (`synap init`, etc.) |

## Requirements

- A Linux host with Docker and Docker Compose v2. `install.sh` installs Docker
  (from get.docker.com) and `curl`, `tar`, `jq`, `openssl` (with `apt-get`) when
  they are missing, so it needs root on a bare host.
- A domain whose DNS points at the host, and an email address for the TLS
  certificate. Caddy obtains and renews the certificate.

## Install

Install the latest stable release on a bare host:

```bash
curl -fsSL https://github.com/synap-core/backend/releases/download/channel-stable/install.sh \
  | sudo bash -s -- --domain pod.example.com --email you@example.com
```

What `install.sh` does (see its header for the full contract):

1. Installs the prerequisites above if they are missing.
2. Fetches the release manifest for `--release` (default `stable`; `fast` is
   the latest green `main` build; a release id such as `v1.1.3` pins one).
3. Downloads that release's deploy bundle, checks its sha256 against the
   manifest, and unpacks it into `--dir` (default `/opt/synap`).
4. Links the operator CLI to `/usr/local/bin/synap`.
5. Runs `synap install --non-interactive --release <id>` with every other flag
   you passed. Images are pulled by digest; nothing is built on the host.

`SYNAP_RELEASE_VERIFY=enforce|warn|off` (default `enforce`) controls the check
of the release manifest's signature (cosign, keyless, Synap CI's identity). With
no cosign on the host, sigstore's pinned image runs it through Docker. `enforce`
refuses a missing or failing signature; `warn` reports it and goes on; `off`
skips the check (a private mirror). The same rule applies to `synap install` and
`synap update`; `synap update --insecure-skip-verify` goes on unverified for one
run. Unattended updates (the Control Plane's orders, the update timer) always
enforce.

Every flag other than `--release` and `--dir` goes to `synap install`. The
common ones:

| Flag                                         | Meaning                                                                    |
| -------------------------------------------- | -------------------------------------------------------------------------- |
| `--domain <domain>`                          | The pod's domain                                                           |
| `--email <email>`                            | Contact for the TLS certificate                                            |
| `--admin-email <e>` + `--admin-password <p>` | Create the first admin during install (otherwise see "First admin" below)  |
| `--with-rsshub`                              | Also start RSSHub and browserless (Compose profile `rsshub`)               |
| `--tunnel cloudflare\|pangolin`              | Expose the pod through a tunnel; pair with `--tunnel-token-file <path>`    |
| `--intelligence-url <url>`                   | An Intelligence Service for the pod to use (with `--intelligence-key <k>`) |
| `--smtp-uri <uri>`                           | SMTP relay for sign-in and recovery emails (see "Email" below)             |

`synap install --help` lists them all.

### Install from a clone

From a checkout of this repository, the same engine installs the pod, from
published images by default. A build takes ~11 GB of disk and a 4 GB Node heap
on the machine that serves your data, so it is never done for you: a build you
type (`--from-source`) is honoured, with one warning; a host declared a dev host
(`--dev-host`, or `SYNAP_ALLOW_SOURCE_BUILD=1` in the environment or in
`deploy/.env`) also builds from source by default and on the unattended
`source` channel.

```bash
git clone https://github.com/synap-core/backend.git
cd backend
./synap install --domain pod.example.com --email you@example.com   # published images
./synap install --from-source --domain localhost                    # build from source, on request
```

With `--domain localhost` the pod answers on `http://localhost:4000` (API) and
`http://localhost:4040` (Pod Admin), with no TLS.

Building from source first syncs the checkout to `origin/<branch>` with
`git reset --hard`. It refuses when the checkout has tracked-file edits or
commits origin does not have, and says what it found. Two environment
variables override that:

| Variable                 | Effect                                                                   |
| ------------------------ | ------------------------------------------------------------------------ |
| `SYNAP_SKIP_GIT_SYNC=1`  | Build the checkout as-is, unsynced. For local work; not for a deploy pod |
| `SYNAP_FORCE_GIT_SYNC=1` | Reset anyway, after printing the work it discards                        |

`synap update --from-source` applies the same guard.

### Dev hosts and pods: where images are built

A pod updates from a published release, pulled by digest. A pod may also build
its own image when a person asks: `synap update --from-source` (also `synap
install --from-source` and `synap rebuild`) prints one warning (memory, disk and
time on this host), then builds; the update is recorded as a source build in
`deploy/state/last-update.json`. What no person typed is refused on a host not
declared a dev host: the unattended `source` channel and the update timer are
refused before anything runs, and the refusal is recorded.

| Host     | Gets its images from                                                                      |
| -------- | ----------------------------------------------------------------------------------------- |
| pod      | `synap update --release <main-<sha7>\|vX.Y.Z\|fast\|stable>`: CI-built, signed, by digest |
| dev host | `synap update --from-source`: tagged `synap-dev/*:<sha>`, never pushed                    |

To get a change onto a pod, land it on `main`. CI publishes every main commit
whose post-merge run is all green as `main-<sha7>` (channel fast), about 30 min
after the merge; the nightly publishes the newest such commit if none did, and
"Run workflow" on `docker-publish.yml` publishes main's head (after the
`production` approval). Then, on the pod: `synap update --release main-<sha7>`.
`synap update --from-source` of a clean checkout whose commit has such a
release applies that release instead of building (pull first,
`SYNAP_SOURCE_PULL_FIRST=0` to always build); without one it says so and
builds, each image bounded by `SYNAP_BUILD_TIMEOUT_SEC` (default 2400) and by
disk: the build is stopped when less than `SYNAP_BUILD_MIN_FREE_MB` (default 3072) stays free where the pod writes, so a build never fills the disk the
database and search live on.

A build is refused, before anything is built or changed, when the host cannot
carry it: under `SYNAP_BUILD_MIN_AVAIL_MB` (default 6144) of available memory,
or memory pressure above `SYNAP_BUILD_MAX_MEM_PRESSURE` percent (default 20,
the `some avg60` of `/proc/pressure/memory`, which an LXC reads from its host).
It names the release path instead. Setting either to `0` switches that check
off. BuildKit has no memory cap, so not starting is the only protection: on
3 Dec 2026 a 34-minute build inside a 16 GB container pushed the running
backend into swap and the pod stopped answering.

Disk hygiene runs by itself: once a day the heal timer does what
`synap clean images` does (release images older than the current and previous
release, this pod's dangling images, the build cache down to 2 GB, pre-update
dumps beyond the newest 2), only while no update holds the lock, and records a
`pod.clean` event. `SYNAP_DISK_HYGIENE_INTERVAL_SEC` (seconds, default 86400;
0 = off). Other stacks' images, volumes, scheduled dumps and files a person put
in `backups/` are never touched. The release
manifest is signed by CI's own identity (keyless cosign), and the pod refuses
an unsigned one, so an image built on the devbox and pushed to GHCR by hand
cannot become a release a pod accepts. Build on the devbox to test a change;
publish through CI to ship it.

### First admin

Unless you passed `--admin-email` and `--admin-password`, the pod starts with
no owner. Create one from the host:

```bash
synap setup admin --status                            # needed | ready
synap setup admin --email you@example.com --magic-link # prints a one-hour sign-in link
```

### Connect an agent

Agents connect from your own machine, not from the server:

```bash
npm install -g @synap-core/cli
synap init --pod-url https://pod.example.com
```

## Operate

On the host, `synap help` lists every command. The ones used most:

```bash
synap health                    # local health check (Docker + services)
synap doctor                    # read-only checks: env drift, release, backups, pgdata
synap ps                        # services and their status
synap logs backend --tail 100   # logs of one service (no service: pick from a list)
synap restart backend           # restart one service (no service: pick from a list)
synap config list               # the one validated writer of deploy/.env
synap config set KEY=VALUE      # then `synap apply` to recreate services with it
synap users list                # pod users (also add-admin, reset-password, delete)
```

### Self-heal

`synap heal` (`synap-heal.timer`, every 2 minutes) restarts a container
Docker marks **unhealthy**, at most 3 times in 30 minutes per service (never
`postgres` or `postgres-backup`), and the backend tells the pod's owner and
admins about each restart, or that it gave up. A healthcheck therefore has to
test that the service can do its job, not only that its port is open:
Typesense's asks `GET /health` for `{"ok":true}` (on 1 Dec 2026 a full disk
left it running with its port open and every search failing for two days).
The backend also reads search readiness itself: `/health` reports `search`
(`not_ready` makes `status` "degraded"), and Pod health raises a critical
**Search** alert after about 6 minutes down. Index writes missed meanwhile
are recorded in the database and reindexed once search is ready again.

The console reports its own usability too: `GET /api/health` on pod admin
answers 503 `degraded: "render-errors"` while it has failed 3 or more server
renders in the last 60 s (`POD_ADMIN_HEALTH_ERROR_THRESHOLD`; it recovers by
itself when the window passes), with `errors.renderLast60s`, `lastDigest` and
`lastAt`, never a message. The container healthcheck reads
`/api/health?probe=liveness` (always 200), so this signal never makes heal
restart the console: a restart does not fix a render bug.

The disk is guarded the same way: a host image build (`--from-source`) stops
itself when less than `SYNAP_BUILD_MIN_FREE_MB` (3072) would stay free, and
when less than `SYNAP_DISK_LOW_MB` (5120) is free the heal tick runs the disk
hygiene below at once (at most every 30 minutes) instead of once a day.

### Host resources and clean-ups

Every `synap heal` tick (`synap-heal.timer`, every 2 minutes) also writes
`deploy/state/resources.json`: memory, swap, pressure stall (PSI), load, the
disks of the deploy dir and of Docker's data root, and, at most once an hour,
Docker's build cache and reclaimable images. It only reads; a value the host
cannot give is `null`, never `0`. The backend reads it for the pod's resource
alerts. Format: [`schemas/host-resources.v1.schema.json`](schemas/host-resources.v1.schema.json).

Pod admin can ask the host for three clean-ups, all regenerable: cap the build
cache at 2 GB, remove this pod's old release images (the current and previous
release stay, so a rollback is still possible), or restart one service
(never `postgres`). The backend writes `deploy/state/clean/request.json`, its
only writable dir besides `state/kit`; `synap-clean.path` runs
`synap clean-request`, which answers in `deploy/state/clean/result.json` and
`state/events.jsonl` (`pod.clean`). Formats:
[`schemas/clean-request.v1.schema.json`](schemas/clean-request.v1.schema.json),
[`schemas/clean-result.v1.schema.json`](schemas/clean-result.v1.schema.json).

### Postgres sizing

Postgres sizes itself once, when its cluster is created: the image
(`timescale/timescaledb-ha`) runs `timescaledb-tune` at initdb with
`TS_TUNE_MEMORY` and `TS_TUNE_MAX_CONNS`, which `docker-compose.yml` feeds from
two `deploy/.env` keys:

| Key                        | Written by                                           | Sets                                                                |
| -------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------- |
| `POSTGRES_TUNE_MEMORY`     | `synap install`: half the host's RAM, 512MB..8192MB  | `shared_buffers` 25% of it, `effective_cache_size` 75%, `work_mem`  |
| `POSTGRES_MAX_CONNECTIONS` | you (default 200, over the pools' worst case of 120) | `max_connections`, and the connection count `work_mem` is sized for |

Measured with the image's `timescaledb-tune` 0.19: a 4 GB host gets
`shared_buffers` 512MB, 8 GB gets 1GB, 16 GB gets 2GB. An empty
`POSTGRES_TUNE_MEMORY` (a pod installed before it existed) lets the image
measure the whole host, as it always did. The Control Plane sends nothing:
`synap install`, which a managed pod's cloud-init runs, computes it on the host.

An update never changes a running pod's Postgres sizing. It does apply the
settings `docker-compose.yml` passes as `-c` on the postgres command
(`max_connections`; `shared_preload_libraries=timescaledb,pg_stat_statements`,
which lets anyone read per-query cost from `pg_stat_statements`, with
`pg_stat_statements.track_planning=on` and `pg_stat_statements.max=20000`
so planning time counts and rare statements are kept): when they
change, the update recreates Postgres, a few seconds of downtime. To re-size an
existing pod (installed before this, or moved to a host of another size):

```bash
synap config set POSTGRES_TUNE_MEMORY=4096MB   # optional: else half the host's RAM
synap tune-postgres --dry-run                  # the settings it would write
synap tune-postgres                            # rewrite postgresql.conf, restart Postgres
```

It keeps the previous `postgresql.conf` beside it and prints the command that
puts it back.

## Update

```bash
synap update                     # SYNAP_UPDATE_CHANNEL from deploy/.env, else stable
synap update --release fast      # the latest green main build
synap update --release v1.1.3    # one specific release
synap update --from-source       # build this checkout, apply it as a release (heavy; warns)
synap update --status            # is an update running, in which phase, can it be stopped
synap update --follow            # watch the running update again
synap update --cancel            # stop it while that changes nothing on the pod
synap update --release fast --replace   # stop a running update, then run this one
synap update --release fast --no-smoke  # skip the console render smoke (below), this run only
```

A person's `synap update` runs on its own and the terminal only watches it
(Ctrl-C stops the watching, never the update). The engine writes
`deploy/state/update-run` with its phase: `resolve`, `build`, `checks`, `pull`,
`smoke` and `backup` change nothing on the pod, so `--cancel` (and `--replace`) stop
the update there and record `stopped by an operator`. From `apply` (migrations,
swap) on, a stop is a rollback, which the engine does by itself on a failure:
`--cancel` refuses, and says so. A word that is not a release id or a channel
(`synap update help`, a typo) is refused before anything starts, and
`synap update --help` never waits for the lock. When another operation holds
the lock, the message names the phase and the commands above.

Every update takes a lock, reads the release manifest, runs preflight checks,
pulls images by digest, smokes the new console, takes a verified backup, runs the migrations
(once a running backup has finished: it waits up to 10 minutes, then goes on with a warning), starts a
canary, swaps services, and verifies. Any failure rolls back to the previous
images and deploy files; it never restores data. The database keeps the schema
the migrations left (migrations are forward-only, see CONTRIBUTING.md), and the
engine prints the `synap restore <pre-update dump>` command for an operator who
chooses to discard what was written since. The outcome is recorded in
`deploy/state/last-update.json` (`dbRestored: false`, `schema`, `backup`).
A scheduled backup that falls due while an update migrates is not taken, and shows
as failed; the next comes one interval later (the update has just taken its own).

**The console render smoke** (phase `smoke`, after the pull, before anything
changes; incident of 10 Dec 2026). When the release brings a new pod admin
image, the engine runs that image once in a throwaway container: `docker run
--rm <pod-admin image> node scripts/ci/pod-admin-smoke.mjs --server
apps/pod-admin/server.js`. The smoke ships inside the image, starts a stub pod
and the console on the container's own loopback, and checks that signed-in
pages render (200, with the pod address), `/` redirects and a signed-out visit
goes to `/login`. It never touches the running console, its port or the data.

| Smoke result                                                                            | What the update does                                                                                                         |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| passed (exit 0)                                                                         | goes on                                                                                                                      |
| a page failed (exit 3)                                                                  | refuses the release: the failed pages are printed, recorded `aborted` ("the new console failed its render smoke: …"), exit 1 |
| did not run (any other exit, or no verdict in `SYNAP_CONSOLE_SMOKE_TIMEOUT_SEC`, 420 s) | refuses the release as unknown, never as a broken console: "console render smoke did not run: …", exit 1                     |

Either way nothing was changed: the previous console never stopped serving, and
the message names it with its health. The whole smoke output is in
`deploy/state/update/console-smoke.log`. An unchanged console image is not
smoked. `synap update … --no-smoke` (or `SYNAP_UPDATE_CONSOLE_SMOKE=0` in the
environment) installs the release without the smoke, with a warning: needed for
a release whose console image predates the smoke (it ships no smoke script, so
the smoke "did not run").

Started from a terminal, the update runs on its own and the terminal only
watches its log (`deploy/state/runs/update-*.log`). Ctrl-C, a closed SSH session
or a terminal that stopped reading (a laptop gone to sleep) stop the watching,
never the update, which frees the update lock when it ends; `synap update
--follow` watches again. An agent, the update unit or a pipe runs it in the
foreground as before, and so does `SYNAP_UPDATE_FOREGROUND=1`.

### Automatic updates (owner setting) and failed updates

Each pod stores its owner's choice in `pod_settings.settings.updates`:
`auto` (default **on**) and `channel` (`stable` = tagged `v*` releases, the
default; `fast` = every green `main` build). A pod admin changes it with
`PUT /api/pod-updates/settings` (`{ "auto": false }`), and reads it with
`GET /api/pod-updates`. The pod is the one source of truth, and two readers
follow it:

- **The host.** The backend writes the setting to
  `state/update-setting/updates.json` (its own writable folder; on every save,
  and every 10 minutes if the file drifted from the database):
  `{"version":1,"auto":…,"channel":…,"explicit":…,"updatedAt":…}`, where
  `explicit` says the owner chose it. Each heal tick turns `synap-update.timer`
  on or off to match, and the nightly run (03:00–05:00) uses its channel,
  when `explicit` is true. A pod whose owner never chose follows the pod's
  default, **auto on**: heal turns the timer on (founder, 2026-12-21: nobody
  has to go on the server), never off; to keep it off, write `"auto": false`
  in `state/update-policy.json` or mask the timer. The operator's own
  `state/update-policy.json` (`auto`, `channel`, `window`, `pinned`) wins over
  the pod setting key by key; nothing in the pod writes it, and
  `synap units install --enable-auto-update` writes `auto: true` into it.
  From the operator's file heal only ever turns the timer **off**
  (`"auto": false`); its `"auto": true` never turns it on (enable it yourself:
  `--enable-auto-update`, or `systemctl enable --now synap-update.timer`).
  `pinned` may be `true` or `"true"`.
  Channel order: operator `channel`, the pod's channel (when chosen),
  `SYNAP_UPDATE_CHANNEL` in `.env`, `stable`.
- **The Control Plane** reads it (`GET /api/provision/status` → `updates`) and,
  when `auto` is off, sends an "update available" email instead of pushing the
  release.

What the host does, and why, shows on the pod: every heal tick writes
`state/auto-update.json` (the timer's state, the effective auto, channel,
window and pinned, and where each came from: `operator`, `pod`, `env` or
`default`), which the backend returns as `updates.host` in
`GET /api/pod-updates` and `GET /api/provision/status` (`read: "absent"`
before the first tick, `"unreadable"` when the file cannot be read).
`synap doctor` says the same on its `units` line.

Every `synap update` writes its outcome to `state/last-update.json`. The
backend reads it through its read-only deploy mount; after a rollback
(`rolled_back`, `rollback_failed`, `failed`) every pod admin gets one in-app
notification per update, and a managed pod's owner also gets one email from
the Control Plane. A bare `synap update` typed by a person keeps
`SYNAP_UPDATE_CHANNEL` in `.env` (else `stable`) as its default.

### Upgrade notes

What changes for an operator when a pod updates past a release. Newest first.

#### The host follows the pod's update setting (2026-12)

- **Heal moves `synap-update.timer`.** Each heal tick (every 2 min) turns the
  timer on or off from the pod's **explicit** update setting (the owner chose
  it in the pod, `state/update-setting/updates.json` with `explicit: true`),
  and turns it **off** when the operator's `state/update-policy.json` says
  `"auto": false`. A pod whose owner never chose follows the pod's default,
  auto on: heal turns its timer on (from 2026-12-21; before, it stayed off as
  installed, so an untouched pod never updated itself). A masked timer is
  never touched.
- **A host set up with `--enable-auto-update` before this release is turned
  off** when the pod's owner explicitly chose auto off: that older install
  enabled the timer but wrote nothing into `update-policy.json`, so the pod's
  choice decides. From this release `--enable-auto-update` also writes
  `"auto": true` there, and the operator's file then wins over the pod's
  setting (heal leaves the timer on, the nightly run goes ahead).
- **The operator's file can no longer turn the timer on.** `"auto": true` in
  `update-policy.json` (as in the example policy in the `synap` script's
  header) does nothing on its own, as before the pod setting: a timer you
  disabled with `systemctl disable synap-update.timer` stays off. Heal turns
  it on only from the pod's explicit setting, and only when the operator's
  file sets no `auto` of its own (an operator `auto` always decides first).
- **`"pinned": "true"` pins again.** The string form was briefly read as not
  pinned by the first release of the pod setting; both `true` and `"true"`
  stop the nightly run.
- **A pod managed by the Control Plane:** the host follows the pod's own
  setting only. The Control Plane's fleet freeze (`pinned`) and its canary do
  **not** reach the host: a CP-managed pod whose owner explicitly chose auto
  on updates itself nightly from its timer even while the Control Plane holds
  the fleet or canaries a release. This is a known gap, pending a founder
  decision.
- **To opt out on a host:** `sudo systemctl mask synap-update.timer` (heal
  never touches a masked timer), or `{"auto": false}` in
  `state/update-policy.json` (heal turns the timer off and the nightly run does
  nothing). `synap doctor`'s `units` line says who decided.

#### Pod Console (2026-10)

- **Outbound catalog fetch.** Every pod now reads the Synap marketplace
  catalog every 10 minutes (and once at boot): from `CONTROL_PLANE_URL` when
  set, else anonymously from `https://api.synap.live` — no cookie, key or
  identity is sent. To opt out, set `SYNAP_CATALOG_SOURCE=off`
  (`synap config set SYNAP_CATALOG_SOURCE=off && synap apply`); the pod then
  stops fetching Synap's catalog, and the console cannot switch it back on. A
  source the owner added (below) has its own switch.
- **Marketplace sources.** An owner can add other catalogs beside Synap's.
  What a source serves and what the pod checks:
  [`docs/marketplace-source.md`](../docs/marketplace-source.md).
- **Synap's catalog signature.** The pod checks Synap's catalog against a
  signed index once its release carries Synap's root keys; until then it says
  "Synap's catalog isn't signed yet" in Marketplace › Catalogs and blocks
  nothing. The check only reports until `SYNAP_CATALOG_ENFORCE_SIGNATURE=1`.
  A private mirror or re-signed catalog sets its own index keys in
  `SYNAP_CATALOG_PUBLIC_KEYS` (logged at boot); an air-gapped pod whose
  mirror can't be refreshed sets `SYNAP_CATALOG_ALLOW_EXPIRED=1`. Details:
  [`docs/marketplace-source.md`](../docs/marketplace-source.md), "Synap's own catalog".
- **Rate limits for signed-in people.** The API now gives each signed-in
  person their own request budget instead of sharing the per-address one. Two
  new variables tune it, read by the API process:
  `RATE_LIMIT_CRUD_SESSION_MAX` (default `3000` per 15-minute window, per
  person) and `RATE_LIMIT_CRUD_IP_CEILING` (default `15000`, five times the
  person budget: every request from one address, whatever budget it spends).
  Leave them unset for the defaults, or set them on the pod
  (`synap config set RATE_LIMIT_CRUD_SESSION_MAX=6000 && synap apply`).
- **Every rate-limit budget is now settable on a pod.** Until now only the two
  variables above reached the API container; the others were read by the code
  but never passed, so setting them did nothing. All `RATE_LIMIT_*` variables
  read by `apps/api/src/middleware/rate-limit-classes.ts` now reach it. The
  one most pods will want is the budget of an agent key,
  `RATE_LIMIT_CRUD_MAX` (default `500` per 15 minutes, per key): several
  agents sharing one key spend it together
  (`synap config set RATE_LIMIT_CRUD_MAX=3000 && synap apply`).
- **Reads have their own budget.** A Hub read (GET on `/api/hub/*`) and an MCP
  call that only reads (a read-only tool, `tools/list`, …) spend a read
  budget, `RATE_LIMIT_CRUD_READ_MAX` (default `3000` per 15 minutes, per key;
  `RATE_LIMIT_CRUD_READ_SESSION_MAX` for a signed-in person). Writes keep
  `RATE_LIMIT_CRUD_MAX`, so an agent stuck writing in a loop still stops at
  `500`.
- **An answer from `synap_ask` spends the AI budget.** It runs a model, so
  `synap_ask` with an answer (and the Hub's `POST /knowledge/answer`, which
  `synap ask` calls) spends `RATE_LIMIT_AI_MAX` (default `60` per 5 minutes,
  per key), not the read budget. `synap_ask` with `detail:"sources"` and the
  retrieval doors (`/knowledge/search`) run no model and are reads. The MCP
  door's own per-key burst cap went from 100 to 300 requests a minute, so the
  budgets above are the ones that apply.
- **Budgets from the pod's own settings.** The owner can set any of these
  budgets on the pod itself, without a redeploy: `GET /api/pod-rate-limits`
  lists every budget with its value and where it comes from (the pod's
  setting, the env, or the default), and `PUT /api/pod-rate-limits` with
  `{"values": {"RATE_LIMIT_CRUD_MAX": 3000}}` sets one (`null` clears it).
  Only a signed-in pod admin can change them; an agent's key cannot. A value
  set there wins over the env, which stays the deployment's default; it takes
  effect on the next request, and every budget's count starts afresh.
- **Migration 0327** (split `source` into `provenance` and `leadSource`) runs
  automatically during `synap update`; nothing to do.
- **Console URL.** The Apps page moved from `/origins` to `/applications`. Old
  links and bookmarks redirect.
- **Sign-in stays on your pod's own name.** The sign-in cookie is scoped to
  the parent your pod and its console share (`pod.<name>.synap.live` and
  `pod-admin.<name>.synap.live` share `<name>.synap.live`), never to a public
  suffix or to `synap.live` itself, where other people's pods live. The pod's
  sign-in service accepts calls from the pod, its console and the Synap apps
  by name (`crm.synap.live`, …), no longer from every `*.synap.live` site, and
  `SYNAP_BASE_DOMAIN` is removed when it names such a zone. A legacy pod at
  `<name>.synap.live` with its console at `<name>-admin.synap.live` shares only
  `synap.live` with its console: its cookie now stays on `<name>.synap.live`,
  so the pod keeps serving its apps and agents but the console cannot keep
  anyone signed in. Signing in again on the console does not help
  (the console checks the session on its own name). The fix is to move the pod
  to `pod.<name>` / `pod-admin.<name>`; `synap update` prints this when it
  applies.

## Email (Kratos courier)

Recovery codes and verification emails are sent by Kratos through
`SMTP_CONNECTION_URI` (+ optional `SMTP_FROM_ADDRESS`, which must be on a
domain your relay has verified). Without them mail goes to a local catch-all
and is never delivered; the "Email me a code" recovery door stays hidden.

- **Self-hosted:** set your own SMTP in `.env`, then recreate `kratos` and
  `backend`.
- **Managed pods (Synap Cloud):** the Control Plane provisions a relay through
  Resend SMTP — a per-pod key that can only send, from the Control Plane's
  domain. **Privacy trade-off:** mail sent through this relay, recovery codes
  included, passes through Resend and is visible to whoever operates the
  Control Plane's Resend account. Setting your own SMTP replaces it, and the
  Control Plane never overrides a courier configured elsewhere.

## Single Operational Path

Synap now uses one controlled execution path for pod lifecycle operations:

- CP-managed pods: Control Plane command -> pod-agent -> canonical callback packet
- Operator-managed pods: `synap` CLI only (no legacy fallback installers)
- Terminal failures emit a structured packet (`phase`, `step`, `correlationId`, `errorSummary`, `logsSnippet`)
- Control Plane auto-creates or reuses a deduped ticket per failure fingerprint

If provisioning/update fails, inspect packet metadata first in pod diagnostics, then follow the linked ticket.

## Data & backups

### Where the data lives (and why it matters)

| Data                             | Where                                                                                                     | Survives `prune --volumes` / `down -v`? |
| -------------------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Postgres cluster (synap, kratos) | volume `<project>_postgres_data` mounted at `/home/postgres/pgdata` (`PGDATA=/home/postgres/pgdata/data`) | No — that is why dumps exist            |
| Scheduled dumps (every 6 h)      | `deploy/backups/postgres/<UTC>-auto/<db>.dump` (host directory; older ones are `-daily`)                  | Yes                                     |
| Pre-update / manual dumps        | `deploy/backups/postgres/<UTC>-pre-update/…`                                                              | Yes                                     |
| "This pod has data" marker       | `deploy/state/postgres-initialized` (host directory)                                                      | Yes                                     |
| Files (MinIO)                    | volume `minio_data`; exported to `deploy/backups/postgres/.minio-mirror` and pushed off-host              | No — the off-host snapshot has them     |
| Search (Typesense)               | volume `typesense_data` — rebuilt from Postgres                                                           | No (not backed up)                      |

**2026-10-02 incident.** The volume used to be mounted at `/var/lib/postgresql/data`,
which `timescaledb-ha` does not use. The volume stayed empty and the whole database
lived in the container layer, so one recreate wiped a pod. Four layers now prevent
that — see the header of `pgdata-safety.sh`:

1. `PGDATA` is pinned and the volume is mounted at its parent.
2. Postgres **refuses to start** (exit 78, `FATAL[synap]` in its logs) if that path is
   not a mount, or if `deploy/state/postgres-initialized` exists but the cluster is
   empty. To start blank on purpose: `SYNAP_ALLOW_PG_REINIT=1 docker compose up -d postgres`.
3. Every update/install door (`synap`, `install.sh`, `eve update synap`)
   runs `pgdata-safety.sh guard` first: a cluster still in a container layer is
   dumped, committed to a `pgdata-rescue/*` image, copied onto the volume and
   verified by row counts before anything is recreated. Updates also take a
   verified `pre-update` dump of every database before migrations.
4. `postgres-backup` runs `pgdata-safety.sh loop`: it dumps every database every 6 hours by default (the backup plan sets another cadence)
   (`PG_BACKUP_INTERVAL_SECONDS`, default 3600), keeps the newest `PG_BACKUP_KEEP`
   (6) plus one per day for `PG_BACKUP_KEEP_DAILY` (7) days, sets a dump of an
   emptied pod aside as `SUSPECT` (nothing pruned, nothing pushed, `.alarm`), pushes
   good ones off-host once a repository is set up, runs a restore drill weekly, and
   turns **unhealthy** on no fresh dump or any of `.alarm` / `.push-failed` /
   `.drill-failed`.

### Commands

```bash
./synap backup [label]                         # every database → backups/postgres/<ts>-<label>/ (local only)
./synap backup init                            # create the off-host repository, print the recovery kit ONCE
./synap backup push                            # dump + encrypted snapshot now (the service does it every 6 h by default)
./synap backup drill [snapshot]                # restore into a throwaway postgres, compare fingerprints
./synap backup retention [--dry-run]           # forget + prune per the ladder below (--dry-run reads only)
./synap backup status                          # repository, last runs, alarms (also GET /status/backup)
./synap restore --from-snapshot <id|latest>    # fresh host: .env + state → databases → files → fingerprint
./synap restore deploy/backups/postgres/<dir>  # restore a local dump set (stops writers, pg_restore --clean)
deploy/pgdata-safety.sh layout                 # ok | legacy | absent
docker compose ps postgres-backup              # healthy = a dump newer than 2× the interval exists
```

### Off-host copies (required — the host is a single failure domain)

On-host dumps protect against Docker accidents, not against losing the disk or
the host. Set the target in `deploy/.env`, then run `./synap backup init`:

```bash
BACKUP_REPOSITORY=rest:https://vault.example:8000/my-pod   # or s3:…, b2:bucket:path, /mnt/path
BACKUP_RESTIC_REST_USERNAME=… BACKUP_RESTIC_REST_PASSWORD=…  # or BACKUP_AWS_* / BACKUP_B2_*
BACKUP_HEARTBEAT_URL=https://hc-ping.com/…                  # optional dead-man ping, on success only
```

Each snapshot holds every database dump, the MinIO objects, `.env` and `state/`,
**encrypted on the pod** with a password generated by `init` and shown once in the
recovery kit — keep it in two places you control; Synap never holds it.

**Retention runs on the pod**, because only the pod holds that password. It is off
until `BACKUP_RETENTION=true` is in `.env`; then the service runs
`backup_retention` at most daily (`BACKUP_RETENTION_INTERVAL_SECONDS`), after a
good scheduled push. Each push is tagged `trigger:scheduled` (the hourly service)
or `trigger:manual` (`synap backup push`); older untagged snapshots count as
scheduled.

- Scheduled snapshots keep a ladder, one per level: the newest plus the latest of
  the previous hour, day, week and month (restic's `--keep-last 1 --keep-hourly 2
--keep-daily 2 --keep-weekly 2 --keep-monthly 2`, at most 5).
- Manual snapshots never take a ladder slot; they keep their own newest
  `BACKUP_RETENTION_MANUAL_KEEP` (3).
- Nothing is removed when the last push failed (`.push-failed`), the last dump is
  SUSPECT (`.alarm`), or the newest scheduled snapshot is not complete; a snapshot
  is only removed when a newer complete one of its kind is kept. A refusal or a
  failed prune writes `.retention-failed` (the service turns unhealthy).
- Give the pod a key WITHOUT delete (B2: no `deleteFiles`). restic then hides what
  it prunes and the bucket lifecycle (e.g. `daysFromHidingToDeleting: 30`)
  deletes it later: a compromised pod can only hide history, recoverable for that
  window. Storage therefore holds the ladder plus that many days of pushes.

### Interrupted uploads (object storage)

Large files (a Library video copy, up to 1 GiB) are streamed to storage as a
multipart upload. When the stream fails the pod aborts the upload; when the pod
itself is killed mid-upload (a deploy, an OOM), the parts already sent stay on
the bucket. **The pod does not install a bucket lifecycle rule.** What reaps them:

- **MinIO (the default here):** MinIO removes stale multipart uploads by itself
  (`api stale_uploads_expiry`, 24 h by default) — nothing to do.
- **AWS S3:** add a lifecycle rule `AbortIncompleteMultipartUpload` (e.g. after
  1 day) to the bucket — parts left without it are billed.
- **Cloudflare R2 / other S3-compatible stores:** check the bucket's lifecycle
  settings for incomplete multipart uploads and set one if none applies.

The local storage provider writes a `*.part-<uuid>` temp file beside the target;
one left by a killed pod is not swept automatically.

## Docker Compose profiles

All optional services are gated behind Compose profiles. Enable with `--profile NAME`:

| Profile             | Services                                  | When to use                                              |
| ------------------- | ----------------------------------------- | -------------------------------------------------------- |
| `monitoring`        | dozzle, prometheus, grafana, alertmanager | Full observability stack (logs UI + metrics + alerts)    |
| `canary`            | backend-canary                            | Pre-production image validation (used by `synap update`) |
| `rsshub`            | rsshub, browserless                       | RSS aggregation                                          |
| `cloudflare-tunnel` | cloudflared                               | Expose pod via Cloudflare Tunnel                         |
| `pangolin-tunnel`   | pangolin-tunnel                           | Expose pod via Pangolin                                  |
| `pod-agent`         | pod-agent                                 | Control Plane-managed operations (`--with-pod-agent`)    |

Example:

```bash
docker compose --profile monitoring --profile rsshub up -d
```

Services with `restart: always` (backend, postgres, etc.) always start by default.

## Security defaults

- Secrets in `deploy/.env` are generated during installation. Keep a copy of
  `.env` somewhere safe: the off-host backup includes it, encrypted.
- Caddy terminates TLS with automatically provisioned and renewed certificates.
- Services talk to each other on an internal Docker network. Only Caddy
  publishes ports on all interfaces (80 and 443); every other published port
  is bound to `127.0.0.1`.

To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## Troubleshooting

```bash
synap health              # what is down
synap diagnose            # full diagnostics
synap errors backend 200  # errors in the last 200 lines of the backend log
synap connectivity        # DNS + /health probe for the pod's domain
docker compose ps         # from the deploy directory
```

- **TLS certificate not issued:** check that the domain's DNS record points at
  the host, wait a minute or two, then read `synap logs caddy`.
- **Database connection errors:** `docker compose ps postgres`, then
  `synap restart backend`. If Postgres refuses to start, read "Data & backups"
  above before doing anything else.

## Support

- Documentation: <https://doc.synap.live>
- Issues: <https://github.com/Synap-core/backend/issues>
- Discord: <https://discord.gg/xhRdQ7hG5h>
