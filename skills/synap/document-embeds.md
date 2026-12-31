## Document embeds — live entities/views/cells inside markdown

Documents (`type: "markdown"`) can embed **live, rendering** Synap objects inline, not
just links. The browser's markdown engine parses a small set of remark **container
directives** and swaps them for real components — an entity card, a view, or a cell
— wherever they appear in the prose.

**Two grammars, one per job.** A `:::synap-*` directive EMBEDS a live object as a
block (a card, a view, a chart). A `[[kind:id|label]]` marker (`inline-patterns.md`)
NAMES a record inline, as a chip, inside a sentence. Documents use both, and so
does a message in a Synap room (**In a room**, under Rules). A reply outside Synap
uses markers only.

### Before you write: connected, not only structured

Headings and tables make a document structured; these make it connected. Check
each before a report, a brief or notes:

- **Every record is named with a marker** (`[[entity:<id>|<name>]]`), never a
  raw id or an 8-character short id in the text.
- **A record the reader must see** is a `:::synap-entity` card.
- **A number you measured** is a snapshot `synap-cell` (a chart with `data` +
  `capturedAt`, below), not a figure pasted into prose.
- **An open choice for the person** is a `:::synap-ask` block, never a prose
  question or a table of questions.
- **A decision taken** is a `decision` entity: capture it first
  (`synap_capture`), then name it with a marker using the id the receipt
  returns. A decision written only as prose cannot be found, linked or revisited.
- **After the write**, read `diagnostics` on the receipt and fix what it names.

### Syntax

<!-- brief:start -->

A container directive: three colons, the directive name, `{attrs}` on the opening
line, three colons alone on the closing line. **Attributes are references only**
(ids and keys). A cell's settings go in an optional ` ```json ` block, the FIRST
thing inside the directive; optional markdown after it is the **fallback** a
reader shows when the object cannot be drawn (relay, exports, other agents).

````
:::synap-entity{id="ent_abc123"}
:::

:::synap-cell{cellKey="chart-bar"}
```json
{"profileSlug":"task","groupBy":"status","label":"Tasks by status","data":[{"label":"Review","value":7},{"label":"Done","value":4}],"capturedAt":"2026-09-25T10:00:00Z"}
```

Most open tasks sit in Review.
:::
````

A chart in a document is a **snapshot by default**: `data` (the numbers you
read) + `capturedAt`, with the query keys kept so a reader can "Make live".
Omit `data` only for a dashboard-style live chart.

| Directive      | Required attrs                | Body                                  | Renders                                           |
| -------------- | ----------------------------- | ------------------------------------- | ------------------------------------------------- |
| `synap-entity` | `id` (entity UUID)            | optional fallback                     | Compact entity card (`__entity-block` cell)       |
| `synap-view`   | `viewId` (view UUID)          | optional fallback                     | Embedded, read-only view (`__embedded-view` cell) |
| `synap-cell`   | `instanceId` **OR** `cellKey` | optional ` ```json ` props + fallback | A persisted cell instance, or an inline cell      |

Name a record inline with a marker: `[[entity:<id>|<label>]]`, `[[view:<id>|<label>]]`.
Only real IDs from prior tool results — never invent one. In a Synap room
message, embed a view, a chart cell or an entity card when it helps the person
see or decide: one or two, the smallest that answers. A whiteboard or a bento
stays a marker. Never paste data a view could show.

<!-- brief:end -->

For `synap-cell`: an explicit `instanceId` always wins if present — it renders a
persisted cell instance from `/api/hub/cell-instances`. Otherwise `cellKey` names
the cell type and the ` ```json ` block is its config.

The props block is plain JSON, so it needs no special quoting: apostrophes,
quotes, braces and `:::` inside a JSON string are all safe. It must be a JSON
OBJECT, and the directive must be CLOSED with its own `:::` line (an unclosed
directive swallows what follows). Keep the finding itself in the prose AFTER the
embed; the fallback is a short, qualitative description of the object, not the
place for numbers that go stale.

### Asking the person: a `synap-ask` block, not a prose question

To ask about a passage someone else wrote, comment on it (`synap_post_message` `comment.anchor`, kind `question`); to ask in your own document, use an ask block.

