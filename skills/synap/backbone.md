## Build a feature on the backbone

Load: `system/synap/backbone`. For an agent changing the pod's own code (a door, a worker, a reaction). Start from the intent (`system/synap/from-intent`: Source → Reaction or Wait → Automation or Playbook → Tools → Data → View), then take ONE door per need. Each need has exactly one; a second way is a bug, and a tripwire holds most of them.

| Need                           | The one door                                                                                                                                                                       | Never                                                          |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Record that something happened | `oweEvent(tx, fact)` in the write's transaction, then `dispatchOwed`. A record nobody reacts to (`reach: "log"`): `recordLogOnly(tx, record)`                                      | a fan-out by hand, or an `eventRepository.append(` of your own |
| Wait for something             | `createWait` + an effect registered with `registerWaitEffect`                                                                                                                      | a poller, a cron that re-checks, a hold written by hand        |
| React to a fact or a move      | a built-in rule (`BUILT_IN_REACTIONS`), WHEN a move or a fact, with any effect that implements `planFact` for a fact; narrow a fact with `where`, `skipsSync`, `onlyIf`, `podActs` | a listener that writes on its own                              |
| Ask the person                 | `fileAsk` (one slot) or `fileAskList` (a slot list)                                                                                                                                | a notification that asks, a slot written by hand               |
| Relate two things              | the links door: `insertLinks`, `releaseLinks`                                                                                                                                      | deleting a link to say something changed                       |

### Record a fact: owe it

The fact and the write commit together, or neither does. Its type MUST be in the fact catalog: the door refuses an uncatalogued type, and the tripwire `emitted-types-catalogued` fails the build first.

```ts
// packages/events/src/event-types.ts: the entry ships with the first owe.
INVOICE_SENT: {
  type: "invoice.sent.completed",
  label: "Invoice sent",
  domain: "Billing",
  description: "An invoice left the pod for its client.",
  subject: { type: "invoice", id: "the invoice entity" },
  payload: P.InvoiceSentPayload, // a zod schema in @synap-core/types/fact-catalog
  source: "pod",
  class: "fact",
  reach: "fan-out", // "log" = one events row, no reactor
  waitable: true,
},

// The door: owe in the write's transaction, deliver after commit.
const owed = await db.transaction(async (tx) => {
  await tx.update(invoices).set({ sentAt }).where(eq(invoices.id, id));
  return oweEvent(tx, {
    subjectType: "invoice", subjectId: id, action: "sent",
    userId, workspaceId, data: { amount }, delivery: "full",
  });
});
await dispatchOwed(owed); // the sweeper delivers what this misses
```

