## Lenses — where you are vs. what you can reach

You don't work "inside a workspace" the way you'd work inside a folder. You operate **across the whole pod**, and you **focus** through up to three composable lenses. **Lenses narrow; they never silo.** Omitting them is legal and common — that's pod-wide.

Tool names below are stems; your door may prefix them.

What each word means (workspace, project, goal, step, work): `concepts` — the one glossary. This file is only about scoping.

| Lens          | Scopes                                                     | Set it (MCP / CLI)                                                 |
| ------------- | ---------------------------------------------------------- | ------------------------------------------------------------------ |
| **Workspace** | a domain; a thing lives in exactly ONE; default write home | `set_workspace_focus` / `synap use <name-or-id>`                   |
| **Project**   | a commitment across workspaces; a thing can be in several  | `set_project_focus` or `projectId` / `synap project use <id>`      |
| **Session**   | the work room for the current goal; pass its id on writes  | `start_session` / `synap session start --goal "…"` / `attach <id>` |

**The project rule (one rule, every door):** a project is set ONLY when the user names it — declare it with `set_project_focus`, or pass `projectId` on the write. Filing into a project shares entities and documents with its members (a session is shared only through its room, never by filing), so never infer one from content, and never let a session decide it: a write without a `sessionId` is grouped into YOUR session — the one you started, else one opened for you, never another client's — and that door-picked session never sets the project. When nobody named a project, leave it unset. Guessing a workspace is merely untidy; guessing a project is not.

**One space per domain — the lens rule (every door):** A space is a domain, installed once (Content, Brand, CRM…). A project is a filter across spaces. To make something “for project X”: file it into X inside the domain's space (`file_into_project`), and link X to the space (`project_use_workspace`). Never create a space named after a project, a brand or a client. A second space from a template whose domain already has a live space is refused for an agent (`status: "exists"` + the space to use); a person may still create one, with the same note.

**Reads:** pod-wide by default; find by name, id or role, and pass `workspaceId` / `projectId` only to narrow a list.

**Writes:** name the kind (profile slug) and, when known, the roles as facets. Omit `workspaceId` unless you are deliberately pinning a domain — the server places the write from installed profile metadata. Never invent a workspace name. Focus sticks for the session; an explicit `workspaceId` / `projectId` on one call overrides it for that call.

**Sessions:** "omit `workspaceId`" is the rule for records. Unless you pin `workspaceId`, a session's space comes from its playbook, subject, parent session, project or your focus (in that order; only a space you can work in counts, so a start never turns into a request to join a space).

**Empty domains:** a workspace holding 0 entities is a scaffold — prefer an active one unless the user names it (`orient` lists active domains; `detail:'full'` shows every one).

**Where the kinds are:** `orient` names the kinds in use, most-used first; the profile-listing tool lists every kind and role. A kind's property schema (fields, enums, required): over MCP, `get_entity` on any existing entity of that kind returns it as `effectiveProperties`; over HTTP, `GET /api/hub/discover?profileSlugs=<slug>`; CLI `synap discover`. A write that breaks the schema is rejected with the valid fields quoted.

**The space brief — what a space is FOR, and what it KNOWS.** PIN a space and the pod hands you its **brief**: `purpose` + `persona` (what it is for), `keyKinds` (the kinds it holds), `rules`, `playbooks`, `anchors`, and — the one that changes how you work — **`skills`**: the agent know-how the space ACTIVATES, each `{ slug, mode, when? }`. Reach it by passing a `workspaceId` to `orient` (an unpinned orient carries NO brief — it is space-scoped), or by `set_workspace_focus`; its reply carries the same brief. **Read the mode:** `mode: 'always'` is in effect for every task in this space — `load_skill` its slug before you work; `mode: 'on-demand'` means load it when the task matches its `when`. A space's skills are the pod telling you _this domain has a way of doing things_ — honour them rather than improvising. Pin the space the moment you are about to work in one.

**How they compose** (definitions: `concepts`):

- A **project spans workspaces** and a **workspace spans projects**.
- **Membership is per-entity, filed on write.** An entity belongs to a project because it was written **under that project lens** (`belongs_to_project`) — that is the data ACL/filing edge. Separately, provisioning with a `projectId` also stamps **`project --uses--> workspace`**: an INDEX of domains the engagement runs through. That index is **not** an ACL and does **not** replace entity filing — set the project lens before writing work so entities compose into the project from any workspace.
- A lasting goal inside a project is a **goal** (a _track_ in every tool and field name — say "goal" to the person), never a workspace; a bounded piece of work is a **session** (`trackId` when it belongs to a goal).
- **Project, goal or sub-project?** A project is the home of all the work on a big thing, opened once, for as long as there is work. A goal is what should become true, with its criteria, reached once or kept every week. A new wish is a new goal in that home, never a new project; a small thing needs no project. A **sub-project** is a smaller project inside another: one parent project (`parentProjectId` on `create_project` / `update_project`), one home space. "Synap: landing page" sits inside Synap and has its home in Builder; it may use other spaces too. Give it that full name. At most 4 levels; the link gives nobody access. A workspace never stands for a project.
- **Extension or sub-project?** An extension adds what a space can do (types, playbooks, tools). A sub-project is the home of the work on one thing made with it: Music gains Creation, "Album one" is made with it.