When the document needs the person's decision or input, embed an ASK instead of writing the question in prose ("Which option do you prefer?" under "Open questions"). The block files a real question on YOUR focus session (start one first: `synap_start_session`) and the document keeps a live card the person answers in one tap, on the phone, in the app or in the browser. A prose question can only be answered by typing somewhere else.

A definition is a ```json block FIRST in the directive (`ask` plus an optional `key` slug and `label`), then the question as the fallback prose that exports and old readers show. Shapes and every mode: `synap_load_skill("system/synap/asks")`.

````
:::synap-ask
```json
{"key":"ship-today","label":"Ship today?","ask":{"mode":"confirm","prompt":"Ship the change today?","yes":{"description":"Goes live at 9:00","recommended":true},"no":{"description":"Stays in review"}}}
```

Ship the change today?
:::

:::synap-ask
```json
{"key":"database","label":"Which database?","ask":{"mode":"choose","options":[{"label":"PostgreSQL","recommended":true,"description":"Already in the pod"},{"label":"SQLite","description":"One more thing to run"}]}}
```

Which database should the service use?
:::
````

On write the pod rewrites each definition to its reference form (`sessionId` + `slot`); the answer comes back on your session like any ask (`synap_wait_for_answer`, or the session room). Only `synap_create_document` (without `attachTo`) and `synap_update_document` file a question; every other door (a surface or `attachTo`, an entity body, a capture, a plan step) refuses a definition with the fix, so write the question in a document through one of those two, then attach the document where it belongs (`synap_attach_surface`, or `synap_create_document({entityId})` for an entity's body).

- **Use an ask** for one real decision or one missing fact that changes what happens next: a choice between options, a go/no-go, a value only the person has. Mark exactly ONE option `recommended` when you have a view.
- **Do not**: write the question in prose; put many asks in one document (a handful of related questions is a form, one `mode:"form"` ask; more than that is a conversation, not a document); ask something whose answer changes nothing; ask what you can read in the pod (`synap_ask`) or decide by a stated default (name the default in the prose instead).
- A document written WITHOUT a session of yours cannot file the question: the write is refused with the fix.
- After a prose question under a "Questions" or "Decisions" heading with no ask block, the write receipt carries a one-line `nudge`; it is advisory and the write is kept.

### Charts: snapshot or live (decision D2)

A `chart-*` cell draws its data one of two ways, chosen per embed:

- **Snapshot (the default in a document).** `data` holds the numbers, and
  `capturedAt` (ISO date) says when they were taken. The chart then matches
  the sentence written about it forever, and it survives export and offline
  reading. The reader sees "Snapshot · <date>" and can **Make live**.
- **Live.** Leave `data` out: the chart runs its own query (`profileSlug` +
  its settings) each time it is opened. Use it for dashboards and monitoring
  ("what is the state now") or when the user asks for it. A live chart can be
  **Frozen** into a snapshot.

Rules for a snapshot:

- **Only numbers you actually read** (a query you ran, a count a tool
  returned). Never estimate or invent a value. If you have no measured
  numbers, write a live chart and keep exact figures out of the sentence
  beside it.
- **Keep the query keys** (`profileSlug`, `groupBy`, `aggregation`, …) next to
  `data`, so "Make live" reads the same thing.
- **`data` has the chart's shape**, which `synap_list_cells` (placement
  `document`) shows per chart in its example:
  - line / area / profit-loss: `[{"x":"2026-09-01","y":4}]` (x = an ISO date or a number)
  - bar / pie / funnel / radar: `[{"label":"Done","value":12}]`
  - composed: `[{"x":"Sep 1","bar":4,"line":120}]`
  - gauge / ring: one number (a 0–100 % for the default `completion`)
  - scatter: `[{"x":3,"y":1200,"label":"Acme"}]`
  - sankey: `{"nodes":[{"id":"a","label":"web"},{"id":"b","label":"won"}],"links":[{"source":"a","target":"b","value":9}]}`
  - choropleth: `{"FR":12,"US":30}`
- A malformed `data` is shown to the reader as a broken chart with the reason,
  never as an empty one. `chart-live-line` is live only: never give it `data`.
- With a snapshot, the sentence MAY quote a number that is in `data`: they
  cannot drift apart. With a live chart, it may not.

### Diagrams, math and code: fences, not directives

A content LANGUAGE is a fenced block whose source IS the content: ` ```mermaid `
for a diagram, ` ```math ` for a display equation (LaTeX), any other language
for code. It has no props and no fallback, and relay and exports show its
source. `synap_list_cells` (placement `document`) returns these as `fences`,
each with its `aiHint`: read them there rather than from memory. There is no
` ```chart ` fence (a chart is a `synap-cell`), and inline `$…$` math is off.

