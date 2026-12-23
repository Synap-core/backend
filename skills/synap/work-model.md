## Work model — how work is shaped on a pod

Load this before you plan, start or run work, or author a process. The long form is the pod document "The Synap work model" (36878a70-6cbb-4122-8bfa-288fdbd65218); the words are in `concepts`.

### Direction (18 Nov 2026)

Work is one chain. A **project** serves a **goal** and uses **spaces**; each space is a **pillar** of it. A pillar holds the **kinds** it produces. Each produced kind has a **playbook**: "when / if … do …". A playbook works through **runs**, one thing (or a batch) at a time. A run's **outputs** carry the **criteria**: the session is done when its outputs pass. **Needs you** holds only a grade or an action only the person can do; everything else is a receipt. Runs teach the playbook: a run that found a wrong or missing step proposes the change. On the Synap team pod: living document b60c4f03-ca82-4226-b16e-cc7ad6ab9420, end-state page 83bdbe65-7cab-4c02-af3e-4ee39803ce9a, plan 8daa514b-db0e-4316-8fde-723b51ececa8.

### Why

A process is the life of a **thing**, not a script. A lead, a post or a feature has ONE status. Boards, workers, sessions, goals and history read that status or move it through ONE door. So "when a post enters Review, run the review" is one rule, "how many leads reached Qualified this month" is a count, and a person and an agent can work the same thing without overwriting each other. Before, each playbook kept its own stages and status field, and the same fact lived in three places.

### The nouns

| Noun                | What it is                                                                                                             | Not                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| **Project**         | a commitment, and a lens across spaces                                                                                 | a method, a domain                           |
| **Pillar**          | a space the project uses (the project-to-space link) with a purpose; its health is read from the goals that advance it | an entity kind; the Content OS `pillar` kind |
| **Goal** (optional) | in one project (a _track_ in tools): direction, criteria, the workers it turns on; its judge closes it with a verdict  | a list of stages                             |
| **Thing**           | any entity: one kind, maybe roles, one status per kind or role                                                         | a second entity for a hat                    |
| **Session**         | the unit of work that closes: goal, criteria, room; one thing or a batch                                               | a "run" because it follows a method          |

Not nouns (nobody manages them as objects): a **pipeline** is a view of a lifecycle; a **worker** is configuration (a method + a trigger + a size); a **method** is a playbook a session may follow; a **check** is a recurring verification.

A **pathway**, a one-off long plan (lived once: steps that wait on each other, choices on the way), is not a noun either: it is a goal (`workKind: "pathway"`), a root session, child sessions linked by `blocked_by` and born planned, and `decision` entities for the choices. How to lay one out: `from-intent` §2d.

How they relate: a project files things; each kind or role declares one **lifecycle** (its status list); its **pipeline** is computed (columns = the options in order) and `flow.of` reads it with the stage that owns each status; a status change fires **workers**, which start **sessions** carrying the project, the goal and their **targets**; a session moves each thing's status through the door. **Hand-off is a role:** a won deal makes the party a client (attach the role); nothing is copied.

### Three tenses of a thing

- **Past = history.** Every status change is one transition event: from, to, who, which session, why, and, when an automation of the pod made it, the move that caused it (`cause`).
- **Present = status.** One value per kind or role, in its own column.
- **Future = agenda.** Tasks and events linked to the thing, with an owner. _(Planned, wave 4.)_

### Five categories

Every lifecycle option has one fixed category: `open · active · paused · done · lost`. Names are free; rules read the category. An agent moving a thing into `done` or `lost` proposes by default; an option marked `humanOnly` is never set by an agent. A space may ADD options; it never renames, removes or recategorises one.

### The one door

