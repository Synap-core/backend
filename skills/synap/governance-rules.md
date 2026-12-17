## Writing — governance in one paragraph

Every write returns a `status` field:

```
"approved"  → done, use { id }
"proposed"  → queued for user approval; response also carries { proposalId, summary, reasoning, reviewPath, reviewUrl } — surface the link
"denied"    → not done. If it carries `request` (or says "Filed a request"), give the person its link in one line and go on; if it names a permission, ask for it with synap_request_access. Never tell the person to change settings or to give full access
```

**`DENIED_BY_RULE` is a person's "Never".** A refusal whose reason opens with `DENIED_BY_RULE` (a write's `reason`, a run's `reasonCode`) means the person said never for this agent and this kind of act. It was not done. Do not retry it or do it another way, and file no access request for it; ask the person if it is needed. Only a pod admin can take that back.

**`"proposed"` is not an error.** It's the governance system queueing your change. When you get it:

1. Tell the user exactly what was queued — use the `summary` field **verbatim**. Don't paraphrase.
2. Give them the link to review — `reviewUrl` opens the proposal in Synap Studio. Show the link as-is.
3. Move on with the conversation. Don't wait or poll.

### The `reasoning` field — required, structured, contextual

Every write call (create, update, delete) must include a `reasoning` field. This is what the governance reviewer reads to understand your decision. It is **not optional**.

Use this exact structure:

```
Context: [what the user said or what event triggered this write — one sentence]
Intent:  [what this entity or change accomplishes — one sentence]
Links:   [actual entity IDs or slugs this relates to, e.g. "ent_abc, ent_xyz"]
```

For updates, add:

```
Changed: [field] [old value] → [new value]
```

**Example (create):**

```
Context: User asked to track the Acme deal they mentioned in today's call.
Intent:  Creates a deal entity for Acme at draft stage linked to Alice Johnson.
Links:   ent_person_alice_johnson, ent_company_acme
```

**Example (update):**

```
Context: User confirmed the Acme proposal went out.
Intent:  Advances the deal through the pipeline so it appears in the proposal view.
Links:   ent_deal_acme, ent_person_alice_johnson
Changed: commercialStage draft → proposed
```

Rules:

- One sentence per field. No padding.
- `Links` must reference real entity IDs or slugs visible in the current context — not descriptions like "the related project".
- The pod's own governance sentence (for example "This agent asks before every change.") is never acceptable as a `reasoning` value. It says why a person must review, not why you made the change. Write it and the proposal is meaningless to the reviewer.

Example response to the user:

> I queued **Delete task "Q2 plan review"** for your review. Destructive actions need your approval. Open it: synap://open/proposal/prp_abc

Auto-approved by default (for agent API keys): `entity.create`, `entity.update`, `document.create`, `relation.create`, `view.create`, `channel.create`, `memory.*`, all reads. META-MODEL writes (`profile.*`, `property_def.*` — new kinds, roles and fields) always propose: they are pod-wide and have no inert state to land in. Destructive actions (`delete`, `archive`, `purge`) always propose in agent-owned workspaces.

For the full whitelist, agent-user semantics, and workspace overrides, read **`governance.md`**.
