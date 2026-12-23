## Workspace design — is this concern a WORKSPACE, or something smaller?

**A space is the home of one main thing.** Run this test before you create one. Words: `concepts`.

**One space per main thing:** A space is the home of ONE main thing and moves it from state to state (posts, clients, software). It never ends, and there is one per main thing. A project pushes its things through the spaces it uses: file each thing into the project (`file_into_project`) and link the project to the space (`project_use_workspace`). Never create a space named after a project, a brand or a client.

## The space test: create one only when all three hold

1. It has ONE main thing, and no other space is that thing's home.
2. That thing has declared states, and work moves it through them.
3. It never ends. Something that ends is a project, a goal or a session.

The other records in it (sources, issues, ideas) serve the main thing. A few spaces are **libraries** (Brand, Strategy): they keep what the others use, and their things go from draft to approved. A team, a company function, a tool or an app is never a reason for a space: a function is only a heading above spaces, and an app is a way to see and move things.

Otherwise it is something lighter:

| If the concern is…                                                    | It is a…    | Substrate                              | Example                                     |
| --------------------------------------------------------------------- | ----------- | -------------------------------------- | ------------------------------------------- |
| a **role/hat** an existing entity wears in a domain                   | **Facet**   | `attach_facet` (`profileKind: "role"`) | `client`, `sponsor`, `prospect`, `investor` |
| **one real thing we push over time**, or several that belong together | **Project** | `create_project` (a lens)              | a product, a book, a campaign               |
| a **state that must be reached**, with 2 to 5 checks                  | **Goal**    | `start_track`                          | ten clients have signed                     |
| a **stage/filter WITHIN a domain**                                    | **Status**  | an option of the kind's lifecycle      | pipeline stage, "active"/"archived"         |

## The decision procedure (follow in order)

1. **Name the source-of-truth noun.** What kind would this workspace _own_ that no existing workspace owns? Run `list_profiles` — if the noun already lives in another domain, you have a facet or a project, not a domain. STOP.
2. **Run the space test.** One main thing with no home yet, declared states, never ends. Any one fails → fork below.
3. **If it's a hat** (a status/role on an entity that already exists elsewhere) → resolve the entity, `attach_facet`. Never a workspace, never a second entity. One role per name, pod-wide: a role several workspaces use is ONE role, each workspace adding properties by overlay — never a per-workspace twin (`concepts`).
4. **If one real thing is pushed over time** → a project: reuse one, else put it in the plan the person approves (`from-intent`).
5. **If a state must be reached** ("ten clients have signed") → a **goal**: `list_tracks`, else `start_track` (`name`, `endState`, 2 to 5 `criteria`); work in it with `start_session` + `trackId`. Never a workspace, never a twin project.
6. **If it's a stage inside a domain** → it is an option of the kind's or role's declared lifecycle, never a role and never a space. Its pipeline is computed from the lifecycle: open it, don't build one. A kind with no lifecycle yet gets a `status` property def (`create_property_def`).
7. **Only if all three hold** → **template first** (escalation ladder L3):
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

## The CRM corollary: one path, then the job

First contact to client is **one continuous path** of the client relationship; a lead is its early stage. It lives in the space that moves clients (which owns `person` and `company`, and gives the `lead` and `client` roles). When the work begins, the job is another thing with its own states, in the space that moves jobs (Operations: `engagement`, `deliverable`, `contract`); the `client` role can trigger it (`workspace-edges.md`). Never a space per stage, and no project per client.

## Why this matters

A workspace is a boundary; a facet/project/state is a connection. Boundaries fragment the graph — they should be rare and earned. When you catch yourself about to create a workspace, run the space test: nine times out of ten the honest answer is a facet on an entity that already exists, a project that spans what's already there, or a status field on a kind you already own.
