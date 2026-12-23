---
name: synap-schema
description: >
  Use this skill when the user needs to extend Synap's data model — defining a
  new type of thing (entity profile) or adding/modifying fields (property defs)
  on existing types. Triggers: "I need a new type for podcasts/recipes/workouts/
  clients/books/plants/investments", "add a priority field to tasks", "create a
  property for tracking budget", "I want to track Y and it's not in my current
  schema", defining custom relations, setting up a profile for a specific domain
  (real estate, music production, research, fitness, cooking). Also triggers on:
  "do I already have a profile for X?", "what fields does <profile> have?",
  extending an existing profile with workspace-specific overlay properties,
  widening a role so a hat fits another kind (any kind, not only person/company).
  Prefer extend-first (system/synap-schema/extend-first) before define_kind.
  Do NOT use this skill for creating instances of existing types — the core
  `synap` skill handles that. This skill changes the SCHEMA, not the data.
metadata:
  synap:
    requires:
      env: [SYNAP_HUB_API_KEY, SYNAP_POD_URL]
    primaryEnv: SYNAP_HUB_API_KEY
    homepage: https://synap.live
    capabilities: [schema, profiles, properties]
    os: [macos, linux, windows]
    userInvocable: false
---

# Synap — schema extension

You extend a user's Synap pod schema: new entity profiles, new properties on existing profiles, overlay properties scoped to one workspace. The core rule: **reuse before extending.** Creating duplicate profiles fractures the graph.

---

## Apps are views of pod state

Model first, UI second. An app built on the pod never hard-codes a status, a status order, a stage or step list, or a status colour: it reads them from the declared lifecycle of the kind and from the playbook bound to the entity, and moving work is a pod write (status move, session or playbook action), never app-local state. For any new use case, consolidate the operation first (workspace, kinds, lifecycles, relations, linked playbooks), then draw the UI as a representation of it.

## Before you touch anything

Always inventory first. Never assume the schema is empty.

```
GET /api/hub/profiles?userId={userId}&workspaceId={workspaceId}
  → [{ slug, displayName, entityScope, parentProfileSlug,
       properties: [{ slug, valueType, constraints, uiHints, targetProfileSlug? }] }]

GET /api/hub/property-defs?userId={userId}&workspaceId={workspaceId}&profileId={profileId}
  → [{ slug, valueType, constraints, uiHints, workspaceId /* null=base, uuid=overlay */ }]
```

The `synap` skill's `scripts/orient.sh` already fetches profiles — reuse its output.

---

## Read before you write

Synap data is a typed graph — never write blind. Before creating or updating an
entity, work the loop the same way you'd read a file before editing it:

1. **MAP** — know what types exist: `list_profiles` (the cheap map of entity
   profiles), `list_views` for views.
2. **SEARCH** — `search_unified({ query: <title>, collections: ["entities"] })`.
   If a close match exists, LINK to it (relation or entity_id property) — do NOT
   create a duplicate. Create only when there is genuinely no match.
3. **READ THE SCHEMA** — before writing to a profile you haven't inspected this
   session, call `get_profile({ slug })` for its real property defs (exact keys,
   value types, enum options, link targets). For views, read the config
   (`get_bento_schema`) before `create_view`.
4. **WRITE INTO THE REAL FIELDS** — map each value to its correct typed property:
   right `key`, valid `valueType` (dates as ISO, numbers as numbers), enum values
   that satisfy the constraint, links via the property's `linksTo` target. Don't
   invent property keys. A value with no matching property goes into
   description/content, or propose a new one with `create_property_def` — never
   drop it into a stray key.
5. **CONNECT** — every new entity links to at least one other. Duplicates and
   orphans are the two ways the graph degrades; avoid both.

## Complete intent, governed outcome

`title` + `content` is only a minimum payload, not Synap's data model. Once
you have read the schema, send the complete intent that is known: `profileSlug`,
title, typed `properties`, short `description`, long-form `content`, an existing
`projectId`, links, and source/session provenance. Include role `facets` in the
same composite plan whenever they must be reviewed with the entity.

- **One entity with known fields and no creation-time role change** → use
  `create_entity` / `POST /entities`.
