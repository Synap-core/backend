/**
 * The judge reads the produced WORK, not its labels.
 *
 * Driven through the real `evaluateSession` judge rung: the IS judge is mocked
 * and its REQUEST is asserted — the produced document's body must be in the
 * `material` it receives. The outputs join, the floored content reads and the
 * storage download are faked at their seams (`listSessionOutputs`, `db`,
 * `storage`); what a fake cannot prove is the SQL floor itself
 * (`hydration-floor-owner-private.test.ts` pins `hydrationScopeWhere`).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  judgeCalls: [] as Array<{
    material: string;
    excludeModel?: string;
    criteria: Array<{
      key: string;
      hint?: string;
      output?: { key: string; kind: string; label: string };
    }>;
  }>,
  isCap: 16_000,
  outputs: [] as Array<Record<string, unknown>>,
  pending: [] as Array<Record<string, unknown>>,
  rowsByTable: new Map<unknown, Record<string, unknown>[]>(),
  bodies: new Map<string, string>(),
  outputsThrow: false,
  roomThrow: false,
  roomRefused: false,
  roomRows: [] as Array<{ authorType: string; content: string }>,
  roomCalls: [] as Array<Record<string, unknown>>,
  channelId: null as string | null,
  evalRows: [] as Array<Record<string, unknown>>,
  criteria: null as Array<Record<string, unknown>> | null,
  verdict: "pass" as "pass" | "fail" | "unmeasured",
}));

const SESSION_BASE = {
  id: "s-1",
  userId: "u-1",
  workspaceId: null,
  status: "active",
  goal: "An approved linkage plan",
  metadata: { modelId: "worker/model-a" },
  verificationReport: null,
  expectedOutputs: [
    { kind: "document", label: "Current-state audit", status: "done" },
  ],
  criteria: [
    {
      key: "mapped",
      statement: "The current state is mapped with file:line evidence",
      check: { kind: "judge" },
    },
  ],
};

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const chain = (_table: unknown, rows: Record<string, unknown>[]) => ({
    where: () =>
      Object.assign(Promise.resolve(rows), {
        orderBy: () => Promise.resolve(rows),
      }),
  });
  return {
    ...actual,
    db: {
      query: {
        focusSessions: {
          findFirst: vi.fn(async () => ({
            ...SESSION_BASE,
            ...(h.criteria ? { criteria: h.criteria } : {}),
            channelId: h.channelId,
          })),
        },
      },
      select: () => ({
        from: (table: unknown) => chain(table, h.rowsByTable.get(table) ?? []),
      }),
    },
  };
});
// The room's FILTERS (owner floor, deleted / ephemeral, human + agent only)
// run through the real door on PGlite in `judge-room.pglite.test.ts`; here
// the door's three outcomes (rows / refused / failed) feed the material.
vi.mock("../../../utils/query-channel-messages.js", async () => {
  const { TRPCError } = await import("@trpc/server");
  return {
    queryChannelMessages: vi.fn(
      async (_db: unknown, opts: Record<string, unknown>) => {
        h.roomCalls.push(opts);
        if (h.roomThrow) throw new Error("messages read failed");
        if (h.roomRefused)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Channel not found or access denied",
          });
        return h.roomRows; // newest first, as the door orders `desc`
      }
    ),
  };
});
vi.mock("@synap/storage", () => ({
  storage: {
    downloadBuffer: vi.fn(async (key: string) =>
      Buffer.from(h.bodies.get(key) ?? "", "utf-8")
    ),
  },
}));
// The per-kind floor builds SQL (subqueries) the fake db cannot run; the
// floor's own semantics are pinned by `hydration-floor-owner-private.test.ts`.
// Here the "floored out" case is the floored read returning no row.
vi.mock("../../object-graph/graph-service.js", () => ({
  hydrationScopeWhere: vi.fn(() => undefined),
}));
vi.mock("../session-outputs.js", () => ({
  listSessionOutputs: vi.fn(async () => {
    if (h.outputsThrow) throw new Error("outputs read failed");
    return { outputs: h.outputs, pendingExpected: h.pending };
  }),
}));
// Who else reads the grade runs through the real rules on PGlite in
// `grade-readers.pglite.test.ts`; here nobody does.
vi.mock("./grade-readers.js", () => ({
  otherGradeReaders: async () => [],
  readByAll: async (_kind: string, ids: string[]) => new Set(ids),
}));
vi.mock("./record.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./record.js")>();
  return {
    ...actual,
    listSessionEvaluations: vi.fn(async () => h.evalRows),
    recordSessionEvaluation: vi.fn(async () => ({
      status: "recorded",
      exhausted: false,
    })),
  };
});
// The REAL client and transport (`judgeSessionCriteria` →
// `postSessionIntelligence`) against a fake IS at `fetch`: it records each
// request and, like an IS whose zod cap is `h.isCap`, answers 400 to a
// larger `material`.
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/intelligence-client")>()),
  resolveIntelligenceService: vi.fn(async () => ({
    endpoint: "http://is",
    serviceApiKey: "k",
  })),
}));

import { documents, entities } from "@synap/database";
import { hydrationScopeWhere } from "../../object-graph/graph-service.js";
import { evaluateSession } from "./evaluate.js";
import { recordSessionEvaluation } from "./record.js";
import {
  buildJudgeMaterial,
  EVIDENCE_DETAIL_MAX,
  EVIDENCE_MAX,
  fairShares,
  LEGACY_IS_MATERIAL_MAX,
  MATERIAL_MAX,
} from "./judge-material.js";

const AUDIT_BODY =
  "## Audit\n- links writer: packages/database/src/utils/session-spawn.ts:104\n- graph fold: graph-service.ts:1601";

beforeEach(() => {
  h.judgeCalls = [];
  h.isCap = 16_000;
  h.verdict = "pass";
  vi.mocked(recordSessionEvaluation).mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      const payload = JSON.parse(init.body) as (typeof h.judgeCalls)[number];
      h.judgeCalls.push(payload);
      if (payload.material.length > h.isCap)
        return new Response(JSON.stringify({ error: "Validation error" }), {
          status: 400,
          statusText: "Bad Request",
        });
      return Response.json({
        decider: "llm",
        model: "judge/model-b",
        verdicts: payload.criteria.map((c) => ({
          key: c.key,
          verdict: h.verdict,
          rationale: "cites it",
        })),
      });
    })
  );
  h.outputsThrow = false;
  h.pending = [];
  h.roomThrow = false;
  h.roomRefused = false;
  h.roomRows = [];
  h.roomCalls = [];
  h.channelId = null;
  h.evalRows = [];
  h.criteria = null;
  h.bodies = new Map([["k/audit.md", AUDIT_BODY]]);
  h.rowsByTable = new Map<unknown, Record<string, unknown>[]>([
    [
      documents,
      [
        {
          id: "d-1",
          title: "Linkage audit",
          type: "markdown",
          mimeType: "text/markdown",
          storageKey: "k/audit.md",
        },
      ],
    ],
    [
      entities,
      [
        {
          id: "e-1",
          title: "Lessons",
          preview: "Prior art: Linear, Notion, Height",
          properties: {},
          documentId: null,
        },
      ],
    ],
  ]);
  h.outputs = [
    {
      kind: "document",
      refId: "d-1",
      title: "Linkage audit",
      expected: { label: "Current-state audit" },
    },
    { kind: "entity", refId: "e-1", title: "Lessons" },
  ];
});

describe("judge rung — material is the work, not the labels", () => {
  it("the judge receives the produced document's body and the entity's text", async () => {
    const out = await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(out.status).toBe("evaluated");
    expect(h.judgeCalls).toHaveLength(1);
    const { material, excludeModel } = h.judgeCalls[0]!;
    expect(material).toContain("graph-service.ts:1601");
    expect(material).toContain('(for "Current-state audit")');
    expect(material).toContain("Prior art: Linear, Notion, Height");
    // Every content read went through the owner's per-kind floor.
    expect(hydrationScopeWhere).toHaveBeenCalledWith(
      "document",
      documents,
      "u-1"
    );
    expect(hydrationScopeWhere).toHaveBeenCalledWith("entity", entities, "u-1");
    // The model that did the work never grades it.
    expect(excludeModel).toBe("worker/model-a");
  });

  it("a produced item the owner cannot see (floored out) never reaches the judge", async () => {
    h.rowsByTable.set(documents, []);
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls[0]!.material).not.toContain("graph-service.ts:1601");
  });

  it("…and the judge is TOLD it exists and why its content is not shown (finding d294ec18)", async () => {
    // It was dropped without a word: the judge graded as if the session had
    // produced one item fewer.
    h.rowsByTable.set(documents, []);
    h.rowsByTable.set(entities, []);
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    const { material } = h.judgeCalls[0]!;
    expect(material).toContain(
      '### document: Linkage audit (for "Current-state audit") — content not shown: the session owner cannot read it'
    );
    expect(material).toContain(
      "### entity: Lessons — content not shown: the session owner cannot read it"
    );
    expect(material).not.toContain("Prior art: Linear");
  });

  it("a failed outputs read is 'the judge could not run', never a verdict over labels", async () => {
    h.outputsThrow = true;
    const out = await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls).toHaveLength(0);
    expect(out.status === "evaluated" && out.results[0]).toMatchObject({
      key: "mapped",
      status: "skipped",
    });
  });
});

/**
 * Ticket 0b401e: an outcome pointed at a document made outside the session
 * (`synap doc create`) by its `ref`; no artifact row joined it, so the judge
 * said "not in the material" and graded unmeasured. A declared output's ref
 * is now read like produced work, through the same floor.
 */
