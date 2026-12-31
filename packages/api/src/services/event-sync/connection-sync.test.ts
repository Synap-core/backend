/**
 * Connection sync door — phase switch, cursor resume, and the sync-origin write.
 *
 * SEAM: recorded capability-verb RESULTS (the shape each nango-google verb's
 * responseShape produces) → the REAL kind handlers → the REAL mappers + graph
 * merge → the REAL operation builder / upsert loop. Only the edges are faked:
 * the capability door, the tool-row state store (an in-memory jsonb stand-in),
 * the proposal filer, the entity/relation writers, the event bus, and the
 * connection rule (`resolveConnectionSyncDecision`).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  sync: { enabled: true, kinds: {} as Record<string, unknown> },
  state: {} as Record<string, Record<string, unknown>>,
  executeCapability: vi.fn(),
  submit: vi.fn(),
  decision: vi.fn(),
  upsert: vi.fn(),
  relCreate: vi.fn(),
  /** Every fact owed (`oweEvent`): progress signals and each sync write's. */
  owe: vi.fn(),
  /** What happened, in order: a write's transaction, its owe, the log, the dispatch. */
  steps: [] as string[],
  /** The handle each owe ran on, and each upsert / edge write. */
  oweTx: [] as unknown[],
  upsertTx: [] as unknown[],
  relTx: [] as unknown[],
  dispatched: [] as string[],
  /** Make the next owe of a write throw (the write's transaction then fails). */
  failOwe: null as null | string,
  send: vi.fn(),
  notify: vi.fn(),
  proposalStatus: vi.fn(),
  register: vi.fn(),
  entityRows: [] as unknown[],
  toolRows: [] as unknown[],
  /**
   * The private run state of each tool row's connections (`connection_sync_state`),
   * by tool id → kind → connection id. A tool id not listed reads `h.state`
   * (the runner's own state of `conn-1`, per kind).
   */
  /** Each connection's stored intake rules, by kind → connection id (its record's `intake`). */
  intake: {} as Record<string, Record<string, unknown>>,
  toolStates: {} as Record<
    string,
    Record<string, Record<string, Record<string, unknown>>>
  >,
  connections: [] as Array<{ id: string; userId: string }>,
  owned: new Set<string>(),
  findApproved: vi.fn(),
  lookup: vi.fn(),
  /** The log row of each owed write (`auditLog`). */
  log: vi.fn(),
  /** Each repository echo appended on the shared event repository. */
  append: vi.fn(),
  dbUpdate: vi.fn(),
  findRejected: vi.fn(),
  relationExists: vi.fn(),
  renewLease: vi.fn(),
  report: vi.fn(),
  /** A channel record's landing (a Gmail thread): its messages through the one writer. */
  landRecord: vi.fn(),
  bindRecord: vi.fn(),
  /** What a matched event already holds, as its refresh reads it. */
  storedProps: null as null | Record<string, unknown>,
  storedTitle: undefined as string | undefined,
}));

// The channel + message writer has its own PGlite suite
// (land-channel-records.pglite.test.ts); here, what the runner hands it and
// what it does with the facts it owed.
vi.mock("./land-channel-records.js", () => ({
  landChannelRecord: (...a: unknown[]) => {
    h.steps.push(
      `record-thread:${(a[0] as { externalId: string }).externalId}`
    );
    return h.landRecord(...a);
  },
  bindChannelRecord: (...a: unknown[]) => h.bindRecord(...a),
}));

// The broker seam: the pod's report of a failed sync to its operator (the CP).
// The facts join has its own suite (sync-status-facts.test.ts).
vi.mock("./sync-status-facts.js", () => ({
  withConnectionFacts: async (rows: unknown[]) => rows,
}));
// Where each kind lands reads the kinds' declared scope (the profiles table).
vi.mock("./sync-lands-scope.js", () => ({
  withLandsScope: async (rows: unknown[]) => rows,
}));
vi.mock("../../connectors/index.js", () => ({
  resolveBroker: vi.fn(async () => ({
    ok: true,
    source: "control-plane",
    broker: { reportSyncFailure: h.report },
  })),
}));

vi.mock("../../utils/pending-capture-dedup.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../utils/pending-capture-dedup.js")
    >();
  return { ...actual, findRejectedConnectionSyncImport: h.findRejected };
});

vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: h.log,
}));

// Where a personal connection's records land privately reads the space's
// readers from the database; its own suite is the real-path pglite test.
// What the person may do with a matched record has its own suite
// (`utils/match-verdicts.pglite.test.ts`): here they may change it.
vi.mock("./role-verdict.js", () => ({
  roleVerdict: async () => "own",
}));

vi.mock("./private-landing.js", () => ({
  keepConnectionRecordsPrivate: vi.fn(async () => false),
  // Matching on records the owner alone reads: its own suite is the real-path test.
  privateMatchingFor: vi.fn(async () => null),
  readerOfOwner: vi.fn(async (c: { owner: string }) => c.owner),
}));
vi.mock("./sync-state-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./sync-state-store.js")>();
  // Each kind's run state of `conn-1`, as the store's records hold it.
  const ownStates = () =>
    Object.fromEntries(
      Object.entries(h.state).map(([kind, state]) => [
        kind,
        { "conn-1": state },
      ])
    );
  return {
    ...actual,
    resolveSyncTool: vi.fn(async () => ({
      id: "tool-1",
      createdBy: "creator",
      workspaceId: "ws-1",
      // The tool row carries the kinds' config only (never a run state).
      metadata: { sync: h.sync },
    })),
    renewLease: h.renewLease,
    resolveSyncConnections: vi.fn(async () => h.connections),
    readOwnedConnectionIds: vi.fn(async () => h.owned),
    findApprovedConnectionImport: h.findApproved,
    acquireLease: vi.fn(async (key: { kind: string; connectionId: string }) => {
      const held = h.state[key.kind]?.leaseUntil as string | null | undefined;
      if (held && Date.parse(held) > Date.now()) return null;
      h.state[key.kind] = {
        ...(h.state[key.kind] ?? {}),
        leaseUntil: new Date(Date.now() + 60_000).toISOString(),
      };
      const intake = h.intake[key.kind]?.[key.connectionId];
      return {
        state: { ...h.state[key.kind] },
        ...(intake !== undefined ? { intake } : {}),
      };
    }),
    readToolKindStates: vi.fn(async (toolId: string) => {
      const byKind = h.toolStates[toolId] ?? ownStates();
      return new Map(
        Object.entries(byKind).map(([kind, byConnection]) => [
          kind,
          new Map(Object.entries(byConnection)),
        ])
      );
    }),
    patchKindState: vi.fn(
      async (key: { kind: string }, patch: Record<string, unknown>) => {
        h.state[key.kind] = {
          ...(h.state[key.kind] ?? {}),
          ...actual.normalizeKindStatePatch(patch),
        };
      }
    ),
    proposalStatus: h.proposalStatus,
  };
});

vi.mock("../capabilities/execute-capability.js", () => ({
  executeCapability: h.executeCapability,
}));

vi.mock("../connector-import-bridge.js", () => ({
  submitSyncGraphToImport: h.submit,
}));

vi.mock("../../utils/entity-link-idempotency.js", () => ({
  // No record was removed here (declared-record-real-path has those).
  removedExternalIds: async () => new Set<string>(),
  makeExternalLinkIdempotency: () => ({
    namespace: "connection-sync",
    provider: "google",
    lookup: (provider: string, externalId: string) =>
      h.lookup(provider, externalId),
    register: h.register,
    relationExists: (s: string, t: string, type: string) =>
      h.relationExists(s, t, type),
  }),
}));

vi.mock(
  "../connection-health/notify-connector-unhealthy.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../connection-health/notify-connector-unhealthy.js")
      >();
    return { ...actual, notifyConnectorUnhealthy: h.notify };
  }
);

vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/events")>();
  return {
    ...actual,
    getBoss: () => ({ send: h.send }),
    // The progress SIGNAL is owed through the outbox (W-b); recorded here,
    // its delivery is the outbox's (owed-events.test.ts).
    oweEvent: async (tx: unknown, fact: Record<string, unknown>) => {
      if (h.failOwe && fact.action === h.failOwe) {
        throw new Error("outbox insert failed");
      }
      h.owe(fact);
      h.oweTx.push(tx);
      const id = `owed-${h.owe.mock.calls.length}`;
      h.steps.push(`owe:${fact.subjectType}.${fact.action}:${id}`);
      return {
        id,
        at: new Date("2026-09-12T08:00:00.000Z"),
        type: "",
        duplicate: false,
      };
    },
    dispatchOwed: async (owed: { id: string } | Array<{ id: string }>) => {
      for (const o of ([] as Array<{ id: string }>).concat(owed)) {
        h.dispatched.push(o.id);
        h.steps.push(`dispatch:${o.id}`);
      }
      return 0;
    },
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      query: {
        entities: { findMany: async () => h.entityRows },
        tools: { findMany: async () => h.toolRows },
      },
      // The progress signal is owed in its own transaction.
      transaction: async (fn: (tx: unknown) => unknown) => fn({}),
      // The event kind refreshes a matched event's times through db.update.
      update: (...args: unknown[]) => {
        h.dbUpdate(...args);
        return { set: () => ({ where: async () => undefined }) };
      },
    },
    // Each sync write runs in its own transaction: a fresh handle per
    // transaction, so a test can tell which write each owe ran with.
    getDb: async () => ({
      transaction: async (fn: (tx: unknown) => unknown) => {
        const tx = {
          id: `tx-${h.steps.filter((x) => x.startsWith("tx:")).length}`,
          // A matched event's refresh writes through the transaction.
          update: (...args: unknown[]) => {
            h.dbUpdate(...args);
            return { set: () => ({ where: async () => undefined }) };
          },
          // ...after reading what the record holds (`h.storedProps`: none
          // stored = every volatile value differs, so it writes).
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () =>
                  h.storedProps
                    ? [{ properties: h.storedProps, title: h.storedTitle }]
                    : [],
              }),
            }),
          }),
        };
        h.steps.push(`tx:${tx.id}`);
        const out = await fn(tx);
        h.steps.push(`commit:${tx.id}`);
        return out;
      },
    }),
    resolveIdentity: async () => ({ match: null }),
    resolveConnectionSyncDecision: h.decision,
    eventRepository: { append: h.append },
    // Both writers echo as `emitCompleted` does: under a random id of the
    // repository's own, held until the commit.
    EntityUpsertService: class {
      constructor(
        private readonly tx: unknown,
        private readonly events: { append: (e: unknown) => unknown }
      ) {}
      upsert = async (input: unknown) => {
        h.upsertTx.push(this.tx);
        const res = await h.upsert(input);
        if (res.action === "created") {
          await actual.sendOrHoldNotice(async () =>
            this.events.append({
              id: "repo-echo",
              type: "entity.create.completed",
              subjectId: res.entity.id,
              data: { id: res.entity.id },
            })
          );
        }
        return res;
      };
    },
    RelationRepository: class {
      constructor(
        private readonly tx: unknown,
        private readonly events: { append: (e: unknown) => unknown }
      ) {}
      create = async (...args: unknown[]) => {
        h.relTx.push(this.tx);
        const row = await h.relCreate(...args);
        await actual.sendOrHoldNotice(async () =>
          this.events.append({
            id: "repo-echo",
            type: "relation.create.completed",
            subjectId: row.id,
            data: { id: row.id },
          })
        );
        return row;
      };
    },
  };
});

import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { privateMatchingFor } from "./private-landing.js";
import {
  runConnectionSync,
  enqueueConnectionSync,
  getConnectionSyncStatus,
  CONNECTION_SYNC_QUEUE,
} from "./connection-sync.js";
import { materializeCompositeGraph } from "../../utils/materialize-composite.js";
import { importGraphIdempotencyKey } from "../import/structuring.js";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import { ProposalStatus } from "@synap/database/schema";
import { rereadState } from "./sync-state-store.js";

// ── Recorded verb results (post-responseShape) ─────────────────────────────────

const CAL_PAGE_1 = {
  calendarId: "primary",
  count: 1,
  nextPageToken: "cal-p2",
  events: [
    {
      id: "ev1",
      status: "confirmed",
      summary: "Acme sync",
      start: { dateTime: "2026-09-01T10:00:00Z" },
      end: { dateTime: "2026-09-01T10:30:00Z" },
      htmlLink: "https://www.google.com/calendar/event?eid=ZXYx",
      attendees: [
        { email: "jelle@acme-corp.io", displayName: "Jelle Bets" },
        { email: "me@perso.me", self: true },
      ],
    },
  ],
};
const CAL_PAGE_2 = {
  calendarId: "primary",
  count: 1,
  nextPageToken: null,
  events: [
    {
      id: "ev2",
      summary: "Acme follow-up",
      start: { dateTime: "2026-09-08T10:00:00Z" },
      htmlLink: "https://www.google.com/calendar/event?eid=ZXYy",
      attendees: [{ email: "jelle@acme-corp.io" }],
    },
  ],
};
const GMAIL_PAGE = {
  query: "newer_than:90d",
  count: 1,
  nextPageToken: null,
  threads: [
    {
      id: "18f2a1b3c4d5e6f7",
      snippet: "see you",
      messages: [
        {
          id: "m1",
          internalDate: "1784000000000",
          labelIds: ["INBOX"],
          headers: [
            { name: "From", value: "Ana Lima <ana@acme-corp.io>" },
            { name: "To", value: "me@perso.me" },
          ],
        },
        {
          id: "m2",
          internalDate: "1784000500000",
          labelIds: ["SENT"],
          headers: [
            { name: "From", value: "me@perso.me" },
            { name: "To", value: "ana@acme-corp.io" },
          ],
        },
      ],
    },
  ],
};
// The `gmail_get_thread` read of GMAIL_PAGE's thread (format=full, bodies).
const GMAIL_FULL = {
  id: "18f2a1b3c4d5e6f7",
  subject: "Lunch",
  messageCount: 2,
  messages: [
    { id: "m1", body: "Lunch on Tuesday?", bodyFormat: "text" },
    { id: "m2", body: "Yes, see you", bodyFormat: "text" },
  ],
  truncated: false,
};
const CONTACTS_PAGE = {
  count: 1,
  nextPageToken: null,
  contacts: [
    {
      resourceName: "people/c1",
      names: [{ displayName: "Jelle Bets" }],
      emailAddresses: [{ value: "jelle@acme-corp.io" }],
      phoneNumbers: [{ value: "+33612345678" }],
    },
  ],
};

function run(result: unknown) {
  return { kind: "run", skillId: "s", result, ackState: "applied" };
}

function scriptVerbs(
  overrides: Partial<
    Record<string, (p: Record<string, unknown>) => unknown>
  > = {}
) {
  h.executeCapability.mockImplementation(
    async ({
      verbId,
      parameters,
    }: {
      verbId: string;
      parameters: Record<string, unknown>;
    }) => {
      if (overrides[verbId]) return overrides[verbId]!(parameters);
      if (verbId === "calendar_list") {
        return run(parameters.pageToken === "cal-p2" ? CAL_PAGE_2 : CAL_PAGE_1);
      }
      if (verbId === "gmail_list_threads") return run(GMAIL_PAGE);
      if (verbId === "gmail_get_thread") {
        return run(
          parameters.id === GMAIL_FULL.id
            ? GMAIL_FULL
            : { id: parameters.id, messages: [] }
        );
      }
      if (verbId === "contacts_list") return run(CONTACTS_PAGE);
      throw new Error(`unscripted verb ${verbId}`);
    }
  );
}

function callsOf(verbId: string): Record<string, unknown>[] {
  return h.executeCapability.mock.calls
    .map((c) => c[0] as { verbId: string; parameters: Record<string, unknown> })
    .filter((c) => c.verbId === verbId)
    .map((c) => c.parameters);
}