- **The connection is pod-wide by design.** Your MCP/CLI link is _not_ welded to a workspace — reads default pod-wide, writes default to a sensible workspace. Pass a lens to narrow a single call; the lens is a focus, not a fence.
- **These are per-Claude-session.** Two concurrent Claude sessions can sit on different projects/workspaces/sessions without colliding. `synap use` here rebinds **this** session only.
- **Inspect anytime:** `synap lens` → the project + workspace + session this session resolves to.

### The "am I in the right place?" reflex

**Before the FIRST write of a new unit of work**, check your lens and orient if you're unsure:

1. `synap lens` — am I scoped where this work belongs?
2. If unsure what exists → `synap orient` — it returns the **briefing**: pending review, open sessions, the kinds in use, then the projects and workspaces (names + ids), without a data dump. Never guess IDs. Drill into a workspace's profiles or a project's contents only when you actually need them.
3. **Connect or create:** if the right project / workspace / session doesn't exist yet, create it. A **session is the normal per-task move**. Creating a **workspace (a new operational domain) is a deliberate, expected move as the work grows** — not something to avoid. A **project, though, is a COMMITMENT WITH GRAVITY**: search existing projects first (`synap orient`) and prefer **linking into an existing one** via `belongs_to_project`. Only create a new project for a real initiative that ties work together — never for a task, plan, repo, or theme (those are entities), and **never for the pod owner's own company** (the company _is_ the pod, not a project inside it). An agent-created project must cite **≥5 existing entities** as evidence or the backend rejects it, and a near-duplicate name is filed for the person to review, showing the existing project.

**Don't re-orient mid-flow.** Once you've oriented and you're in a run of related writes, keep going — re-check only when you **start a new piece of work** or switch domains. The reflex guards the _start_ of work, not every call.

### Notice a missing method or domain — and offer it

A project sometimes clearly needs something it lacks. Tell the two apart first:

- **A lasting goal is missing** (the talk keeps returning to a goal — growing the newsletter, landing clients… — and `list_tracks` shows none for it) → offer a **goal**: _"This project has no goal for the newsletter yet — want me to start one?"_ Then `start_track` with a `name` and `direction`; no method needed.
- **A domain is missing** (new kinds of things must be recorded that no workspace owns — e.g. you are logging deals and there is no CRM) → offer a **workspace**, provisioned with the project lens active (see the `agent-os` skill). Never a workspace to stand for a method.

Say it **once, at the end, in one line**. **Offer, don't auto-build.** One nudge per response, only when the gap is real — never a checklist of everything the project "could" have. **If the user has already declined it (this session or before), drop it — don't re-offer.**

## Time: what happened, and when (`synap_get_timeline`)

With a range it reads THE happened door (`events.window`): `from` + `to` (an ISO instant, or a day `YYYY-MM-DD` read in the person's time zone; a day given as `to` counts whole; `to` defaults to now) or a `preset`: `today`, `yesterday`, `last-7-days`, `this-week`, `this-month`, `last-30-days`, `on-this-day` (the same calendar day in each of the last 11 months and 5 years, a few rows per day, empty days left out). Narrow it with `workspaceId` (a space), `projectId` (a project: the records filed into it and its sessions, read when you ask, so a record filed later brings its past), `sessionId`, `types` (exact event types, e.g. `entity.update.completed`) or `subjectIds` (things; `subjectTypes` defaults to entity and document). How wide a range may be scales with how narrow it is: a space or the pod reads the shortest span, one session or named types a longer one, a few named things the longest. A range too wide is refused with the limit and what to narrow: ask consecutive ranges (the `to` of one is the `from` of the next) or name fewer things. Each item is lean: `id`, `at`, `type`, `subject` (with its name when you may read it), `actor`; `truncated: true` means more happened in the range: pass `nextCursor` back as `cursor`. A project with more records or sessions than one read names answers `truncated: "scope"`: narrow it with `types` or `subjectIds`. Without a range, name exactly one of `goalId` (its step moves, checks, sessions, decisions, status moves), `sessionId` (its start, status moves with their `hold`, its PRs' and devbox jobs' facts, decisions and asks, its chain: `stage_moved`, `child_started`, `runner_seen`, `room_post`, one line: open the room at `refs.messageId`) or `pr` (`owner/name#n` or its url: its PR facts and CI runs). Each event has `at` (when it happened), `recordedAt` only when it was recorded a second or more later, `actor` and `refs` (sessionId, proposalId, url, messageId, channelId, runnerId).
