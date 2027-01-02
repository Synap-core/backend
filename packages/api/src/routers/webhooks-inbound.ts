import { createHash, createHmac, timingSafeEqual } from "crypto";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { createLogger } from "@synap-core/core";
import { WEBHOOK_EVENT_HEADERS } from "@synap-core/types/automations";
import { UNDECIDED_PROPOSAL_STATUSES } from "@synap-core/types/proposals/attention";
import {
  db,
  eq,
  ne,
  and,
  inArray,
  isNull,
  drizzleSql,
  documents,
  entities,
  inboundDeliveries,
  proposals,
  channels,
  ChannelType,
  messages,
  messagingAccounts,
  webhookSubscriptions,
  resolveVaultSecret,
  parseVaultReference,
  ProfileResolutionService,
  recordInboundDelivery,
  type RecordInboundDeliveryInput,
} from "@synap/database";
import {
  dispatchInboundDelivery,
  dispatchOwed,
  inboundFailureText,
  oweEvent,
  registerInboundSourceHandler,
  type StoredInboundDelivery,
} from "@synap/events";
import {
  changedKeysOf,
  changedPropertiesData,
} from "../services/entities/entity-fact.js";
import { moveStatus } from "../services/lifecycle/move-status.js";
import { getBoss } from "@synap/jobs";
import {
  FIREFLIES_INGEST_QUEUE,
  type FirefliesIngestJobData,
} from "@synap/jobs/workers/fireflies-worker.js";
import {
  liveApiKeyIds,
  subscriptionKeyLive,
} from "@synap/jobs/workers/webhook-worker.js";
import { getMessagingConnector } from "../connectors/index.js";
import type {
  MessagingConnector,
  WebhookEvent,
} from "../connectors/MessagingConnector.js";
import { resolvePodOwnerUserId } from "../services/capabilities/pod-owner.js";
import { MessagingAccountService } from "../services/messaging-account-service.js";
import {
  recordInboundMessage,
  advanceDeliveryStatus,
  type ParticipantLookupRecord,
} from "../services/connectors/inbound-recorder.js";
import { resolveParticipant } from "../services/connectors/participant-lookup.js";
import { senderConversation } from "../services/connectors/sender-conversation.js";
import { recordAcceptedRelation } from "../services/connectors/linkedin-reach-sync.js";
import { accountHomeWorkspace } from "../services/connectors/account-home-workspace.js";
import {
  MESSAGING_HISTORY_IMPORT_QUEUE,
  MESSAGING_WEBHOOK_ENSURE_QUEUE,
  type MessagingHistoryImportJobData,
} from "@synap/jobs/workers/messaging-sync.js";
import { markWebhookSeen } from "../services/connectors/mark-webhook-seen.js";
import { submitCaptureGraph } from "../services/capture-agent/submit-capture-graph.js";
import { stageCaptureSources } from "../services/intake/record-structure-intake.js";
import { getCaptureAgentUserId } from "../services/capture-agent/ensure-capture-agent.js";
import type { CalBookingPayload } from "../services/calcom/map-booking-to-graph.js";
import {
  bookingGraphFor,
  calBookingIdempotencyKey,
} from "../services/calcom/booking-graph.js";
import { mapMailgunInboundToMessage } from "../services/mailgun/map-inbound-to-message.js";
import {
  collectMailgunAttachments,
  type MailgunFilePart,
} from "../services/mailgun/collect-mailgun-attachments.js";
import { holdMailgunAttachments } from "../services/mailgun/hold-mailgun-attachments.js";
import {
  discardStagedMailgunAttachments,
  readStagedMailgunAttachments,
  stagedMailgunFile,
  stageMailgunAttachments,
  type StagedMailgunFile,
} from "../services/mailgun/stage-mailgun-attachments.js";
import { resolveToolByWebhookToken } from "../services/webhooks/resolve-tool-by-webhook-token.js";
import {
  storedDeliveryHeld,
  WEBHOOK_HELD_NOTE,
  webhookActsFor,
} from "../services/webhooks/webhook-acts-for.js";
import type { InboundWebhookProvider } from "../services/webhooks/inbound-webhook-providers.js";
import {
  postizWebhookPayload,
  recordPostizPublished,
} from "../services/postiz/record-postiz-published.js";

const logger = createLogger({ module: "webhooks-inbound" });

export const webhooksInboundRouter = new Hono();

/**
 * Constant-time path-token compare — same idiom as this file's HMAC checks
 * (`timingSafeEqual` + explicit length pre-check, since `timingSafeEqual`
 * throws on unequal-length buffers). `resolveToolByWebhookToken` already
 * matched the row on this same comparison, so this check is a defense-in-
 * depth redundancy today (never actually false when `calTool`/`ffTool`/
 * `mgTool` is non-null) — but it must use the same constant-time discipline
 * as everything else on this path; a lingering `!==` here is exactly the
 * inconsistency that makes the next person conclude `===` is fine.
 */
function tokensMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/**
 * Redeem a token-in-path route's signing secret from `webhook.secretVaultRef`.
 * The mint door (`provisionInboundWebhook`, `signingSecret`) stores it as a
 * `vault://<id>` reference; `resolveVaultSecret` takes the bare id (and an
 * optional field), so the reference is parsed first. A value that is not a
 * reference is passed as it is (a bare id written by hand). Never logged.
 */
function redeemWebhookSecret(
  secretVaultRef: string,
  ownerUserId: string
): Promise<string | null> {
  const ref = parseVaultReference(secretVaultRef);
  return ref
    ? resolveVaultSecret(ref.secretId, ownerUserId, ref.fieldName)
    : resolveVaultSecret(secretVaultRef, ownerUserId);
}

/**
 * The signing secret of an inbound source, or null when it cannot be read.
 * A source made or rotated since 0562 keeps it in its owner's vault
 * (`secret_ref`, `vault://<id>`), redeemed as the owner (`user_id`), the
 * person whose vault `createInboundWebhookSource` wrote; a reference that does
 * not parse is unreadable, never passed on as a bare id. A source made before
 * keeps its plain `secret` (moved to the vault on its next rotation). An
 * empty one is unreadable too. Never logged.
 */
async function inboundSourceSecret(subscription: {
  userId: string;
  secret: string | null;
  secretRef: string | null;
}): Promise<string | null> {
  let secret: string | null = subscription.secret;
  if (subscription.secretRef) {
    const ref = parseVaultReference(subscription.secretRef);
    secret = ref
      ? await resolveVaultSecret(
          ref.secretId,
          subscription.userId,
          ref.fieldName
        )
      : null;
  }
  // An empty secret is no secret: an HMAC under the empty key is one anyone
  // can compute (security review 24 Dec, finding 4411ee4d). Unreadable, like
  // the token-in-path doors' `!secret`.
  return secret ? secret : null;
}

// Generic inbound webhook — external backend → Synap
// Static route must appear before /:id dynamic routes (Hono ordering rule)
// Inbound webhook bodies are small trigger payloads, not bulk uploads — cap
// hard to blunt a memory-DoS via `c.req.text()`. (The app-wide rate limiter,
// `app.use("*", rateLimitMiddleware)` — multi-class crud default 500/15m per
// Bearer-hash or IP — already throttles.)
const MAX_INBOUND_WEBHOOK_BODY = 1 * 1024 * 1024; // 1 MB
/**
 * Mailgun's parsed POST carries the email's files in the body. The per-file
 * ceiling is the door's (25 MB, `CONNECTOR_ATTACHMENT_POLICY`); Mailgun
 * documents no inbound size cap (25 MB is its SENDING cap), so this is OUR
 * bound: one 25 MB message plus the parsed copies of its text and headers.
 * Beyond it the request is refused (413) before anything is read.
 */
const MAX_MAILGUN_INBOUND_BODY = 40 * 1024 * 1024; // 40 MB

// Senders sign the SAME way (`sha256=<hex>` HMAC-SHA256 of the raw body with
// the subscription secret) but under different header names. Synap's own name
// first, then the conventional WebSub/GitHub one; the first present is read.
const SIGNATURE_HEADERS = ["x-synap-signature", "x-hub-signature-256"];
// The event type and delivery id a sender carries in HEADERS, not the body.
// Forwarded on the automation event so a flow can branch on the event type and
// a consumer can dedupe a redelivery. Absent when the sender sends none.
// Synap's own names are the ones its outbound worker sends (chat.v1, event.v1).
// The ONE list a webhook automation's event filter is documented against
// (`WEBHOOK_EVENT_HEADERS`, @synap-core/types/automations).
const EVENT_TYPE_HEADERS = WEBHOOK_EVENT_HEADERS.map((h) => h.toLowerCase());
const DELIVERY_ID_HEADERS = ["x-synap-delivery-id", "x-github-delivery"];
// The handshake event a sender posts when the webhook is created: answered 2xx
// once authenticated, never forwarded to automations.
const PING_EVENT = "ping";