beforeEach(() => {
  vi.clearAllMocks();
  h.steps = [];
  h.oweTx = [];
  h.upsertTx = [];
  h.relTx = [];
  h.dispatched = [];
  h.failOwe = null;
  h.log.mockImplementation(async (o: { id?: string }) => {
    h.steps.push(`record:${o.id ?? "unowed"}`);
    return null;
  });
  h.append.mockImplementation(async (e: { id: string }) => {
    h.steps.push(`record:${e.id}`);
    return e;
  });
  h.sync = { enabled: true, kinds: {} };
  h.state = {};
  h.submit.mockResolvedValue({ proposalId: "prop-1", deduplicated: false });
  h.upsert.mockImplementation(
    async (input: { source: string; externalId: string }) => ({
      entity: { id: `id:${input.source}:${input.externalId}` },
      action: "created",
    })
  );
  h.relCreate.mockResolvedValue({ id: "rel" });
  h.landRecord.mockImplementation(
    async (rec: {
      externalId: string;
      messages: Array<{ externalId: string; text: string | null }>;
    }) => {
      const stored = rec.messages.filter((m) => m.text !== null);
      return {
        channelId: `ch:${rec.externalId}`,
        bound: false,
        factIds: new Map(
          stored.map((m) => [m.externalId, `fact:${m.externalId}`])
        ),
        recorded: stored.length,
      };
    }
  );
  h.bindRecord.mockResolvedValue(true);
  h.entityRows = [];
  h.toolRows = [];
  h.toolStates = {};
  h.intake = {};
  h.connections = [{ id: "conn-1", userId: "u1" }];
  h.owned = new Set();
  h.lookup.mockResolvedValue(null);
  h.decision.mockResolvedValue({ verdict: "propose", source: "none" });
  h.findApproved.mockResolvedValue(null);
  h.findRejected.mockResolvedValue(null);
  h.relationExists.mockResolvedValue(false);
  h.send.mockResolvedValue(undefined);
  h.report.mockResolvedValue({ sent: true });
  h.renewLease.mockImplementation(async (key: { kind: string }) => {
    h.state[key.kind] = {
      ...(h.state[key.kind] ?? {}),
      leaseUntil: new Date(Date.now() + 60_000).toISOString(),
    };
    // The connection is live: the lease was renewed.
    return true;
  });
  h.storedProps = null;
  h.storedTitle = undefined;
  scriptVerbs();
});

describe("first import approved → steady run: no duplicates", () => {
  it("lands ZERO new entities for records the approved import created, and links carry url", async () => {
    // ── A tiny model of the pod's identity stores, shared by the fakes ─────────
    const links = new Map<string, string>(); // "provider:externalId" → entityId
    const signals = new Map<string, string>(); // "type:value" → entityId
    const linkUrls = new Map<string, string | null>();
    const linkConnections = new Map<string, string | null>();
    h.lookup.mockImplementation(
      async (p: string, x: string) => links.get(`${p}:${x}`) ?? null
    );
    h.register.mockImplementation(async (id: string, p: string, x: string) => {
      if (!links.has(`${p}:${x}`)) links.set(`${p}:${x}`, id);
    });
    let nextId = 0;
    // EntityUpsertService's contract: exact external link → strong signal → create.
    h.upsert.mockImplementation(
      async (input: {
        source: string;
        externalId: string;
        url?: string | null;
        signals: Array<{ type: string; value: string }>;
      }) => {
        const key = `${input.source}:${input.externalId}`;
        const linked = links.get(key);
        if (linked) {
          if (input.url) linkUrls.set(key, input.url);
          return { entity: { id: linked }, action: "updated" };
        }
        for (const s of input.signals) {
          const hit = signals.get(`${s.type}:${s.value.toLowerCase()}`);
          if (hit) {
            links.set(key, hit);
            linkUrls.set(key, input.url ?? null);
            return { entity: { id: hit }, action: "matched" };
          }
        }
        const id = `new-${nextId++}`;
        links.set(key, id);
        return { entity: { id }, action: "created" };
      }
    );

    // ── 1. First run → the grouped proposal ────────────────────────────────────
    await runConnectionSync({ provider: "google", reason: "connect" });
    const ops = h.submit.mock.calls[0]![0].operations as Array<{
      op: string;
      ref?: string;
      profileSlug?: string;
      title?: string;
      properties?: Record<string, unknown>;
    }>;

    // ── 2. Approval: the REAL composite materializer, called as apply-approval
    //       calls it — entities.create per op (registers strong signals) plus the
    //       proposal's link door, which also registers each op's externalLinks.
    const approvedEvents: unknown[] = [];
    const entityCaller = {
      create: vi.fn(
        async (input: {
          profileSlug: string;
          title?: string;
          properties?: Record<string, unknown>;
        }) => {
          const p = input.properties ?? {};
          const key =
            (typeof p.googleEventId === "string" && p.googleEventId) ||
            (typeof p.email === "string" && p.email) ||
            (typeof p.website === "string" &&
              p.website.replace(/^https?:\/\//, "")) ||
            input.title;
          const id = `approved:${input.profileSlug}:${key}`;
          if (typeof p.email === "string")
            signals.set(`email:${p.email.toLowerCase()}`, id);
          if (typeof p.website === "string")
            signals.set(`website:${p.website.toLowerCase()}`, id);
          if (typeof p.phone === "string")
            signals.set(`phone:${p.phone.toLowerCase()}`, id);
          if (input.profileSlug === "event") {
            const changedSinceImport = p.googleEventId === "ev2";
            approvedEvents.push({
              id,
              // ev2 was RENAMED and MOVED in Google after the import. The fake
              // findMany cannot evaluate the SQL hour bucket, so the title must
              // differ too — otherwise the title fallback would adopt it.
              title: changedSinceImport
                ? "Old title before rename"
                : input.title,
              properties: changedSinceImport
                ? {
                    ...p,
                    title: "Old title before rename",
                    startDate: "2026-10-20T15:00:00Z",
                  }
                : p,
            });
          }
          return { id };
        }
      ),
    };
    const approvalDoor = {
      namespace: "u1:prop-1",
      provider: "import",
      lookup: async () => null,
      register: async (
        id: string,
        p: string,
        x: string,
        link?: { url?: string | null; connectionId?: string | null }
      ) => {
        const key = `${p}:${x}`;
        if (!links.has(key)) links.set(key, id);
        if (link) {
          linkUrls.set(key, link.url ?? null);
          linkConnections.set(key, link.connectionId ?? null);
        }
      },
      relationExists: async () => false,
    };
    await materializeCompositeGraph(
      ops as CompositeProposalOperation[],
      entityCaller,
      { create: async () => ({ id: "rel" }) },
      undefined,
      { idempotency: approvalDoor }
    );
    expect(approvedEvents).toHaveLength(2);
    h.entityRows = approvedEvents;

    // Provider links + url + connection stamp exist RIGHT AFTER approval —
    // before any steady run (Places can open the event immediately).
    expect(links.get("google:ev1")).toBe("approved:event:ev1");
    expect(linkUrls.get("google:ev1")).toBe(
      "https://www.google.com/calendar/event?eid=ZXYx"
    );
    expect(linkConnections.get("google:ev1")).toBe("conn-1");
    expect(links.get("google:ev2")).toBe("approved:event:ev2");
    expect(links.get("google:people/c1")).toBe(
      "approved:person:jelle@acme-corp.io"
    );
    expect(linkConnections.get("google:people/c1")).toBe("conn-1");

    // ── 3. Steady run under the minted rule, same Google ids ───────────────────
    for (const kind of ["event", "email.thread", "contact"]) {
      h.state[kind] = {
        phase: "review_ready",
        proposalId: "prop-1",
        cursor: "2026-09-10T00:00:00.000Z",
      };
    }
    h.proposalStatus.mockResolvedValue("approved");
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    h.upsert.mockClear();
    const res = await runConnectionSync({ provider: "google" });

    const kinds = res.connections![0]!.kinds;
    for (const kind of ["event", "contact"]) {
      expect(
        kinds[kind],
        `${kind}: ${JSON.stringify(kinds[kind])}`
      ).toMatchObject({ phase: "synced", counts: { created: 0 } });
    }
    // A thread's messages land as `mail` records on the first run that reads
    // their bodies (the first import's review holds none): new records, not
    // duplicates. What the approved import created (the correspondent and
    // their company) is matched, never created again.
    expect(
      kinds["email.thread"],
      `email.thread: ${JSON.stringify(kinds["email.thread"])}`
    ).toMatchObject({
      phase: "synced",
      counts: {
        created: 2,
        byProfile: {
          mail: { created: 2 },
          person: { created: 0 },
          company: { created: 0 },
        },
      },
    });
    expect(h.upsert).toHaveBeenCalled();
    expect(links.get("google:ev1")).toBe("approved:event:ev1");
    expect(links.get("google:ev2")).toBe("approved:event:ev2");
    expect(linkUrls.get("google:ev1")).toBe(
      "https://www.google.com/calendar/event?eid=ZXYx"
    );
    expect(linkUrls.get("google:ev2")).toBe(
      "https://www.google.com/calendar/event?eid=ZXYy"
    );
    expect(links.get("email:jelle@acme-corp.io")).toBe(
      "approved:person:jelle@acme-corp.io"
    );
    expect(links.get("google:people/c1")).toBe(
      "approved:person:jelle@acme-corp.io"
    );
    expect(links.get("domain:acme-corp.io")).toBe(
      "approved:company:acme-corp.io"
    );
  });
});

describe("steady run after an approved first import", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  beforeEach(() => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
  });

  it("with no connection rule, proposes — the steady run never mints a rule itself", async () => {
    h.state.event = {
      phase: "review_ready",
      proposalId: "11111111-1111-4111-8111-111111111111",
      cursor: CURSOR,
    };
    h.proposalStatus.mockResolvedValue("approved");
    h.decision.mockResolvedValue({ verdict: "propose", source: "none" });

    await runConnectionSync({ provider: "google" });

    // Exactly one connection-level read; no re-resolve loop behind it.
    expect(
      h.decision.mock.calls.filter(
        (c) => (c[0] as { action?: string }).action === undefined
      )
    ).toHaveLength(1);
    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.submit).toHaveBeenCalledTimes(1);
  });

  it("adopts an event the approved import created (googleEventId, no link) even after it moved", async () => {
    h.state.event = { phase: "synced", cursor: CURSOR };
    h.decision.mockResolvedValue({ verdict: "auto", source: "rule" });
    // Created by the first-run approval: renamed and moved since — no title/hour match.
    h.entityRows = [
      {
        id: "existing-ev1",
        title: "Renamed meeting",
        properties: { googleEventId: "ev1", startDate: "2026-01-01T08:00:00Z" },
      },
    ];
    await runConnectionSync({ provider: "google" });
    expect(h.register).toHaveBeenCalledWith("existing-ev1", "google", "ev1");
    expect(h.register).not.toHaveBeenCalledWith(
      "existing-ev1",
      "google",
      "ev2"
    );
  });
});

describe("a personal connection's adopted record", () => {
  it("is asked again before the link is written on it: a record others read gets none", async () => {
    h.state.event = { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" };
    h.decision.mockResolvedValue({ verdict: "auto", source: "rule" });
    h.entityRows = [
      {
        id: "existing-ev1",
        title: "Renamed meeting",
        properties: { googleEventId: "ev1", startDate: "2026-01-01T08:00:00Z" },
      },
    ];
    vi.mocked(privateMatchingFor).mockResolvedValue({
      prime: async () => {},
      // The batch read earlier said it is the owner's alone ...
      classify: async (id: string | null) => (id ? "own" : "none"),
      // ... the read right at the write says others read it now.
      guardFor: () => async () => "held",
      heldRecord: async () => null,
      notOwn: async () => new Set<string>(),
      remember: () => {},
      flush: async () => {},
    } as never);
    try {
      await runConnectionSync({ provider: "google" });
    } finally {
      vi.mocked(privateMatchingFor).mockImplementation(async () => null);
    }
    expect(h.register).not.toHaveBeenCalledWith(
      "existing-ev1",
      "google",
      "ev1"
    );
  });
});

describe("getConnectionSyncStatus", () => {
  it("names the profiles each kind writes and the ones that open in the source app", async () => {
    h.toolRows = [
      {
        id: "tool-1",
        name: "google",
        workspaceId: "ws-1",
        metadata: { sync: { enabled: true, kinds: {} } },
      },
    ];
    h.toolStates = {
      "tool-1": {
        event: {
          "conn-1": { phase: "synced", lastRunAt: "2026-09-12T00:00:00.000Z" },
        },
      },
    };
    const rows = await getConnectionSyncStatus({ provider: "google" });
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          provider: "google",
          // Named by the service, never the broker (defect 6).
          sourceName: "Google",
          workspaceId: "ws-1",
          kind: "event",
          connectionId: "conn-1",
          enabled: true,
          phase: "synced",
          lastRunAt: "2026-09-12T00:00:00.000Z",
          profileSlugs: ["event", "person", "company"],
          openableProfileSlugs: ["event"],
          keepSyncing: { enabled: false, available: false },
        },
        {
          provider: "google",
          sourceName: "Google",
          workspaceId: "ws-1",
          kind: "email.thread",
          connectionId: "conn-1",
          enabled: true,
          profileSlugs: ["mail", "person", "company"],
          openableProfileSlugs: [],
          keepSyncing: { enabled: false, available: false },
        },
      ])
    );
  });

  it("reports a sync-enabled row with no live connection as not_connected per kind — no failure, no error", async () => {
    h.connections = [];
    h.toolRows = [
      {
        id: "tool-1",
        name: "google",
        metadata: { sync: { enabled: true, kinds: {} } },
      },
    ];
    const rows = await getConnectionSyncStatus({ provider: "google" });
    expect(rows.map((r) => [r.kind, r.phase, r.error, r.connectionId])).toEqual(
      [
        ["event", "not_connected", undefined, undefined],
        ["email.thread", "not_connected", undefined, undefined],
        ["contact", "not_connected", undefined, undefined],
      ]
    );
    // A pod-wide tool row (no workspace) reports null, never undefined.
    expect(rows.every((r) => r.workspaceId === null)).toBe(true);
  });
});

describe("getConnectionSyncStatus — the records inside a kind's records", () => {
  const list = (verb: string, items?: unknown) => ({
    version: 1,
    shape: "record",
    form: "declared",
    mode: "keep",
    read: {
      verb,
      collection: "items",
      pageMax: 50,
      ...(items ? { items } : {}),
    },
    record: { kind: items ? "box" : "thing", id: "id", title: "name" },
  });
  const statusOf = async (state: Record<string, unknown>) => {
    h.toolRows = [
      {
        id: "tool-1",
        name: "acme",
        workspaceId: "ws-1",
        metadata: {
          sync: {
            enabled: true,
            kinds: {
              "record.box": {
                mapping: list("list_boxes", {
                  read: {
                    verb: "list_things",
                    collection: "items",
                    pageMax: 50,
                    pageBy: "offset",
                    params: { id: "{id}", offset: "{offset}" },
                  },
                  record: { kind: "thing", id: "id", title: "name" },
                  linkType: "holds",
                  total: "total",
                }),
              },
              "record.thing": { mapping: list("list_all_things") },
            },
          },
        },
      },
    ];
    h.toolStates = {
      "tool-1": { "record.box": { "conn-1": state } },
    };
    const rows = await getConnectionSyncStatus({ provider: "acme" });
    expect(rows.find((r) => r.kind === "record.thing")).not.toHaveProperty(
      "members"
    );
    return rows.find((r) => r.kind === "record.box");
  };
  const ran = { phase: "synced", lastRunAt: "2026-09-12T00:00:00.000Z" };

  it("a kind whose members are still coming in says how far it is, beside its synced phase", async () => {
    const row = await statusOf({
      ...ran,
      members: {
        parents: {
          a: { gen: 1, done: "t", count: 40, announced: 40 },
          b: {
            gen: 1,
            read: { token: "t", gen: 1, offset: 250, seen: 250 },
            announced: 6430,
          },
        },
      },
    });
    expect(row).toMatchObject({
      phase: "synced",
      members: {
        kind: "record.thing",
        parents: { done: 1, known: 2 },
        read: 290,
        announced: 6470,
        filling: true,
        failed: 0,
      },
    });
  });

  it("one that ran and never read a member says so; one that stopped carries its reason", async () => {
    expect((await statusOf(ran))?.members).toMatchObject({
      parents: { done: 0, known: 0 },
      filling: true,
    });
    expect(
      (
        await statusOf({
          ...ran,
          members: {
            parents: { a: { gen: 0 } },
            error: "The rule holds them",
            failure: { errorClass: "validation" },
          },
        })
      )?.members
    ).toMatchObject({
      announced: null,
      filling: true,
      error: "The rule holds them",
      failure: { errorClass: "validation" },
    });
  });

  it("with every member read, nothing is filling", async () => {
    const row = await statusOf({
      ...ran,
      members: { parents: { a: { gen: 1, done: null, count: 3 } } },
    });
    expect(row?.members).toMatchObject({ filling: false, read: 3 });
  });
});