describe("judge rung — a declared output's ref is read like produced work", () => {
  const PLAN_ID = "aaaaaaaa-1111-4111-8111-111111111111";
  const planRow = {
    id: PLAN_ID,
    title: "Linkage plan",
    type: "markdown",
    mimeType: "text/markdown",
    storageKey: "k/plan.md",
  };
  beforeEach(() => {
    h.pending = [
      {
        kind: "document",
        label: "Linkage plan",
        ref: { kind: "document", id: PLAN_ID },
      },
    ];
    h.bodies.set(
      "k/plan.md",
      "## Plan\n- every door mapped: hub/sessions.ts:88"
    );
  });

  it("the document an outcome points at reaches the judge, under its slot", async () => {
    h.rowsByTable.set(documents, [...h.rowsByTable.get(documents)!, planRow]);
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    const { material } = h.judgeCalls[0]!;
    expect(material).toContain("hub/sessions.ts:88");
    expect(material).toContain('(for "Linkage plan")');
    expect(material).toContain("graph-service.ts:1601");
  });

  // Reverting line: judge-material `isBoardDocument(row.type) ? … : text`.
  it("a board reaches the judge without its cards' copies of records", async () => {
    h.bodies.set(
      "k/plan.md",
      JSON.stringify({
        store: {
          "shape:note": { type: "sticky", props: { content: "Call Ana" } },
          "shape:card": {
            type: "entityCard",
            props: { title: "Ana", properties: { note: "secret-field" } },
          },
        },
      })
    );
    h.rowsByTable.set(documents, [
      ...h.rowsByTable.get(documents)!,
      { ...planRow, type: "whiteboard", mimeType: "application/json" },
    ]);
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    const { material } = h.judgeCalls[0]!;
    expect(material).toContain("Call Ana");
    expect(material).not.toContain("secret-field");
  });

  it("a ref the owner cannot read (floored out) is still dropped", async () => {
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls[0]!.material).not.toContain("hub/sessions.ts:88");
  });

  it("…named by its SLOT label, with why its content is not shown", async () => {
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls[0]!.material).toContain(
      '### document: Linkage plan (for "Linkage plan") — content not shown: the session owner cannot read it'
    );
  });

  it("an undelivered slot whose ref is a link or a kind the judge does not read is named, one line each", async () => {
    h.pending = [
      {
        kind: "pull_request",
        label: "PR #12",
        ref: { url: "https://github.com/Synap-core/backend/pull/12" },
      },
      {
        kind: "playbook",
        label: "Release playbook",
        ref: { kind: "playbook", id: "bbbbbbbb-2222-4222-8222-222222222222" },
      },
    ];
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    const { material } = h.judgeCalls[0]!;
    expect(material).toContain(
      '### link: PR #12 (for "PR #12") — content not shown: a link (https://github.com/Synap-core/backend/pull/12), which the judge cannot open'
    );
    expect(material).toContain(
      '### playbook: Release playbook (for "Release playbook") — content not shown: a playbook, whose content the judge does not read'
    );
    // The produced work is still read whole beside them.
    expect(material).toContain("graph-service.ts:1601");
  });
});

