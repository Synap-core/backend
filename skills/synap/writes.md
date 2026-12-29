## Core writes

> **Scope of this page.** It covers writes that produce ENTITY-shaped data.
> There are ~30 other write tools (sessions, capabilities, automations, cells,
> playbooks, views, channels…) that this page does not orient across — reach for
> `synap_list_capabilities` / the escalation ladder for those. If you are about
> to pick a tool and the choice feels ambiguous, that ambiguity is real: the
> tools below differ in ATOMICITY and COLLISION policy, not just in shape.

**Two entity-write doors, one gradient.** `create_entity` is for exactly ONE
fully-structured, typed entity you already have. For anything unstructured,
several entities, or a graph — or **when in doubt** — use the capture door
(`synap_capture`, see `capture.md`): precision comes from sending more structure
in the SAME call, never from picking a different tool or a second commit step.

The difference that is NOT visible in either tool's description: `create_entity`
writes one entity with per-entity governance; capture-with-`entities[]` files ONE
atomic proposal for the whole graph. Neither rejects a look-alike: a record (or
one of your own pending proposals) of the same kind with the same name or
identity makes the write a proposal carrying `duplicateCheck`, and the person
decides (keep both, use the existing one, fill its empty fields). Only a strong
identity (email, phone, url, handle, external id) links to the existing record
on its own. Pick by whether you want a partial write to be possible, not by how
structured your data feels.

**Every title is linted.** Both doors return `titleLint` in the receipt when a
title breaks the rubric (too long, cut off, status words, ids, a placeholder…);
the title is stored as sent, so rewrite it. Over 200 characters the write is
refused. Title rules and what counts as knowledge: `writing-titles.md`.

### Create an entity (one exact typed entity)

Before this call, use `/discover?userId=…&profileSlugs=<kind>` to read the
real fields, required/default values, constraints and reference targets. Omit
`workspaceId` for the pod/base schema and normal profile placement; pass it
only when the user or routing decision explicitly selected that workspace.

```json
POST /api/hub/entities
{
  "userId": "{userId}",
  "profileSlug": "task",          // from /discover — never guess
  "title": "Weekly team sync",
  "description": "Recurring planning sync",
  "properties": { "status": "todo", "dueDate": "2026-07-21" },
  "content": "# Agenda\n- Priorities\n- Risks",
  "projectId": "{existingProjectId}",
  "source": "agent"
}
```

The response has legacy `status`/`id` fields plus `writeReceipt`:
`pending`/`proposed` means a proposal exists and no entity is live yet;
`applied` means the reported direct write completed; `partial` means a follow-up
(for example a facet) failed after the entity applied. **A `proposed`/`pending`
receipt is a governed success, not an error** — you MUST surface its
`reviewUrl` as a clickable markdown link in the same reply (see
`inline-patterns.md`), never claim completion, and only enrich again when the
receipt identifies a real missing fact.

**When you have filed proposals, give the person the `reviewSetUrl` (one link,
approve all), never a list of single links.** Every write that comes back
`proposed` carries `reviewSetUrl` once two or more of your proposals are
pending in the same session: one pod admin page holding all of them (this one
included, at most 50; `reviewSetPartial` says when more are pending). With one
pending proposal there is no set: hand over its `reviewUrl`.

**A request nobody decides ends after 14 days untouched** (a revision restarts
the clock; a gate, or a request a job waits on, never ends): its `fate.endsAt`
says when, and your session's room says when it ended, so file it again if you
still need it. You may reject another agent's pending request only when that
agent has been inactive for 14 days; a person decides every other one.

For several entities, creation-time roles/facets, or relations that need one
review, send the whole graph through the capture door (`synap_capture` with
`entities[]` + `relations[]`) instead of sequencing independent creates. It is
ONE governed call: policy auto-applies when every op is safe, otherwise the
whole graph is proposed (atomic). There is no separate commit step.

**Name-refs, not UUIDs.** Reference an existing project by name — the server
resolves it against the caller's own projects (exact match files there; no match
proposes, never mis-files). Never ask the user for a UUID.

**Dedup is advisory across kinds.** Strong signals (`email`/`phone`/`website` —
not a bare `url`) dedup within a kind; a same-title hit in a _different_ kind
comes back as an advisory candidate, never an auto-merge. "No exact match" is not
"safe to create" when advisory candidates are returned — review them first.

### Update an entity

```json
PATCH /api/hub/entities/{entityId}
{ "userId": "{userId}", "title": "…", "properties": { "status": "done" } }
```

