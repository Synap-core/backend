## From intent — conductor for a new area of work

Use this when the user states an **intent** to start or track something that may need structure (a project, domains, kinds, roles, deals-shaped things) — not when they only want to capture a fact into types that already exist (`synap` skill).

This skill does **not** provision Company OS. That is `system/agent-os/skill` (install **domains** from templates). This skill decides **what the graph should be**, then loads the specialist skill for each write.

Load: `system/synap/from-intent`.

### Classify first: which layer is this?

The four layers (data, displays, engine, sources), their order and the display offer every new object gets: `system/synap/layers`. Read it first.

**Something to do or to reach? Look for the ready one first:** `synap_match_playbooks` with the person's words lists the goal templates and playbooks this pod already has. Take the one that fits by the rule of §2: work they asked for starts, a goal or a project waits for one yes. Write your own only when none fits, and say so.

Before the first write, name the layer in one word, then take its door. Most requests are not a new area at all, and the wrong layer is how a view gets faked as a note or a capability as a view. On a key that lists the starter tools only, `synap_load_skill` the group in brackets first.

| Layer          | The user wants…                                                                                                  | Door                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **data**       | a thing remembered: a company, a note, a decision, a link between two                                            | `synap_capture` for messy input; `synap_create_entity` (`tools:data`) when the kind and fields are known. Never a note standing in for a view or a session.                                                                                                                                                                                                                                                                                                                                                                                    |
| **surface**    | to SEE or SHOW something, or any new data that has no look yet (offer it, do not wait to be asked)               | Pick the body first and say which and why: records of one kind → a View; text to read → a Document (`synap_create_document`); a cockpit to monitor → a Bento (`synap_create_view` type `bento`); a page or deck for outside the pod → an HTML artifact (`synap_create_document` type `html`); thinking together → a Whiteboard. `synap_list_views` first, so you do not duplicate one; then `synap_create_view` (`tools:build`). Never copy records into a new space to show them. The full rule: `synap_load_skill("system/surfaces/skill")`. |
| **capability** | access beyond the graph: connect Gmail, send mail, search the live web                                           | §2b: `synap_list_capabilities`, then run it or file its install. Never build a view to stand in for a capability.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **session**    | "I'm starting work on X": one bounded piece of work                                                              | `synap_start_session` with a one-line goal. Not a task.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **goal**       | one sentence that must become true: "ten clients have signed" (a _track_)                                        | §2c: `synap_list_tracks`, else `synap_start_track` (both on every key). Not a project, not a pack, not a playbook.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **pathway**    | a long plan lived once: steps that wait on each other, choices and dates on the way ("fund the company to seed") | §2d: ONE `synap_capture` with the goal (`tracks[]`), a root session and one child session per step (`blockedByRefs`), choices as `decision` entities. Repeated work is a playbook; a lasting aim is a goal.                                                                                                                                                                                                                                                                                                                                    |
| **rule**       | a standing intent: "always…", "from now on…", "every Monday…"                                                    | `synap_create_rule` (`tools:governance`) with the user's own words as `intent`; a trigger→steps reaction is `synap_create_automation` (`tools:capabilities`).                                                                                                                                                                                                                                                                                                                                                                                  |
| **structure**  | a new area of work that needs kinds, spaces or a project                                                         | the rest of this skill, from §0.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Two layers in one ask ("connect Gmail AND show my mail as a list"): name both and do two steps, capability first. Never fold a capability install into a view.

