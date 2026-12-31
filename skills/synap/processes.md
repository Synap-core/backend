# Processes — a playbook that follows a kind's lifecycle

<!-- brief:start -->

A process = `synap_create_playbook` with `subjectProfileSlug`; it FOLLOWS the
lifecycle the kind or role declares (omit `statusProperty`, or name that same
property). Each stage's `subjectStatus` (entered) and `onApproved` (reached when its work is approved) is an EXISTING option of it (read it
with `synap_list_profiles` first — never invent one); `gate: {kind: 'human'}` at
every commitment, `onFail: {toStage}` for rework; typed `expectedOutputs`
(`kind`, `label`, `relationToSubject`); workers = `activators` (`on`, `size`,
default `mode: 'propose'`). What you create is POD-LOCAL, never an official
template.

<!-- brief:end -->

## Reading a process whole

`synap_list_playbooks({ playbookId })` returns the playbook in full (goal
template, stages, criteria, expected outputs) plus `process`, the playbook seen
whole: what starts it (its automations and workers), its steps, its checks, what
it moves (the subject kind's states and the step that owns each), its needs (each
`filled`, `empty` or `unknown` against the space's tools), its skills, its runs
(counts, recent sessions) and its health (a state and a reason code). A part the
pod could not read is named in `unavailable` and reads null or `unknown`, never
empty. `processWithheld` replaces it when your key's grant does not read every
part (automations, sessions, skills, tools).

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
| `activators[]` (workers)        | playbook                       | `on`: `created` · `enters_status` (+ `status`) · `count` (+ `status`, `min` ≥ 2) · `schedule` (+ `cron`, `timezone`) · `manual` · `run_ended` (+ `playbook`, by name; `outcome`: `done` · `not_done`): a LINK, the next playbook starts on the same subject when the owner's run of that one ends; a loop of links or steps is refused. `size`: `per_thing` (default) · `per_moment` (count and schedule always are). `mode`: `propose` (default) · `run` when cheap and safe. `maxPendingApprovals` (default 20) throttles. `params` (string values, not on `manual`): answers to the playbook's declared params this start fixes for every run it starts (`subjectId` names one fixed thing); an undeclared name denies the start, and two starts that differ only by params are two starts. Needs `subjectProfileSlug` (a schedule may run without). Compiled to an automation the owner can pause; it fires once per thing per transition. |
| `humanOnlyStatuses`             | playbook                       | Legacy: the options no stage owns. Mark a person-only option `humanOnly` on the lifecycle instead; while `statusProperty` is set, `synap catalog validate` still checks that stages and this list cover every option.                                                                                                                                                                                                                                                                                                                                                                                               |
| `goalTemplate`                  | playbook                       | Placeholders are `{paramName}`. Never `@{arg:…}` (read-only legacy).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `params`                        | playbook                       | The subject is a `type: entity` param. A required param left unanswered becomes a question owed by the person, not an empty string.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Human moments use an `ask` on an owed slot: `confirm` / `choose` (one `recommended`) / `form` / `act` / `provide`
(connection, file or secret through the vault). Never ask for a secret in a form.

A start keeps only the things it is for with `record: { filters: [{ field, operator, value }] }`: the filters lists and
views take, on a `per_thing` `created`, `enters_status` or `schedule`. `only` / `unless` are its older words.

Validation: `synap catalog validate` (process contract, goal grammar, lifecycle coverage ratchet — the count of
lifecycle kinds with no process may only go down).

## Declaring it over MCP

`synap_create_playbook` takes the contract as-is. Before calling it, read the
subject kind (`synap_list_profiles`) and copy the options of its lifecycle
property exactly. A kind with no lifecycle yet: `synap_declare_lifecycle`, or a
`lifecycles[]` step in the same `synap_capture` plan as the kind and playbook.

```json
{
  "name": "Draft a post",
  "goalTemplate": "Draft {post}",
  "params": [{ "name": "post", "type": "entity", "required": true }],
  "subjectProfileSlug": "post",
  "activators": [
    {
      "on": "enters_status",
      "status": "Briefed",
      "size": "per_thing",
      "mode": "propose"
    }
  ],
  "stages": [
    {
      "key": "draft",
      "name": "Draft",
      "category": "started",
      "subjectStatus": "In Draft",
      "expectedOutputs": [
        {
          "kind": "document",
          "label": "Draft",
          "relationToSubject": "made_for"
        }
      ]
    },
    {
      "key": "review",
      "name": "Review",
      "category": "started",
      "subjectStatus": "Review",
      "gate": { "kind": "human" },
      "onFail": { "toStage": "draft" }
    }
  ]
}
```

These are the Content OS post options; use the ones the kind really has. A
batch worker looks like `{ "on": "schedule", "cron": "0 8 * * 1", "timezone":
"Europe/Paris", "status": "Idea", "mode": "propose" }` (one session over every
post in Idea, Mondays at 8:00 Paris time; without `timezone` the cron is read in
the playbook owner's zone) or
`{ "on": "count", "status": "Review", "min": 5, "mode": "propose" }`.
An agent call lands as a proposal (`status: "proposed"` is success). The
playbook lives on this pod only; to make it an official template, a developer
writes it into the catalog (`synap-app/packages/workspace-templates`); landing it
on app-bases main publishes it.

## A collector: a playbook on no kind

Not every playbook follows a lifecycle. A collector gathers on a clock and owes
what it found: no subject (no `subjectProfileSlug`; in a plan step no
`subjectProfile`), so no stage `subjectStatus`; a `schedule` activator
(`{ "on": "schedule", "cron": "0 7 * * 1-5", "timezone": "Europe/Paris" }`:
the only activator a playbook on no subject may declare; without one a
person starts it); the
`expectedOutputs` each run owes (`kind` + `label`), and its sources: what it
reads, named in `tools` (a capability or a run tool such as `web_search`) and
in its `goalTemplate`. In a `synap_capture` plan it is a `playbooks[]` step
with the same body and no `subjectProfile`.

## Who runs it, the tools it needs, a step that is a playbook

A playbook, and each of its stages, can name WHO works it (`runner`) and the
TOOLS it needs (`requires`); a stage can also BE another playbook (`uses`).
All three are optional: without them a playbook runs exactly as before.

- `runner`: one choice, or an ordered list where each later choice is a
  fallback (at most 4):
  - `"synap_ai"`, or `{ "synapAi": { "persona": "<agents slug>" } }`;
  - `{ "agentId": "<id from synap_list_agents>", "preset"?: "<preset key>" }`
    (one agent of this pod: never in a catalog package);
  - `{ "role": "<agent role or preset key>", "computer"?: "<name or id>" }`;
  - `{ "engine": "<e.g. claude-code>", "computer"?: "<name or id>" }`;
  - on a stage only, `"self"`: the run's own agent (the default).
    Example: render on the Mac, else the devbox:
    `[{ "role": "video-render", "computer": "mac" }, { "role": "video-render", "computer": "devbox" }]`.
    `null` clears a playbook's runner. A choice made when running it comes
    first (`synap_start_session { templateId, launch: true, runner }`, the same shapes: a role, engine or
    list is resolved then, and nobody it names → refused), then the playbook's
    runner, then the person's remembered choice.
    A stage's runner can be chosen too: for a whole run,
    `synap_start_session { templateId, launch: true, stageRunners: { "<stage key>": <runner> } }`; while
    working, `synap_update_session { currentStage, stageRunner }` for the stage
    you enter (`"self"` = you do it; naming another agent asks the person
    first). A step with another runner gives that agent a turn on the same
    session; the reply's `stageRun` says who has it and whether it waits on
    tools.
- `requires`: capability keys (`["media-ffmpeg"]`), at most 16; a stage needs
  its own plus the playbook's. They are checked on the runner's computer
  before a step is handed over.
- `work` (the playbook only): how a run of it is worked, `"code"` (a git
  worktree and a branch on a computer) or `"work-folder"` (a folder of pod
  data, no git; the default). DECLARE `"code"` on a playbook that changes a
  repository: an agent is handed only the work it takes, and nothing is
  guessed from its outputs or params. A session with no playbook is code only
  when it declares a code deliverable (an outcome of kind `pull_request`,
  `branch`, `code` or `design`); otherwise it is general work.
- `tools`: what a RUN of it may use beyond the floor of its class, and ONLY
  these (a one-shot `generate` playbook gets no tools; a run of at most 2
  stages and no gate gets 6 reads; a longer one 26: the pod's core tools,
  the relation read, its own session tools `update_run`, `post_in_room`,
  `get_brand_kit`, and `list_playbooks`, `list_sessions`, `get_session`).
  Each entry is a run tool (`update_document`, `web_search`; the MCP
  spelling synap_web_search reads the same), an intent slug
  (such as search_external) or a capability name. A stage's `tools` narrows the
  playbook's while it is active and must be a subset (refused otherwise).
  A run on the pod's AI whose tools lack what a stage declares does not
  start; a stage with no `tools` of its own declares the playbook's run
  tools. A run writes only its OWN session and room (`update_run`,
  `post_in_room`, long runs); the pod closes its session when the turn ends
  and raises a stage's `endAsk`.
- `uses` (a stage): `{ "playbookId": "<id>", "version"?: n, "with"?: { "<its
param>": "<this run's param or subject path>" }, "outputs"?: { "<this
stage's slot label>": "<its output label>" } }`. Omit `version` to pin
  the playbook's current one: the pin holds when that playbook changes. The
  used playbook must be in the same space or pod-wide; a chain of steps that
  are playbooks has no loop and is at most 3 deep.