Always pass the real `workspaceId` (null only for a thing that belongs to no space: with none, no space's own automation hears the fact) and, when there is one, the session. `subjectId` is a uuid; a subject keyed any other way must be allowed in `isEventSubjectId` (`packages/core/src/synap-event.ts`), or the log refuses the fact at every retry. Test what the fact says, not only that it was owed.

Name `subjectType` and `action` as literals or UPPER_CASE constants, so the tripwire can read them. The catalog binds the delivery: a `reach: "log"` type is owed `"log"`, a projection signal `"signal"`, a fan-out fact `"full"`.

### Wait for something: a Wait and its effect

One `until` grammar for every wait: `{ moves: "<subjectType>:<id>", to?: "<status>" }`, a dev fact (`pr:<owner/name>#<n>`, `main:<owner/name>`), an answer (`answer:<session>/<slot>`), or a date (`{ date: "<ISO>" }`, read as `date:<ISO>`).

```ts
const made = await createWait(tx, {
  userId,
  workspaceId,
  subjectType: "entity",
  subjectId: invoiceId,
  until: { moves: `entity:${contractId}`, to: "signed" },
  then: { kind: "move_status", params: { to: "due" } },
  lapsesAt,
  onLapse: { kind: "notify" },
  origin: "contract-signature",
});
// made.status: "created" | "exists" (the same Wait already waits) | "invalid"

registerWaitEffect("move_status", {
  async apply(tx, { wait, effect }) {
    const moved = await moveInvoice(tx, wait.subjectId, effect.params?.to);
    // A target gone, moved first or refused is an ANSWER: the Wait ends.
    if (!moved) return { status: "lost", outcomeCode: "moved_first" };
    return { status: "applied" };
  },
});
```

To wake the agent working a session, do not register anything: `wake_session` is built in (filled at boot, `wake-session-wait.ts`). Give the Wait the session as its subject and say what the agent is told in `then.params`: `reason` (the pod's one line), `context` and `evidence` (`{ text, source }`), both passed to the agent fenced as data. It calls the one wake door (`wakeSessionHolder`) once per Wait; registering `wake_session` again would replace it.

Return `lost` for every permanent refusal. Throw ONLY for a transient fault (a lost connection, a timeout): a throw leaves the Wait waiting and it is tried again, so a handler that throws on a refusal is a Wait that never ends.

### React to a fact or a move: a built-in rule

```ts
{
  id: "builtin:invoice-sent-tells-owner",
  title: "A sent invoice tells its owner",
  when: { on: "fact", type: ["invoice.sent.completed"] }, // or a move:
  // when: { subjectType: "entity", to: ["signed"], profileSlug: ["contract"] },
  via: { link: "subject" },
  do: { effect: "notify", notification: "invoice.sent" }, // its notice: registerReactionNotice
  order: 40,
  area: "things", // the rule lives in built-ins/<area>.ts
  source: "built_in",
  enabled: true,
}
```

`do` is one `ReactionDo` (packages/jobs/src/utils/reactions.ts). A fact rule hears only a catalogued `fact` that reaches the fan-out, owed `"full"`, acts on the fact's subject (`via: { link: "subject" }`) and takes any effect that implements `planFact`: a fact has no `from` or `to`. Narrow it so that what it would ignore queues no job: `where` (the fact's top-level `data` keys), `skipsSync` (not a sync's mirror), `onlyIf` (a condition the fact does not carry), `podActs` (of the outside facts, only those the pod acts on). A rule's move fires further rules only when it says `chains: true`, and never deeper than the chain cap (`MAX_REACTION_DEPTH`, the same cap as automations): a person's loop stops there. A STRUCTURAL follow-up (a stage's work moving its thing, a roll-up closing its parent) is heard with `hearsUnchained: true`, for acts only; never raise the cap to reach it. A move into done or lost is proposed unless `terminal: "apply"` says why it is safe.

Hard rules (one path, W1):

- A reaction is a declared rule in `BUILT_IN_REACTIONS`, in its area's file. Never a new `registerReactor` (ratchet).
- Its effect writes through a listed door and is safe on a second delivery (re-read or claim; a delivered-twice test proves it).
- A rule hears a status move or a fact owed `"full"`. If the door still fires and forgets, make it owe the fact first.
- A reaction runs a job later. Handle what may have happened in between (an answer, a second move): order never loses an event.
- Converting a reactor keeps its parity: `alwaysOn` if it could not be paused, `underChainGuard: false` if it ran at any depth.
- A clock is a Wait, never a new timer or poll. Every door that fires one slot shares one claim and a compare-and-set.

### Ask the person: the one question door

```ts
const r = await fileAsk({
  sessionId,
  userId,
  expectedLabel: "Stripe live key",
  blockedReason: "credential",
  why: "Only you hold the live account keys",
  unblocks: "The EU launch deploy",
  ask: {
    mode: "confirm",
    prompt: "Use the EU account?",
    yes: { recommended: true },
  },
  resolvesWhen: { moves: "pr:acme/billing#42" }, // closes by itself on this fact
});
```

The door runs the checks before filing: a twin in the session, the same subject elsewhere, a decided decision or a property already set answer it without asking; a `resolvesWhen` already met is `not_asked`; one that waits on a machine fact is filed parked (no card). Friction: past 3 open questions per session or 8 per agent per day, a routine question is folded under your oldest open one. Read `r.status`, never assume the person was asked.

### Relate two things: the links door

```ts
const write = await releaseLinks(
  tx,
  { edge },
  {
    actor: { userId, agentUserId },
    reason: "The supplier was replaced",
    replacedBy: newLinkId, // as: "voided" when the link was never true
  }
);
// after commit: await write.afterCommit(); or wrap it all in commitLinkWrite
```

A link that held is RELEASED with a reason, never deleted: the row keeps who, when and why. `deleteLinks` takes only a reason from `LINK_DELETE_REASONS` (a mistake, an undo, a purge).

### Before you build

Reuse open work before starting new work: an open session, Wait, rule or question that already covers the need is extended, not twinned (`synap_list_sessions`, `synap_ask`).
