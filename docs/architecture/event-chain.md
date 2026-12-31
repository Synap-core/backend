# Event chain and signal routing

> Verified against code on 2026-10-20 (backend@cc4b2d81). Realtime event naming
> is in [realtime.md](realtime.md) and
> [../decisions/realtime-event-naming.md](../decisions/realtime-event-naming.md).

Every state change in a pod reaches two places: the `events` table (the
append-only audit chain) and a set of pg-boss jobs that react to it. Proposals
are review states inside that same chain. This page covers the chain, the
automation-triggerable event types, and how AI and automation output is routed
to a surface.

## The two halves

```
write, in one transaction
  ├─ the row
  └─ oweEvent(tx, fact)       → event_outbox
        │ commit
dispatchOwed                  → events table: {subjectType}.{action}.completed
        └─ the reactors, each queueing pg-boss jobs:
             reactions                 the built-in rules (BUILT_IN_REACTIONS)
             automation-trigger-match  the person's automations
             webhook-delivery          outbound webhooks
             search-index, entity-embedding, ...
```

- **A fact somebody hears is owed** (`packages/events/src/owed-events.ts`):
  `oweEvent()` writes it in the write's own transaction, so both commit or
  neither does. `dispatchOwed()` delivers it after the commit: the one
  `events` row, then the reactors. What a crash or a queue that is down left
  undelivered, the sweeper delivers again.
- **A record nobody reacts to** (`reach: "log"` in the catalog) is one row:
  `recordLogOnly()` (`packages/events/src/log-only.ts`).
- `auditLog()` (`packages/api/src/utils/audit-log.ts`) writes one event row, the
  governance phases (`.requested`, `.validated`) among them, and reaches no
  reactor. A failure is logged, and thrown only with `throwOnError`.
  Repositories that extend `BaseRepository` also append a `.completed` row
  (`emitCompleted`, `packages/database/src/repositories/base-repository.ts`);
  its hooks drive realtime, SSE and peer sync, never a reactor. When the same
  write owes a fact, that row takes the owed id (`echoAs`, `echoAsRow` in
  `packages/api/src/services/entities/entity-fact.ts`): one change, one row.
- **An event with no space** starts only its person's automations that cover all
  spaces (`noSpaceEventReachesEverySpace` in
  `packages/jobs/src/workers/automation-trigger-matcher.ts` names the
  exceptions). What such a run reads, and where it saves:
  `packages/jobs/src/utils/run-space.ts`.
- The reactors registered by hand (`packages/events/src/reactors.ts`) are
  plumbing, each named with its reason in the tripwire
  `hand-wired-reactors-ratchet.test.ts`. A product reaction ("when X happens,
  do Y") is a row of `BUILT_IN_REACTIONS`
  (`packages/jobs/src/utils/reactions/built-ins/`), never a new reactor.
- **Sync-origin writes** (`origin: "sync"`, a connector mirroring data in) do
  not trigger outbound webhooks, nor a built-in rule that skips them
  (`skipsSync`). They still reach the automation matcher, so an automation can opt in. A sync run reports once
  at its end with `connector_sync.complete.completed`.

## Proposals in the chain

For a governed mutation the chain is:

```
<subject>.<action>.requested     correlationId = X
        │
pending proposal                  data.correlationId = X
        │                         data.requestedEventId = id of the .requested event
<subject>.<action>.validated     same correlationId (on approval)
        │
<subject>.<action>.completed     same correlationId (materialised)
```

- A mutation router records `.requested` and calls `checkPermissionOrPropose()`.
  If review is needed it calls `createPendingProposal()`
  (`packages/api/src/utils/permission-check.ts`).
- Explicit proposal endpoints call `createEventBackedProposal()`
  (`packages/api/src/utils/event-backed-proposal.ts`), which records
  `.requested` and then delegates to `createPendingProposal()`. An agent write
  that exactly matches an existing pending proposal returns that proposal
  without recording a second `.requested` event.
- Approval emits `.validated` with the same `correlationId` (the executors in
  `packages/api/src/routers/proposals/executors/`); materialisation emits
  `.completed`.

The proposal row holds review and provenance (status, reviewer, attribution,
summary, reasoning); the `events` table holds the timeline. Enriched proposal
responses carry a `review` object (`ProposalReviewModel` in
`packages/types/src/proposals/index.ts`) with `correlationId` and the correlated
`events`. Clients render the timeline from `review.events` instead of
rebuilding the trace.

## Automation-triggerable events

`OperationalEventTypes` in `packages/events/src/event-types.ts` is the single
list of the event types a door can owe or log, and that
`GET /api/hub/events?types[]=...` can filter. An automation's `eventPattern` can
fire on those with `reach: "fan-out"`, except the ones marked
`reachesMatcher: false`; `reach: "log"` types only record.
Each entry has a `type`, a label, a domain, a description and the `filterKeys`
a trigger may filter on. The pattern is `{singular-domain}.{action}.{modifier}`,
for example:

| Type                                | When                                                             |
| ----------------------------------- | ---------------------------------------------------------------- |
| `entity.create.completed`           | an entity was created                                            |
| `entity.update.completed`           | fields or properties changed (`changedKeys`, `previous.<field>`) |
| `entity.transition.completed`       | a lifecycle status moved through `moveStatus`                    |
| `proposal.approved.completed`       | a proposal was approved                                          |
| `capture.complete.completed`        | the capture pipeline finished                                    |
| `connector_sync.complete.completed` | a connector sync run finished                                    |
| `channel_message.created.completed` | a message was posted to a channel                                |

The full list is generated in
[../reference/events.md](../reference/events.md). `GeneratedEventTypes` in `generator.ts` uses a different, table-based pattern for schema
documentation; automations never match those strings.

## Automation trigger config

The trigger kind is the `automations.trigger_type` column; the per-kind
settings are the typed `AutomationTriggerConfig` in
`packages/database/src/schema/automations.ts`: `eventPattern` and generic
dot-notation `filters` for event triggers, `expression` for cron,
`webhookSubscriptionId` for webhook triggers, and typed filters per source
(`provider` and `syncStatus` for connector syncs, `channelId`, `messageRole`
and `shape` for channel messages, `relationType` and `changeType` for
relations, `proposalEventType` for proposals, `profileSlug`, `entityId`,
`projectId`).

## Delivery routing

AI and automation output that is meant for a person is routed by domain to one
or more surfaces, according to `workspace.settings.deliveryPreferences`
(`DeliveryPreferences` in `packages/database/src/schema/workspaces.ts`).

| Domain       | Source                                                      | Default surface |
| ------------ | ----------------------------------------------------------- | --------------- |
| `proactive`  | cron briefings, digests, insights, nudges                   | `feed`          |
| `ai_insight` | Intelligence Service posts (`POST /api/hub/proactive/post`) | `feed`          |
| `automation` | automation `channel_message` output nodes                   | `feed`          |
| `connector`  | connector sync completion                                   | `notification`  |

Surfaces: `feed` (the proactive feed channel), `chat` (the personal chat
channel), `notification` (a notification row), `external` (a bound Discord,
Telegram or other messaging channel, with `provider` and `channelRef`), and
`suppress` (drop the signal).

The entry point is `routeSignal()`
(`packages/api/src/utils/delivery-router.ts`). When the signal is
agent-initiated, external delivery goes through the external-send capability
gate. A caller may pass `externalOverride` to target a specific external
channel.