describe("judge rung — a criterion is judged on the output it names (W4)", () => {
  it("sends the output a criterion names by outputKey, and none for one that names no output", async () => {
    h.criteria = [
      {
        key: "mapped",
        statement: "The current state is mapped with file:line evidence",
        check: { kind: "judge" },
        outputKey: "current-state-audit",
      },
      {
        // Shares the slot's key but names no output: judged on the whole work.
        key: "current-state-audit",
        statement: "The audit is readable",
        check: { kind: "judge" },
      },
    ];
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls).toHaveLength(1);
    expect(h.judgeCalls[0]!.criteria.map((c) => [c.key, c.output])).toEqual([
      [
        "mapped",
        {
          key: "current-state-audit",
          kind: "document",
          label: "Current-state audit",
        },
      ],
      ["current-state-audit", undefined],
    ]);
  });
});

describe("judge rung — never cites its own earlier verdict", () => {
  const row = (criterionKey: string, rationale: string) => ({
    id: `r-${criterionKey}`,
    sessionId: "s-1",
    criterionKey,
    verdict: "fail",
    evaluatorKind: criterionKey === "mapped" ? "judge" : "evidence",
    evaluatorId: null,
    evidence: {},
    rationale,
    createdAt: new Date("2026-10-13T10:00:00Z"),
  });

  it("the criterion's own earlier verdict is withheld from its retry; other criteria's stay, framed as NOT evidence", async () => {
    h.evalRows = [
      row("mapped", "OWN-PRIOR-VERDICT"),
      row("other", "OTHER-CHECK"),
    ];
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls).toHaveLength(1);
    const { material } = h.judgeCalls[0]!;
    expect(material).not.toContain("OWN-PRIOR-VERDICT");
    expect(material).toContain("OTHER-CHECK");
    expect(material).toContain("context, NOT evidence");
  });

  it("no section at all when only the judged criterion has earlier rows", () => {
    const material = buildJudgeMaterial(
      { goal: "g", expectedOutputs: [], verificationReport: null },
      [{ criterionKey: "mapped", verdict: "fail", rationale: "OWN" }],
      undefined,
      [],
      undefined,
      MATERIAL_MAX,
      new Set(["mapped"])
    );
    expect(material).not.toContain("OWN");
    expect(material).not.toContain("PRIOR VERDICTS");
  });
});

describe("judge rung — an IS still capped at 8000 (deploy order)", () => {
  const bigBody = `${"x".repeat(30_000)}\nEND-EVIDENCE`;

  it("a refused request is retried ONCE with material rebuilt at the old cap, and graded", async () => {
    h.isCap = LEGACY_IS_MATERIAL_MAX;
    h.bodies.set("k/audit.md", bigBody);
    const out = await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls).toHaveLength(2);
    expect(h.judgeCalls[0]!.material.length).toBeGreaterThan(
      LEGACY_IS_MATERIAL_MAX
    );
    const retried = h.judgeCalls[1]!.material;
    expect(retried.length).toBeLessThanOrEqual(LEGACY_IS_MATERIAL_MAX);
    // Rebuilt by the builder (fair budget, head + tail), not a blind cut.
    expect(retried).toContain("END-EVIDENCE");
    expect(retried).toContain("Prior art: Linear, Notion, Height");
    expect(out.status === "evaluated" && out.results[0]).toMatchObject({
      key: "mapped",
      status: "recorded",
      verdict: "pass",
    });
  });

  it("a material the current IS accepts is sent once", async () => {
    h.bodies.set("k/audit.md", bigBody);
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls).toHaveLength(1);
  });

  it("a refusal that persists is 'the judge could not run' — no third call", async () => {
    h.isCap = 10;
    const out = await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls).toHaveLength(2);
    expect(out.status === "evaluated" && out.results[0]).toMatchObject({
      key: "mapped",
      status: "skipped",
      failureClass: "bad_request",
    });
  });
});

/**
 * Finding d294ec18 (A3): a judge `unmeasured` over CLIPPED material spent one
 * of the criterion's two attempts, so a criterion whose work did not fit was
 * handed to the person without ever being checked. Such a row is now marked
 * (`evidence.materialClipped`) and `criterionAttempts` does not count it as
 * an attempt; the bound and the escalation are pinned on a real database in
 * `session-evaluations.pglite.test.ts`.
 */
describe("judge rung — an unmeasured over CLIPPED material is marked, so it spends no attempt", () => {
  const recorded = () =>
    vi.mocked(recordSessionEvaluation).mock.calls.map(([p]) => p);

  it("an unmeasured over a cut material is recorded with the mark, and the outcome says why", async () => {
    h.verdict = "unmeasured";
    h.bodies.set("k/audit.md", "x".repeat(30_000));
    const out = await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls[0]!.material.startsWith("NOTE: CLIPPED MATERIAL")).toBe(
      true
    );
    expect(recorded()).toEqual([
      expect.objectContaining({
        criterionKey: "mapped",
        verdict: "unmeasured",
        evaluatorKind: "judge",
        evidence: { materialClipped: true },
      }),
    ]);
    expect(out.status === "evaluated" && out.results[0]).toMatchObject({
      status: "recorded",
      verdict: "unmeasured",
      reason:
        "The judge read cut material, so this unmeasured does not spend one of the agent's attempts.",
    });
  });

  it("an unmeasured over a WHOLE material carries no mark", async () => {
    h.verdict = "unmeasured";
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls[0]!.material).not.toContain("CLIPPED MATERIAL");
    expect(recorded()).toHaveLength(1);
    expect(recorded()[0]!.evidence).toBeUndefined();
  });

  it("a FAIL over a cut material is a verdict on the work: no mark", async () => {
    h.verdict = "fail";
    h.bodies.set("k/audit.md", "x".repeat(30_000));
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(recorded()).toHaveLength(1);
    expect(recorded()[0]!.evidence).toBeUndefined();
  });

  it("the mark follows the material the verdict was given over: whole at 16000, refused, CUT at the 8000 retry", async () => {
    h.verdict = "unmeasured";
    h.isCap = LEGACY_IS_MATERIAL_MAX;
    h.bodies.set("k/audit.md", "x".repeat(12_000));
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls).toHaveLength(2);
    expect(h.judgeCalls[0]!.material).not.toContain("CLIPPED MATERIAL");
    expect(h.judgeCalls[1]!.material.startsWith("NOTE: CLIPPED MATERIAL")).toBe(
      true
    );
    expect(recorded()[0]!.evidence).toEqual({ materialClipped: true });
  });
});