describe("first run of a connection → ONE grouped import proposal", () => {
  it("reads every kind, merges them, and files exactly one proposal", async () => {
    const res = await runConnectionSync({
      provider: "google",
      reason: "connect",
    });

    expect(h.submit).toHaveBeenCalledTimes(1);
    const input = h.submit.mock.calls[0]![0];
    expect(input.connectionSync).toEqual({
      connectionId: "conn-1",
      toolId: "tool-1",
      provider: "google",
      kinds: ["event", "email.thread", "contact"],
      keepSyncing: true,
      // Each created item names the kind that first read it (defect 1): the
      // events, their attendee and the attendee's company came with the
      // events (the contact who was also an attendee was read by the event
      // kind first); the thread's correspondent came with the mail.
      kindByRef: {
        "company:acme-corp.io": "event",
        "event:ev1": "event",
        "event:ev2": "event",
        "person:ana@acme-corp.io": "email.thread",
        "person:jelle@acme-corp.io": "event",
      },
    });
    expect(input.userId).toBe("u1");
    expect(input.workspaceId).toBe("ws-1");
    expect(h.upsert).not.toHaveBeenCalled();

    const entityOps = input.operations.filter(
      (o: { op: string }) => o.op === "create_entity"
    );
    expect(entityOps.map((o: { ref: string }) => o.ref).sort()).toEqual([
      "company:acme-corp.io",
      "event:ev1",
      "event:ev2",
      "person:ana@acme-corp.io",
      "person:jelle@acme-corp.io",
    ]);
    // The same person from an event, a second event, and a contact is ONE op,
    // carrying the contact's phone.
    const jelle = entityOps.find(
      (o: { ref: string }) => o.ref === "person:jelle@acme-corp.io"
    );
    expect(jelle.properties).toMatchObject({
      email: "jelle@acme-corp.io",
      phone: "+33612345678",
      googleContactId: "people/c1",
    });
    expect(input.operations).toEqual(
      expect.arrayContaining([
        {
          op: "create_relation",
          type: "attended_by",
          sourceRef: "event:ev1",
          targetRef: "person:jelle@acme-corp.io",
        },
        {
          op: "create_relation",
          type: "attended_by",
          sourceRef: "event:ev2",
          targetRef: "person:jelle@acme-corp.io",
        },
        {
          op: "create_relation",
          type: "works_at",
          sourceRef: "person:ana@acme-corp.io",
          targetRef: "company:acme-corp.io",
        },
      ])
    );

    expect(res.connections?.[0]?.kinds.event).toMatchObject({
      phase: "review_ready",
      proposalId: "prop-1",
      counts: { fetched: 2 },
    });
  });

  it("pages within the bound and reads as the connection owner, pinned to the connection", async () => {
    await runConnectionSync({ provider: "google" });
    const cal = callsOf("calendar_list");
    expect(cal).toHaveLength(2);
    expect(cal[0]).not.toHaveProperty("updatedMin");
    expect(cal[0]).toHaveProperty("timeMin");
    expect(cal[1]!.pageToken).toBe("cal-p2");
    expect(callsOf("gmail_list_threads")[0]!.query).toBe("newer_than:90d");
    const first = h.executeCapability.mock.calls[0]![0];
    expect(first.userId).toBe("u1");
    expect(first.connectionSelector).toEqual({ connectionId: "conn-1" });
    // Resolved through THIS connection's tool, never by bare verb name: a
    // stale same-named skill on another tool must not be able to answer.
    for (const [call] of h.executeCapability.mock.calls) {
      const c = call as { toolId?: string; requestEnableForOwner?: boolean };
      expect(c.toolId).toBe("tool-1");
      // A mirror has no one to ask: a not-enabled pack must leave the owner a
      // request to approve, not a failure with nothing in the queue.
      expect(c.requestEnableForOwner).toBe(true);
    }
  });

  it("every page read is a MIRROR read — no recall fact per page", async () => {
    await runConnectionSync({ provider: "google" });
    const calls = h.executeCapability.mock.calls.map(
      (c) => c[0] as { verbId: string; observability?: string }
    );
    // Non-vacuity: all three kinds actually read (calendar pages twice).
    expect(new Set(calls.map((c) => c.verbId))).toEqual(
      new Set(["calendar_list", "gmail_list_threads", "contacts_list"])
    );
    for (const c of calls) expect(c.observability).toBe("mirror");
  });

  it("stops at itemLimit", async () => {
    h.sync.kinds = {
      event: { itemLimit: 1 },
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    const res = await runConnectionSync({ provider: "google" });
    expect(callsOf("calendar_list")).toHaveLength(1);
    expect(res.connections?.[0]?.kinds.event).toMatchObject({
      counts: { fetched: 1 },
    });
  });

  it("stamps review_ready + cursor on every kind and emits sync-origin progress", async () => {
    await runConnectionSync({ provider: "google" });
    for (const kind of ["event", "email.thread", "contact"]) {
      expect(h.state[kind]).toMatchObject({
        phase: "review_ready",
        proposalId: "prop-1",
        leaseUntil: null,
      });
      expect(typeof h.state[kind]!.cursor).toBe("string");
    }
    expect(h.owe).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectType: "connection_sync",
        action: "progress",
        subjectId: "conn-1",
        origin: "sync",
        // Each kind folds apart (F7).
        signalPart: "event",
        delivery: "signal",
        data: expect.objectContaining({
          kind: "event",
          phase: "review_ready",
          proposalId: "prop-1",
        }),
      })
    );
  });
});

describe("while the first proposal is pending", () => {
  it("does not read or file again", async () => {
    for (const kind of ["event", "email.thread", "contact"]) {
      h.state[kind] = {
        phase: "review_ready",
        proposalId: "prop-1",
        cursor: "2026-09-01T00:00:00.000Z",
      };
    }
    h.proposalStatus.mockResolvedValue("pending");
    const res = await runConnectionSync({ provider: "google" });
    expect(h.executeCapability).not.toHaveBeenCalled();
    expect(h.submit).not.toHaveBeenCalled();
    expect(res.connections?.[0]?.kinds.event).toEqual({
      skipped: true,
      reason: "awaiting_review",
      proposalId: "prop-1",
    });
    expect(h.state.event!.leaseUntil).toBeNull();
  });
});

