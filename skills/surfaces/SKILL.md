---
name: surfaces
description: >-
  Use this skill whenever you make, change, find or suggest UI over the user's Synap pod data:
  a dashboard, a list or board of records, a page, a report to share, a pitch deck, a one-pager,
  a brainstorm, a way a kind of thing looks, or an extra screen on one project, deal, person or goal.
  Triggers: "build me a dashboard for X", "show all my deals", "make a kanban of tasks",
  "write a memo / spec / brief", "make a report for the board", "pitch deck for investors",
  "a one-pager I can send", "brainstorm Y with me", "map how these connect",
  "make deals look different", "give the Fundraising project an investor radar",
  "a chart the catalog does not have", "what UI does this project have". It picks the one
  right body (View, Document, Bento, HTML artifact, Whiteboard, renderer binding, attached
  surface, new Cell), anchors it, and hands it over. For view configs and bento
  layouts it points to synap-ui's references; for the design of a screen, to synap-design.
metadata:
  synap:
    requires:
      env: [SYNAP_HUB_API_KEY, SYNAP_POD_URL]
    primaryEnv: SYNAP_HUB_API_KEY
    homepage: https://synap.live
    capabilities:
      [surfaces, views, documents, bento, html, whiteboard, cells, renderers]
    os: [macos, linux, windows]
    userInvocable: false
---

# Surfaces: one way to make UI on any pod object

Every UI on a pod is a **Surface**: a body anchored to an object (an entity, a kind, a space, a project, a goal, a playbook, a session). It opens with that object's context and brand.

- **Derived body**: the **View**, computed from a query and a config.
- **Composed bodies**: **Document** (text with live embeds), **Bento** (a responsive grid of blocks), **HTML artifact** (a designed page or deck, read-only data; people see it as a **Page**), **Whiteboard** (a canvas to think together). Presenter is a mode that plays a document or a board as slides; it is not a body.
- Everything placed inside a composed body is a **Block**, one of three kinds: `view` (a saved view), `entity` (one record) or `cell` (a catalog or generated cell, `cellKey` + `props`).
- Two relations: **renders** = a kind's default look per slot (list, detail, card, dashboard), kind-level only; **attached** = 0..n extra surfaces on one object.

## First: which playbook is this?

A screen that makes a person DO something (make, plan, send, import, review) is the front of a flow, and the flow lives on the pod. Before you make any screen, answer in one line, with ids:

1. **Which playbook does it?** `synap_find` with the person's words, then `synap_match_playbooks`. None: make the playbook first. It has a start, an end and a result; what one must know to do it well is a skill it names; a single act is a tool or a capability; an automation only when it starts by itself.
2. **Does the playbook have its own page?** `synap_find_surfaces` (kind `playbook`). None: attach one, a cell that asks its questions, starts it (the frame's `run_playbook`) and shows the result. An object opens on its own page first, and on the basic one only when it has none.
3. **What is left outside the pod?** Only opening and starting. An app that calls an AI by itself, writes its own prompt or holds the steps of a flow is a second copy of the flow. If the pod cannot express it, say what is missing; never go around it.

**Where it is built**: on the pod first, through the doors below: no code change, no release, and it can go on the Marketplace, the playbook with its page. A kind, a project or a space starts with no look of its own: offer to make one, never make it unasked.

## The path: find, choose, create anchored, inspect, hand over

1. **Find.** `synap_find_surfaces` with `kind` and `id` (the object's anchor) lists what the object already carries: its kind's renderers, the surfaces attached to it, its body document, views pinned to it, its home or start page, session outputs and Sites. A store it could not read comes back under `unavailable`: that is not "nothing there". Then `synap_list_views` and `synap_list_cells`. Reuse or extend; never make a twin.
2. **Choose the body** with the table in "Which body", and say in one line which one and why.
3. **Create it anchored.** For ONE object: `synap_create_surface` with `anchor` (`{kind, id}`; a kind of record goes by its slug: `{kind: "profile", id: "task"}`), `body`, `title` and the body's `spec`, or pass `attachTo: {kind, id}` to `synap_create_view` or `synap_create_document`. To put a surface that already exists on one more object: `synap_attach_surface` (`detach: true` takes it off). A document that holds a `:::synap-ask` is created without `attachTo`, then attached with `synap_attach_surface`. **A Home is any surface**: what a space, a project or a goal opens on is one view, document or cell, set with `synap_set_start_page` (`workspaceId`, `projectId` or `trackId`, then `viewId`, `documentId` or `cellKey`) or with `synap_attach_surface` in `slot: "detail"`; a cell for a project or a goal goes through `synap_promote_cell_to_renderer`; with none set it shows the invitation. A goal with a Home opens on it; its checks and work stay one tab away, in Progress. Work for a whole space (a list of every deal, the space's own dashboard) is created in that space with `synap_create_view` or `synap_create_document`.
4. **Inspect it** before you hand it over: `synap_inspect_surface` with `kind` (`cell`, `document` or `view`) and `typeKey` or `id` (a cell by `typeKey`, a document or a view by `id`) reports section by section: the reads it made, hard-coded colours instead of tokens, accessibility, and the render. A section it could not check comes back `unavailable` (the render always does on the pod: it has no headless renderer), and that is not a pass: open the surface yourself for what it could not see. Fix what it names first.
5. **Hand over**: give the person the open link the reply carries, `/open/<kind>/<id>?surface=<id>` for an attached surface, `/open/<id>` otherwise. An agent's write is a proposal: `proposed` is success; pass the review link on, never retry.

---

## Which body

| The intent is to…                                                                                   | Body                                                    | Door                                                                                                                                       | Not                                                                                        |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| see or edit many records of one kind                                                                | View                                                    | `synap_create_view` (type from `system/synap-ui/view-types`; a kind with a lifecycle → `pipeline` with `config.profileSlug`)               | a bento or HTML that redraws a list                                                        |
| write or read mostly text: spec, memo, brief, research, notes, a status read-out, a report's source | Document                                                | `synap_create_document` (markdown; live embeds `:::synap-view`, `:::synap-entity`, `:::synap-cell`)                                        | HTML                                                                                       |
| monitor or operate something living: health, pipeline numbers, KPIs, a project cockpit, a radar     | HTML artifact (a Page) that embeds live views and cells | `synap_create_document` with `type: "html"` and its `reads`; for one object, `attachTo` it (or `synap_create_surface` with `body: "html"`) | a document full of embeds; a bento, unless one is already there or the person asks for one |
| present, explain, pitch, announce, or share outside the pod with a custom design                    | HTML artifact                                           | `synap_create_document` with `type: "html"`                                                                                                | a bento screenshot                                                                         |
| think, brainstorm, map ideas, work together live                                                    | Whiteboard                                              | `synap_create_view` with `type: "whiteboard"`, then `synap_place_on_board`                                                                 | a document                                                                                 |
| make a kind look different everywhere                                                               | renderer binding (renders)                              | `synap_promote_cell_to_renderer` with `profileSlug` and `slot`                                                                             | a per-object frame                                                                         |
| give ONE object an extra screen, or a playbook its own page                                         | attached surface                                        | `synap_create_surface` with the object as `anchor`, or `synap_attach_surface` for one that exists                                          | a kind default                                                                             |
| show a visual unit the catalog does not have                                                        | new Cell type                                           | `synap_create_cell`, then place, embed or attach it                                                                                        | one-off HTML                                                                               |

**Tie-breakers.** Internal and mostly text → Document. Numbers that change → HTML artifact (a Bento where one is already there or the person asks for one). Audience outside the pod → HTML artifact. Unfinished thinking → Whiteboard. Read once → Document; watched every day → HTML artifact. Who builds it (a person or you) never changes the body.

**Reports**: write the report as a Document first; when it goes outside, generate its HTML artifact from it.

**Before a whiteboard**, load `system/surfaces/make-a-board`. **"Show me how this works"**: load `system/surfaces/explain-a-flow`.

**Decks**: "pitch deck for investors" is an HTML artifact deck (one page per slide), attached to the project it is for, its colours from the brand kit. When the person wants to co-edit it live, it is a whiteboard whose artboards a presenter plays.

## The body ladder (cheapest first)

saved View → a catalog cell → a generated Cell on declared reads → an HTML artifact → an external app.

Stop at the first rung that serves the intent. A funnel, a stat, a list, a chart that the catalog has is a catalog cell, never a generated one.

---

## Examples

| Prompt                                               | Body                                                         | Why                                 |
| ---------------------------------------------------- | ------------------------------------------------------------ | ----------------------------------- |
| "Show all deals"                                     | View (table on deal)                                         | many records of one kind            |
| "Show my deals by stage"                             | View `pipeline` on deal                                      | the kind declares a lifecycle       |
| "What's due this week?"                              | View (calendar, or a list filtered on the due date)          | records with dates                  |
| "A board of my tasks I can drag between columns"     | View (kanban, or pipeline when the kind has a lifecycle)     | edit many records                   |
| "Make a dashboard for my sales"                      | HTML artifact in the sales space                             | numbers that change                 |
| "Make a dashboard for the Fundraising project"       | HTML artifact attached to the project                        | monitor; one object                 |
| "I want to watch project X every morning"            | HTML artifact attached to project X                          | watched over time                   |
| "Where do things stand on project X?"                | Document (a status read-out with live embeds)                | read once                           |
| "Write a memo about the pricing change"              | Document                                                     | internal text                       |
| "Show me a summary comparing my top 5 leads"         | Document (internal); an HTML artifact if it goes to a client | mostly text                         |
| "Pitch deck for investors"                           | HTML artifact deck attached to the project                   | outside audience, custom design     |
| "A one-pager I can send to a prospect"               | HTML artifact                                                | outside audience                    |
| "Write the Q3 report for the board"                  | Document, then its HTML artifact                             | report: markdown first              |
| "Brainstorm names with me"                           | Whiteboard                                                   | unfinished thinking                 |
| "Map how our onboarding steps connect"               | Whiteboard                                                   | mapping ideas, not records          |
| "Turn this whiteboard into slides for Monday"        | the same Whiteboard, its artboards played by the presenter   | the presenter is a mode, not a body |
| "Make deals look different everywhere"               | renderer binding on deal (slot card)                         | kind-wide look                      |
| "Make the Posts kind's own dashboard"                | renderer binding on post, slot `dashboard`                   | a kind's page, not one object       |
| "Make this deal's page show its email thread on top" | attached surface on that deal                                | one object, not the kind            |
| "Give the Fundraising project an investor radar"     | attached HTML artifact, or a radar cell                      | one object, not the kind            |
| "Show deals as a funnel chart"                       | catalog cell `chart-funnel`, embedded or attached            | the catalog has it                  |
| "A cohort heatmap the catalog does not have"         | new Cell type, then place it                                 | new visual unit                     |
| "Health of my pod: errors, queue, cost"              | HTML artifact                                                | monitor and operate                 |
| "Publish our roadmap on the website"                 | a Site or an external app over an exposed view               | audience outside, live data         |

---

## Practices

1. **Find before you create** (`synap_find_surfaces`, then `synap_list_views` and `synap_list_cells`). Reuse or extend; never twin.
2. **Name the body and why**, in one line, before creating.
3. **Anchor everything.** A surface for one object is attached to it. Its context (anchor, project, space, goal, filters) and the brand come from the anchor: a frame reads them with `window.synap.context()`. Never pick colours, never hard-code ids or project names.
4. **Declare reads** for a generated cell (`reads` on `synap_create_cell`) and for an HTML artifact (`reads` on `synap_create_document`): the frame's `window.synap.query` answers only the ops you declared, and anything else is refused. HTML artifacts never write to the pod (their own buttons and local state are fine).
5. **Agent writes are proposals.** `proposed` is success; pass the review link on, never retry.
6. **Inspect before you hand over**: `synap_inspect_surface` (reads, tokens, accessibility, render). `unavailable` is not a pass; open it yourself for what it could not check.
7. **No frame as a kind default** before it has proven itself on one object; renders stay kind-level.
8. **Words**: Surface, View, Document, Bento, HTML artifact, Whiteboard, Cell. Never "portal" or "lens" for UI, and never the old word for a cell; "card" is only a renderer slot.

---

## HTML artifacts

An HTML artifact is a designed page or deck to present, explain, pitch or share outside the pod, or the exploration of a new screen (skill `synap-design`, loop section 0).

- **Create**: `synap_create_document` with `type: "html"`, a `title` and `content`, a whole self-contained page (inline every script, style, font and image; no CDN; at most 2 MB: a bigger page is refused and nothing is written). Pass `attachTo: {kind, id}` to make it for one object (the deal, the project), or `synap_create_surface` with `body: "html"`. The receipt's `warnings` name what will not run.
- **Never an entity's body**: a body is read as markdown, so `entityId` is refused for html. Attach it instead.
- **Edit**: `synap_update_document` (read it first for its `revision`). Change one block with `replace_block {blockId, html}`; keep `replace_all` (the whole page) for a real restructure. `replace_block` replaces the one element whose `data-block-id` (or slide id) is `blockId` and keeps the rest of the page. Mark blocks when you write the page: `data-block-id="<id>"` on a section, `data-slide` on a slide (its id is `data-block-id`, else the `data-slide` value, else `slide-<n>`), and `data-title` or a first heading for its title. A block edit applies at once, with Undo, when the person's rules allow; a whole-page replace is always a proposal, and readers see it once it is approved.
- **Data**: read-only, through `window.synap.query(op, params)` on the ops you declared in `reads` (`[{op, params?}]`, `"*"` = any value of that param); every other read is refused. The page's context (anchor, space, project, goal, filters, brand, locale, theme) comes from `window.synap.context()`. Open an object with `window.synap.open(kind, id)` from a click. Never fetch the pod yourself, never write to it: the page's own buttons, tabs and local state are fine, and a change to pod data goes through a governed door, never through the page.
- **Where it runs**: inside the pod, at `/open/<id>` (or on the object it is attached to), in an isolated frame, with the reader's own access.
- **Brand**: draw with the `--synap-*` variables the host injects, then the brand's CSS; never hard-code colours. The host injects every `--synap-*` property its own stylesheets declare, at the reader's theme value (`frameTokensCss`). The names are `--synap-<leaf>`; the ones a brand can set are listed by the `SYNAP_BRAND_LEAVES` table in `packages/types/src/brand-kit/synap-css.ts` (read that table, do not copy names from memory): colour (`--synap-background`, `--synap-color`, `--synap-primary`, `--synap-success`, `--synap-error`, `--synap-border-color`), space (`--synap-space-100`), radius (`--synap-radius-card`), type (`--synap-font-body`, `--synap-text-base`, `--synap-weight-bold`) and the page grid. `synap_inspect_surface` reports the tokens a page uses, and warns on a name no host declares (`--synap-bg`, `--synap-fg`) with the nearest real one. A page that draws with the tokens and leaves `html` and `body` unpainted gets the reader's surface, text colour and body font from the host: the host owns the frame, the page owns its content. Shapes and the full list of reads: "Cell authoring" below (an HTML artifact reads through the same bridge as a cell drawn as a page).
- **Reports**: write the Document first, then generate the HTML artifact from it when it goes outside.

---

## Cells

- One unit, one name: a **cell type** (the definition) and a **cell instance** (a placement). The same cell works as a bento block and as a document embed (`:::synap-cell`).
- In a bento's config a cell is placed inline as a block `{kind: "cell", cellKey, props}`; the other block kinds are `view` (`viewId`) and `entity` (`entityId`).
- **List what exists**: `synap_list_cells` (`placement: "bento"` or `"document"`). Never guess a key.
- **Configure a catalog cell before you generate one.** Generate a new cell type with `synap_create_cell` only when the catalog lacks the visual unit. It reads only what it declares (`reads`), draws with the host's tokens, and is made at once or proposed, as this pod's settings say (read `status`). The recipe, the frame and its bridge are in "Cell authoring" below.
- **Show it**: `placeOn: {viewId}` puts it on a bento in the same call; embed it in a document; attach it to ONE object (`synap_attach_surface`, or `synap_create_surface` with `body: "cell"`).
- **Promote it to a kind's renderer** (`synap_promote_cell_to_renderer`) only once it has proven itself; for one object, attach it instead.
- **"Make this my Posts dashboard"** = a cell bound to the kind's `dashboard` slot: `synap_create_cell` a frame over the intent reads (`lifecycle.board`, `lifecycle.throughput`, `attention.needsYou`, `attention.count`, `sessions.list`, declared in `reads`), then `synap_promote_cell_to_renderer` with `profileSlug: "post"` and `slot: "dashboard"`. On a kind with a lifecycle the cell fills the Dashboard tab and the Pipeline tab stays the board. A board drawn from a playbook reads `flow.of`.
- **References**: block shapes and layouts in `system/synap-ui/bento-layouts` and `system/synap-ui/bento-recipes`; view configs in `system/synap-ui/view-types`; embed grammar in `system/synap/document-embeds`; the design of a screen in `synap-design`.

---

## Cell authoring: the frame, the recipe, the bridge

A generated cell is drawn in a sandboxed frame (ViewFrame). Make one only when no catalog cell or view type (table, kanban, list, chart) covers the needed chart type, 3D layout, map, or bespoke UI. Which body to make in the first place: "Which body" above.

### When to Use ViewFrame

| Situation                                                                                                                  | Action                        |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| An existing cell or view type covers the need: check `synap_list_cells` first (a funnel and most charts are catalog cells) | Use the existing cell or view |
| The catalog lacks the visual unit (a 3D scene, a bespoke map or layout, a chart it does not list)                          | Generate a ViewFrame cell     |

A report, a summary or a page to share is not a cell: write it as a Document, then generate its HTML artifact from it (`synap_create_document` type `html`).

### Default vs. generated — never the reflex, always the explicit ask

Every kind already renders as a familiar, kind-shaped card — its built-in `entity-card` (small block) / `entity-detail` (full page) / `entity-profile` (dashboard) renderer. That built-in is the DEFAULT for everyone, including brand-new user-defined kinds (which get an automatic card built from the schema — no generation needed). **Never generate a frame renderer as a kind's default presentation.** Generate one ONLY when the user explicitly asks for a custom look — a specific chart type, a redesigned card, a bespoke layout — and bind it PER KIND (one profile's one renderer slot), never as a blanket replacement for every kind. The sandbox's egress holes (see Security below) are still open, so treat "generate a view/card" as a deliberate, scoped request, not something to reach for by default.

