# Author & publish — the ONE write door

Every kind (workspace, capability, cell, view, …) publishes through the SAME door:
`POST /api/packages` → `publishPackageCore`. `synap market <verb>` is the CLI front
end (human, or an AI driving the CLI on the user's behalf — always say what you ran).

**Two distinct AI paths — don't conflate them:**

- **Publish to the MARKET (the shared catalog)** = human / CLI / browser only.
  Publishing a template to the CP catalog needs the user's CP session; an agent
  in the pod holds no CP credential (founder-gated trust boundary). So an agent
  _authors + drives the CLI_, or the user publishes from the browser wizard.
- **Author + PROPOSE an install** = agents CAN do this natively. The IS tool
  **`propose_workspace_template`** authors a full workspace definition and routes it
  through the pod's governed `/packages/apply` → a **reviewable proposal** carrying
  the whole definition (the user sees a live preview and approves). This is NOT a
  market publish — it installs the AI-authored template into the user's pod, governed.
  Use it when the user wants a whole workspace set up as a reviewable proposal.

**One space per main thing:** A space is the home of ONE main thing and moves it from state to state (posts, clients, software). It never ends, and there is one per main thing. A project can use several spaces: file each thing into the project (`file_into_project`) and link the project to the space (`project_use_workspace`). Never create a space named after a project, a brand or a client.

## The loop

```bash
synap market scaffold my-thing              # writes my-thing.template.yaml (refuses to overwrite)
# ...edit the file...
synap market validate my-thing.template.yaml
synap market publish my-thing.template.yaml            # PRIVATE by default
synap market publish my-thing.template.yaml --public    # opt in to sharing
```

### `scaffold <slug>`

Writes a minimal valid `<slug>.template.yaml` — `meta` (slug/name/description/
icon/color), `workspace` (name/description), and one starter profile. Refuses
to clobber an existing file — create-then-configure, never silently overwrite
an author's work.

### `validate <file>`

Runs the ONE shared validator (`validateTemplate` from
`@synap-core/workspace-templates`) locally — fast feedback before any network
call. Fix every reported error before publishing; the CP re-runs the same
class of check server-side and will reject an invalid definition (400).

### `publish [file]`

```bash
synap market publish [file] [--public|--private] [--from-workspace <id>] [--json]
```

- Validates first — a failing template is never published.
- Default is **private**; pass `--public` to share. `--private` is accepted
  explicitly if a script wants to state intent.
- `--from-workspace <id>` serializes a LIVE, already-built workspace into a
  template via the pod's own `POST /workspaces/:id/to-template` door, then
  publishes that — the fastest way to turn something you already built into a
  reusable package. It runs through the SAME validator as a hand-authored file.
- Writes go to `POST /api/packages` (upsert by `(slug, authorId)`; version is
  a content hash, so republishing identical content is a safe no-op — you'll
  see `outcome: "no-op"` vs `"created"`/`"updated"`).
- Slugs `foundation`, `crm`, `operations`, `content-os`, `enterprise-os`,
  `research-base` are reserved bedrock templates — publishing under one of
  those 403s; pick a different slug.

### Standalone non-workspace kinds (`--kind`)

A lone **cell** (a renderer — the code that draws an entity/cell) or **view** can
be authored + published on its own, same door:

```bash
synap market scaffold --kind cell my-card   # → my-card.cell.json  {category, slug, displayName, definition}
# edit the cell's code/definition
synap market publish my-card.cell.json       # category:"cell", same publish client
```

`--kind view` works the same, and so does **`--kind skill`** — a skill ships as its
own package now:

```bash
synap market scaffold --kind skill my-method   # → my-method.skill.json
# definition.skill = { slug, name, kind: "instruction"|"code", body | code, … }
synap market publish my-method.skill.json
```

Author a skill a template needs as its OWN package, never nested inside a
capability (the nested form still exists for a capability's own verbs, but it is
not how a space gets a skill). The `slug` is the skill's `load_skill` ref and
**cannot start with `system/`** — that namespace is reserved for seeded skills.

The door is category-gated: only `category:"workspace"` runs the WorkspaceYaml
validator + lossless normalization; every other kind is stored pod-native as-is (a
capability/cell/skill is NOT a WorkspaceYaml). A `category:"skill"` publish must
carry a non-empty `definition.skill` with documentation or code — the pod refuses a
bodiless skill at install, so the CP refuses it at publish.

**A capability param a person must supply** (a key, a token): declare how to
get it as `obtain` on the param, never as a path inside `description`:
`{"name": "calApiKey", "label": "Cal.com API key", "type": "password",
"required": true, "obtain": {"url": "https://app.cal.com/settings/developer/api-keys",
"steps": ["Open Settings, then Developer, then API Keys", "Create a key and copy it"]}}`.
At most 7 steps of at most 200 characters, and an `https` url (an `act` ask's
bounds); a definition breaking them is refused. The install proposal shows the
steps beside the field that takes the key.

**A capability that calls an outside service** (an API key, OAuth through Nango,
an MCP server): load `system/synap-market/connect-a-capability` first. It has the
connection kinds, a copyable example of each, what the person must do, every
error you will meet and the checklist before `market_publish`. From an agent
door, `run_capability market.scaffold {slug, category: "capability", auth: "api-key"}`
saves the API-key skeleton on the pod as a draft (no disk needed).

### Compose — ship a whole stack in one install

A template declares `dependencies[]` (`{kind, relation: compose|require}`) so
installing it installs its whole stack in one governed pass. The resolver
materializes **workspace / capability / cell / skill** dependencies today;
**view and workflow are accepted and composable but not yet installed
standalone** (pending appliers) — so a space can ship its cells + capabilities +
skills + a base workspace as ONE install. Compose, don't inline.

Author these BOTTOM-UP: publish the skill/cell/capability first, then the template
that requires it. `dependencies[]` is the INSTALL; the template's own `skills:`
block is the LINK to the space (and its mode). A link with no matching dependency
installs cleanly and links nothing — silently, because a missing dependency is
non-fatal by design (`required-absent` in the resolver's report, which you should
read rather than assume).

### `unpublish <slug>`

Flips a published package back to private (owner-only). ⚠️ Known gap: the CP's
PATCH validator doesn't yet accept `isPublic` on every deploy — if it 400s,
that's a server-side TODO, not something to work around; report it honestly.

## Server-side validation scope (important honesty note)

`POST /api/packages` validates **self-contained** templates (no `dependencies`
declared) with the full referential-integrity check (dangling profile refs in
views/entityLinks, missing view scope, entityLink predicates). A template that
**declares `dependencies`** (compose/require another template) passes through
this HTTP door **without** that validation — composition-aware server-side
validation is not yet wired for ad-hoc publishes (official templates are
validated corpus-wide from their YAML by the official publish (CI on app-bases
main, the one catalog lib) before it posts). Don't claim a composed publish was fully validated; say what actually ran.

**Official templates — ONE catalog, ONE writer.** Every official template, of
every kind, lives in ONE catalog package: `synap-app/packages/workspace-templates/`
(npm `@synap-core/workspace-templates`; a rename to `packages/catalog` /
`@synap-core/catalog` is planned, not done). By kind: workspaces in `src/*.yaml`,
then `capabilities/`, `skills/`, `packs/`, `automations/`, `views/`. Each file is one
manifest `{apiVersion: synap/v1, kind, meta, spec, dependencies}`. Its `README.md`
is the how-to. It has ONE writer, the lib `scripts/catalog-lib.mjs` →
`POST /api/packages` (`publishPackageCore`), and its normal caller is CI:
`publish-official-templates.yml` runs `scripts/publish-official.mjs` on every push
to app-bases main and publishes EVERY kind, tombstones included (a read-only
preview on PRs). **Landing the file on app-bases main IS the publish**: never hand
anyone a publish step after a merge. Content that waits for the founder's review
waits BEFORE it lands on main. `synap catalog publish --official [--kind k]
[slug...]` is the same lib by hand, for an emergency republish when CI cannot run:
its `synap login` session must own the `synap-official` vendor; it refuses a
non-official account before the preview, validates the whole corpus, previews the
diff against the live catalog, and asks before writing (`--dry-run` previews
only); `synap market publish --official` is its alias for `--kind workspace`.
`synap catalog validate|diff` are the read-only verbs. The CP never reseeds on
deploy, neither templates nor capabilities. `seed-templates.ts` and
`seed-capability-templates.ts` are insert-only, by-hand bootstraps for an empty CP.
A catalog change reaches pods only once it is on main and CI has published it. A
CP-door change ships CP-deploy first, then lands on main.
`definition.sourcePackage` (the `mergeCatalog` winner signal) is official-only:
the CP rejects it (403) from any other publisher, so never put it in an ad-hoc
package. Official capability keys are reserved: an ad-hoc publish of a capability
whose slug or `capability.key` matches an official one gets 409
`OFFICIAL_CAPABILITY_KEY_RESERVED`. Pick your own key. Never pass the official
`vendorId` to `market_publish` or publish an official slug ad-hoc — official
content is authored in the catalog, and landing it on app-bases main publishes it.

## Writing a process (a playbook that follows a kind's lifecycle)

The status belongs to the **kind or role**, never to a playbook. Its profile declares the lifecycle ONCE, in its
template:

```yaml
lifecycle:
  property: post-status
  options:
    - { key: Idea, category: open }
    - { key: Published, category: done }
    - { key: Archived, category: lost, humanOnly: true }
```

Every option has one category (`open · active · paused · done · lost`); rules read the category, names stay free.
`humanOnly` marks an option no agent sets; an agent's move into `done` or `lost` proposes. Every move goes through
the one status door (`moveStatus`; an agent sends `update_entity` with `expectedStatus`).

A playbook that works that lifecycle is a **process**: it FOLLOWS it. Its stages name options of it, its workers
start on it, and a person decides at the moments that commit the business. It never keeps a second status field.
The reference is Content OS "Produce Content" (`synap-app/packages/workspace-templates/src/content-os.yaml`).

**Official vs pod-local.** An official template or capability lives ONLY in the catalog
(`synap-app/packages/workspace-templates/`, by kind); landing it on app-bases main publishes it (CI). A
playbook, kind or automation an agent creates on a pod (`synap_create_playbook`, `synap_define_kind`, …) is
**pod-local**: it never reaches the catalog. To make it official, write it into the catalog file and land it
on main. A pod draft proposal mirrored into the catalog is a second copy: once the file lands, withdraw the
proposal; the review is the catalog commit.

| Field                           | Where                          | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subjectProfile.profileSlug`    | playbook                       | The kind or role the process works.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `subjectProfile.statusProperty` | playbook                       | Omit it: the pod follows the profile's declared lifecycle. If you name it, name that same property. A status worker on a role with no declared lifecycle is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `stages[].subjectStatus`        | stage                          | The IN-PROGRESS status (In Draft, Review): entering the stage moves the subject to it, through the door. Must be an **existing option** of the lifecycle — never invent one.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `stages[].onApproved`           | stage                          | The RESULT status (Scripted, Published, sent, won): reached when the stage's work is APPROVED — its `expectedOutputs` all delivered, else the next stage's gate passing. The subject holding it means the run stands at the NEXT stage. With neither, nothing writes it: whoever finishes the stage moves the subject. Must be an **existing option**.                                                                                                                                                                                                                                                              |
| `stages[].gate`                 | stage                          | `{kind: human}` at every commitment: send to a client, sign, pay, publish, won/lost, anything irreversible. `{kind: check}` only where the stage's own criteria can be verified. A gated stage writes its status only when the gate passes. A check gate judges the stage being LEFT, so never use it to guard an irreversible status.                                                                                                                                                                                                                                                                              |
| `stages[].onFail`               | stage                          | `{toStage: <key>}` — where a rejected gate sends the run (rework loop).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `stages[].criteria`             | stage                          | 2–5 binary statements; `check.kind` evidence (cheapest) · capability · judge · human.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `expectedOutputs[]`             | stage or playbook              | What the step must produce: `kind` + `label` + `relationToSubject` (an existing relation slug, or `none`). The UI shows what was produced from this.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Slot blocker fields             | session slot, not the playbook | An agent declares them on a session's outcome (`start_session` / `update_session`), not in an `expectedOutputs` entry: `blocks: {entityId?, to?}` (the thing held up, default the subject; the status it cannot reach yet, default its next), `blockerKey` (snake_case), `clearedBy` (exactly one of `{answer: true}` · `{intent}` · `{playbookId}` · `{capability}`). The thing stays in its status, marked blocked. Shapes: `asks`.                                                                                                                                                                               |
| `activators[]` (workers)        | playbook                       | `on`: `created` · `enters_status` (+ `status`) · `count` (+ `status`, `min` ≥ 2) · `schedule` (+ `cron`, `timezone`) · `manual` · `run_ended` (+ `playbook`, by name; `outcome`: `done` · `not_done`): a LINK, the next playbook starts on the same subject when the owner's run of that one ends; a loop of links or steps is refused. `size`: `per_thing` (default) · `per_moment` (count and schedule always are). `mode`: `propose` (default) · `run` when cheap and safe. `maxPendingApprovals` (default 20) throttles. Compiled to an automation the owner can pause; it fires once per thing per transition. |
| `humanOnlyStatuses`             | playbook                       | Legacy: the options no stage owns. Mark a person-only option `humanOnly` on the lifecycle instead; while `statusProperty` is set, `synap catalog validate` still checks that stages and this list cover every option.                                                                                                                                                                                                                                                                                                                                                                                               |
| `goalTemplate`                  | playbook                       | Placeholders are `{paramName}`. Never `@{arg:…}` (read-only legacy).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `page`                          | playbook                       | Its own page: a cell the SAME package ships in `cells[]`, spelled `cell:<slug>:<key>`, attached at install; one it does not ship is refused. `synap market publish --from-workspace` writes it. A version that drops it takes back the page it gave. A page a person chose, or took off, stays.                                                                                                                                                                                                                                                                                                                     |
| `params`                        | playbook                       | The subject is a `type: entity` param. A required param left unanswered becomes a question owed by the person, not an empty string.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Human moments use an `ask` on an owed slot: `confirm` / `choose` (one `recommended`) / `form` / `act` / `provide`
(connection, file or secret through the vault). Never ask for a secret in a form.

Validation: `synap catalog validate` (process contract, goal grammar, lifecycle coverage ratchet — the count of
lifecycle kinds with no process may only go down).

## What you're producing

A `PackageDefinition`: `_meta` (slug/name/description/icon/color/tags),
`workspaceName`, `description`, `profiles`, `views`, `entityLinks`, optional
`dependencies`. The scaffolded YAML and `--from-workspace` both produce this
shape — never hand-write JSON against the raw DB row shape.