**Do not write the old attribute form** (`cellProps='{…}'` on the opening line).
Readers still accept it, but an apostrophe in its JSON turns the whole embed into
literal text, and the editor rewrites it into the ` ```json ` form on the next save.

Documents written this way open in the editor and save back byte for byte.
`synap_create_cell` / `POST /api/hub/cells` create a cell **definition** (a new
cell type), not an instance — never embed its id as `instanceId`.

### Rules

- **Only real IDs from prior tool results.** Never invent an entity/view/instance
  ID. Create or look it up first (`synap_create_entity`, `synap_get_entities`,
  `synap_create_view`, `POST /api/hub/cell-instances`), then embed the ID you got
  back.
- **In a room, show it.** A message in a Synap room draws embeds live, so when it
  helps the person see or decide, show a view (`synap-view`), a chart
  (`synap-cell`) or an entity card (`synap-entity`) with its embed. One or two per
  message, the smallest that answers. A whiteboard or a bento stays a link (a
  marker), and never paste data a view could show. A reply outside Synap (a
  terminal, another app's chat) uses `[[kind:id|label]]` markers only: nothing
  there draws a directive.
- **Blocks and names.** Embeds are for blocks, markers for inline names, in
  documents and in rooms alike.
- **Embed vs. link:** embed when the reader benefits from seeing the live
  object in place — a stat card inside a report, the linked meeting entity inside
  meeting notes, a pipeline view inside a status update. Link (`entities WHERE
documentId = ?` attachment, or a plain reference to the ID) when you just need
  traceability and the reader doesn't need to see it rendered inline — most
  documents should still be _attached_ to one entity (see `writes.md`) regardless
  of whether they also embed others inline.
- A directive with a missing attribute or an unknown/deleted ID renders the same
  quiet placeholder in the browser ("This view is no longer available." / "This
  cell is no longer available." / "This item is no longer available.") — the
  reader cannot tell a typo from a deletion, so double-check the ID before
  writing the directive.

### Worked example 1 — meeting notes embedding the meeting entity

```json
POST /api/hub/documents
{
  "userId": "{userId}",
  "workspaceId": "{workspaceId}",
  "title": "Meeting notes — 2026-07-12",
  "type": "markdown",
  "entityId": "ent_event_kickoff",
  "content": "# Kickoff meeting\n\n:::synap-entity{id=\"ent_event_kickoff\"}\n:::\n\n## Decisions\n- [[entity:ent_decision_pilot|Ship the pilot by August 1]]\n\n## Action items\n- [ ] Draft the rollout plan"
}
```

The event entity renders as a live card at the top of the notes — attendees,
time, status stay current even if the entity changes later. The decision was
captured before the notes were written (`synap_capture` with one `decision`
entity, which returned `ent_decision_pilot`), so the line under "Decisions"
names a real record the person can open and the work can link to, not a
sentence. `entityId` attaches
the new document as that entity's body; the response's `attached` field reports
the outcome (the attach is a governed entity update, so it can itself be
`proposed`, and it is `skipped` while the document is awaiting review).

### Worked example 2 — status report embedding a pipeline view

```json
POST /api/hub/documents
{
  "userId": "{userId}",
  "workspaceId": "{workspaceId}",
  "title": "Weekly deals update",
  "type": "markdown",
  "entityId": "ent_project_eve",
  "content": "# Weekly update\n\nThree deals moved to negotiating this week.\n\n:::synap-view{viewId=\"view_deals_pipeline\"}\n:::\n\nSee the board above for the live state."
}
```

### Worked example 3 — report embedding an inline stat cell

````json
POST /api/hub/documents
{
  "userId": "{userId}",
  "workspaceId": "{workspaceId}",
  "title": "Q2 task summary",
  "type": "markdown",
  "entityId": "ent_project_eve",
  "content": "# Q2 summary\n\n:::synap-cell{cellKey=\"stat-card\"}\n```json\n{\"profileSlug\":\"task\",\"label\":\"Open tasks\"}\n```\n:::\n\nOpen tasks are trending down since [[entity:ent_project_eve|Project Eve]] started."
}
````