function firstHeader(
  header: (name: string) => string | undefined,
  names: readonly string[]
): string | undefined {
  for (const name of names) {
    const value = header(name)?.trim();
    if (value) return value;
  }
  return undefined;
}

webhooksInboundRouter.post("/inbound/:subscriptionId", async (c) => {
  const subscriptionId = c.req.param("subscriptionId");

  const contentLength = c.req.header("content-length");
  if (
    contentLength &&
    Number.parseInt(contentLength, 10) > MAX_INBOUND_WEBHOOK_BODY
  ) {
    return c.json({ error: "Payload too large" }, 413);
  }

  // Only an INBOUND source receives here (0362). An outbound row's secret is
  // known to the endpoint the pod DELIVERS to, so accepting it here let that
  // third party forge signed events into the space's automations (pre-launch
  // audit 2026-10-28, webhooks F3).
  const subscription = await db.query.webhookSubscriptions.findFirst({
    where: and(
      eq(webhookSubscriptions.id, subscriptionId),
      eq(webhookSubscriptions.active, true),
      eq(webhookSubscriptions.direction, "inbound")
    ),
  });

  // Uniform auth failure: an unknown/inactive/outbound subscription, a bad
  // signature, a secret that cannot be read and a revoked creating key return
  // the SAME 401 body, so a caller cannot enumerate which subscription ids
  // exist. Verify HMAC-SHA256 — timingSafeEqual needs equal-length buffers.
  const header = (name: string) => c.req.header(name);
  const signature = firstHeader(header, SIGNATURE_HEADERS) ?? "";
  const signingSecret = subscription
    ? await inboundSourceSecret(subscription)
    : null;
  if (subscription && signingSecret == null) {
    logger.warn(
      { subscriptionId, reason: "secret_unresolvable" },
      "Inbound webhook source's signing secret cannot be read (secret_unresolvable)"
    );
  }
  // No source or no readable secret: the same 401 as a bad signature, and the
  // body is not read.
  if (!subscription || signingSecret == null) {
    logger.warn(
      { subscriptionId, known: subscription != null, keyLive: false },
      "Rejected inbound webhook (unknown source, invalid signature or revoked key)"
    );
    return c.json({ error: "Unauthorized" }, 401);
  }

  // The body is read only now: the source is known and can verify it (the
  // app's streamed cap bounds the read).
  const rawBody = await c.req.text();
  if (rawBody.length > MAX_INBOUND_WEBHOOK_BODY) {
    return c.json({ error: "Payload too large" }, 413);
  }
  const expected = `sha256=${createHmac("sha256", signingSecret).update(rawBody).digest("hex")}`;
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  const sigValid =
    sigBuf.length === expBuf.length && timingSafeEqual(sigBuf, expBuf);

  // A source created by an API key lives only while that key does: the same
  // rule the outbound worker applies (S2, `subscriptionKeyLive`).
  const keyLive =
    sigValid &&
    subscriptionKeyLive(
      subscription.apiKeyId,
      await liveApiKeyIds([subscription.apiKeyId])
    );

  if (!sigValid || !keyLive) {
    logger.warn(
      { subscriptionId, known: true, keyLive },
      "Rejected inbound webhook (unknown source, invalid signature or revoked key)"
    );
    return c.json({ error: "Unauthorized" }, 401);
  }

  const event = firstHeader(header, EVENT_TYPE_HEADERS);
  const deliveryId = firstHeader(header, DELIVERY_ID_HEADERS);
  if (event === PING_EVENT) {
    return c.json({ received: true, ping: true }, 200);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    payload = rawBody;
  }

  // DURABLE BEFORE THE 200 (finding 66e1e526). The sender treats a 2xx as
  // delivered and never resends it (GitHub never redelivers on its own), so
  // the delivery is stored first and the automation event is fanned out FROM
  // the stored row: a fan-out that fails now is retried by the sweeper
  // (`dispatchDueInboundDeliveries`), not lost. A store that fails answers
  // 500, so the sender sees the failure and can resend. The sender's delivery
  // id is unique per subscription: a redelivery is answered 200 and stored,
  // fired and counted once.
  let stored: { id: string; duplicate: boolean };
  try {
    stored = await recordInboundDelivery(db, {
      subscriptionId,
      userId: subscription.userId,
      workspaceId: subscription.workspaceId,
      deliveryId,
      event,
      payload,
    });
  } catch (err) {
    logger.error(
      { error: inboundFailureText(err), subscriptionId },
      "Inbound webhook could not be stored — answered 500 so the sender retries"
    );
    return c.json({ error: "Delivery not stored" }, 500);
  }
  // Update lastTriggeredAt — the source's liveness, so a redelivery counts.
  await db
    .update(webhookSubscriptions)
    .set({ lastTriggeredAt: new Date() })
    .where(eq(webhookSubscriptions.id, subscriptionId));

  if (stored.duplicate) {
    logger.info(
      { subscriptionId, deliveryId },
      "Inbound webhook redelivered — already stored, nothing fired again"
    );
    return c.json({ received: true, deduped: true }, 200);
  }

  logger.info(
    { subscriptionId, workspaceId: subscription.workspaceId },
    "Inbound webhook received"
  );

  // The inline attempt; never throws. What it cannot deliver stays owed on
  // the row for the sweeper.
  await dispatchInboundDelivery(stored.id);

  return c.json({ received: true }, 200);
});

/**
 * The n8n inbox door is gone: n8n posts to a source like any service. Whoever
 * still calls the old address is told where to go. Delete once no caller is left.
 */
webhooksInboundRouter.all("/n8n/inbox", (c) =>
  c.json(
    {
      error:
        "This address is closed: create an inbound webhook source and post to /api/webhooks/inbound/<source id>, signed with its secret.",
    },
    410
  )
);

// ── A provider's delivery: stored, then acted on FROM the row ─────────────────
//
// Every provider route below verifies its sender first (an unverified one can
// store nothing), then stores the delivery and answers 200: what the provider
// is told is "we hold it". Its act is the handler registered for the door
// (`registerInboundWebhookHandlers`), run from the row by the inline attempt
// and by the sweeper's retries. A throw leaves the row owed; after
// INBOUND_DELIVERY_MAX_ATTEMPTS it stays undelivered with its `last_error`.

/**
 * Store one verified delivery and act on it. 500 = not stored: resend.
 * `onNotKept` runs when no row was made for it (a failure, or a duplicate).
 */
