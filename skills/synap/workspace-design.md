## Workspace design — is this concern a WORKSPACE, or something smaller?

Before you create a workspace, run the decision rule. A workspace (an operational **domain**) is the heaviest structure in the pod — it owns kinds, confers roles, carries its own team and automations. Most new concerns are NOT domains; they are a **hat**, an **initiative**, a **lasting goal** (a goal — `track` in tools), or a **status**. Creating a workspace for one of those is the anti-pattern that fragments the graph. Decide first, then create. What each word means: `concepts` (the one glossary).

**One space per domain:** A space is a domain, installed once (Content, Brand, CRM…). A project is a filter across spaces. To make something “for project X”: file it into X inside the domain's space (`file_into_project`), and link X to the space (`project_use_workspace`). Never create a space named after a project, a brand or a client.

## The decision rule — a concern earns a workspace ONLY if ALL FOUR hold

1. **Owns kinds** — it is source-of-truth for a noun nothing else owns (CRM owns `person`/`company`; Operations owns `engagement`/`deliverable`). If it only _reads_ or _annotates_ another domain's kinds, it is not a domain.
2. **Own team** — a distinct set of operators/collaborators works it (separation of _who_, not just _what_).
3. **Native automations/tools** — it runs behavior its neighbors don't (its own capabilities, playbooks, triggers).
4. **Stable** — it persists across clients and campaigns. If it is per-client or per-campaign, it is time-bound, not a domain.

**All four, or it is not a workspace.** Then fork it to the right lighter structure:

| If the concern is…                                          | It is a…    | Substrate                              | Example                                     |
| ----------------------------------------------------------- | ----------- | -------------------------------------- | ------------------------------------------- |
| a **role/hat** an existing entity wears in a domain         | **Facet**   | `attach_facet` (`profileKind: "role"`) | `client`, `sponsor`, `prospect`, `investor` |
| a **cross-cutting, time-bound initiative** spanning domains | **Project** | `create_project` (a lens)              | a campaign, an engagement, a launch         |
| a **lasting goal** a project pursues (worked in sessions)   | **Goal**    | `start_track` (no method needed)       | grow the newsletter, win ten clients        |
| a **stage/filter WITHIN a domain**                          | **Status**  | an option of the kind's lifecycle      | pipeline stage, "active"/"archived"         |

## The decision procedure (follow in order)

1. **Name the source-of-truth noun.** What kind would this workspace _own_ that no existing workspace owns? Run `list_profiles` — if the noun already lives in another domain, you have a facet or a project, not a domain. STOP.
2. **Test all four conditions.** Owns kinds AND own team AND native automations AND stable. Any one fails → fork below.
3. **If it's a hat** (a status/role on an entity that already exists elsewhere) → resolve the entity, `attach_facet`. Never a workspace, never a second entity. One role per name, pod-wide: a role several workspaces use is ONE role, each workspace adding properties by overlay — never a per-workspace twin (`concepts`).
4. **If it's time-bound work across domains** → `create_project` and set it as the lens; the work files into it from whatever workspace holds the data. **A project is a COMMITMENT WITH GRAVITY** — a real initiative that ties work together (a campaign, an engagement, a client, a launch). Tasks, plans, repos, themes, and topics are **entities**, never projects. Before you create one: (a) **search existing projects first** (`synap orient` / `GET /api/hub/projects`) and prefer **linking into an existing project** via `belongs_to_project` — a near-duplicate name is filed for the person to review, showing the existing project; (b) an agent-created project must cite **≥5 existing entities** that would belong to it as `evidenceEntityIds` — the backend rejects a project with no gravity and tells you to store it as an entity or reuse an existing project instead; (c) **never create a project for the pod owner's own company** — the company _is_ the pod, not a project inside it.
5. **If it's a lasting goal a project pursues** ("keep the content side of the launch going") → a **goal**: `list_tracks`, else `start_track` (`name`, `direction`); work in it with `start_session` + `trackId`. Never a workspace, never a twin project.
6. **If it's a stage inside a domain** → it is an option of the kind's or role's declared lifecycle, never a role and never a space. Its pipeline is computed from the lifecycle: open it, don't build one. A kind with no lifecycle yet gets a `status` property def (`create_property_def`).
7. **Only if all four held** → **template first** (escalation ladder L3):
   `market.search({query, kind: "template"})` and propose install of a matching
   template before freehand `create_workspace`. Freehand create is last resort
   and always proposed — a deliberate move, offer it to the user (see
   `lenses.md`). Then declare how it lives in the graph (see `workspace-edges.md`).