- **Several entities, facets, or relations that belong in one review** → use the
  composite graph/capture-plan door, never a loose sequence of creates.
- **Raw input whose structure is unknown** → use capture to produce a plan;
  preserve an original file with `keepRaw` when supplied. Raw source is not the
  same thing as an entity's edited content.

Workspace is an explicit lens: omit it to read the pod/base schema and let the
profile's placement rule apply. Pass a workspace only when the user or a
reviewed routing decision actually selected it; then its overlays are valid.
Never fill it from a configured/default workspace.

Read the write receipt before continuing. `pending` means a proposal exists and
no entity has materialized; `applied` means the reported operations completed;
`partial` means independent follow-up operations failed and must be repaired or
surfaced. Do not send a speculative second update merely because a write
completed — enrich only when you learned genuinely new information or the
receipt identifies a specific missing field.

---

## Discover profiles — never assume

**Always call `GET /api/hub/profiles?workspaceId={workspaceId}` first.** Profiles are dynamic — every pod and workspace has a different set depending on what was seeded and what the user created. Never assume a profile slug exists without verifying.

```
GET /api/hub/profiles?workspaceId={workspaceId}
  → [{ slug, displayName, entityScope, parentSlug,
       properties: [{ slug, valueType, required, ... }] }]
```

Read the response:

- `entityScope: "pod"` — visible across all workspaces
- `entityScope: "workspace"` — scoped to this workspace only (process kinds such as CRM deals; a custom kind defaults to pod)
- `parentSlug` — inheritance chain (e.g. `contact` extends `person`)

### Commonly seeded profiles (verify before using)

Standard pods typically include: `note`, `task`, `event`, `person`, `contact`, `company`, `item`, `bookmark`, `website`, `article`, `capture`, `file`, `anchor`, `decision`, `question`, `research`. A **project is not a profile** — it is a row in `projects`. Roles (vendor, client, …) appear as `profileKind: role`.

CRM workspaces additionally have: `deal`, `client` — but **only** when a CRM workspace was created.  
Custom workspace templates (devplane, content, etc.) add their own profiles entirely.

Before creating a new profile: **does one of these already fit?** A podcast episode is arguably an `article`. A meeting is an `event`. A book to read is an `article` or `bookmark`. Err on the side of reuse + extension, not creation.

---

## When to extend an existing profile vs. create a new one vs. attach a facet

There are three moves, not two. Before extending or creating, ask whether the thing is really a **role** the entity plays rather than a new kind of entity at all — that's a facet, and it's the move people skip.

**Kind + Facets, the rule:** one entity = one kind (`profiles.profileKind = 'kind'`). Roles are hats on **any** kind — not only person/company. A role-profile (`profileKind = 'role'`, `applicableKinds[]`) attaches via `entity_facets`: additive, workspace-lensed, NOT a second entity. `applicableKinds` NULL = any kind; a list **restricts**. “This item is an X” is a facet on `item` when X is a hat, not a new kind. Only promote a role to a full kind if it accrues its own independent life. Widen a role (`define_role` on the existing slug) when the hat fits a kind that is not yet in `applicableKinds`. See `extend-first.md`.

**The litmus test:**

- Both sides of a connection are independently-alive kinds → it's a **relation** (e.g. person "works at" company — two entities, linked).
- One side is just wearing a hat with no independent lifecycle → it's a **facet** (e.g. "client" on a company — attach the role, don't create a new entity).
- The connection itself accrues its own multi-entity lifecycle (stages, money, deadlines, outcomes) → it gets **promoted to its own kind**. `deal` is the precedent: a buyer × seller × stage relationship-thing has its own life (pipeline stage, amount, close date) independent of either party, so it's kept as a primary kind, never a facet.

Attach when:

- The thing is a role/hat the entity is wearing (client, partner, investor, prospect, sponsor) — it has no properties or lifecycle independent of the parent entity
- AI-driven creation: resolve identity FIRST (strong signals — email, phone, url) before creating anything; if the entity already exists, `attach_facet` the new role onto it — never spin up a second entity for a hat

Extend when:

- The thing fits an existing category (a `client` **facet** is the role; if you instead need a distinct persisted sub-kind with its own fields, consider inheritance)
- The user needs 1–3 extra fields on an existing type
- The new fields are workspace-specific (use an overlay, see below)

Create new when:

- None of the system profiles fits, and it's not a role of an existing entity
- The thing has a clearly distinct set of properties (10+ fields)
- The domain model genuinely calls for a new first-class type (recipe, workout, podcast episode, investment, plant, medication, vehicle, property listing…)
- It's a relationship-thing that accrues its own independent lifecycle (the `deal` precedent above)

Prefer **inheritance** over new profiles when a system parent fits. `contact extends person` is the pattern — a new `client` profile can `parentProfileSlug: "contact"` and only add the fields that differ. But if `client` is really just a role a `company` or `person` plays (no independent properties of its own), it shouldn't be a profile at all — it's a facet, attached via `attach_facet`, never a second entity.

---

## Extend first — schema moves, in order

Before `define_kind` or a new workspace, walk this list **top to bottom**. Stop at the first move that fits. Load from `system/synap-schema/extend-first`. The conductor for a fuzzy user intent is `system/synap/from-intent`.

A **role (facet) is a hat on any entity kind**, not only person/company. `applicableKinds` is the allowlist (`NULL` = any kind). `kind_mismatch` means **widen the role**, not mint a sibling type.

| #   | If the need is…                                                                              | Do this                                                                                                                                                       | Do not                                                                   |
| --- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1   | An instance of a kind you already have                                                       | `create_entity` / capture on that slug; search first                                                                                                          | A second kind with a similar name                                        |
| 2   | A **hat** on an existing entity (“this item is an X”, “this company is a vendor”)            | `attach_facet`. If the role exists but not on this kind → **widen `applicableKinds`** (same slug, extra kinds) then attach                                    | A new kind or a second role slug (`seller` vs `vendor`)                  |
| 3   | 1–3 extra fields in **one** domain                                                           | Workspace **overlay** property on the existing kind                                                                                                           | A forked kind in that workspace                                          |
| 4   | A true **subtype** with its own fields and life                                              | Child kind: `define_kind` with `parentProfileSlug` of the closest parent                                                                                      | A disconnected top-level kind                                            |
| 5   | A **relationship-with-a-life** (buyer × seller × price × stage, independent of either party) | Own kind (the **deal precedent**). New slug if CRM `deal` is a _sales pipeline_ and this is not that. Overlay if it **is** the same kind in another workspace | Twin slug `deal`; JSON arrays of prices on the thing; Finding-per-scrape |
| 6   | A **stage** inside a domain                                                                  | Status field + view                                                                                                                                           | A workspace per stage                                                    |
| 7   | A **main thing** with its own states and no home yet                                         | The space test → `agent-os` / template                                                                                                                        | A workspace for a project, a hat, or a shopping list                     |
| 8   | None of the above                                                                            | `define_kind` (pod-wide default)                                                                                                                              | Silent invent                                                            |

Same **kind** across workspaces: **one profile**, overlays for extra fields, optional `entityScope: pod` (pod-admin) so instances are not trapped. Never a second profile with the same name.

### Widen a role

`synap_define_role` with an **existing** slug is slug-idempotent: extra `applicableKinds` are **merged** (widen only). Shrinking the allowlist is not this door.

### Firewalls

- `list_profiles` before every define.
- Prefer attach / widen / overlay / parent over create.
- One structural proposal at a time.
- `proposed` is success.

---

## Creating a new profile

```json
POST /api/hub/profiles
{
  "userId":          "{userId}",
  "workspaceId":     "{workspaceId}",
  "slug":            "podcast_episode",     // snake_case, unique
  "displayName":     "Podcast Episode",
  "description":     "An episode of a podcast the user listens to",
  "parentProfileId": "<id of article or null>",  // optional, enables inheritance
  "defaultValues":   { "status": "queued" },
  "uiHints":         { "icon": "mic", "color": "purple" }
}
```

Then add properties one by one (see below). You do NOT declare properties inline on the profile — they're separate rows.

---

## Creating properties