After binding, tell the user where the result lives: **"⋯ → Customize display"** on that kind's page (Renderer Studio itself now lives in Builder mode / Settings, not a designer mode you build). That is the one place a human reverts it or picks something else — never invent a second, agent-only way to switch it back.

### What ViewFrame Is

- A sandboxed iframe that renders **one ES module** that default-exports a React component
- Keep generated cells self-contained. The frame never loads code from the network (no CDN, no esm.sh): React and the shared kit come from the host, and any other library has to be bundled into the cell's own source.
- The host injects a `SynapWidget` bridge for data access and shell actions
- Security: `sandbox="allow-scripts allow-modals"` — no `allow-popups`, no `allow-same-origin`, no cookies, no pod token

### Authoring contract

A ViewFrame cell is **one self-contained ES module** (inline in `rendererSource`):

- The module **default-exports a React component function**: the frame draws that and nothing else. For plain inline script, write an HTML page instead (below).
- **Plain JavaScript only.** Nothing compiles a stored cell, so JSX and TypeScript do not run: use `createElement`, or build the source first (`synap cell build <entry>`). Start from "A complete cell" below.
- Every name you use is imported or defined in the source. The frame gives `SynapWidget` (also `synap`) and the browser's own names: no `render`, no `navigate`, no ready-made `Card` or `Button`.
- The only bare imports that resolve are the ones the host provides: `react`, `react-dom`, `react-dom/client`, `react/jsx-runtime`, `react/jsx-dev-runtime` and `@synap/kit` (see "What the frame provides" below). Any other bare import (`recharts`, `d3`, `three`, …) fails in the frame.
- **No `import` of local files and no `import` from a URL.** A third-party library must be bundled into the source before you define the cell (`synap cell build <entry> --bundle-deps`), never fetched at runtime.
- Leave `deps` out (or `{}`). A cell that declares runtime `deps`, names `esm.sh`, imports anything the host does not provide, loads code or a stylesheet from the network, is not JavaScript, has no component as its default export, or draws with a name nobody defines is **refused when you define it** (`synap_create_cell`, `POST /cells/define`): nothing is saved or proposed, and the error names the line and the fix.
- When a cell is proposed, a person approves **exactly the content** the proposal holds: its source, its mechanism, its `deps` and its egress. Changing any of them needs a new approval: define the cell again, or revise the pending proposal. The stored cell records the fingerprint of the content it holds. When the cell already has websites a person allowed, a reviewed change keeps them (the review says which); a change made at once loses them.
- Advice on colour (raw hex instead of `var(--synap-*)` tokens) and accessibility (an image with no `alt`, a clickable `div`) comes back as `advice` with the reply. It never blocks the cell; fix what it names.
- No `<script src>`, no CDN stylesheet, no web font link: the frame's security policy blocks them. Inline `<style>` tags or CSS-in-JS only. Fonts and colours come from the host's tokens (`@synap/kit`).
- An **HTML page** (a source that opens with `<`) is drawn as a page, not a module: it gets **no host modules**, so it can run inline script only and cannot `import` anything, not even `react`. To use React or `@synap/kit`, write the cell as an ES module that default-exports a component.
- Write the cell for the web and desktop frame. The phone (Relay) runs an ES-module cell bound as a kind's `detail` renderer, on that thing's page, with the same `SynapWidget` bridge (queries and the governed writes: `create_entity`, `update_entity`, `delete_entity`, `create_relation`, `run_playbook`, `run_capability`; `act` is only for a renderer bundle from Synap); an HTML page, or a cell in another slot, shows the generic page there. The phone frame allows no approved outside host: a cell that needs one renders blank there.

### Define a cell: the one recipe