The props travel in the ` ```json ` block (escaped here only because `content` is
itself a JSON string). The sentence about the number sits in the prose after the
embed, and the project is named with an inline marker.

### Editing a document (`update_document`)

**A new version is an edit, never a new document.** `synap_update_document` makes a
draft revision, the person validating it makes release N, and
`synap_list_document_versions` lists both. Every create door that makes a document
(`synap_create_document`, `synap_create_surface`, a long `content` in
`synap_create_entity` or `synap_capture`) refuses a title that is a version of a
document the person has ("Plan v2", "… revised", "… final") and names that document:
edit it. If yours really is another document, create it again with `whyNew`, one line
saying why.

Never rewrite a whole document to change part of it. Read it, then patch it:

1. `synap_get_document({ documentId })` (IS: `get_document`) → `content`,
   `revision`, `sections` (`id`, `owner` `ai`|`human`, `title`) and
   `diagnostics` (embeds that will not render, each with a `fix`).
2. `synap_update_document({ documentId, baseRevision: <revision>, ops })`
   (IS: `update_document`; REST: `POST /api/hub/documents/{id}/patch`). Ops run
   in order:
   - `upsert_section {id, title, body}` — one `::::synap-section` block by id:
     rewrites YOUR section (`owner="ai"`) or appends a new one;
   - `replace_text {old, new}` — `old` must occur **exactly once**; copy it
     from `content` with enough context. 0 or 2+ matches is refused with the
     count;
   - `append {body}`;
   - `replace_all {content}` — the whole body; needs `baseRevision`. A whole
     rewrite (this, or ops changing more than half of the text) is always
     reviewed;
   - `set_title {title}` — renames the document (its one title). A human name,
     never an id or a slug; the content is left as it is;
   - `insert_embed {directive, ref, props?, fallback?, sectionId? | after?}` —
     adds an embed written for you (`synap-cell` with `{cellKey}` and its props,
     `synap-entity` with `{id}`, `synap-view` with `{viewId}`): prefer it to
     typing directive text. It goes at the end, at the end of section
     `sectionId`, or after the line holding `after` (exact once). Give it a
     `fallback` sentence: it is what the phone and exports read;
   - `set_scope {scope}` — what a LIVING document's cells read through:
     `{kind:"pod"}`, `{kind:"workspace", workspaceId, projectId?}`,
     `{kind:"project", projectId}`, `{kind:"track", trackId}` or
     `{kind:"session", sessionId}` (null clears it). Never put a scope in a
     cell's props: the host stamps the document's scope on every cell;
   - `set_refresher {automationId}` — binds the automation that refreshes the
     document (null unbinds). Its runs may rewrite the document's EXISTING
     `ai` sections without review; anything else they write is reviewed.

Refused, whatever the op: changing a section whose `owner` is `human` (the AI
never rewrites a person's words — write a new section), and removing an embed
unless you pass `allow_removing_embeds: true`. A "changed after the edit was
drafted" error (409 CONFLICT) means someone saved since you read. Nothing was
written: read again and redraft. Once an edit is applied or approved, open
editors are told (`document:content-replaced`) and reload rather than overwrite it.

A targeted edit (`upsert_section`, `replace_text` on a passage, `replace_block`,
`append`) answers `applied`, with Undo, when the person's rules allow, else
`proposed`: the person reviews a before/after per section. A whole rewrite
(`replace_all`, or ops changing more than half of the text) is always `proposed`.
To keep a report current, give it sections and edit only what changed. It also carries `diagnostics` for the result — advisory, never a
refusal; fix what they name (the `fix` says which tool finds the right key or
id). `synap_update_entity.content` is the same door with one `replace_all`.
