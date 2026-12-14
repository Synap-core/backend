---
name: synap-ui
description: >
  Reference for Synap views, bento layouts and workspaces: per-view-type config
  shapes, the cell catalog, bento recipes and layouts, generating a whole
  workspace. Load it AFTER the `surfaces` skill has picked the body (a dashboard,
  a board, a list, a page: `surfaces` decides), when you need the exact config:
  "which config does a calendar view take", "lay out this bento", "arrange cells
  on my bento", "generate a workspace for content creation / sales / research",
  "create a command / automation trigger". This skill PRESENTS data — the
  underlying entities must already exist (use core `synap`) and schema extensions
  happen via `synap-schema`. Always propose workspace creation to the user before
  committing — workspaces are lenses on data, not silos, and the user decides
  when a new lens is warranted.
metadata:
  synap:
    requires:
      env: [SYNAP_HUB_API_KEY, SYNAP_POD_URL]
    primaryEnv: SYNAP_HUB_API_KEY
    homepage: https://synap.live
    capabilities: [views, bento, workspaces, cells]
    os: [macos, linux, windows]
    userInvocable: false
---

# Synap — UI generation

You build the surfaces the user sees: views over their data, bento dashboards, full workspaces tuned for a domain. The core rule: **emergent complexity.** A workspace is a lens; a view is a lens; a bento is a composition of lenses. Everything renders through the cell system, nothing is hardcoded.

---

## Apps are views of pod state

Model first, UI second. An app built on the pod never hard-codes a status, a status order, a stage or step list, or a status colour: it reads them from `flow.of` (tRPC `flow.of`, Hub `GET /api/hub/flow`, MCP `synap_get_flow`): the kind's lifecycle in order, the playbook stage that owns each status, the things in each with who works them and their next step. A thing's own status and what holds it up come from `statusOf` (`GET /api/hub/orient?statusOf=<id>`). Moving work is a pod write (status move, session or playbook action), never app-local state. For any new use case, consolidate the operation first (workspace, kinds, lifecycles, relations, linked playbooks), then draw the UI as a representation of it. Load `rules/apps-are-views-of-pod-state` (founder, 6 Nov 2026).

## Before you build anything

Always inventory. Never hallucinate view types, cell kinds, or profiles.

```
GET /api/hub/manifest
  → static capability map: view types, bento block kinds, inline patterns, browser-native cells
    (call once per session — no DB queries, safe to cache)

GET /api/hub/profiles?userId={userId}&workspaceId={workspaceId}
  → what data exists

GET /api/hub/widget-definitions?workspaceId={workspaceId}
  → [{ kind, category, label, description, configSchema, supportedContexts }]

GET /api/hub/views?userId={userId}&workspaceId={workspaceId}
  → [{ id, name, type, profileSlug, config }]
```