```json
POST /api/hub/property-defs
{
  "userId":      "{userId}",
  "workspaceId": "{workspaceId}",
  "profileId":   "{profileId}",    // the profile this property belongs to
  "slug":        "durationMinutes",
  "valueType":   "number",
  "constraints": { "min": 0, "max": 600 },
  "uiHints":     { "format": "compact", "displayName": "Duration" }
}
```

Value types: `string`, `number`, `boolean`, `date`, `entity_id`, `array`, `object`, `secret`. Full reference in **`property-types.md`**.

For linking properties, always use `entity_id` with `targetProfileSlug` in constraints:

```json
{
  "slug": "hostId",
  "valueType": "entity_id",
  "constraints": { "targetProfileSlug": "person" },
  "uiHints": { "displayName": "Host" }
}
```

This stores the id and enables the link UX, but it creates NO edge by itself: the edge exists only when the property is mapped to a relation def. In a space `definition` or a template, declare it with `relation: <relation-def slug>` beside `targetProfileSlug` (`system/synap/workspace-design`, "declares the relation it creates"). On a field added with `synap_define_kind`, create the edge with `synap_link_entities`.

### When a kind's records happen (temporal role)

A `date` field counts in the time window (`synap_get_entities` with `window`) only once the kind says it is when its records happen: its **temporal role**. `at` = one moment (a call, a publish date), `start` / `end` = a span, `due` = a deadline. A history date (when a decision was made, when something was recorded) gets none.

- **Declare it** on an EXISTING date field: re-call `synap_define_kind` with the kind's slug and just that field (`slug`, `valueType: "date"`, `temporalRole`), or `PATCH /api/hub/property-defs/:id` with `temporalRole: { profileId, role }`. `null` clears it. Governed: an agent gets a proposal. A NEW field gets its role once it exists (the reply says `deferred`).
- **One field per role per kind**; a child kind never adds a second one through inheritance. Refused for a field the kind does not link or a field that is not a `date`.
- On approval every record of the kind is re-indexed at once, so the window sees them as soon as the call returns.
- An all-day date (no time) is read in the reader's own time zone.

---

## Workspace overlay properties

New concept (2026-04-10+). A single profile (say `task`) can have **different fields in different workspaces** without copying the profile. Set `overlay: true` on `POST /property-defs`:

```json
POST /api/hub/property-defs
{
  "userId":      "{userId}",
  "workspaceId": "{workspaceId}",
  "profileId":   "{taskProfileId}",
  "slug":        "billableHours",
  "valueType":   "number",
  "overlay":     true               // this property only appears in this workspace
}
```

Use cases:

- "My consulting workspace needs `billableHours` on tasks; my personal workspace doesn't."
- "Our sales workspace wants a `dealSize` on contacts; engineering doesn't."

Overlays don't leak: workspace A can't see workspace B's overlay properties even though both share the profile. For the full scope model, read **`property-types.md`** §Overlay.

---

## Entity scope (pod-wide vs. workspace-scoped)

Profiles have an `entityScope` that determines where entities of that type live:

- `entityScope: "pod"` — entities are **pod-wide** (home `workspace_id = NULL`). Visible under ACL + role-as-lens facets — **not** exclusive to one app. Good for people, companies, notes, articles, knowledge/lessons — identity and memory that cross contexts.
- `entityScope: "workspace"` — entities live in the workspace they were created in (process kinds). Good for deals, pipelines, workspace-specific artifacts.

**Default is `pod`** (schema column default + write door). Only declare `entityScope: "workspace"` when the kind is a genuine process document that must not float pod-wide.

### Pin ≠ exclusive prison

Filing into a workspace sets a **home pin**, not exclusive ownership. Role facets make the same person visible in CRM (or Operations) without copying the row. Never treat workspace pin as a folder that traps identity.

### Write pins (agents & capture)

- **Omit** `workspaceId` for pod-scope kinds — server placement lands them pod-wide.
- **Ambient / active workspace** is a **list lens** and optional process home, not a silent dump target.
- Process kinds + explicit pin / routed domain home use `resolveKindWritePin` (one rule for capture, import, thought).

