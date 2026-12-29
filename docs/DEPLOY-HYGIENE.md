# Deploy hygiene (pod backend)

Hard rules for CT102 / any host running `synap-backend` compose.  
Learned 2026-07-28: an `rsync --delete` without env excludes **wiped** `/opt/synap-backend/deploy/.env`.

## Never

1. **`rsync --delete` without excluding secrets**
   - Always exclude at least: `deploy/.env`, `.env`, and any other host-local secret files.
   - Prefer `synap update` (or the pod's own nightly update) over full-tree rsync for production pods.
2. **`docker compose down -v`**
   - Destroys named volumes (Postgres, Kratos data). Never on a live pod.
   - Use `docker compose -p synap-backend stop` / recreate a single service if needed.
3. **Bare `docker compose` without project name**
   - Wrong project name orphans volumes and can look like “empty DB” after “fix”.

## Always

1. **`docker compose -p synap-backend`**
   - Canonical project name (matches the `synap` CLI).
   - Example:
     ```bash
     cd /opt/synap-backend/deploy
     docker compose -p synap-backend ps
     docker compose -p synap-backend logs backend --tail 100
     ```
2. **Rsync excludes when you must sync source**
   ```bash
   rsync -az --delete \
     --exclude deploy/.env \
     --exclude .env \
     --exclude .git \
     --exclude node_modules \
     --exclude dist \
     --exclude .turbo \
     ./ root@HOST:/opt/synap-backend/
   ```
   Still prefer not using `--delete` against a live pod tree unless you know every host-only file.
3. **Backup `deploy/.env` after restore or any secret surgery**
   ```bash
   cp /opt/synap-backend/deploy/.env \
     /root/backups/synap-backend-deploy.env.$(date -u +%Y%m%dT%H%M%SZ)
   ```

## Safe recovery notes

- If `deploy/.env` is missing: restore from backup, or reconstruct from **running container env** + known derived fields (`POSTGRES_PASSWORD`, `DOMAIN`) — then **backup immediately**.
- Preferred update path: `synap update --release <id>` (canary-first; no volume wipe).
  That is the manual path, for self-hosters and for a fix on the spot. Pods
  update themselves by default, once a night (03:00-05:00 host time), on the
  channel the host resolves: the operator's `channel` (`stable` or `fast`), else
  the pod's own choice, else `SYNAP_UPDATE_CHANNEL`, else `stable`. Turning it
  off, the owner's setting and the operator's policy file: `deploy/README.md`, "Automatic updates".
- See also: `deploy/DEPLOY-INTEGRITY.md`, `deploy/README.md`.

## Before a stable release: the security review

A stable release (`v*` tag) builds nothing unless its exact commit carries a
passing `security/release-review` status; fast releases do not need it.

- **What it checks.** The review runs `scripts/security/scan.mjs` (dependency
  audit for high and critical advisories, workflow lint, code rules of our own,
  secrets in the commits) and then looks at what changed since the last stable
  tag to decide which findings are reachable. A scanner that did not run is a
  failure, never an empty result.
- **What the verdict is.** One status on one commit: a later commit needs a new
  review, the newest status wins (a failed re-review takes back a pass), and
  `pnpm release stable` tags the newest fast release that passed.
- **Hotfix.** A release that cannot wait is a person's call: they post the
  verdict themselves with the reason in the note, and it stays on the commit.

How to run it, and the commands: `SECURITY-RELEASE-RUNBOOK.md` section 3.1.
