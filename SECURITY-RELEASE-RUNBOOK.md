# Release security runbook

How this repository publishes, which credentials each door uses, and the steps
only an organization owner can take. Workflow comments cite this file by
section (`SECURITY-RELEASE-RUNBOOK.md §5`), so keep the section numbers stable.

Vulnerability reports go to [SECURITY.md](SECURITY.md), not here.

## 1. The publish doors

| What                                                                            | Workflow                               | Credential                                                  |
| ------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------------- |
| `@synap-core/types`, `@synap-core/api-types`, `@synap-core/markdown-core` (npm) | `.github/workflows/publish-types.yml`  | npm Trusted Publishing (OIDC), see §2                       |
| The version-bump commit back to `main`                                          | `publish-types.yml`, last step         | `GITHUB_TOKEN` today; the Release App once it exists (§5.2) |
| Pod images (GHCR) and the signed pod release                                    | `.github/workflows/docker-publish.yml` | `GITHUB_TOKEN` plus keyless cosign (OIDC)                   |
| Reads of the private sibling repos in CI                                        | `.github/actions/monorepo-setup`       | the Reader App (§5.1), else `CROSS_REPO_TOKEN` (§4)         |

The rules every publish workflow must satisfy, in every repo, are checked by
`ci/scripts/check.mjs` and described in [ci/README.md](ci/README.md).

## 2. npm Trusted Publishing

No npm token is stored anywhere. npm mints a short-lived credential for the
publishing job from its GitHub OIDC token (`id-token: write`), and provenance
comes with it. Setup and the per-package npm settings:
[ci/README.md, "Authentication: Trusted Publishing, not tokens"](ci/README.md).

### 2.1 Toolchain of the publishing process

npm Trusted Publishing needs **Node >= 22.14.0 and npm >= 11.5.1 in the process
that runs `npm publish`** (pnpm hands the upload to the `npm` on `PATH`). The
repo pins Node in `.node-version` for install, build and tests; the publish
steps alone switch to an exact Node (22.18.0) and an exact npm (Node 22 ships
npm 10). Both pins are
exact on purpose: a floating `22` or `npm@11` would let a registry release
change what publishes.

### 2.2 A new package: its first version (one time, an npm owner)

Trusted Publishing cannot create a package: "The package you're configuring
must already exist on the npm registry" (docs.npmjs.com/cli/v11/commands/npm-trust,
Prerequisites; the website's Trusted Publisher form lives in the package's own
settings). Until a package exists, `publish-types.yml` skips it with a warning
and publishes the others. `@synap-core/markdown-core` is in that state.

1. **Bootstrap a placeholder, not a release.** From a clean checkout of `main`,
   in the package directory, with Node and npm as in §2.1:
   `npm version 0.0.0-bootstrap.0 --no-git-tag-version && pnpm build && pnpm publish --no-git-checks --access public`,
   then drop the local version change. A version below the repo's (`0.1.0`)
   leaves the real first release to the workflow, so no hand-built artifact is
   ever the version consumers install (`^0.1.0` never resolves a pre-release).
2. **Trust the workflow** in the package's settings (Organization `Synap-core`,
   repository `Synap-core/backend`, workflow `publish-types.yml`, environment
   blank) and tick **npm publish** under "Allowed actions": the workflow
   publishes directly, and only `npm stage publish` is allowed without it.
3. **Release within 2 days.** A new trusted-publisher configuration expires if
   its first publish does not happen within 2 days (docs.npmjs.com/trusted-publishers,
   "Trusted publisher configuration expiry"). The next run of this workflow
   (a `v*` tag, or a manual run on `main`) publishes the repo's version, which
   validates it. Expired: delete it and add it again.
4. Optional, after that release: `npm deprecate @synap-core/markdown-core@0.0.0-bootstrap.0 "placeholder"`.

## 3. Pod images and releases

`docker-publish.yml` pushes images to GHCR with `GITHUB_TOKEN` and signs the
release manifest keylessly with cosign; `install.sh` and the `synap` operator
CLI check that signature. It creates GitHub releases and tags but never pushes a
commit to a branch, so the `main` ruleset (§6) does not affect it.

### 3.1 The security review a stable release needs

A `v*` tag builds nothing unless its exact commit carries a passing
`security/release-review` status. The Synap pod playbook "Review security
before a release" posts it, each Monday and on demand; `pnpm release stable`
tags the newest fast release that passed. Fast releases do not need it.

- Tag refused as not reviewed: run the playbook on that commit, then re-run the
  failed job.
