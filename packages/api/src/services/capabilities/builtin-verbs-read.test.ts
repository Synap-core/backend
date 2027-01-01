import { describe, it, expect, vi, beforeEach } from "vitest";

// Read/resolve half (W6). These verbs read THROUGH the access layer
// (`scopedDb(AccessContext…).findMany`) so a read is floored to the caller. We
// mock the access layer + @synap/database so we can assert (a) the read goes
// through scopedDb (never a raw cross-workspace select), (b) the AccessContext is
// narrowed to the acting workspace lens (the floor), and (c) the resolver returns
// the entity's bound channel.
const h = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
  operator: vi.fn(),
  withLens: vi.fn(),
}));

// Mock the access layer: AccessContext.operator({userId}).withLens(lens) records
// the identity + lens; scopedDb(access).findMany/findFirst are the assertion seam.
vi.mock("../../access/index.js", () => ({
  AccessContext: {
    operator: (arg: { userId: string }) => {
      h.operator(arg);
      return {
        withLens: (lens: unknown) => {
          h.withLens(lens);
          return { __access: true, userId: arg.userId, lens };
        },
      };
    },
  },
  scopedDb: () => ({ findMany: h.findMany, findFirst: h.findFirst }),
}));

// Minimal @synap/database mock. Named table markers + capturing eq/and/or so we
// can inspect the WHERE the resolver builds. db is unused by these two reads.
vi.mock("@synap/database", async (importOriginal) => {
  const mk = (name: string) =>
    new Proxy(
      { __table: name },
      { get: (t, p) => (p in t ? (t as never)[p] : `${name}.${String(p)}`) }
    );
  return {
    ...(await importOriginal<typeof import("@synap/database")>()),
    db: {},
    eq: (col: unknown, val: unknown) => ({ op: "eq", col, val }),
    and: (...xs: unknown[]) => ({ op: "and", xs }),
    or: (...xs: unknown[]) => ({ op: "or", xs }),
    isNull: (col: unknown) => ({ op: "isNull", col }),
    desc: (col: unknown) => ({ op: "desc", col }),
    drizzleSql: Object.assign(
      (strings: TemplateStringsArray, ...vals: unknown[]) => ({
        op: "sql",
        strings,
        vals,
      }),
      // session-kind.ts builds a module-level drizzleSql.raw, and the jobs
      // session-titler a module-level drizzleSql.identifier
      {
        raw: (s: string) => ({ op: "sql.raw", s }),
        identifier: (s: string) => ({ op: "sql.identifier", s }),
      }
    ),
    channels: mk("channels"),
    views: mk("views"),
    entities: mk("entities"),
    relations: mk("relations"),
    messages: mk("messages"),
    getWorkspaceMembership: vi.fn(),
    insertChannelMessage: vi.fn(),
    // entity.query's Kind+Facets scoping condition — stubbed to a marker value;
    // these tests assert the AccessContext lens, not the resulting SQL shape.
    profileSlugScopeConditionFromRows: vi.fn(() => ({
      op: "eq",
      val: "profile-scope",
    })),
  };
});

// Keep the artboard emit / triage / channel-create deps happy at module load.
vi.mock("./place-artboard-deck.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./place-artboard-deck.js")>();
  return { ...actual, placeArtboardDeck: vi.fn() };
});
vi.mock("../mail-feed/triage.js", () => ({ triageEmails: vi.fn() }));
// entity.query's facet-visibility + vocabulary-validation doors — real
// implementations hit `db.query.*` (the Drizzle relational API), which this
// file's minimal `@synap/database` mock does not model. Stub them so these
// tests exercise what they actually assert (the AccessContext lens the
// entities READ is scoped to), not the facet-resolution machinery.
vi.mock("../../utils/workspace-membership.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../utils/workspace-membership.js")
  >()),
  resolveFacetVisibilityScope: vi.fn().mockResolvedValue({ userId: "u1" }),
}));
vi.mock("../../utils/assert-known-profile-slug.js", () => ({
  assertKnownProfileSlug: vi
    .fn()
    .mockResolvedValue([{ id: "profile-1", profileKind: "kind" }]),
}));
vi.mock("../../utils/resolve-or-create-channel.js", () => ({
  resolveOrCreateChannel: vi.fn(),
  CONTEXT_OBJECT_TYPE_VALUES: [
    "workspace",
    "entity",
    "document",
    "view",
    "project",
    "task",
    "user",
    "external",
  ],
}));