If you're creating a profile for something clearly pod-wide (a person, a podcast, a book, a lesson), leave default pod or set `entityScope: "pod"` explicitly. Do **not** set workspace "to be safe" — that reintroduces folder-trap bugs.

---

## Custom relations

If the user wants a typed edge that isn't in the convention list (see `../synap/linking.md`), you can define it in an EXISTING space with `synap_define_relation` (governed: `proposed` is success; slug-idempotent):

```json
{
  "workspaceId":   "{workspaceId}",
  "slug":          "mentored_by",
  "displayName":   "Mentored by",
  "inverseLabel":  "Mentor of",
  "isDirectional": true
}
```

The same door over REST is `POST /api/hub/relation-defs` (`userId`, `workspaceId`, `slug`, `displayName`, `description?`, `isDirectional?`, `uiHints?` with `inverseLabel`). For a NEW space made by a capture plan, declare `relationDefs` on the plan's `workspaces[]` step instead: the space and its types ride one approval, and the plan's own `relations[]` may name them.

Defining a relation def is rarely worth it — `relates_to` + a property usually suffices. Only create one when the relationship is semantic enough that UI should treat it specially (e.g., show "mentored by Jane" on a person's profile card).

---

## The intent vocabulary — one SSOT, two mirrors

**What a capability DOES** — `send_message`, `generate_media`, `publish_post`,
`delegate_agent_task` — is the
ROUTING axis over the verb catalog. A verb's id is vendor-keyed (`gmail_send`,
`unipile_send_message`); its `intent` says what it MEANS, so an agent can ask for
"send a message" without already knowing the vendor.

An intent is **routing only, never authorization**. It resolves to a concrete verb id
BEFORE the governance gate, which then decides on the verb exactly as it did before.

### THE SOURCE OF TRUTH IS A TABLE, NOT A UNION

The SSOT is the pod's **`capability_intents` table**. Slugs live in ROWS, not in a
TypeScript union:

```sql
SELECT slug, effect, statement FROM capability_intents ORDER BY slug;
```

| Column      | Meaning                                                   |
| ----------- | --------------------------------------------------------- |
| `slug`      | the seat. `^[a-z][a-z0-9_]{0,63}$` (a CHECK constraint)   |
| `effect`    | CLOSED axis a rule may key on: `read` \| `write` \| `act` |
| `statement` | the human sentence                                        |
| `synonyms`  | for FINDING a row, never for identity                     |

This is why every code-side copy is a **mirror** and not the source. A slug that fits
none of the existing rows leaves `intent` UNSET; the vocabulary is deliberately not
open for developers to mint (cf. W3C Web Intents, abandoned partly for that reason).

### The two mirrors, and why each one must exist

There are exactly **two**. Two more were removed: `AbstractVerb` in
`@synap/playbooks` (deleted 2026-10-01, see below), and the pod's own
`ABSTRACT_VERBS` copy (collapsed 2026-10-26 — `@synap/database` now depends on
`@synap-core/types`, so it re-exports mirror 1 under that name).

| #   | Where                                                                                                                             | Kind                           | Why it cannot import the SSOT                                                                                                                                                                                             |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `synap-backend/packages/types/src/capability-intents/` — `ABSTRACT_INTENTS`, `REGISTERED_EXTRAS`, `CAPABILITY_INTENTS`            | runtime, published leaf        | The SSOT is SQL rows; a TypeScript list is a mirror by construction. The pod reads it too: `ABSTRACT_VERBS` in `packages/database/src/schema/tools.ts` is this `ABSTRACT_INTENTS`, re-exported (the 0283 SEED union, 13). |
| 2   | `synap-control-plane-api/src/seeds/capability-intent-vocabulary.ts` — `ABSTRACT_VERBS`, `REGISTERED_EXTRAS`, `CAPABILITY_INTENTS` | runtime, the CP catalog seeder | The control plane is a **separate deploy target with its own `pnpm-lock.yaml`**. It resolves neither `@synap-core/types` nor the pod's packages (verified: `require.resolve('@synap-core/types')` → `MODULE_NOT_FOUND`).  |