1. **Check what exists**: `synap_list_cells` (REST `GET /api/hub/widget-definitions`). Define only what is genuinely new; a cell definition is permanent.
2. **Write the source** as an **ES module** that default-exports a React component (drawn in the frame, with the host's React and `@synap/kit`), or as an **HTML page** (a source that opens with `<`: drawn as a page, inline script only, no `import`). You do not pick the mechanism: the pod reads it from the source.
3. **Define it with `synap_create_cell`** (the same `name` again replaces the cell: that is how you edit one) `{ name, rendererSource, reads?, description?, workspaceId?, contentKind?, viewTypes?, placeOn? }`: the agent door. `reads` declares the ops the frame may query (`[{op, params?}]`); any other read is refused. A client without MCP calls the same door over REST, `POST /api/hub/cells/define` (below); both run one write path.
4. **Show it**: `placeOn: { viewId }` adds it to a bento in the same call, `synap_attach_surface` puts it on ONE object, or `synap_promote_cell_to_renderer` binds it as a kind's renderer. Until it is placed, attached or bound it shows nowhere. In pod admin, a cell or page put in an object's `detail` slot, or bound as its kind's `detail`, IS that object's page: it gets the whole view, with no header, facts or padding around it, and nothing to declare for that. So write it as a full page (its own title, its own margins, one that scrolls), never as a section between the fields; keep its bottom-right corner free for the host's button to the normal version. A page opened for another object (`/open/<kind>/<id>?subject=<kind>:<id>`) finds that object in `context.filters.subject` (`{ kind, id, title? }`). For one object, attach it; the per-object renderer targets below are still accepted:

   | Target                        | Call                                                                              | Slots                                 |
   | ----------------------------- | --------------------------------------------------------------------------------- | ------------------------------------- |
   | a kind's records (every deal) | `{ profileSlug: "deal", slot, cellKey }` (or `target: { kind: "profile", slug }`) | `card`, `detail`, `list`, `dashboard` |
   | one capability's page         | `{ target: { kind: "capability", id }, slot, cellKey }`                           | `detail`, `dashboard`                 |
   | one playbook's page           | `{ target: { kind: "playbook", id }, slot: "detail", cellKey }`                   | `detail`                              |
   | one view's page               | `{ target: { kind: "view", id }, slot: "detail", cellKey }`                       | `detail`                              |

   `scope`: `workspace` (default, needs `workspaceId`) = in that space only; `pod` = everywhere (for one object: its own page, the usual choice); `user` = only you (not for a capability). A playbook's page travels when its space is exported or published, if its cell was made in that space. The cell must exist (yours from `synap_create_cell` may still be pending: bind the `typeKey` its reply returns, in the same breath; an accented name is folded, `Page cédant` -> `generated:page-cedant`). `clear: true` (no `cellKey`) unbinds the slot. An applied bind replies `nowBound`, what the page shows now; an agent's bind is a proposal.

5. An agent's define is made at once or proposed, as this pod's settings say: read `status`. `"proposed"` is success too: pass on `reviewUrl`, never retry. With `placeOn`, `placement` says when the cell is made and only its tile waits.

### The same door over REST: `POST /api/hub/cells/define`

It is idempotent (upserts on typeKey) and pod-global by default (no workspaceId needed). **The permission check (`cell.define`) decides an agent's call**: the cell is made at once (201, `success`) or proposed (202, `status: "proposed"`), as this pod's settings say. Proposed is a normal outcome, not an error: surface `reviewUrl` and keep going. An editor's agent always proposes, as the editor does: only an owner or admin of the space makes a cell live.

```
POST /api/hub/cells/define
Authorization: Bearer {SYNAP_HUB_API_KEY}
Content-Type: application/json

{
  "name": "Deal Stage Funnel",
  "rendererSource": "<!DOCTYPE html>…</html>",
  "typeKey": "deal-stage-funnel",        // optional — derived from name if omitted
  "description": "Funnel chart of deal pipeline stages",  // optional
  "defaultSize": { "w": 8, "h": 6 },    // optional
  "deps": {}                             // optional; leave empty: the frame refuses runtime deps
}
```

**`deps`:** a `deps` map that names anything the host does not provide is refused (400, nothing proposed): the frame loads no runtime dependency. Send `{}` or omit it, and bundle any library into `rendererSource` instead.

**`workspaceId` is intentionally omitted** — cells defined without it are pod-global (`workspaceId IS NULL`), visible in every workspace the user owns. Pass `workspaceId` only when you explicitly want a cell scoped to a single workspace.

Response: `{ "success": true, "typeKey": "generated:deal-stage-funnel" }`

The typeKey is auto-prefixed `generated:` when not explicitly provided.

**List cells (all pod-global + optionally workspace-specific):**

```
GET /api/hub/cells                         — pod-global only
GET /api/hub/cells?workspaceId={id}        — pod-global + workspace-scoped
Authorization: Bearer {SYNAP_HUB_API_KEY}
```

**Delete a cell:**

```
DELETE /api/hub/cells/{typeKey}            — pod-global row
DELETE /api/hub/cells/{typeKey}?workspaceId={id}  — workspace-scoped row
Authorization: Bearer {SYNAP_HUB_API_KEY}
```

**Open the cell in the browser (deep link):**

```
synap://open/cell/{typeKey}
```

The browser receives this deep link, looks the typeKey up in the cell registry (which polls `widget_definitions` every 10s), and opens it as a side panel tab with the cell's registered `meta.name` as the tab title.

> **Note:** `POST /api/hub/widget-definitions` (tRPC path) still works but is the internal/admin path. Use `POST /api/hub/cells/define` for all agent-generated cells.

### CLI commands (when running as Claude Code or another terminal agent)

```bash
# Build a multi-file cell source into a single ES module bundle.
# --bundle-deps inlines every third-party library (only react and react-dom
# stay external, the host provides them). Always pass it: without it the CLI
# leaves libraries external and the frame refuses the cell.
synap cell build <entry> --out ./dist/my-chart.js --bundle-deps

# Push a built cell to the pod (no --deps: the bundle has none)
synap cell define \
  --name "My Chart" \
  --file ./dist/my-chart.js \
  [--type-key my-chart] \
  [--workspace <id>]

# Document operations
synap doc create --title "Q2 Report" --file ./report.md
synap doc update <docId> --replace "ships Friday" --with "ships Monday"  # one passage
synap doc update <docId> --file ./updated-report.md   # whole rewrite: an agent's is reviewed

# Arrange cells on an existing bento view
echo '[{"key":"generated:my-chart","x":0,"y":0,"w":8,"h":6}]' | synap view arrange <viewId>
```

### The SynapWidget Bridge (inside the iframe)

`window.SynapWidget` is injected automatically — do NOT import or `<script>` it.

#### Queries (read-only, always approved)

```js
// In a component: inside useEffect. In an HTML page: inside SynapWidget.onInit.
// List entities
const deals = await SynapWidget.query("entities.list", {
  profileSlug: "deal",
  limit: 200,
});

// Get a single entity
const entity = await SynapWidget.query("entities.get", { id: "uuid" });

// List views
const views = await SynapWidget.query("views.list", {});

// List profiles
const profiles = await SynapWidget.query("profiles.list", {});
```

To know what the cell is opened on, ask for its config and context once, `SynapWidget.onInit((config, context) => …)`: in a component, inside `useEffect`, and keep the answer in state. `context` holds `{ workspaceId, viewId?, entityId?, sdkVersion }`. (An older cell's one object, `({ config, context }) =>`, gets the same values.)

All `query()` calls return a Promise. Entity shape: `{ id, title, profileSlug, properties, createdAt, … }`.

#### Every read op

<!-- generated:frame-read-ops:start (scripts/docs/gen-reference.ts, from CELL_BRIDGE_READ_OPS and CELL_BRIDGE_CONTRACT_VERSION; do not edit, run `pnpm docs:reference`) -->

Frame contract 80. Every op a frame may declare in `reads` and ask with `window.synap.query(op, params)`, with the params it may carry. The host drops any other param and stamps the space and project itself.

- `entities.list`: `profileSlug`, `facetSlug`, `includeDescendants`, `limit`, `offset`
- `entities.count`: `profileSlug`, `facetSlug`, `includeDescendants`, `createdAfter`, `statuses`, `statusCategories`
- `entities.aggregate`: `profileSlug`, `field`, `fn`, `statuses`, `dateField`, `windowDays`, `trackId`
- `entities.get`: `id`, `ids`
- `views.list`: `type`, `profileSlug`, `limit`, `offset`
- `profiles.list`: `creatableOnly`
- `lifecycle.board`: `profileSlug`, `trackId`, `windowDays`, `firstN`, `column`, `cursor`, `limit`, `workedBy`, `search`
- `flow.of`: `profileSlug`, `profileSlugs`, `trackId`, `windowDays`, `firstN`, `properties`
- `lifecycle.throughput`: `profileSlug`, `trackId`, `bucket`, `count`
- `attention.needsYou`: `profileSlug`, `profileSlugs`, `trackId`, `limit`
- `attention.count`: `profileSlug`, `trackId`
- `sessions.list`: `profileSlug`, `entityId`, `status`, `kind`, `limit`
- `lifecycle.home`: no params
- `lifecycle.moving`: `limit`
- `documents.get`: `documentId`, `format`
- `comments.threads`: `state`
- `lens.page`: `since`
- `sessions.get`: `id`
- `sessions.ask`: `id`, `slot`
- `sessions.openAsks`: `limit`
- `proposals.get`: `id`
- `playbook.process`: `playbookId`, `playbookIds`
- `playbook.scorecard`: `playbookId`
- `project.pillars`: `id`
- `views.get`: `id`
- `views.execute`: `id`, `limit`, `offset`, `search`, `statuses`
- `profiles.get`: `identifier`, `fill`
- `propertyDefs.list`: `profileId`
- `lifecycle.get`: `profileSlug`
- `graph.of`: `id`, `ids`, `direction`, `type`, `limit`, `offset`
- `automations.list`: `status`, `limit`, `offset`
- `automations.runs`: `automationId`, `automationIds`, `limit`
- `playbooks.list`: `status`, `limit`, `cursor`, `params`
- `surfaces.of`: `kind`, `id`
- `connections.list`: no params
- `capabilities.list`: `limit`
- `playbooks.get`: `id`
- `automations.get`: `id`
- `automations.run`: `id`
- `capabilities.get`: `id`
- `space.health`: no params
- `pod.forecasts`: no params
- `pod.health`: `section`
- `kinds.map`: no params
- `data.map`: `kind`, `limit`, `offset`, `space`
- `engine.map`: no params
- `data.kinds`: `space`
- `data.spaces`: no params
- `graph.skeleton`: `version`
- `work.graph`: `trackId`
- `find.things`: `query`, `catalogs`, `limit`
- `search.records`: `query`, `collections`, `entityTypes`, `viewTypes`, `limit`, `prefix`
- `entities.recent`: `profileSlug`, `limit`
- `commands.list`: `limit`
- `query.understand`: `query`
- `palette.search`: `query`, `kinds`, `viewTypes`, `limit`
- `palette.route`: `query`, `anchorKind`, `anchorId`
- `sendLine.preview`: `targetKind`, `targetId`
- `intelligence.commands`: `limit`
- `ask.answer`: `query`, `limit`
- `relations.from`: `sourceIds`, `type`, `limit`, `offset`
- `relations.types`: no params
- `relations.members`: `id`, `type`, `limit`, `offset`
- `events.window`: `from`, `to`, `subjectIds`, `sessionId`, `types`, `subjectTypes`, `cursor`, `limit`
- `entities.window`: `from`, `to`, `statusCategories`, `timeZone`, `limit`
- `chat.channel`: `channelId`, `includeContext`, `includePlace`, `includeBranches`
- `chat.messages`: `channelId`, `cursor`, `limit`
- `chat.members`: `channelId`
- `chat.mentionables`: `channelId`, `query`, `kinds`, `limit`
- `chat.search`: `channelId`, `query`, `limit`
- `sessions.room`: `channelId`
- `chat.reactions`: `messageIds`
- `chat.branches`: `channelId`
- `chat.pins`: `channelId`
- `chat.proposals`: `channelId`, `status`, `limit`
- `chat.slashables`: `limit`
- `users.me`: no params
- `files.image`: `id`, `large`
- `sessions.outputs`: `id`
- `chat.memberCandidates`: `channelId`
- `attention.needsYouCount`: no params
- `resources.recentOpened`: `limit`, `kinds`
- `launcher.get`: no params
- `cellInstances.get`: `id`
- `page.read`: `documentId`, `op`, `params`
- `source.live`: `provider`, `kind`, `parentId`, `cursor`
- `source.image`: `provider`, `kind`, `parentId`, `id`
- `slides.get`: `documentId`
- `documents.picture`: `documentId`, `theme`
- `pageLayout.get`: `documentId`
- `documents.image`: `src`, `documentId`, `load`

<!-- generated:frame-read-ops:end -->

**A live source** (`source.live`, frame contract 62): a service that may be shown but never kept. `provider` is the service's key and `kind` the source's kind (`record.playlist`); `parentId` lists the items of one record; `cursor` is the previous answer's `nextCursor`. The answer is `{ status: "ok", items: [{ id, title, url, image, fields }], nextCursor }`, `{ status: "not_connected" }`, `{ status: "paused" }` or `{ status: "failed", failure: { errorClass, remedy, retryAt } }`: draw each one, a failure is never an empty list. Name both reads in `reads`. They answer the signed-in person only, never an agent or a key; a published page carries none of it. `source.image` (the same `provider`, `kind` and `parentId`, and the item's `id`) answers one listed item's picture as `{ status: "ok", mimeType, base64 }`: draw it as a `blob:` image. Read only the pictures on screen, and one per different `image` address: each read counts against the frame's budget. When it is `not_connected`, ask the host to connect it, from a click in a module cell: `window.SynapView.bridge.openSurface({ kind: "connect-source", sourceKind: "record.playlist", provider })`.

The relations of a thing are a read too, never a copy baked into the page: `graph.of` answers an entity's relations (`id` required; `direction` `source`, `target` or `both`, the default; `type` one relation type; `limit` at most 100).

#### Intent reads (a kind's pipeline, goal, needs-you, sessions)

The same reads a kind's own page makes, so a frame can be that kind's dashboard. The host stamps the lens (the active space and project); a `workspaceId` / `projectId` you pass is ignored. `trackId` narrows to one goal.

| Operation              | Params                                                                                                                    | Returns                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `lifecycle.board`      | `profileSlug` (required), `trackId`, `windowDays`, `firstN`, `column` + `cursor`, `limit`, `workedBy`                     | `{ lifecycle: { profileSlug, property, options }, columns: [{ key, category, count, stuck, items: [{ id, name, status, since, stuck, workedBy? }] }], live, total, doneWindowed, lostWindowed, suggestedShape, window, nextCursor }`                                                                                                                         |
| `flow.of`              | `profileSlug` (a kind or a role, required), `trackId`, `windowDays`, `firstN` (cards per state, at most 50), `properties` | `{ profileSlug, profileKind, states: [{ key, label, category, owners: [{ playbookId, playbookName, stageKey, stageName }], count, stuck, cards: [{ id, name, since, stuck, workedBy, next }] }], unclassified, flows, totals, window, withheld }`: the states in declared order with the playbook stage that owns each. Draw a board from a playbook from it |
| `lifecycle.throughput` | `profileSlug`, `trackId`, `bucket` (`day` · `week` · `month`), `count`                                                    | `{ bucket, since, buckets: [{ bucketStart, done, lost }] }`, oldest first, zeros included                                                                                                                                                                                                                                                                    |
| `attention.needsYou`   | `profileSlug`, `trackId`, `limit`                                                                                         | `{ signals: [{ id, kind, title, count, occurredAt, target }] }`                                                                                                                                                                                                                                                                                              |
| `attention.count`      | `profileSlug`, `trackId`                                                                                                  | `{ needsYou, decisions, blocked, review, captures, truncated, … }`                                                                                                                                                                                                                                                                                           |
| `sessions.list`        | `profileSlug` (its things) or `entityId` (one thing), `status`, `kind` (default `work`), `limit`                          | `[{ id, title, goal, status, currentStage, progress, startedAt, … }]`                                                                                                                                                                                                                                                                                        |

**Several kinds, playbooks or objects in one read** (frame contract 8, ids from 30): `flow.of` and `attention.needsYou` take `profileSlugs` instead of `profileSlug`, `playbook.process` takes `playbookIds` instead of `playbookId`, `entities.get` and `graph.of` take `ids` instead of `id`, `automations.runs` takes `automationIds` instead of `automationId`: an array of at most 50 keys (never both forms at once). A board of cards, or a map's failing automations, is one read, not one per item. The answer is `{ items: [{ key, status: "ok", answer } | { key, status: "not_found" } | { key, status: "unavailable", code, error }] }`, one item per key in the order asked; a failed key never fails the others. One read counts once against the frame's budget (240 reads a minute per surface), so a map of many kinds stays far under it.

**On a project** (the host names a project as its lens): `entities.list`, `views.list`, `flow.of`, `attention.needsYou`, `automations.list`, `automations.runs`, `playbooks.list`, `surfaces.of`, `connections.list`, `capabilities.list` and `space.health` read every space of the project you can read and answer `{ projectId, spaces: [{ workspaceId, name, status: "ok", answer } | { workspaceId, name, status: "unavailable", error }], omitted }`, each `answer` the op's own one-space answer (a batch answer for a batch read), `name` the space's name (null when it could not be named). `playbook.process` reads the playbook by id, in its own space. `window.synap.open("workspace", id)` opens one of those spaces.

**A space's health** (frame contract 10): `space.health` (no params, one space: refused in no space) answers the findings `synap_diagnose` lists for the space, so a map judges a space the server's way instead of its own: `{ workspaceId, name, derivedAt, tiers: { error, warn, info }, ignoredTiers, unjudged: { missing, cannot_tell }, checks: [{ id, status, reason, notes, findings: [{ key, tier, what, evidence: [{ kind, id, name, note }], evidenceTotal, fix, recent }], total }], ignored: [{ key, check, tier, what, reason }], ignoredTotal, shed }`. A check's `status` is `ok`, `findings`, `missing` (the space declares nothing for it), `cannot_tell` (capped or withheld: not "none") or `unavailable` (its read failed, `reason` says why); a failed read of the whole space is an error, never "no issues". `unjudged` counts the checks that could not judge (`missing`, `cannot_tell`): draw "0 warnings" beside "3 not judged", never alone; a pod older than the field leaves it out.

```js
const board = await SynapWidget.query("lifecycle.board", {
  profileSlug: "post",
  firstN: 5,
});
if (board?.error) return showError(board.error); // 404 = unknown kind, 412 = no lifecycle
const month = await SynapWidget.query("lifecycle.throughput", {
  profileSlug: "post",
  bucket: "month",
  count: 1,
});
```

A board drawn from a playbook, in an HTML page (`window.synap.query`, the same ops): one column per state, in declared order, headed by the stage that owns it.

```html
<div id="board"></div>
<script>
  window.synap.query("flow.of", { profileSlug: "deal", firstN: 5 }).then(
    (flow) => {
      document.getElementById("board").replaceChildren(
        ...flow.states.map((state) => {
          const col = document.createElement("section");
          const owner = state.owners[0];
          col.append(
            Object.assign(document.createElement("h3"), {
              textContent: `${state.label} · ${state.count}`,
            }),
            Object.assign(document.createElement("p"), {
              textContent: owner ? owner.stageName : "",
            }),
            ...state.cards.map((card) =>
              Object.assign(document.createElement("div"), {
                textContent: card.name ?? "",
              })
            )
          );
          return col;
        })
      );
    },
    (err) => {
      document.getElementById("board").textContent = err.message; // a failure, never an empty board
    }
  );
</script>
```

A failed read returns `{ error }`. Show it as a failure, never as an empty board. From frame contract 36 a refusal the pod typed also carries its `code` (on the rejected Error as `code` and `data.code`): `NOT_FOUND`, `FORBIDDEN` or `BAD_REQUEST` mean the object is not this viewer's to see (draw the card's hidden state); `FRAME_READ_UNDECLARED` means the cell did not declare the read: a broken cell, shown as a failure, never hidden. From frame contract 79 a failed read the person can act on is typed too: `UNAUTHORIZED` (signed out), `TOO_MANY_REQUESTS` (too many reads at once), `UNREACHABLE` (the pod did not answer): say which, with a retry. A write never carries these three: no code on a write means it is not known whether it was saved. No code on a read: any other failure, with a retry. Moves still go through the cell's `update_entity` (the lifecycle property), so the status door and governance apply.

