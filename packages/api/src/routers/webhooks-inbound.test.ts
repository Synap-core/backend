/**
 * Inbound webhook ingress auth — the EXTERNAL, per-subscription-authenticated
 * door that turns an inbound HTTP call into an `external_webhook.received`
 * automation event (consumed by the trigger matcher's webhook branch).
 *
 * Security properties a break in which is silent and severe:
 *   (a) a valid subscription + valid HMAC-SHA256 signature (per-subscription
 *       secret, `x-synap-signature: sha256=<hex>`) → the delivery is STORED
 *       (`recordInboundDelivery`) BEFORE the 200, then dispatched from the
 *       stored row (`dispatchInboundDelivery`: the event it builds is pinned in
 *       @synap/events `__tests__/inbound-delivery.test.ts`); a store that fails
 *       answers 500 and dispatches nothing; a redelivered id answers 200 and
 *       fires nothing again (finding 66e1e526).
 *   (b) an UNKNOWN subscription and a KNOWN subscription with a BAD signature
 *       return the SAME 401 body — a caller cannot enumerate which subscription
 *       ids exist, and neither fires an automation event.
 *   (c) an oversized body is rejected 413 before any work (memory-DoS guard).
 *   (d) only an INBOUND source receives (an outbound row's secret is known to
 *       the endpoint the pod delivers to), and only while its creating key is
 *       live (pre-launch audit 2026-10-28, webhooks F3). The db mock below
 *       honours the `where` conditions, so the direction filter is exercised,
 *       not assumed.
 *
 * The secret NEVER travels in the URL (the `:subscriptionId` path segment is an
 * identifier, not the secret; the secret is the HMAC key carried in a header).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHmac } from "crypto";
import { Hono } from "hono";

const SUB_ID = "11111111-1111-4111-8111-111111111111";
const SECRET = "top-secret-key";
const OWNER_ID = "owner-1";
const WS_ID = "ws-1";

let subscriptionRow: {
  id: string;
  userId: string;
  workspaceId: string | null;
  secret: string;
  active: boolean;
  direction: "inbound" | "outbound";
  apiKeyId?: string | null;
} | null = null;
// The api keys the key-liveness rule reports live.
let liveKeys = new Set<string>();
// The messaging connector `/messaging` resolves (null = not configured).
let messagingConnector: unknown = null;

/** The subscription row, if it satisfies every `eq` of the query's `and(...)`. */
function matchSubscription(q?: {
  where?: { and?: Array<{ col: string; val: unknown }> };
}) {
  const row = subscriptionRow as Record<string, unknown> | null;
  if (!row) return null;
  const conds = q?.where?.and ?? [];
  return conds.every((c) => row[c.col] === c.val) ? subscriptionRow : null;
}

// Fireflies tool row + vault secret + enqueue spy (driven per-test below).
let toolRow: {
  id: string;
  createdBy: string;
  workspaceId: string | null;
  metadata: unknown;
} | null = null;
let vaultSecret: string | null = null;
// What each route redeemed the signing secret with (id, owner, field).
const resolveVaultSecretMock = vi.fn();
const sendJob = vi.fn().mockResolvedValue(undefined);

// The generic door's two steps: store the delivery, then dispatch it FROM the
// stored row.
let storeResult: { id: string; duplicate: boolean } | Error = {
  id: "row-1",
  duplicate: false,
};
const recordInboundDelivery = vi.fn((..._args: unknown[]) =>
  storeResult instanceof Error
    ? Promise.reject(storeResult)
    : Promise.resolve(storeResult)
);
/** The acts the router registered, by door. */
const doorActs = new Map<
  string,
  (row: Record<string, unknown>) => Promise<string | void>
>();
/** How the last act run from a stored row ended: its note, or its throw. */
let lastAct: { note?: string; error?: unknown } | null = null;
// As the real dispatcher: a provider door's act runs on what was STORED.
const dispatchInboundDelivery = vi.fn(async (id: unknown) => {
  const stored = recordInboundDelivery.mock.calls.at(-1)?.[1] as
    Record<string, unknown> | undefined;
  const act = doorActs.get(String(stored?.source));
  if (!act) return true;
  try {
    lastAct = { note: (await act({ ...stored, id })) ?? undefined };
    return true;
  } catch (error) {
    lastAct = { error };
    return false;
  }
});

// Mailgun: resolveIdentity + recordInboundMessage are driven per-test.
let identityResolution: {
  match: string | null;
  entity: { id: string } | null;
} = {
  match: null,
  entity: null,
};
const resolveIdentityMock = vi.fn((..._args: unknown[]) =>
  Promise.resolve(identityResolution)
);
// The sender's conversation door (its own rows are
// services/connectors/sender-conversation.pglite.test.ts): a new conversation,
// keyed by the strong match, else the email.
vi.mock("../services/connectors/sender-conversation.js", () => ({
  senderConversation: async ({ email }: { email: string }) => {
    const id =
      identityResolution.match === "strong"
        ? (identityResolution.entity?.id ?? null)
        : null;
    return { externalId: id ?? email, contextEntityId: id };
  },
}));
const recordInboundMessageMock = vi.fn((..._args: unknown[]) =>
  Promise.resolve({
    channelId: "chan-1",
    contextObjectId: null,
    inboundHash: "hash-1",
    recorded: true,
    messageRowId: "msg-row-1",
  })
);
/** The email's stored message, as the files' step reads it. */
let landedMessage: {
  id: string;
  channelId: string;
  metadata: Record<string, unknown> | null;
} | null = null;
/** The object storage an email's files wait in, by key. */
const objects = new Map<string, Buffer>();
let uploadFails = false;
const holdMailgunAttachmentsMock = vi.fn((..._args: unknown[]) =>
  Promise.resolve({ held: 1, failed: 0 })
);

function chainable(result: unknown) {
  const p: Record<string, unknown> = {};
  const chain = () => p;
  p.set = chain;
  p.where = () => Promise.resolve(result);
  return p;
}

// importOriginal: the router's graph reaches `@synap/database` repositories
// that read `ConflictError` off this barrel; the total factory collected zero
// tests on main (2026-10-19).
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// importOriginal + spread, never a total mock: the webhook's raw door
// (`stageCaptureSources` → stage-intake-source → known-source-hashes) reads
// barrel exports (`ProposalStatus`) this list never named, and a total factory
// dies at COLLECTION the moment any import graph grows (ratchet tripwire).
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  db: {
    query: {
      webhookSubscriptions: {
        findFirst: (q?: Parameters<typeof matchSubscription>[0]) =>
          Promise.resolve(matchSubscription(q)),
      },
      // Handlers now resolve via resolveToolByWebhookToken (findMany + token
      // match), not a raw findFirst-by-name — see resolve-tool-by-webhook-token.ts.
      // Read again when a stored delivery acts (webhook-acts-for.ts).
      tools: {
        findMany: () => Promise.resolve(toolRow ? [toolRow] : []),
        findFirst: () => Promise.resolve(toolRow),
      },
      entities: { findMany: () => Promise.resolve([]) },
      messagingAccounts: { findFirst: () => Promise.resolve(null) },
      workspaces: { findFirst: () => Promise.resolve(null) },
      messages: { findFirst: () => Promise.resolve(landedMessage) },
    },
    update: () => chainable(undefined),
    // The stored delivery's arrival time (an account event's time limit).
    select: () => ({
      from: () => ({ where: () => ({ limit: () => Promise.resolve([]) }) }),
    }),
  },
  eq: (col: unknown, val: unknown) => ({ col, val }),
  and: (...conds: unknown[]) => ({ and: conds }),
  workspaces: {},
  tools: {},
  entities: {},
  messagingAccounts: {},
  webhookSubscriptions: { id: "id", active: "active", direction: "direction" },
  resolveVaultSecret: (...args: unknown[]) => {
    resolveVaultSecretMock(...args);
    return Promise.resolve(vaultSecret);
  },
  resolveIdentity: (...args: unknown[]) => resolveIdentityMock(...args),
  recordInboundDelivery: (...args: unknown[]) => recordInboundDelivery(...args),
}));

vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchInboundDelivery: (id: unknown) => dispatchInboundDelivery(id),
  registerInboundSourceHandler: (
    source: string,
    act: (row: Record<string, unknown>) => Promise<string | void>
  ) => doorActs.set(source, act),
  inboundFailureText: (err: unknown) => String(err),
}));

vi.mock("@synap/storage", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  storage: {
    upload: async (key: string, bytes: Buffer) => {
      if (uploadFails) throw new Error("storage down");
      objects.set(key, bytes);
    },
    downloadBuffer: async (key: string) => {
      const bytes = objects.get(key);
      if (!bytes) throw new Error(`no object ${key}`);
      return bytes;
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
  },
}));
vi.mock("@synap/jobs", () => ({
  getBoss: () => ({ send: (...args: unknown[]) => sendJob(...args) }),
}));
vi.mock("@synap/jobs/workers/fireflies-worker.js", () => ({
  FIREFLIES_INGEST_QUEUE: "fireflies-ingest",
}));
vi.mock("@synap/jobs/workers/webhook-worker.js", () => ({
  liveApiKeyIds: async (ids: Array<string | null | undefined>) =>
    new Set(ids.filter((i): i is string => !!i && liveKeys.has(i))),
  subscriptionKeyLive: (
    apiKeyId: string | null | undefined,
    live: ReadonlySet<string>
  ) => !apiKeyId || live.has(apiKeyId),
}));

// The tool's person holds a writing seat here; whom a webhook acts for is
// proven on PGlite by webhook-acts-for.pglite.test.ts.
vi.mock("../utils/workspace-write-access.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canWriteSpace: async () => true,
}));
vi.mock("../connectors/index.js", () => ({
  getMessagingConnector: () => Promise.resolve(messagingConnector),
}));
vi.mock("../services/capabilities/pod-owner.js", () => ({
  resolvePodOwnerUserId: async () => "pod-owner",
}));
vi.mock("../services/messaging-account-service.js", () => ({
  MessagingAccountService: {},
}));
vi.mock("../services/connectors/inbound-recorder.js", () => ({
  recordInboundMessage: (...args: unknown[]) =>
    recordInboundMessageMock(...args),
}));
// The holder reaches the one door for outside media (a heavy graph): stubbed,
// its own rows are services/mailgun/hold-mailgun-attachments.test.ts.
vi.mock("../services/mailgun/hold-mailgun-attachments.js", () => ({
  holdMailgunAttachments: (...args: unknown[]) =>
    holdMailgunAttachmentsMock(...args),
}));
const recordAcceptedRelationMock = vi.fn();
vi.mock("../services/connectors/linkedin-reach-sync.js", () => ({
  recordAcceptedRelation: (...args: unknown[]) =>
    recordAcceptedRelationMock(...args),
}));
const submitCaptureGraphMock = vi.fn();
const captureAgentId = vi.fn(async (): Promise<string | null> => null);
// The raw door's own behaviour is proven on PGlite (intake/__tests__); here only
// that the Cal.com lane reaches it — with what — BEFORE anything is filed.
const stageCaptureSourcesMock = vi.fn();
vi.mock("../services/intake/record-structure-intake.js", () => ({
  stageCaptureSources: (...args: unknown[]) => stageCaptureSourcesMock(...args),
}));
vi.mock("../services/capture-agent/submit-capture-graph.js", () => ({
  submitCaptureGraph: (...args: unknown[]) => submitCaptureGraphMock(...args),
}));
vi.mock("../services/capture-agent/ensure-capture-agent.js", () => ({
  getCaptureAgentUserId: () => captureAgentId(),
}));
// The booking's graph (lead, call, attribution-event) is built by its own
// door, proven in services/calcom; here only what the route hands it and files.
const BOOKING_GRAPH = {
  entities: [
    { ref: "person", profileSlug: "person", title: "Ada" },
    {
      ref: "attribution",
      profileSlug: "attribution-event",
      title: "Booking: Ada (bk-1)",
    },
  ],
  relations: [
    { sourceRef: "attribution", targetRef: "person", type: "relates_to" },
  ],
  attribution: true,
};
const bookingGraphForMock = vi.fn(async (..._args: unknown[]) => BOOKING_GRAPH);
vi.mock("../services/calcom/booking-graph.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../services/calcom/booking-graph.js")
  >()),
  bookingGraphFor: (...args: unknown[]) => bookingGraphForMock(...args),
}));

const { webhooksInboundRouter, registerInboundWebhookHandlers } =
  await import("./webhooks-inbound.js");
registerInboundWebhookHandlers();
const { calBookingIdempotencyKey } =
  await import("../services/calcom/booking-graph.js");

const app = new Hono();
app.route("/api/webhooks", webhooksInboundRouter);