describe("steady run under an auto rule", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  beforeEach(() => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    h.state.event = { phase: "synced", cursor: CURSOR };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
  });

  it("upserts through EntityUpsertService with identity, url and signals — no proposal", async () => {
    await runConnectionSync({ provider: "google" });

    expect(h.decision).toHaveBeenCalledWith({
      userId: "u1",
      workspaceId: "ws-1",
      connectionId: "conn-1",
    });
    expect(h.submit).not.toHaveBeenCalled();
    expect(callsOf("calendar_list")[0]!.updatedMin).toBe(CURSOR);

    expect(h.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        profileSlug: "event",
        source: "google",
        externalId: "ev1",
        url: "https://www.google.com/calendar/event?eid=ZXYx",
        connectionId: "conn-1",
        userId: "u1",
        workspaceId: "ws-1",
        provenance: { createdByKind: "system", createdByUserId: "u1" },
      })
    );
    expect(h.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        profileSlug: "person",
        source: "email",
        externalId: "jelle@acme-corp.io",
        signals: expect.arrayContaining([
          { type: "email", value: "jelle@acme-corp.io" },
        ]),
      })
    );
    expect(h.relCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceEntityId: "id:google:ev1",
        targetEntityId: "id:email:jelle@acme-corp.io",
        type: "attended_by",
        userId: "u1",
      }),
      "u1"
    );
  });

  /** A personal connection's matching, answering what each case says. */
  const personalWith = (over: Record<string, unknown> = {}) =>
    ({
      prime: async () => {},
      classify: async (id: string | null) => (id ? "own" : "none"),
      guardFor: () => async () => "own",
      heldRecord: async () => null,
      notOwn: async () => new Set<string>(),
      remember: () => {},
      flush: async () => {},
      ...over,
    }) as never;
  afterEach(() => {
    vi.mocked(privateMatchingFor).mockImplementation(async () => null);
  });

  it("a personal connection adds no edge to a record others read by the time the edges are written", async () => {
    vi.mocked(privateMatchingFor).mockResolvedValue(
      personalWith({
        notOwn: async () => new Set(["id:email:jelle@acme-corp.io"]),
      })
    );
    await runConnectionSync({ provider: "google" });
    const touched = h.relCreate.mock.calls.map(
      (c) => c[0] as { sourceEntityId: string; targetEntityId: string }
    );
    // The edges to the held record are not written; the others still are.
    expect(touched.length).toBeGreaterThan(0);
    expect(
      touched.filter(
        (e) =>
          e.sourceEntityId === "id:email:jelle@acme-corp.io" ||
          e.targetEntityId === "id:email:jelle@acme-corp.io"
      )
    ).toEqual([]);
  });

  it("the same run, with every end still the owner's alone, adds its edges", async () => {
    vi.mocked(privateMatchingFor).mockResolvedValue(personalWith());
    await runConnectionSync({ provider: "google" });
    expect(h.relCreate).toHaveBeenCalledWith(
      expect.objectContaining({ type: "attended_by" }),
      "u1"
    );
  });

  it("each write OWES its fact in its own transaction, carrying where it came from", async () => {
    await runConnectionSync({ provider: "google" });
    const owed = h.owe.mock.calls.map((c) => c[0] as Record<string, unknown>);
    const writes = owed
      .map((fact, i) => ({ fact, tx: h.oweTx[i] }))
      // The run's own facts (its progress, its end) are no write's.
      .filter(
        ({ fact }) =>
          fact.subjectType !== "connection_sync" &&
          fact.subjectType !== "connector_sync"
      );
    // ev1, the attendee person, its company, and their two edges.
    expect(writes.length).toBe(
      h.upsert.mock.calls.length + h.relCreate.mock.calls.length
    );

    // The SAME transaction as the write, one transaction per write.
    const entityFacts = writes.filter(
      ({ fact }) => fact.subjectType === "entity"
    );
    expect(entityFacts.map(({ tx }) => tx)).toEqual(h.upsertTx);
    const edgeFacts = writes.filter(
      ({ fact }) => fact.subjectType === "relation"
    );
    expect(edgeFacts.map(({ tx }) => tx)).toEqual(h.relTx);
    expect(new Set(writes.map(({ tx }) => tx)).size).toBe(writes.length);

    const runId = (h.state.event as { runId?: string }).runId;
    expect(typeof runId).toBe("string");
    expect(owed).toContainEqual({
      subjectType: "entity",
      action: "create",
      subjectId: "id:google:ev1",
      userId: "u1",
      workspaceId: "ws-1",
      source: "sync",
      origin: "sync",
      data: {
        profileSlug: "event",
        source: "google",
        sync: {
          connectionId: "conn-1",
          kind: "event",
          runId,
          provenance: {
            source: { kind: "connection", id: "conn-1" },
            deliveryId: "ev1",
          },
          externalId: "ev1",
          externalProvider: "google",
        },
      },
      delivery: "full",
    });
    // ONE CHAIN per item: the event is the item's own record, its fact's id
    // heads the chain; the attendee extracted from it joins that chain.
    const ev1Fact = `owed-${owed.findIndex((f) => f.subjectId === "id:google:ev1") + 1}`;
    expect(owed).toContainEqual(
      expect.objectContaining({
        subjectId: "id:email:jelle@acme-corp.io",
        data: expect.objectContaining({
          sync: {
            connectionId: "conn-1",
            kind: "event",
            runId,
            provenance: {
              source: { kind: "connection", id: "conn-1" },
              deliveryId: "jelle@acme-corp.io",
            },
            // Named as its link names it (provider `email`).
            externalId: "jelle@acme-corp.io",
            externalProvider: "email",
            extractedFrom: { externalProvider: "google", externalId: "ev1" },
            chainId: ev1Fact,
          },
        }),
      })
    );
    expect(owed).toContainEqual(
      expect.objectContaining({
        subjectType: "relation",
        action: "create",
        origin: "sync",
        delivery: "full",
        // The fan-out keys the matcher reads, plus where it came from: the
        // edge joins its source entity's chain.
        data: expect.objectContaining({
          relationType: "attended_by",
          fromEntityId: "id:google:ev1",
          sync: {
            connectionId: "conn-1",
            kind: "event",
            runId,
            provenance: {
              source: { kind: "connection", id: "conn-1" },
              deliveryId: null,
            },
            chainId: ev1Fact,
          },
        }),
      })
    );
    // Each page's records land before what is extracted from them.
    const firstExtracted = h.upsert.mock.calls.findIndex(
      (c) => (c[0] as { profileSlug: string }).profileSlug !== "event"
    );
    expect(
      (h.upsert.mock.calls[0]![0] as { externalId: string }).externalId
    ).toBe("ev1");
    expect(firstExtracted).toBeGreaterThan(0);
  });

  it("a Gmail thread lands FIRST as a channel with its messages; its correspondents join the chain of the message they came from", async () => {
    h.sync.kinds = {
      event: { enabled: false },
      "email.thread": { enabled: true },
      contact: { enabled: false },
    };
    h.state = {
      "email.thread": { phase: "synced", cursor: CURSOR, recordsSince: null },
    };
    await runConnectionSync({ provider: "google" });

    // The bodies come from the full-content read of the thread let in.
    expect(callsOf("gmail_get_thread")).toEqual([
      { id: "18f2a1b3c4d5e6f7", maxChars: 50000 },
    ]);
    // The thread is the item's own record: a channel holding both messages,
    // direction from SENT, bodies joined by message id.
    expect(h.landRecord).toHaveBeenCalledTimes(1);
    const [rec, , stamp] = h.landRecord.mock.calls[0]! as [
      Record<string, unknown>,
      unknown,
      (id: string) => Record<string, unknown>,
    ];
    expect(rec).toMatchObject({
      source: "gmail",
      externalId: "18f2a1b3c4d5e6f7",
      counterparts: [{ email: "ana@acme-corp.io", name: "Ana Lima" }],
      messages: [
        {
          externalId: "m1",
          text: "Lunch on Tuesday?",
          direction: "inbound",
          sentAt: new Date(1784000000000).toISOString(),
        },
        { externalId: "m2", text: "Yes, see you", direction: "outbound" },
      ],
    });
    // Each message's fact says where it came from.
    const runId = (h.state["email.thread"] as { runId?: string }).runId;
    expect(stamp("m2")).toEqual({
      connectionId: "conn-1",
      kind: "email.thread",
      runId,
      provenance: {
        source: { kind: "connection", id: "conn-1" },
        deliveryId: "m2",
      },
      externalId: "m2",
      externalProvider: "gmail",
    });
    // It lands before anything extracted from it.
    expect(h.steps.indexOf("record-thread:18f2a1b3c4d5e6f7")).toBeLessThan(
      h.steps.findIndex((x) => x.startsWith("owe:entity."))
    );

    // Ana is extracted from the LAST message she appears in (m2), and joins
    // the chain that message's fact heads.
    const ana = h.owe.mock.calls
      .map((c) => c[0] as { subjectId?: string; data?: { sync?: unknown } })
      .find((f) => f.subjectId === "id:email:ana@acme-corp.io");
    expect(ana?.data?.sync).toMatchObject({
      kind: "email.thread",
      extractedFrom: { externalProvider: "gmail", externalId: "m2" },
      chainId: "fact:m2",
    });
    // The conversation is with one person: the channel is theirs once they landed.
    expect(h.bindRecord).toHaveBeenCalledWith(
      "ch:18f2a1b3c4d5e6f7",
      "id:email:ana@acme-corp.io",
      "u1",
      expect.objectContaining({ externalId: "18f2a1b3c4d5e6f7" })
    );
    expect(h.state["email.thread"]).toMatchObject({
      recordsSince: null,
      counts: { records: { channels: 1, messages: 2 } },
    });
  });

  it("a message recorded by an earlier run owes no new fact: what is extracted from it carries no chain", async () => {
    h.sync.kinds = {
      event: { enabled: false },
      "email.thread": { enabled: true },
      contact: { enabled: false },
    };
    h.state = {
      "email.thread": { phase: "synced", cursor: CURSOR, recordsSince: null },
    };
    h.landRecord.mockResolvedValue({
      channelId: "ch:18f2a1b3c4d5e6f7",
      bound: true,
      factIds: new Map(),
      recorded: 0,
    });
    await runConnectionSync({ provider: "google" });
    const ana = h.owe.mock.calls
      .map((c) => c[0] as { subjectId?: string; data?: { sync?: unknown } })
      .find((f) => f.subjectId === "id:email:ana@acme-corp.io");
    expect(ana?.data?.sync).toMatchObject({
      extractedFrom: { externalProvider: "gmail", externalId: "m2" },
      chainId: null,
    });
    // A channel a person already holds is never re-bound.
    expect(h.bindRecord).not.toHaveBeenCalled();
  });

  it("each message whose body was read is ALSO its own mail record: landed by the same door, extracted from its message, its fact joins that message's chain", async () => {
    h.sync.kinds = {
      event: { enabled: false },
      "email.thread": { enabled: true },
      contact: { enabled: false },
    };
    h.state = {
      "email.thread": { phase: "synced", cursor: CURSOR, recordsSince: null },
    };
    await runConnectionSync({ provider: "google" });

    const mails = h.upsert.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter((i) => i.profileSlug === "mail");
    expect(mails.map((i) => [i.source, i.externalId])).toEqual([
      ["gmail", "m1"],
      ["gmail", "m2"],
    ]);
    expect(mails[0]).toMatchObject({
      connectionId: "conn-1",
      userId: "u1",
      properties: {
        body: "Lunch on Tuesday?",
        from: "ana@acme-corp.io",
        fromName: "Ana Lima",
        provider: "gmail",
        externalId: "m1",
        threadId: "18f2a1b3c4d5e6f7",
        direction: "inbound",
        sentAt: new Date(1784000000000).toISOString(),
      },
    });
    const fact = h.owe.mock.calls
      .map((c) => c[0] as { subjectId?: string })
      .find((f) => f.subjectId === "id:gmail:m1");
    expect(fact).toMatchObject({
      subjectType: "entity",
      action: "create",
      delivery: "full",
      data: {
        profileSlug: "mail",
        sync: {
          kind: "email.thread",
          extractedFrom: { externalProvider: "gmail", externalId: "m1" },
          chainId: "fact:m1",
          provenance: {
            source: { kind: "connection", id: "conn-1" },
            deliveryId: "m1",
          },
        },
      },
    });
  });

  describe("a re-read of a mail record already in the pod", () => {
    const m1 = {
      body: "Lunch on Tuesday?",
      from: "ana@acme-corp.io",
      fromName: "Ana Lima",
      provider: "gmail",
      externalId: "m1",
      threadId: "18f2a1b3c4d5e6f7",
      direction: "inbound",
      sentAt: new Date(1784000000000).toISOString(),
    };
    beforeEach(() => {
      h.sync.kinds = {
        event: { enabled: false },
        "email.thread": { enabled: true },
        contact: { enabled: false },
      };
      h.state = {
        "email.thread": {
          phase: "synced",
          cursor: CURSOR,
          recordsSince: null,
        },
      };
      h.decision.mockResolvedValue({
        verdict: "auto",
        source: "rule",
        ruleId: "r1",
      });
      // m1 is found by its own link (no second record); m2 is new.
      h.upsert.mockImplementation(
        async (input: { source: string; externalId: string }) =>
          input.externalId === "m1"
            ? {
                entity: { id: "existing-m1" },
                action: "updated",
                changed: false,
              }
            : {
                entity: { id: `id:${input.source}:${input.externalId}` },
                action: "created",
              }
      );
    });
    const factsOf = (id: string) =>
      h.owe.mock.calls
        .map((c) => c[0] as { subjectId?: string; action?: string })
        .filter((f) => f.subjectId === id);

    it("refreshes a changed text through the landing's transaction, under the update verdict, and owes the update there", async () => {
      h.storedProps = { ...m1, body: "Lunch on Monday?" };
      h.storedTitle = "(no subject)";
      await runConnectionSync({ provider: "google" });
      expect(h.dbUpdate).toHaveBeenCalledTimes(1);
      expect(factsOf("existing-m1")).toEqual([
        expect.objectContaining({
          subjectType: "entity",
          action: "update",
          data: expect.objectContaining({ profileSlug: "mail" }),
        }),
      ]);
      // No second record, no create fact for it.
      expect(factsOf("id:gmail:m1")).toEqual([]);
    });

    it("writes nothing and owes nothing when the record already says the same", async () => {
      h.storedProps = { ...m1 };
      h.storedTitle = "(no subject)";
      await runConnectionSync({ provider: "google" });
      expect(h.dbUpdate).not.toHaveBeenCalled();
      expect(factsOf("existing-m1")).toEqual([]);
    });

    it("does not refresh when the rule does not auto-approve the update", async () => {
      h.decision.mockImplementation(
        async (input: { subjectType?: string; action?: string }) =>
          input.action === "update"
            ? { verdict: "propose", source: "rule", ruleId: "r2" }
            : { verdict: "auto", source: "rule", ruleId: "r1" }
      );
      h.storedProps = { ...m1, body: "Lunch on Monday?" };
      await runConnectionSync({ provider: "google" });
      expect(h.dbUpdate).not.toHaveBeenCalled();
      expect(factsOf("existing-m1")).toEqual([]);
    });
  });

  it("logs each write under its owed id AFTER the commit, then dispatches it", async () => {
    await runConnectionSync({ provider: "google" });
    const ev1 = h.owe.mock.calls.findIndex(
      (c) => (c[0] as { subjectId?: string }).subjectId === "id:google:ev1"
    );
    const id = `owed-${ev1 + 1}`;
    const at = h.steps.indexOf(`owe:entity.create:${id}`);
    expect(at).toBeGreaterThan(0);
    const tx = h.steps[at - 1]!.slice("tx:".length);
    expect(h.steps.slice(at - 1, at + 4)).toEqual([
      `tx:${tx}`,
      `owe:entity.create:${id}`,
      `commit:${tx}`,
      `record:${id}`,
      `dispatch:${id}`,
    ]);
    // ONE `events` row per created record and edge: the repository's echo,
    // under the owed id, with what the log row used to carry. No second row.
    const echoes = h.append.mock.calls.map(
      (c) => c[0] as Record<string, unknown>
    );
    expect(echoes.filter((e) => e.subjectId === "id:google:ev1")).toEqual([
      expect.objectContaining({
        type: "entity.create.completed",
        workspaceId: "ws-1",
        source: "sync",
        id,
        timestamp: new Date("2026-09-12T08:00:00.000Z"),
        data: expect.objectContaining({
          profileSlug: "event",
          source: "google",
          sync: expect.objectContaining({ connectionId: "conn-1" }),
        }),
      }),
    ]);
    expect(echoes).toContainEqual(
      expect.objectContaining({
        type: "relation.create.completed",
        workspaceId: "ws-1",
        source: "sync",
        id: expect.stringMatching(/^owed-/),
        data: expect.objectContaining({
          type: "attended_by",
          relationType: "attended_by",
          sourceEntityId: "id:google:ev1",
          fromEntityId: "id:google:ev1",
          toEntityId: expect.any(String),
          targetEntityId: expect.any(String),
          source: "google",
          sync: expect.objectContaining({ connectionId: "conn-1" }),
        }),
      })
    );
    expect(echoes.map((e) => e.id)).not.toContain("repo-echo");
    expect(h.log).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "create", phase: "completed" })
    );
    // Every write's fact is dispatched (progress is a signal).
    for (const c of h.owe.mock.calls.filter(
      (c) => (c[0] as { delivery: string }).delivery !== "signal"
    )) {
      const i = h.owe.mock.calls.indexOf(c);
      expect(h.dispatched).toContain(`owed-${i + 1}`);
    }
  });

  it("a write whose fact cannot be owed fails the run: never a write without its event", async () => {
    h.failOwe = "create";
    const res = await runConnectionSync({ provider: "google" });
    expect(res.connections?.[0]?.kinds.event).toMatchObject({
      phase: "failed",
      error: "outbox insert failed",
    });
    expect(h.log).not.toHaveBeenCalledWith(
      expect.objectContaining({ subjectType: "entity" })
    );
    expect(h.append).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "entity.create.completed" })
    );
  });

  it("a write's repository notices (event bus, realtime, the attach fan-out) wait for its commit: one that rolls back announces nothing", async () => {
    // The upserter's and the relation repository's own announcements go
    // through the held-notice door (`emitCompleted`, `insertOwingAttach`).
    const { sendOrHoldNotice } =
      await vi.importActual<typeof import("@synap/database")>(
        "@synap/database"
      );
    h.upsert.mockImplementation(
      async (input: { source: string; externalId: string }) => {
        await sendOrHoldNotice(async () => {
          h.steps.push(`notice:entity:${input.externalId}`);
        });
        return {
          entity: { id: `id:${input.source}:${input.externalId}` },
          action: "created",
        };
      }
    );
    h.relCreate.mockImplementation(async () => {
      await sendOrHoldNotice(async () => {
        h.steps.push("notice:relation");
      });
      return { id: "rel" };
    });

    await runConnectionSync({ provider: "google" });
    const notices = h.steps.filter((s) => s.startsWith("notice:"));
    expect(notices).toContain("notice:entity:ev1");
    expect(notices).toContain("notice:relation");
    // Never while a write's transaction is open: each after its commit.
    let open: string | null = null;
    for (const step of h.steps) {
      if (step.startsWith("tx:")) open = step.slice(3);
      else if (step === `commit:${open}`) open = null;
      else if (step.startsWith("notice:"))
        expect({ step, open }).toEqual({ step, open: null });
    }

    // The same write whose event cannot be owed rolls back: no notice.
    h.steps = [];
    h.failOwe = "create";
    await runConnectionSync({ provider: "google" });
    expect(h.steps.some((s) => s.startsWith("tx:"))).toBe(true);
    expect(h.steps.filter((s) => s.startsWith("notice:"))).toEqual([]);
  });

  it("a synced meeting's attendee edge reaches the last-spoke rule (the seam: this producer's fan-out → the REAL queue gate)", async () => {
    await runConnectionSync({ provider: "google" });
    const relationWrites = h.owe.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter(
        (o) =>
          o.subjectType === "relation" &&
          o.action === "create" &&
          (o.data as { relationType?: string }).relationType === "attended_by"
      );
    expect(relationWrites.length).toBeGreaterThan(0);
    const { someRuleHearsFact } =
      await import("@synap/jobs/utils/reactions.js");
    // The delivery fans the fact's `data` out as the payload's data.
    for (const o of relationWrites) {
      expect(
        someRuleHearsFact({
          type: "relation.create.completed",
          data: o.data as Record<string, unknown>,
        })
      ).toBe(true);
    }
  });

  it("gates each write on ITS action: a refresh the rule does not auto-approve is not written", async () => {
    h.decision.mockImplementation(
      async (input: { subjectType?: string; action?: string }) =>
        input.subjectType === "entity" && input.action === "update"
          ? {
              verdict: "propose",
              source: "rule",
              ruleId: "r1",
              reason: "floor",
            }
          : { verdict: "auto", source: "rule", ruleId: "r1" }
    );
    // ev1 already exists (created by the approved import) → a matched event.
    h.entityRows = [
      {
        id: "existing-ev1",
        title: "Acme sync",
        properties: { googleEventId: "ev1", startDate: "2026-09-01T10:00:00Z" },
      },
    ];
    h.upsert.mockImplementation(
      async (input: { source: string; externalId: string }) =>
        input.externalId === "ev1"
          ? { entity: { id: "existing-ev1" }, action: "updated" }
          : {
              entity: { id: `id:${input.source}:${input.externalId}` },
              action: "created",
            }
    );

    const res = await runConnectionSync({ provider: "google" });

    expect(h.decision).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectType: "entity",
        action: "update",
        connectionId: "conn-1",
      })
    );
    expect(h.dbUpdate).not.toHaveBeenCalled();
    expect(h.log).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "update" })
    );
    expect(res.connections?.[0]?.kinds.event).toMatchObject({
      phase: "synced",
    });
    const counts = (
      res.connections![0]!.kinds.event as {
        counts: { skipped: number; skippedBy?: Record<string, number> };
      }
    ).counts;
    expect(counts.skipped).toBeGreaterThanOrEqual(1);
    // Counted under its cause (founder decision "Skipped items in the feed").
    expect(counts.skippedBy).toMatchObject({ refresh_not_approved: 1 });

    // The merge is RECORDED: a logged fact, owed in the upsert's transaction,
    // never logged or fanned out beside it (no field changed).
    const i = h.owe.mock.calls.findIndex(
      (c) => (c[0] as { subjectId?: string }).subjectId === "existing-ev1"
    );
    expect(h.owe.mock.calls[i]![0]).toEqual({
      subjectType: "entity",
      action: "match",
      subjectId: "existing-ev1",
      userId: "u1",
      workspaceId: "ws-1",
      source: "sync",
      origin: "sync",
      data: {
        profileSlug: "event",
        source: "google",
        sync: expect.objectContaining({
          connectionId: "conn-1",
          kind: "event",
          externalId: "ev1",
          externalProvider: "google",
          match: "link",
        }),
      },
      delivery: "log",
    });
    expect(h.oweTx[i]).toBe(
      h.upsertTx[
        h.upsert.mock.calls.findIndex(
          (c) => (c[0] as { externalId: string }).externalId === "ev1"
        )
      ]
    );
    expect(h.log).not.toHaveBeenCalledWith(
      expect.objectContaining({ subjectId: "existing-ev1" })
    );
    expect(h.dispatched).toContain(`owed-${i + 1}`);
  });

  it("a refresh the rule allows writes through the upsert's transaction and owes the update there", async () => {
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    h.upsert.mockImplementation(
      async (input: { source: string; externalId: string }) =>
        input.externalId === "ev1"
          ? { entity: { id: "existing-ev1" }, action: "matched" }
          : {
              entity: { id: `id:${input.source}:${input.externalId}` },
              action: "created",
            }
    );

    await runConnectionSync({ provider: "google" });

    const u = h.upsert.mock.calls.findIndex(
      (c) => (c[0] as { externalId: string }).externalId === "ev1"
    );
    const tx = h.upsertTx[u] as { id: string };
    expect(h.dbUpdate).toHaveBeenCalledTimes(1);
    const i = h.owe.mock.calls.findIndex(
      (c) => (c[0] as { subjectId?: string }).subjectId === "existing-ev1"
    );
    expect(h.owe.mock.calls[i]![0]).toMatchObject({
      subjectType: "entity",
      action: "update",
      origin: "sync",
      delivery: "full",
      data: {
        sync: expect.objectContaining({ externalId: "ev1", match: "identity" }),
      },
    });
    expect(h.oweTx[i]).toBe(tx);
    expect(h.log).toHaveBeenCalledWith(
      expect.objectContaining({
        subjectType: "entity",
        action: "update",
        subjectId: "existing-ev1",
        id: `owed-${i + 1}`,
      })
    );
  });

  it("a CREATE the rule does not auto-approve is filed for review, never written", async () => {
    h.decision.mockImplementation(
      async (input: { subjectType?: string; action?: string }) =>
        input.subjectType === "entity" && input.action === "create"
          ? {
              verdict: "propose",
              source: "rule",
              ruleId: "r1",
              reason: "floor",
            }
          : { verdict: "auto", source: "rule", ruleId: "r1" }
    );

    const res = await runConnectionSync({ provider: "google" });

    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.relCreate).not.toHaveBeenCalled();
    expect(h.submit).toHaveBeenCalled();
    const input = h.submit.mock.calls[0]![0];
    expect(input.connectionSync).toMatchObject({
      kinds: ["event"],
      keepSyncing: false,
    });
    expect(
      input.operations
        .filter((o: { op: string }) => o.op === "create_entity")
        .map((o: { ref: string }) => o.ref)
    ).toEqual(
      expect.arrayContaining(["event:ev1", "person:jelle@acme-corp.io"])
    );
    expect(res.connections?.[0]?.kinds.event).toMatchObject({
      phase: "review_ready",
      proposalId: "prop-1",
    });
  });

  it("completes with a new cursor and no pending page", async () => {
    await runConnectionSync({ provider: "google" });
    expect(h.state.event).toMatchObject({
      phase: "synced",
      pageToken: null,
      leaseUntil: null,
    });
    expect(h.state.event!.cursor).not.toBe(CURSOR);
  });

  it("RESUMES an interrupted run from its checkpointed page and keeps its window", async () => {
    const STARTED = "2026-09-12T08:00:00.000Z";
    h.state.event = {
      phase: "failed",
      cursor: CURSOR,
      runStartedAt: STARTED,
      pageToken: JSON.stringify({ calendar: 0, token: "cal-p2" }),
      counts: { fetched: 1, created: 3, merged: 0, skipped: 0 },
      runId: "run-earlier",
    };
    await runConnectionSync({ provider: "google" });
    const cal = callsOf("calendar_list");
    expect(cal).toHaveLength(1);
    expect(cal[0]!.pageToken).toBe("cal-p2");
    expect(cal[0]!.updatedMin).toBe(CURSOR);
    expect(h.state.event).toMatchObject({
      phase: "synced",
      cursor: STARTED,
      counts: { fetched: 2 },
      // The resumed read is the same run: its writes carry its id.
      runId: "run-earlier",
    });
    const runIds = h.owe.mock.calls
      .map((c) => (c[0] as { data?: { sync?: { runId?: string } } }).data)
      .filter((d) => d?.sync)
      .map((d) => d!.sync!.runId);
    expect(runIds.length).toBeGreaterThan(0);
    expect(new Set(runIds)).toEqual(new Set(["run-earlier"]));
  });

  it("a run that does not resume a page is a new run, with a new id", async () => {
    h.state.event = { phase: "synced", cursor: CURSOR, runId: "run-earlier" };
    await runConnectionSync({ provider: "google" });
    const runId = (h.state.event as { runId?: string }).runId;
    expect(runId).toMatch(/^[0-9a-f-]{36}$/);
    expect(runId).not.toBe("run-earlier");
  });

  it("a mid-run failure records the error and checkpoints the next page", async () => {
    scriptVerbs({
      calendar_list: (p) =>
        p.pageToken === "cal-p2"
          ? {
              kind: "error",
              message: "invalid_grant: Token has been expired or revoked.",
            }
          : run(CAL_PAGE_1),
    });
    const res = await runConnectionSync({ provider: "google" });
    expect(res.connections?.[0]?.kinds.event).toMatchObject({
      phase: "failed",
      error: "invalid_grant: Token has been expired or revoked.",
    });
    expect(h.state.event).toMatchObject({
      phase: "failed",
      cursor: CURSOR,
      pageToken: JSON.stringify({ calendar: 0, token: "cal-p2" }),
      leaseUntil: null,
    });
    expect(h.notify).toHaveBeenCalledWith(
      expect.objectContaining({ connectorKey: "google", userId: "u1" })
    );
  });
});