#### Work reads (a view per type of work)

A view per type of work (its state and plan, the work running now, what finished and what it showed, how the week went against the intent) reads ONE object by its id, the same read that object's own page makes. Each answers what this viewer may read; an object they cannot see is an error, never an empty answer. The id is a param; the space is not (the host still stamps it on the other reads).

Every cell reads what a session is, where it stands and how much it waits on. Its words (its room's messages, a question's answer, a request) are for Synap's own renderers: elsewhere `room` and `gates` read `unavailable`, `userMustDecide` and `openRoomQuestions` give their `total` with no items, and a slot comes without its `answer`.

| Operation            | Params                     | Returns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sessions.get`       | `id` (a session, required) | `{ continuation: { session: { id, displayTitle, goal, status, statusLabel, currentStage, progress }, nextMove, userMustDecide, openRoomQuestions, blockedBy, waitingOn, workUnits, room, gates, live, stageRuns }, outcomes: { status, counts: { met, total }, outcomes: [{ key, label, kind, owner, met, retired, state }], inputs: [{ key, label, need, open, answered, blocksOutcomeKey }] }, cost, process: { status, playbookId, stages } }`: what the session must yield (criteria are outcomes of kind `fact`), what it waits on from the person, its next move; `process` (frame contract 43) is the playbook its run follows and its steps in order, as the session started them (`stages: []` = it follows none). `outcomes.status` or `process.status: "unavailable"` = not read, not empty |
| `sessions.ask`       | `id`, `slot` (required)    | `{ title, status, viewerRole, participants, expectedOutputs }`: ONE question of a session (`slot` its key or label, as `:::synap-ask` names it), its stored slot with its answer and key, the asker and the viewer's role; draw it with `askEmbedRead`. A session or slot the viewer cannot read is an error, never empty                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `proposals.get`      | `id` (a request, required) | `{ id, status, heading, title, askedBy, createdAt, revision, decidedBy, decidedAt, viewerCanReview, viewerCanReviewReason, needsInput }`: ONE request (frame contract 36), drawn with `proposalEmbedRead`, never its payload; `decidedBy` is a display name (never an id or email), null while undecided. Approve and Reject: block actions `approve-proposal` (bound to `revision`), `reject-proposal`. NOT_FOUND when not the viewer's to see. Synap bundles only                                                                                                                                                                                                                                                                                                                                    |
| `playbook.process`   | `playbookId` (required)    | `{ playbook, when, steps, checks: { criteria, gates }, moves, needs, skills, runs: { counts, recent }, health, unavailable }`: the playbook seen whole. A part named in `unavailable` was not read                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `playbook.scorecard` | `playbookId` (required)    | `{ runs: { total, closed, evaluated, reopened, instantiated, attached }, escalations, overrides, criteria: [{ key, statement, required, sessions, passed, failed, unmeasured, passRate, overrides }] }`: how this viewer's runs of it went. `passRate: null` = nothing measured, not 0                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `project.pillars`    | `id` (a project, required) | `{ mainGoal, pillars, rootHealth }`: where the project stands, space by space. A part that could not be read is `{ status: "unavailable" }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