// document.update goes through THE document patch door (Generative UI P0):
// the seam is what the verb hands `applyDocumentPatch`.
const patch = vi.hoisted(() => ({
  apply: vi.fn(async (input: unknown) => ({ status: "applied", input })),
}));
// The session side of a document question: an in-memory session, so the REAL
// materializer rules run behind the verb (see the `document.update` questions).
const askSession = vi.hoisted(() => ({
  filed: [] as Array<{ sessionId: string; slots: unknown[] }>,
  stored: [] as unknown[],
}));
vi.mock("../document-patch/ask-slots.js", () => ({
  readAskSession: async () => ({
    status: "active",
    expectedOutputs: askSession.stored as never[],
  }),
  buildAskSlot: async (spec: Record<string, unknown>) => ({
    kind: "ask",
    owner: "human",
    ...spec,
  }),
  fileAskSlots: async (a: { sessionId: string; slots: unknown[] }) => {
    askSession.filed.push({ sessionId: a.sessionId, slots: a.slots });
    askSession.stored.push(...a.slots);
    return { status: "updated" };
  },
}));
vi.mock("../document-patch/apply-document-patch.js", () => ({
  applyDocumentPatch: patch.apply,
  loadPatchDocument: async () => ({ contentRevision: 7 }),
}));

import { BUILTIN_VERBS, READ_ONLY_BUILTIN_VERBS } from "./builtin-verbs.js";

const ENTITY_ID = "33333333-3333-4333-8333-333333333333";