describe("a failed kind carries its CLASS, and the operator hears of it once", () => {
  const ENABLE = {
    kind: "enable",
    hint: "Turn on Nango — Google Workspace",
    url: "https://pod.test/open/capability/cap-1",
  };
  const onlyEvents = () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
  };

  it("a gate refusal is `permission` with the enable link — persisted, returned, and on the completion fact", async () => {
    onlyEvents();
    scriptVerbs({
      calendar_list: () => ({
        kind: "deny",
        reason: "This capability is installed but not yet enabled.",
        enable: ENABLE,
        enableProposal: { status: "proposed", proposalId: "enable-req-1" },
      }),
    });
    const res = await runConnectionSync({ provider: "google" });
    const failure = {
      errorClass: "permission",
      next: ENABLE,
      enableProposalId: "enable-req-1",
    };
    expect(res.connections?.[0]?.kinds.event).toMatchObject({
      phase: "failed",
      failure,
    });
    expect(h.state.event).toMatchObject({ phase: "failed", failure });
    const done = h.owe.mock.calls
      .map((c) => c[0] as { subjectType: string; data: unknown })
      .find((r) => r.subjectType === "connector_sync");
    expect(done!.data).toMatchObject({
      syncStatus: "error",
      failures: {
        event: {
          error: "This capability is installed but not yet enabled.",
          errorClass: "permission",
        },
      },
    });
    // Not an account problem: no reconnect nudge.
    expect(h.notify).not.toHaveBeenCalled();
  });

  it("the executor's own errorClass wins; an unclassified auth-shaped message falls to `auth`", async () => {
    onlyEvents();
    scriptVerbs({
      calendar_list: () => ({
        kind: "error",
        message: "boom",
        errorClass: "transient",
      }),
    });
    await runConnectionSync({ provider: "google" });
    expect(h.state.event).toMatchObject({
      failure: { errorClass: "transient" },
    });

    h.state = {};
    scriptVerbs({
      calendar_list: () => ({
        kind: "error",
        message: "invalid_grant: Token has been expired or revoked.",
      }),
    });
    await runConnectionSync({ provider: "google" });
    expect(h.state.event).toMatchObject({ failure: { errorClass: "auth" } });
  });

  it("a later success clears the class with the error — a failure never outlives its error", async () => {
    onlyEvents();
    h.state.event = {
      phase: "failed",
      error: "old",
      failure: { errorClass: "permission", next: ENABLE },
    };
    await runConnectionSync({ provider: "google" });
    expect(h.state.event).toMatchObject({ error: null, failure: null });
  });

  it("reports a NEW failure to the operator once — not again when the next tick hits the same wall", async () => {
    onlyEvents();
    const deny = () => ({
      kind: "deny",
      reason: "This capability is installed but not yet enabled.",
      enable: ENABLE,
    });
    scriptVerbs({ calendar_list: deny });
    await runConnectionSync({ provider: "google" });
    expect(h.report).toHaveBeenCalledTimes(1);
    expect(h.report).toHaveBeenCalledWith({
      provider: "google",
      kind: "event",
      connectionId: "conn-1",
      errorClass: "permission",
      message: "This capability is installed but not yet enabled.",
    });

    // Next cron tick, same failure: one incident, not two.
    await runConnectionSync({ provider: "google" });
    expect(h.report).toHaveBeenCalledTimes(1);

    // The failure changes: that IS news.
    scriptVerbs({
      calendar_list: () => ({
        kind: "error",
        message: "quota",
        errorClass: "provider",
      }),
    });
    await runConnectionSync({ provider: "google" });
    expect(h.report).toHaveBeenCalledTimes(2);
    expect(h.report.mock.calls[1]![0]).toMatchObject({
      errorClass: "provider",
    });
  });

  it("an undelivered report never turns the run into a crash", async () => {
    onlyEvents();
    h.report.mockRejectedValue(new Error("CP down"));
    scriptVerbs({ calendar_list: () => ({ kind: "error", message: "boom" }) });
    const res = await runConnectionSync({ provider: "google" });
    expect(res.connections?.[0]?.kinds.event).toMatchObject({
      phase: "failed",
    });
  });

  it("status exposes the class and fix link on a failed row, and nothing on a healthy one", async () => {
    h.toolRows = [
      {
        id: "tool-1",
        name: "google",
        workspaceId: null,
        metadata: { sync: { enabled: true, kinds: {} } },
      },
    ];
    h.toolStates = {
      "tool-1": {
        event: {
          "conn-1": {
            phase: "failed",
            error: "not enabled",
            failure: {
              errorClass: "permission",
              next: ENABLE,
              enableProposalId: "enable-req-1",
            },
          },
        },
        contact: {
          // A stale class with no error must never be shown.
          "conn-1": { phase: "synced", failure: { errorClass: "auth" } },
        },
      },
    };
    const rows = await getConnectionSyncStatus({ provider: "google" });
    const byKind = new Map(rows.map((r) => [r.kind, r]));
    expect(byKind.get("event")!.failure).toEqual({
      errorClass: "permission",
      next: ENABLE,
      enableProposalId: "enable-req-1",
    });
    expect(byKind.get("contact")!.failure).toBeUndefined();
  });
});

describe("steady run with no auto rule", () => {
  it("files a grouped proposal that does NOT re-arm keepSyncing", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    h.state.event = { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" };
    h.decision.mockResolvedValue({ verdict: "propose", source: "none" });
    // An import of this connection was approved before: the person already
    // answered, and may have turned automatic syncing off since.
    h.findApproved.mockResolvedValue({ id: "prop-approved" });
    await runConnectionSync({ provider: "google" });
    expect(h.upsert).not.toHaveBeenCalled();
    expect(h.submit).toHaveBeenCalledTimes(1);
    const filed = h.submit.mock.calls[0]![0];
    expect(filed.connectionSync).toEqual({
      connectionId: "conn-1",
      toolId: "tool-1",
      provider: "google",
      kinds: ["event"],
      keepSyncing: false,
      kindByRef: expect.any(Object),
    });
    // Every created item names the kind that read it.
    const refs = filed.operations
      .filter((o: { op: string }) => o.op === "create_entity")
      .map((o: { ref: string }) => o.ref);
    expect(refs.length).toBeGreaterThan(0);
    expect(Object.keys(filed.connectionSync.kindByRef).sort()).toEqual(
      [...refs].sort()
    );
    expect(new Set(Object.values(filed.connectionSync.kindByRef))).toEqual(
      new Set(["event"])
    );
  });

  it("an empty first import approved nothing: the next import still asks to keep syncing", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    // The first import found nothing new and filed nothing (synced, cursor
    // moved); nothing was ever approved for this connection.
    h.state.event = { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" };
    h.decision.mockResolvedValue({ verdict: "propose", source: "none" });
    h.findApproved.mockResolvedValue(null);
    await runConnectionSync({ provider: "google" });
    expect(h.submit).toHaveBeenCalledTimes(1);
    expect(h.submit.mock.calls[0]![0].connectionSync).toMatchObject({
      kinds: ["event"],
      keepSyncing: true,
    });
  });
});

describe("enqueueConnectionSync", () => {
  it("sends one debounced job per provider + connection", async () => {
    await enqueueConnectionSync({
      provider: "google",
      connectionId: "conn-1",
      reason: "webhook",
    });
    expect(h.send).toHaveBeenCalledWith(
      "connection-sync-run",
      { provider: "google", connectionId: "conn-1", reason: "webhook" },
      { singletonKey: "google:conn-1", singletonSeconds: 30 }
    );
  });

  it("names the SAME queue the jobs worker creates", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const worker = readFileSync(
      join(
        here,
        "..",
        "..",
        "..",
        "..",
        "jobs",
        "src",
        "workers",
        "connection-sync-run.ts"
      ),
      "utf8"
    );
    const m = worker.match(
      /export const CONNECTION_SYNC_RUN_QUEUE = "([^"]+)"/
    );
    expect(
      m,
      "jobs worker queue constant not found — the scan broke"
    ).not.toBeNull();
    expect(CONNECTION_SYNC_QUEUE).toBe(m![1]);
  });

  it("persists `fetching` per enabled kind at enqueue, keeping a kind held on a pending review", async () => {
    h.send.mockResolvedValue("job-1");
    const held = { phase: "review_ready", proposalId: "prop-9" };
    h.sync.kinds = { contact: { enabled: false } };
    h.state.event = { ...held };
    h.state["email.thread"] = { phase: "failed", error: "old" };
    h.proposalStatus.mockResolvedValue(ProposalStatus.PENDING);

    const result = await enqueueConnectionSync({
      provider: "google",
      connectionId: "conn-1",
      reason: "connect",
    });

    expect(result).toEqual({ queued: true, jobId: "job-1" });
    expect(h.state["email.thread"]).toMatchObject({
      phase: "fetching",
      error: null,
    });
    expect(h.state.event).toEqual(held);
    expect(h.state.contact).toBeUndefined();
  });

  it("a deduped send (the window already holds a job) reports NOT queued and gives each kind back the phase it had", async () => {
    h.sync.kinds = { contact: { enabled: false } };
    h.state.event = {
      phase: "failed",
      error: "old",
      lastRunAt: "2026-09-12T00:00:00.000Z",
    };
    h.send.mockResolvedValue(null);
    const result = await enqueueConnectionSync({
      provider: "google",
      connectionId: "conn-1",
      reason: "manual",
    });
    expect(result).toEqual({ queued: false, reason: "debounced" });
    expect(h.state.event).toMatchObject({ phase: "failed", error: "old" });
    // A kind that had never run is back to no phase, not stuck on `fetching`.
    expect(h.state["email.thread"]?.phase ?? null).toBeNull();
  });

  it("a run that finishes while the job is being sent keeps its terminal phase — the queued mark never lands after it", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    h.send.mockImplementation(async () => {
      // The worker picks the job up and finishes before send() returns.
      h.state.event = {
        ...(h.state.event ?? {}),
        phase: "synced",
        error: null,
        lastRunAt: "2026-09-13T18:00:00.000Z",
        leaseUntil: null,
      };
      return "job-1";
    });
    const result = await enqueueConnectionSync({
      provider: "google",
      connectionId: "conn-1",
      reason: "connect",
    });
    expect(result).toEqual({ queued: true, jobId: "job-1" });
    expect(h.state.event).toMatchObject({ phase: "synced" });
  });

  it("a debounced send never undoes a phase a run wrote after the mark", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    h.state.event = { phase: "failed", error: "old" };
    h.send.mockImplementation(async () => {
      // The job already in the window finishes during this send.
      h.state.event = {
        ...(h.state.event ?? {}),
        phase: "synced",
        error: null,
        lastRunAt: "2026-09-13T18:00:00.000Z",
      };
      return null;
    });
    await enqueueConnectionSync({
      provider: "google",
      connectionId: "conn-1",
      reason: "webhook",
    });
    expect(h.state.event).toMatchObject({ phase: "synced", error: null });
  });
});

describe("getConnectionSyncStatus — userId filter", () => {
  it("keeps the user's own connections and rows naming none; drops another member's connection", async () => {
    h.connections = [
      { id: "conn-1", userId: "u1" },
      { id: "conn-2", userId: "u2" },
    ];
    h.owned = new Set(["conn-1"]);
    h.toolRows = [
      {
        id: "tool-1",
        name: "google",
        workspaceId: "ws-1",
        metadata: { sync: { enabled: true, kinds: {} } },
      },
      { id: "tool-2", name: "google", workspaceId: "ws-2", metadata: {} },
    ];

    const all = await getConnectionSyncStatus({ provider: "google" });
    expect(all.filter((r) => r.connectionId === "conn-2")).toHaveLength(3);

    const mine = await getConnectionSyncStatus({
      provider: "google",
      userId: "u1",
    });
    expect(mine.filter((r) => r.connectionId === "conn-1")).toHaveLength(3);
    expect(mine.some((r) => r.connectionId === "conn-2")).toBe(false);
    expect(
      mine.filter((r) => !r.connectionId).map((r) => r.workspaceId)
    ).toEqual(["ws-2", "ws-2", "ws-2"]);
  });
});

describe("getConnectionSyncStatus — keepSyncing, computed server-side", () => {
  const googleRow = (workspaceId: string | null) => ({
    id: `tool-${workspaceId ?? "pod"}`,
    name: "google",
    workspaceId,
    metadata: { sync: { enabled: true, kinds: {} } },
  });

  it("an auto rule is ON and names the rule — one rule read per connection × scope", async () => {
    h.toolRows = [googleRow("ws-1")];
    h.decision.mockResolvedValue({
      verdict: "auto",
      ruleId: "rule-auto",
      source: "rule",
    });
    const rows = await getConnectionSyncStatus({ provider: "google" });
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r.keepSyncing).toEqual({
        enabled: true,
        ruleId: "rule-auto",
        available: false,
      });
    }
    expect(h.decision).toHaveBeenCalledTimes(1);
    expect(h.decision).toHaveBeenCalledWith({
      userId: "u1",
      workspaceId: "ws-1",
      connectionId: "conn-1",
    });
  });

  it("each row asks under ITS workspace: a workspace propose rule outranks a pod auto rule", async () => {
    h.toolRows = [googleRow("ws-1"), googleRow(null)];
    // The precedence itself belongs to the resolver (connection-governance.test.ts);
    // what this pins is that a row resolves under its own scope, not the pod's.
    h.decision.mockImplementation(
      async ({ workspaceId }: { workspaceId: string | null }) =>
        workspaceId === "ws-1"
          ? { verdict: "propose", ruleId: "rule-ws-propose", source: "rule" }
          : { verdict: "auto", ruleId: "rule-pod-auto", source: "rule" }
    );
    const rows = await getConnectionSyncStatus({ provider: "google" });
    const inWorkspace = rows.filter((r) => r.workspaceId === "ws-1");
    const podWide = rows.filter((r) => r.workspaceId === null);
    expect(inWorkspace).toHaveLength(3);
    expect(podWide).toHaveLength(3);
    for (const r of inWorkspace) {
      expect(r.keepSyncing).toEqual({
        enabled: false,
        ruleId: "rule-ws-propose",
        available: false,
      });
    }
    for (const r of podWide) {
      expect(r.keepSyncing).toEqual({
        enabled: true,
        ruleId: "rule-pod-auto",
        available: false,
      });
    }
  });

  it("available only once the connection has an approved first import — one lookup per connection", async () => {
    h.toolRows = [googleRow("ws-1"), googleRow(null)];
    h.findApproved.mockResolvedValue({ id: "prop-approved" });
    const rows = await getConnectionSyncStatus({ provider: "google" });
    expect(rows).toHaveLength(6);
    for (const r of rows)
      expect(r.keepSyncing).toEqual({ enabled: false, available: true });
    expect(h.findApproved).toHaveBeenCalledTimes(1);
    expect(h.findApproved).toHaveBeenCalledWith("conn-1");
  });

  it("no rule is OFF; a row naming no live connection is OFF and unavailable without any read", async () => {
    h.toolRows = [
      googleRow("ws-1"),
      { id: "tool-2", name: "google", workspaceId: "ws-2", metadata: {} },
    ];
    const rows = await getConnectionSyncStatus({ provider: "google" });
    expect(rows).toHaveLength(6);
    for (const r of rows)
      expect(r.keepSyncing).toEqual({ enabled: false, available: false });
    expect(h.decision).toHaveBeenCalledTimes(1);
    expect(h.findApproved).toHaveBeenCalledTimes(1);
  });
});

describe("first-import consent on the proposal the user reviews", () => {
  it("consent rides on data.connectionSync only — the summary never repeats it", async () => {
    await runConnectionSync({ provider: "google", reason: "connect" });
    expect(h.submit).toHaveBeenCalledTimes(1);
    const input = h.submit.mock.calls[0]![0];
    expect(input.connectionSync.keepSyncing).toBe(true);
    // Non-vacuity: this IS the first-import summary.
    expect(input.summary).toContain("(first Google sync, last 90 days)");
    expect(input.summary).not.toContain("syncing automatically");
    expect(input.summary).not.toContain("Approving");
    expect(input.summary).not.toContain("Settings → Connections");
  });

  it("a steady review (keepSyncing false) never claims approval turns automatic syncing on", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    h.state.event = { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" };
    // A steady run after the first import was approved: consent was asked
    // then. (With NO import ever approved, an empty first import that filed
    // nothing, the next review still asks: Sources wave 9783abbc, A7.)
    h.findApproved.mockResolvedValue({ id: "prop-approved" });
    await runConnectionSync({ provider: "google" });
    expect(h.submit).toHaveBeenCalledTimes(1);
    expect(h.submit.mock.calls[0]![0].connectionSync.keepSyncing).toBe(false);
    expect(h.submit.mock.calls[0]![0].summary).not.toContain(
      "syncing automatically"
    );
  });
});

