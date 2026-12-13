## Asks: how to ask the person (full shapes)

An `ask` is HOW the person answers a human-owned slot or a question: one tap instead of typing. The tools carry it as one loose object (`mode` plus the fields below); the pod checks it strictly and refuses a wrong shape with the field that failed and nothing filed. Fields are shared by every mode; a field that does not belong to the mode is ignored by the card.

**Shared (any mode):** `risk` (`high|medium|low`: how much is at stake), `stakes` (`routine` default | `commitment`: deploy, spend, publish, delete, anything irreversible; a relayed answer then waits for the person's own tap), `urgency` (`today` default | `whenever`; it can only lower the priority), `answerBy` (ISO-8601 with offset, `2026-11-05T17:00:00Z`, at most 40 chars; due within the hour it breaks through Focus), `consequence` (one line, at most 200 chars: what the answer DOES), `reversible` (boolean; omit when unknown), `dedupeKey` (your own handle, at most 120 chars: asking again with the same key UPDATES your open ask), `lookedAt` (up to 8 `{kind, id}`, kind `entity|document|view|automation|playbook`: what you read before asking; refs the person cannot see are refused, titles you send are ignored).

**confirm** (yes/no): `{mode:'confirm', prompt (at most 500 chars, IS the question), yes?, no?}`; `yes` / `no` are `{label (<=80), description (<=140, what that answer does), recommended}`; at most ONE recommended.

**choose** (1-8 `options`): `{mode:'choose', options:[{label (<=80), value? (<=500), description? (<=140, the consequence), recommended? (at most ONE), caution? (<=60 chars, one fact to weigh, e.g. 'Skips 1,284 tests'), icon?, media?, followUp?}], allowOther?}`. The person may always answer in their own words unless `allowOther: false` (only for a choice code reads as a value).

- `followUp` (one level only; a follow-up option opening its own is refused): `{prompt (<=120), options: 2-4 of {label, value?, description?, caution?, icon?, media?, recommended?}}`.
- `media`: `{kind: 'image'|'video'|'audio', ref: {url: http(s)} | {assetId: uuid} | {entityId: uuid}, alt? (<=200)}`.
- `presentation: 'recommendation'` (optional): when you have ONE clear best answer, the card leads with the recommended option as the one primary action (its `description` and `caution` under it) and folds the other options. Honoured only with exactly one `recommended` option that opens no `followUp`; otherwise the plain list is drawn.

**form** (small FLAT form; credential field types such as password, token, api key are refused: use `provide`): `{mode:'form', form:{fields:[{key, label, type, required?, help?, constraints?:{enum?, min?, max?, pattern?}}] (1-20), title?, note?}}`.

**act** (a thing to DO in the world; they answer 'I did this'): `{mode:'act', url? (http(s)), steps? (up to 7, each <=200 chars)}`. Never for a decision.

**provide** (handed over through the vault; you receive a reference, never the secret): `{mode:'provide', provide: {kind:'connection', service} | {kind:'file', accept?: up to 10 types} | {kind:'secret', name, purpose?, uses?}}`.

- A secret: always declare `purpose: {for (<=200, the work it serves), tool (<=120, the tool or capability that reads it), action? (<=120), on? (<=120, what it acts on)}`. Without it the person's card says you did not say what it is for. Name things, never a key or token: a part that looks like one is refused. `uses`: `session` (default: you may read it until the session closes or the hour ends) or `once` (one read within 15 minutes); ask for `once` when one read is enough. The person may pick the other, and if you already hold a permanent grant on the secret they hand over, that grant is reused and they are told so.

**Which mode.** A DECISION is `confirm` or `choose`. When you have a view mark exactly ONE answer `recommended`: their pick vs your recommendation is recorded, and every answered confirm/choose files a `decision` entity. `ask: null` clears a stored ask.

**Examples.**

- `{"mode":"choose","options":[{"label":"Ship now","recommended":true,"description":"Publishes today"},{"label":"Wait a week"}]}`
- `{"mode":"confirm","prompt":"Publish the post today?","yes":{"description":"Goes live at 9:00","recommended":true},"no":{"description":"Stays a draft"},"stakes":"commitment"}`
- `{"mode":"choose","options":[{"label":"Deploy","followUp":{"prompt":"Which environment?","options":[{"label":"staging"},{"label":"production","caution":"Live users"}]}},{"label":"Not yet"}]}`
- `{"mode":"provide","provide":{"kind":"secret","name":"GITHUB_MERGE_TOKEN","purpose":{"for":"Merging the delivery PR","tool":"GitHub tool","action":"merge","on":"Synap-core/backend"},"uses":"once"}}`

**Refuse.** On every ask, whatever its mode (and on a slot with no ask), the person can refuse it with an optional reason. The slot comes back to you with `answer.value = {type: 'declined', reason?}` and `answer.text` "Refused: <reason>"; nothing is handed over, no decision is filed, the thing it held up stays blocked. Read the reason, then do the work another way, ask something NEW (an identical re-ask is refused `ask_refused` while the refusal stands), withdraw the slot (`retireOutput`), or close the session `failed`. A `closed` close is refused while that outcome is still yours and open.

Where asks go: an `owner:'human'` slot on `start_session` / `update_session` (and on playbook stages), `synap_ask_person` for one question, `synap_post_message` with kind `question` + `slotLabel`. How answers come back and how to wait: `system/synap/focus-sessions`.

**Blockers** (a slot that holds a THING up, e.g. a lead that cannot move to Contacted). Three optional fields on the same outcome: `blocks: {entityId?, to?}`, the thing (default: the session's subject) and the status it cannot reach yet (a status key; default: its next status). The thing stays in its column, marked blocked; it never moves to a "blocked" status. `blockerKey`, the blocker's short snake_case name (`not_connected`, `^[a-z][a-z0-9_]{0,63}$`) so repeats can be counted. `clearedBy`, what clears it, exactly ONE of `{answer: true}` (the person's answer), `{intent: "request_connection"}`, `{playbookId: "<uuid>"}`, `{capability: "<id>"}`. A person's owed slot already blocks the session's subject; an agent's slot blocks only when it declares `blocks`. When the person answers, a blocker their answer clears goes; one cleared by an intent, playbook or capability stays until that run delivers.

**A key a capability install needs** is not an ask: install it without the key (`market.install`, never the key in `params`). Its install proposal asks the person for the key on the proposal, with the manifest's `obtain` steps, and keeps it in the vault.

**Closes on its own (`resolvesWhen`).** A question that something else can answer carries `resolvesWhen: {moves, to?}`, the same grammar as a pause's `until`: `proposal:<id>` (decided), `pr:<owner/name>#<n>` (merged; `to`: `closed` | `checks_green` | `checks_failed` | `settles`), `answer:<session id>/<slot>` (answered), `<focus_session|entity|track|playbook_run>:<id>` or `slot:<session id>/<key>` (moves; `to`: a status), `main:<owner/name>`, `job:<devbox job>`, `date:<ISO>`. Only your person's own sessions and proposals. When it happens the question closes by itself (no answer is written; one line in the room) and an agent waiting on it resumes; nobody answers it in 14 days, it comes back to you. Already happened when you ask: it is NOT asked (the reply says "Not asked: …"). A `confirm` that names no `resolvesWhen` but ONE proposal or ONE pull request (in `ref` or `lookedAt`) takes that one, and the reply says so. Accepted on `synap_ask_person`, `synap_update_session` (on an `expectedOutputs` item; not yet on `outcomes`), `synap_post_message` kind `question`, and the block door.