function sign(secret: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

async function post(
  subId: string,
  body: string,
  headers: Record<string, string> = {}
): Promise<Response> {
  return app.request(`/api/webhooks/inbound/${subId}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

/** What the door stored (the store's second argument; the first is `db`). */
function storedDelivery(): Record<string, unknown> {
  return recordInboundDelivery.mock.calls[0]![1] as Record<string, unknown>;
}

/** Nothing stored, nothing dispatched. */
function expectNothingFired(): void {
  expect(recordInboundDelivery).not.toHaveBeenCalled();
  expect(dispatchInboundDelivery).not.toHaveBeenCalled();
}

describe("inbound webhook ingress auth", () => {
  beforeEach(() => {
    recordInboundDelivery.mockClear();
    dispatchInboundDelivery.mockClear();
    storeResult = { id: "row-1", duplicate: false };
    subscriptionRow = {
      id: SUB_ID,
      userId: OWNER_ID,
      workspaceId: WS_ID,
      secret: SECRET,
      active: true,
      direction: "inbound",
    };
  });

  it("accepts a valid signature, stores the delivery, then dispatches it from the stored row", async () => {
    const body = JSON.stringify({ order: 42 });
    const res = await post(SUB_ID, body, {
      "x-synap-signature": sign(SECRET, body),
    });

    expect(res.status).toBe(200);
    expect(recordInboundDelivery).toHaveBeenCalledTimes(1);
    expect(storedDelivery()).toMatchObject({
      subscriptionId: SUB_ID,
      userId: OWNER_ID,
      workspaceId: WS_ID,
      payload: { order: 42 },
    });
    // Dispatched FROM the row, and only after it was stored.
    expect(dispatchInboundDelivery).toHaveBeenCalledTimes(1);
    expect(dispatchInboundDelivery).toHaveBeenCalledWith("row-1");
    expect(recordInboundDelivery.mock.invocationCallOrder[0]).toBeLessThan(
      dispatchInboundDelivery.mock.invocationCallOrder[0]!
    );
  });

  it("a store that fails answers 500 (the sender retries) and dispatches nothing", async () => {
    storeResult = new Error("db down");
    const body = JSON.stringify({ order: 42 });
    const res = await post(SUB_ID, body, {
      "x-synap-signature": sign(SECRET, body),
    });

    expect(res.status).toBe(500);
    expect(dispatchInboundDelivery).not.toHaveBeenCalled();
  });

  it("a redelivered id answers 200 and fires nothing again", async () => {
    storeResult = { id: "row-first", duplicate: true };
    const body = JSON.stringify({ action: "closed", number: 7 });
    const res = await post(SUB_ID, body, {
      "x-github-event": "pull_request",
      "x-github-delivery": "gh-1",
      "X-Hub-Signature-256": sign(SECRET, body),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, deduped: true });
    expect(storedDelivery()).toMatchObject({ deliveryId: "gh-1" });
    expect(dispatchInboundDelivery).not.toHaveBeenCalled();
  });

  // Remove the /n8n/inbox route and this is a 404.
  it("the closed n8n address answers 410 and names the new one", async () => {
    const res = await app.request("/api/webhooks/n8n/inbox", {
      method: "POST",
      body: "{}",
    });

    expect(res.status).toBe(410);
    expect(((await res.json()) as { error: string }).error).toContain(
      "/api/webhooks/inbound/"
    );
    expectNothingFired();
  });

  it("rejects a bad signature with 401 and fires no event", async () => {
    const body = JSON.stringify({ order: 42 });
    const res = await post(SUB_ID, body, {
      "x-synap-signature": sign("wrong-secret", body),
    });

    expect(res.status).toBe(401);
    expectNothingFired();
  });

  it("refuses a source whose secret is empty: an empty-key signature is not a signature (finding 4411ee4d)", async () => {
    subscriptionRow = { ...subscriptionRow!, secret: "" };
    const body = JSON.stringify({ order: 42 });
    const res = await post(SUB_ID, body, {
      "x-synap-signature": sign("", body),
    });

    expect(res.status).toBe(401);
    expectNothingFired();
  });

  describe("a source whose secret is in the vault (finding 4411ee4d)", () => {
    const VAULT_ID = "0c0ffee0-0000-4000-8000-0000000000a1";
    const body = JSON.stringify({ order: 42 });
    beforeEach(() => {
      subscriptionRow = {
        ...subscriptionRow!,
        secret: null,
        secretRef: `vault://${VAULT_ID}`,
      } as unknown as typeof subscriptionRow;
    });
    afterEach(() => {
      vaultSecret = null;
    });

    it("accepts a delivery signed with the vault's secret (the path is reached)", async () => {
      vaultSecret = SECRET;
      const res = await post(SUB_ID, body, {
        "x-synap-signature": sign(SECRET, body),
      });
      expect(res.status).toBe(200);
      expect(resolveVaultSecretMock.mock.calls.at(-1)?.slice(0, 2)).toEqual([
        VAULT_ID,
        OWNER_ID,
      ]);
    });

    it("refuses one whose vault secret reads empty: the same 401", async () => {
      vaultSecret = "";
      const res = await post(SUB_ID, body, {
        "x-synap-signature": sign("", body),
      });
      expect(res.status).toBe(401);
      expectNothingFired();
    });
  });

  it("rejects a missing signature with 401 and fires no event", async () => {
    const res = await post(SUB_ID, JSON.stringify({ order: 42 }));
    expect(res.status).toBe(401);
    expectNothingFired();
  });

  it("returns the SAME 401 for an unknown subscription (no id enumeration leak)", async () => {
    subscriptionRow = null; // unknown / inactive
    const body = JSON.stringify({ order: 42 });

    const unknownRes = await post(SUB_ID, body, {
      "x-synap-signature": sign(SECRET, body),
    });
    const unknownJson = await unknownRes.json();

    // Compare against the known-but-bad-signature response.
    subscriptionRow = {
      id: SUB_ID,
      userId: OWNER_ID,
      workspaceId: WS_ID,
      secret: SECRET,
      active: true,
      direction: "inbound",
    };
    const badSigRes = await post(SUB_ID, body, {
      "x-synap-signature": sign("wrong", body),
    });
    const badSigJson = await badSigRes.json();

    expect(unknownRes.status).toBe(401);
    expect(badSigRes.status).toBe(401);
    expect(unknownJson).toEqual(badSigJson); // identical body → no leak
    expectNothingFired();
  });

  it("leaves event + deliveryId ABSENT when the sender sends no such header", async () => {
    const body = JSON.stringify({ order: 42 });
    await post(SUB_ID, body, { "x-synap-signature": sign(SECRET, body) });

    expect(storedDelivery().event).toBeUndefined();
    expect(storedDelivery().deliveryId).toBeUndefined();
  });

  // ── The conventional `X-Hub-Signature-256` header (GitHub, WebSub) ───────
  // Same HMAC-SHA256 of the raw body, `sha256=<hex>`; only the name differs.
  // The sender's event type and delivery id travel in headers, not the body.
  const GH_HEADERS = {
    "x-github-event": "pull_request",
    "x-github-delivery": "72d3162e-cc78-11e3-81ab-4c9367dc0958",
  };

  it("accepts a body signed under X-Hub-Signature-256 and forwards the event type + delivery id", async () => {
    const body = JSON.stringify({ action: "closed", number: 7 });
    const res = await post(SUB_ID, body, {
      ...GH_HEADERS,
      "X-Hub-Signature-256": sign(SECRET, body),
    });

    expect(res.status).toBe(200);
    expect(recordInboundDelivery).toHaveBeenCalledTimes(1);
    expect(storedDelivery()).toEqual({
      subscriptionId: SUB_ID,
      userId: OWNER_ID,
      workspaceId: WS_ID,
      payload: { action: "closed", number: 7 },
      event: "pull_request",
      deliveryId: "72d3162e-cc78-11e3-81ab-4c9367dc0958",
    });
    expect(dispatchInboundDelivery).toHaveBeenCalledTimes(1);
  });

  it("rejects a wrong X-Hub-Signature-256 with the SAME 401 as an unknown subscription", async () => {
    const body = JSON.stringify({ action: "closed", number: 7 });
    const badSigRes = await post(SUB_ID, body, {
      ...GH_HEADERS,
      "X-Hub-Signature-256": sign("wrong-secret", body),
    });
    const badSigJson = await badSigRes.json();

    subscriptionRow = null;
    const unknownRes = await post(SUB_ID, body, {
      ...GH_HEADERS,
      "X-Hub-Signature-256": sign(SECRET, body),
    });
    const unknownJson = await unknownRes.json();

    expect(badSigRes.status).toBe(401);
    expect(unknownRes.status).toBe(401);
    expect(badSigJson).toEqual(unknownJson);
    expectNothingFired();
  });

  it("answers a signed ping 2xx and fires no automation event", async () => {
    const body = JSON.stringify({
      zen: "Keep it logically awesome.",
      hook_id: 1,
    });
    const res = await post(SUB_ID, body, {
      "x-github-event": "ping",
      "x-github-delivery": "d-ping",
      "X-Hub-Signature-256": sign(SECRET, body),
    });

    expect(res.status).toBe(200);
    expectNothingFired();
  });

  it("never forwards a ping, whichever signature header carried it", async () => {
    const body = JSON.stringify({ zen: "x" });
    const res = await post(SUB_ID, body, {
      "x-synap-event": "ping",
      "x-synap-signature": sign(SECRET, body),
    });

    expect(res.status).toBe(200);
    expectNothingFired();
  });

  it("still refuses an unsigned ping (auth comes before the handshake)", async () => {
    const res = await post(SUB_ID, JSON.stringify({ zen: "x" }), {
      "x-github-event": "ping",
    });
    expect(res.status).toBe(401);
  });

  it("refuses an OUTBOUND subscription with a valid signature: the same 401, nothing stored", async () => {
    subscriptionRow = { ...subscriptionRow!, direction: "outbound" };
    const body = JSON.stringify({ order: 42 });
    const res = await post(SUB_ID, body, {
      "x-synap-signature": sign(SECRET, body),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
    expectNothingFired();
  });

  it("refuses a source whose creating API key is revoked; accepts it while the key is live", async () => {
    subscriptionRow = { ...subscriptionRow!, apiKeyId: "key-1" };
    const body = JSON.stringify({ order: 42 });
    liveKeys = new Set();
    const dead = await post(SUB_ID, body, {
      "x-synap-signature": sign(SECRET, body),
    });
    expect(dead.status).toBe(401);
    expect(await dead.json()).toEqual({ error: "Unauthorized" });
    expectNothingFired();

    liveKeys = new Set(["key-1"]);
    const live = await post(SUB_ID, body, {
      "x-synap-signature": sign(SECRET, body),
    });
    expect(live.status).toBe(200);
    expect(recordInboundDelivery).toHaveBeenCalledTimes(1);
    expect(dispatchInboundDelivery).toHaveBeenCalledTimes(1);
  });

  it("rejects an oversized body with 413 (declared content-length)", async () => {
    const res = await post(SUB_ID, JSON.stringify({ order: 42 }), {
      "content-length": String(2 * 1024 * 1024), // 2 MB > 1 MB cap
      "x-synap-signature": "sha256=whatever",
    });
    expect(res.status).toBe(413);
    expectNothingFired();
  });
});