describe("the first import's events: one entity per event (title + start)", () => {
  // Two calendar records of ONE train (same title, same start), and a
  // recurring all-day event on two dates (same title, other dates).
  const at = { dateTime: "2026-10-07T20:50:00+02:00" };
  async function firstImport() {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    scriptVerbs({
      calendar_list: () =>
        run({
          calendarId: "primary",
          count: 4,
          nextPageToken: null,
          events: [
            {
              id: "tr1",
              summary: "Train to Paris",
              start: at,
              attendees: [{ email: "a@gmail.com" }],
            },
            {
              id: "tr2",
              summary: "Train to  paris",
              start: at,
              attendees: [{ email: "b@gmail.com" }],
            },
            { id: "lv1", summary: "Laver", start: { date: "2026-08-02" } },
            { id: "lv2", summary: "Laver", start: { date: "2026-08-09" } },
          ],
        }),
    });
    // a@gmail.com is already in the pod: its op links, it is not a create.
    h.lookup.mockImplementation(async (_p: string, externalId: string) =>
      externalId === "a@gmail.com" ? "ent-a" : null
    );
    await runConnectionSync({ provider: "google", reason: "connect" });
    expect(h.submit).toHaveBeenCalledTimes(1);
    return h.submit.mock.calls[0]![0] as {
      operations: Array<Record<string, unknown>>;
      proposedIdentityResolutionByRef?: Record<string, unknown>;
    };
  }

  it("two records of the same event fold into one op carrying both links; other dates stay", async () => {
    const input = await firstImport();
    const events = input.operations.filter(
      (o) => o.op === "create_entity" && o.profileSlug === "event"
    );
    expect(events.map((o) => o.ref).sort()).toEqual([
      "event:lv1",
      "event:lv2",
      "event:tr1",
    ]);
    const train = events.find((o) => o.ref === "event:tr1")!;
    expect(
      (train.externalLinks as Array<{ externalId: string }>).map(
        (l) => l.externalId
      )
    ).toEqual(["tr1", "tr2"]);
    // The folded record's attendee is the kept event's attendee.
    const edges = input.operations.filter((o) => o.op === "create_relation");
    expect(edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceRef: "event:tr1",
          targetRef: "person:a@gmail.com",
        }),
        expect.objectContaining({
          sourceRef: "event:tr1",
          targetRef: "person:b@gmail.com",
        }),
      ])
    );
    expect(JSON.stringify(input.operations)).not.toContain('"event:tr2"');
  });

  it("every create carries `separate` for the approval; a pinned match does not", async () => {
    const input = await firstImport();
    const pinned = input.operations.find((o) => o.ref === "person:a@gmail.com");
    expect(pinned?.existingEntityId).toBe("ent-a");
    expect(input.proposedIdentityResolutionByRef).toEqual({
      "event:tr1": { verb: "separate" },
      "event:lv1": { verb: "separate" },
      "event:lv2": { verb: "separate" },
      "person:b@gmail.com": { verb: "separate" },
    });
  });
});

describe("a read the item limit stops never skips a record", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  beforeEach(() => {
    // CAL_PAGE_1 holds ev1 and points at CAL_PAGE_2 (ev2): a limit of 1 stops
    // the read with a page still unread.
    h.sync.kinds = {
      event: { itemLimit: 1 },
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    h.state.event = { phase: "synced", cursor: CURSOR };
  });

  it("steady auto: run 1 lands ev1 and keeps the cursor; run 2 resumes the page, lands ev2, then moves the cursor", async () => {
    h.decision.mockResolvedValue({ verdict: "auto", source: "rule" });

    await runConnectionSync({ provider: "google" });
    const startedAt = h.state.event!.runStartedAt as string;
    expect(h.state.event).toMatchObject({ phase: "synced", cursor: CURSOR });
    expect(h.state.event!.pageToken).toEqual(expect.any(String));
    expect(typeof startedAt).toBe("string");

    await runConnectionSync({ provider: "google" });

    const landedEvents = h.upsert.mock.calls
      .map((c) => c[0] as { profileSlug: string; externalId: string })
      .filter((i) => i.profileSlug === "event")
      .map((i) => i.externalId);
    expect(landedEvents).toEqual(["ev1", "ev2"]);
    const cal = callsOf("calendar_list");
    expect(cal.map((p) => p.pageToken ?? null)).toEqual([null, "cal-p2"]);
    expect(cal.map((p) => p.updatedMin)).toEqual([CURSOR, CURSOR]);
    expect(h.state.event).toMatchObject({
      phase: "synced",
      cursor: startedAt,
      pageToken: null,
      runStartedAt: null,
    });
  });

  it("steady propose: run 2 files the NEXT page (ev2), not the first page again", async () => {
    await runConnectionSync({ provider: "google" });
    expect(h.state.event).toMatchObject({ cursor: CURSOR });
    expect(h.state.event!.pageToken).toEqual(expect.any(String));
    const startedAt = h.state.event!.runStartedAt as string;
    // The owner reviews run 1's proposal; run 2 is then free to read on.
    h.proposalStatus.mockResolvedValue(ProposalStatus.APPROVED);

    await runConnectionSync({ provider: "google" });

    const eventRefs = h.submit.mock.calls.map((c) =>
      (c[0].operations as Array<{ op: string; ref?: string }>)
        .filter((o) => o.op === "create_entity" && o.ref?.startsWith("event:"))
        .map((o) => o.ref)
    );
    expect(eventRefs).toEqual([["event:ev1"], ["event:ev2"]]);
    expect(h.state.event).toMatchObject({ cursor: startedAt, pageToken: null });
  });
});

describe("steady propose — contacts re-read every run", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  beforeEach(() => {
    h.sync.kinds = {
      event: { enabled: false },
      "email.thread": { enabled: false },
    };
    h.state.contact = { phase: "synced", cursor: CURSOR };
  });

  it("records already in the pod, whose works_at edge already exists, file nothing", async () => {
    h.lookup.mockImplementation(async (p: string, x: string) => `id:${p}:${x}`);
    h.relationExists.mockResolvedValue(true);

    const res = await runConnectionSync({ provider: "google" });

    // Reachability: the edge between two matched entities was checked.
    expect(h.relationExists).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      "works_at"
    );
    expect(h.submit).not.toHaveBeenCalled();
    expect(res.connections?.[0]?.kinds.contact).toMatchObject({
      phase: "synced",
    });
  });

  it("the same records with a works_at edge that does NOT exist yet are filed", async () => {
    h.lookup.mockImplementation(async (p: string, x: string) => `id:${p}:${x}`);
    await runConnectionSync({ provider: "google" });
    expect(h.submit).toHaveBeenCalledTimes(1);
  });

  it("a graph the owner REJECTED is not filed again on the next run — until its content changes", async () => {
    await runConnectionSync({ provider: "google" });
    expect(h.submit).toHaveBeenCalledTimes(1);
    const filed = h.submit.mock.calls[0]![0];
    const rejectedKey = importGraphIdempotencyKey({
      workspaceId: "ws-1",
      operations: filed.operations,
    });
    expect(rejectedKey).toEqual(expect.any(String));

    // The owner rejects it.
    h.proposalStatus.mockResolvedValue(ProposalStatus.REJECTED);
    h.findRejected.mockImplementation(
      async (
        _db: unknown,
        p: { idempotencyKey: string; connectionId: string; kinds: string[] }
      ) =>
        p.idempotencyKey === rejectedKey &&
        p.connectionId === "conn-1" &&
        JSON.stringify(p.kinds) === JSON.stringify(["contact"])
          ? { id: "prop-1" }
          : null
    );

    const res = await runConnectionSync({ provider: "google" });
    expect(h.findRejected).toHaveBeenCalled();
    expect(h.submit).toHaveBeenCalledTimes(1);
    expect(res.connections?.[0]?.kinds.contact).toMatchObject({
      phase: "synced",
    });
    expect(h.state.contact).toMatchObject({
      phase: "synced",
      proposalId: null,
    });

    // A new contact changes the content: it is asked again.
    scriptVerbs({
      contacts_list: () =>
        run({
          ...CONTACTS_PAGE,
          count: 2,
          contacts: [
            ...CONTACTS_PAGE.contacts,
            {
              resourceName: "people/c2",
              names: [{ displayName: "Ana Lima" }],
              emailAddresses: [{ value: "ana@acme-corp.io" }],
            },
          ],
        }),
    });
    await runConnectionSync({ provider: "google" });
    expect(h.submit).toHaveBeenCalledTimes(2);
  });
});

describe("steady auto — writes held for review across pages", () => {
  it("files ONE proposal for the run, not one per page", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    h.state.event = { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" };
    h.decision.mockImplementation(
      async (input: { subjectType?: string; action?: string }) =>
        input.subjectType === "entity" && input.action === "create"
          ? { verdict: "propose", source: "rule", ruleId: "r1" }
          : { verdict: "auto", source: "rule", ruleId: "r1" }
    );

    const res = await runConnectionSync({ provider: "google" });

    // Two calendar pages, each with writes the rule held back.
    expect(callsOf("calendar_list")).toHaveLength(2);
    expect(h.submit).toHaveBeenCalledTimes(1);
    const refs = (
      h.submit.mock.calls[0]![0].operations as Array<{
        op: string;
        ref?: string;
      }>
    )
      .filter((o) => o.op === "create_entity")
      .map((o) => o.ref);
    expect(refs).toEqual(expect.arrayContaining(["event:ev1", "event:ev2"]));
    expect(res.connections?.[0]?.kinds.event).toMatchObject({
      phase: "review_ready",
      proposalId: "prop-1",
    });
  });
});

describe("connector_sync.complete — one run-completion fact per connection", () => {
  const completions = () =>
    h.owe.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter((r) => r.subjectType === "connector_sync");

  it("records ONE completion once every kind finished, without a sync origin", async () => {
    await runConnectionSync({ provider: "google", reason: "connect" });
    expect(completions()).toHaveLength(1);
    const [done] = completions();
    expect(done).toMatchObject({
      subjectType: "connector_sync",
      action: "complete",
      subjectId: "conn-1",
      userId: "u1",
      workspaceId: "ws-1",
      data: {
        provider: "google",
        connectionId: "conn-1",
        syncStatus: "success",
        kinds: {
          event: "review_ready",
          "email.thread": "review_ready",
          contact: "review_ready",
        },
        proposalIds: ["prop-1"],
      },
    });
    expect(done!.origin).toBeUndefined();
    expect((done!.data as { counts: { fetched: number } }).counts.fetched).toBe(
      4
    );
  });

  it("a failed kind reports syncStatus error", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    scriptVerbs({
      calendar_list: () => ({ kind: "error", message: "boom" }),
    });
    await runConnectionSync({ provider: "google" });
    expect(completions()).toHaveLength(1);
    expect(completions()[0]!.data).toMatchObject({
      syncStatus: "error",
      kinds: { event: "failed" },
    });
  });

  it("a run where every kind only waited on review records no completion", async () => {
    for (const kind of ["event", "email.thread", "contact"]) {
      h.state[kind] = {
        phase: "review_ready",
        proposalId: "prop-1",
        cursor: "2026-09-01T00:00:00.000Z",
      };
    }
    h.proposalStatus.mockResolvedValue("pending");
    await runConnectionSync({ provider: "google" });
    expect(completions()).toEqual([]);
  });
});

describe("first-import summary is truthful about a truncated read", () => {
  it("names the kinds the limit stopped, never claims the full window, and carries no consent sentence", async () => {
    h.sync.kinds = { event: { itemLimit: 1 } };
    await runConnectionSync({ provider: "google", reason: "connect" });
    const summary = h.submit.mock.calls[0]![0].summary as string;
    const plural = (kind: string) =>
      resolveObjectNounPlural(kind).toLowerCase();
    expect(summary).toContain(
      `reading stopped at the limit for ${plural("event")} (1 records)`
    );
    expect(summary).not.toContain("sync, last 90 days)");
    expect(summary).toContain(
      `records from ${plural("event")}, ${plural("email.thread")} and ${plural("contact")} (`
    );
    expect(summary).not.toContain("syncing automatically");
  });

  it("an untruncated first import still says it covers the window", async () => {
    await runConnectionSync({ provider: "google", reason: "connect" });
    expect(h.submit.mock.calls[0]![0].summary).toContain(
      "(first Google sync, last 90 days)"
    );
  });

  it("lists kinds as plural nouns inside the sentence, never singular capitalized labels", async () => {
    await runConnectionSync({ provider: "google", reason: "connect" });
    const summary = h.submit.mock.calls[0]![0].summary as string;
    expect(summary).toMatch(
      /^\d+ new and \d+ matching records from events, threads and contacts \(first Google sync, last 90 days\)(; .+ are stored after you approve)?$/
    );
    expect(summary).not.toContain("Event, ");
    // The held records' clause counts in the vocabulary's own number.
    expect(summary).toContain("1 thread (2 messages)");
    expect(summary).not.toContain("1 threads");
  });
});

describe("lease renewal", () => {
  const leaseKey = expect.objectContaining({
    toolId: "tool-1",
    kind: "event",
    connectionId: "conn-1",
  });

  it("renews the kind's lease at a page boundary, on a first read and on a steady auto read", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    // CAL_PAGE_1 → CAL_PAGE_2: one page boundary per read.
    await runConnectionSync({ provider: "google", reason: "connect" });
    expect(h.renewLease).toHaveBeenCalledWith(leaseKey);

    h.renewLease.mockClear();
    h.state.event = { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" };
    h.decision.mockResolvedValue({ verdict: "auto", source: "rule" });
    await runConnectionSync({ provider: "google" });
    expect(h.renewLease).toHaveBeenCalledWith(leaseKey);
    // Released at the end, not left held by the renewal.
    expect(h.state.event).toMatchObject({ leaseUntil: null });
  });
});

describe("counts.byProfile — what a run found", () => {
  type Tally = Record<string, { created: number; merged: number }>;
  const add = (t: Tally, slug: string, outcome: "created" | "merged") => {
    (t[slug] ??= { created: 0, merged: 0 })[outcome] += 1;
  };

  it("first run: every proposed entity is tallied once under its profile, across kinds", async () => {
    await runConnectionSync({ provider: "google", reason: "connect" });
    const expected: Tally = {};
    for (const o of h.submit.mock.calls[0]![0]
      .operations as CompositeProposalOperation[]) {
      if (o.op === "create_entity") add(expected, o.profileSlug, "created");
    }
    expect(expected.event?.created).toBeGreaterThan(0);
    expect(expected.person?.created).toBeGreaterThan(0);

    const summed: Tally = {};
    for (const state of Object.values(h.state)) {
      const byProfile =
        (state.counts as { byProfile?: Tally } | undefined)?.byProfile ?? {};
      for (const [slug, t] of Object.entries(byProfile)) {
        const into = (summed[slug] ??= { created: 0, merged: 0 });
        into.created += t.created;
        into.merged += t.merged;
      }
    }
    expect(summed).toEqual(expected);
  });

  it("steady auto run: landed entities are tallied by profile, created vs merged", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    h.state.event = { phase: "synced", cursor: "2026-09-10T00:00:00.000Z" };
    h.decision.mockResolvedValue({ verdict: "auto", source: "rule" });
    const outcomeOf = (slug: string) =>
      slug === "company" ? "merged" : "created";
    h.upsert.mockImplementation(
      async (input: { profileSlug: string; externalId: string }) => ({
        entity: { id: `id:${input.externalId}` },
        action: outcomeOf(input.profileSlug),
      })
    );

    await runConnectionSync({ provider: "google" });

    const expected: Tally = {};
    for (const [input] of h.upsert.mock.calls as Array<
      [{ profileSlug: string }]
    >) {
      add(expected, input.profileSlug, outcomeOf(input.profileSlug));
    }
    expect(expected.event?.created).toBeGreaterThan(0);
    expect(expected.company?.merged).toBeGreaterThan(0);
    expect((h.state.event!.counts as { byProfile?: Tally }).byProfile).toEqual(
      expected
    );
  });
});