Every status change — your call, a board drag, a method's step, a sync — goes through `moveStatus`. As an agent: a kind's status = `update_entity` with the lifecycle property set to the new value AND, over MCP, `expectedStatus` = the status you saw (the in-app `update_entity` has no `expectedStatus` yet; the door still checks the lifecycle); a role's status = `update_facet` with the role's status field in `properties` AND `expectedStatus` = the status you saw (over MCP: `synap_update_facet`, backend#863; the in-app agent: `update_facet` `status`).

- `conflict` (with the current status) is normal: someone moved it; re-read and decide again. A person's move always wins.
- `proposed` is success (a done/lost move, or governance said review).
- A refusal naming the valid options means the value is not in the declared lifecycle: pick one of them.
  Never invent a status, never keep your own stage field.

Things are not the only subjects of the door. A goal, a session, a playbook run, a proposal and an owed slot (an ask or a declared output) move through their own door the same way, and each move is one transition event (`track.…`, `focus_session.…`, `playbook_run.…`, `proposal.…`, `slot.transition.completed`). A hold may wait on any of them moving.

### Automations the pod applies: moves that follow other moves

Some moves follow another move on their own. Each is an **automation** the pod applies ("rule" or "reaction" in code), listed with the person's own automations, marked Built in or Declared on a link, and each can be paused for the whole pod.

- **An outcome is met wherever it was filed** (built in). When a proposal is approved (by a person, or let through by a rule), every open outcome whose `ref` names what it approved is met, in every session of its owner, not only the one it was filed under. A merged pull request does the same for every outcome whose `ref` is that PR.
- **A run that stops early goes to Needs you** (built in). A run that stops with stages left asks the person "Continue at <stage>?"; its session pauses, held on the person, and resumes when they answer. A run a worker started fails with its reason instead.
- **A roll-up** (declared on a link). The relation between two kinds may declare `{kind: "rollup", to?, parent?, terminal?, chains?}` (`profile_relations.metadata.reactions`): once every part that is not lost is done, and at least one is, the parent moves to `to`, else to its next status. The thing's page shows the progress ("3 of 5").

Every one acts as the system, on the person's own declaration; it is not the AI. It moves the target through the target's own door from the status it read, so a person's move always wins. A move into done or lost is a proposal unless it says `terminal: "apply"` (the outcome one does: the approval was already the person's call). The target's history names the move that caused it. A move one made sets off others only when it `chains`, never more than 3 deep. One that skips a move logs why. Read the ones around a thing with `statusOf` `include: ["reactions"]`.

### Where a kind stands: the flow read and the blocker

**`flow.of` is the one read of a kind's flow.** tRPC `flow.of`, Hub `GET /api/hub/flow`, MCP `synap_get_flow`: one function, three doors. Input: `profileSlug` (a kind, or a role, which reads its kinds together), `workspaceId`, optional `projectId`, `trackId`, `firstN` (cards per state, default 10), `window` (days of done and lost, default 30), `properties`. A key bounded by a grant names the space. It returns:

| Part     | What it says                                                                                                                                                                              |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `states` | the lifecycle in declared order; each with `owners` (the playbook stages that move things into it; none = nothing moves things there, two = a conflict to fix), `count`, `stuck`, `cards` |
| a card   | the thing, `since`, `stuck`, `workedBy` (the sessions and runners on it), `next` (the next status, the stage that owns it, its gate and executor)                                         |
| `flows`  | the playbooks working the kind: stages and the status each owns, open runs, runs on an older version, `undeclaredStatuses`                                                                |
| the rest | `unclassified` things, the space's `primaryOutput`, totals, `withheld` (what a grant does not reach)                                                                                      |