describe("judge rung — a judge that could not run says why in words", () => {
  const answer = (status: number, statusText: string, body: unknown) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(body, { status, statusText }))
    );

  it("an IS quota refusal (429 + failure envelope) is the account's quota, not the raw body", async () => {
    answer(429, "Too Many Requests", {
      error: "Token quota exceeded",
      message: "Monthly token quota exceeded for this account",
      failure: { code: "account_quota_exceeded", retryable: false },
    });
    const out = await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    const result = out.status === "evaluated" ? out.results[0] : undefined;
    expect(result).toMatchObject({
      key: "mapped",
      status: "skipped",
      failureClass: "account_quota",
    });
    expect(result?.reason).toMatch(
      /^The AI judge could not run: This pod is out of AI credits, so chat and agents are paused\./
    );
    expect(result?.reason).not.toContain("HTTP 429");
    expect(result?.reason).not.toContain("Token quota exceeded");
  });

  it("the IS's generic 502 'Judge error' (no envelope) is classified from its status", async () => {
    answer(502, "Bad Gateway", {
      error: "Judge error",
      message: "provider exploded",
    });
    const out = await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    const result = out.status === "evaluated" ? out.results[0] : undefined;
    expect(result).toMatchObject({
      status: "skipped",
      failureClass: "upstream",
    });
    expect(result?.reason).toContain("The AI service returned a server error.");
    expect(result?.reason).not.toContain("provider exploded");
  });
});

describe("buildJudgeMaterial — budget", () => {
  it("stays within the IS limit and truncates content, keeping every item's header", () => {
    const huge = "x".repeat(50_000);
    const material = buildJudgeMaterial(
      { goal: "g", expectedOutputs: [], verificationReport: null },
      [],
      undefined,
      [
        { kind: "document", title: "A", text: huge },
        { kind: "document", title: "B", text: huge },
      ]
    );
    expect(material.length).toBeLessThanOrEqual(MATERIAL_MAX);
    expect(material).toContain("### document: A");
    expect(material).toContain("### document: B");
    expect(material).toMatch(/…\[clipped: \d+ chars omitted\]…/);
  });
});

describe("judge rung — the session room is part of the material", () => {
  it("the judge reads the room's latest human + agent messages, oldest first", async () => {
    h.channelId = "ch-1";
    h.roomRows = [
      { authorType: "ai_agent", content: "FRICTION LOG: 3 retries on deploy" },
      { authorType: "human", content: "please log friction as you go" },
    ];
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    // Read AS THE OWNER: the door gates the channel on the owner's floor.
    expect(h.roomCalls[0]).toMatchObject({ channelId: "ch-1", userId: "u-1" });
    const { material } = h.judgeCalls[0]!;
    expect(material).toContain("SESSION ROOM (latest 2 messages");
    expect(material).toContain("[agent] FRICTION LOG: 3 retries on deploy");
    expect(material.indexOf("[person] please log")).toBeLessThan(
      material.indexOf("[agent] FRICTION LOG")
    );
  });

  it("a FAILED room read is stated in the material, and the judge still runs", async () => {
    h.channelId = "ch-1";
    h.roomThrow = true;
    const out = await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(out.status).toBe("evaluated");
    expect(h.judgeCalls[0]!.material).toContain(
      "SESSION ROOM: unavailable — the room could not be read (messages read failed)"
    );
  });

  it("ONE long message among short ones reaches the judge WHOLE — no per-message cut", async () => {
    // The live case: gate outputs posted as one ~1.7k-char room message, then
    // evaluate — the judge got an 800-char fragment and answered unmeasured.
    h.channelId = "ch-1";
    const gateOutput = `GATE-HEAD vitest run\n${"✓ passes\n".repeat(190)}GATE-TAIL 42 passed`;
    expect(gateOutput.length).toBeGreaterThan(1_700);
    h.roomRows = [
      { authorType: "ai_agent", content: gateOutput },
      { authorType: "human", content: "post the gate output here" },
      { authorType: "ai_agent", content: "running the gates now" },
    ];
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    const { material } = h.judgeCalls[0]!;
    expect(material).toContain(`[agent] ${gateOutput}`);
    expect(material).not.toContain("[clipped:");
    expect(material).not.toContain("CLIPPED MATERIAL");
  });

  it("…and still whole when the material is rebuilt for an IS capped at 8000", async () => {
    h.channelId = "ch-1";
    h.isCap = LEGACY_IS_MATERIAL_MAX;
    h.bodies.set("k/audit.md", "x".repeat(30_000));
    const gateOutput = `GATE-HEAD ${"y".repeat(1_700)} GATE-TAIL`;
    h.roomRows = [
      { authorType: "ai_agent", content: gateOutput },
      { authorType: "human", content: "post the gate output here" },
    ];
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls).toHaveLength(2);
    const retried = h.judgeCalls[1]!.material;
    expect(retried.length).toBeLessThanOrEqual(LEGACY_IS_MATERIAL_MAX);
    // The long DOCUMENT is what gets cut; the room's one message is not.
    expect(retried).toContain(`[agent] ${gateOutput}`);
    expect(
      retried.startsWith(
        "NOTE: CLIPPED MATERIAL — 1 of 3 sections below was cut"
      )
    ).toBe(true);
  });

  it("a room the owner cannot read is stated as NOT READABLE, and the judge still runs", async () => {
    h.channelId = "someone-elses-room";
    h.roomRefused = true;
    h.roomRows = [{ authorType: "human", content: "PRIVATE-WORDS" }];
    const out = await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(out.status).toBe("evaluated");
    const { material } = h.judgeCalls[0]!;
    expect(material).toContain("SESSION ROOM: not readable");
    expect(material).not.toContain("PRIVATE-WORDS");
  });
});

