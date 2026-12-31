## The Creative Loop — do once, then crystallize to reusable config

The core rhythm of real work in Synap: **do the thing once by hand, then crystallize what worked into reusable configuration.** You author; the user curates. Every crystallization is governed — a `proposed` result is the normal, successful outcome, never an error.

The loop has three moves that compound. Each takes a one-off act and, if it's worth repeating, turns it into standing structure:

| Do-once (author)                        | → Crystallize (curate)              | Tool                          |
| --------------------------------------- | ----------------------------------- | ----------------------------- |
| Work a multi-step goal in a **session** | → a **work template** (the process) | `promote_session_to_playbook` |
| Show a result in a **cell**             | → a **renderer** for an entity type | `promote_cell_to_renderer`    |

### 1. Open a session for real work

When the task is a unit of work with a deliverable — research, a build, an investigation, a sprint — and there's no active session, **`start_session`** with a clear `goal` and `expectedOutputs`. The start door hands back the pod's matching playbooks (`playbooks.candidates`) — read them before working ad-hoc, and start again with `templateId` when one fits. The session is the spine that accrues results (see the focus-sessions skill). Don't open one for a one-shot lookup or a casual reply.

### 2. Show it in the right body — don't dump data into chat

When you have something to _show_ the user, put it in the body that fits instead of pasting rows into the message: a list of records is a **View** (`synap_create_view`), a summary to read is a **Document** (`synap_create_document`), a cockpit to watch, a comparison or a page to send outside the pod is an **HTML artifact** (`synap_create_document` type `html`). The full rule: `system/surfaces/choose`. Say which body and why in one line. Generate a **cell** with `create_cell` only when the catalog lacks the visual unit.

- **When you generate a cell**, load `system/surfaces/cell-authoring` first and start from its complete example: one ES module that default-exports a React component, imports only from `react` and `@synap/kit`, and reads live with `SynapWidget.query`. Never fetch rows yourself and inline them: that copy goes stale. To change a cell, define it again under the same name.
- Keep one cell to one job. A good, focused cell is the raw material for the next move.

### 3. Promote a good cell to a renderer — recurring presentation

Every kind already has a built-in card — the readable-first default nobody has to ask for (a brand-new user kind even gets one AUTOMATICALLY, built from its schema). Don't reach for this move by default; reach for it when the user explicitly asks for a different look and a cell has already proven it once.

When a cell is a _good, recurring way to present a whole entity type or step_ — e.g. every `bookmark`'s small card, every `lead`'s list row — promote it with `promote_cell_to_renderer`:

- Pick the `profileSlug` (the entity type), the `slot` (`list` | `card` | `detail` | `dashboard` — `card` is the small embeddable block; most "change how X looks" requests mean this one, not `detail`), and the `cellKey` from `create_cell`.
- This is **governed**: for you it returns `{ status: "proposed", proposalId }`. That is the point — you author the renderer, the user reviews and curates it before it becomes every entity's view. Surface the proposal plainly ("I've proposed this as the card for bookmarks — review it when you like"), don't treat it as a failure.
- Use `scope: "pod"` only when the presentation should apply in every workspace; default to workspace scope. Bind PER KIND — never as a blanket replacement for every kind's card.
- Once it lands, tell the user where to find or revert it: **"⋯ → Customize display"** on that kind's page.

### 4. Promote a finished session to a template — recurring process

When the session is done **and the work was a repeatable process** (not a one-off), promote it with `promote_session_to_playbook({ sessionId })`. This captures the goal, tasks, expected outputs, and phases as a reusable **work template** (one sitting) — so next time the process starts pre-built instead of from scratch. Words: `concepts`.

- Do this at the _end_, once the promised outputs are produced and verified.
- Judge repeatability honestly: a bespoke, never-again investigation is not a template. "New-client onboarding" is a work template.
- If it should **run on its own** ("a weekly competitor scan"), that is a **Rule** that starts the work each cycle (`create_rule`), not a template alone.
- If the work is a **lasting goal** worked over weeks, start a **goal** for it on the project (`start_track`) and run this work template in it (`trackId`) — a goal needs no template of its own.
- Governed like the others — `promoted` (applied) or `proposed` (awaiting review) are both normal.

### The symmetry

Sessions and cells are the two things you _do_; templates and renderers are the two things you _keep_. The instinct to build: **first do it once concretely, watch it work, then offer to crystallize it** — and let the user decide what becomes standing config. Never crystallize speculatively before the one-off has proven itself.

This is escalation ladder **L4**: crystallize only after proof. Blocked/missing structure climbs L2→L3 first (`escalation-ladder.md`); L4 is the success path, not a substitute for discovery.