**Properties are deep-merged — send only the keys you want to change.** An update with `{ "status": "done" }` leaves all other properties untouched. You never need to re-send the full properties object.

**Many changes → ONE call: `synap_update_entities`** (up to 500 items
`{id, patch, expected?}`; Hub: `POST /api/hub/entities/batch-update`). Never
script a loop of single updates, and never apply a change set over Hub REST with
a user key. Governance is per item: some apply now, the rest ride ONE review for
the person; the answer lists `applied` / `proposed` / `denied` / `skipped` — a
partial result is normal. Send `validate: true` first to see each verdict without
writing, and an `idempotencyKey` so a retry never acts twice.

**A write that ran out of time answers `pending`: retry the same call.**
`synap_capture` and `synap_run_capability` still running when the request's
time ends answer `{ outcome: "pending", operationId }`, not an error. Send the
same call again (same arguments): `in_progress` while the first runs, then its
reply; it never runs twice. `synap_get_operation {operationId}` reads it too.
Every write tool takes an `idempotencyKey` (not listed in its inputs): the same
key returns the first reply for 24 hours, and the same key with other arguments
is refused. Without a key, an identical call after you got the reply is a new
write.

**You work where your person is a member.** An agent is never a space member:
it writes where the person it acts for is a member, within its key's grant.
`synap_orient` marks a space they are not in `joined: false`; a write there is
refused in words. Ask the person (an owner of the space adds them); do not
retry it into another space.

**Moving, not recreating.** A session into another space:
`synap_update_session` with `moveToWorkspaceId` (never `workspaceId` — that is
the connection's lens). A kind another space needs: `synap_change_kind_scope`
(`scope: "shared"` + `allowedWorkspaceIds`), never a twin kind. Records:
`synap_move_entities`; a playbook: its `playbookIds` (it carries its
automations). To let another space use a playbook or skill without moving it:
`synap_grant_profile_access` (`playbookId` / `skillId`). All are reviewed.

**Removing one: `synap_delete_entity`** (`entityId`, optional `reasoning`). For an agent it is always a proposal — nothing is deleted until the person approves, and no rule can widen that. An approved delete hides the entity (its body is kept) and the person can undo it from the proposal. Do not retry a `proposed` answer. Many at once (up to 10,000, an import to take back): `entityIds` instead of `entityId`, or `POST /api/hub/entities/batch-delete`: ONE request, with what it left out counted in `leftOut`; never a loop of single deletes.

### Authored text is content, not a `file`

Something **you** author — a pitch deck, a strategic plan, a note body — is
**never** a `file`- or `document`-kind entity. Create it as the right CONTENT
kind (`note`, `knowledge`, or a fitting domain kind) with `content` set to the
Markdown body; Synap **auto-materializes** that `content` into a real
versioned document behind the scenes (`entities WHERE documentId = ?`) — no
upload step needed. `file` is reserved for real uploaded bytes you actually
have (`synap_store_file`; over 10MB `synap_request_upload`) — authored text
never becomes a `file`. Reach for `synap_create_document` /
`POST /api/hub/documents` directly only for a standalone rich document that
isn't itself a title-worthy entity (see below) — never as a substitute for an
entity's `content`.

### "I want to add a real FILE" — the decision tree

You CAN store content you **hold** — you send it inline. Pick by what you have:

| You have…                                                                                   | Do this                                                                                         | Result                                                               |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **Content in hand** — a report/CSV/image/PDF/etc. you generated or received (text or bytes) | **`synap_store_file`** (`content` for text, `contentBase64` for binary) + `mimeType`/`filename` | a `file` entity, content stored **as-is, never read** (≤10MB inline) |
| Text you're **authoring as a note/idea** (not "a file") — a plan, a thought                 | `synap_create_entity` with `content` (a content kind)                                           | body auto-becomes a document — NOT a `file`                          |
| Only a **URL/link** (no bytes) — a Google Doc, a PDF url, an article                        | `synap_create_document` with **`url`**; `entityId` only for a thing with no body yet            | an external **reference** document (no bytes)                        |
| A **large file** (over 10MB, up to 500MB video)                                             | `synap_request_upload` → PUT the bytes to `uploadUrl` → `synap_store_file({ uploadToken })`     | a `file` entity backed by stored bytes                               |
| Only a file's **name**, nothing else                                                        | you **cannot** invent it — ask the human/client to provide the content or a link                | —                                                                    |

A body that asks the person something (a `:::synap-ask` block) goes through `synap_create_document({entityId})` (or `synap_update_document` when the entity already has a body): the entity doors refuse a question definition.

**A typed thing with a file → the KIND first, the bytes on it.** When a kind
exists for the thing (a logo is a `brand-asset`, not a `file`; check the space
brief or `synap_list_profiles`): (1) resolve-or-create that entity
(`synap_ask`, then `synap_create_entity`); (2) `synap_store_file` with
`attachToEntityId` = its id (`content` for SVG/text, `contentBase64` for
binary, ≤10MB inline; larger: `synap_request_upload`, then `uploadToken`); (3) link it /
`synap_file_into_project` if asked. A `proposed` create has no live id yet —
attach after approval. A bare `file` is only for bytes with no kind.

**Store ≠ analyze.** `synap_store_file` / `synap_create_document` store content
**deterministically — the file is NEVER read by an LLM.** Only fetch a document
and reason over it when the user explicitly says "read/analyze this file."

**Do NOT over-structure a file request.** "Store this file" / "how do I add this
file" is ONE intent → at most one stored file (plus, only if asked, a linking
relation). Never inflate it into a task + note + placeholder-file scaffold, and
never dump the request text into a note and call it done.