// ── Fireflies inbound webhook ─────────────────────────────────────────────────
const FF_TOKEN = "ff-token-xyz";
const MEETING_ID = "ASxwZxCstx";
const CLIENT_REF = "be582c46-4ac9-4565-9ba6-6ab4264496a8";

function firefliesBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    meetingId: MEETING_ID,
    eventType: "Transcription complete",
    clientReferenceId: CLIENT_REF,
    ...overrides,
  });
}

async function postFireflies(
  token: string,
  body: string,
  headers: Record<string, string> = {}
): Promise<Response> {
  return app.request(`/api/webhooks/fireflies/${token}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

describe("fireflies inbound webhook", () => {
  beforeEach(() => {
    sendJob.mockClear();
    recordInboundDelivery.mockClear();
    dispatchInboundDelivery.mockClear();
    storeResult = { id: "row-1", duplicate: false };
    lastAct = null;
    vaultSecret = null;
    // Token-only config (no signing secret) by default — the :token authorizes.
    toolRow = {
      id: "tool-ff",
      createdBy: OWNER_ID,
      workspaceId: WS_ID,
      metadata: {
        fireflies: {
          webhook: {
            token: FF_TOKEN,
            workspaceId: WS_ID,
            ownerUserId: OWNER_ID,
            seen: {},
          },
        },
      },
    };
  });

  it("a queue that is down leaves the stored delivery owed; one that could not be stored is a 500", async () => {
    sendJob.mockRejectedValueOnce(new Error("pg-boss down"));
    expect((await postFireflies(FF_TOKEN, firefliesBody())).status).toBe(200);
    expect(storedDelivery()).toMatchObject({
      source: "fireflies",
      deliveryId: `tool-ff:${MEETING_ID}`,
    });
    expect(String(lastAct?.error)).toContain("pg-boss down");

    sendJob.mockClear();
    storeResult = new Error("db down");
    expect((await postFireflies(FF_TOKEN, firefliesBody())).status).toBe(500);
    expect(sendJob).not.toHaveBeenCalled();
  });

  it("enqueues a fetch-then-ingest job on Transcription complete", async () => {
    const res = await postFireflies(FF_TOKEN, firefliesBody());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(sendJob).toHaveBeenCalledTimes(1);
    const [queue, data] = sendJob.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(queue).toBe("fireflies-ingest");
    expect(data).toMatchObject({
      meetingId: MEETING_ID,
      clientReferenceId: CLIENT_REF,
      toolId: "tool-ff",
      workspaceId: WS_ID,
      ownerUserId: OWNER_ID,
    });
  });

  it("dedups an already-seen meeting (no re-enqueue)", async () => {
    toolRow!.metadata = {
      fireflies: {
        webhook: {
          token: FF_TOKEN,
          workspaceId: WS_ID,
          ownerUserId: OWNER_ID,
          seen: { [MEETING_ID]: "2026-08-01T00:00:00.000Z" },
        },
      },
    };
    const res = await postFireflies(FF_TOKEN, firefliesBody());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, deduped: true });
    expect(sendJob).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown token (no enqueue, no leak)", async () => {
    const res = await postFireflies("wrong-token", firefliesBody());
    expect(res.status).toBe(404);
    expect(sendJob).not.toHaveBeenCalled();
  });

  it("returns 404 when no fireflies tool is configured", async () => {
    toolRow = null;
    const res = await postFireflies(FF_TOKEN, firefliesBody());
    expect(res.status).toBe(404);
    expect(sendJob).not.toHaveBeenCalled();
  });

  it("ignores a non-transcription event type without enqueueing", async () => {
    const res = await postFireflies(
      FF_TOKEN,
      firefliesBody({ eventType: "Something else" })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, ignored: true });
    expect(sendJob).not.toHaveBeenCalled();
  });

  it("ignores a payload with no meetingId (ping/handshake)", async () => {
    const res = await postFireflies(FF_TOKEN, firefliesBody({ meetingId: "" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, ignored: true });
    expect(sendJob).not.toHaveBeenCalled();
  });

  it("verifies x-hub-signature when a signing secret is provisioned", async () => {
    vaultSecret = "webhook-signing-secret";
    toolRow!.metadata = {
      fireflies: {
        webhook: {
          token: FF_TOKEN,
          secretVaultRef: "vault://ff-sig",
          workspaceId: WS_ID,
          ownerUserId: OWNER_ID,
          seen: {},
        },
      },
    };
    const body = firefliesBody();
    const good = `sha256=${createHmac("sha256", vaultSecret).update(body).digest("hex")}`;

    const okRes = await postFireflies(FF_TOKEN, body, {
      "x-hub-signature": good,
    });
    expect(okRes.status).toBe(200);
    expect(sendJob).toHaveBeenCalledTimes(1);

    sendJob.mockClear();
    const badRes = await postFireflies(FF_TOKEN, body, {
      "x-hub-signature": "sha256=deadbeef",
    });
    expect(badRes.status).toBe(401);
    expect(recordInboundDelivery).toHaveBeenCalledTimes(1);
    expect(sendJob).not.toHaveBeenCalled();
  });
});

// ── Mailgun inbound webhook ────────────────────────────────────────────────────
const MG_TOKEN = "mg-token-xyz";
const MG_SIGNING_KEY = "mg-signing-key";

function mailgunSignature(
  key: string,
  timestamp: string,
  mgToken: string
): string {
  return createHmac("sha256", key)
    .update(`${timestamp}${mgToken}`)
    .digest("hex");
}

function mailgunForm(overrides: Record<string, string> = {}): FormData {
  // Current timestamp by default — the route's replay guard rejects stale ones.
  const timestamp =
    overrides.timestamp ?? String(Math.floor(Date.now() / 1000));
  const mgToken = overrides.token ?? "nonce-abc";
  const fields: Record<string, string> = {
    timestamp,
    token: mgToken,
    signature: mailgunSignature(MG_SIGNING_KEY, timestamp, mgToken),
    sender: "relay@mailgun-forwarder.example",
    recipient: "client-abc@inbound.synap.live",
    subject: "Re: proposal",
    "body-plain": "Full body.",
    "stripped-text": "Full body.",
    "Message-Id": "<abc123@mail.gmail.com>",
    From: '"Sam Antoine" <sam@etik.com>',
    ...overrides,
  };
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return form;
}

async function postMailgun(
  token: string,
  form: FormData,
  headers: Record<string, string> = {}
): Promise<Response> {
  return app.request(`/api/webhooks/mailgun/${token}`, {
    method: "POST",
    headers,
    body: form,
  });
}

describe("mailgun inbound webhook", () => {
  beforeEach(() => {
    recordInboundMessageMock.mockClear();
    holdMailgunAttachmentsMock.mockClear();
    recordInboundDelivery.mockClear();
    dispatchInboundDelivery.mockClear();
    storeResult = { id: "row-1", duplicate: false };
    lastAct = null;
    landedMessage = { id: "msg-row-1", channelId: "chan-1", metadata: null };
    objects.clear();
    uploadFails = false;
    vaultSecret = MG_SIGNING_KEY;
    identityResolution = { match: null, entity: null };
    toolRow = {
      id: "tool-mg",
      createdBy: OWNER_ID,
      workspaceId: WS_ID,
      metadata: {
        mailgun: {
          webhook: {
            token: MG_TOKEN,
            secretVaultRef: "vault://mg-sig",
            workspaceId: WS_ID,
            ownerUserId: OWNER_ID,
            seen: {},
          },
        },
      },
    };
  });

  it("accepts a valid signature and lands the message via recordInboundMessage", async () => {
    const res = await postMailgun(MG_TOKEN, mailgunForm());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(storedDelivery()).toMatchObject({
      source: "mailgun",
      userId: OWNER_ID,
      workspaceId: WS_ID,
      payload: { toolId: "tool-mg", messageId: "<abc123@mail.gmail.com>" },
    });
    // The provider's nonce and signature are not kept.
    expect(JSON.stringify(storedDelivery())).not.toContain("nonce-abc");
    expect(recordInboundMessageMock).toHaveBeenCalledTimes(1);
    const arg = recordInboundMessageMock.mock.calls[0][0] as {
      provider: string;
      idempotencySeed: string;
      text: string;
    };
    expect(arg.provider).toBe("mailgun");
    expect(arg.idempotencySeed).toBe("<abc123@mail.gmail.com>");
    expect(arg.text).toContain("Subject: Re: proposal");
  });

  it("rejects a tampered signature with 401 and never calls recordInboundMessage", async () => {
    const form = mailgunForm();
    form.set("signature", "0".repeat(64));
    const res = await postMailgun(MG_TOKEN, form);
    expect(res.status).toBe(401);
    expect(recordInboundMessageMock).not.toHaveBeenCalled();
  });

  it("rejects a signature computed with the wrong key", async () => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const mgToken = "nonce-abc";
    const form = mailgunForm({
      timestamp,
      token: mgToken,
      signature: mailgunSignature("wrong-key", timestamp, mgToken),
    });
    const res = await postMailgun(MG_TOKEN, form);
    expect(res.status).toBe(401);
    expect(recordInboundMessageMock).not.toHaveBeenCalled();
  });

  it("rejects a stale timestamp before the HMAC check (replay guard)", async () => {
    // A validly-signed but old (timestamp,token,signature) triple must be refused.
    const timestamp = "1700000000"; // 2023 — well outside the ~15-min window
    const mgToken = "nonce-abc";
    const form = mailgunForm({
      timestamp,
      token: mgToken,
      signature: mailgunSignature(MG_SIGNING_KEY, timestamp, mgToken), // VALID sig
    });
    const res = await postMailgun(MG_TOKEN, form);
    expect(res.status).toBe(401);
    expect(recordInboundMessageMock).not.toHaveBeenCalled();
  });

  it("returns 404 for an unknown :token (no leak)", async () => {
    const res = await postMailgun("wrong-token", mailgunForm());
    expect(res.status).toBe(404);
    expect(recordInboundMessageMock).not.toHaveBeenCalled();
  });

  describe("the body is read only after the token matched (security review 24 Dec)", () => {
    /** A chunked body (no Content-Length) that counts the bytes pulled from it. */
    function countedBody(text: string) {
      const bytes = new TextEncoder().encode(text);
      const seen = { pulled: 0 };
      let sent = false;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (sent) return controller.close();
            sent = true;
            seen.pulled += bytes.byteLength;
            controller.enqueue(bytes);
          },
        },
        { highWaterMark: 0 }
      );
      return { stream, seen };
    }
    const postStream = (token: string, stream: ReadableStream<Uint8Array>) =>
      app.request(`/api/webhooks/mailgun/${token}`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: stream,
        duplex: "half",
      } as RequestInit);

    it("a wrong token is 404 before one byte is read", async () => {
      const { stream, seen } = countedBody("timestamp=1&token=t&signature=s");
      const res = await postStream("not-the-token", stream);
      expect(res.status).toBe(404);
      expect(seen.pulled).toBe(0);
      expect(recordInboundMessageMock).not.toHaveBeenCalled();
    });

    it("a pod with no mailgun tool is 404 before one byte is read", async () => {
      toolRow = null;
      const { stream, seen } = countedBody("timestamp=1&token=t&signature=s");
      const res = await postStream(MG_TOKEN, stream);
      expect(res.status).toBe(404);
      expect(seen.pulled).toBe(0);
    });
  });

  it("returns 404 when no mailgun tool is configured", async () => {
    toolRow = null;
    const res = await postMailgun(MG_TOKEN, mailgunForm());
    expect(res.status).toBe(404);
    expect(recordInboundMessageMock).not.toHaveBeenCalled();
  });

  it("dedups an already-seen Message-Id (no re-record)", async () => {
    toolRow!.metadata = {
      mailgun: {
        webhook: {
          token: MG_TOKEN,
          secretVaultRef: "vault://mg-sig",
          workspaceId: WS_ID,
          ownerUserId: OWNER_ID,
          seen: { "<abc123@mail.gmail.com>": "2026-08-01T00:00:00.000Z" },
        },
      },
    };
    const res = await postMailgun(MG_TOKEN, mailgunForm());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, deduped: true });
    expect(recordInboundMessageMock).not.toHaveBeenCalled();
  });

  it("keys the channel on the RESOLVED client entity id when the sender strong-matches", async () => {
    identityResolution = { match: "strong", entity: { id: "entity-client-1" } };
    await postMailgun(MG_TOKEN, mailgunForm());
    const arg = recordInboundMessageMock.mock.calls[0][0] as {
      externalId: string;
      participant: string;
      contextEntityId?: string;
    };
    expect(arg.externalId).toBe("entity-client-1");
    expect(arg.participant).toBe("sam@etik.com");
    // The channel binds to the person, not only keyed by their id.
    expect(arg.contextEntityId).toBe("entity-client-1");
  });

  it("falls back to the sender email as the channel key when unresolved (unlinked review queue)", async () => {
    identityResolution = { match: null, entity: null };
    await postMailgun(MG_TOKEN, mailgunForm());
    const arg = recordInboundMessageMock.mock.calls[0][0] as {
      externalId: string;
      contextEntityId?: string;
    };
    expect(arg.externalId).toBe("sam@etik.com");
    expect(arg.contextEntityId).toBeUndefined();
  });

  it("ignores a message with no parseable sender address", async () => {
    const form = mailgunForm({ From: "", sender: "", "Reply-To": "" });
    const res = await postMailgun(MG_TOKEN, form);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: true, ignored: true });
    expect(recordInboundMessageMock).not.toHaveBeenCalled();
  });

  it("holds the email's own file parts through the door, bound to the channel and the stored message", async () => {
    const form = mailgunForm();
    form.set("attachment-count", "2");
    form.set(
      "attachment-2",
      new File(["second"], "b.txt", { type: "text/plain" })
    );
    form.set(
      "attachment-1",
      new File(["first"], "a.txt", { type: "text/plain" })
    );
    const res = await postMailgun(MG_TOKEN, form);
    expect(res.status).toBe(200);
    expect(holdMailgunAttachmentsMock).toHaveBeenCalledTimes(1);
    const arg = holdMailgunAttachmentsMock.mock.calls[0][0] as {
      channelId: string;
      messageId: string;
      userId: string;
      collected: { files: Array<{ name: string }>; overCap: number };
    };
    expect(arg.channelId).toBe("chan-1");
    expect(arg.messageId).toBe("msg-row-1");
    expect(arg.userId).toBe(OWNER_ID);
    expect(arg.collected.files.map((f) => f.name)).toEqual(["a.txt", "b.txt"]);
  });

  it("a message with no attachments holds nothing (as before)", async () => {
    const res = await postMailgun(MG_TOKEN, mailgunForm());
    expect(res.status).toBe(200);
    expect(holdMailgunAttachmentsMock).not.toHaveBeenCalled();
  });

  const withFile = () => {
    const form = mailgunForm();
    form.set("attachment-1", new File(["x"], "a.txt", { type: "text/plain" }));
    return form;
  };

  it("a retry whose message already landed still holds the files, and holds them once", async () => {
    recordInboundMessageMock.mockResolvedValue({
      channelId: "chan-1",
      contextObjectId: null,
      inboundHash: "hash-1",
      recorded: false,
    } as never);
    try {
      // The earlier try recorded the message and ended before its files.
      expect((await postMailgun(MG_TOKEN, withFile())).status).toBe(200);
      expect(holdMailgunAttachmentsMock).toHaveBeenCalledTimes(1);
      expect(objects.size).toBe(0);

      // Their fate is on the message: nothing is held again.
      landedMessage!.metadata = { attachments: [{ name: "a.txt" }] };
      await postMailgun(MG_TOKEN, withFile());
      expect(holdMailgunAttachmentsMock).toHaveBeenCalledTimes(1);
      expect(objects.size).toBe(0);
    } finally {
      recordInboundMessageMock.mockReset();
      recordInboundMessageMock.mockImplementation(() =>
        Promise.resolve({
          channelId: "chan-1",
          contextObjectId: null,
          inboundHash: "hash-1",
          recorded: true,
          messageRowId: "msg-row-1",
        })
      );
    }
  });

  it("an act that fails keeps the files for its retry", async () => {
    recordInboundMessageMock.mockRejectedValueOnce(new Error("db down"));
    expect((await postMailgun(MG_TOKEN, withFile())).status).toBe(200);
    expect(String(lastAct?.error)).toContain("db down");
    expect([...objects.values()].map(String)).toEqual(["x"]);
    // Read back from the stored row, as the sweeper does.
    await dispatchInboundDelivery("row-1");
    expect(holdMailgunAttachmentsMock).toHaveBeenCalledTimes(1);
    expect(objects.size).toBe(0);
  });

  it("an email that could not be stored is a 500, records nothing and leaves no file behind", async () => {
    storeResult = new Error("db down");
    expect((await postMailgun(MG_TOKEN, withFile())).status).toBe(500);
    expect(objects.size).toBe(0);

    expect(recordInboundMessageMock).not.toHaveBeenCalled();
  });

  // The revert that turns it red: answer 500 when the files cannot be staged.
  it("with the object storage down the email's text is recorded, its files said to have failed", async () => {
    uploadFails = true;
    expect((await postMailgun(MG_TOKEN, withFile())).status).toBe(200);
    expect(recordInboundMessageMock).toHaveBeenCalledTimes(1);
    expect(holdMailgunAttachmentsMock).toHaveBeenCalledTimes(1);
    expect(holdMailgunAttachmentsMock.mock.calls[0]![0]).toMatchObject({
      messageId: "msg-row-1",
      collected: { files: [], overCap: 0 },
      notKept: [{ name: "a.txt", type: expect.stringContaining("text/plain") }],
    });
  });

  it("a duplicate delivery acts once and keeps no second copy of the files", async () => {
    storeResult = { id: "row-1", duplicate: true };
    const res = await postMailgun(MG_TOKEN, withFile());
    expect(await res.json()).toEqual({ received: true, deduped: true });
    expect(recordInboundMessageMock).not.toHaveBeenCalled();
    expect(objects.size).toBe(0);
  });

  it("accepts a body past the 1 MB webhook cap (files ride it) and refuses one past the Mailgun bound", async () => {
    const ok = await postMailgun(MG_TOKEN, mailgunForm(), {
      "content-length": String(20 * 1024 * 1024),
    });
    expect(ok.status).toBe(200);
    const tooBig = await postMailgun(MG_TOKEN, mailgunForm(), {
      "content-length": String(41 * 1024 * 1024),
    });
    expect(tooBig.status).toBe(413);
  });

  // A CHUNKED body (no Content-Length) past the 40 MB bound is cut by the
  // app's streamed cap, not by this router (a route bodyLimit read the body
  // before the token was looked up): apps/api
  // security.streamed-body-limit.test.ts, "a door with a larger budget of its
  // own keeps it", row /api/webhooks/mailgun/token-1. Here: nothing is read
  // before the token matched (above).

  it("rejects a request missing the Mailgun signature fields", async () => {
    const form = mailgunForm();
    form.delete("signature");
    const res = await postMailgun(MG_TOKEN, form);
    expect(res.status).toBe(401);
    expect(recordInboundMessageMock).not.toHaveBeenCalled();
  });
});

// ── cal.com ────────────────────────────────────────────────────────────────
// Cal.com is the ONE inbound path with no sensor-landing step: unlike the
// bridges, nothing writes a `messages` row before interpretation. The stored
// delivery is dropped after its retention, so the raw body must ride along on
// the proposal, or rejecting it discards the only copy.
const CAL_TOKEN = "cal-token-abc";
const CAL_SIGNING_KEY = "cal-signing-key";

function calSign(secret: string, body: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

async function postCalcom(token: string, body: string, sig?: string) {
  return app.request(`/api/webhooks/calcom/${token}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-cal-signature-256": sig ?? calSign(CAL_SIGNING_KEY, body),
    },
    body,
  });
}