#### Open an object

One call, in a module cell and in an HTML page alike: `window.synap.open(kind, id)`. A cell knows no address: no pod URL reaches the frame. To open a session, an entity, a document, a saved view, a playbook, a goal (`track`) or a proposal, ask the host by kind and id; it opens the object where it opens everywhere (the console's page, the app's route). Nothing comes back. Call it from a click: without one the host may ignore it. `window.synap.opens` lists the kinds; a kind's own page opens by its slug, `open("kind", "deal")`, and another cell by its key, `open("cell", "generated:weekly-pulse")`. In a component: `onClick: () => window.synap.open("entity", id)`.

```html
<button id="open">Open the session</button>
<script>
  document
    .getElementById("open")
    .addEventListener("click", () => window.synap.open("session", sessionId));
  // window.synap.opens lists the kinds a page may open.
</script>
```

#### Tokens in an HTML page

The host writes its design tokens into the frame before the page: every `--synap-*` variable, at the value the reader's theme gives it (light, dark, a theme). Draw with `var(--synap-…)` and the page follows the reader's theme; never copy token values into the page, and never link a stylesheet (the frame loads nothing from the network). Your own styles still win where you set them.

#### Mutations (governance-gated — return `{ status: "approved" | "proposed" | "denied" }`)

```js
// Create an entity
const result = await SynapWidget.mutate("create_entity", {
  profileSlug: "task",
  title: "Follow up",
  properties: { status: "todo" },
});
// result.status === "approved" → result.id is the new entity id
// result.status === "proposed" → result.proposalId, result.reviewUrl

// Update an entity
await SynapWidget.mutate("update_entity", {
  id: "uuid",
  properties: { status: "done" },
});

// Delete an entity (always proposed for agent-generated cells)
await SynapWidget.mutate("delete_entity", { id: "uuid" });

// Create a relation
await SynapWidget.mutate("create_relation", {
  sourceEntityId: "uuid-a",
  targetEntityId: "uuid-b",
  type: "relates_to",
});
```