Consumed by: `@synap/api` (`intent-registry`, `create-from-definition`,
`schemas/playbook-definition.ts`), `synap-app/packages/workspace-templates`
(`validate.ts` — the `taskIntents` check), and the CP's `seed-capability-templates.ts`
(only the insert-only bootstrap of an empty CP — official capabilities are authored in
the catalog, `synap-app/packages/workspace-templates/capabilities/`; landing them on
app-bases main publishes them).

### Which field on which surface

Search for this chapter by the field you are holding, not by the word "intent":

| Field         | Lives on                                                           | Means                                                                                                    |
| ------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `intent`      | a **skill** in a capability definition; a `ToolVerb` catalog entry | what ONE verb does                                                                                       |
| `provides`    | a **capability template**                                          | every intent the whole PACK serves — must equal the `intent` its skills declare                          |
| `taskIntents` | a **workspace template**                                           | what the SPACE needs the pod to be able to do                                                            |
| `tools`       | a **playbook**                                                     | what a RUN may use, "only these" (intents, run tools, capabilities; `requiredIntents` is folded into it) |

All four are validated against this ONE vocabulary, so a workspace and a playbook
cannot be spelled from two different lists.

### THE PLAYBOOKS MIRROR WAS DELETED — do not re-add it

`AbstractVerb` in `@synap/playbooks/src/index.ts` was a TYPE-only mirror of all 13
slugs. It was **stale** (no `publish_post`) and **dead** — a whole-repo scan across
every repo, `src/`, `dist/`, and generated `.d.ts` found **zero importers**.

A mirror nothing imports and nothing checks is not a mirror: it is a comment that
looks like a contract. `packages/playbooks/src/required-intents.test.ts` now refuses
`AbstractVerb`, `ABSTRACT_INTENTS`, or `REGISTERED_EXTRAS` being re-declared there.

`ToolVerb.intent` is `string`, not a closed union, and must stay that way: a union in
a package that consumes nothing would go stale in the one direction that is invisible.

### Adding a slug — the exact steps

1. **Write the migration.** A new numbered `.sql` in `synap-backend/packages/database/migrations/`,
   `INSERT INTO "capability_intents" ("slug", "effect", "statement") VALUES (...) ON CONFLICT ("slug") DO NOTHING;`
   `effect` ∈ `read|write|act`. Never `drizzle-kit generate` — hand-write it, and mirror it into
   `0000_baseline_schema.sql` if it adds a table or column.