### Create a document (attach to an entity)

```json
POST /api/hub/documents
{
  "userId": "{userId}",
  "workspaceId": "{workspaceId}",
  "title": "Meeting notes — 2026-04-20",
  "content": "# Attendees\n- …\n\n# Decisions\n- …",
  "type": "markdown",              // "markdown" | "html" | "text" | "code"
  "entityId": "ent_event_..."      // attach to an entity for context
}
// → { "id": "doc_abc", "documentId": "doc_abc", "status": "created", "ackState": "applied",
//     "attached": { "entityId": "ent_event_...", "documentId": "doc_abc", "status": "updated" } }
```

`attached` reports the attach outcome: it is a governed entity update, so it can
be `proposed`, and it is `skipped` (with a `reason`) while the document itself is
awaiting review. Other optional fields: `url` (an https link — creates a reference
document with no stored bytes), `idempotencyKey` (a retry with the same key returns
the prior document), `expectedLabel` (the session-output slot it fulfils).

`type: "html"` makes an HTML artifact: a designed page or deck to present or share
outside the pod, never an entity's body (`entityId` is refused for it). How to
create, attach, edit and feed one (declared reads, context, brand): skill `surfaces`,
"HTML artifacts" (`synap_load_skill("system/surfaces/html")`).

### Update a document's content (a patch, reviewed)

A new version of a document is this edit, never a new "v2" document (how versions
work: `document-embeds.md`, "Editing a document").

Change the part you mean, not the whole body. Read it first —
`GET /api/hub/documents/{id}?userId={userId}` → `content`, `revision`,
`sections` (id + owner) — then:

```json
POST /api/hub/documents/{documentId}/patch
{
  "userId": "{userId}",
  "baseRevision": 3,
  "ops": [
    { "op": "replace_text", "old": "ships on Friday", "new": "ships on Monday" },
    { "op": "upsert_section", "id": "risks", "title": "Risks", "body": "None yet." }
  ]
}
```

Ops: `upsert_section {id, title, body}` (one section by id), `replace_text {old,
new}` (`old` must match **exactly once**, else 400 with the count), `append
{body}`, `replace_all {content}`, `set_title {title}` (renames the document, a
human name). An agent's edit is filed as a proposal (a
governance rule may apply it directly); a person's section (`owner="human"`) is
never changed and an embed is never dropped unless you pass
`"allowRemovingEmbeds": true` (403 otherwise). A moved document answers 409 and
nothing is written: read again. An applied or approved edit reaches open editors
(`document:content-replaced`), so they reload instead of overwriting it. `PATCH /api/hub/documents/{id}` with `content` is the same door with
one `replace_all` — it cannot rename (a `title` is refused with 400; to rename the
document, send a `set_title` op to `POST /api/hub/documents/{id}/patch`). MCP: `synap_update_document`;
full syntax in `document-embeds.md`.

The reverse lookup is `entities WHERE documentId = ?`. Always attach the document to a meaningful entity (the meeting event, the project, the person) — a floating document is another orphan.

### Remember a fact about the user — use sparingly

A fact _about the user_ goes through `remember_fact` (CLI: `synap capture --type
observation`). It writes a governed `user_observation` — not an ungoverned
throwaway row: a fact the user explicitly stated auto-approves; a fact you
inferred returns `proposed` (normal — surface the review link). Because it's a
real entity it's addressable, linkable and revertible.