**Always check `result.status`.** `"proposed"` is not an error — surface `result.reviewUrl` to the user.

#### Shell actions

```js
SynapWidget.resize(document.body.scrollHeight); // resize the iframe to content height

// Subscribe to live entity changes
SynapWidget.subscribe("entity:changed", ({ entityId }) => {
  // re-fetch and re-render when any entity in the pod changes
});
```

### What the frame provides

The host hands every frame these modules from its own bundle, with no network:

- `react`, `react-dom`, `react-dom/client`, `react/jsx-runtime`, `react/jsx-dev-runtime`: one React 19 build, the host's.
- `@synap/kit`: the shared components and helpers a space package is built against. It exports exactly these names, and nothing else: `LensPageView`, `SYNAP_CHANGED_EVENT`, `SpatialAppHeader`, `SpatialButton`, `SpatialPageFrame`, `ServiceMark`, `UnitMark`, `encodeActivityScope`, `encodeLensScope`, `humanizeToken`, `installFrameBridge`, `lensActivityScope`, `resolveActionLabel`, `resolveDestinationLabel`, `resolveObjectNoun`, `resolveStatusLabel`, `resolveUnitState`, `useLensPageClock`, `useLensPageModelOf`. Do not import a name that is not in this list. The text fields `SpatialInput` and `SpatialTextarea` join it with the kit of January 2027: on an older pod a cell that imports them does not open.
- `window.SynapWidget`: the data and shell bridge (below). Data reaches the cell only through it.

A charting, map or 3D library is not provided. Draw with plain SVG or canvas in the cell's own source, or bundle the library at build time with `synap cell build --bundle-deps`. Never name `recharts`, `d3` or any other package in `deps`.

### The tokens a frame receives

The host hands every frame its own `--synap-*` values in the reader's theme (and the project's brand over them). Draw with these names; each one exists in every theme:

| Role                                   | Token                                                                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Page surface (the host paints it)      | `--synap-background`                                                                                                           |
| A card or inset on the page            | `--synap-background-surface`                                                                                                   |
| A hover wash                           | `--synap-background-hover`                                                                                                     |
| Text                                   | `--synap-color`                                                                                                                |
| Secondary text, labels, axes           | `--synap-muted`                                                                                                                |
| Hairlines, borders                     | `--synap-border-color`                                                                                                         |
| The one accent (selection, a key mark) | `--synap-primary`                                                                                                              |
| A filled button and its text           | `--synap-primary-button`, `--synap-primary-button-text`                                                                        |
| Meaning                                | `--synap-success`, `--synap-warning`, `--synap-error`                                                                          |
| Fonts                                  | `--synap-font-body`, `--synap-font-heading`, `--synap-font-mono`                                                               |
| Radii                                  | `--synap-radius-card` (8px), `--synap-radius-control` (6px), `--synap-radius-chip` (4px)                                       |
| Space (4px steps)                      | `--synap-space-050` (4), `--synap-space-100` (8), `--synap-space-150` (12), `--synap-space-200` (16), `--synap-space-300` (24) |
| Type sizes                             | `--synap-text-xs`, `--synap-text-sm`, `--synap-text-base`, `--synap-text-lg`, `--synap-text-2xl`                               |

The full list is the design-token layer itself (`FRAME_TOKEN_NAMES`, `@synap-core/types/cell-bridge`).

### Building blocks

Copy these into a page's `<style>` and markup. They use only the tokens above and look right on both themes. Plain surface, no background pattern.

```html
<style>
  /* Card frame: one inset on the page surface */
  .card {
    background: var(--synap-background-surface);
    border: 1px solid var(--synap-border-color);
    border-radius: var(--synap-radius-card);
    padding: var(--synap-space-200);
  }
  /* Section header: a title and one quiet line under it */
  .section-head h2 {
    font-family: var(--synap-font-heading);
    font-size: var(--synap-text-lg);
    margin: 0;
  }
  .section-head p {
    color: var(--synap-muted);
    font-size: var(--synap-text-sm);
    margin: var(--synap-space-050) 0 var(--synap-space-150);
  }
  /* Stat tile: a label, a value, a change */
  .stat .label {
    color: var(--synap-muted);
    font-size: var(--synap-text-xs);
  }
  .stat .value {
    font-size: var(--synap-text-2xl);
    font-variant-numeric: tabular-nums;
  }
  .stat .delta.up {
    color: var(--synap-success);
  }
  .stat .delta.down {
    color: var(--synap-error);
  }
  /* The three states every read has */
  .state {
    color: var(--synap-muted);
    font-size: var(--synap-text-sm);
    padding: var(--synap-space-200);
    text-align: center;
  }
  .state.failed {
    color: var(--synap-error);
  }
</style>

<section class="card">
  <header class="section-head">
    <h2>Pipeline</h2>
    <p>Open deals this quarter</p>
  </header>
  <div class="stat">
    <div class="label">Won</div>
    <div class="value">12</div>
    <div class="delta up">+3 this week</div>
  </div>
</section>

<p class="state" aria-busy="true">Loading deals…</p>
<p class="state">No open deals yet.</p>
<p class="state failed" role="alert">Could not load deals: the read failed.</p>
```

Loading, empty and failed are three different states: show the failed one when a read throws, never the empty one.

### A complete cell

Reads, draws, opens a record, changes what it shows, and says so when the read fails. Copy it and change the read and the words. Define it with `reads: [{ "op": "entities.list", "params": { "profileSlug": "task" } }]`.

<!-- example:complete-cell (drawn by apps/pod-admin/app/_lib/object/content/complete-cell-example.dom.test.tsx) -->