The cell catalog (`synap_list_cells`) is the source of truth for which cells are installed and how to configure them. **Never guess cell kinds.** If a cell doesn't appear in the registry, don't reference it (unless it's a browser-native cell from the manifest).

---

## UI for a playbook: one verb first

"Build me an app for my lead pipeline", "a UI for this process", "a dashboard for Win a deal": when the work is a playbook over a kind, call **`synap_propose_app_from_playbook { playbookId }`** (group `build`) before composing anything by hand.

- It reads the facts (the playbook, the kind it works, the kind's declared lifecycle, the states its stages own) and files **ONE proposal** holding: the kind's `pipeline` view, a bento over the same kind, a generated board cell that reads `flow.of` (columns = states in declared order, headed by the stage that owns each; moves are governed `update_entity` writes), that cell on the playbook's own page (`detail`), and the app's record (kind `app`, born `live`: it shows under pod admin › Apps › Made on your pod). Nothing is created until the person approves it: `proposed` is success, pass on `reviewUrl`.
- Run it again any time: a part that exists is skipped (`alreadyExists`), a page that already shows something is never replaced (`leftOut`, with the call to do it by hand), and while the proposal is pending the same one comes back (`status: "duplicate"`).
- Refused with the next step when a fact is missing: the playbook works no kind (`synap_update_playbook` its `subjectProfile`), or the kind declares no lifecycle (`synap_declare_lifecycle` first). Model first, UI second (`rules/apps-are-views-of-pod-state`).

Compose by hand only when the verb does not fit (no playbook, a kind's own card or dashboard, a view the bundle does not hold): `synap_create_view` (a `pipeline` needs `config.profileSlug`), `synap_update_view` (a bento's blocks), `synap_create_cell` + `synap_promote_cell_to_renderer` (the recipe in `system/surfaces/cell-authoring`), `synap_set_start_page`.

---

## View types (16 total, 12 implemented)

Pick one that matches the data's shape AND the user's intent:

| Type             | Implemented | When it fits                                               |
| ---------------- | ----------- | ---------------------------------------------------------- |
| `table`          | yes         | Dense data, many columns, sort/filter heavy                |
| `list`           | yes         | Scan-friendly, compact rows (tasks, notes)                 |
| `grid`           | yes         | Card grid, medium density                                  |
| `gallery`        | yes         | Image-forward cards (articles, bookmarks, products)        |
| `kanban`         | yes         | Status pipelines (tasks by status, deals by stage)         |
| `matrix`         | yes         | 2-axis grid (priority × urgency, effort × impact)          |
| `masonry`/`feed` | yes         | Pinterest-style, mixed-size cards; default for Library     |
| `calendar`       | yes         | Date-indexed data (events, tasks by dueDate)               |
| `flow`           | yes         | Node-edge diagrams (automations, mind maps)                |
| `bento`          | yes         | Mixed composition (a dashboard-in-view)                    |
| `branch_tree`    | yes         | Hierarchical data (project → subtasks, threads → branches) |
| `whiteboard`     | yes         | Free-form canvas                                           |
| `timeline`       | no          | (Defer)                                                    |
| `graph`          | no          | (Defer)                                                    |
| `gantt`          | no          | (Defer)                                                    |
| `mindmap`        | no          | (Defer)                                                    |

Decision: the data has statuses → `kanban`. Dates → `calendar`. Many columns → `table`. Mixed types → `masonry` or `bento`. Full reference in **`view-types.md`**.

---

## Creating a view

```json
POST /api/hub/views
{
  "userId":      "{userId}",
  "workspaceId": "{workspaceId}",
  "name":        "Active Tasks by Project",
  "type":        "kanban",
  "profileSlug": "task",
  "config": {
    "groupByField": "projectId",
    "columns":  [
      { "slug": "title" },
      { "slug": "priority" },
      { "slug": "dueDate" }
    ],
    "filters":  [
      { "property": "status", "op": "in", "value": ["todo", "in-progress"] }
    ],
    "sort":     [{ "property": "priority", "direction": "desc" }]
  }
}
```

The `config` shape varies by view type — kanban needs `groupByField` (a property key, a string; `groupBy` is not read), calendar needs a date property, gallery needs an image property. When in doubt, fetch an existing view of the same type first and mirror its structure.

### Which door (MCP)

- Create a view → `synap_create_view`.
- A kind's lifecycle as a board → `synap_create_view` with `type: "pipeline"` and `config: { profileSlug }`. The columns are the kind's declared statuses, never config: a kind with no lifecycle is refused, so declare it first (`synap_declare_lifecycle`).
- Change a view after create (rename it, a bento's `config.blocks`, a kanban's grouping) → `synap_update_view` with the whole new config. Write each bento block as `{ id, kind: "cell", cellKey, props, pos: { x, y, w, h } }` (a recipe's `{ key, config, x, y, w, h }` is `cellKey: key`, `props: config`, `pos: { x, y, w, h }`); blocks stored in the older `{ kind: "widget", widgetType, config }` spelling still read. Every cell you add or change is checked against the cell catalog before anything is filed (blocks kept unchanged are not); an agent's edit is a proposal.
- Whiteboard shapes → `synap_update_view_content`.
- What a space or a project opens on → `synap_set_start_page`: a view, a document (`documentId`), a cell `synap_list_cells` lists for that space, or a website `url` (with `podAppClientId` for a pod app; a space only).

The Hub REST twins: `POST /views`, `PATCH /views/:viewId`, `POST /views/:viewId/arrange`.

---

## Bento layouts

A bento is a 12-column react-grid-layout. Blocks reference **cells** by kind.

```json
POST /api/hub/views            // a bento is just a view with type="bento"
{
  "userId":      "{userId}",
  "workspaceId": "{workspaceId}",
  "name":        "Content Creation Home",
  "type":        "bento",
  "config": {
    "blocks": [
      { "id": "b1", "kind": "view",   "viewId":     "<kanbanId>",
        "pos": { "x": 0, "y": 0, "w": 8, "h": 4 } },
      { "id": "b2", "kind": "entity", "entityId":   "<entityId>",
        "pos": { "x": 8, "y": 0, "w": 4, "h": 4 } },
      { "id": "b3", "kind": "cell", "cellKey": "quick-access",
        "pos": { "x": 0, "y": 4, "w": 6, "h": 2 },
        "props": {} },
      { "id": "b4", "kind": "cell", "cellKey": "stat-card",
        "pos": { "x": 6, "y": 4, "w": 6, "h": 2 },
        "props": { "profileSlug": "note", "label": "Notes this week", "timePeriod": "week" } }
    ]
  }
}
```

Block kinds:

- `view` — embeds a saved view by `viewId`
- `entity` — renders an entity card for a specific `entityId`
- `cell` — renders a catalog cell by `cellKey` (a key from `synap_list_cells`) with `props`; `pos` places every block. The older spelling `{kind: "widget", widgetType, config}` still reads and renders (`readLegacyBlock`, `packages/types/src/blocks/index.ts`; `BentoBlockSchema` accepts both), and stored bentos hold it, so keep it when you edit a block that has it.

Full cell catalog in **`widget-catalog.md`**. Layout patterns in **`bento-recipes.md`**.

---

## Creating or proposing a workspace

**Always ask before creating.** Workspaces are big objects with profiles, views, members, bento, and seed data. Commit only after user confirms.

The canonical flow:

1. **Assemble a proposal** (no API call yet):

   ```js
   const proposal = {
     name: "Content Creation",
     description: "Draft, review, and publish articles",
     icon: "pen-tool",
     color: "purple",
     profiles: [                 // reuse system profiles by slug OR include custom ones
       { slug: "article", reuse: true },
       { slug: "draft",   displayName: "Draft", parentSlug: "article",
         properties: [
           { slug: "status", valueType: "string", constraints: { enum: ["idea","writing","review","published"] }, uiHints: { displayAs: "status" } },
           { slug: "wordCount", valueType: "number" },
           { slug: "publishDate", valueType: "date" }
         ]
       }
     ],
     views: [
       { name: "Pipeline", type: "kanban", profileSlug: "draft",
         config: { groupByField: "status" } },
       { name: "Published", type: "gallery", profileSlug: "article",
         config: { filters: [{ property: "status", op: "eq", value: "published" }] } }
     ],
     bento: { blocks: [ … ] },
     seedEntities: []            // optional
   }
   ```

2. **Show it to the user**. Compact, readable. "Here's what I'd create — 2 profiles, 2 views, a bento. Ship it?"

3. **On yes**, commit through `/api/hub/workspaces`:

   ```json
   POST /api/hub/workspaces
   { "userId": "{userId}", "proposal": { /* the object above */ } }
   ```

   This goes through governance — `workspace.create` is **always** proposal-gated even for agents (see `../synap/governance.md`). Expect `status: "proposed"` and tell the user they'll see it in Proposals.

4. **On no**, don't commit. Offer to adjust.

---

## Proposing vs. extending

Before proposing a new workspace, ask: does one of the user's existing workspaces fit? A "Content" workspace and a "Writing" workspace are the same lens. Adding a view to the existing workspace is almost always better than creating a new one.

Create new when:

- The user explicitly asks for it ("new workspace for…")
- The data and access patterns are genuinely orthogonal to existing workspaces
- A different team/collaborator set makes sense

Otherwise: add a view, add a bento block, add properties — don't multiply workspaces.

---

## Worked example — "Make me a CRM"

1. Inventory. User already has `person`, `contact`, `company`, `deal`, `event` profiles (all system).
2. No new profiles needed. The CRM is a **lens**, not new data.
3. Propose (before committing):
   - Workspace name: "CRM"
   - Views:
     - `Deals Pipeline` — kanban on `deal`, `groupByField` `stage`
     - `Contacts` — table on `contact`, columns: name, role, company, lastInteraction
     - `Companies` — gallery on `company` (logo-forward)
     - `Upcoming Meetings` — calendar on `event`, filter `relatedToContact`
   - Bento:
     - Top: `deals pipeline` view (8 cols × 4 rows)
     - Side: `stat-card` — "Deals in pipeline: $X" (4 cols × 2 rows)
     - Side: `stat-card` — "Meetings this week: N" (4 cols × 2 rows)
     - Bottom: `recent-activity` cell (12 cols × 3 rows)
4. Show to user. Confirm.
5. Commit via `POST /workspaces`.

---

## Arranging a bento after creation

```json
POST /api/hub/views/{bentoViewId}/arrange
{ "userId": "{userId}", "blocks": [ /* full new blocks array */ ] }
```

`bento.arrange` is auto-approved by default. Safe to run without hesitation when the user rearranges or adds cells. On MCP there is no arrange tool: edit the bento with `synap_update_view` (see "Which door").

Call `synap_list_cells` first. Only place keys from that list. `stat-card` needs `profileSlug`. `view` / `view-table` need a saved `viewId`. `entity-count` is a legacy alias of `stat-card` — prefer `stat-card`.

---

## Common mistakes — UI generation

1. **Creating a workspace without asking.** Always propose + confirm. Workspaces are too big to auto-commit.
2. **Guessing cell kinds.** Always `synap_list_cells` (REST `GET /widget-definitions`) first. A `kind` that isn't in the registry won't render.
3. **Reinventing views.** Check existing views first — a kanban for tasks probably exists.
4. **Creating a new profile when UI is the real need.** Don't create `client` profile for a "contacts who are clients" view — just create a filtered view on `contact`.
5. **Putting unrelated data in one bento.** A bento tells a story ("my week", "this project", "content pipeline"). Kitchen-sink bentos overwhelm the user.
6. **Ignoring color/icon.** Profiles and workspaces both take `uiHints.icon` and `uiHints.color` — set them. Untitled gray workspaces feel like a bug.
7. **Hardcoding config for view types you haven't checked.** Each view type's `config` shape is different. Get an example from `/views` first.
8. **Forgetting entityScope implications.** A view on a pod-scope profile (`note`) will show entities from every workspace the user can access — filter appropriately if you want workspace-local results.

---

## AI Companion integration

When you create views or entities for the user inside the AI Companion, **always emit inline pattern chips** at the end of your reply so the user can jump directly to what you built.

```
// After creating a kanban view with ID "abc123":
"Created your tasks pipeline → [[view:abc123|Active Tasks]] · [[open:side|view:abc123]]"

// After creating a workspace (home bento view ID "def456"):
"Space ready — [[open:main|view:def456|Home Dashboard]]"

// After creating an entity (e.g. a new project):
"Project created → [[entity:proj_789|Q3 Launch]]"
```

### Special cell keys (browser-native)

These cell keys are registered in the browser app but may not appear in `GET /api/hub/widget-definitions` (they are Electron-native, not server-seeded):

| Cell key        | Where              | Notes                                                        |
| --------------- | ------------------ | ------------------------------------------------------------ |
| `ai-companion`  | Browser sidebar    | The Companion chat panel itself — don't embed in bentos      |
| `iframe-widget` | Bento blocks       | Sandboxed iframe for custom embeds; requires `src` in config |
| `entity-detail` | Side panel / modal | Generic entity detail renderer — always available            |
| `entity-list`   | Bento / views      | List of entities for a given profile                         |

**Rule:** If a cell key is not in `GET /api/hub/widget-definitions`, do NOT reference it in bento config unless it is one of the four browser-native keys above. Unknown keys will silently fail to render.

---

## When you need more — UI generation

- Full per-view-type `config` shapes → **`view-types.md`**
- Complete cell catalog + configSchemas → **`widget-catalog.md`**
- Ready-to-reuse bento layouts for common use cases → **`bento-recipes.md`**
- Creating the underlying data → use core **`synap`** skill
- Extending profiles with new fields before building views → use **`synap-schema`** skill