**Use it only for loose, unstructured, hard-to-title facts about the user** — a
stated preference, a throwaway detail. Everything with a title-worthy noun or
something to link to is an ENTITY through the capture door, not an observation.

**The test:** if the user later asked "show me all X," could a loose observation
answer? It can only keyword-match — it has no structure. So:

| Input                                                   | Use                                                             |
| ------------------------------------------------------- | --------------------------------------------------------------- |
| "User prefers async communication"                      | observation — it's a preference                                 |
| "Garage code is 4321"                                   | observation — throwaway fact                                    |
| "Should we use LangGraph or CrewAI for Eve?"            | **entity `question`** — substantive inquiry, start of flow      |
| "Here's what I found comparing LangGraph and CrewAI…"   | **entity `research`** — investigation with sources + conclusion |
| "We decided to use LangGraph over OpenClaude's native…" | **entity `decision`** — has title, rationale, project           |
| "Key insight: tasks need better retry logic"            | **entity `note` with tag "insight"** + link to project          |
| "John is now head of engineering at Acme"               | **update `contact` entity** — that's a property change          |
| "Launch date moved to May 15"                           | **`update_project`** — set its `targetDate` (not an entity)     |
| "Action item from meeting: ship MVP by Friday"          | **entity `task`** linked to the `event` (meeting)               |
| "Agreed with Sarah: we'll split backend & frontend"     | **entity `decision`** linked to Sarah + the project             |

**Rule of thumb:** if it has a title-worthy noun OR context to link to (a project, a person, a meeting) OR a lifecycle (status/supersession) — it's an entity through the capture door, not an observation. A user observation is the fallback, not the default.

**For decisions specifically** — use the `decision` system profile:

```json
POST /api/hub/entities
{
  "userId": "{userId}",
  "profileSlug": "decision",
  "title": "Use LangGraph orchestrator over OpenClaude native",
  "properties": {
    "summary": "Dedicated orchestrator service; OpenClaude CLI as UX",
    "rationale": "Separates the Orchestration Brain (LangGraph) from the UX (OpenClaude CLI).",
    "alternatives": "Standardize entirely on OpenClaude's multi-agent logic.",
    "projectId": "ent_project_eve"
  }
}
```

This creates a first-class decision entity linked to Project Eve, born `proposed`: recording it accepted is the person's answer (on the decision itself, or their words relayed to your ask), never an agent's `"accepted"`, which only files a proposal. It shows up in traversals, can be superseded later (`supersededBy: newDecisionId`), and survives governance. Memory can't do any of that.

**A decision the PERSON must make** — create it as a `decision`: an agent's decision is born `decisionStatus: "proposed"` (unless you name a status), and accepting or rejecting it is the person's alone, on the decision itself: it shows in their needs-you, its page offers Accept (and Reject), and you cannot accept it. **With real alternatives** it also ASKS them to choose: pass `decisionOptions` (2 to 8 of `{label, value?, description?}`) and `recommendedOption` (an option's `value`, else its `label`), or list the alternatives in `alternatives` (one `- Label — what it does` line each); set `sourceSessionId` to keep that question in your session. With no alternatives no card is filed. So give it a short `title` (the decision itself, never "Decide: …") and a `summary` that says what the title does not. Only a decision YOU propose asks: a person's own proposed decision is their note, and the pod never asks them about it. Their answer UPDATES that decision — never create a second one. Every answered `confirm`/`choose` ask already files its decision (`slot.decisionId`): don't create one for it. A person-owned slot blocked on a decision is ANSWERED by them (Yes/No or a choice) — it is never closed by marking it done. **Before you recommend**, recall the user's past decisions (`synap_ask`, or find `decision` entities) so your pick follows their past choices.

### Post to the user's personal channel

```
GET  /api/hub/channels/personal?userId={userId}&workspaceId={workspaceId}
       → { id, name, … }       (get-or-create, needs hub-protocol.write scope)

POST /api/hub/threads/{threadId}/messages
       { "userId": "{userId}", "role": "user", "content": "…" }
```

This is the person's own AI thread. The conversation with ANOTHER person (a lead, a client) is that person's channel: read it with `synap_get_channel` `{mode: "person", entityId}` and write to them only by filing `messaging.send` `{to, text}`, a proposed message the person approves (`load_skill system/synap/channels`).
