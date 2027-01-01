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