describe("intake rules act before the write (Sources S3)", () => {
  const PROMO_THREAD = {
    id: "t-promo",
    messages: [
      {
        id: "p1",
        internalDate: "1784000000000",
        labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
        headers: [
          { name: "From", value: "Deals <deals@shop.example>" },
          { name: "To", value: "me@perso.me" },
        ],
      },
      {
        id: "p2",
        internalDate: "1784000500000",
        labelIds: ["SENT"],
        headers: [
          { name: "From", value: "me@perso.me" },
          { name: "To", value: "deals@shop.example" },
        ],
      },
    ],
  };
  const PAGE = {
    ...GMAIL_PAGE,
    count: 2,
    threads: [...GMAIL_PAGE.threads, PROMO_THREAD],
  };
  const PROMOTIONS = {
    key: "promotions",
    label: "Promotions",
    when: [
      { any: "messages", path: "labelIds", contains: "CATEGORY_PROMOTIONS" },
    ],
  };
  const completions = () =>
    h.owe.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter((r) => r.subjectType === "connector_sync");

  beforeEach(() => {
    h.sync.kinds = {
      event: { enabled: false },
      contact: { enabled: false },
      "email.thread": {},
    };
    // The person's rules: the connection's own record, never the tool row.
    h.intake = { "email.thread": { "conn-1": { exclude: [PROMOTIONS] } } };
    scriptVerbs({ gmail_list_threads: () => run(PAGE) });
  });

  it("steady auto: a skipped thread writes nothing and emits nothing; the run counts it under its rule", async () => {
    h.state["email.thread"] = {
      phase: "synced",
      cursor: "2026-09-10T00:00:00.000Z",
    };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    await runConnectionSync({ provider: "google" });

    const written = h.upsert.mock.calls.map(
      (c) => (c[0] as { externalId: string }).externalId
    );
    expect(written).toContain("ana@acme-corp.io");
    expect(written.some((id) => id.includes("shop.example"))).toBe(false);
    // No event for anything the rule skipped.
    expect(
      [...h.owe.mock.calls, ...h.log.mock.calls].some((c) =>
        JSON.stringify(c[0]).includes("shop.example")
      )
    ).toBe(false);
    expect(h.state["email.thread"]!.counts).toMatchObject({
      fetched: 2,
      skipped: 1,
      skippedByRule: { promotions: 1 },
    });
    expect(completions()).toHaveLength(1);
    expect(
      (completions()[0]!.data as { counts: Record<string, unknown> }).counts
    ).toMatchObject({
      skipped: 1,
      skippedByKindRule: { "email.thread": { promotions: 1 } },
    });
  });

  it("first import: the one proposal holds nothing the rule skipped", async () => {
    await runConnectionSync({ provider: "google", reason: "connect" });
    expect(h.submit).toHaveBeenCalledTimes(1);
    const filed = JSON.stringify(h.submit.mock.calls[0]);
    expect(filed).toContain("ana@acme-corp.io");
    expect(filed).not.toContain("shop.example");
    expect(h.state["email.thread"]!.counts).toMatchObject({
      skippedByRule: { promotions: 1 },
    });
  });

  it("the run keeps the skipped item as a sample under its rule: identity, when and what names it, never its content (Sources S4, task 20dfc718)", async () => {
    h.state["email.thread"] = {
      phase: "synced",
      cursor: "2026-09-10T00:00:00.000Z",
      // An earlier run's sample of another rule stays.
      skipSamples: {
        "intake_rule:social": [
          { externalId: "t-old", at: "2026-09-09T00:00:00.000Z" },
        ],
      },
    };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    await runConnectionSync({ provider: "google" });
    await runConnectionSync({ provider: "google" });

    const samples = h.state["email.thread"]!.skipSamples as Record<
      string,
      Array<Record<string, unknown>>
    >;
    // Skipped by both runs: kept once, at the newer run's time.
    expect(samples["intake_rule:promotions"]).toHaveLength(1);
    // Named for its owner by its first sender (the thread has no subject),
    // read from the thread the run already held.
    expect(samples["intake_rule:promotions"]![0]).toEqual({
      externalId: "t-promo",
      at: expect.any(String),
      from: "Deals",
    });
    expect(samples["intake_rule:social"]).toEqual([
      { externalId: "t-old", at: "2026-09-09T00:00:00.000Z" },
    ]);
    // Nothing else of the mail is kept: not the address, not a recipient.
    expect(JSON.stringify(samples)).not.toContain("shop.example");
    expect(JSON.stringify(samples)).not.toContain("perso.me");
  });

  it("another connection's rules are not this connection's", async () => {
    h.intake = { "email.thread": { "conn-2": { exclude: [PROMOTIONS] } } };
    await runConnectionSync({ provider: "google", reason: "connect" });
    expect(JSON.stringify(h.submit.mock.calls[0])).toContain("shop.example");
    expect(
      (h.state["email.thread"]!.counts as { skippedByRule?: unknown })
        .skippedByRule
    ).toBeUndefined();
  });
});

describe("mail records: nothing lands before the person says yes, then everything owed lands", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  beforeEach(() => {
    h.sync.kinds = {
      event: { enabled: false },
      contact: { enabled: false },
      "email.thread": { enabled: true },
    };
  });

  it("first import: no message is written or read whole; the kind owes its window and the proposal says so", async () => {
    await runConnectionSync({ provider: "google", reason: "connect" });
    expect(h.landRecord).not.toHaveBeenCalled();
    expect(callsOf("gmail_get_thread")).toEqual([]);
    expect(h.submit).toHaveBeenCalledTimes(1);
    const { summary } = h.submit.mock.calls[0]![0] as { summary: string };
    expect(summary).toContain("(2 messages) are stored after you approve");
    const state = h.state["email.thread"] as {
      recordsSince?: string;
      cursor?: string;
    };
    // The window's start: 90 days before the run.
    expect(typeof state.recordsSince).toBe("string");
    expect(
      Math.abs(Date.parse(state.recordsSince!) - (Date.now() - 90 * 86_400_000))
    ).toBeLessThan(60_000);
    expect(state.cursor).toBeTruthy();
  });

  it("the first run under the auto rule reads from where records are owed, lands them, and is caught up", async () => {
    const owed = "2026-06-12T00:00:00.000Z";
    h.state["email.thread"] = {
      phase: "synced",
      cursor: CURSOR,
      recordsSince: owed,
    };
    h.decision.mockResolvedValue({ verdict: "auto", source: "rule" });
    await runConnectionSync({ provider: "google" });
    expect(callsOf("gmail_list_threads")[0]!.query).toBe(
      `after:${Math.floor(Date.parse(owed) / 1000)}`
    );
    expect(h.landRecord).toHaveBeenCalledTimes(1);
    expect(h.state["email.thread"]).toMatchObject({ recordsSince: null });
  });

  it("caught up: a steady auto run reads from its cursor", async () => {
    h.state["email.thread"] = {
      phase: "synced",
      cursor: CURSOR,
      recordsSince: null,
    };
    h.decision.mockResolvedValue({ verdict: "auto", source: "rule" });
    await runConnectionSync({ provider: "google" });
    expect(callsOf("gmail_list_threads")[0]!.query).toBe(
      `after:${Math.floor(Date.parse(CURSOR) / 1000)}`
    );
  });

  it("a connection that synced before mail landed as records reads its first window once, pinned for a resumed page", async () => {
    h.state["email.thread"] = { phase: "synced", cursor: CURSOR };
    h.decision.mockResolvedValue({ verdict: "auto", source: "rule" });
    scriptVerbs({
      gmail_list_threads: () => run({ ...GMAIL_PAGE, nextPageToken: "g2" }),
    });
    h.sync.kinds["email.thread"] = { enabled: true, itemLimit: 1 };
    await runConnectionSync({ provider: "google" });
    const since = Number(
      String(callsOf("gmail_list_threads")[0]!.query).slice("after:".length)
    );
    expect(
      Math.abs(since * 1000 - (Date.now() - 90 * 86_400_000))
    ).toBeLessThan(60_000);
    // Truncated: the window it reads is kept for the next page.
    const state = h.state["email.thread"] as {
      recordsSince?: string;
      pageToken?: string;
    };
    expect(state.pageToken).toBe("g2");
    expect(Math.floor(Date.parse(state.recordsSince!) / 1000)).toBe(since);
  });

  it("steady under propose: nothing lands, and the records stay owed from the cursor", async () => {
    h.state["email.thread"] = {
      phase: "synced",
      cursor: CURSOR,
      recordsSince: null,
    };
    h.decision.mockResolvedValue({ verdict: "propose", source: "rule" });
    await runConnectionSync({ provider: "google" });
    expect(h.landRecord).not.toHaveBeenCalled();
    expect(h.state["email.thread"]).toMatchObject({ recordsSince: CURSOR });
  });
});

describe("a kind brought in again from a date (connectors.rereadKind, Sources wave 9783abbc S-B)", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  const SINCE = "2026-08-20T00:00:00.000Z";
  beforeEach(() => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    // A run the item limit stopped left a page to resume; then the person
    // asked to bring the kind in again from SINCE (the store's own rule).
    // Spread: the in-memory store holds plain records (an interface such as
    // `KindSyncState` has no index signature; its spread copy does).
    h.state.event = {
      ...rereadState(
        {
          phase: "synced",
          cursor: CURSOR,
          runStartedAt: CURSOR,
          pageToken: "cal-p2",
        },
        SINCE
      ),
    };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    // Everything it reads again is already in the pod, linked.
    h.lookup.mockImplementation(async (p: string, x: string) => `id:${p}:${x}`);
    h.relationExists.mockResolvedValue(true);
    h.upsert.mockImplementation(
      async (input: { source: string; externalId: string }) => ({
        entity: { id: `id:${input.source}:${input.externalId}` },
        action: "updated",
        changed: false,
      })
    );
  });

  it("reads from the date, from its first page, and lands nothing new for what is already in the pod", async () => {
    const res = await runConnectionSync({ provider: "google" });
    const cal = callsOf("calendar_list");
    // From the date the person picked, never the old cursor, and never the
    // interrupted page of the run before.
    expect(cal[0]!.timeMin).toBe(SINCE);
    expect(cal[0]).not.toHaveProperty("updatedMin");
    expect(cal[0]!.pageToken ?? null).toBeNull();
    // Reachability: the records WERE read and written through the upsert
    // (the door that matches by external link), and none was created.
    expect(h.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ externalId: "ev1" })
    );
    const counts = (
      res.connections![0]!.kinds.event as {
        counts: { created: number; unchanged?: number };
      }
    ).counts;
    expect(counts.created).toBe(0);
    expect(
      h.owe.mock.calls
        .map((c) => c[0] as { subjectType: string; action: string })
        .filter((f) => f.subjectType === "entity" && f.action === "create")
    ).toEqual([]);
    expect(h.submit).not.toHaveBeenCalled();
    // Done: the position moves to this run.
    expect((h.state.event as { cursor?: string }).cursor).not.toBe(SINCE);
  });
});

describe("a re-read lists every item of the window (finding 6b3d37ae)", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  const SINCE = "2026-08-20T00:00:00.000Z";
  beforeEach(() => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    h.lookup.mockImplementation(async (p: string, x: string) => `id:${p}:${x}`);
    h.relationExists.mockResolvedValue(true);
    h.upsert.mockImplementation(
      async (input: { source: string; externalId: string }) => ({
        entity: { id: `id:${input.source}:${input.externalId}` },
        action: "updated",
        changed: false,
      })
    );
  });

  it("an ordinary steady run still carries the steady-only filter", async () => {
    h.state.event = { phase: "synced", cursor: CURSOR, recordsSince: null };
    await runConnectionSync({ provider: "google" });
    expect(callsOf("calendar_list")[0]!.updatedMin).toBe(CURSOR);
  });

  it("the run after a re-read carries no steady-only param and starts at the chosen date, and the one after is steady again", async () => {
    h.state.event = {
      ...rereadState(
        { phase: "synced", cursor: CURSOR, runStartedAt: CURSOR },
        SINCE
      ),
    };
    await runConnectionSync({ provider: "google" });
    const first = callsOf("calendar_list");
    expect(first[0]!.timeMin).toBe(SINCE);
    expect(first[0]).not.toHaveProperty("updatedMin");
    // The re-read read to its last page: the mark is gone.
    expect(
      (h.state.event as { rereadFrom?: string | null }).rereadFrom ?? null
    ).toBeNull();

    h.executeCapability.mockClear();
    await runConnectionSync({ provider: "google" });
    const next = callsOf("calendar_list");
    expect(next[0]).toHaveProperty("updatedMin");
    expect(next[0]!.updatedMin).not.toBe(SINCE);
  });
});

describe("an event means something changed (Sources wave 9783abbc, defect 4)", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  const facts = () =>
    h.owe.mock.calls.map(
      (c) =>
        c[0] as {
          subjectType: string;
          action: string;
          subjectId: string;
          data?: { sync?: { chainId?: string | null } };
        }
    );
  const entityFacts = () =>
    facts().filter(
      (f) => f.subjectType === "entity" || f.subjectType === "relation"
    );

  describe("contacts re-read under an auto rule", () => {
    beforeEach(() => {
      h.sync.kinds = {
        event: { enabled: false },
        "email.thread": { enabled: false },
      };
      h.state.contact = { phase: "synced", cursor: CURSOR };
      h.decision.mockResolvedValue({
        verdict: "auto",
        source: "rule",
        ruleId: "r1",
      });
      // Every record is already in the pod, linked; its edges exist.
      h.lookup.mockImplementation(
        async (p: string, x: string) => `id:${p}:${x}`
      );
      h.relationExists.mockResolvedValue(true);
    });

    it("two steady runs over the same contact: neither owes a fact, both count it unchanged", async () => {
      h.upsert.mockImplementation(
        async (input: { source: string; externalId: string }) => ({
          entity: { id: `id:${input.source}:${input.externalId}` },
          action: "updated",
          changed: false,
        })
      );
      for (const run of [1, 2]) {
        h.owe.mockClear();
        const res = await runConnectionSync({ provider: "google" });
        const counts = (
          res.connections![0]!.kinds.contact as {
            counts: { merged: number; unchanged?: number };
          }
        ).counts;
        expect({ run, merged: counts.merged }).toEqual({ run, merged: 0 });
        expect(counts.unchanged).toBeGreaterThanOrEqual(1);
        expect(entityFacts()).toEqual([]);
      }
      // Reachability: the records WERE read and upserted, not skipped.
      expect(h.upsert).toHaveBeenCalled();
    });

    it("a re-read that brings a new email (a new signal) still owes its match", async () => {
      h.upsert.mockImplementation(
        async (input: { source: string; externalId: string }) => ({
          entity: { id: `id:${input.source}:${input.externalId}` },
          action: "updated",
          // The person's record registered a signal it did not hold.
          changed: input.externalId === "people/c1",
        })
      );
      const res = await runConnectionSync({ provider: "google" });
      const matched = entityFacts().filter((f) => f.action === "match");
      expect(matched.map((f) => f.subjectId)).toEqual(["id:google:people/c1"]);
      expect(
        (res.connections![0]!.kinds.contact as { counts: { merged: number } })
          .counts.merged
      ).toBe(1);
    });
  });

  it("an unchanged event whose new attendee lands: the event's match is owed then, and heads the attendee's chain", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    h.state.event = { phase: "synced", cursor: CURSOR };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    h.upsert.mockImplementation(
      async (input: {
        source: string;
        externalId: string;
        properties: Record<string, unknown>;
      }) => {
        if (input.externalId === "ev1") {
          // The record already holds exactly what was read: no refresh.
          h.storedProps = input.properties;
          return {
            entity: { id: "existing-ev1" },
            action: "updated",
            changed: false,
          };
        }
        return {
          entity: { id: `id:${input.source}:${input.externalId}` },
          action: "created",
          changed: true,
        };
      }
    );

    await runConnectionSync({ provider: "google" });

    const all = facts();
    const heads = all
      .map((f, i) => ({ f, i }))
      .filter(
        ({ f }) => f.action === "match" && f.subjectId === "existing-ev1"
      );
    // Owed once, lazily: nothing was written to the event itself.
    expect(heads).toHaveLength(1);
    expect(h.dbUpdate).not.toHaveBeenCalled();
    const headId = `owed-${heads[0]!.i + 1}`;
    const attendee = all.findIndex(
      (f) =>
        f.action === "create" && f.subjectId === "id:email:jelle@acme-corp.io"
    );
    expect(attendee).toBeGreaterThanOrEqual(0);
    expect(all[attendee]!.data?.sync?.chainId).toBe(headId);
    // In the attendee's own transaction: they commit together.
    expect(h.oweTx[heads[0]!.i]).toBe(h.oweTx[attendee]);
    // The edge from the event joins the same chain.
    const edge = all.find(
      (f) => f.subjectType === "relation" && f.action === "create"
    );
    expect(edge?.data?.sync?.chainId).toBe(headId);
    expect(h.dispatched).toContain(headId);
  });
});