An app that draws a kind (a board, a thing's page) reads this. It does not rebuild columns from `lifecycle.get` plus a playbook list, and it keeps no stage list of its own. Each card carries its `blocker`: the same value `statusOf` returns for the thing, read for the whole board at once; `{status: "unavailable"}` when that read failed, never "not blocked".

**A blocker is a slot, not a status.** A slot that declares `blocks {entityId?, to?}` (with `blockerKey` and `clearedBy`, see `focus-sessions` and `asks`) holds a thing up. One pure function, `deriveThingBlocker`, says how: `{blocked, count, why, ball (whose move), unlocks (the status clearing it lets the thing reach), clearedBy, ref}`. The thing stays in its status; a hold (a paused status) never blocks, because the hold is the status itself. Defaults: an agent's slot blocks only when it declares `blocks` and its session is open and accepted; an undeclared target is the thing's next status. Where it shows today: `statusOf` (`GET /api/hub/orient?statusOf=<id>`) returns `blocker`, and a needs-you row carries `blocks {thing, statusNow, statusNext}`, so the answer is given with its consequence in view.

**Work moves a thing's status through the playbook that works its kind** (the stage owns the status) or by hand through the one door above, never through a status field of your own.

### Session size

- **Per thing** when each item needs its own thinking: a post, a feature, a deal in negotiation.
- **Per batch** when items are interchangeable: one session for "find 10 leads today" or "today's follow-ups".
- A session's **step is its subject's status**, both ways: move the thing and the step follows; set a stage that owns a status and the thing moves (through the same door). A stage with no `subjectStatus` leaves the thing where it is; a stage's `onApproved` is the status its APPROVED work reaches (the step then stands at the next stage).
- **Set the subject.** A session about one thing names it: `subjectEntityId` on `start_session`, or on `update_session` the moment the thing exists (a batch names its things as targets). A session on no thing shows on the homes as "No thing yet · attach one", outside every pipeline.
- Following a method does not turn your session into a run; it stays your work and still shows in the method's runs.
- **Targets get a result each**: a worker session holds its things as targets. Your own move of a target marks it `done`; someone else's move marks it `skipped`; targets left at close are `skipped`. Put the outcome on each thing, not only in a summary.

### Workers

A worker is a playbook **activator**, declared on the method and owned by the lifecycle: `on` = `created` · `enters_status` (+ `status`) · `count` (+ `status`, `min`: once N things wait) · `schedule` (+ `cron`, `timezone`: default the owner's zone) · `manual`; `size` = `per_thing` · `per_moment` (a count or schedule is always per batch); `mode` = `propose` (default) · `run`; `maxPendingApprovals` throttles it. It compiles into an automation the owner can pause; it fires once per thing per transition. A goal or project **turns it on** for its scope; installs turn it on space-wide. It may also be turned on for one open session (scope `session`: `synap_enable_worker` with `scopeSessionId` instead of `trackId`): its runs start as that session's children, and it files nothing once the session ends. Authoring: `processes`.

### Agents and their templates

An agent is one connected AI program (its `agent_type` = which program). Its **agent template** (catalog kind `agent`) says how a computer finds it (`detect`), how one starts it on handed work (`wake`: program + args + params, data never a shell line), whether that wake was tried on a real computer (`tried`), and the skills its agents get (`practices.skills`, attached when it links). Whether the pod can get an agent working now is its **wake**: `synap_list_agents` answers awake, can wake, or can't wake with the one reason. Read it, never guess it, before handing work to an agent. Guide: pod document `645e384c-1dfb-4dca-957c-422245f2e5af`.

### Goals (tracks)

A goal is a _track_ in every tool and field name (`start_track`, `trackId`) — say "goal" to the person; a session's one-line `goal` is its **Aim**. A goal holds an owner, a direction, instructions, the workers it turns on, and what done means (criteria, or a number measured as transitions into `done`). It has no stages. A goal can stay open as long as it matters, or finish: a person closes it with a verdict once its criteria are met (`set_track_status` `completed` + `verdict`; dropped = `archived`, with a `verdict` saying why; every move sends `expectedStatus`, the status you read). Your close is a proposal; a closed goal comes back only as a new version. Pause it while nobody should work on it. Work in it = `start_session` + `trackId`. A thing may count for two goals. Solo users may never need one: workers can run space-wide. Goals have no stages: `start_stage_session` and `add_track_stage` only serve legacy goals started from a method, never start a new one that way; never `advance_track` without the user.

**Where a goal goes** (load `goals/where-work-goes`): a project has ONE main goal (`update_project` `mainGoalId`, a live goal of that project; the person's call). Every other goal names the goal it serves (`parentGoalId` on `start_track` / `update_track`, a goal of the SAME project; the first parent is its main one) and the pillar(s) it advances (`pillars: [{workspaceId, primary?}]`: spaces the project already uses; one primary: the one you mark, else the first; on `update_track` the list is the goal's WHOLE set and replaces the old one). A goal counts fully toward its main pillar only; in the others it is listed. A pillar's health is DERIVED from its goals (worst-of, with counts); never type one in.

**Keep the pod current (every agent, every session)** — three rules, so the next agent picks your step up from the pod alone:

1. **Attach the session to its goal.** `orient`'s `startHere.openGoals` and the start reply's `offers.goals` name the open goals; start with `trackId`, or file an open session with `update_session` `trackId` (a proposal for an agent). No goal fits: say so in the room, never invent one silently. Name the goal's criteria the work is on with `goalCriterionKeys`: a goal criterion is claimed only through a session that carries its key.
2. **Record your PR as an outcome** the moment you open it: `update_session` `outcomes: [{ key: "pr-<repo>-<n>", kind: "pull_request", label: "<repo>#<n>", ref: { url: "<PR url>" } }]`. With no `sessionId`, the pod files it on the one open session this conversation started, and refuses with the list when there are several.
3. **Close when your outcomes are met.** When every outcome is met the `update_session` reply carries `nudges.readyToClose`: grade with `evaluate_session`, then `complete_session`. A merged PR is not always the end of the work: if more remains, declare it instead.

**The rest of the goal protocol** (`set_track_participant`, `reopen_track`, `convert_to_goal`, `update_track`):

- **A delegate's commitment.** The owner or judge asks someone (`add`, role `delegate`, with a `commitment`). The delegate answers only their own: `accept`, `counter` (text = what they would commit to instead), `decline`, or later `report_impossible` (text = why). A report is not the goal's verdict: the owner or judge `acknowledge`s it and re-plans. Never answer for a person; adding yourself as a delegate commits you.
- **Say which criterion the work moves.** `start_session` (a launch too) and `update_session` take `goalCriterionKeys`: the goal's own keys. The pod copies each criterion onto the session, same words and check, never required there, so it does not hold your close and you still declare your own criteria. Named none? The start reply's `goalCriteria` line lists the open ones: add the one the work moves, or none if it moves none. An unknown key is refused with the valid ones. A pass counts by itself only against the check the goal asks NOW: an easier one under the same key (your own, or the playbook's), or the goal's before its bar was raised, is a claim the judge decides. Closing with one that did not pass says so.
- **Claims and the judge.** A session that passes a goal criterion CLAIMS it. Only the judge (the owner unless one is named) accepts or sends back a claim, and only the judge closes the goal. Never accept your own claim.
- **Reopen = a new version.** A closed or dropped goal never moves back: `reopen_track` starts a new version linked to it, with the same people asked again.
- **Make it a goal.** A goal, objective or OKR entity becomes a goal once with `convert_to_goal` (its key results become measured criteria). Offer it when the person treats such an entity as live work; never convert one twice.
- **The loop** is OFF by default. When it is on (`update_track` `loop: { on: true, perWeek? }`), the goal proposes its next session while a required criterion is unmet, and a person approves each one. Your switch-on is always a proposal: the person turns it on. If it stops after two failures on one criterion, ask the owner to re-plan; do not switch it on again yourself.

### The homes: what each space makes, what is moving

Home, a space and a project read the work through two reads (the same answer every app shows):

- `lifecycle.home` (Hub `GET /api/hub/lifecycle/home?projectId=`): every space you see with its intent and, per kind it produces, the pipeline in one line, needs-you, being-worked and one headline thing.
- `lifecycle.moving` (Hub `GET /api/hub/lifecycle/moving?workspaceId=&projectId=&limit=`): the things with open work on them, the work under each (asks you first), and `unattached`, the open sessions on no thing.

Read them to answer "what is going on" before you list sessions one by one.

### A kind's dashboard

A kind with a lifecycle has its own page: the board, Needs you, the sessions on its things. To give it a custom Dashboard ("make this my Posts dashboard"), `create_cell` a frame over the bridge's intent reads (`lifecycle.board`, `lifecycle.throughput`, `attention.needsYou`, `attention.count`, `sessions.list`), then `promote_cell_to_renderer` with `slot: "dashboard"` (the `entity-profile` content kind). Recipe, params and shapes: `system/surfaces/cells` and `system/surfaces/cell-authoring`. For ONE object rather than the kind, attach a surface to it (`synap_attach_surface`). A board drawn from a playbook reads `flow.of` (above), in a frame through the bridge (`flow.of` op) or outside it through its own doors.

### Rules of thumb

1. Find the thing before creating one: resolve identity, then attach a role — never a twin.
2. Status changes go through the door, with `expectedStatus`.
3. Never invent a status or a second status field; the lifecycle is declared on the profile (`list_profiles`).
4. Size the session from the work: per thing or per batch.
5. Results go on the things, not only in prose.
6. `proposed` is success. Commitments (publish, send, sign, spend) are a person's call.

### Applied: content (Content OS)

- Thing = a **post**. Lifecycle `post-status`: Idea (open) · Briefed · Scripted · In Draft · Review · Scheduled (active) · Published (done) · Archived (lost, human-only).
- Nothing publishes itself: a move to Published is a proposal the person approves on the preview.
- Pipeline = the Posts board, filtered by project or campaign.
- Workers: **Draft** (per thing, enters Briefed) · **Review prep** (per thing, enters Review, ends by proposing the publish date) · **Ideas** (per batch, weekly, creates posts at Idea). Today the catalog ships them as Produce Content (enters Briefed), Repurpose (enters Published) and Plan Next Content (weekly, off by default).
- "The next posts" = read the pipeline: gaps per pillar, posts waiting per status.

### Applied: leads and deals (CRM)

- **Lead** = a role for qualification only, `leadStage`: new · researching · outreach (open) · engaged · qualified · nurturing (active) · converted (done) · disqualified (lost, human-only).
- **Deal** = the sale, `commercialStage`, created only at hand-off. A **won** deal attaches the client role to the party.
- A Cal.com booking makes the attendee a lead at `engaged` and records the call as an event; it never creates a deal and never moves a lead backwards.

### Point another AI here

Every door can load this: `load_skill system/synap/work-model`. To make a space carry it, put a one-line pointer in the space brief (`update_space_brief`, `purpose` or `framing`, 240 characters each): in-app agents and worker sessions read the brief every turn, MCP agents when they `orient`. To steer a session in flight, post the pointer in its room. A document attached to a session reaches an agent as a title only, so it does not teach.