describe("W6 read/resolve verbs — registry", () => {
  it("registers all six verbs", () => {
    for (const v of [
      "entity.query",
      "channel.resolve",
      "channel.ensure",
      "graph.relations",
      "graph.link",
      "feed.read",
    ]) {
      expect(typeof BUILTIN_VERBS[v]).toBe("function");
    }
  });

  // EXACT equality on purpose. Every member of this set AUTO-RUNS with no
  // proposal, so the set growing is a governance change, not a refactor. When
  // this fails, the question is never "update the list" — it is "was this verb
  // deliberately made auto-running, and is its rationale written down?". Three
  // verbs were added between 08-19 and 08-31; each had its own dedicated test
  // and a documented reason in `builtin-verbs.ts`, and this list was still the
  // last place to find out.
  it("marks the reads (+ ai.generate pure-compute) as read-only (writes flow through the gate)", () => {
    expect([...READ_ONLY_BUILTIN_VERBS].sort()).toEqual([
      // ai.generate is pure compute (no mutation) → auto-runs like the reads.
      "ai.generate",
      // automation.recommend_health — the automation-health WARDEN. Same
      // rationale as the three governance recommenders below: it mutates NO
      // graph data (it files pending `automation.health_advisory` review items
      // through the `insertPendingProposal` one door, and approving one of
      // those writes nothing at all — it pauses and archives no automation), so
      // the daily calibration cron must be able to auto-run it. Read-only here
      // is a "no graph mutation, safe to auto-run" claim and NOT an
      // authorization claim: the handler gates on `assertPodAdmin(ctx.userId)`
      // because it scans every user's automations pod-wide.
      "automation.recommend_health",
      // channel.history (channels wave lane D, 2026-11-03): a person's
      // channels' messages and proposed messages, read through the channel
      // floor and the proposal floor; it writes nothing, and a playbook check
      // ("did they reply?") must not stall behind a proposal.
      "channel.history",
      "channel.resolve",
      // connector.health_check mutates NO graph data — it only emits deduped
      // operator reconnect notices — so it auto-runs unattended in a cron feed.
      "connector.health_check",
      // design.catalog / design.read (the design door, plan 0fc746f4 §2.6):
      // the installed catalog snapshot, and one design through the caller's
      // entity read floor. Write nothing; design.apply stays gated.
      "design.catalog",
      "design.read",
      // Four verbs joined while this file failed to COLLECT (a stale total
      // mock, 2026-09-25 → 2026-10-21), so this pin never saw them. Each
      // carries its written rationale beside READ_ONLY_BUILTIN_VERBS in
      // builtin-verbs.ts; re-pinned 2026-10-21 after reading it. The founder
      // sent the fourth, document.stamp_diagnostics, back behind a proposal the
      // same day: it writes (see the write-verb assertions below).
      // document.freeze_charts reads under the caller's floor and RETURNS
      // markdown; it writes nothing (create-report does).
      "document.freeze_charts",
      "document.read",
      "entity.query",
      "entity_facet.list",
      "feed.read",
      // governance.recommend_tighten mutates NO graph data — it only FILES
      // pending proposals (review items) via the `insertPendingProposal` one
      // door, so it auto-runs in its daily cron automation exactly like
      // connector.health_check; a propose verdict on the verb itself would
      // stall the flow it lives in. Read-only here means "no graph mutation,
      // safe to auto-run" — it is NOT an authorization claim: the handler
      // gates on `assertPodAdmin(ctx.userId)` because it scans every agent
      // pod-wide and files proposals attributed to other users.
      // The two calibration twins, added after this list was first written.
      // Same rationale, verbatim: they file review items and mutate no graph
      // data, so a propose verdict on the VERB would stall the daily cron they
      // live in. Each also carries its own dedicated read-only test.
      // (Sorted position — the assertion compares against `.sort()`.)
      "governance.recommend_raise_ceiling",
      // A third calibration twin (12016911b): files a pending_proposal_cap
      // raise review item for blocked agents; same rationale.
      "governance.recommend_raise_proposal_cap",
      "governance.recommend_tighten",
      "governance.recommend_tighten_posture",
      "graph.neighbours",
      "graph.relations",
      // http.get_json (W3-6) GETs a public JSON API on a host the pod allows
      // and returns the parsed JSON; it writes nothing. Adding a host
      // (http.allow_host) is a write and stays gated.
      "http.get_json",
      // lens.page — the lens page read (signals.list under the caller's floor),
      // a refresher's grounding read; writes nothing, so it must auto-run in
      // the refresher flow.
      "lens.page",
      // library.add_status reads the caller's own add job and the library
      // through the caller's floor; the count was taken when the job closed.
      // library.add itself is a write and stays gated.
      "library.add_status",
      // library.search reads a pod library through the caller's floor, or a
      // computer library's read recipe through computer.run_recipe's gate
      // (suppressProposal); it mutates nothing in the pod.
      "library.search",
      "market.search",
      // measure.check — one cell-bridge read op under the caller's floor,
      // compared with a criterion's bar; writes nothing. The evaluator runs
      // it with suppressProposal, so it must auto-run.
      "measure.check",
      // message.interpret files a human-governed PENDING proposal and never a
      // direct graph write (no agentUserId is threaded, so submitCaptureGraph
      // always proposes). Governance lives on the proposal it emits, not on
      // running interpret.
      "message.interpret",
      // messaging.accounts (channels wave lane D): the caller's own connected
      // accounts (labels and ids), the account source of send_message's input
      // map. Reads only; the send itself (messaging.send) stays gated.
      "messaging.accounts",
      // pdf.info (PDF tools W1) reads one PDF the caller may read and returns
      // the pod's own engine's report; it creates nothing. The other pdf.*
      // verbs make a new file and stay gated.
      "pdf.info",
      // perf.report (0570): pod-wide statement and tool timings; writes
      // nothing, and gates itself (owner or admin with full access).
      "perf.report",
      // pod_health.read_section (pod health W2, lane G): one health section
      // through the diagnose read (`readHealthSection`); writes nothing, and
      // gates itself on the diagnose rule (owner or admin with full access;
      // a narrowed limit is told `withheld`, a member is refused).
      "pod_health.read_section",
      // snippet.render reads a snippet (and a subject's fields) through the
      // caller's floor and returns text; it writes nothing.
      "snippet.render",
      // storybook.changed (components as pod entities, plan 48854969 §9): the
      // ui-components changed since their review, read through the caller's
      // entity read floor; it writes nothing. storybook.sync stays gated.
      "storybook.changed",
      // web.read reads a public page (or a read-only reader verb through its
      // own gate); it mutates nothing in the pod.
      "web.read",
      // web.search runs a named search provider through its own gate; it
      // mutates nothing in the pod.
      "web.search",
    ]);
    expect(READ_ONLY_BUILTIN_VERBS.has("channel.ensure")).toBe(false);
    expect(READ_ONLY_BUILTIN_VERBS.has("graph.link")).toBe(false);
    // The new entity/document WRITE verbs must NOT be read-only — they flow the
    // full capability gate (agent-without-grant → propose), never auto-run.
    expect(READ_ONLY_BUILTIN_VERBS.has("entity.create")).toBe(false);
    expect(READ_ONLY_BUILTIN_VERBS.has("entity.update")).toBe(false);
    expect(READ_ONLY_BUILTIN_VERBS.has("document.create")).toBe(false);
    expect(READ_ONLY_BUILTIN_VERBS.has("document.update")).toBe(false);
    // It writes the document's metadata (founder, 2026-10-21).
    expect(READ_ONLY_BUILTIN_VERBS.has("document.stamp_diagnostics")).toBe(
      false
    );
  });
});

