# Hub Protocol REST surface

> Verified against code on 2026-10-20 (backend@cc4b2d81).

The Hub Protocol is the REST API every non-browser client of a pod uses: the
Intelligence Service, external agents, sidecars and the CLI. It is mounted at
`/api/hub/*` (Hono, not tRPC). All Intelligence Service to pod traffic goes
through it; the Intelligence Service never touches the database.

The Zod schemas of the insight format (`HubInsight`, `Action`, `Analysis`) live
in `packages/hub-protocol` and are documented in its
[README](../../packages/hub-protocol/README.md). This page covers the REST
surface in `packages/api`.

## Layout

- `packages/api/src/routers/hub-protocol-rest.ts` is the orchestrator: it owns
  the Hono app, the middleware chain and the order in which route slices are
  registered. Hono matches the first route that fits, so registration order is
  part of the contract (static paths before `/:id`).
- `packages/api/src/routers/hub-protocol/rest/*.ts` holds one file per
  resource; `rest/_codecs/*.ts` holds request and response schemas.
- `packages/api/src/routers/hub-protocol/_middleware/` holds the auth and
  focus-session middleware and the write wrapper (`guarded-write.ts`).

## Middleware chain

1. **Health** routes register first and need no auth.
2. **Auth** (`_middleware/auth.ts`) accepts four credentials: a Synap app's
   device token (`Bearer synap_pd_…`, the desktop or Relay signed in through
   the pod's OAuth door), a bearer token the pod signed itself for one
   Intelligence Service turn (the IS delegation, `utils/is-delegation.ts`), a
   bearer API key (agents, the CLI), or a Kratos session in `X-Session-Token`
   (the extension and web clients). A device token and a Kratos session are
   the person, with full `hub-protocol.read` and `hub-protocol.write` scopes; a
   device session must have signed in recently (a step-up) at a route that
   creates or widens a credential (`refuseStaleDeviceSession`, tripwire
   `credential-doors-refuse-device-session`). The paths auth never reads are
   one list, `_middleware/auth-skip.ts`. Failures return the
   standard 401 envelope (`utils/auth-error.ts`). See
   [api-keys.md](api-keys.md) for key types, grants and scopes, and
   [auth-and-federation.md](auth-and-federation.md) for sessions and federated
   tokens.
3. **Focus session** (`_middleware/session.ts`): reads `X-Session-Id` once,
   checks it names a focus session owned by the authenticated principal, and
   exposes it to every route.
4. **Guarded writes** (`_middleware/guarded-write.ts`): not a middleware but
   a wrapper installed on the app before the route slices (`guardHubWrites`),
   which wraps the own handler of every write route they register. Below.

## OpenAPI

- `GET /api/hub/openapi.json` serves an OpenAPI 3.1 document, always on.
- `GET /api/hub/docs` serves Swagger UI only when `NODE_ENV !== "production"`.
- Routes defined with `app.openapi(route, handler)` (`@hono/zod-openapi`) get
  runtime validation of body, params and query; failures are flattened into
  `{ error: "<path>: <message>, ..." }` before the handler runs. Other routes
  register their documentation with `registerOpenApi` and validate inside the
  handler.

## Writes: pending, in progress, replay, Idempotency-Key

Every write route (`POST`, `PUT`, `PATCH`, `DELETE`, except the POSTs the
grant fence classes a read) runs its handler through the one write wrapper,
shared with MCP (`services/write-receipts/write-requests.ts`). The rule: no
answer delivered means not done yet.

- A request identical to one still running (same caller, route, query, focus
  session and body) gets `409 IN_PROGRESS` with its `operationId`, and does
  not run.
- A write still running at the end of the request's budget (the 30 s guard,
  or the caller's `X-Synap-Deadline-Ms` less its reply margin) answers
  `202 { outcome: "pending", operationId }` with
  `Location: /api/hub/operations/<id>`, keeps running and stores its answer.
  `GET /api/hub/operations/:id` reads it; the retry replays it.
- A write whose caller hung up before its answer keeps that answer for the
  retry (`X-Idempotent-Replay: true`). A delivered write is never collapsed:
  two deliberate identical writes stay two.
- An optional `Idempotency-Key` header (8-256 chars) replays the first 2xx
  answer for 24 hours; the same key with another request is refused
  `422 IDEMPOTENCY_KEY_REUSED`. A non-2xx answer is not kept.
- The record is the durable `write_receipts` table; the normal path writes no
  row. An upload is never collapsed by its content (its body is not read to
  fingerprint it). A body that matches the secret-field pattern (`hubApiKey`,
  `subToken`, `apiKey`, `provisioningToken`, `sessionToken`, `secret`,
  `privateKey`, `kratosSecret`) is never kept.
- Never wrapped: routes that run before auth and routes that answer a one-shot
  secret or credential (`SECRET_HUB_WRITE_PATHS`), listed with their reason in
  `packages/api/src/__tripwires__/write-request-doors.allowlist.json`; the
  tripwire next to it keeps every other write route under the wrapper.

`@synap-core/hub-rest-client` sends a fresh key on every mutating request, so
its own retries are safe.

## Per-user sub-tokens

One agent key can act for many end users of a shared front end (for example a
shared Open WebUI). Enabled by default; `HUB_PROTOCOL_SUB_TOKENS=false` turns it
off (`services/external-user-mapping.ts`).

- **Header remap:** send `X-External-User-Id: <opaque id>` with the parent
  agent key. The pod looks up `(parent key, external user id)` in
  `api_key_external_users`, provisions the user and mapping on first sight, and
  runs the request as that user. Without the header nothing changes. When the
  user cannot be looked up the pod answers 503 `outside_user_unavailable`: try
  again. A header with no id in it is a 400 `outside_user_blank`.
- **Child keys:** `POST /api/hub/setup/external-user` with
  `mintSubToken: true` mints a child key (`api_keys.parent_key_id`). Revoking the
  parent revokes its children, and a child cannot widen its parent's scopes.
- `HUB_PROTOCOL_EXTERNAL_USER_WORKSPACE_STRATEGY` decides which space a newly
  provisioned external user joins, as an editor. `first` (default): the space
  the key is bound to, when the key's owner manages it; a key bound to no space
  gives no seat, so a new user can write nowhere until somebody seats them.
  `all`: every space of the key's owner, members-only ones included, never a
  system space (Pod Admin) or an archived one. `none`: no space. The
  answer of `POST /api/hub/setup/external-user` names the space in `spaces`, or
  says in `note` what to do when there is none.

## Threads

- `POST /api/hub/threads` with `externalSource` and `externalId` upserts: the
  partial unique index `channels_external_source_id_unique` deduplicates, a
  concurrent insert is recovered from the `23505` violation, and a hit returns
  `{ id, title, reused: true }`.
- `POST /api/hub/threads/:threadId/messages.batch` inserts 1 to 100 messages in
  one transaction. `autoRespond` fires at most once, for the last user message,
  so a replayed history does not start one agent turn per message.

## Event stream

`GET /api/hub/events` lists events (filter with `types[]`, see
[event-chain.md](event-chain.md)). `GET /api/hub/events/stream` is the
Server-Sent Events version:

- `event: event` frames carry the event JSON and its id; reconnect with
  `?since=<ISO timestamp>` to catch up.
- `event: heartbeat` every 30 seconds keeps proxies from closing the connection.
- The handler subscribes before it drains the catch-up, buffers live events
  (cap 1,000) and then writes through. An event can arrive twice across that
  boundary, so consumers dedupe by event id.
- The stream manager is in memory, so it fans out within one API process only.

## Write provenance

`POST /api/hub/entities` accepts `source`, one of `HUB_WRITE_SOURCES`
(`packages/types/src/proposals/index.ts`): `intelligence`, `agent`,
`openwebui-pipeline`, `extension`, `cli`, `n8n`, `raycast`. The response echoes
`effectiveWorkspaceId` so the caller can see the scope it resolved to.

## Agent keys and the human they act for

An agent key can carry `api_keys.linked_user_id`, the human it acts for. When
it does, `POST /api/hub/memory` also writes the fact under that human (sub-token
keys excluded). `POST /api/hub/setup/agent` resolves the linked human when none
is given only on a single-human pod; on a pod with more than one human it
returns 409 `LINKED_USER_REQUIRED` with the candidates. Pod-wide agent keys
carry no linked human and are governed as their own principal.

## Webhook subscriptions

`/api/hub/webhooks` registers push subscriptions. See
[webhooks.md](webhooks.md).

## History

- 2026-05: the Hub Protocol source list included `openclaw`; it was removed
  with the OpenClaw surfaces (2026-10-14).
- The sub-token feature was opt-in (`HUB_PROTOCOL_SUB_TOKENS=true`); it is now on
  by default and inert unless a request sends `X-External-User-Id`.
- `setup/agent` used to link the oldest human on the pod silently; it now fails
  closed on multi-human pods.