describe("buildJudgeMaterial — fair budget", () => {
  const S = { goal: "g", expectedOutputs: [], verificationReport: null };

  it("change-detector: MATERIAL_MAX is kept equal BY HAND to the IS JUDGE_MATERIAL_MAX (16000) — it does not read the IS", () => {
    expect(MATERIAL_MAX).toBe(16_000);
  });

  it("a long FIRST document cannot push a later document's content out", () => {
    const material = buildJudgeMaterial(S, [], undefined, [
      { kind: "document", title: "Huge", text: "x".repeat(60_000) },
      { kind: "document", title: "Later", text: "LATER-DOC-EVIDENCE" },
    ]);
    expect(material.length).toBeLessThanOrEqual(MATERIAL_MAX);
    expect(material).toContain("LATER-DOC-EVIDENCE");
  });

  it("evidence at the END of a long document survives the cut", () => {
    const material = buildJudgeMaterial(S, [], undefined, [
      {
        kind: "document",
        title: "Report",
        text: `${"x".repeat(60_000)}\nFRICTION: none observed`,
      },
    ]);
    expect(material).toContain("FRICTION: none observed");
    expect(material).toMatch(/…\[clipped: \d+ chars omitted\]…/);
  });

  it("budget a short item leaves goes to the long one (not split evenly)", () => {
    // The marker sits 5000 chars from the end: an even split keeps ~3.7k of
    // the tail; a fair (water-filled) share keeps ~7k.
    const long = `${"x".repeat(40_000)}TAIL-MARKER${"y".repeat(5_000)}`;
    const material = buildJudgeMaterial(S, [], undefined, [
      { kind: "document", title: "Short", text: "short" },
      { kind: "document", title: "Long", text: long },
    ]);
    expect(material).toContain("TAIL-MARKER");
  });

  it("a clipped room keeps its NEWEST messages, and earlier checks still fit", () => {
    const msgs = Array.from({ length: 20 }, (_, i) => ({
      author: "agent",
      text: `msg-${i} ${"z".repeat(790)}`,
    }));
    const material = buildJudgeMaterial(
      S,
      [{ criterionKey: "c", verdict: "unmeasured", rationale: "EARLIER-ROW" }],
      undefined,
      [{ kind: "document", title: "D", text: "q".repeat(30_000) }],
      { status: "ok", messages: msgs }
    );
    expect(material.length).toBeLessThanOrEqual(MATERIAL_MAX);
    expect(material).toContain("msg-19 ");
    expect(material).not.toContain("msg-0 ");
    expect(material).toContain("EARLIER-ROW");
  });

  it("a cut names how much it dropped, and the material opens with the CLIPPED note", () => {
    const material = buildJudgeMaterial(S, [], undefined, [
      { kind: "document", title: "Huge", text: "x".repeat(60_000) },
      { kind: "document", title: "Small", text: "SMALL-DOC" },
    ]);
    expect(material.length).toBeLessThanOrEqual(MATERIAL_MAX);
    expect(
      material.startsWith(
        "NOTE: CLIPPED MATERIAL — 1 of 2 sections below was cut"
      )
    ).toBe(true);
    // The count is the truth: kept + omitted = the document's length.
    const omitted = Number(
      /\[clipped: (\d+) chars omitted\]/.exec(material)![1]
    );
    const kept = (material.match(/x/g) ?? []).length;
    expect(kept + omitted).toBe(60_000);
    expect(material).toContain("SMALL-DOC");
  });

  it("the CLIPPED note counts cut of total sections and asks the judge to name a cut it answered unmeasured for", () => {
    const material = buildJudgeMaterial(
      S,
      [],
      undefined,
      [
        { kind: "document", title: "Huge", text: "x".repeat(60_000) },
        { kind: "document", title: "Small", text: "SMALL-DOC" },
      ],
      { status: "ok", messages: [{ author: "agent", text: "done" }] }
    );
    expect(
      material.startsWith(
        "NOTE: CLIPPED MATERIAL — 1 of 3 sections below was cut"
      )
    ).toBe(true);
    expect(material).toContain(
      "If you answer unmeasured because of a cut, say so in the rationale."
    );
    // Nothing dropped from the room: its heading stays the plain count.
    expect(material).toContain(
      "SESSION ROOM (latest 1 message, oldest first):"
    );
  });

  it("a material that fits whole carries no note and no mark", () => {
    const material = buildJudgeMaterial(
      S,
      [],
      undefined,
      [{ kind: "document", title: "D", text: "all of it" }],
      { status: "ok", messages: [{ author: "agent", text: "done" }] }
    );
    expect(material).not.toContain("CLIPPED");
    expect(material).not.toContain("[clipped:");
  });

  it("a room of 20 long messages stays bounded, and every message's cut is marked", () => {
    const msgs = Array.from({ length: 20 }, (_, i) => ({
      author: "agent",
      text: `msg-${i} ${"z".repeat(3_000)}`,
    }));
    const material = buildJudgeMaterial(S, [], undefined, [], {
      status: "ok",
      messages: msgs,
    });
    expect(material.length).toBeLessThanOrEqual(MATERIAL_MAX);
    expect(
      material.startsWith(
        "NOTE: CLIPPED MATERIAL — 1 of 1 section below was cut"
      )
    ).toBe(true);
    // The whole room fits a readable slice each: all 20, each clipped and
    // saying so.
    expect((material.match(/\[agent\] msg-\d+ /g) ?? []).length).toBe(20);
    expect(
      (material.match(/…\[clipped: \d+ chars omitted\]…/g) ?? []).length
    ).toBe(20);
  });

  it("a room too crowded for a readable slice each drops its OLDEST messages, marked", () => {
    const msgs = Array.from({ length: 20 }, (_, i) => ({
      author: "agent",
      text: `msg-${i} ${"z".repeat(3_000)}`,
    }));
    const material = buildJudgeMaterial(
      S,
      [],
      undefined,
      [
        { kind: "document", title: "A", text: "x".repeat(30_000) },
        { kind: "document", title: "B", text: "y".repeat(30_000) },
      ],
      { status: "ok", messages: msgs }
    );
    expect(material.length).toBeLessThanOrEqual(MATERIAL_MAX);
    const roomPart = material.slice(material.indexOf("SESSION ROOM"));
    expect(roomPart).toContain("msg-19 ");
    expect(roomPart).not.toContain("msg-0 ");
    // Kept messages are clipped (head + tail) and say so; the dropped ones
    // are named by ONE mark that opens the room.
    const kept = (roomPart.match(/\[agent\] msg-\d+ /g) ?? []).length;
    const marks = (roomPart.match(/…\[clipped: \d+ chars omitted\]…/g) ?? [])
      .length;
    expect(kept).toBeGreaterThan(1);
    expect(kept).toBeLessThan(20);
    expect(marks).toBe(kept + 1);
    // The heading counts what is SHOWN, and names how many older messages
    // were dropped (it used to say "latest 20" over a room showing fewer).
    expect(roomPart).not.toContain("latest 20 messages");
    expect(roomPart).toMatch(
      new RegExp(
        `^SESSION ROOM \\(latest ${kept} messages, oldest first; ${20 - kept} older dropped to fit\\):\\n…\\[clipped: \\d+ chars omitted\\]…\\n\\[agent\\] msg-\\d+ `
      )
    );
  });

  it("a room message clipped by the split counts as a clipped section", () => {
    const material = buildJudgeMaterial(S, [], undefined, [], {
      status: "ok",
      messages: [{ author: "agent", text: "w".repeat(40_000) }],
    });
    expect(material.length).toBeLessThanOrEqual(MATERIAL_MAX);
    expect(
      material.startsWith(
        "NOTE: CLIPPED MATERIAL — 1 of 1 section below was cut"
      )
    ).toBe(true);
    expect(material).toMatch(/\[clipped: \d+ chars omitted\]/);
  });

  it("an over-long goal cuts the GOAL, marked, and the produced work stays whole", () => {
    // Changed (finding d294ec18): this test used to pin "an over-long goal
    // cuts the WHOLE material" — the body was cut from its END, so the
    // produced documents and the room were what went first, and the judge
    // answered unmeasured over a material that kept the goal and dropped the
    // work. The head's own facts are now the part that is cut.
    const material = buildJudgeMaterial(
      { ...S, goal: `GOAL-HEAD ${"g".repeat(20_000)} GOAL-TAIL` },
      [],
      undefined,
      [{ kind: "document", title: "D", text: `${"y".repeat(5_000)}DOC-END` }]
    );
    expect(material.length).toBeLessThanOrEqual(MATERIAL_MAX);
    // The cut head counts as one section: the document is not cut.
    expect(
      material.startsWith(
        "NOTE: CLIPPED MATERIAL — 1 of 2 sections below was cut"
      )
    ).toBe(true);
    expect(material).toContain(`${"y".repeat(5_000)}DOC-END`);
    expect(material).toContain("GOAL-HEAD");
    expect(material).toContain("GOAL-TAIL");
    expect(material).toMatch(
      /GOAL-HEAD g+…\[clipped: \d+ chars omitted\]…g+ GOAL-TAIL/
    );
  });

  it("LAST RESORT: headers alone over the budget — the whole body is cut, bounded, and the note counts it", () => {
    // Item headers are overhead, never cut by the fair shares: 40 titles of
    // 500 chars (~20.6k) cannot fit 16000 whatever the content gets. Only the
    // whole-body cut (`whole`) keeps the material under the IS cap (the IS
    // refuses anything over it).
    const produced = Array.from({ length: 40 }, (_, i) => ({
      kind: "document",
      title: `T${i}-${"t".repeat(500)}`,
      text: `body ${i}`,
    }));
    const material = buildJudgeMaterial(S, [], undefined, produced);
    expect(material.length).toBeLessThanOrEqual(MATERIAL_MAX);
    // The whole cut is one more section, on both sides of the count.
    expect(material).toMatch(
      /^NOTE: CLIPPED MATERIAL — \d+ of 41 sections below (was|were) cut/
    );
    // Cut from the end, marked, the start kept.
    expect(material).toMatch(/\[clipped: \d+ chars omitted\]…$/);
    expect(material).toContain(`### document: T0-`);
    expect(material).not.toContain("### document: T39-");
  });

  it("an oversized POSTED EVIDENCE head no longer pushes the produced documents and the room out (finding d294ec18)", () => {
    // The live shape: many evidence keys with long details, sent beside the
    // work. The evidence was a fixed, unbudgeted head; the whole body was
    // then cut from its end and the documents and room were dropped.
    const evidence = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [
        `gate-${i}`,
        { passed: true, detail: `GATE-${i} ${"e".repeat(1_990)}` },
      ])
    );
    const doc = `DOC-START ${"y".repeat(3_000)} DOC-END`;
    const material = buildJudgeMaterial(
      S,
      [],
      evidence,
      [{ kind: "document", title: "Report", text: doc }],
      { status: "ok", messages: [{ author: "agent", text: "ROOM-PROOF" }] }
    );
    expect(material.length).toBeLessThanOrEqual(MATERIAL_MAX);
    expect(material).toContain(doc);
    expect(material).toContain("[agent] ROOM-PROOF");
    // The evidence still says what was posted, marked as cut.
    expect(material).toContain("POSTED EVIDENCE:\n- gate-0: passed — GATE-0 ");
    expect(
      material.startsWith(
        "NOTE: CLIPPED MATERIAL — 1 of 3 sections below was cut"
      )
    ).toBe(true);
  });

  it("posted evidence: one key's detail is capped (head + tail kept, marked) and the NOTE says so", () => {
    const material = buildJudgeMaterial(
      S,
      [],
      {
        tsc: {
          passed: false,
          detail: `DETAIL-HEAD ${"d".repeat(1_900)} DETAIL-TAIL`,
        },
      },
      []
    );
    const line = material
      .split("\n")
      .find((l) => l.startsWith("- tsc: failed — "))!;
    expect(line).toBeDefined();
    expect(line.length - "- tsc: failed — ".length).toBeLessThanOrEqual(
      EVIDENCE_DETAIL_MAX
    );
    expect(line).toContain("DETAIL-HEAD");
    expect(line).toContain("DETAIL-TAIL");
    expect(line).toMatch(/…\[clipped: \d+ chars omitted\]…/);
    expect(
      material.startsWith(
        "NOTE: CLIPPED MATERIAL — 1 of 1 section below was cut"
      )
    ).toBe(true);
  });

  it("posted evidence: all keys together stay under EVIDENCE_MAX; every shown key keeps its verdict, the rest are COUNTED", () => {
    const evidence = Object.fromEntries(
      Array.from({ length: 200 }, (_, i) => [
        `key-${i}`,
        { passed: i % 2 === 0, detail: "z".repeat(100) },
      ])
    );
    const material = buildJudgeMaterial(S, [], evidence, []);
    const section = material.slice(
      material.indexOf("POSTED EVIDENCE:\n") + "POSTED EVIDENCE:\n".length
    );
    expect(section.length).toBeLessThanOrEqual(EVIDENCE_MAX);
    const lines = section.split("\n");
    const omitted = /^- …(\d+) more evidence keys omitted to fit$/.exec(
      lines.at(-1)!
    );
    expect(omitted).not.toBeNull();
    const shown = lines.slice(0, -1);
    expect(shown.length + Number(omitted![1])).toBe(200);
    shown.forEach((l, i) =>
      expect(
        l.startsWith(`- key-${i}: ${i % 2 === 0 ? "passed" : "failed"}`)
      ).toBe(true)
    );
    expect(
      material.startsWith(
        "NOTE: CLIPPED MATERIAL — 1 of 1 section below was cut"
      )
    ).toBe(true);
  });

  it("posted evidence that fits is shown whole, with no note", () => {
    const material = buildJudgeMaterial(
      S,
      [],
      {
        tsc: { passed: true, detail: "0 errors" },
        lint: { passed: false },
      },
      []
    );
    expect(material).toContain(
      "POSTED EVIDENCE:\n- tsc: passed — 0 errors\n- lint: failed"
    );
    expect(material).not.toContain("CLIPPED");
  });

  it("fairShares: short items keep everything, never over budget", () => {
    expect(fairShares([10, 1000, 1000], 1010)).toEqual([10, 500, 500]);
    expect(fairShares([5, 5], 100)).toEqual([5, 5]);
  });
});