```js
import { createElement as h, useEffect, useState } from "react";

const pick = (list) => list[Math.floor(Math.random() * list.length)] ?? null;

export default function RandomTask() {
  // What changes on screen is state: a plain variable never redraws the cell.
  const [read, setRead] = useState({ status: "loading", tasks: [] });
  const [task, setTask] = useState(null);

  const load = async () => {
    setRead({ status: "loading", tasks: [] });
    try {
      const tasks = await SynapWidget.query("entities.list", {
        profileSlug: "task",
        limit: 200,
      });
      setRead({ status: "ready", tasks });
      setTask(pick(tasks));
    } catch (err) {
      // A failed read is not an empty one: say so, never "no tasks".
      setRead({ status: "failed", tasks: [], why: err.message });
    }
  };
  useEffect(() => {
    load();
  }, []);

  const button = (label, onClick) =>
    h("button", { type: "button", onClick }, label);
  let body;
  if (read.status === "loading") body = h("p", null, "Loading tasks…");
  else if (read.status === "failed")
    body = [
      h(
        "p",
        { key: "why", role: "alert" },
        `Could not load tasks: ${read.why}`
      ),
      h("div", { key: "do" }, button("Try again", load)),
    ];
  else if (!task) body = h("p", null, "No tasks yet.");
  else
    body = [
      h("h2", { key: "title" }, task.title),
      h(
        "div",
        { key: "do" },
        button("Open", () => window.synap.open("entity", task.id)),
        button("Draw another", () => setTask(pick(read.tasks)))
      ),
    ];

  return h(
    "main",
    { style: { padding: 16, color: "var(--synap-color)" } },
    body
  );
}
```

### Minimal HTML page

```html
<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      * {
        box-sizing: border-box;
        margin: 0;
      }
      body {
        font-family: var(--synap-font-body, system-ui, sans-serif);
        color: var(--synap-color);
        background: transparent;
        padding: 16px;
      }
    </style>
    <!-- a page gets no host modules: inline script only, no import, no importmap -->
  </head>
  <body>
    <p id="root"></p>
    <script>
      // (config, context); an older page's ({ context }) => works too.
      SynapWidget.onInit(async (config, context) => {
        const root = document.getElementById("root");
        try {
          const items = await SynapWidget.query("entities.list", {
            profileSlug: "deal",
            limit: 200,
          });
          root.textContent = `Loaded ${items.length} deals`;
        } catch (err) {
          // A failed read is not an empty one: say so, never "0 deals".
          root.textContent = `Could not load deals: ${err.message}`;
        }

        SynapWidget.resize(document.body.scrollHeight);
      });
    </script>
  </body>
</html>
```

### Rules

- **In an HTML page, always call `SynapWidget.onInit()`** — the host will not send data until you register this handler. A component is drawn without it.
- **Call `SynapWidget.resize()`** after rendering to prevent clipping.
- **Show a failed read as a failure** — `query()` and `mutate()` can fail: catch the error and render it. Never turn a failure into an empty list (`.catch(() => [])`): "0 deals" would be a lie.
- **Check `result.status` on mutations** — `"proposed"` is governance, not an error; surface `reviewUrl`.
- **The host owns the frame, you own the content: never hard-code a background.** Leave `html` alone and keep `body` `background: transparent`; write `color: var(--synap-color)` on `body`. When your source draws with the tokens, the host paints the reader's surface, text colour and body font behind it (at zero specificity, so any rule you write still wins), in the light and the dark theme alike. A page that paints its own `body` is drawn as it asked, in one theme only.
- **Use only token names the host declares.** A name no host declares has no value in any theme, and the define reply and `synap_inspect_surface` warn about it with the nearest real one. Never `--synap-bg`, `--synap-fg`, `--synap-foreground`, `--synap-text`, `--synap-surface-2`, `--synap-card`, `--synap-font-sans` or `--synap-primary-foreground`.
- **No external fetch, no CDN**: the sandbox loads no code from the network, and all pod data goes through `SynapWidget`. A public website is the one exception, and it is never yours to allow: a person allows the sites a cell reads (https only), when they save the cell themselves in their browser or install its package. A cell you define that fetches a website is refused, with the line; tell the person which site it needs and why.
- **Import only what the host provides** — React and `@synap/kit`, in an ES-module cell (a page imports nothing). Bundle anything else into the source; never declare it in `deps`, never load it from a CDN.

---

---

## Make a board

A whiteboard is a desktop to place things: cards, images, pages, short notes. Make a complex figure as a page or an image first, then place it. Native shapes are only for titles, short notes, status chips and arrows.

**Is a board right?** Yes to think together, map, compare or gather pieces people will move or open. No for many records of one kind (a View), mostly text (a Document), or live numbers.

1. **Say the message.** One sentence a stranger repeats after ten seconds. One piece carries it, the focal point; everything else is smaller, around it.
2. **Pick a layout.** Explain a system: the figure in the centre, sources around it. A process: 4 to 7 steps, left to right. Brainstorm: the question on top, notes grouped below. Plan: columns now, next, later. Compare: equal columns, the recommended one marked. Boxes all alike are a list: change the layout.
3. **Read before you write.** `synap_read_board`, following `nextOffset`. On an existing board use only `synap_place_on_board`: `synap_update_view_content` replaces everything, a person's notes included. Never move, recolour or remove what a person made or kept.
4. **Place the thing itself, never a copy of it.** A record is its live card, a stored page (`document`) is a picture of the page that opens it, an image shows whole, a document shows its text. A view draws when it is a list, grid, gallery, kanban or pipeline; any other type shows a tile that opens it. A page is a door, not a live frame: say so, and never stand in a hand-made picture for it, which goes stale and has one theme.
5. **Group, and let the pod do the sums.** Put pieces that belong together in a `section` with a real title (`options.frameId` places inside it): a text or an HTML strip used as a title holds nothing. Leave out `options.x`/`y` and every size: the pod spaces the pieces and gives each kind a readable size. A straight row, if you must place by hand: the same `y` for every piece.
6. **Design for the opening.** The board opens on its first section, else on all it holds. Keep what must be seen whole within about 1320 x 640. One large title, few sizes, labels of five words at most, text never under 12 px on screen.
7. **Colour has one meaning,** written on the board: at most three plus neutral. On native shapes `fill: "solid"` is a soft tint; never `"semi"`, which turns near black on a dark ground.
8. **Arrows:** at most eight, none crossing, each bound at both ends. More: make a figure.
9. **Read the reply's `layout` and fix it.** It names what covers what, what is cut, too small, or a title that holds nothing, and says how. Pieces you placed and the person has not kept yet, you correct at once; anything else is a proposal. Read again until it is clean.
10. **Look before you hand it over,** dark and light: is the message clear in ten seconds, is anything cut, crossed or covered? If you cannot see it, say "not looked at" and ask the person.

---

## Explain a flow

For "show me how this works": ONE page that plays, the person's moments on top and what works behind them underneath. Not for designing a new flow, listing records, or something one sentence explains.

1. **Write the story first.** One real example, start to finish, in the person's words. Four to seven moments. For each: a name of four words at most ("You approve a plan"), one card with what they see, two short sentences on what happens underneath, four arrows at most.
2. **Check every object behind it** in the pod or the code. Mark each one: works today, or not built yet (dashed, with a legend).
3. **Give each dimension one meaning.** Height is distance from the person: what they see, then the work, then what it draws on. Nesting is belonging: a check sits inside its goal, never a line. Time is movement: the places stay, only what is active changes. Arrows are only for what happens now.
4. **Package.** At most 3 layers and 3 to 5 groups in each, under plain headings. Never a flat grid of equal boxes. What sleeps is dimmed, not removed.
5. **Draw it as an HTML page** (`system/surfaces/html`). One accent colour means "now", and green only means "true". Colours and fonts from the `--synap-*` tokens. Text of 14 px or more; the whole stage fits one 1440 x 900 screen. It plays once by itself, any click stops it, and with reduced motion it does not play. On a phone the layers stack.
6. **For someone outside,** use everyday words first and the technical word once, small. One idea per screen, and the person clicks Next. Say what is not finished yet.
7. **Look at every moment** in a browser, light and dark: no label over text, no arrow through text, no sideways scroll. Cover all but the top layer: is the story still clear? If a stranger would say "many boxes", cut.
8. **Hand it over** attached to the object it explains. Improve that page later; never make a second one.
