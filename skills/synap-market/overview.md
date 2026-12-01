# Marketplace & templates on Synap

Synap is **configuration-first**: a feature is _stored, user-editable config_
published to one catalog and installed through shared substrate — not hardcoded in
the pod backend. The marketplace is that **package layer**, and the catalog
(`synap_packages`) is **kind-agnostic** — one door serves every kind:

| Kind                      | Configures                                                                                     | Standalone install (via `applyMarketInstall`)                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **workspace**             | a whole domain (profiles + views + bento + its caps/automations)                               | ✅ `createWorkspaceFromDefinitionIdempotent`                                     |
| **capability**            | a credentialed tool pack (+ embedded skills/playbooks)                                         | ✅ `createCapabilityFromDefinition`                                              |
| **cell**                  | a renderer — the code that draws an entity/cell                                                | ✅ `installCellFromDefinition` (needs a cache row)                               |
| **view**                  | a saved view/layout                                                                            | ✅ `viewsRouter.create` (needs a `workspaceId`)                                  |
| **skill**                 | agent know-how                                                                                 | ✅ `skillsRouter.create` (pod-wide if no ws)                                     |
| **workflow / automation** | a WHEN→ACTION flow                                                                             | ✅ `automationsRouter.create` into acting ws                                     |
| **agent**                 | one AI program a person connects: how a computer finds and wakes it, the skills its agents get | ✅ `installAgentTemplate` (official only; every pod installs every official one) |

**All seven kinds install standalone today** through the ONE apply core
`applyMarketInstall` (`services/capabilities/marketplace-install.ts`) — the same
governed door `market.install` and the `capability.install` proposal executor share,
each reusing the kind's _governed_ router caller (zero duplicated insert logic). The
remaining gaps are NOT install: (1) **private-package sync is unauthenticated**, so a
private package can't reach a pod yet (see `governance-and-catalog.md` / RC4); (2)
standalone **view / skill / automation stamp no source-link**, so they don't self-heal
via reconcile the way workspace/capability do. (Subscription-`tier` gating is a
separate axis — see `governance-and-catalog.md`.)

**Agent templates** (`kind: agent`, CP category `agent`) are official-only: the
catalog installs all of them on every pod, an agent links to its template by its
type (on connect, by itself when the type is clear, or after one question to the
person), and linking attaches the template's `practices.skills`. Whether the pod
can get an agent working is its wake (`synap_list_agents`, `agentUsers.roster`).
Guide: pod document `645e384c-1dfb-4dca-957c-422245f2e5af` ("Connect your own agent").

**Words** (template, pack, workspace/work/track/rule template) are defined once
in the `synap` skill's `concepts` topic. In short: a template's kind is DERIVED
from its content (a playbook with `scope: "project"` is a track template, the
default `scope: "session"` a work template), never declared.

**A pack is not a seventh kind.** Today it ships as a **suite**: a `workspace`
package tagged `suite` that `require`s its constituent workspaces, built from a
live project with `synap market publish --from-project <id>`, and installed
with `--project <id>` to link every workspace to that project. See
`install.md` → "Project packs". The model it is moving to: a pack lists the
workspace templates it depends on and installs the missing ones, and never
creates a workspace of its own.

It lives in the Control Plane (CP) catalog and is discoverable and installable from
any door: the `synap` CLI, MCP (`market_search` / `run_capability`), or the Hub REST
API. **Everything that is config, not code, can be a template** — workspaces, entity
profiles/views, renderers (cells), capabilities, skills, automations.

## The authoring order — bottom-up, ALWAYS

Everything installable is a **standalone package**, and packages form a graph: a
bigger one **declares `dependencies[]`** on smaller ones, and the pod installs the
missing ones in the same governed pass. So author from the SMALLEST piece up:

1. **Basic objects** — entity types (profiles), **skills**, capabilities, cells,
   views, workflow/automations. Each is publishable on its OWN and is useful before
   any container exists. A skill package is one skill: its documentation or code.
2. **Containers** — a **space** (a `workspace` template) that declares
   `dependencies[]` on the basic objects it needs, and activates its skills with a
   `skills:` block.
3. **Compositions** — a **project / suite** ("truck") that `require`s the spaces.

Publish the small pieces FIRST, then the space, then install. Nothing in the chain
waits on a container.

**The two verbs are different, and confusing them is the classic mistake:**

- `dependencies[]` = what gets **INSTALLED** — the pod materialises the package if
  it is not already there (idempotent; a second pass reports `found`).
- `skills:` inside a template = what gets **LINKED** to that space, and in which
  mode (`always` / `on-demand`). It names a skill some `dependencies[]` entry —
  usually its own — already installed. Declaring the link without the dependency
  installs cleanly and links NOTHING.

**Never inline what is already a package.** Copying a skill's text into a template,
or re-declaring a profile set that ships as a dependency, forks the thing and stops
it converging. Depend on it; let the install bring it. And **never** seed a skill
into the backend (`skills/synap/…`) to make a template resolve — that directory is
not the marketplace. Publish it as a package.

## The two reflexes

1. **DISCOVER before you invent.** Before scaffolding a new template or
   capability, search the catalog — `synap market --search "<query>"` or the
   `market.search` verb. Someone may have already published what you need.
   Reinventing a workspace that already exists as a template is wasted work
   AND fragments the catalog.
2. **One catalog, never a second one.** Every package — public or private —
   lives in the CP's `synapPackages` table, reached through
   `GET/POST /api/packages`. There is no side channel: don't write a
   template to a random file and call it "published," and don't stand up a
   local list of "known templates" — search the real catalog every time.

## The five things this skill teaches

| Task                                                      | Doc                         |
| --------------------------------------------------------- | --------------------------- |
| Search/browse/fetch a package (any kind)                  | `discover-and-fetch.md`     |
| Install a package into a pod                              | `install.md`                |
| Author a new template and publish it (the ONE write door) | `author-and-publish.md`     |
| Connect a capability to a service (API key, OAuth, MCP)   | `connect-a-capability.md`   |
| Governance rules + the one-catalog principle              | `governance-and-catalog.md` |

## Package kinds

- **workspace / template** — a full workspace definition (profiles, views,
  entity links) you can spin up as a new workspace, or reconcile onto an
  existing one.
- **capability** — a tool + skill bundle (an integration or verb pack).
- **automation** — a trigger + action definition.
- **cell** — a custom UI renderer.

The CLI's browse filter (`market --type`) uses
`workspace|capability|skill|workflow|view|cell`; the pod-native install verb
(`market.install`) and its catalog use the narrower
`capability|automation|template|cell` (`template` there means a workspace template). Match
whichever surface you're calling.

## Visibility

Every package is **public** or **private** (owner-only). Default on publish is
**private** — you opt in to sharing with `--public`. A private package 404s
(not 403) to anyone who isn't its author or an active member of its owning pod
— see `governance-and-catalog.md`.