describe("cal.com inbound webhook", () => {
  beforeEach(() => {
    bookingGraphForMock.mockClear();
    resolveVaultSecretMock.mockClear();
    recordInboundDelivery.mockClear();
    dispatchInboundDelivery.mockClear();
    storeResult = { id: "row-1", duplicate: false };
    lastAct = null;
    submitCaptureGraphMock.mockClear();
    submitCaptureGraphMock.mockResolvedValue({ proposalId: "p-1" });
    stageCaptureSourcesMock.mockReset();
    stageCaptureSourcesMock.mockResolvedValue({
      sourceDocumentIds: ["raw-1"],
      attempted: 1,
      errors: [],
    });
    vaultSecret = CAL_SIGNING_KEY;
    toolRow = {
      id: "tool-cal",
      createdBy: OWNER_ID,
      workspaceId: WS_ID,
      metadata: {
        calcom: {
          webhook: {
            token: CAL_TOKEN,
            secretVaultRef: "vault://cal-sig",
            workspaceId: WS_ID,
            ownerUserId: OWNER_ID,
            seen: {},
          },
        },
      },
    };
  });

  it("retains the ORIGINAL webhook body as rawSource on the proposal", async () => {
    const body = JSON.stringify({
      triggerEvent: "BOOKING_CREATED",
      payload: { uid: "bk-1", title: "Intro call" },
    });

    const res = await postCalcom(CAL_TOKEN, body);

    expect(res.status).toBe(200);
    expect(submitCaptureGraphMock).toHaveBeenCalledTimes(1);

    const arg = submitCaptureGraphMock.mock.calls[0]![0] as {
      rawSource?: { rawText?: string; mimeType?: string };
    };
    expect(
      arg.rawSource,
      "DATA LOSS: the raw Cal.com body was not retained — rejecting the proposal would discard the only copy"
    ).toBeDefined();
    // Byte-identical to what Cal.com sent, not the lossy mapped graph.
    expect(arg.rawSource!.rawText).toBe(body);
    expect(arg.rawSource!.mimeType).toBe("application/json");

    // The RAW capture (founder rule 2026-09-14): the body is kept through the
    // one raw door, owned by the tool's HUMAN owner, BEFORE the proposal is
    // filed — and the proposal names it. rawSource above is a bounded copy.
    expect(stageCaptureSourcesMock).toHaveBeenCalledTimes(1);
    expect(stageCaptureSourcesMock.mock.calls[0]![0]).toMatchObject({
      userId: OWNER_ID,
      workspaceId: WS_ID,
      door: "calcom.webhook",
      externalRef: "bk-1",
      source: { text: body },
    });
    expect(stageCaptureSourcesMock.mock.invocationCallOrder[0]).toBeLessThan(
      submitCaptureGraphMock.mock.invocationCallOrder[0]!
    );
    expect(
      (
        submitCaptureGraphMock.mock.calls[0]![0] as {
          sourceDocumentIds?: string[];
        }
      ).sourceDocumentIds
    ).toEqual(["raw-1"]);
  });

  it("Capture files the booking for the tool's person: their membership, Capture's governance", async () => {
    captureAgentId.mockResolvedValueOnce("capture-agent");
    const body = JSON.stringify({
      triggerEvent: "BOOKING_CREATED",
      payload: { uid: "bk-capture", title: "Intro call" },
    });

    expect((await postCalcom(CAL_TOKEN, body)).status).toBe(200);

    expect(submitCaptureGraphMock.mock.calls[0]![0]).toMatchObject({
      userId: OWNER_ID,
      agentUserId: "capture-agent",
      workspaceId: WS_ID,
    });
  });

  it("stores the booking before it files anything; one it could not store is a 500 and files nothing", async () => {
    const body = JSON.stringify({
      triggerEvent: "BOOKING_CREATED",
      payload: { uid: "bk-store" },
    });
    expect((await postCalcom(CAL_TOKEN, body)).status).toBe(200);
    expect(storedDelivery()).toMatchObject({
      source: "calcom",
      userId: OWNER_ID,
      workspaceId: WS_ID,
      event: "BOOKING_CREATED",
      payload: { toolId: "tool-cal", body },
    });
    expect(recordInboundDelivery.mock.invocationCallOrder[0]).toBeLessThan(
      submitCaptureGraphMock.mock.invocationCallOrder[0]!
    );

    submitCaptureGraphMock.mockClear();
    storeResult = new Error("db down");
    expect((await postCalcom(CAL_TOKEN, body)).status).toBe(500);
    expect(submitCaptureGraphMock).not.toHaveBeenCalled();
  });

  it("a body whose raw could NOT be kept files nothing, and its delivery stays owed", async () => {
    stageCaptureSourcesMock.mockResolvedValueOnce({
      sourceDocumentIds: [],
      attempted: 1,
      errors: ["source text: storage down"],
    });
    const body = JSON.stringify({
      triggerEvent: "BOOKING_CREATED",
      payload: { uid: "bk-3", title: "Lost raw" },
    });

    const res = await postCalcom(CAL_TOKEN, body);

    expect(res.status).toBe(200);
    expect(lastAct?.error).toBeInstanceOf(Error);
    expect(submitCaptureGraphMock).not.toHaveBeenCalled();
  });

  it("rejects a tampered signature and never files a proposal", async () => {
    const body = JSON.stringify({
      triggerEvent: "BOOKING_CREATED",
      payload: { uid: "bk-2" },
    });

    const res = await postCalcom(CAL_TOKEN, body, calSign("wrong-key", body));

    expect(res.status).toBe(401);
    expectNothingFired();
    expect(submitCaptureGraphMock).not.toHaveBeenCalled();
  });

  // ── Founder, 26 Nov 2026: bookings land directly (governed) + attribution ──
  it("files the booking WITH its attribution-event, timed at Cal.com's createdAt, under the key the backfill shares", async () => {
    captureAgentId.mockResolvedValueOnce("capture-agent");
    const payload = { uid: "bk-1", title: "Intro call" };
    const body = JSON.stringify({
      triggerEvent: "BOOKING_CREATED",
      createdAt: "2026-11-26T10:00:00.000Z",
      payload,
    });

    expect((await postCalcom(CAL_TOKEN, body)).status).toBe(200);

    expect(bookingGraphForMock).toHaveBeenCalledWith(payload, {
      userId: OWNER_ID,
      workspaceId: WS_ID,
      receivedAt: "2026-11-26T10:00:00.000Z",
    });
    const filed = submitCaptureGraphMock.mock.calls[0]![0] as {
      agentUserId?: string;
      entities: Array<{ profileSlug: string }>;
      relations: unknown[];
      rawSource: { idempotencyKey?: string };
    };
    // Agent mode (Capture) is what lets the policy APPLY it: no agent, no
    // auto-apply terminal.
    expect(filed.agentUserId).toBe("capture-agent");
    expect(filed.entities.map((e) => e.profileSlug)).toContain(
      "attribution-event"
    );
    expect(filed.relations).toEqual(BOOKING_GRAPH.relations);
    expect(filed.rawSource.idempotencyKey).toBe(
      calBookingIdempotencyKey("tool-cal", "bk-1")
    );
  });

  it("a replay of a handled booking files nothing: no second booking, no second attribution-event", async () => {
    (
      toolRow!.metadata as { calcom: { webhook: { seen: object } } }
    ).calcom.webhook.seen = { "bk-1:BOOKING_CREATED": "2026-11-26T10:00:01Z" };
    const body = JSON.stringify({
      triggerEvent: "BOOKING_CREATED",
      payload: { uid: "bk-1" },
    });

    const res = await postCalcom(CAL_TOKEN, body);

    expect(await res.json()).toEqual({ received: true, deduped: true });
    expect(bookingGraphForMock).not.toHaveBeenCalled();
    expect(submitCaptureGraphMock).not.toHaveBeenCalled();
  });

  it("redeems the secret the mint door stored (a vault:// reference) by its id", async () => {
    const id = "0c0ffee0-0000-4000-8000-000000000001";
    (
      toolRow!.metadata as { calcom: { webhook: { secretVaultRef: string } } }
    ).calcom.webhook.secretVaultRef = `vault://${id}`;
    const body = JSON.stringify({ triggerEvent: "PING", payload: {} });

    expect((await postCalcom(CAL_TOKEN, body)).status).toBe(200);
    expect(resolveVaultSecretMock).toHaveBeenCalledWith(
      id,
      OWNER_ID,
      undefined
    );
  });
});

