# Synap pod

[![License: FSL-1.1-ALv2](https://img.shields.io/badge/license-FSL--1.1--ALv2-blue.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/Synap-core/backend)](https://github.com/Synap-core/backend/releases/latest)

<!-- FOUNDER: no CI badge on purpose. GitHub's ci.yml badge for main counts a cancelled run as failing, and on 2026-11-26 it read "CI - failing" after a cancelled run, with the runs before it green. Add one only if main's CI badge stays green. -->

<p align="center">
  <img src="docs/assets/flow-demo.svg" width="100%" alt="How work flows through a pod: people and AI agents work in a session's channel, started by hand or by an automation. The session calls capabilities through skills, and capabilities use the credentials vault. Changes go out as proposals, and everything lands on the event chain.">
</p>

A Synap pod is a personal data server with a governed agent runtime on it. It
stores your records in your own PostgreSQL database, lets AI agents work on
them under rules you set, and records every change on an append-only event
chain. This repository is the pod: its API, workers, realtime server, operator
console, and the files and CLI that deploy and operate it. It is
source-available under the Functional Source License (FSL-1.1-ALv2) and
self-hostable: you may use it for anything except offering a competing product,
and each release becomes Apache-2.0 two years after it ships.

- **You own the data.** A pod is a PostgreSQL database you can export with
  `pg_dump`, self-host, or have hosted for you.
- **Your AI asks before it acts on what matters.** It does the safe, undoable
  things for you and asks first for the rest; you approve with one tap. Pick
  how much it may do on its own per AI: Acts, with Undo (the default), Creates only, or
  Checks with you. Deleting for good, connecting an account, sharing, adding a
  member and credentials always ask, whatever the setting.
- **Bring your own agent.** Claude, ChatGPT, Cursor or any MCP client connects
  to the pod with permissions you grant. The pod does not meter or proxy your
  inference.

The Synap app, the one people use day to day, is hosted at
[synap.live](https://synap.live) and is not in this repository. The app
connects to a pod, the server this repository builds. You can run the pod
yourself or let Synap host it for you.

<!-- FOUNDER: if the app's source is public, link its repository here. -->

What Synap is, in detail, with the source of every claim:
[docs/ARCHITECTURE-OVERVIEW.md](docs/ARCHITECTURE-OVERVIEW.md).

## Quickstart: try a pod locally

No domain, no TLS. You need Docker with Compose v2.

```bash
git clone https://github.com/synap-core/backend.git
cd backend
./synap install --domain localhost      # pulls the published images (ghcr.io); add --from-source to build them
./synap setup admin --email you@example.com --magic-link
```

<!-- FOUNDER: time it (clean machine, published images) before stating a duration. -->

The API answers on <http://localhost:4000> and Pod Admin on
<http://localhost:4040>. Details: [Install from a clone](deploy/README.md#install-from-a-clone).

The install needs ghcr.io reachable (it pins third-party images by digest and
pulls the published ones); offline, use `--from-source`. With no terminal on
stdin (a pipe, CI, an agent shell) the install runs as `--non-interactive`:
every prompt takes its default or a flag (`--domain`, `--email`,
`--admin-email`, `--admin-password`, `--intelligence-key`).
Pass `--non-interactive` explicitly to skip the questions in a terminal too.

## Run a pod on a server

On a Linux host with a domain pointing at it:

```bash
curl -fsSL https://github.com/synap-core/backend/releases/download/channel-stable/install.sh \
  | sudo bash -s -- --domain pod.example.com --email you@example.com

cd /opt/synap/deploy
sudo synap setup admin --email you@example.com --magic-link   # sign-in link for the first admin
```

The installer installs Docker if needed, downloads the latest stable release,
checks it, and starts the stack behind Caddy with automatic HTTPS.

- Self-hosting guide: <https://doc.synap.live/docs/run>
- The same guide in this repository, with every operator command:
  [deploy/README.md](deploy/README.md)
- Or let Synap host the pod for you: <https://www.synap.live/hosted>

## Why Synap

Several tools give an AI somewhere to keep data. Each is built for a different
job:

- **Mem0** is a memory layer an AI application uses to store and recall what it
  learns about its users.
- **Supabase** is a Postgres platform for building applications, with auth,
  storage and APIs.
- **Notion AI** adds AI features to the pages and databases of a Notion
  workspace.
- **MCP memory servers** give an agent a store it can read and write over MCP,
  often a knowledge graph or a local file.

<!-- FOUNDER: the four one-line descriptions above are written from general knowledge of those products, not from this repo; check each against the product's own current wording before launch. -->

A Synap pod is built for a different job: several agents and people working on
the same records, which you own, with you deciding what changes.

- **Your own database.** A pod is a PostgreSQL database with standard services
  around it (see [What a pod runs](#what-a-pod-runs)). Export it with
  `pg_dump`, self-host it, or have it hosted.
- **Governed writes.** Your AI asks before it acts on what matters, and you
  approve with one tap. Creates and edits that Undo can reverse apply at once
  under the default setting (Acts, with Undo); Creates only and Checks with you
  are stricter. Deletes, admin changes and scope changes always come to you; no
  rule can auto-approve them.
- **An append-only history.** Changes to the core records land on an
  append-only event chain, whether they were proposed or applied under a rule.
- **Any agent, shared work.** Claude, ChatGPT, Cursor or any MCP client
  connects with the permissions you grant, and works on the same typed records
  and in the same sessions as you. The pod does not meter or proxy your
  inference.

The detail behind each point, with the source file it comes from:
[docs/ARCHITECTURE-OVERVIEW.md](docs/ARCHITECTURE-OVERVIEW.md).

## Connect an agent

From your own machine:

```bash
npm install -g @synap-core/cli
synap init --pod-url https://pod.example.com
synap connect claude-code        # or cursor, codex, …; `synap connect --list`
```

## Build on a pod

`@synap-core/sdk` is a typed tRPC client for the pod's API:

```ts
import { createSynapClient } from "@synap-core/sdk";

const synap = createSynapClient({
  podUrl: "https://pod.example.com",
  sessionToken: process.env.SYNAP_SESSION_TOKEN,
  workspaceId: "ws_...",
});

const entities = await synap.entities.list.query({ limit: 20 });
```

Agents and integrations that hold an API key use the Hub Protocol REST API
(`/api/hub/*`, client: `@synap-core/hub-rest-client`) or the pod's MCP server.
Authentication options and examples: [docs/DEVELOPER.md](docs/DEVELOPER.md).

## What a pod runs

| Service     | What it does                                                                       |
| ----------- | ---------------------------------------------------------------------------------- |
| `backend`   | The API (Hono): tRPC at `/trpc`, Hub Protocol REST at `/api/hub/*`, the MCP server |
| `realtime`  | Socket.IO events and Yjs collaborative documents                                   |
| `pod-admin` | The operator console                                                               |
| `postgres`  | PostgreSQL with TimescaleDB: records, the event chain, pg-boss job queues          |
| `kratos`    | Ory Kratos: sign-in, sessions, account recovery                                    |
| `typesense` | Full-text search (pgvector embeddings are behind `VECTOR_SEARCH_ENABLED`)          |
| `minio`     | File storage                                                                       |
| `redis`     | In-memory key-value store (LRU, 256 MB cap)                                        |
| `caddy`     | TLS and routing at the edge                                                        |

Optional services (monitoring, RSS, tunnels) are Compose profiles; see
[deploy/README.md](deploy/README.md).

## The model, briefly

- **Data model.** Every record is an entity of one **kind** (person, task,
  note, ...). The roles it plays (client, partner, ...) are **facets** on the
  same entity, not copies. **Views** are projections over the same records.
- **Unit of work.** A **project** is long-lived intent; a **track** is a method
  running inside one project; a **session** is a bounded piece of work with a
  scope you accept, and a channel where people and agents work on it. A session
  that works can become a **playbook**; an **automation** runs a playbook on an
  event, a schedule, a webhook or by hand.
- **Governance.** Agent writes go through one policy engine. Each agent follows
  one write mode (`pod-default`, `create-with-undo` or `ask-first`, shown to
  people as Acts, with Undo, Creates only and Checks with you); an agent on a computer
  follows the stricter of the two. Rules you grant can auto-approve some
  changes; deletes, admin changes and scope changes always come to you.

## Repository layout

| Path                             | What it holds                                                                    |
| -------------------------------- | -------------------------------------------------------------------------------- |
| `apps/api/`                      | The pod's HTTP server                                                            |
| `apps/pod-admin/`                | The operator console                                                             |
| `packages/`                      | API routers, database schema and migrations, workers, realtime, shared libraries |
| `skills/`                        | System skills shipped with every pod                                             |
| `deploy/`, `synap`, `install.sh` | The Compose stack, the operator CLI, the installer                               |
| `docs/`                          | Documentation that lives next to the code ([index](docs/README.md))              |

## Contributing

Setup, checks, migration rules and commit conventions:
[CONTRIBUTING.md](CONTRIBUTING.md). Please read the
[Code of Conduct](CODE_OF_CONDUCT.md), and report vulnerabilities privately as
described in [SECURITY.md](SECURITY.md).

## Community

- Discord: <https://discord.gg/xhRdQ7hG5h>
- X: <https://x.com/synapOSI>
- Issues: <https://github.com/Synap-core/backend/issues>

## License

[Functional Source License, Version 1.1, ALv2 Future License](LICENSE)
(FSL-1.1-ALv2), licensed by Architech SAS, for the whole repository except the
client SDK and contract packages.

The client SDK and contract packages are under the MIT License, each with its own
`LICENSE` file: `@synap-core/types`, `@synap-core/api-types`,
`@synap-core/markdown-core`, `@synap-core/hub-protocol` and
`@synap-core/hub-rest-client`. Versions released before 14 December 2026 keep the
license they were released under.

You may use, copy, modify and redistribute Synap for any purpose except a
competing use: making it available to others in a commercial product or service
that substitutes for it or offers substantially similar functionality. Internal
use, self-hosting, non-commercial education and research, and professional
services for someone who uses Synap are permitted. Each release also becomes
available under the Apache License 2.0 on the second anniversary of the date it
was made available.
