# Webhooks

> Verified against code on 2026-10-20 (backend@cc4b2d81).

Inbound webhooks let other systems push events into a pod; outbound webhooks
let a pod notify other systems. Both go through the same event chain as any
other write ([event-chain.md](event-chain.md)).

## Inbound

All inbound webhooks are mounted under `/api/webhooks` in `apps/api/src/index.ts`.

| Path                            | Sender                       | Authentication                                                                                                                | Handler                                        |
| ------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `POST /inbound/:subscriptionId` | any external service         | `X-Synap-Signature` or `X-Hub-Signature-256`: `sha256=<hex>`, HMAC-SHA256 of the raw body with the subscription's secret      | `packages/api/src/routers/webhooks-inbound.ts` |
| `POST /messaging`               | messaging provider (Unipile) | `unipile-signature: t=…,v0=<hex>`, HMAC-SHA256 of `t.rawBody` with a Unipile v2 webhook endpoint's secret (read from Unipile) | same file                                      |
| `POST /calcom/:token`           | Cal.com                      | `:token` selects the config; `x-cal-signature-256` HMAC (no `sha256=` prefix)                                                 | same file                                      |
| `POST /fireflies/:token`        | Fireflies                    | `:token`; plus `x-hub-signature` HMAC when a signing secret is configured                                                     | same file                                      |
| `POST /mailgun/:token`          | Mailgun                      | `:token`; Mailgun signature (HMAC of timestamp + nonce)                                                                       | same file                                      |
| `POST /postiz/:token`           | Postiz                       | `:token` only (Postiz sends no signature)                                                                                     | same file                                      |
| `POST /n8n/inbox`               | n8n                          | `X-Webhook-Secret`                                                                                                            | `apps/api/src/webhooks/n8n.ts`                 |
| `POST /kratos`                  | Ory Kratos                   | `X-Webhook-Secret`                                                                                                            | `apps/api/src/webhooks/kratos.ts`              |
| `POST /intelligence/callback`   | Intelligence Service         | `Authorization: Bearer`; required, never fails open                                                                           | `apps/api/src/webhooks/intelligence.ts`        |

Rules the handlers share:

- Secrets and signatures are compared with `crypto.timingSafeEqual` after a
  length check.
- **Generic inbound.** Only an active INBOUND source (`direction = 'inbound'`, 0362) receives: an outbound subscription's secret is known to the endpoint
  the pod delivers to, so it never authenticates a call here. A source created
  by an API key is accepted only while that key is live (the outbound worker's
  rule, `subscriptionKeyLive`). An unknown, inactive or outbound subscription,
  a bad signature and a revoked key return the same 401, so subscription ids
  cannot be enumerated. Bodies are
  capped at 1 MB. A valid call updates `last_triggered_at` and emits
  `external_webhook.received` with `{ subscriptionId, payload, event?,
deliveryId? }`, so an automation can trigger on it
  (`eventPattern: "external_webhook.received.completed"`, filter on payload
  fields, or `triggerType: "webhook"` bound to the subscription id, which sees
  them at `trigger.payload.body`, `.event`, `.deliveryId`). `event` and
  `deliveryId` are copied from the sender's headers when present
  (`X-Synap-Event` / `X-Synap-Event-Type` / `X-GitHub-Event`,
  `X-Synap-Delivery-Id` / `X-GitHub-Delivery`) and absent otherwise. A signed
  `ping` event (the handshake GitHub sends when a hook is created) is answered
  200 and fires nothing.
- **Generic inbound is stored before it is answered** (0372). The sender
  treats a 2xx as delivered and GitHub never redelivers by itself, so the
  handler writes the delivery to `inbound_deliveries` first and answers 500 if
  it cannot. The event above is fanned out from the stored row
  (`dispatchInboundDelivery`, `packages/events/src/inbound-delivery.ts`); a
  fan-out that does not reach the queue stays owed and the
  `inbound-delivery-sweeper` cron (every minute) retries it with a backoff. A
  delivery id is unique per subscription: a redelivery is answered
  `{ received: true, deduped: true }` and fires nothing again, and the trigger
  matcher's fingerprint is that id (`<subscriptionId>:delivery:<id>`). The
  runs a delivery starts carry its row id at `trigger.payload.inboundDeliveryId`.
  Delivered rows are kept 14 days. Not covered: a run that fails after it
  started is not re-run (its earlier steps may have written), and an
  automation that was paused when the delivery came is not replayed.
- **n8n inbox is stored before it is answered too** (0500, durable-events
  plan 0cd0e3bc decision E7). Each valid item is a row of
  `inbound_deliveries` with `source = 'n8n'` and no subscription (n8n
  authenticates with its own secret, and an inbound source is a credential
  only a person mints). Its delivery id is
  `provider:account:workspaceId:externalId`, unique per person and space, so
  an item resent to the same space is stored and fired once, and the same item
  posted to two spaces fires in both. The row fans
  out `inbox_item.received` (`n8nInboxItemSideEffect`), retried by the same
  sweeper. The door answers 500 when an item could not be stored, 400 when an
  item was invalid (the valid ones are stored), else 200.