describe("channel.resolve", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the entity's bound channel, read through the access layer", async () => {
    h.findMany.mockResolvedValueOnce([
      { id: "ch-bound", channelType: "thread", updatedAt: new Date() },
      { id: "ch-old", channelType: "thread", updatedAt: new Date() },
    ]);

    const out = (await BUILTIN_VERBS["channel.resolve"](
      { contextObjectType: "entity", contextObjectId: ENTITY_ID },
      { userId: "u1", workspaceId: "ws1" }
    )) as { channelId: string | null; channels: unknown[] };

    // First (most-recent) row is the resolved channel.
    expect(out.channelId).toBe("ch-bound");
    expect(out.channels).toHaveLength(2);

    // Read went THROUGH scopedDb.findMany on the channels table (never a raw
    // cross-workspace select).
    const [table, opts] = h.findMany.mock.calls[0]!;
    expect((table as { __table: string }).__table).toBe("channels");
    // The WHERE resolves BY the entity's context binding.
    const anded = (opts as { where: { xs: Array<{ val: unknown }> } }).where.xs;
    expect(anded.some((c) => c.val === ENTITY_ID)).toBe(true);
  });

  it("returns channelId null when the entity has no bound channel", async () => {
    h.findMany.mockResolvedValueOnce([]);
    const out = (await BUILTIN_VERBS["channel.resolve"](
      { contextObjectType: "entity", contextObjectId: ENTITY_ID },
      { userId: "u1", workspaceId: "ws1" }
    )) as { channelId: string | null };
    expect(out.channelId).toBeNull();
  });
});

describe("entity.query — honors the workspace floor", () => {
  beforeEach(() => vi.clearAllMocks());

  it("scopes the read to the acting workspace lens via AccessContext", async () => {
    h.findMany.mockResolvedValueOnce([{ id: "e1" }, { id: "e2" }]);

    const out = (await BUILTIN_VERBS["entity.query"](
      { profileSlug: "task" },
      { userId: "u1", workspaceId: "ws1" }
    )) as { entities: unknown[]; count: number };

    expect(out.count).toBe(2);
    // Identity = the operator; floor = the acting workspace lens.
    expect(h.operator).toHaveBeenCalledWith({ userId: "u1" });
    expect(h.withLens).toHaveBeenCalledWith("ws1");
    // Read went through scopedDb.findMany on entities (auto-applies visibility).
    const [table] = h.findMany.mock.calls[0]!;
    expect((table as { __table: string }).__table).toBe("entities");
  });

  it("an explicit workspaceId param overrides the acting lens", async () => {
    const WS_OTHER = "44444444-4444-4444-8444-444444444444";
    h.findMany.mockResolvedValueOnce([]);
    await BUILTIN_VERBS["entity.query"](
      { profileSlug: "task", workspaceId: WS_OTHER },
      { userId: "u1", workspaceId: "ws1" }
    );
    expect(h.withLens).toHaveBeenCalledWith(WS_OTHER);
  });

  it("a pod-wide run (no workspace) uses the full user floor (undefined lens, not globals-only)", async () => {
    h.findMany.mockResolvedValueOnce([]);
    await BUILTIN_VERBS["entity.query"](
      { profileSlug: "task" },
      { userId: "u1", workspaceId: null }
    );
    expect(h.withLens).toHaveBeenCalledWith(undefined);
  });
});