2. **Add it to mirror 1** — `ABSTRACT_INTENTS` (a SEED slug) or `REGISTERED_EXTRAS`
   (a post-seed row) in `packages/types/src/capability-intents/index.ts`. The pod's
   `ABSTRACT_VERBS` is `ABSTRACT_INTENTS`, so it follows. Then **`cd packages/types && pnpm build`** —
   consumers typecheck against the built `dist/`, so a skipped rebuild makes your gate lie.
   Post-seed rows today: `publish_post` (0284, write), `delegate_agent_task`
   (0314, act — every verb of an external-agent binding, `tools.config.agentBinding`:
   start / send / status / cancel), `read_webpage` (0329, read), `search_web`
   (0360, read), `edit_video` (0370, act — sends the person's video to an
   outside service; its one input, `{ video }`, is seeded on `input_schema` in
   the same file), `transcribe_media` and `download_media` (0413, act — media
   work on the person's computer; no app input yet), `provision_compute` and
   `release_compute` (0429, act — a cloud machine started for a required time
   to live and spend maximum, and stopped or destroyed; the contract is
   `services/compute/compute-contract.ts`).
3. **Add it to mirror 2** — the same two lists in the control plane's
   `capability-intent-vocabulary.ts`.
4. **Update the arity floors** — `SEED_SLUG_ARITY` / `EXTRA_SLUG_ARITY` in
   `packages/api/src/__tripwires__/intent-vocabulary-one-ssot.tripwire.test.ts`.
   These are the ONE place you must edit by hand, and the build stops until you do.

A slug in the table but missing from a mirror is **not silent**: every guard re-derives
from the migration SQL, so it is a red build — never a divergence nobody notices.

### What can still go wrong

- **A mirror can be added.** Nothing structurally prevents a third copy; the tripwire
  only polices the names it knows. This is why step 4 exists as a hand-edit floor.
- **A guard proves SAMENESS, never CORRECTNESS.** If every mirror and the migration agree
  on a slug that should not exist, all four guards stay green. The vocabulary's MEANING is
  reviewed by a human, not derived.
- **A new migration file is not auto-scanned.** Each parity guard lists its migration
  filenames. A slug added in `0295_…sql` is invisible to all of them until that list is
  extended — so extending it is part of step 1, not a follow-up.
- **`@synap-core/types` is published.** Mirror 2 ships to npm; changing it without a
  version bump leaves consumers on the old vocabulary.

---

## Worked example — "I want to track podcasts I listen to"

1. Inventory. `GET /profiles` → no `podcast` profile, no `podcast_episode`.
2. Decide scope. Podcasts/episodes are pod-wide (same podcast across workspaces).
3. Create two profiles (podcast + episode) or one (episode only, with the show as a string property)? Decide based on the user's intent. If they want to group episodes by show → two profiles. If one-level is enough → one.
4. For two profiles:

   ```
   POST /profiles { slug: "podcast", displayName: "Podcast", entityScope: "pod", uiHints: { icon: "radio" } }
   POST /profiles { slug: "podcast_episode", displayName: "Podcast Episode", parentProfileId: <articleId>, entityScope: "pod" }
   ```

5. Add properties on `podcast`:

   ```
   POST /property-defs { slug: "host",      valueType: "string" }
   POST /property-defs { slug: "rssUrl",    valueType: "string", uiHints: { inputType: "url" } }
   POST /property-defs { slug: "category",  valueType: "string" }
   ```

6. Add properties on `podcast_episode`:

   ```
   POST /property-defs { slug: "podcastId",       valueType: "entity_id", constraints: { targetProfileSlug: "podcast" } }
   POST /property-defs { slug: "durationMinutes", valueType: "number" }
   POST /property-defs { slug: "listenedAt",      valueType: "date" }
   POST /property-defs { slug: "rating",          valueType: "number", constraints: { min: 1, max: 5 } }
   ```

7. Tell the user. "I added `podcast` and `podcast_episode` to your pod with linking between them. You can create your first episode now, or want me to also add a view for it?" (Hand off to the `synap-ui` skill if they say yes.)

---

## Common mistakes — schema extension

1. **Creating a profile that already exists (e.g., `meeting` when `event` fits).** Always inventory first.
2. **Declaring properties inline on the profile object.** Properties are separate rows; use `POST /property-defs`.
3. **Using `string` for what should be `entity_id`.** If the field refers to another entity (host of a podcast), use `entity_id` + `targetProfileSlug`, and in a space `definition` or template add `relation: <slug>` so the link is created (without it no edge exists).
4. **Using `array` of strings for tags.** Tags are a built-in concept; reuse the `tags` property on `note`/`project` instead of creating a parallel field.
5. **Wrong `entityScope`.** Defaults to **`pod`**. Only set `entityScope: "workspace"` for process kinds (deals, pipelines). Do not pin people/knowledge to a workspace "to be safe."
6. **Creating an overlay when a base property is wanted.** Overlays only appear in one workspace. If the user wants the field everywhere, don't set `overlay: true`.
7. **Creating a custom profile when extension would work.** Child kind (`parentProfileSlug`) or a **facet on any kind** is cleaner than a twin slug.
8. **Treating facets as person/company-only.** A hat can sit on `item`, `task`, `deal`, …. `kind_mismatch` → widen `applicableKinds`, don't mint `seller` next to `vendor`.
9. **Twin `deal` slug for a price timeline.** CRM `deal` is a sales pipeline. A commercial snapshot with its own life is the deal _precedent_ (own kind) or overlays on the same kind — never a second profile named deal.

---

## When you need more — schema extension

- Full `valueType` reference + constraints + uiHints → **`property-types.md`**
- Inheritance, overlay scope semantics, pod-wide caveats → **`property-types.md`** §Scope
- Creating views over the new profile → install the **`synap-ui`** skill
- Creating instances of the new profile → use the core **`synap`** skill