// ── The body is read only after the caller is known ──────────────────────────
// The token (or the subscription) is looked up first; a caller that fails it
// is answered without one byte of its body being pulled. Mailgun's door has its
// own copy of this above.
describe("a body is read only once its token or source is known", () => {
  /** A chunked body (no Content-Length) that counts the bytes pulled from it. */
  function countedBody(text: string) {
    const bytes = new TextEncoder().encode(text);
    const seen = { pulled: 0 };
    let sent = false;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (sent) return controller.close();
          sent = true;
          seen.pulled += bytes.byteLength;
          controller.enqueue(bytes);
        },
      },
      { highWaterMark: 0 }
    );
    return { stream, seen };
  }
  const postStream = (
    path: string,
    stream: ReadableStream<Uint8Array>,
    headers: Record<string, string> = {}
  ) =>
    app.request(`/api/webhooks/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: stream,
      duplex: "half",
    } as RequestInit);

  beforeEach(() => {
    recordInboundDelivery.mockClear();
    dispatchInboundDelivery.mockClear();
    sendJob.mockClear();
    vaultSecret = null;
    storeResult = { id: "row-1", duplicate: false };
    subscriptionRow = {
      id: SUB_ID,
      userId: OWNER_ID,
      workspaceId: WS_ID,
      secret: SECRET,
      active: true,
      direction: "inbound",
    };
    toolRow = {
      id: "tool-x",
      createdBy: OWNER_ID,
      workspaceId: WS_ID,
      metadata: {
        fireflies: {
          webhook: {
            token: FF_TOKEN,
            workspaceId: WS_ID,
            ownerUserId: OWNER_ID,
            seen: {},
          },
        },
        calcom: {
          webhook: {
            token: CAL_TOKEN,
            secretVaultRef: "vault://cal-sig",
            workspaceId: WS_ID,
            ownerUserId: OWNER_ID,
            seen: {},
          },
        },
      },
    };
  });

  it("an unknown subscription is the uniform 401 before one byte is read", async () => {
    const { stream, seen } = countedBody(JSON.stringify({ order: 1 }));
    const res = await postStream(
      "inbound/22222222-2222-4222-8222-222222222222",
      stream,
      { "x-synap-signature": "sha256=whatever" }
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
    expect(seen.pulled).toBe(0);
    expectNothingFired();
  });

  it("a known subscription and a chunked body is read and acted on", async () => {
    const text = JSON.stringify({ order: 1 });
    const { stream, seen } = countedBody(text);
    const res = await postStream(`inbound/${SUB_ID}`, stream, {
      "x-synap-signature": sign(SECRET, text),
    });
    expect(res.status).toBe(200);
    expect(seen.pulled).toBeGreaterThan(0);
    expect(recordInboundDelivery).toHaveBeenCalledTimes(1);
  });

  it("cal.com: a wrong token is 404 before one byte is read", async () => {
    const { stream, seen } = countedBody("{}");
    const res = await postStream("calcom/not-the-token", stream);
    expect(res.status).toBe(404);
    expect(seen.pulled).toBe(0);
    expect(submitCaptureGraphMock).not.toHaveBeenCalled();
  });

  it("fireflies: a wrong token is 404 before one byte is read", async () => {
    const { stream, seen } = countedBody(firefliesBody());
    const res = await postStream("fireflies/not-the-token", stream);
    expect(res.status).toBe(404);
    expect(seen.pulled).toBe(0);
    expect(sendJob).not.toHaveBeenCalled();
  });

  it("fireflies: the right token and a chunked body is read and acted on", async () => {
    const { stream, seen } = countedBody(firefliesBody());
    const res = await postStream(`fireflies/${FF_TOKEN}`, stream);
    expect(res.status).toBe(200);
    expect(seen.pulled).toBeGreaterThan(0);
    expect(sendJob).toHaveBeenCalledTimes(1);
  });
});

describe("messaging inbound webhook: stored once verified, acted on from the row", () => {
  beforeEach(() => {
    recordInboundDelivery.mockClear();
    dispatchInboundDelivery.mockClear();
    storeResult = { id: "row-1", duplicate: false };
    lastAct = null;
  });
  afterEach(() => {
    messagingConnector = null;
  });

  it("an event that could not be handled stays owed on its stored row", async () => {
    messagingConnector = {
      verifyWebhook: async () => true,
      parseWebhook: async () => ({
        type: "account.created",
        accountExternalId: "acc-1",
        provider: "LINKEDIN",
        userId: OWNER_ID,
      }),
      getAccounts: async () => {
        throw new Error("unipile unreachable");
      },
    };
    const res = await app.request("/api/webhooks/messaging", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "account.add" }),
    });
    expect(res.status).toBe(200);
    expect(storedDelivery()).toMatchObject({
      source: "unipile",
      userId: OWNER_ID,
      event: "account.add",
    });
    expect(String(lastAct?.error)).toContain("unipile unreachable");
  });

  it("relation.created (Unipile relation.new) marks the person connected through the reach door", async () => {
    recordAcceptedRelationMock.mockReset();
    recordAcceptedRelationMock.mockResolvedValue("person-1");
    messagingConnector = {
      verifyWebhook: async () => true,
      parseWebhook: async () => ({
        type: "relation.created",
        accountExternalId: "acc-1",
        provider: "linkedin",
        providerId: "ACoAda",
        publicIdentifier: "ada-lovelace",
        name: "Ada Lovelace",
        at: "2026-11-04T07:00:00.000Z",
      }),
    };
    const res = await app.request("/api/webhooks/messaging", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "relation.new" }),
    });
    expect(res.status).toBe(200);
    expect(recordAcceptedRelationMock).toHaveBeenCalledTimes(1);
    expect(recordAcceptedRelationMock.mock.calls[0]![0]).toMatchObject({
      accountExternalId: "acc-1",
      provider: "linkedin",
      providerId: "ACoAda",
      publicIdentifier: "ada-lovelace",
    });
  });

  it("relation.created that cannot be recorded stays owed; one that cannot be stored is a 500", async () => {
    recordAcceptedRelationMock.mockReset();
    recordAcceptedRelationMock.mockRejectedValue(new Error("db down"));
    messagingConnector = {
      verifyWebhook: async () => true,
      parseWebhook: async () => ({
        type: "relation.created",
        accountExternalId: "acc-1",
        provider: "linkedin",
        providerId: "ACoAda",
        publicIdentifier: null,
        name: null,
        at: "2026-11-04T07:00:00.000Z",
      }),
    };
    const send = () =>
      app.request("/api/webhooks/messaging", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
    expect((await send()).status).toBe(200);
    expect(String(lastAct?.error)).toContain("db down");

    recordAcceptedRelationMock.mockClear();
    storeResult = new Error("db down");
    expect((await send()).status).toBe(500);
    expect(recordAcceptedRelationMock).not.toHaveBeenCalled();
  });

  it("a request Unipile did not sign is a 401 and stores nothing", async () => {
    messagingConnector = { verifyWebhook: async () => false };
    const res = await app.request("/api/webhooks/messaging", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(401);
    expectNothingFired();
  });

  it("a signed delivery the pod cannot read, or of an account it does not know, is kept and not processed", async () => {
    messagingConnector = {
      verifyWebhook: async () => true,
      parseWebhook: async () => null,
    };
    const send = (body: string) =>
      app.request("/api/webhooks/messaging", { method: "POST", body });
    expect((await send("not json")).status).toBe(200);
    expect(storedDelivery()).toMatchObject({
      userId: "pod-owner",
      event: null,
      payload: { body: "not json" },
    });
    expect(lastAct?.note).toMatch(/unreadable payload/);

    recordInboundDelivery.mockClear();
    recordInboundMessageMock.mockClear();
    messagingConnector = {
      verifyWebhook: async () => true,
      parseWebhook: async () => ({
        type: "message.created",
        accountExternalId: "acc-gone",
        provider: "linkedin",
        threadId: "chat-1",
        message: {},
      }),
    };
    expect((await send('{"type":"message.new"}')).status).toBe(200);
    expect(storedDelivery()).toMatchObject({
      userId: "pod-owner",
      event: "message.new",
    });
    expect(lastAct?.note).toMatch(/no connected account acc-gone/);
    expect(recordInboundMessageMock).not.toHaveBeenCalled();
  });
});