- Hotfix that can not wait: the founder posts the verdict himself, with the
  reason, and it stays on the commit:
  `node scripts/ci/security-review.mjs post <sha> --state passed --report <https link> --note "hotfix: <why>"`
- Scan any of our repos by hand:
  `node scripts/security/scan.mjs --dir <checkout> --base <last stable tag>`

## 4. Cross-repo read token (transition)

CI lays out private sibling repositories beside this checkout for the
cross-repo tripwires. Until the Reader App (§5.1) is live, it reads them with
the `CROSS_REPO_TOKEN` secret: a fine-grained personal access token with
**Contents: read** on the sibling repositories only.

Delete `CROSS_REPO_TOKEN` from a repository only once that repository's
workflows mint a Reader App token and a run shows the mint step succeeding.
As of 2026-10-27 no repository other than this one has had such a run (their
Actions are paused), so every repository keeps `CROSS_REPO_TOKEN` (§5.4).

## 5. The two GitHub Apps (organization owner)

Two Apps, so the credential that can push to `main` is never in reach of a
pull request:

- the **Reader App** (§5.1): Contents: read. CI on every repository uses it for
  cross-repo checkouts. Its key is a repo secret wherever CI needs it.
- the **Release App** (§5.2): Contents: write, installed on `backend` only. The
  type publish uses it to push its version-bump commit, and it is the only
  App allowed to bypass the `main` ruleset (§6). Its key is a secret of the
  `production` environment only: that environment needs a reviewer's approval
  and deploys only from `main` and `v*` tags, so neither a pull request nor
  `ci.yml` can read it.

Workflows read only each App's ID and private key, so the display names are
free. Both are created the same way:

1. GitHub → the `Synap-core` organization → **Settings → Developer settings →
   GitHub Apps → New GitHub App**.
2. **Name** (see below). **Homepage URL**: this repository's URL.
3. **Webhook**: untick **Active**. The App receives no events.
4. **Repository permissions**: **Contents** as given below, **Metadata:
   Read-only** (required), nothing else. No organization or account
   permissions.
5. **Where can this GitHub App be installed?** → **Only on this account**.
6. **Create GitHub App**. Note the **App ID** shown at the top of its page.
7. On the same page → **Private keys → Generate a private key**. A `.pem` file
   downloads. It is a credential: do not commit it or paste it into chat, and
   delete it once the secret is set.

If a key is lost, generate a new one on the App page, set the secret again and
revoke the old key there.

### 5.1 Reader App

Name `Synap CI Reader`, **Contents: Read-only**. Install it (App page →
**Install App** → `Synap-core` → **Only select repositories**) on:

| Repository          | Read by                                     |
| ------------------- | ------------------------------------------- |
| `backend`           | app-bases, synap-cli and relay-app CI       |
| `control-plane-api` | backend, app-bases and relay-app CI         |
| `app-bases`         | backend, control-plane-api and relay-app CI |
| `browser`           | app-bases and relay-app CI                  |
| `relay-app`         | app-bases CI                                |
| `synap-cli`         | relay-app CI                                |

Then set its ID and key as repository-level values in every repository whose
CI reads a sibling: `backend`, `app-bases`, `relay-app`, `synap-cli` and
`control-plane-api` (all five set on 2026-10-27). For this repository:

```bash
gh variable set SYNAP_READER_APP_ID -R Synap-core/backend --body "<Reader App ID>"
gh secret set SYNAP_READER_APP_KEY -R Synap-core/backend < path/to/reader.pem
```

Check: re-run the latest CI run on `main` (Actions → CI → **Re-run all jobs**).
The "Mint control-plane-api read token (GitHub App)" step must succeed. That
step is `continue-on-error`, so a failed mint falls back to `CROSS_REPO_TOKEN`
quietly: read the step, not the job colour.

### 5.2 Release App

Name `Synap Release`, **Contents: Read and write**. Install it on **`backend`
only**. Then set its ID and key **in the `production` environment**, never as
repository-level values:

```bash
gh variable set SYNAP_RELEASE_APP_ID -R Synap-core/backend --env production --body "<Release App ID>"
gh secret set SYNAP_RELEASE_APP_KEY -R Synap-core/backend --env production < path/to/release.pem
```

`publish-types.yml` mints the token as its first step whenever
`SYNAP_RELEASE_APP_ID` is set, so a broken App fails the run before anything
reaches npm. The token is handed only to the final fetch, pull and push of the
bump commit; checkout keeps no credential in `.git/config`.

### 5.3 Make the Release App the only bypass on `main`

From a checkout of this repository, logged in with `gh` as an organization
owner:

```bash
scripts/apply-main-protection.sh <Release App ID>            # prints everything, changes nothing
scripts/apply-main-protection.sh <Release App ID> --apply    # writes the ruleset
```

The dry run prints the ruleset before and after, the bypass actors it
**removes**, and whether the Release App is ready. Read that removal list
before `--apply`. Today it removes **Integration 1236702, the Claude GitHub
App**, which can now push straight to `main`. After the change, Claude's
changes reach `main` only through pull requests. Keeping it is a decision to
take before running, not after: edit the bypass list in the script if so.

`--apply` refuses unless the `production` environment exists with a required
reviewer and a branch policy, holds `SYNAP_RELEASE_APP_ID` equal to the ID
given and holds `SYNAP_RELEASE_APP_KEY`, and the key is **not** also a
repository secret. A failed read (auth, network) stops the script with its
error; it is never taken for "not set".

### 5.4 The other repositories

Once the pull requests below merge, their cross-repo reads mint with
`vars.SYNAP_READER_APP_ID` / `secrets.SYNAP_READER_APP_KEY` (Contents: read,
scoped to the repositories each step checks out), with `CROSS_REPO_TOKEN` as
the fallback:

| Repository          | Workflows                                                                                                       | Pull request         |
| ------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------- |
| `app-bases`         | `ci.yml`, `changeset.yml`, `publish-packages.yml`, `publish-official-templates.yml`, the `sibling-repos` action | app-bases#108        |
| `relay-app`         | `ci.yml`                                                                                                        | relay-app#51         |
| `synap-cli`         | `publish-cli.yml`                                                                                               | synap-cli#24         |
| `control-plane-api` | `ci.yml` (read `app-bases` with `CROSS_REPO_TOKEN` only; now mints first)                                       | control-plane-api#33 |

Until then those workflows read the Release App names, which are not set in
those repositories, so they run on `CROSS_REPO_TOKEN`. No run has proved a
Reader mint in any of them yet (their Actions are paused): keep
`CROSS_REPO_TOKEN` in each (§4).

Still owed: browser (`browser-release.yml`) mints Contents: **write** on
`browser-exec` for its desktop release uploads, under the Release App names.
The Reader App cannot write, so it is not switched. It needs its own write App
installed on `browser-exec` only, with its key in that workflow's protected
environment. Until then it uses `BROWSER_RELEASE_TOKEN`.

**Never set `SYNAP_RELEASE_APP_KEY` in those repositories**: it would put the
key that can push to backend's `main` in reach of their workflows.

## 6. The `main` ruleset

Ruleset **"base branch security"** on the default branch. After §5.3 it holds:

- **Restrict deletions** and **Block force pushes** (unchanged).
- **Require a pull request before merging**, with 0 required approvals: a
  merge needs a PR and green checks, not a second person. Pass
  `--approvals N` to the script to require reviews instead.
- **Require status checks to pass**, each pinned to the GitHub Actions app so
  another integration cannot post a check with the same name:
  - `Release gate` (`ci.yml`)
  - `Full suite` (`ci.yml`)
  - `API e2e` (`ci.yml`)
  - `Reference docs are current` (`ci.yml`; its own workflow `reference-docs.yml` until 2026-10-28)
  - `Dependent repos typecheck` (`ci.yml`; required from 2026-11-09, decision
    b74c6d31: app-bases, browser and relay-app typechecked against the PR's
    shared types, at a `Companion:` ref when the PR body names one)

  These names come from the check runs of a recent `main` commit; the script
  refuses a name that main's latest CI run did not report. All five checks
  run on every pull request to `main` with no `paths:` filter. If a job is
  renamed, update `REQUIRED_CHECKS` in the script and re-run it, or every pull
  request waits on the old name.

- **Bypass list**: organization admins (always) and the Release App (always).
  Nothing else.

`Full suite` and Preflight include `pnpm audit --prod --audit-level=high`, of
what the change ADDS against its base only (`scripts/ci/security-audit.mjs
compare`, founder 2026-12-02): a pull request that adds a high advisory in a
production dependency is red until it is fixed or ignored with a written
reason (`auditConfig` in `pnpm-workspace.yaml`). An advisory published against
main's lockfile reddens no pull request: it is main's, owned by ONE issue
`main red: security advisory <GHSA>` (label `security`) that
`.github/workflows/security-audit.yml` opens every 6 hours, and every release
(nightly, per green commit, tag, Run workflow) is refused while it is open
(`docker-publish.yml`, release-checks, `security-audit.mjs full`).

To undo, edit the ruleset in **Settings → Rules → Rulesets**. The script prints
the ruleset as it was before writing, so the previous state is in the terminal.
