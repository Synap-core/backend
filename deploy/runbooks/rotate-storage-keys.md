# MinIO keys: scoped users, rotation, and what root is for

The pod's object storage (MinIO, bucket `synap-storage`) has three keys. The
door is `deploy/storage-keys.sh`; the command is `synap storage-keys`.

| Key (in `deploy/.env`)                                       | Who holds it                                                      | What it may do                                                                         |
| ------------------------------------------------------------ | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` (root)               | the `minio` container; `synap storage-keys`; restore and reset    | everything: users, policies, every bucket                                              |
| `MINIO_APP_ACCESS_KEY` / `_SECRET_KEY` (`synap-app-…`)       | backend, realtime, workers, canary, migrate (signed URLs name it) | policy `synap-app`: list `synap-storage`; read, write and delete its objects. No admin |
| `MINIO_BACKUP_ACCESS_KEY` / `_SECRET_KEY` (`synap-backup-…`) | the hourly backup export                                          | policy `synap-backup`: list and read `synap-storage`. No write, no admin               |

They are **IAM users, never service accounts**: this MinIO build
(RELEASE.2025-09-07) has CVE-2025-62506, where a service account can raise
itself to its parent's rights. Keep zero service accounts until MinIO is
replaced (task d8375c8d).

## When keys are made

- `synap install` mints both users once the stack is up, moves the app
  services onto them, and checks the backend is healthy.
- `synap update` checks both users before the migrations. A missing or
  broken one is minted, and the migrate runner and the canary start on it.
  After the release is verified, users nobody holds any more are removed.
- Until a pod has its app user, compose falls back to the root key
  (`${MINIO_APP_ACCESS_KEY:-${MINIO_ACCESS_KEY}}`), so nothing breaks.

A key reaches `.env` only after MinIO accepted it and a probe as that user did
what the service needs: write, read, list and delete for the app user; list,
read and mirror for the backup user. The probe also checks that the user is
refused admin calls and bucket creation, and that the backup user cannot
write or delete. Nothing prints a secret, and no secret appears in any command
line: commands reach the minio container on stdin, and root is read inside it.

## Commands

```bash
synap storage-keys status   # which user each role runs on, and the key ids running containers hold
synap storage-keys ensure   # mint what is missing or broken, move the app services, remove unused users
synap storage-keys rotate   # new users for both roles, then the same
```

`rotate` and `ensure` take the update lock. They:

1. mint and probe the new users while the old ones keep working;
2. write both pairs to `.env` in one atomic write (`.env.bak.<ts>` is kept);
3. recreate the running app services (`backend`, `realtime`, `backend-worker`
   when split) and wait for the backend to be healthy;
4. if the backend is **not** healthy, put the previous keys back in `.env`
   and recreate the services again. The previous users were never removed;
5. remove `synap-app-*` / `synap-backup-*` users that neither `.env` nor any
   running container holds. Root and any user you made yourself are never
   touched.

The backup reads `.env` at each run, so it needs no restart. One push that
started before a rotation can fail once (`synap backup status`); the next
hourly push uses the new key.

## When to rotate

- A backend, realtime or worker environment may have leaked (a support
  bundle, a log, a shared screen): `synap storage-keys rotate`.
- Root itself leaked: rotating root is a separate, manual change (the minio
  container, `.env`, the backup snapshots carry it). Rotate the scoped users
  too.

## Checking a pod by hand

```bash
synap storage-keys status
docker compose exec -T minio sh -c 'printf "%s\n%s\n" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" | mc alias set r http://localhost:9000 >/dev/null && mc admin user list r && mc admin user svcacct list r "$MINIO_ROOT_USER"'
```

The second line lists users and service accounts. Expect one `synap-app-…`
and one `synap-backup-…` user, and no service accounts.