/**
 * Criterion-scoped excerpt (option B1). The live case: criterion
 * "every-claim-sourced" on session a89be2e5 judged a ~3,800-word synthesis and
 * came back unmeasured — the material kept the head and tail of the document
 * (22,018 chars omitted) and the part the criterion was about sat in the cut
 * middle. When something must be cut, the material built FOR a criterion keeps
 * the document's outline and the sections its hint / statement point at, and
 * names every section it left out.
 */
describe("buildJudgeMaterial — criterion-scoped excerpt", () => {
  const S = { goal: "g", expectedOutputs: [], verificationReport: null };
  const part = (i: number) =>
    `## Part ${i}\nS${i}-BODY ${`Claim ${i}: demand rose in market ${i}. `.repeat(95)}\n\n`;
  /** ~38k chars; "## Sources" and "## Methods" sit in the middle, past the old head cut. */
  const LONG_DOC = [
    "# Synthesis\nOPENING-LINE a synthesis of the market.\n\n",
    ...[1, 2, 3, 4, 5].map(part),
    "## Sources\nSOURCES-MARKER [1] Smith 2024, [2] Lee 2025, [3] Okafor 2023.\n\n",
    "## Methods\nMETHODS-MARKER interviews, n=12, coded twice.\n\n",
    ...[6, 7, 8, 9, 10].map(part),
  ].join("");
  const SOURCED = {
    key: "every-claim-sourced",
    statement: "Every claim cites a source",
    hint: "the Sources section",
  };
  const doc = (text: string, extra: Record<string, string> = {}) => ({
    kind: "document",
    title: "Market synthesis",
    text,
    ...extra,
  });

  it("fixture: the section is past the old cut (without a focus the judge never sees it)", () => {
    expect(LONG_DOC.length).toBeGreaterThan(MATERIAL_MAX * 2);
    const material = buildJudgeMaterial(S, [], undefined, [doc(LONG_DOC)]);
    expect(material).not.toContain("SOURCES-MARKER");
  });

  it("the material for a criterion with a matching hint carries that section, the outline, and an omitted note", () => {
    const material = buildJudgeMaterial(
      S,
      [],
      undefined,
      [doc(LONG_DOC)],
      undefined,
      MATERIAL_MAX,
      new Set([SOURCED.key]),
      SOURCED
    );
    expect(material.length).toBeLessThanOrEqual(MATERIAL_MAX);
    expect(material).toContain("SOURCES-MARKER [1] Smith 2024");
    expect(
      material.startsWith(
        "NOTE: CLIPPED MATERIAL — 1 of 1 section below was cut"
      )
    ).toBe(true);
    expect(material).toMatch(/…\[clipped: \d+ chars omitted\]…/);
    expect(material).toMatch(/OUTLINE \(13 sections, \d+ chars\)/);
    expect(material).toMatch(/\d+\. Sources \[shown\]/);
    expect(material).toMatch(/\d+\. Part \d+ \[omitted\]/);
  });

  it("the outline tells the truth: a section is marked shown exactly when its text is in the material", () => {
    const material = buildJudgeMaterial(
      S,
      [],
      undefined,
      [doc(LONG_DOC)],
      undefined,
      MATERIAL_MAX,
      new Set([SOURCED.key]),
      SOURCED
    );
    const marks = [
      ...material.matchAll(/\d+\. Part (\d+) \[(shown|omitted)\]/g),
    ];
    expect(marks).toHaveLength(10);
    for (const [, i, status] of marks)
      expect(material.includes(`S${i}-BODY`)).toBe(status === "shown");
    expect(marks.some(([, , s]) => s === "omitted")).toBe(true);
    // Every omitted char is counted: kept text + named omissions = the whole.
    // The excerpt is the last section of this material: its outline line,
    // then the document body with each gap as "\n<mark>\n".
    const body = material.slice(
      material.indexOf("\n", material.indexOf("EXCERPT")) + 1
    );
    const gap = /\n…\[clipped: (\d+) chars omitted\]…\n/g;
    const omitted = [...body.matchAll(gap)]
      .map((m) => Number(m[1]))
      .reduce((a, b) => a + b, 0);
    expect(omitted).toBeGreaterThan(0);
    expect(body.replace(gap, "").length + omitted).toBe(LONG_DOC.length);
  });

  it("two criteria get two excerpts, each with its own section", () => {
    const methods = {
      key: "method-stated",
      statement: "The method is stated",
      hint: "the Methods section",
    };
    const forMethods = buildJudgeMaterial(
      S,
      [],
      undefined,
      [doc(LONG_DOC)],
      undefined,
      MATERIAL_MAX,
      new Set(),
      methods
    );
    expect(forMethods).toContain("METHODS-MARKER");
    expect(forMethods.length).toBeLessThanOrEqual(MATERIAL_MAX);
  });

  it("the slot label steers the budget to the document the criterion is about", () => {
    const off = `${"z".repeat(15_000)}OFF-MIDDLE${"z".repeat(15_000)}`;
    const bib = `${"b".repeat(6_000)}BIB-MIDDLE${"b".repeat(6_000)}`;
    const produced = [
      { kind: "document", title: "Draft notes", text: off },
      {
        kind: "document",
        title: "Appendix",
        slotLabel: "Sources list",
        text: bib,
      },
    ];
    const focus = {
      key: "sources-listed",
      statement: "Sources are listed",
      hint: "the sources list",
    };
    // Control: a fair split cuts both — the middle of the bibliography is lost.
    expect(buildJudgeMaterial(S, [], undefined, produced)).not.toContain(
      "BIB-MIDDLE"
    );
    const material = buildJudgeMaterial(
      S,
      [],
      undefined,
      produced,
      undefined,
      MATERIAL_MAX,
      new Set(),
      focus
    );
    expect(material.length).toBeLessThanOrEqual(MATERIAL_MAX);
    expect(material).toContain(bib);
    // The off-topic document is still shown in part, and its cut is marked.
    expect(material).toContain("### document: Draft notes");
    expect(material).toMatch(/…\[clipped: \d+ chars omitted\]…/);
    expect(
      material.startsWith(
        "NOTE: CLIPPED MATERIAL — 1 of 2 sections below was cut"
      )
    ).toBe(true);
  });

  it("a material that fits whole is unchanged by a focus (no excerpt, no note)", () => {
    const produced = [doc("## Sources\n[1] Smith 2024\n\n## Body\nshort")];
    const room = {
      status: "ok" as const,
      messages: [{ author: "agent", text: "done" }],
    };
    const plain = buildJudgeMaterial(S, [], undefined, produced, room);
    const focused = buildJudgeMaterial(
      S,
      [],
      undefined,
      produced,
      room,
      MATERIAL_MAX,
      new Set(),
      SOURCED
    );
    expect(focused).toBe(plain);
    expect(focused).not.toContain("EXCERPT");
    expect(focused).not.toContain("CLIPPED");
  });

  it("whenever anything is cut, the material opens with the CLIPPED note and marks the cut — every focus path", () => {
    const cases: Array<
      [string, Array<ReturnType<typeof doc>>, typeof SOURCED]
    > = [
      ["matching hint", [doc(LONG_DOC)], SOURCED],
      [
        "no term matches (head + tail fallback)",
        [doc(LONG_DOC)],
        { key: "zebra", statement: "Zebra quokka wombat", hint: "" },
      ],
      [
        "no headings (paragraph chunks)",
        [doc(LONG_DOC.replace(/^#+ /gm, ""))],
        SOURCED,
      ],
      ["one huge section", [doc(`## Sources\n${"s".repeat(40_000)}`)], SOURCED],
      [
        "an off-topic document capped",
        [
          doc("q".repeat(30_000), { title: "Notes" }),
          doc(LONG_DOC, { slotLabel: "Sources" }),
        ],
        SOURCED,
      ],
    ];
    for (const [name, produced, focus] of cases) {
      const material = buildJudgeMaterial(
        S,
        [],
        undefined,
        produced,
        undefined,
        MATERIAL_MAX,
        new Set(),
        focus
      );
      expect(material.length, name).toBeLessThanOrEqual(MATERIAL_MAX);
      expect(material.startsWith("NOTE: CLIPPED MATERIAL — "), name).toBe(true);
      expect(material, name).toMatch(/…\[clipped: \d+ chars omitted\]…/);
    }
  });

  it("a focus with no matching term changes nothing (the head + tail cut as before)", () => {
    const none = { key: "zebra", statement: "Zebra quokka wombat" };
    expect(
      buildJudgeMaterial(
        S,
        [],
        undefined,
        [doc(LONG_DOC)],
        undefined,
        MATERIAL_MAX,
        new Set(),
        none
      )
    ).toBe(buildJudgeMaterial(S, [], undefined, [doc(LONG_DOC)]));
  });

  const TWO_CRITERIA = [
    {
      key: SOURCED.key,
      statement: SOURCED.statement,
      check: { kind: "judge", hint: SOURCED.hint },
    },
    {
      key: "method-stated",
      statement: "The method is stated",
      check: { kind: "judge", hint: "the Methods section" },
    },
  ];

  it("through evaluateSession: a cut material becomes one judge call per criterion, each with its section", async () => {
    // Sources and Methods are each ~8k here: no 16k material holds both.
    h.bodies.set(
      "k/audit.md",
      LONG_DOC.replace(
        "SOURCES-MARKER",
        `SOURCES-MARKER ${"Smith 2024; ".repeat(650)}`
      ).replace(
        "METHODS-MARKER",
        `METHODS-MARKER ${"coded twice; ".repeat(600)}`
      )
    );
    h.criteria = TWO_CRITERIA;
    const out = await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls).toHaveLength(2);
    const byKey = new Map(
      h.judgeCalls.map((c) => [c.criteria.map((k) => k.key).join(","), c])
    );
    const sourced = byKey.get(SOURCED.key)!;
    const methods = byKey.get("method-stated")!;
    expect(sourced.material).toContain("SOURCES-MARKER");
    expect(sourced.material).not.toContain("METHODS-MARKER");
    expect(methods.material).toContain("METHODS-MARKER");
    expect(methods.material).not.toContain("SOURCES-MARKER");
    for (const c of h.judgeCalls) {
      expect(c.material.length).toBeLessThanOrEqual(MATERIAL_MAX);
      expect(c.material.startsWith("NOTE: CLIPPED MATERIAL")).toBe(true);
      // The rule the excerpt must never weaken: the worker never grades.
      expect(c.excludeModel).toBe("worker/model-a");
    }
    expect(out.status === "evaluated" && out.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: SOURCED.key,
          status: "recorded",
          verdict: "pass",
        }),
        expect.objectContaining({
          key: "method-stated",
          status: "recorded",
          verdict: "pass",
        }),
      ])
    );
  });

  it("through evaluateSession: criteria whose excerpts come out identical share ONE call", async () => {
    // Both short sections fit in either criterion's excerpt.
    h.bodies.set("k/audit.md", LONG_DOC);
    h.criteria = TWO_CRITERIA;
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls).toHaveLength(1);
    const { material, criteria } = h.judgeCalls[0]!;
    expect(criteria.map((c) => c.key)).toEqual([SOURCED.key, "method-stated"]);
    expect(material).toContain("SOURCES-MARKER");
    expect(material).toContain("METHODS-MARKER");
    expect(material).toContain("EXCERPT");
  });

  it("through evaluateSession: a material that fits stays ONE call for every criterion", async () => {
    h.criteria = [
      {
        key: SOURCED.key,
        statement: SOURCED.statement,
        check: { kind: "judge", hint: SOURCED.hint },
      },
      {
        key: "method-stated",
        statement: "The method is stated",
        check: { kind: "judge" },
      },
    ];
    await evaluateSession({ sessionId: "s-1", userId: "u-1" });
    expect(h.judgeCalls).toHaveLength(1);
    expect(h.judgeCalls[0]!.criteria.map((c) => c.key)).toEqual([
      SOURCED.key,
      "method-stated",
    ]);
    expect(h.judgeCalls[0]!.material).toContain("graph-service.ts:1601");
    expect(h.judgeCalls[0]!.material).not.toContain("EXCERPT");
  });
});