- **Kratos `identity.updated`** answers 500 when the sync fails, or when
  the sync landed but its fan-out had no queue (the sync is an upsert, so a
  repeat is safe) (`apps/api/src/webhooks/kratos-identity-sync.ts`). Kratos
  itself does not retry a webhook on 5xx, and no Kratos hook calls this route
  today (it is not wired in `generate_kratos_config`): the 500 reports the
  failure to whatever calls it; it does not by itself cause a retry.
- **n8n payload retention (privacy).** An n8n item is kept in
  `inbound_deliveries` for 14 days once delivered, and its payload is
  readable through a source grant.
- **Rolling back 0500:** settle the pending `source = 'n8n'` rows first
  (let the sweeper deliver them, or delete the ones you accept losing). The
  rollback makes `subscription_id` NOT NULL again, which those rows cannot
  satisfy.
- **Token-path providers** (`:token`): the token selects the provider's config on
  its tool (`metadata.<provider>.webhook`); an unknown token is a 404. Cal.com
  and Fireflies dedup on their own ids, and a backfill poller recovers events a
  webhook missed. Fireflies acknowledges first and fetches the transcript in a
  `fireflies-ingest` job; when that job cannot be queued it answers 503, never
  200 "queued".
- **Messaging** answers 200 to a request that is not a signed event it
  handles (unsigned, mis-signed, unparsable), so the provider does not retry
  a payload it will never accept. Every Unipile endpoint secret must be
  non-empty to verify anything. A signed event whose handling FAILED answers
  500, so Unipile retries it (`recordInboundMessage` is idempotent on its
  seed).
- Writes go through service functions that owe their fact (`oweEvent`)
  (`MessagingAccountService` for messaging accounts, `syncUserFromKratos` for
  Kratos), never through a bare insert. The resulting events
  (`external_message.received`, `messaging_account.*`, `inbox_item.received`,
  `inbox_item.analyzed`, `user.updated`, ...) are listed in
  `OperationalEventTypes`.

**Connector sync is not a webhook here.** The connector broker's webhook lands on
the control plane, which then calls the pod's
`POST /api/connectors/sync-trigger`. See [sync-sources.md](sync-sources.md).

**Neither are the Synap GitHub App's events.** The App's webhook lands on the
control plane, which forwards each delivery to the pods holding a verified
connection to its installation: `POST /api/code-host/events`
(`packages/api/src/routers/code-host-events.ts`), a CP token bound to the body's
SHA-256, stored in `inbound_deliveries` (`source = 'github-app'`) and mapped to
dev-loop facts by one table (`services/github/code-host-event-map.ts`).

### Adding an inbound provider

1. Add a route to `webhooks-inbound.ts` (or a router in `apps/api/src/webhooks/`
   mounted under `/api/webhooks/<provider>`), static paths before parameterised
   ones.
2. Verify authentication first, timing-safe.
3. Parse the payload with a Zod schema.
4. Write through a service that owes its fact (`oweEvent`) with the workspace.
5. Add any new event type to `OperationalEventTypes`
   (`packages/events/src/event-types.ts`).

## Outbound

Subscriptions live in `webhook_subscriptions` (url, event types, secret,
optional workspace, owner `user_id`, and `api_key_id` when an API key created
it). They are managed through tRPC `webhooks` (`packages/api/src/routers/webhooks.ts`:
`create`, `list`, `update`, `delete` and workspace variants) and through Hub
Protocol `POST/GET /api/hub/webhooks`, `DELETE /api/hub/webhooks/:id`
(`routers/hub-protocol/rest/webhooks.ts`, requires `hub-protocol.write`; a key
sees only its own subscriptions).

Every outbound POST is sent by one worker, the `webhook-delivery` queue
(`packages/jobs/src/workers/webhook-worker.ts`). Two producers feed it:

1. the domain-event reactor of the fan-out (every owed fact except
   sync-origin writes), wire format `event.v1`: body
   `{ type, subjectId, userId, data, timestamp }`, headers
   `X-Synap-Event-Type`, `X-Synap-Event-Id`, `X-Synap-Signature: <hex>`;
2. `dispatchWebhooksForEvent` (`packages/api/src/utils/webhook-delivery.ts`, chat
   events and entity property updates), wire format `chat.v1`: body
   `{ event, data, timestamp }`, headers `X-Synap-Event`,
   `X-Synap-Signature: sha256=<hex>`.

Both formats are kept byte-compatible for existing subscribers; every request
also carries `X-Synap-Webhook-Format` and a stable `X-Synap-Delivery-Id`, and
consumers dedupe on the delivery id. The body is frozen at enqueue, so a pg-boss
retry resends the same bytes under the same signature. Each attempt is logged
in `webhook_deliveries`.

Audience rules:

- **Match:** an empty `eventTypes` list means every event (only legacy rows;
  the create APIs require at least one type).
- **Workspace:** a workspace-bound subscription receives only events whose
  subject is in that workspace.
- **Readers only:** a subscription receives an event only if its owner may read
  the subject (channel read rule, entity access layer). A failed audience read
  delivers to nobody.
- **Key-bound:** a subscription created by an API key is delivered only while
  that key is active, unrevoked and unexpired, and only for subjects the key's
  grant can read.

## History

- The generic inbound endpoint was `POST /api/webhooks/inbound/{keyId}` with an
  API-key bearer; it is now keyed by subscription id and signed with the
  subscription's secret.
- Hub webhook subscriptions once required a `webhook:manage` key scope; that
  scope was retired on 2026-10-06 and the routes check `hub-protocol.write`.