describe("document.update — through the patch door, never the editor save", () => {
  const DOC = "44444444-4444-4444-8444-444444444444";
  beforeEach(() => patch.apply.mockClear());

  it("an automation's run (no agent identity) is still a MACHINE writer, base pinned", async () => {
    await BUILTIN_VERBS["document.update"]!(
      { documentId: DOC, content: "New body", title: "Weekly" },
      { userId: "u1", workspaceId: null, sessionId: "run-1" }
    );
    expect(patch.apply).toHaveBeenCalledWith({
      userId: "u1",
      agentUserId: null,
      systemAuthor: "verb:document.update",
      documentId: DOC,
      baseRevision: 7,
      ops: [
        { op: "replace_all", content: "New body" },
        { op: "set_title", title: "Weekly" },
      ],
      allowRemovingEmbeds: undefined,
      provenanceSessionId: "run-1",
      // `sessionId` here may be body-named: provenance, never a verified session.
      ambientSessionId: null,
    });
  });

  it("an agent's run carries its identity and passes its ops as sent", async () => {
    const ops = [
      { op: "upsert_section", id: "status", title: "Status", body: "x" },
    ];
    await BUILTIN_VERBS["document.update"]!(
      { documentId: DOC, ops, baseRevision: 3 },
      { userId: "u1", workspaceId: null, agentUserId: "agent-1" }
    );
    const input = patch.apply.mock.calls[0]![0] as Record<string, unknown>;
    expect(input).toMatchObject({
      agentUserId: "agent-1",
      baseRevision: 3,
      ops,
      provenanceSessionId: null,
    });
    expect(input).not.toHaveProperty("systemAuthor");
  });

  it("an automation run writes as the run's agent, in the run's session (D4)", async () => {
    const ops = [
      { op: "upsert_section", id: "status", title: "Status", body: "x" },
    ];
    await BUILTIN_VERBS["document.update"]!(
      { documentId: DOC, ops },
      {
        userId: "agent-owner",
        workspaceId: null,
        automationRun: { sessionId: "run-1", agentUserId: "agent-owner" },
      }
    );
    const input = patch.apply.mock.calls[0]![0] as Record<string, unknown>;
    expect(input).toMatchObject({
      agentUserId: "agent-owner",
      provenanceSessionId: "run-1",
    });
    expect(input).not.toHaveProperty("systemAuthor");
  });

  describe("a question written through the verb", () => {
    const RUN = "6f1c2b0e-0a52-4c4e-9d33-2d6c0f6d9a11";
    const DEFINITION = [
      ":::synap-ask",
      "```json",
      JSON.stringify({
        key: "ship-it",
        label: "Ship it?",
        ask: { mode: "confirm" },
      }),
      "```",
      "",
      "Ship it?",
      ":::",
    ].join("\n");
    /** The patch door's materialization, with the rules the real door applies. */
    beforeEach(() => {
      askSession.filed = [];
      askSession.stored = [];
      patch.apply.mockImplementationOnce((async (input: {
        ops: never;
        userId: string;
        agentUserId: string;
        ambientSessionId?: string | null;
        provenanceSessionId?: string | null;
      }) => {
        const { materializeAskDefinitionsInOps } =
          await import("../document-patch/materialize-asks.js");
        return materializeAskDefinitionsInOps(input.ops, {
          userId: input.userId,
          agentUserId: input.agentUserId,
          sessionId: input.ambientSessionId ?? null,
          namedSessionId: input.provenanceSessionId ?? null,
        });
      }) as never);
    });
    const run = (ctx: Record<string, unknown>) =>
      BUILTIN_VERBS["document.update"]!(
        { documentId: DOC, ops: [{ op: "append", body: DEFINITION }] },
        { userId: "u1", workspaceId: null, ...ctx } as never
      );

    it("an agent run's definition is filed on the run's OWN session", async () => {
      await run({
        agentUserId: "agent-1",
        automationRun: { sessionId: RUN, agentUserId: "agent-1" },
      });
      expect(askSession.filed).toHaveLength(1);
      expect(askSession.filed[0]!.sessionId).toBe(RUN);
    });

    it("with no run session (a REST call naming a sessionId) it is refused, nothing filed", async () => {
      await expect(
        run({ agentUserId: "agent-1", sessionId: RUN })
      ).rejects.toThrow(/synap_start_session/);
      expect(askSession.filed).toEqual([]);
    });
  });

  it("a calling agent's own identity and session win over the run's", async () => {
    await BUILTIN_VERBS["document.update"]!(
      { documentId: DOC, content: "x", baseRevision: 1 },
      {
        userId: "u1",
        workspaceId: null,
        agentUserId: "agent-1",
        sessionId: "own-session",
        automationRun: { sessionId: "run-1", agentUserId: "agent-owner" },
      }
    );
    expect(patch.apply.mock.calls[0]![0]).toMatchObject({
      agentUserId: "agent-1",
      provenanceSessionId: "own-session",
    });
  });

  it("refuses a call that changes nothing", async () => {
    await expect(
      BUILTIN_VERBS["document.update"]!(
        { documentId: DOC },
        { userId: "u1", workspaceId: null }
      )
    ).rejects.toThrow(/needs `content`, `title` or `ops`/);
    expect(patch.apply).not.toHaveBeenCalled();
  });
});
