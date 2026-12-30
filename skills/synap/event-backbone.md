## The event backbone: one chain, owed facts, pushed reactions

Load: `system/synap/event-backbone`. For ANY agent that waits, reads history, posts to another session, or connects an outside source. (To change the pod's own code, load `system/synap/backbone`: one door per need.)

### 1. One chain

**The event log is the single source of truth for time, events and reactions.** Everything that happens is a fact in the log; every reaction answers a fact; every "when did X happen" is read from it or from a projection derived from it. There is no second clock and no second copy of "when".

```
write door -> owed fact (same transaction) -> pushed once at commit -> the log
  -> automations, reactors, projections, change feed -> jobs -> workers -> write doors
```

### 2. Doors owe their fact

- Every write owes its fact in the SAME transaction (`oweEvent` writes an `event_outbox` row). The write and its fact commit together, or neither does.
- `dispatchOwed` delivers it exactly once: it claims the row, appends the one log row, fans out to the reactors. The database announces the owed row at commit (NOTIFY), so delivery is pushed, not waited for. The sweeper re-delivers what a crash lost; it is the net, never the primary path.
- **The fact says where it happened and who did it**: its space, its session, its acting agent. A fact owed without its space reads as one that belongs to no space, and starts no space's own automation.
- **One change, one log row.** A repository's own row (its echo) takes the owed fact's id, and delivery adopts it. Never log a second row beside it.
- **Time is a fact too.** A record's declared date owes `entity.date_reached.completed`, once per record, field and value, from a Wait armed by the waits tick (no timer of its own). Do not poll for dates.
- A job's arrival is pushed too: a worker wakes when a job is inserted. A slow idle poll is only the floor.
- **Do NOT** write and emit as two steps, call a "log it after" helper, or poll to see whether something changed. Use the door; the fact follows. Need a new fact type? It must be in the fact catalog first (`load_skill` `event-catalog`).

### 3. Reactions: what answers a fact

| Layer                | What it is                                                                                                                                                                                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automations          | The matcher starts an automation when a fact fits its trigger. A webhook automation can filter deliveries: `triggerConfig.webhookEvents` (the sender's event types) and `webhookActions` (per event). Set them: with none, every delivery of the source starts a run. |
| Built-in rules       | Rows of `BUILT_IN_REACTIONS`: "when X happens, do Y". The merge sweep (an outside fact moves the work it is about) and the release of what waited on a blocker are such rules.                                                                                        |
| Hand-wired listeners | Plumbing only: the rules, Waits and hold engines, the hand-over to automations and outbound webhooks, and copies rebuilt from a row (search, vectors). Never a product reaction.                                                                                      |
| Projections          | Small tables a database trigger keeps from the log, in the same transaction: `repo_state`, `session_activity`, `subject_entered_status`. Derived and rebuildable; never the truth.                                                                                    |
| Change feed and wake | What a session or agent is told about (a session's news, an answer, a reply). It wakes agents; it is how they hear.                                                                                                                                                   |

**Waiting costs nothing.** `synap_wait_for_answer` on an agent the pod can wake (bridge or waker) returns `status: "will_wake"` at once: end your turn, the answer wakes you. Never loop on `synap_get_session` to see whether an answer came. Only an agent with no wake channel holds the call.

**Messages between sessions** (`synap_post_message` with an `intent`):

- `blocked_on_you` and `handoff` wake the target session.
- `reply` wakes only when its `cause` is a message the target sent to you (the target is waiting on an answer). A `reply` whose cause is a `done` never wakes.
- `fyi` and `done` are delivered and never wake anyone.
- Caps: 3 waking posts per session pair per 10 minutes; 8 wakes per conversation (a chain of `cause` back to its root); 10 fresh wake-worthy posts (no `cause`) per pair per hour. Past a cap the note is posted and nobody is woken, so do not retry.
- A message is the note, never the state. Blocking is an edge, done is the close.

**A fact that belongs to no space** (a synced email, a decision saved without a space) starts only the automations of its own person that cover all spaces. The run then reads only what that person may read outside a space, and saves records only to the space chosen in the automation (`system/synap/automations`, "Which space"). Inbound messages, role attaches, pod-wide subjects and observations (`dev.*`, `ci.*`) still reach every space of the person.

### 4. Reading the log

- Read events ONLY through `readEvents` (`packages/database/src/events/read-events.ts`), and always with a time bound (`since`; `until` optional). An unbounded read plans every chunk: it was the cause of the slow log.
- `EVENTS_EPOCH` (all history) only on a line carrying a `read-guard:` comment with the reason. The tripwire refuses it otherwise.
- "When did X enter status Y?" is a projection question: read `subject_entered_status`, never scan transition events.
- Never name the `events` table in a new reader. The files that still do are an allowlist that may only shrink.
- Default read windows in code: the runs feed reads 30 days (override with `since`, at most 365); the graph "nearby in time" reads 90 days.

### 5. Sources and trust

- **The words.** A provider is who sends (github, vercel, stripe, n8n...). A connection is one authorized instance of a provider. An intake is one way data comes in; its intake type says what kind (event, contact, mail, message, booking, transcript). The verifier checks the sender; the mapper turns a delivery into a fact. Never call any of these just "type".
- **A delivery is not yet a fact.** Token-URL sources (Mailgun, Cal.com, Fireflies, Postiz) are stored in `inbound_deliveries` before they are answered 200, then acted on from the stored row through the write doors, which owe the typed facts; the sweeper retries an act that failed. The generic inbound webhook door (`POST /api/webhooks/inbound/:subscriptionId`) does NOT put a fact on the event log: it keeps and retries each delivery in the same table and fans a raw `external_webhook.received.completed` out to automations, with no event-log row. Do not look for it in the log, and do not assume a reactor sees it.
- **The provider is fixed at creation.** Never infer a provider from headers, a user agent or the payload.
- **Every fact carries trust**, stamped by the pod, never chosen by the producer: `system` (the pod's own fact), `keyed` (a request grant, or an acting agent: every key-door write), `asserted` (neither: for example an automation's `record_observation` step).
- **A higher-trust copy supersedes a weaker one** for the same fact key; a copy from another person is kept as corroboration. So never rely on "first copy wins", and keep fact keys the same across producers.
- **An `asserted` fact waits 30 minutes for a verified copy, then is checked on GitHub when it is a merge or a close the person's connection reaches; else it files one "accept it?" proposal (one per repository for merges it cannot check)** instead of completing a session, releasing a blocker or waking a hold. Only the owner can accept it; approving records the fact as verified and the normal flow runs once.
- Never run branch code with a pod key.

**Coming (in progress, not on main yet; do not state it as current):** provider and binding on both inbound stores, secrets in the vault, each source as its own governed agent. The proposal "One provider model: sources, capabilities and actions" (awaiting a decision) would give one provider contract and one inbound path: receive, verify, map, write door, fact; until it is decided, treat it as a plan. The read door's last readers and the "caches cleared on change" step are also still in progress.

### 6. Read more (pod documents, by title)

- "Backbone state: the event chain, sources and reactions" (the diagram and where each piece stands).
- "Brief: connected sources trust model" and the decision "Connected sources: one trust model, plan B with A first".
- "One provider model: sources, capabilities and actions (proposal)".
- "Pollers vs push: inventory and plan".
- "Events read door: moving the last 51 readers" and "Events read door B2: entered-status projection (options)".