describe("a source failure has ONE remedy (Sources wave 9783abbc, defect 5)", () => {
  const onlyEvents = () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
  };

  it("a plain Error is stored with remedy our_bug, the raw text kept as the detail", async () => {
    onlyEvents();
    scriptVerbs({
      calendar_list: () => {
        throw new Error("TypeError: cannot read properties of undefined");
      },
    });
    await runConnectionSync({ provider: "google" });
    expect(h.state.event).toMatchObject({
      phase: "failed",
      error: "TypeError: cannot read properties of undefined",
      failure: { errorClass: "unknown", remedy: "our_bug" },
    });
  });

  it("a refusal with no door to fix it (a code skill the gate refuses) is ours, never 'ask for a permission'", async () => {
    onlyEvents();
    scriptVerbs({
      calendar_list: () => ({
        kind: "deny",
        reason: "This code skill may not run here.",
      }),
    });
    await runConnectionSync({ provider: "google" });
    expect(h.state.event).toMatchObject({
      failure: { errorClass: "permission", remedy: "our_bug" },
    });
    expect(h.state.event!.failure).not.toHaveProperty("next");
  });

  it("a rate limit carries when to retry; the scheduled tick waits until then, a person's sync does not", async () => {
    onlyEvents();
    const retryAt = new Date(Date.now() + 10 * 60_000).toISOString();
    scriptVerbs({
      calendar_list: () => ({
        kind: "error",
        message: "rate limit exceeded",
        errorClass: "rate_limited",
        retryAt,
      }),
    });
    await runConnectionSync({ provider: "google" });
    expect(h.state.event).toMatchObject({
      phase: "failed",
      failure: { errorClass: "rate_limited", remedy: "rate_limit", retryAt },
    });

    h.executeCapability.mockClear();
    const tick = await runConnectionSync({
      provider: "google",
      reason: "cron",
    });
    expect(tick.connections?.[0]?.kinds.event).toEqual({
      skipped: true,
      reason: "rate_limited",
    });
    expect(h.executeCapability).not.toHaveBeenCalled();
    // The lease it took to look is given back.
    expect(h.state.event).toMatchObject({ leaseUntil: null });

    await runConnectionSync({ provider: "google", reason: "manual" });
    expect(h.executeCapability).toHaveBeenCalled();
  });

  it("a provider setup refusal keeps its remedy and the provider's own link", async () => {
    onlyEvents();
    const setupUrl =
      "https://console.developers.google.com/apis/api/calendar-json.googleapis.com/overview?project=1";
    scriptVerbs({
      calendar_list: () => ({
        kind: "error",
        message: `Google Calendar API has not been used in project 1 before or it is disabled. Enable it by visiting ${setupUrl} then retry.`,
        errorClass: "provider_setup",
      }),
    });
    await runConnectionSync({ provider: "google" });
    expect(h.state.event).toMatchObject({
      failure: {
        errorClass: "provider_setup",
        remedy: "provider_setup",
        setupUrl,
      },
    });
  });

  it("every reported error has a failure with a remedy, even state written before failures had a class", async () => {
    h.toolRows = [
      {
        id: "tool-1",
        name: "google",
        workspaceId: null,
        metadata: { sync: { enabled: true, kinds: {} } },
      },
    ];
    h.toolStates = {
      "tool-1": {
        event: { "conn-1": { phase: "failed", error: "an old raw string" } },
      },
    };
    const rows = await getConnectionSyncStatus({ provider: "google" });
    const event = rows.find((r) => r.kind === "event")!;
    expect(event.error).toBe("an old raw string");
    expect(event.failure).toEqual({ errorClass: "unknown", remedy: "our_bug" });
  });
});

describe("a connection removed while its run reads (Sources wave 9783abbc, A7)", () => {
  it("stops quietly at the next page: no failure recorded, nobody told", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    // The lease cannot be renewed: the connection's state is gone.
    h.renewLease.mockResolvedValue(false);
    const res = await runConnectionSync({
      provider: "google",
      reason: "connect",
    });
    expect(res.connections?.[0]?.kinds.event).toMatchObject({
      phase: "failed",
      error: "The connection was removed during the run",
    });
    expect(h.report).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.submit).not.toHaveBeenCalled();
  });
});

describe("a run the pod stopped mid-way is never shown fetching forever", () => {
  const row = {
    id: "tool-1",
    name: "google",
    workspaceId: null,
    metadata: { sync: { enabled: true, kinds: {} } },
  };
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();

  it("an expired lease reads as a stopped run (failed, temporary); a held lease or a fresh enqueue still reads fetching", async () => {
    h.toolRows = [row];
    h.toolStates = {
      "tool-1": {
        // Killed by a deploy 30 min ago: its lease ran out at -15 min.
        event: {
          "conn-1": { phase: "fetching", leaseUntil: ago(15 * 60_000) },
        },
        // A run reading right now.
        "email.thread": {
          "conn-1": { phase: "mapping", leaseUntil: ahead(10 * 60_000) },
        },
        // Queued a minute ago, its job not started yet.
        contact: {
          "conn-1": {
            phase: "fetching",
            leaseUntil: null,
            queuedAt: ago(60_000),
          },
        },
      },
    };
    const rows = await getConnectionSyncStatus({ provider: "google" });
    const byKind = new Map(rows.map((r) => [r.kind, r]));
    expect(byKind.get("event")).toMatchObject({
      phase: "failed",
      error: expect.stringContaining("stopped before it finished"),
      failure: { errorClass: "transient", remedy: "temporary" },
    });
    expect(byKind.get("email.thread")!.phase).toBe("mapping");
    expect(byKind.get("email.thread")).not.toHaveProperty("error");
    expect(byKind.get("contact")!.phase).toBe("fetching");
  });

  it("an enqueue mark older than a lease, with no run holding the kind, reads as stopped", async () => {
    h.toolRows = [row];
    h.toolStates = {
      "tool-1": {
        event: {
          "conn-1": {
            phase: "fetching",
            leaseUntil: null,
            queuedAt: ago(40 * 60_000),
          },
        },
      },
    };
    const rows = await getConnectionSyncStatus({ provider: "google" });
    expect(rows.find((r) => r.kind === "event")).toMatchObject({
      phase: "failed",
      failure: { remedy: "temporary" },
    });
  });

  it("an enqueue stamps when it queued the job", async () => {
    h.send.mockResolvedValue("job-1");
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    await enqueueConnectionSync({
      provider: "google",
      connectionId: "conn-1",
      reason: "manual",
    });
    expect(h.state.event).toMatchObject({ phase: "fetching" });
    expect(Date.parse(h.state.event!.queuedAt as string)).toBeGreaterThan(
      Date.now() - 60_000
    );
  });
});

describe("a rate limit mid-mail never loses a thread, and holds the connection's other kinds (live finding, 18 Dec 2026)", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  it("the thread's read is refused 429: nothing skipped or sampled, position kept, rate_limited; contacts wait for the next tick", async () => {
    const { detailReadClock } = await import("./declared-sync-kind.js");
    const wait = vi.spyOn(detailReadClock, "wait").mockResolvedValue();
    h.sync.kinds = { event: { enabled: false } };
    h.state["email.thread"] = {
      phase: "synced",
      cursor: CURSOR,
      recordsSince: null,
    };
    h.state.contact = { phase: "synced", cursor: CURSOR };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    scriptVerbs({
      // The live shape: a code skill's provider call, no class carried.
      gmail_get_thread: () => ({
        kind: "error",
        message: "callProvider failed: provider call failed (status 429)",
      }),
    });

    const res = await runConnectionSync({ provider: "google" });

    const thread = h.state["email.thread"]!;
    expect(thread).toMatchObject({
      phase: "failed",
      failure: { errorClass: "rate_limited", remedy: "rate_limit" },
      // Position kept: the cursor did not move, no page was checkpointed.
      cursor: CURSOR,
    });
    expect(thread.pageToken ?? null).toBeNull();
    // Nothing counted as skipped, nothing kept as a skipped sample.
    expect(thread).not.toHaveProperty("skipSamples");
    expect(
      (thread.counts as { skipped: number } | undefined)?.skipped ?? 0
    ).toBe(0);
    expect(h.landRecord).not.toHaveBeenCalled();
    expect(wait).toHaveBeenCalled();
    // The quota is the connection's: contacts were not read this tick.
    expect(res.connections?.[0]?.kinds.contact).toEqual({
      skipped: true,
      reason: "rate_limited",
    });
    expect(
      h.executeCapability.mock.calls.some(
        (c) => (c[0] as { verbId: string }).verbId === "contacts_list"
      )
    ).toBe(false);
    expect(h.state.contact).toMatchObject({
      phase: "synced",
      cursor: CURSOR,
      leaseUntil: null,
    });
    wait.mockRestore();
  });
});

/**
 * Sources dogfood round 3 (live, 19 Dec 2026, Google connection 8848af0b):
 * mail hit Google's 429 every 30-minute tick before contacts, the quota held
 * contacts each time, and contacts had not run for nine hours. A 429 that named
 * no time left the failure with no `retryAt`, so nothing paced the next run.
 */
describe("kinds of one connection take turns under a shared quota, and a rate limit paces the next run", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  const LIVE_429 = () => ({
    kind: "error",
    message: "callProvider failed: provider call failed (status 429)",
  });
  const contactsRead = () => callsOf("contacts_list").length;

  beforeEach(async () => {
    const { detailReadClock } = await import("./declared-sync-kind.js");
    vi.spyOn(detailReadClock, "wait").mockResolvedValue();
    h.sync.kinds = { event: { enabled: false } };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
  });

  /** The kind's wait has passed (the scheduler would run it on this tick). */
  const waitPassed = (kind: string) => {
    const f = h.state[kind]!.failure as { retryAt?: string } | undefined;
    if (f?.retryAt) f.retryAt = new Date(Date.now() - 1_000).toISOString();
  };

  it("mail rate-limited on every tick: contacts, held on the first, read on the next", async () => {
    // Mail read last before contacts did: on the first tick it goes first.
    h.state["email.thread"] = {
      phase: "synced",
      cursor: CURSOR,
      recordsSince: null,
      lastRunAt: "2026-12-19T02:30:00.000Z",
    };
    h.state.contact = {
      phase: "synced",
      cursor: CURSOR,
      lastRunAt: "2026-12-19T03:00:00.000Z",
    };
    scriptVerbs({ gmail_get_thread: LIVE_429 });

    const first = await runConnectionSync({
      provider: "google",
      reason: "cron",
    });
    expect(first.connections?.[0]?.kinds.contact).toEqual({
      skipped: true,
      reason: "rate_limited",
    });
    expect(contactsRead()).toBe(0);

    // Next tick, mail's wait over and still refused: the held kind goes first.
    waitPassed("email.thread");
    h.executeCapability.mockClear();
    const second = await runConnectionSync({
      provider: "google",
      reason: "cron",
    });
    expect(contactsRead()).toBe(1);
    expect(second.connections?.[0]?.kinds.contact).toMatchObject({
      phase: "synced",
    });
    expect(h.state["email.thread"]).toMatchObject({
      phase: "failed",
      failure: { errorClass: "rate_limited" },
    });
  });

  it("a held kind waiting in the steady group goes before a first import", async () => {
    // Mail has no cursor yet (its first import), contacts are steady: the
    // first-import group used to run first on every tick.
    h.state["email.thread"] = {
      phase: "failed",
      lastRunAt: "2026-12-19T12:00:00.000Z",
    };
    h.state.contact = {
      phase: "synced",
      cursor: CURSOR,
      lastRunAt: "2026-12-19T03:00:00.000Z",
    };
    scriptVerbs({ gmail_list_threads: LIVE_429 });
    await runConnectionSync({ provider: "google", reason: "cron" });
    expect(contactsRead()).toBe(1);
    expect(h.state.contact).toMatchObject({ phase: "synced" });
  });

  it("a 429 that named no time waits 2 min, then 4, 8…, reads fewer at once; a clean run resets both", async () => {
    h.state["email.thread"] = {
      phase: "synced",
      cursor: CURSOR,
      recordsSince: null,
    };
    h.sync.kinds = { event: { enabled: false }, contact: { enabled: false } };
    scriptVerbs({ gmail_get_thread: LIVE_429 });

    const waitOf = () => {
      const f = h.state["email.thread"]!.failure as { retryAt?: string };
      return Date.parse(f.retryAt!) - Date.now();
    };
    const expected = [2, 4, 8].map((m) => m * 60_000);
    const widths = [2, 1, 1];
    for (let i = 0; i < expected.length; i += 1) {
      await runConnectionSync({ provider: "google", reason: "manual" });
      expect(h.state["email.thread"]).toMatchObject({
        phase: "failed",
        failure: { errorClass: "rate_limited", remedy: "rate_limit" },
        pace: { rateLimitStreak: i + 1, detailConcurrency: widths[i] },
      });
      const wait = waitOf();
      expect(wait).toBeGreaterThan(expected[i]! - 5_000);
      expect(wait).toBeLessThanOrEqual(expected[i]!);
    }

    // The scheduler waits until then: a cron tick reads nothing.
    h.executeCapability.mockClear();
    const tick = await runConnectionSync({
      provider: "google",
      reason: "cron",
    });
    expect(tick.connections?.[0]?.kinds["email.thread"]).toEqual({
      skipped: true,
      reason: "rate_limited",
    });
    expect(h.executeCapability).not.toHaveBeenCalled();

    // The provider answers again: the streak resets, one more read at once.
    scriptVerbs();
    await runConnectionSync({ provider: "google", reason: "manual" });
    expect(h.state["email.thread"]).toMatchObject({
      phase: "synced",
      pace: { rateLimitStreak: 0, detailConcurrency: 2 },
    });
    expect(h.state["email.thread"]!.failure ?? null).toBeNull();
  });
});

describe("a source the person paused (connectors.setPaused)", () => {
  const CURSOR = "2026-09-10T00:00:00.000Z";
  const KINDS = ["event", "email.thread", "contact"];
  const pausedAll = () => {
    for (const kind of KINDS) {
      h.state[kind] = {
        phase: "synced",
        cursor: CURSOR,
        pageToken: "page-2",
        runStartedAt: "2026-09-11T00:00:00.000Z",
        paused: true,
      };
    }
  };
  const snapshot = () => structuredClone(h.state);

  it.each(["cron", "manual", "connect"] as const)(
    "a %s run makes no provider call and writes nothing, for every kind",
    async (reason) => {
      pausedAll();
      h.decision.mockResolvedValue({
        verdict: "auto",
        source: "rule",
        ruleId: "r1",
      });
      const before = snapshot();
      const res = await runConnectionSync({ provider: "google", reason });
      for (const kind of KINDS) {
        expect(res.connections?.[0]?.kinds[kind]).toEqual({
          skipped: true,
          reason: "paused",
        });
      }
      expect(h.executeCapability).not.toHaveBeenCalled();
      expect(h.upsert).not.toHaveBeenCalled();
      expect(h.relCreate).not.toHaveBeenCalled();
      expect(h.submit).not.toHaveBeenCalled();
      expect(h.landRecord).not.toHaveBeenCalled();
      // No lease taken, no phase moved: the stored state is byte-for-byte as left.
      expect(h.state).toEqual(before);
    }
  );

  it("an enqueue does not mark a paused kind as fetching", async () => {
    pausedAll();
    const before = snapshot();
    await enqueueConnectionSync({
      provider: "google",
      connectionId: "conn-1",
      reason: "manual",
    });
    expect(h.state).toEqual(before);
  });

  it("survives a run: the pause is still there after other runs, and resuming continues from the stored cursor under the unchanged auto rule", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    h.decision.mockResolvedValue({
      verdict: "auto",
      source: "rule",
      ruleId: "r1",
    });
    h.state.event = { phase: "synced", cursor: CURSOR, paused: true };
    await runConnectionSync({ provider: "google", reason: "cron" });
    await runConnectionSync({ provider: "google", reason: "cron" });
    expect(h.executeCapability).not.toHaveBeenCalled();
    expect(h.state.event).toMatchObject({ paused: true, cursor: CURSOR });

    // Resume (what `setPaused({ paused: false })` writes).
    h.state.event = { ...h.state.event, paused: false };
    await runConnectionSync({ provider: "google", reason: "cron" });
    expect(callsOf("calendar_list")[0]!.updatedMin).toBe(CURSOR);
    // The permission they gave is what decided: it lands without asking.
    expect(h.decision).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: "conn-1" })
    );
    expect(h.upsert).toHaveBeenCalled();
    expect(h.submit).not.toHaveBeenCalled();
  });

  it("paused while a run reads: it stops at its next page, no failure, nobody told, nothing filed, the lease let go", async () => {
    h.sync.kinds = {
      "email.thread": { enabled: false },
      contact: { enabled: false },
    };
    h.renewLease.mockResolvedValue("paused");
    const res = await runConnectionSync({
      provider: "google",
      reason: "connect",
    });
    expect(res.connections?.[0]?.kinds.event).not.toMatchObject({
      error: expect.anything(),
    });
    expect(h.state.event).toMatchObject({ leaseUntil: null });
    // `error: null` is written at the start of a run; only a real one fails.
    expect(h.state.event!.error ?? null).toBeNull();
    expect(h.report).not.toHaveBeenCalled();
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.submit).not.toHaveBeenCalled();
  });

  it("the status says it is paused", async () => {
    h.toolRows = [
      {
        id: "tool-1",
        name: "google",
        workspaceId: null,
        metadata: { sync: { enabled: true, kinds: {} } },
      },
    ];
    h.toolStates = {
      "tool-1": {
        event: { "conn-1": { phase: "synced", cursor: CURSOR, paused: true } },
      },
    };
    const rows = await getConnectionSyncStatus({ provider: "google" });
    expect(rows.find((r) => r.kind === "event")).toMatchObject({
      paused: true,
    });
  });
});