async function storeThenAct(
  c: Context,
  input: RecordInboundDeliveryInput,
  onNotKept?: () => Promise<void>
) {
  let stored: { id: string; duplicate: boolean };
  try {
    stored = await recordInboundDelivery(db, input);
  } catch (err) {
    logger.error(
      { error: inboundFailureText(err), source: input.source },
      "Provider webhook could not be stored — answered 500 so it is sent again"
    );
    await onNotKept?.();
    return c.json({ error: "Delivery not stored" }, 500);
  }
  if (stored.duplicate) {
    await onNotKept?.();
    return c.json({ received: true, deduped: true }, 200);
  }
  await dispatchInboundDelivery(stored.id);
  return c.json({ received: true }, 200);
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** A stored delivery of a tool's webhook: the body exactly as it was sent. */
const storedToolBody = z.object({ toolId: z.string(), body: z.string() });

/**
 * A tool's delivery acts for the person who connected the tool, in the tool's
 * space (`webhook-acts-for.ts`), read again when it acts. Held otherwise: it
 * stays stored, with the reason as its note.
 */
function forItsPerson(
  provider: InboundWebhookProvider,
  act: (row: StoredInboundDelivery) => Promise<string | void>
) {
  return async (row: StoredInboundDelivery): Promise<string | void> => {
    const { toolId } = z.object({ toolId: z.string() }).parse(row.payload);
    const held = await storedDeliveryHeld(provider, toolId, row);
    if (!held) return act(row);
    logger.warn(
      { toolId, provider, inboundDeliveryId: row.id, held },
      "Tool webhook delivery held"
    );
    return WEBHOOK_HELD_NOTE[held];
  };
}

// ── Cal.com inbound webhook — bookings → CRM graph ────────────────────────────
//
// Cal.com POSTs booking events here. We verify the signature (header
// `x-cal-signature-256` = hex HMAC-SHA256 of the RAW body, NO `sha256=` prefix —
// different from Synap's own `/inbound` scheme), dedup on booking uid + trigger,
// and turn a BOOKING_CREATED into ONE composite capture graph (person wearing
// the `lead` role at engaged + company + event, never a deal — W15; plus the
// booking's `attribution-event` linked to the person) via the shared
// submitCaptureGraph door.
//
// LANDS DIRECTLY, GOVERNED (founder, 26 Nov 2026: storing data from a
// connected tool is a data-only create). The graph is filed by the Capture
// agent for the tool's person, so `submitCaptureGraph` takes its agent-mode
// terminal: every member is scored by the ONE resolver
// (`captureGraphMemberVerdict` → `resolveAgentGovernanceDecision`, the engine
// the automation door's `checkAutomationWriteOrPropose` also runs). Under the
// default policy every member is a create on the `DEFAULT_AUTO_APPROVE` floor,
// so the booking is applied at once; a space or agent tightened to propose,
// a possible duplicate, or a pod with no Capture agent files ONE reviewable
// proposal instead. There is no bypass here: the policy decides.
// The `event` entity is event-sync-shaped, so an approved booking also mirrors to
// a native Discord scheduled event with no Google-Calendar dependency.
//
// Config lives on the `cal_com` tool: metadata.calcom.webhook =
//   { token, secretVaultRef, workspaceId?, ownerUserId?, seen: { "<uid>:<trigger>": iso } }
// The `:token` path segment selects + authorizes the config (unknown → 404, no leak).
// `seen` is shared with the backfill poller (bookings it already filed); the
// poller also heals the webhooks a pod that was down never received.
interface CalcomWebhookConfig {
  token?: string;
  secretVaultRef?: string;
  workspaceId?: string | null;
  ownerUserId?: string;
  seen?: Record<string, string>;
}

/** The payload's envelope, as Cal.com signs it. */
interface CalEnvelope {
  triggerEvent?: string;
  createdAt?: string;
  payload?: CalBookingPayload;
}

const CAL_TRIGGERS = new Set([
  "BOOKING_CREATED",
  "BOOKING_RESCHEDULED",
  "BOOKING_CANCELLED",
]);

// Update the event a prior BOOKING_CREATED materialized, matched by
// calBookingUid. Reschedule → new times; cancel → status. Safe to run twice:
// only values that differ are written, and each write owes its fact with it.
// `matched` 0 = the event does not exist yet (its proposal is pending) or never
// will here; `refused` = why the status door will never take the move.
//
// LIMITATION (NEEDS-DOGFOOD against a real Cal.com reschedule): Cal may assign a
// NEW uid on reschedule (reschedule = cancel-old + new-booking), in which case
// this won't match the stored event and the delivery ends with a note.
async function updateBookingEvent(
  uid: string,
  workspaceId: string | null,
  patch: Record<string, unknown>
): Promise<{ matched: number; refused: string[] }> {
  const rows = await db.query.entities.findMany({
    where: and(
      eq(entities.type, "event"),
      drizzleSql`${entities.properties}->>'calBookingUid' = ${uid}`,
      workspaceId ? eq(entities.workspaceId, workspaceId) : drizzleSql`TRUE`
    ),
    columns: { id: true, profileId: true, userId: true },
  });
  const refused: string[] = [];
  for (const r of rows) {
    // The event kind's LIFECYCLE key (a cancel) is a status move: it goes
    // through the one door (`moveStatus`, system actor — the booking system
    // decided it), never a raw JSONB patch (columns = truth, `properties`
    // = read projection). Every other key is plain maintenance data.
    let rest = patch;
    const lifecycle = r.profileId
      ? await new ProfileResolutionService(db).getEffectiveLifecycle(
          r.profileId,
          workspaceId
        )
      : null;
    if (lifecycle && lifecycle.propertySlug in patch) {
      const { [lifecycle.propertySlug]: to, ...others } = patch;
      rest = others;
      if (typeof to === "string") {
        const moved = await moveStatus({
          entityId: r.id,
          to,
          actor: { kind: "system", userId: r.userId },
          reason: "Cal.com booking update",
          workspaceId,
        });
        if (moved.status === "conflict") {
          throw new Error("the event's status moved meanwhile");
        }
        if (moved.status === "refused" || moved.status === "denied") {
          refused.push(moved.reason);
        }
      }
    }
    if (Object.keys(rest).length === 0) continue;
    const owed = await db.transaction(async (tx) => {
      const [current] = await tx
        .select({
          type: entities.type,
          workspaceId: entities.workspaceId,
          properties: entities.properties,
        })
        .from(entities)
        .where(eq(entities.id, r.id))
        .for("update");
      const before = (current?.properties ?? {}) as Record<string, unknown>;
      const changed = changedKeysOf(before, rest);
      if (!current || Object.keys(changed).length === 0) return null;
      await tx
        .update(entities)
        .set({
          properties: drizzleSql`COALESCE(${entities.properties}, '{}'::jsonb) || ${JSON.stringify(changed)}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(entities.id, r.id));
      return oweEvent(tx, {
        subjectType: "entity",
        action: "update",
        subjectId: r.id,
        userId: r.userId,
        workspaceId: current.workspaceId,
        source: "system",
        data: {
          ...changedPropertiesData(before, changed),
          profileSlug: current.type,
        },
        delivery: "full",
      });
    });
    if (owed) await dispatchOwed(owed);
  }
  return { matched: rows.length, refused };
}

/** Did a later reschedule of this booking reach us? Then this one is history. */
async function laterReschedule(
  row: StoredInboundDelivery,
  keyPrefix: string
): Promise<boolean> {
  const later = await db.query.inboundDeliveries.findFirst({
    where: and(
      eq(inboundDeliveries.source, "calcom"),
      eq(inboundDeliveries.userId, row.userId),
      drizzleSql`starts_with(${inboundDeliveries.deliveryId}, ${keyPrefix})`,
      drizzleSql`${inboundDeliveries.receivedAt} > (SELECT d.received_at FROM inbound_deliveries d WHERE d.id = ${row.id})`
    ),
    columns: { id: true },
  });
  return later != null;
}

/** Tries before "no event" is an answer: Cal.com may deliver out of order. */
const CAL_NO_EVENT_TRIES = 3;

/**
 * Will this booking's event still come? Its request waits for a decision, or
 * its creation reached us and is not filed yet.
 */
async function bookingStillComes(
  row: StoredInboundDelivery,
  toolId: string,
  uid: string
): Promise<boolean> {
  const request = await db.query.proposals.findFirst({
    where: and(
      inArray(proposals.status, [...UNDECIDED_PROPOSAL_STATUSES]),
      drizzleSql`${proposals.data} ->> 'idempotencyKey' = ${calBookingIdempotencyKey(toolId, uid)}`
    ),
    columns: { id: true },
  });
  if (request) return true;
  const created = await db.query.inboundDeliveries.findFirst({
    where: and(
      eq(inboundDeliveries.source, "calcom"),
      eq(inboundDeliveries.userId, row.userId),
      drizzleSql`starts_with(${inboundDeliveries.deliveryId}, ${calDeliveryPrefix(toolId, uid, "BOOKING_CREATED")})`,
      isNull(inboundDeliveries.dispatchedAt)
    ),
    columns: { id: true },
  });
  return created != null;
}

/** The raw body an earlier try of this delivery already staged, if any. */
async function stagedCalBody(
  row: StoredInboundDelivery,
  uid: string
): Promise<string | undefined> {
  if ((row.attempts ?? 1) <= 1) return undefined;
  const staged = await db.query.documents.findFirst({
    where: and(
      eq(documents.userId, row.userId),
      isNull(documents.deletedAt),
      drizzleSql`${documents.metadata} #>> '{intakeSource,door}' = 'calcom.webhook'`,
      drizzleSql`${documents.metadata} #>> '{intakeSource,externalRef}' = ${uid}`
    ),
    columns: { id: true },
  });
  return staged?.id;
}

/** The act of one stored Cal.com delivery. */
async function actOnCalBooking(
  row: StoredInboundDelivery
): Promise<string | void> {
  const { toolId, body: rawBody } = storedToolBody.parse(row.payload);
  const envelope = JSON.parse(rawBody) as CalEnvelope;
  const trigger = envelope.triggerEvent ?? "";
  const payload = envelope.payload ?? {};
  const uid = payload.uid?.trim() ?? "";
  const ownerUserId = row.userId;
  const workspaceId = row.workspaceId;

  if (trigger === "BOOKING_CREATED") {
    // Capture acts, through the membership of the tool's person.
    const captureAgentId = await getCaptureAgentUserId();
    // The booking's attribution-event is timed at the booking's creation:
    // the payload's own `createdAt` when it has one, else the envelope's
    // (Cal.com stamps it when the booking fires), else now.
    const { entities: graphEntities, relations } = await bookingGraphFor(
      payload,
      {
        userId: ownerUserId,
        workspaceId,
        receivedAt: envelope.createdAt?.trim() || new Date().toISOString(),
      }
    );
    // The RAW door: the verified body is staged as a capture source owned by
    // the tool's HUMAN owner BEFORE anything is filed. A body we could not
    // stage is not filed: the throw leaves the delivery owed.
    const rawStaged = await stageCaptureSources({
      database: db,
      userId: ownerUserId,
      workspaceId,
      sessionId: null,
      door: "calcom.webhook",
      ...(uid ? { externalRef: uid } : {}),
      source: { text: rawBody },
      reuseSourceDocumentId: await stagedCalBody(row, uid),
    });
    if (rawStaged.sourceDocumentIds.length === 0) {
      // Why is in the staging door's own log: its text may quote the body.
      throw new Error("the raw booking could not be staged");
    }
    await submitCaptureGraph({
      sourceDocumentIds: rawStaged.sourceDocumentIds,
      userId: ownerUserId,
      ...(captureAgentId ? { agentUserId: captureAgentId } : {}),
      workspaceId,
      entities: graphEntities,
      relations,
      summary: `Cal.com booking — ${payload.title ?? uid}`,
      // Retain the ORIGINAL webhook body on the proposal: a rejected proposal
      // is never deleted and `mapBookingToGraph` is lossy, while the delivery
      // row is dropped after its retention.
      rawSource: {
        // Bound enforced by `submitCaptureGraph` (RAW_SOURCE_MAX_CHARS) —
        // this literal was one of three different caller-side caps.
        rawText: rawBody,
        mimeType: "application/json",
        label: `Cal.com ${trigger} — ${payload.title ?? uid}`,
        // Namespaced by tool: submitCaptureGraph looks idempotency keys up by
        // (userId, key) and userId here is the SHARED capture-agent, so a bare
        // `<uid>:<trigger>` would be a pod-GLOBAL key across every cal.com
        // tool. It also OVERRIDES the content hash, so a re-delivery with an
        // edited payload returns the prior proposal rather than filing a new
        // one — acceptable for a booking (uid+trigger identifies the event),
        // but only once the key cannot collide across tools. The backfill
        // files under the SAME key, so neither lane can land a booking (or
        // its attribution-event) twice.
        idempotencyKey: calBookingIdempotencyKey(toolId, uid, trigger),
      },
    });
    // The backfill reads it: a booking filed here is not filed again there.
    await markWebhookSeen(toolId, "calcom", `${uid}:${trigger}`);
    return;
  }

  let patch: Record<string, unknown>;
  if (trigger === "BOOKING_RESCHEDULED") {
    if (await laterReschedule(row, calDeliveryPrefix(toolId, uid, trigger))) {
      return "a later reschedule of this booking replaced it";
    }
    const startDate = (payload.startTime ?? payload.start)?.trim();
    const endDate = (payload.endTime ?? payload.end)?.trim();
    patch = {
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
    };
  } else {
    patch = { status: "cancelled" };
  }
  const { matched, refused } = await updateBookingEvent(
    uid,
    workspaceId,
    patch
  );
  if (matched === 0) {
    // Thrown, so it is tried again: the booking may still await its approval.
    if (
      (row.attempts ?? 1) < CAL_NO_EVENT_TRIES ||
      (await bookingStillComes(row, toolId, uid))
    ) {
      throw new Error("no event holds this booking yet");
    }
    return "this booking has no event here, and no request for one waits";
  }
  if (refused.length > 0) return `status not moved: ${refused.join("; ")}`;
}

function calDeliveryPrefix(toolId: string, uid: string, trigger: string) {
  return `${toolId}:${uid}:${trigger}:`;
}

webhooksInboundRouter.post("/calcom/:token", async (c) => {
  const token = c.req.param("token");

  // Resolve the cal_com tool ROW WHOSE TOKEN MATCHES — a pod can have more than
  // one cal_com tool (one per workspace); an unscoped findFirst-by-name would
  // pick an arbitrary row and 404 a legitimate webhook whenever it wasn't the
  // one whose secret matched (see resolveToolByWebhookToken doc comment).
  const calTool = await resolveToolByWebhookToken("cal_com", "calcom", token);
  const metadata = (calTool?.metadata ?? {}) as {
    calcom?: { webhook?: CalcomWebhookConfig };
  };
  const cfg = metadata.calcom?.webhook;
  if (
    !calTool ||
    !cfg?.token ||
    !cfg.secretVaultRef ||
    !tokensMatch(cfg.token, token)
  ) {
    return c.json({ error: "Not found" }, 404);
  }

  // The body is read only now: the token matched (the app's streamed cap
  // bounds the read).
  const rawBody = await c.req.text();

  const signedFor = cfg.ownerUserId ?? calTool.createdBy;

  // Redeem the webhook signing secret from the vault (never logged).
  const secret = await redeemWebhookSecret(cfg.secretVaultRef, signedFor);
  if (!secret) {
    logger.error({ toolId: calTool.id }, "cal.com webhook: secret unresolved");
    return c.json({ error: "Webhook not configured" }, 500);
  }

  // Verify signature — Cal sends hex HMAC-SHA256 of the raw body, NO prefix.
  const signature = c.req.header("x-cal-signature-256") ?? "";
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    logger.warn({ toolId: calTool.id }, "cal.com webhook: invalid signature");
    return c.json({ error: "Invalid signature" }, 401);
  }

  let envelope: CalEnvelope | null;
  try {
    envelope = JSON.parse(rawBody);
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const trigger = envelope?.triggerEvent ?? "";
  const payload = envelope?.payload ?? {};
  const uid = payload.uid?.trim();
  if (!uid || !trigger) {
    // Ping/handshake or a payload we can't key — ack so Cal doesn't retry.
    return c.json({ received: true, ignored: true }, 200);
  }

  if (!CAL_TRIGGERS.has(trigger)) {
    return c.json({ received: true, ignored: true }, 200);
  }

  // The backfill (or an earlier delivery) already filed this booking.
  if (trigger === "BOOKING_CREATED" && cfg.seen?.[`${uid}:${trigger}`]) {
    return c.json({ received: true, deduped: true }, 200);
  }

  // Cal.com sends no delivery id: the same body is the same delivery, and a
  // second reschedule of one booking (another body) is another.
  const { userId, workspaceId } = await webhookActsFor(calTool, cfg);
  return storeThenAct(c, {
    source: "calcom",
    userId,
    workspaceId,
    deliveryId: `${calDeliveryPrefix(calTool.id, uid, trigger)}${sha256(rawBody)}`,
    event: trigger,
    payload: { toolId: calTool.id, body: rawBody },
  });
});

// ── Fireflies inbound webhook — meeting transcripts → channel/message ─────────
//
// Fireflies fires ONE event, `Transcription complete`, with a MINIMAL payload
// { meetingId, eventType, clientReferenceId } — no transcript body. We verify,
// dedup on meetingId, STORE the delivery, then enqueue FROM the row a
// `fireflies-ingest` pg-boss job that follows up with a GraphQL fetch (fireflies_get_transcript) and lands
// the transcript as a channel MESSAGE via recordInboundMessage. Returning fast is
// deliberate — the fetch is off the request path (timeout/retry safety), and the
// backfill poller recovers anything the webhook drops.
//
// Config lives on the `fireflies` tool: metadata.fireflies.webhook =
//   { token, secretVaultRef?, workspaceId?, ownerUserId?, seen: { "<meetingId>": iso } }
// The `:token` path segment selects + authorizes the config (unknown → 404, no
// leak) — the same primary-auth contract as the cal.com route. When `secretVaultRef`
// is set we ADDITIONALLY verify the Fireflies `x-hub-signature` header (SHA-256 HMAC
// of the raw body, `sha256=<hex>`, vault-resolved secret) FAIL-CLOSED. When it is
// absent the unguessable `:token` is the shared secret (documented fallback — some
// Fireflies webhooks are configured without a signing secret).
// Docs: https://docs.fireflies.ai/graphql-api/webhooks (V2 sends X-Hub-Signature
// = `sha256=<hex>`).
//
// The seen-map is written by the INGEST RUNNER only, AFTER the message lands (not
// here) — so a fetch/ingest failure leaves the meeting unseen for the backfill
// poller to retry. This route only READS `seen` to skip re-enqueueing.
interface FirefliesEnvelope {
  meetingId?: string;
  eventType?: string;
  clientReferenceId?: string;
}

interface FirefliesWebhookConfig {
  token?: string;
  secretVaultRef?: string;
  workspaceId?: string | null;
  ownerUserId?: string;
  seen?: Record<string, string>;
}

webhooksInboundRouter.post("/fireflies/:token", async (c) => {
  const token = c.req.param("token");

  const contentLength = c.req.header("content-length");
  if (
    contentLength &&
    Number.parseInt(contentLength, 10) > MAX_INBOUND_WEBHOOK_BODY
  ) {
    return c.json({ error: "Payload too large" }, 413);
  }

  // Resolve the fireflies tool ROW WHOSE TOKEN MATCHES — see resolveToolByWebhookToken
  // doc comment (unscoped findFirst-by-name 404s a legitimate webhook when the
  // pod has more than one fireflies tool and the wrong row is picked).
  const ffTool = await resolveToolByWebhookToken(
    "fireflies",
    "fireflies",
    token
  );
  const metadata = (ffTool?.metadata ?? {}) as {
    fireflies?: { webhook?: FirefliesWebhookConfig };
  };
  const cfg = metadata.fireflies?.webhook;
  if (!ffTool || !cfg?.token || !tokensMatch(cfg.token, token)) {
    return c.json({ error: "Not found" }, 404);
  }

  // The body is read only now: the token matched.
  const rawBody = await c.req.text();
  if (rawBody.length > MAX_INBOUND_WEBHOOK_BODY) {
    return c.json({ error: "Payload too large" }, 413);
  }

  // Signature (defense-in-depth): only when a signing secret is provisioned. Verify
  // the SHA-256 HMAC in `x-hub-signature` (`sha256=<hex>`) against the vault secret.
  if (cfg.secretVaultRef) {
    const secret = await redeemWebhookSecret(
      cfg.secretVaultRef,
      cfg.ownerUserId ?? ffTool.createdBy
    );
    if (!secret) {
      logger.error(
        { toolId: ffTool.id },
        "fireflies webhook: secret unresolved"
      );
      return c.json({ error: "Webhook not configured" }, 500);
    }
    const signature = c.req.header("x-hub-signature") ?? "";
    const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      logger.warn(
        { toolId: ffTool.id },
        "fireflies webhook: invalid signature"
      );
      return c.json({ error: "Invalid signature" }, 401);
    }
  }

  let envelope: FirefliesEnvelope | null;
  try {
    envelope = JSON.parse(rawBody);
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const meetingId = envelope?.meetingId?.trim();
  const eventType = envelope?.eventType ?? "";
  if (!meetingId) {
    // Ping/handshake or a payload we can't key — ack so Fireflies doesn't retry.
    return c.json({ received: true, ignored: true }, 200);
  }
  // Fireflies fires exactly one event; match it leniently ("Transcription
  // complete"/"completed"). Anything else → ack no-op.
  if (!/transcription complet/i.test(eventType)) {
    return c.json({ received: true, ignored: true }, 200);
  }

  // Dedup: already ingested (seen-map keyed on meetingId) → ack no-op.
  if (cfg.seen && cfg.seen[meetingId]) {
    return c.json({ received: true, deduped: true }, 200);
  }

  const { userId, workspaceId } = await webhookActsFor(ffTool, cfg);
  return storeThenAct(c, {
    source: "fireflies",
    userId,
    workspaceId,
    // One transcript per meeting, however often it is announced.
    deliveryId: `${ffTool.id}:${meetingId}`,
    event: eventType,
    payload: { toolId: ffTool.id, body: rawBody },
  });
});

/**
 * The act of one stored Fireflies delivery: queue the fetch-then-land job. A
 * queue that is down leaves the row owed; a second job for one meeting lands
 * nothing twice (the ingest is keyed on the meeting).
 */
async function actOnFirefliesTranscript(
  row: StoredInboundDelivery
): Promise<void> {
  const { toolId, body } = storedToolBody.parse(row.payload);
  const envelope = JSON.parse(body) as FirefliesEnvelope;
  const jobData: FirefliesIngestJobData = {
    meetingId: envelope.meetingId?.trim() ?? "",
    clientReferenceId: envelope.clientReferenceId ?? null,
    toolId,
    workspaceId: row.workspaceId,
    ownerUserId: row.userId,
  };
  await getBoss().send(FIREFLIES_INGEST_QUEUE, jobData, {
    retryLimit: 5,
    retryDelay: 30,
    retryBackoff: true,
    expireInSeconds: 300,
  });
}

// ── Mailgun inbound webhook — client email → channel/message ────────────────
//
// Mailgun's inbound route POSTs a `multipart/form-data` "Parsed" payload
// (https://documentation.mailgun.com/docs/mailgun/user-manual/receiving-forwarding-and-storing-messages/#parsed-messages-parameters)
// for every message delivered to our catch-all inbound address — this ALSO
// covers Proton Mail: a Proton user sets an auto-forward rule from their inbox
// to that address, so a client's Proton email lands here as an ordinary
// forwarded message (see the forwarding nuance in map-inbound-to-message.ts).
//
// Signature verification (Mailgun's webhook-signing scheme, same for tracking
// AND inbound-route webhooks):
//   expected = hex(HMAC-SHA256(key = signingKey, msg = timestamp + token))
// compared against the payload's own `signature` field. NOTE the payload's
// `token` FIELD (Mailgun's per-request nonce) is distinct from the `:token`
// URL segment below (our tenant/tool selector) — same naming collision as
// documented on the cal.com/fireflies routes for their own schemes.
// Docs: https://documentation.mailgun.com/docs/mailgun/user-manual/tracking-messages/#webhooks
// and https://documentation.mailgun.com/docs/mailgun/user-manual/receiving-forwarding-and-storing-messages/#webhook
//
// Config lives on the `mailgun` tool: metadata.mailgun.webhook =
//   { token, secretVaultRef, workspaceId?, ownerUserId?, seen: { "<Message-Id>": iso } }
// The `:token` path segment selects + authorizes the config (unknown → 404, no
// leak) — the same primary-auth contract as the cal.com/fireflies routes.
//
// One channel per CLIENT (not per email thread): externalId is the resolved
// client entity id when the sender's email strong-matches an existing entity,
// else the sender email itself (creates an unlinked channel for the review
// queue — same posture as the Fireflies unlinked-transcript fallback).
interface MailgunWebhookConfig {
  token?: string;
  secretVaultRef?: string;
  workspaceId?: string | null;
  ownerUserId?: string;
  seen?: Record<string, string>;
}

// The size bound. A declared oversize is refused in the handler, before any
// lookup. A CHUNKED body (no Content-Length) is cut at the same bound by the
// app's streamed cap (`requestSizeLimit`, apps/api security.ts: 40 MB for
// this route), which counts bytes only as the handler reads them. No route
// `bodyLimit` here: Hono's buffers a chunked body before the handler runs,
// so anyone could make the pod read 40 MB before the token was looked up
// (security review 24 Dec; the same shape as finding E). The handler parses
// the form only after the token matched.
webhooksInboundRouter.post("/mailgun/:token", async (c) => {
  const token = c.req.param("token");

  const contentLength = c.req.header("content-length");
  if (
    contentLength &&
    Number.parseInt(contentLength, 10) > MAX_MAILGUN_INBOUND_BODY
  ) {
    return c.json({ error: "Payload too large" }, 413);
  }

  // Resolve the mailgun tool ROW WHOSE TOKEN MATCHES — see resolveToolByWebhookToken
  // doc comment (unscoped findFirst-by-name 404s a legitimate webhook when the
  // pod has more than one mailgun tool and the wrong row is picked).
  const mgTool = await resolveToolByWebhookToken("mailgun", "mailgun", token);
  const metadata = (mgTool?.metadata ?? {}) as {
    mailgun?: { webhook?: MailgunWebhookConfig };
  };
  const cfg = metadata.mailgun?.webhook;
  if (
    !mgTool ||
    !cfg?.token ||
    !cfg.secretVaultRef ||
    !tokensMatch(cfg.token, token)
  ) {
    return c.json({ error: "Not found" }, 404);
  }

  const signedFor = cfg.ownerUserId ?? mgTool.createdBy;

  // Redeem the webhook signing key from the vault (never logged).
  const secret = await redeemWebhookSecret(cfg.secretVaultRef, signedFor);
  if (!secret) {
    logger.error({ toolId: mgTool.id }, "mailgun webhook: secret unresolved");
    return c.json({ error: "Webhook not configured" }, 500);
  }

  // Mailgun sends multipart/form-data, not JSON — parse it, cap size defensively
  // via content-length above (form parsing buffers the whole body regardless).
  let form: Record<string, string | File>;
  try {
    form = await c.req.parseBody();
  } catch {
    return c.json({ error: "Invalid payload" }, 400);
  }
  const field = (name: string): string =>
    typeof form[name] === "string" ? (form[name] as string) : "";

  const mgTimestamp = field("timestamp");
  const mgToken = field("token");
  const mgSignature = field("signature");
  if (!mgTimestamp || !mgToken || !mgSignature) {
    // Not a real Mailgun signed request — reject fail-closed rather than guess.
    logger.warn(
      { toolId: mgTool.id },
      "mailgun webhook: missing signature fields"
    );
    return c.json({ error: "Unauthorized" }, 401);
  }
  // Replay guard: reject a stale (timestamp,token,signature) triple. Mailgun's
  // `timestamp` field is Unix SECONDS; bound a captured POST to a ~15-min window.
  // (The seen-map dedup covers same-Message-Id replays; this closes the window
  // before an id is ever recorded, per Mailgun's own anti-replay guidance.)
  const tsSeconds = Number.parseInt(mgTimestamp, 10);
  if (
    !Number.isFinite(tsSeconds) ||
    Math.abs(Date.now() / 1000 - tsSeconds) > 900
  ) {
    logger.warn(
      { toolId: mgTool.id },
      "mailgun webhook: stale/invalid timestamp"
    );
    return c.json({ error: "Stale timestamp" }, 401);
  }
  const expected = createHmac("sha256", secret)
    .update(`${mgTimestamp}${mgToken}`)
    .digest("hex");
  const sigBuf = Buffer.from(mgSignature);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    logger.warn({ toolId: mgTool.id }, "mailgun webhook: invalid signature");
    return c.json({ error: "Invalid signature" }, 401);
  }

  // Fall back to a deterministic seed when Mailgun omits Message-Id (rare,
  // malformed origin message) so we always have something stable to dedup on.
  const fallbackMessageId = `${mgTimestamp}:${mgToken}`;
  const mapped = mapMailgunInboundToMessage(
    {
      sender: field("sender"),
      recipient: field("recipient"),
      subject: field("subject"),
      "body-plain": field("body-plain"),
      "stripped-text": field("stripped-text"),
      "Message-Id": field("Message-Id"),
      From: field("From"),
      "Reply-To": field("Reply-To"),
    },
    fallbackMessageId
  );

  const attachments = collectMailgunAttachments(form);

  // Dedup: already ingested (seen-map keyed on Message-Id) → ack no-op.
  if (cfg.seen && cfg.seen[mapped.messageId]) {
    return c.json({ received: true, deduped: true }, 200);
  }

  if (!mapped.senderEmail) {
    // No usable sender address at all — nothing to resolve or land against.
    // Ack so Mailgun doesn't retry a message we can never process.
    logger.warn(
      { toolId: mgTool.id, messageId: mapped.messageId },
      "mailgun webhook: no parseable sender address — ignored"
    );
    return c.json({ received: true, ignored: true }, 200);
  }

  const { userId, workspaceId } = await webhookActsFor(mgTool, cfg);

  // The files first: a row may only name files that are kept. With the storage
  // down or absent the email's text still counts: it is stored, and each file
  // is said to have failed on its message.
  let files: StagedMailgunFile[] = [];
  let notKept: MailgunFilePart[] = [];
  try {
    files = await stageMailgunAttachments(attachments.files);
  } catch (err) {
    notKept = attachments.files;
    logger.error(
      { err, toolId: mgTool.id, files: notKept.length },
      "mailgun webhook: the email's files could not be kept — stored without them"
    );
  }
  // Postgres keeps no NUL in jsonb or text.
  const clean = (text: string) => text.replaceAll("\u0000", "");
  return storeThenAct(
    c,
    {
      source: "mailgun",
      userId,
      workspaceId,
      // Hashed: the Message-Id is the writer's own text, of any length.
      deliveryId: `${mgTool.id}:${sha256(mapped.messageId)}`,
      event: "email.received",
      payload: {
        toolId: mgTool.id,
        messageId: clean(mapped.messageId),
        senderEmail: clean(mapped.senderEmail),
        text: clean(mapped.text),
        files: files.map((f) => ({
          key: f.key,
          name: clean(f.name),
          type: clean(f.type),
        })),
        notKept: notKept.map((f) => ({
          name: clean(f.name),
          type: clean(f.type),
        })),
        overCap: attachments.overCap,
      } satisfies StoredMailgunEmail,
    },
    () => discardStagedMailgunAttachments(files)
  );
});

const storedMailgunEmail = z.object({
  toolId: z.string(),
  messageId: z.string(),
  senderEmail: z.string(),
  text: z.string(),
  files: z.array(stagedMailgunFile),
  /** Files the storage could not take: said on the message as failed. */
  notKept: z.array(stagedMailgunFile.omit({ key: true })).optional(),
  /** Files past the cap: refused, counted on the message. */
  overCap: z.number(),
});
type StoredMailgunEmail = z.infer<typeof storedMailgunEmail>;

/** The act of one stored email: the message, then its files, then the mark. */
async function actOnMailgunEmail(row: StoredInboundDelivery): Promise<void> {
  const email = storedMailgunEmail.parse(row.payload);

  // The sender's conversation: an existing one goes on by its own key; a new
  // one is keyed by the client the email matches, else the email itself
  // (unlinked channel, same posture as the Fireflies unlinked-transcript path).
  const conversation = await senderConversation({
    provider: "mailgun",
    userId: row.userId,
    email: email.senderEmail,
  });
  const externalId = conversation.externalId;
  const resolvedClientEntityId = conversation.contextEntityId;

  const result = await recordInboundMessage({
    provider: "mailgun",
    externalId,
    userId: row.userId,
    workspaceId: row.workspaceId,
    // `recordInboundMessage` has no separate subject field — the mapper folds
    // "Subject: <subject>" into the stored text (mirrors fireflies' header).
    text: email.text,
    participant: email.senderEmail,
    title: email.senderEmail,
    idempotencySeed: email.messageId,
    messageId: email.messageId,
    // A strong match is the person: the channel binds to them (not only
    // keyed by their id), so it follows them like any channel with a person.
    ...(resolvedClientEntityId
      ? { contextEntityId: resolvedClientEntityId }
      : {}),
    // Origin: the Mailgun connector TOOL row is a real registry id.
    origin: {
      producerType: "tool",
      producerId: email.toolId,
      producerName: "Mailgun inbound",
    },
  });

  // The email's own files (no fetch): held through the one door, bound to the
  // message, whose metadata then says each file's fate. That fate is also what
  // tells a retry that the files are done.
  const notKept = email.notKept ?? [];
  if (email.files.length + notKept.length + email.overCap > 0) {
    const message = await db.query.messages.findFirst({
      // The owner's own message only: the hash comes from the writer's text.
      where: and(
        eq(messages.hash, result.inboundHash),
        eq(messages.userId, row.userId)
      ),
      columns: { id: true, channelId: true, metadata: true },
    });
    const metadata = message?.metadata as
      Record<string, unknown> | null | undefined;
    if (message && !metadata?.attachments) {
      await holdMailgunAttachments({
        channelId: message.channelId,
        messageId: message.id,
        userId: row.userId,
        workspaceId: row.workspaceId,
        collected: {
          files: await readStagedMailgunAttachments(email.files),
          overCap: email.overCap,
        },
        notKept,
      });
    }
    await discardStagedMailgunAttachments(email.files);
  }
  // Last: a mark set earlier would hide an email whose files are still owed.
  await markWebhookSeen(email.toolId, "mailgun", email.messageId);
}

// ── Postiz inbound webhook — a published post → the Synap post is Published ──
//
// Postiz (upstream, not a fork) POSTs a JSON array of the published post after
// every SUCCESSFUL publish, with NO signature header (payload and source lines:
// services/postiz/record-postiz-published.ts). The `:token` path segment is
// therefore the sole shared secret — the fireflies-without-secretVaultRef
// posture. Postiz's SSRF guard refuses private targets, so the URL configured
// in Postiz (Settings → Webhooks) is the pod's PUBLIC
// `https://<pod>/api/webhooks/postiz/<token>`.
//
// Config lives on the `postiz` tool: metadata.postiz.webhook =
//   { token, workspaceId?, ownerUserId? }
// No `seen` map: a re-delivery is stored once, and the post's own state is the
// dedup of a retry (it writes nothing and the status move answers `unchanged`).
interface PostizWebhookConfig {
  token?: string;
  workspaceId?: string | null;
  ownerUserId?: string;
}

webhooksInboundRouter.post("/postiz/:token", async (c) => {
  const token = c.req.param("token");

  const contentLength = c.req.header("content-length");
  if (
    contentLength &&
    Number.parseInt(contentLength, 10) > MAX_INBOUND_WEBHOOK_BODY
  ) {
    return c.json({ error: "Payload too large" }, 413);
  }

  const pzTool = await resolveToolByWebhookToken("postiz", "postiz", token);
  const cfg = (
    (pzTool?.metadata ?? {}) as { postiz?: { webhook?: PostizWebhookConfig } }
  ).postiz?.webhook;
  if (!pzTool || !cfg?.token || !tokensMatch(cfg.token, token)) {
    return c.json({ error: "Not found" }, 404);
  }

  const rawBody = await c.req.text();
  if (rawBody.length > MAX_INBOUND_WEBHOOK_BODY) {
    return c.json({ error: "Payload too large" }, 413);
  }
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const parsed = postizWebhookPayload.safeParse(json);
  if (!parsed.success) {
    return c.json({ error: "Unexpected payload" }, 400);
  }

  const { userId, workspaceId } = await webhookActsFor(pzTool, cfg);
  return storeThenAct(c, {
    source: "postiz",
    userId,
    workspaceId,
    // Postiz sends no delivery id: the same body is the same delivery.
    deliveryId: `${pzTool.id}:${sha256(rawBody)}`,
    event: "post.published",
    payload: { toolId: pzTool.id, body: rawBody },
  });
});

/** The act of one stored Postiz delivery; a returned note = what was left out. */
async function actOnPostizPublished(
  row: StoredInboundDelivery
): Promise<string | void> {
  const { body } = storedToolBody.parse(row.payload);
  const { unmatched, refused } = await recordPostizPublished({
    payload: postizWebhookPayload.parse(JSON.parse(body)),
    ownerUserId: row.userId,
    workspaceId: row.workspaceId,
  });
  const notes = [
    ...(unmatched > 0
      ? [`${unmatched} published post(s) match no post in the pod`]
      : []),
    ...refused.map((reason) => `status not moved: ${reason}`),
  ];
  if (notes.length > 0) return notes.join("; ");
}

// ── Unipile inbound webhook — messages, receipts, accounts ───────────────────
//
// Unipile v2 signs every delivery (`unipile-signature`, HMAC of the raw body
// under the endpoint's secret). It retries a non-2xx twice (2 s, then 12 s)
// and then never again, so our own retries carry what it no longer sends.

function unknownAccount(externalId: string): string {
  return `no connected account ${externalId}: stored only`;
}

const CONNECTED_SINCE = "the account was connected again since: stored only";

/**
 * Was the account connected again after this delivery (a disconnection, or a
 * reconnection asked for) was received? Then it is history. Unipile has the
 * last word: any write to our row moves its `updated_at`, an import's lease
 * too. A failed read throws, so the row stays owed.
 */
async function connectedSince(
  row: StoredInboundDelivery,
  account: { accountExternalId: string; provider: string },
  connector: MessagingConnector
): Promise<boolean> {
  const changed = await db.query.messagingAccounts.findFirst({
    where: and(
      eq(messagingAccounts.externalId, account.accountExternalId),
      eq(messagingAccounts.provider, account.provider),
      eq(messagingAccounts.status, "connected"),
      drizzleSql`${messagingAccounts.updatedAt} > (SELECT d.received_at FROM inbound_deliveries d WHERE d.id = ${row.id})`
    ),
    columns: { userId: true },
  });
  if (!changed) return false;
  const live = await connector.getAccounts(changed.userId);
  return live.some(
    (a) =>
      a.externalId === account.accountExternalId && a.status === "connected"
  );
}

const storedMessagingBody = z.object({ body: z.string() });

/** The act of one stored Unipile delivery; a returned note = stored only, why. */
async function actOnMessagingDelivery(
  row: StoredInboundDelivery
): Promise<string | void> {
  const { body } = storedMessagingBody.parse(row.payload);
  const connector = await getMessagingConnector();
  if (!connector) throw new Error("the messaging connector is not configured");
  const [received] = await db
    .select({ at: inboundDeliveries.receivedAt })
    .from(inboundDeliveries)
    .where(eq(inboundDeliveries.id, row.id))
    .limit(1);
  const event = await connector.parseWebhook(body, {
    receivedAt: received?.at ?? undefined,
  });
  if (!event) {
    return row.event
      ? `${row.event}: not an event the pod uses, or its content is unreadable`
      : "unreadable payload: stored only";
  }

  if (event.type === "message.created") {
    const account = await db.query.messagingAccounts.findFirst({
      where: and(
        eq(messagingAccounts.externalId, event.accountExternalId),
        eq(messagingAccounts.provider, event.provider)
      ),
    });
    if (!account) return unknownAccount(event.accountExternalId);

    // The channel's workspace at birth: the account's own pin, else the
    // owner's first workspace (legacy unpinned rows).
    const workspaceId = await accountHomeWorkspace(account);
    if (!workspaceId) {
      return "the account's owner has no space for its messages: stored only";
    }

    const m = event.message;
    const outbound = m.direction === "outbound";

    // WHO the conversation is with. Inbound: the sender. Outbound (the
    // owner wrote from their own app, or the provider's echo of a pod
    // send): the sender is the owner, so the person is the chat's 1:1
    // counterpart — asked from the provider only for a chat the pod has no
    // channel for yet. Never our own name or id.
    let participantExternalId = outbound ? undefined : m.senderProviderId;
    let participantName = outbound ? undefined : m.senderName;
    let publicIdentifier = outbound ? undefined : m.senderPublicIdentifier;
    const known = await db.query.channels.findFirst({
      where: and(
        eq(channels.userId, account.userId),
        eq(channels.channelType, ChannelType.EXTERNAL),
        eq(channels.externalSource, event.provider),
        eq(channels.externalId, event.threadId)
      ),
      columns: { id: true, contextObjectId: true, metadata: true },
    });
    // A GROUP chat is never one person's channel: no sender binds it.
    let groupChat =
      (known?.metadata as Record<string, unknown> | null | undefined)
        ?.groupChat === true;
    if (!known && connector.getChat) {
      try {
        const chat = await connector.getChat(
          account.externalId,
          event.threadId
        );
        if (chat && !chat.counterpart) {
          groupChat = true;
        } else if (outbound) {
          participantExternalId = chat?.counterpart?.providerId;
          participantName = chat?.counterpart?.name;
          publicIdentifier = chat?.counterpart?.publicIdentifier ?? undefined;
        }
      } catch (err) {
        // The message is still recorded; the channel stays unbound until
        // a message names the person.
        logger.warn(
          { err, threadId: event.threadId },
          "Messaging webhook: chat counterpart unreadable"
        );
      }
    }

    // The person, when the pod knows them: their provider id, their
    // handle, or one profile lookup within the daily budget (cached on the
    // channel, never repeated). An unknown sender stays unbound.
    let contextEntityId: string | null = null;
    let participantLookup: ParticipantLookupRecord | undefined;
    if (groupChat) {
      participantExternalId = undefined;
      participantName = undefined;
    }
    if (participantExternalId && !known?.contextObjectId) {
      const who = await resolveParticipant({
        provider: event.provider,
        userId: account.userId,
        account: { id: account.id, externalId: account.externalId },
        providerId: participantExternalId,
        publicIdentifier,
        chatId: event.threadId,
        connector,
      });
      contextEntityId = who.entityId;
      participantLookup = who.lookup;
    }

    // Resolve-or-create the EXTERNAL channel + dedup-record the message +
    // fire `external_message.received` (or `.sent` for an outbound one).
    // The seed is the provider message id, as the history import hashes
    // it, so a message both paths see lands once; the echo of a message the
    // pod sent collapses onto its row by external message id.
    await recordInboundMessage({
      provider: event.provider,
      externalId: event.threadId,
      userId: account.userId,
      workspaceId,
      text: m.body,
      participant: participantName,
      participantExternalId,
      accountExternalId: account.externalId,
      title:
        participantName ??
        `${event.provider} ${groupChat ? "group" : "conversation"}`,
      idempotencySeed: m.externalMessageId
        ? `${event.threadId}:${m.externalMessageId}`
        : `${event.threadId}:${m.sentAt}:${m.body}`,
      messageId: m.externalMessageId || undefined,
      sentAt: m.sentAt,
      direction: outbound ? "outbound" : "inbound",
      ...(contextEntityId ? { contextEntityId } : {}),
      ...(participantLookup ? { participantLookup } : {}),
      ...(groupChat ? { groupChat: true } : {}),
      // Origin: the Unipile messaging bridge has no tools/sources registry
      // row, so the producer is the provider slug under the `source` kind
      // (channel-origin convention).
      origin: {
        producerType: "source",
        producerId: event.provider,
        producerName: `${event.provider} (Unipile)`,
      },
    });
  } else if (event.type === "message.status") {
    // A receipt: the other side got or read a message we sent. Moves its
    // delivery status forward only (sent → delivered → read).
    const account = await db.query.messagingAccounts.findFirst({
      where: and(
        eq(messagingAccounts.externalId, event.accountExternalId),
        eq(messagingAccounts.provider, event.provider)
      ),
      columns: { userId: true },
    });
    if (!account) return unknownAccount(event.accountExternalId);
    await advanceDeliveryStatus({
      provider: event.provider,
      userId: account.userId,
      threadId: event.threadId,
      externalMessageId: event.externalMessageId,
      status: event.status,
    });
  } else if (event.type === "account.created") {
    // `account.add` / `account.reconnect` (state = the user who started the
    // hosted auth): auto-sync the newly connected account into our DB
    // A failed read throws (the row stays owed): it is not "no such account".
    const liveAccounts = await connector.getAccounts(event.userId);
    const account = liveAccounts.find(
      (a) => a.externalId === event.accountExternalId
    );
    if (!account) return "Unipile does not list this account for its user";
    // An account belongs to the person who connected it: another person
    // already holding it is not given a second owner.
    const heldElsewhere = await db.query.messagingAccounts.findFirst({
      where: and(
        eq(messagingAccounts.externalId, event.accountExternalId),
        eq(messagingAccounts.provider, account.provider),
        ne(messagingAccounts.userId, event.userId)
      ),
      columns: { id: true },
    });
    if (heldElsewhere) {
      return "the account is already held by someone else: not claimed";
    }
    await MessagingAccountService.upsert({
      userId: event.userId,
      provider: account.provider,
      externalId: account.externalId,
      displayName: account.displayName,
      status: account.status,
    });
    logger.info(
      {
        userId: event.userId,
        externalId: event.accountExternalId,
        provider: account.provider,
      },
      "Account auto-synced after hosted auth connection"
    );
    // A new account: make sure its events reach the pod, and bring in its
    // history with the people already here (silently). Both are safe to
    // queue twice, so a queue that is down is retried from the row.
    const boss = getBoss();
    await boss.send(MESSAGING_WEBHOOK_ENSURE_QUEUE, {});
    await boss.send(MESSAGING_HISTORY_IMPORT_QUEUE, {
      accountExternalId: account.externalId,
      userId: event.userId,
    } satisfies MessagingHistoryImportJobData);
  } else if (event.type === "relation.created") {
    // `relation.new`: a connection request was accepted. The person (found
    // by their LinkedIn member id or handle, never created) is connected.
    await recordAcceptedRelation({
      accountExternalId: event.accountExternalId,
      provider: event.provider,
      providerId: event.providerId,
      publicIdentifier: event.publicIdentifier,
      connector,
    });
  } else if (event.type === "account.reconnection_required") {
    if (await connectedSince(row, event, connector)) return CONNECTED_SINCE;
    await MessagingAccountService.updateStatus(
      event.accountExternalId,
      event.provider,
      "reconnection_required",
      event.accountExternalId
    );
    logger.info(
      { externalId: event.accountExternalId },
      "Account reconnection required"
    );
  } else if (event.type === "account.disconnected") {
    if (await connectedSince(row, event, connector)) return CONNECTED_SINCE;
    await MessagingAccountService.updateStatus(
      event.accountExternalId,
      event.provider,
      "disconnected",
      event.accountExternalId
    );
    logger.info(
      { externalId: event.accountExternalId },
      "Account disconnected"
    );
  }
}

/** The sender's own name for the event, or null when the body is unreadable. */
function messagingEventType(rawBody: string): string | null {
  try {
    const type = (JSON.parse(rawBody) as { type?: unknown } | null)?.type;
    return typeof type === "string" ? type : null;
  } catch {
    return null;
  }
}

/**
 * Whose delivery it is: the connected account's person, the person who just
 * connected it, else the pod's owner (an account the pod does not know).
 */
async function messagingDeliveryOwner(
  event: WebhookEvent | null
): Promise<{ userId: string | null; workspaceId: string | null }> {
  if (event) {
    const account = await db.query.messagingAccounts.findFirst({
      where: and(
        eq(messagingAccounts.externalId, event.accountExternalId),
        eq(messagingAccounts.provider, event.provider)
      ),
      columns: { userId: true, workspaceId: true },
    });
    if (account) return account;
    if (event.type === "account.created") {
      return { userId: event.userId, workspaceId: null };
    }
  }
  return { userId: await resolvePodOwnerUserId(), workspaceId: null };
}

webhooksInboundRouter.post("/messaging", async (c) => {
  const rawBody = await c.req.text();
  const headers: Record<string, string> = {};
  c.req.raw.headers.forEach((v, k) => {
    headers[k] = v;
  });

  const connector = await getMessagingConnector();
  if (!connector) {
    return c.json({ error: "Messaging connector not configured" }, 503);
  }

  let verified: boolean;
  try {
    verified = await connector.verifyWebhook(headers, rawBody);
  } catch (err) {
    // The signing secrets could not be read from Unipile: a 503 makes it
    // retry instead of the event being dropped.
    logger.warn({ err }, "Messaging webhook could not be verified");
    return c.json({ error: "Webhook could not be verified" }, 503);
  }
  if (!verified) return c.json({ error: "Invalid signature" }, 401);

  let owner: Awaited<ReturnType<typeof messagingDeliveryOwner>>;
  try {
    owner = await messagingDeliveryOwner(await connector.parseWebhook(rawBody));
  } catch (err) {
    logger.error(
      { error: inboundFailureText(err) },
      "Messaging webhook: its owner could not be read"
    );
    return c.json({ error: "Delivery not stored" }, 500);
  }
  if (!owner.userId) {
    return c.json({ error: "This pod has no owner yet" }, 503);
  }
  return storeThenAct(c, {
    source: "unipile",
    userId: owner.userId,
    workspaceId: owner.workspaceId,
    // The same body is the same delivery.
    deliveryId: sha256(rawBody),
    event: messagingEventType(rawBody),
    // Postgres keeps no NUL in jsonb; an unreadable body may hold one.
    payload: { body: rawBody.replaceAll("\u0000", "") },
  });
});

/**
 * Registered at boot in every process role, so the sweeper's process holds the
 * acts of the provider deliveries this router stores.
 */
export function registerInboundWebhookHandlers(): void {
  registerInboundSourceHandler(
    "calcom",
    forItsPerson("calcom", actOnCalBooking)
  );
  registerInboundSourceHandler("unipile", actOnMessagingDelivery);
  registerInboundSourceHandler(
    "fireflies",
    forItsPerson("fireflies", actOnFirefliesTranscript)
  );
  registerInboundSourceHandler(
    "postiz",
    forItsPerson("postiz", actOnPostizPublished)
  );
  registerInboundSourceHandler(
    "mailgun",
    forItsPerson("mailgun", actOnMailgunEmail)
  );
}