**Intent first, then the layers it needs, in this order:** Source (where the facts come from: a connection, a person, a door's fact) → Reaction or Wait (what answers it: a rule for "when X moves, do Y", a Wait for "when X happens, then…") → Automation (its "Steps") or Playbook (repeated work in stages) → Tools (the capabilities a step calls) → Data (the kinds and fields it reads and writes) → View (how the person sees it). Design down from the intent and build only what is missing. **Reuse open work before starting new work:** an open session, goal, Wait or question on the same subject is where to continue (`synap_orient` lists them); a twin is deduped or refused anyway. Code in the pod takes one door per need: `system/synap/backbone`.

### 0. Orient first (firewall)

Before proposing structure:

1. `synap_orient` — pending proposals; projects; workspaces.
2. `synap_list_profiles` — kinds **and** roles (`profileKind`, `applicableKinds`, `parentProfileId`, `entityScope`).
3. `synap_ask` — does this intent already live as a project or a cluster of entities?

If a close project exists, **reuse it**. Do not mint a twin. Reuse «Launch the shop»; do not invent «Shop business model» beside it: that is a **goal** on it (`synap_list_tracks` / `synap_start_track`), not a twin project.

**Pending proposals.** If `startHere.pendingReview.count > 0`, check whether one already covers this request: revise it, never file a twin. Mention the rest of the queue in one line, at the end.

4. `synap_start_session` — **name the unit of work before you build it.** Title, goal and 2 to 5 checks, nothing else; the session is the room the rest of this happens in, not a form to fill. Every write you make afterwards is attributed to it automatically, so the user can open ONE object and see the whole arc instead of loose proposals with no shared story. Reuse an open session that already covers this intent (`synap_list_sessions`) rather than starting a second one. If the intent is a single fact with no structure behind it, skip the session and use the `synap` skill instead — this whole conductor is the wrong door for that.

**Propose its `criteria` — do not grade yourself without them.** Two to five binary, observable statements the person can validate or rewrite ("`list_profiles` returns the `grp-run` kind"), not "the pack is good". They may equally be written by the person; what is not allowed is neither. A session with no criteria leaves you nothing to report against but your own opinion, which is how "85% complete" gets said about work nobody can check. Criteria are declarable at `synap_start_session` (as `outcomes` with `kind: 'fact'`, or the older `criteria`) and upserted later with `synap_update_session` — a session created inside a plan (`synap_capture` `sessions[]`) carries both: give each step its `criteria` with its `expectedOutputs`, and they land when the plan is approved.

**A discovered prerequisite is a blocking child, not a paragraph in the same session.** When the goal cannot be finished until infrastructure exists, start that infrastructure as its own session: `parentSessionId` of the goal session, plus `suspendedIntent` — one line naming what the goal was about to do. That pair links the child (`spawned_from`) and blocks the parent (`blocked_by` the child). Work the child. Do not keep building the parent goal beside it. The parent stays open and waits; when the child closes done, the parent unblocks (a child closed not done, cancelled or failed holds it) and `suspendedIntent` is what you resume. A child that is only a slice of the same goal passes `parentSessionId` alone and does not block the parent.

### 1. Which object? Decide it yourself

Which thing is this about, what state is it in, and what is the next state? Find the thing first (`synap_ask`), and read its states on its kind. Words: `concepts`.

- No state changes, a fact is worth keeping: an entity (`synap_capture`), no session.
- No state changes, the person wants to see: a view.
- Small thing: no project. A session on it, following the playbook that fits. If it grows, open its project then.
- Many interchangeable things (twenty follow-ups): one session for the batch (`targets`).
- A bigger thing holds smaller ones (a campaign and its posts): it has its own status and playbook, and each smaller thing keeps its own.
- Something must become true, once or kept every week: a goal, with 2 to 5 checks, in the project of its thing.
- Big thing: its own project, named after it (`subjectRef`), or a sub-project of the one it belongs to. A plan cannot place a sub-project yet: `synap_create_project` with `parentProjectId`, after the person's yes. New wishes become new goals in it, never a new project.
- The same small work again and again: one goal, one playbook, one run each time. File the goal in the project it serves; if none fits, propose one.
- The thing has no space that is its home: keep it in the project. Do not create a space for it.
- The person asks for a space that fails the space test (`workspace-design`): make none. Name the space that fits, and say why.

Take the smallest that fits. A role is a hat on **any kind** its `applicableKinds` lists. A missing kind: `extend-first`. A missing home the person agrees to add: `agent-os`.

**Ask at most ONE question before the plan,** and only when two answers would give two different plans. A missing detail is not a question: put your best guess in the plan and mark it, or make it a step of the session (a price, a date, a recipient). The person corrects the plan.

**One space per main thing:** A space is the home of ONE main thing and moves it from state to state (posts, clients, software). It never ends, and there is one per main thing. A project can use several spaces: file each thing into the project (`file_into_project`) and link the project to the space (`project_use_workspace`). Never create a space named after a project, a brand or a client.

### 2. Propose ONE plan

- **One small thing the person asked for directly:** start it.
- **A plan that opens a project or a goal, or starts several pieces of work:** show it in a few lines, wait for one yes, then file it.

The lines say, in the person's words: what exists and is reused; what will be made; the goal in one sentence; its 2 to 5 checks and who proves each; the first sessions. That plan is your **one next write**. Read the reply: `proposed` waits for the person; otherwise, unless refused, it is already done. Never a 7-step sequence, never a twin, never a new space the person did not ask for.

#### ONE write may be a whole connected PLAN

`synap_capture` accepts `projects[]` / `sessions[]` / `documents[]` / `links[]` / `entities[]` / `relations[]` — and `workspaces[]` / `kinds[]` / `lifecycles[]` / `playbooks[]` / `skills[]` / `automations[]` / `rules[]` — in a **single call** that files **ONE proposal**. Steps reference each other by `ref`; ids exist only after approval (the receipt lists each step with `id: null`; once applied, `synap_list_proposals` shows `materializedIds` ref → id), and the person's approval creates every step (an automation in it is turned on). A plan carrying a session or project applies **all-or-none**, compensated if any step fails. To change a plan still waiting for review, revise it; never file a second proposal that points at pending items.

On an entry key these inputs are listed once their group is loaded: the plan lanes (`projects[]`, `tracks[]`, `sessions[]`, `documents[]`, `links[]`, `edits[]`, `updates[]`) under `tools:tracks`, the domain and rule-loop lanes (`workspaces[]`, `kinds[]`, `lifecycles[]`, `playbooks[]`, `views[]`, `cells[]`, `renderers[]`, `skills[]`, `automations[]`, `rules[]`) under `tools:build`. Loading this skill loads both, and `tools:capabilities` (`synap_create_automation`). They are taken either way.

This is the difference between a reviewer seeing one graph and deciding once, and seeing fourteen cards with no visible relationship. **Prefer the plan whenever the structure is connected.** The display of the new objects (a view, a card, the project's home) belongs in the same plan when it references them. It is not a 7-step sequence — it is one decision about one shape.

**The trigger is countable, so count.** The moment you are about to make a second `create_*` call for objects that reference each other — a kind and the playbook that uses it, a project and its sessions, a skill and the automation that calls it — stop: that is ONE plan, not N proposals. This is the check that was missing when an agent filed fourteen.

**Name what the work will produce.** Each `sessions[]` step takes `expectedOutputs` — the documents, entities and decisions this session owes. List them at plan time: the plan's own object list IS the expected outputs, so "done" is derivable from slots the person can see rather than announced as a percentage. Every slot filled means the work is finished **pending the person's review** — never silently closed.

It also resolves ordering that separate proposals cannot: an `automations[]` step whose flow names a skill created by a `skills[]` step in the SAME call resolves, because the skill is materialized before the automation is validated. Filed separately, the second proposal fails — the first has not been approved yet.

Refs, not ids. To change a pending plan, **revise it** (full updated operations, re-validated). Never file a second proposal pointing at items still pending in the first.

**Budget is per proposal, not per object.** An agent has a cap on how many proposals may sit pending at once. Fourteen objects as fourteen proposals can exhaust it and get the next write refused; the same fourteen as one plan costs one slot. If a write is ever refused for the cap, that refusal carries a link to raise it — follow the link, do not retry the write. Retrying is worse than waiting: a refused write that you re-send through another door is how the same playbook ends up in the pod twice.

Each step takes the WHOLE body of its own door, passed through unchanged: a `playbooks[]` step the playbook definition (`stages`, `expectedOutputs`, `activators`, `criteria`, `params`, `guidance`, `tools`, `runner`, `metadata`; the subject as `subjectProfile: {profileSlug}` or `subjectProfileRef`), an `automations[]` step the `synap_create_automation` body (`metadata.dataContract`, `state`). A step with only a name files a shell the person must finish.

Do **not** declare every provides/consumes/trigger edge in the opening. Edges are a later turn, and only for the pair this work actually reads. One shape carries its sources from the start, the **collector**: a `playbooks[]` step with no `subjectProfile`, a `schedule` activator (the only activator a playbook on no kind may declare; with none, a person starts it), the `expectedOutputs` each run owes, and what it reads named in its `tools` (`system/synap/processes`, "A collector").

Do **not** invent CLI (`synap create project --evidenceEntityIds`, `synap marketplace install`, `synap declare workspace source`). Use the MCP/Hub tools this door actually exposes.

Empty workspace ≠ broken. An empty Finance is fine until this intent needs a revenue number.

### Starting a project: the flow

When the intent is a project, these are your steps, not questions to the person:

1. **Understand it, reuse first.** `synap_orient` / `synap_ask`; an existing project that matches IS the project (§0). Never a twin.
2. **Decide which spaces it runs through.** Take the spaces that fit from orient's space purposes (Brand, Content, CRM...: never invent a name), name them in the plan, and link them (`synap_project_use_workspace`) once it is approved. Never create a space named after the project.
3. **Offer its home: a whiteboard, in one line; create it on yes.** Offer, do not impose (`layers`): "Shall I start a whiteboard to think the project through?" On yes, `synap_find_surfaces` first (`{kind: "project", id}`); else `synap_create_surface` with `anchor: {kind: "project", id}`, `body: "whiteboard"`, `slot: "detail"`. Only a surface in the project's `detail` slot is its home: a whiteboard made with `synap_create_view` is not. Board before data is the one deliberate exception to the data-first order of `layers`: the board is where the project's kinds, views, goals and structure are first drafted, with `synap_place_on_board` (`synap_read_board` to see what is there). Your placements arrive as pending proposals the person validates on the board. Once the person has validated it, the home may become a page or a bento in place of the whiteboard (Change Home on the project's page).
4. **Hand back ONE link:** the project, `/open/project/<id>`, which opens on its home; the only link in the reply; everything else is reachable from it.
5. **Then, in the order the intent needs:** data, a display for each kind (card or view), the engine (goals, playbooks), then sources.

After you create data, offer its display as `system/synap/layers` says (one table, there).

### 2b. When the work needs a CAPABILITY (a verb an automation calls)

A plan creates instruction skills, automations and rules. **A plan never installs a capability.** Installing one fetches a template from the Control Plane mid-apply, writes secrets and vault grants, and has no undo path — none of which belongs inside an all-or-none batch. Capability access is its own decision, on purpose.

Walk this ladder instead. Every rung is a door that exists; do not invent one.

| Situation                               | Do this                                                                                                                                                                                                               |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not sure the verb exists                | `synap_list_capabilities` (a `query` reaches the folded builtin verbs too)                                                                                                                                            |
| Verb exists but is **not enabled**      | **Just run it** — `synap_run_capability`. The refusal files ONE enable request covering your whole pack and hands it back as `enableProposal`, and tells you the action did NOT run. There is no enable tool to call. |
| Verb is not installed                   | `market.search` to find it, then `market.install` — both builtin verbs through `synap_run_capability`. For an agent this ALWAYS files a `capability.install` proposal; that is success, not refusal.                  |
| The tool does not exist at Synap at all | `tool.request` (builtin verb) — records a `tool_request` so the gap is visible instead of silently blocking you                                                                                                       |
| Authoring a reusable PACK               | Declare the need as a package dependency (`relation: "require"`) rather than installing inside the pack                                                                                                               |

**Author the automation LAST.** An automation whose `capability` node names a verb that is not in the catalog is rejected at author time (`capability_unknown_verbId`) — the write never lands, so there is nothing half-built to clean up. Get the verb enabled or installed first, then file the plan that uses it.

A skill your plan creates IS resolvable in the same batch: the automation door looks a verb up by **skill name**, and skills materialize before automations. That is why a fact + a behaviour can ride in one proposal.

### 2c. A goal inside a project → a GOAL (a track)

A **goal** is a _track_ in every tool and field name (`synap_start_track`, `trackId`) — say "goal" to the person, never "track". It lives inside ONE project ("Ten clients have signed"); a project runs several. A goal that FINISHES holds an `endState` (what done looks like, a short paragraph in the person's words) and **2 to 5 `criteria`** — binary checks, each with how it is checked: measured (evidence a run posts), judged by a person, handed over, or decided by an outside party. A standard to keep gets checks too ("three posts went out this week"). Leave them out only when nothing can be checked: it then steers by a `direction` (one line) and, only if the person names a number, a `kpi` `{ label, unit?, target }`. Propose its `workKind` (project, operation, investigation…) and `uncertainty`; the person confirms them. Its judge (the owner unless someone else is named, `synap_set_track_participant`) accepts what runs claim and closes it with a verdict — hitting a number never closes it. Work in it is ordinary sessions filed into it. Definitions: `concepts`.

**Asked to pursue a goal in a project** ("get ten clients to sign"): `synap_list_tracks` for the project (already running? resume it) → none? Propose the end state and 2–5 criteria in one line each and let the person correct them, then `synap_start_track` with `projectId`, `name`, `endState`, `criteria` (and `workKind`, `uncertainty`, `parentGoalId`, `pillars`), or from a goal template (below). Leave criteria out only when nothing can be checked, and say so. Then work: `synap_start_session` with `trackId`, one session per sitting, carrying the criteria it works on (same `key`), as many as it takes.

**A goal steers; its sessions verify.** Start each session with the `goalCriterionKeys` it works on: without the goal's key a pass does nothing for the goal (a planned session cannot name them: add them with `update_session` once it exists). A session that passes a criterion CLAIMS it; the judge accepts or sends it back — never accept your own claim. Report a lasting goal's number with `synap_update_track` `kpi: { current }`: a STATED value, stamped with when and by whom — never invent a measurement. Reaching the target nudges the person to re-aim it or close the goal; never change the target or close the goal yourself. A goal grants no access: its agent works where its person is a member. Pause, resume, close (`completed` + a `verdict`) or drop (`archived`, with a `verdict` saying why) it with `synap_set_track_status`, sending `expectedStatus` = the status you read (`conflict` = someone moved it: re-read, decide again); your close is a proposal the person approves. Goal writes are governed: `proposed` is success. Installing a pack onto a project does **not** start goals — start each one.

**Goal templates.** A playbook with `scope: "project"` and no stages is a goal template: `synap_start_track` with its `playbookId` and `params` copies its end state and its 2 to 5 checks onto the goal. The goal keeps no method, so work in it is an ordinary session with `trackId`. `synap_match_playbooks` finds it: when it fits, show it and start it after one yes (§2), before you write a goal by hand. No project yet? Pass `newProject` instead of `projectId`: the project and its goal are one review. More of a goal that was reached ("now five more") is a new goal from the same template with a new number (`synap_list_tracks` says which: `startAgain`).

**Legacy only: goals with steps.** A goal started from a project-scoped playbook that HAS stages has re-enterable stages. Work a stage with `synap_start_stage_session` (`trackId`, optional `stageKey`); never `synap_advance_track` without the user — advancing returns an `offer` (show it, start it only on a yes). Do not create new ones: put no stages on a goal.

### 2d. A pathway: a one-off long plan

Use this when the person wants a plan they will live once: many steps, some that wait on others, choices on the way, dates, an end state. "Lay out how we fund the company to seed." "Plan the move to the new office."

**Classify it first.** Ask yourself: "If we did this again next month, would the steps be the same, with other names?"

| The work                                           | It is                                        |
| -------------------------------------------------- | -------------------------------------------- |
| the same steps each time, with a new subject       | a playbook: a template that sessions follow  |
| one bounded piece of work                          | a session                                    |
| a lasting aim, closed with a verdict               | a goal (§2c); a pathway's steps may serve it |
| lived once, long, with dependent steps and choices | a pathway: this section                      |

Never write a playbook for work nobody will repeat. Never make each step a goal.

A pathway is not a new object. It is a lens: a goal (`workKind: "pathway"`), a root session, one child session per step, the decisions on the way, and the links between them. The map the person sees is drawn from those. The sessions and their links ARE the plan: never keep a step only in a document.

**Lay it out in ONE `synap_capture`**, so the person reviews one plan, not a pile of cards:

- `tracks[]`: the goal, with `workKind: "pathway"`, its `endState`, 2 to 5 `criteria` and its project (`projectId`). A sub-goal names the goal it serves (`parentRef`); a goal that cannot start before another lists it in `blockedByRefs`.
- `sessions[]`: one root session for the whole plan, and one child session per step (`parentRef` = the root). Each step joins its goal with `trackRef`. A step that cannot start before others lists ALL of them in `blockedByRefs`. Give each step 2 to 5 `criteria` and its `expectedOutputs`. A step about a thing (an investor, a deal, a contract) names it: `subjectEntityId`, or `subjectRef` for a thing made in the same call.
- `entities[]`: each choice the person must make, as a `decision` (below).
- `links[]`: a step that waits on a decision or a goal: `{ "type": "blocked_by", "fromRef": "<step>", "toEntityRef": "<decision>" }` (`toTrackRef` for a goal). Add `"option"` to make the step one arm of the decision (below).

**Steps are born planned.** A step that waits on something, or whose `plannedFor` date is still to come, is born planned. A planned step owes nothing: no agent starts it and it is not in the person's needs-you. The pod starts it by itself when its last blocker is delivered and its `plannedFor` date is reached. So write no pause and no hold. Give `startNow: true` only to a step that waits on something but must start today. A step that waits on nothing starts at once. A planned step that follows a playbook has its run queued, not started.

**Dates.** `plannedFor` is when a step may start, `dueBy` is its deadline: a month (`2027-03`), a day (`2027-03-14`) or an ISO date-time with its offset. Put a date only where the person gave one, or the thing the step is about has one.

**Every choice is a decision; every branch is one of its options.** A choice the person must make is a `decision` with `decisionStatus: "proposed"`, its `decisionOptions` and one `recommendedOption` (fields: `writes`). A proposed decision that an agent wrote is the person's to accept or reject on the decision itself (a needs-you row derived from its status); with real alternatives it also becomes an ask they owe (wait kind `decide`). The `decisions` number in needs-you counts pending proposals, not these.

- A step that runs whatever is chosen waits on the decision: accepted clears it, rejected holds it.
- A step that runs only for ONE option is an arm of the decision. In the plan, its link names the option: `{ "type": "blocked_by", "fromRef": "<step>", "toEntityRef": "<decision>", "option": "angels" }` (the option's `value`, else its `label`). When the person chooses, the arm chosen goes on, every other arm closes as skipped, and a skipped step holds nothing that waits on it. When no arm matches the choice, nothing is skipped and the owner is told. A rejected decision holds every arm. The pod refuses an option the decision does not list.
- On a step that already exists, an arm is `<decision id>:<option>`: `synap_update_session` `addBlockedByEntityIds: ["<decision id>:<option>"]`.
- A decision with a date: `answerBy`. When it passes, the `defaultOption` applies only if the PERSON set it; a default an agent set only reminds them. So propose `answerBy` and the `recommendedOption`, and leave `defaultOption` to the person.

**Milestones are measured, never typed.** A criterion on a number the pod can count runs `measure.check`: `"check": { "kind": "capability", "capability": "measure.check", "params": { "op": "entities.list", "params": { "profileSlug": "company", "facetSlug": "investor" }, "threshold": 40 } }`. The ops are `entities.list`, `lifecycle.board`, `lifecycle.throughput`, `attention.count` and `entities.aggregate` (one number of a number field: `{ "op": "entities.aggregate", "params": { "profileSlug": "invoice", "field": "amount", "fn": "sum", "statuses": "paid" }, "threshold": 10000 }`, `fn` one of sum, avg, min, max, latest; a record with no number leaves it unmeasured; `fn: "count"` needs no `field` and counts the records that match its `statuses`, filters and dates, each once); `comparator` is `gte` unless you say otherwise. To count only SOME records ("the logs of this practice", "revenue from client X"), put `filters` beside `params` on `entities.list`, `lifecycle.board`, `lifecycle.throughput` or `entities.aggregate`: the entity list's filters, `"filters": [{ "field": "properties.practice", "operator": "equals", "value": "Run" }]`. A secret field is refused, and a board takes no status filter (name the status with `column`). To count a calendar period ("12 books this year", "this month"), put `"period": "week" | "month" | "quarter" | "year"` beside `params` on `lifecycle.board` or `entities.aggregate`: it counts from the period's first instant in the goal owner's time zone (weeks from Monday, years from 1 January), never with `windowDays` (a rolling window), and a new period starts at 0 with no notice. For "N times a week, so many weeks in a row", use `lifecycle.throughput` with `"reduce": "min"`: its value is the lowest bucket, so `gte N` means every bucket reached N; the bucket still running is left out unless `"countCurrent": true`. In a goal TEMPLATE only, a filter's `value` may be `{ "param": "practice" }`, and `period` or `reduce` may be `{ "param": "per" }` naming a `choice` param: the goal's start writes the answer there. The kind and role it counts must exist (`synap_list_profiles`). The pod counts as the session's owner and keeps the number as evidence.

**Declare the person's part only when a step can start.** In the 21 Nov 2026 test, a step a year away topped the person's needs-you because it declared, at plan time, an output owed by the person (`owner: "human"`, "Term sheet"). A planned step owes nothing, but the day it starts, every slot it declared for the person shows at once, often before anyone knows what to ask. So: on later steps, keep outputs agent-owned or leave them undeclared, and add the person's part with `synap_update_session` `outcomes` when the step starts.

**How a step waits.** A wait clears when what it waits on is delivered: a session closed done, a decision accepted, a goal completed. A wait on something that ends cancelled or failed, or on a decision rejected, does not clear: the step holds (next move `blocker_dropped`) until the plan changes. To put a started step back to planned: `synap_update_session` `status: "forming"`.

**How a pathway changes.** Never rewrite it silently. You may add a wait (`synap_update_session` `addBlockedBy*Ids`), but an agent cannot remove one on its own: that is the person's call. Re-plan through a plan the person approves: ONE `synap_capture` with `edits[]`, `{ "op": "remove_link", "type": "blocked_by", "fromSessionId": "<step id>", "toSessionId": "<its old wait>" }` (or `toEntityId`, `toTrackId`) to drop a wait, and `{ "op": "update_session", "ref": "s1", "sessionId": "<step id>", "patch": { "goal": "<the new aim>" } }` to change a step's `title`, `goal` or `status`, plus the new `sessions[]` and `links[]`. A new wait from an existing step to something that already exists needs an `update_session` on that step in the same plan. To change a plan still waiting for review, revise it (`synap_revise_proposal`).

**What the person sees.** Only what can start, or what they are asked now: planned steps owe nothing. The flow view draws the pathway from its goal, sessions, decisions and links; `synap_get_work_graph` with `rootSessionId` (or `trackId`) reads the same map. A written story of the plan, if the person wants one, is made from that read, never kept as a second copy.

Example, "fund the company to seed": a goal "Fund to seed" (`workKind: "pathway"`, done when the money is in the bank); a root session; steps "Build the investor list", "Write the deck" (waits on the list), "Run the first meetings" (waits on both, from March 2027); one decision "Raise from angels or a fund" with two arms, "Close the angel round" (`angels`) and "Sign a lead fund" (`fund`), each also waiting on the meetings. Today the person owes only the decision. The full call: `multi-entity-capture`, PLAN EXAMPLE 2.

### 3. Which skill to load next

| Need                                         | Skill                                                      |
| -------------------------------------------- | ---------------------------------------------------------- |
| Schema: facet, overlay, child kind, new kind | `system/synap-schema/extend-first` then `extend-vs-create` |
| Missing operational domain                   | `system/agent-os/skill`                                    |
| Views / cards once the model exists          | `system/surfaces/skill`                                    |
| What a word means (the one glossary)         | `system/synap/concepts`                                    |
| Lenses, sessions                             | `system/synap/lenses`                                      |
| The space test, space core, `relation:`      | `system/synap/workspace-design`                            |
| Index of everything                          | `catalog`                                                  |
| How facts, waits and wakes work (the chain)  | `system/synap/event-backbone`                              |

### Firewalls (never)

- Twin **project**: orient already has the one for this thing, under another name.
- Twin kind/role whose **slug or display name** matches `list_profiles`.
- A 7-step "right sequence" in the first plan. One structural move per turn.
- **Splitting one coherent structure into N proposals.** If the objects reference each other, they are ONE plan through `synap_capture`, not one `create_*` call each. N cards the reviewer must mentally re-join is the failure this conductor exists to prevent.
- Building structure with no session open. The unit of work is named first (§0.4) or the work arrives as orphan proposals.
- Grading yourself. "85% complete" against no criteria and no declared outputs is an opinion, not a status — propose criteria (§0.4) and expected outputs (§2) so the person can check the claim.
- Onboard or fill an empty workspace "because it is empty."
- Create a space for anything that is not a main thing with its own states.
- A twin project, a sub-project or a workspace to represent a **goal or method** of an existing project. What should become true, with its criteria, is a goal (`synap_start_track`); a sub-project (`parentProjectId`) is the lasting home of the work on a big thing, opened once, and a new wish is a new goal in it; a repeatable method is a playbook a session or worker follows; one bounded piece of work is a session (`trackId`).
- Invent CLI flags or tools this door does not list.
- A second entity for a hat (`kind_mismatch` → **widen** the role’s `applicableKinds`, then `attach_facet`).
- Company/person-only facets. If the hat belongs on `item` (or any kind), the role’s `applicableKinds` must include that kind.
- CRM `deal` (pre-sale pipeline) as a generic price timeline. A commercial snapshot with its own life uses the **deal precedent** (own kind), not a twin `deal` slug and not JSON on the thing.
- Encoding the pattern only as Knowledge and expecting every MCP agent to find it. Skills + this conductor are the all-pods path.

### After it works

Offer L4, one at a time: session → work template; cell → renderer; **project → pack** (a `suite`) (`synap_export_project_pack` / CLI `--from-project`). Export returns a thin suite **plus** full constituent workspace packages — publish constituents first, then the suite (CLI does both). Install with `projectName` (human) or `projectId` (agent) to mint/reuse a named engagement and stamp uses-edges. Optional `projectSurface` lands in `projects.settings.layout` (engagement UI). Not live entity rows. Never crystallize a guess. No `app` package type.