## Before you create or evolve a space: check, then declare its core

**Check first (extend, never twin).** `synap_orient`, then `synap_list_workspaces`: a space for this domain may exist. If it does, pin it (`orient` with its `workspaceId`) and extend it: a new kind through `synap_define_kind` (extend-first), a new playbook or rule inside it. A second space of a live domain is refused with `status: "exists"` and the space to use.

**Declare the core** of a new space in the same plan (one `synap_capture` plan or one `definition`), not later:

| Declare                     | What it is                                                                                                                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purpose                     | One sentence: what the space is for and for whom. It is the first line of every agent's brief.                                                                                                           |
| Main object                 | The one kind the space exists to move, with its lifecycle: each status, who moves it (person or agent), and which statuses wait for a person.                                                            |
| Supporting objects          | The few other kinds the main object needs (produced by it, or helping it). Name each one's role.                                                                                                         |
| Rules, each with its reader | A rule nobody reads is dead weight: say which playbook or agent reads each one. Keep the list short.                                                                                                     |
| Always-on skill             | At most one skill declared `always`: how we work here. Everything else is on-demand.                                                                                                                     |
| Playbooks                   | Up to 8 for the whole space is the guideline; up to 12 for a space that handles 3 or more kinds. Above that, fold overlapping ones (a parameter instead of a twin playbook); go over only with a reason. |

**A property that points at another entity declares the relation it creates.** In a `definition` (`profiles[].properties[]`, also a template's YAML), an `entity_id` property takes `targetProfileSlug` AND `relation: <relation-def slug>` (for example `relation: part_of_campaign`). Without `relation` the property stores an id and creates NO link: the graph, counts and views stay empty. The slug must resolve in the space (an `entityLinks` or `relationDefs` entry, or an existing slug from `synap_list_profiles` `relationTypes`); an apply reports a slug it cannot find. Never model a link as a plain string or id field. Fields added later through `synap_define_kind` carry no `relation`: create those edges with `synap_link_entities`.

**Read what a space is before you change it.** Pin it with `synap_orient` (`workspaceId`): the brief gives purpose, kinds, rules, playbooks and skills. When the reply carries a `contract` (`detail: "full"`), it is the derived read of the core above: read it first and fill what it marks missing, instead of inventing a parallel structure.

## The CRM corollary — the load-bearing example

Operational state — **prospect → client → delivered** — is a **FLOW across domains**, expressed as **facets + an engagement project** (its delivery runs as a goal), NEVER as workspaces and NEVER by bolting delivery onto the identity domain.

- CRM = **who** (owns `person`/`company`, confers the `lead`/`client` facets).
- Operations = **what we do for them** (owns `engagement`/`contract`/`deliverable`).
- The bridge: attaching the `client` facet in CRM **triggers** an engagement project in Operations (see the _triggers_ edge in `workspace-edges.md`).

Bolting delivery-ops onto CRM was the anti-pattern: it made one workspace own two unrelated source-of-truth concerns and blurred _who_ the entity is with _what work_ is happening. Split by ownership; bridge by facet + trigger.

## Why this matters

A workspace is a boundary; a facet/project/state is a connection. Boundaries fragment the graph — they should be rare and earned. When you catch yourself about to create a workspace, check the four conditions: nine times out of ten the honest answer is a facet on an entity that already exists, a project that spans what's already there, or a status field on a kind you already own.
