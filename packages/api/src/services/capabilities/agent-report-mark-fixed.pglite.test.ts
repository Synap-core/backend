/**
 * `agent_report.mark_fixed`: the operator's pod closes ONE AI report on its
 * Control Plane by a merged backend PR (design 71d8f3ce; CP door
 * `POST /pods/:id/agent-reports/:reportId/fixed`).
 *
 * One test per guard, so a red test names the guard it lost:
 *  - an agent caller; a member who is not a pod admin;
 *  - a finding with no `cpTicketId`;
 *  - a PR not recorded on any session of this finding; a PR number that is not
 *    the recorded one;
 *  - a CP 403 / 404 / 422 / 502, each its own refusal and never a success;
 *  - the success path: the CP's facts come back, and the CP was sent the right
 *    path, body and token purpose;
 *  - `proposeOnly`: an agent's run is a proposal, even under an `auto` rule.
 *
 * Real: the handler, the finding and session reads, `isPodAdmin`, the run
 * core and its gate (`executeCapability`, `proposeOnly` read off the seeded
 * verb's metadata), as SQL on PGlite. Stubbed: the pod's enrollment and CP
 * token (`podCpAuthHeaders`, the github-pass seam), the CP URL, `fetch` (the
 * CP), the proposal row write, the event log, the rule lookup.
 *
 * Cannot see: the real CP, a real pod JWT (pod-cp-auth.test.ts signs one).
 */
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  proposals: [] as Array<Record<string, unknown>>,
  rule: null as null | { verdict: "auto" },
  purposes: [] as string[],
  /** The pod's enrollment record exists (readPodEnrollment). */
  enrolled: true,
  /** What podCpAuthHeaders answers: a pod-signed token, or a legacy key. */
  authVia: "pod-jwt" as "pod-jwt" | "internal-key",
  /** The Control Plane URL the pod is configured with. */
  cp: "https://cp.test" as string | null,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const events = new Proxy(
    {},
    {
      get: (_t, prop) =>
        prop === "then"
          ? undefined
          : async () => ({ id: globalThis.crypto.randomUUID() }),
    }
  );
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: events,
    knowledgeRepository: { saveFact: async () => undefined },
    findCapabilityGrant: async () => ({ ok: false }),
    readPodEnrollment: () =>
      h.enrolled
        ? {
            podId: "pod-1",
            kid: "k",
            issuer: null,
            controlPlaneUrl: null,
            enrolledAt: null,
          }
        : null,
    // Answers independently of the enrollment knob, so each guard is seen
    // alone: a missing enrollment with a token in hand, a legacy credential.
    podCpAuthHeaders: async (o: { purpose: string }) => {
      h.purposes.push(o.purpose);
      return h.authVia === "pod-jwt"
        ? {
            via: "pod-jwt",
            headers: { Authorization: "Bearer pod-signed" },
            bearer: "pod-signed",
          }
        : { via: "internal-key", headers: { "X-Internal-Key": "fleet" } };
    },
  };
});
vi.mock("@synap-core/core/control-plane-url", () => ({
  controlPlaneBaseUrl: () => h.cp,
}));
vi.mock("@synap/database/agent-governance", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveGovernanceRule: async () => h.rule ?? undefined,
  resolveOriginTrust: async () => undefined,
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/ai-embeddings", () => ({
  generateEmbedding: async () => new Array(1536).fill(0),
}));
vi.mock("../../utils/ai-feedback-events.js", () => ({
  emitAiDecision: async () => undefined,
}));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => ({ id: globalThis.crypto.randomUUID() })),
}));
vi.mock("../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createPendingProposal: async (input: Record<string, unknown>) => {
    const id = globalThis.crypto.randomUUID();
    h.proposals.push({ id, ...input });
    return { id };
  },
}));

import "../../access/grant-read.js";
import { allSchemaTables, pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import { executeCapability } from "./execute-capability.js";
import { BUILTIN_VERBS } from "./builtin-verbs.js";
import { SYNAP_CORE_DEFINITION } from "./ensure-synap-core.js";

const VERB = "agent_report.mark_fixed";
const OWNER = randomUUID();
const MEMBER = randomUUID();
const AGENT = randomUUID();
const FINDING = randomUUID();
const BARE_FINDING = randomUUID();
const UNRECORDED_FINDING = randomUUID();
const FINDING_KIND = randomUUID();
const TASK_KIND = randomUUID();
const TICKET = "a1b2c3d4-0000-4000-8000-000000000001";
const PR = 2301;

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

let cpCalls: Array<{
  url: string;
  headers: Record<string, string>;
  body: unknown;
  redirect: RequestRedirect | undefined;
}> = [];
/** When set, the CP does not answer: fetch throws this. */
let cpThrows: Error | null = null;

/** A session working `subject`, with these expected outputs. */
function sessionFor(subject: string, outputs: unknown[]) {
  return q(
    `insert into focus_sessions (id, user_id, title, subject_entity_id, expected_outputs) values ($1,$2,'Fix it',$3,$4::jsonb)`,
    [randomUUID(), OWNER, subject, JSON.stringify(outputs)]
  );
}

/** A record of `kind` carrying `props`; its id. */
async function recordWith(
  props: Record<string, unknown>,
  kind: string = FINDING_KIND
) {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, title, profile_id, properties) values ($1,$2,'A record',$3,$4::jsonb)`,
    [id, OWNER, kind, JSON.stringify(props)]
  );
  return id;
}
let cpAnswer: { status: number; body: unknown } = { status: 200, body: {} };

beforeAll(async () => {
  for (const t of allSchemaTables()) await h.client!.exec(pgliteTableDdl(t));

  await q(
    `insert into users (id, email, user_type) values ($1,'o@x.test','human'), ($2,'m@x.test','human')`,
    [OWNER, MEMBER]
  );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,'a@x.test','agent',$2)`,
    [AGENT, OWNER]
  );
  // The pod admin is the owner of the pod-admin system space (isPodAdmin).
  const podAdmin = randomUUID();
  await q(
    `insert into workspaces (id, name, system_slug) values ($1,'Pod admin','pod-admin')`,
    [podAdmin]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), podAdmin, OWNER]
  );

  await q(
    `insert into profiles (id, slug) values ($1,'finding'), ($2,'task')`,
    [FINDING_KIND, TASK_KIND]
  );
  // Findings: one from an AI report, one without a report id, one whose
  // session records no backend PR.
  for (const [id, props] of [
    [FINDING, { cpTicketId: TICKET }],
    [BARE_FINDING, {}],
    [UNRECORDED_FINDING, { cpTicketId: TICKET }],
  ] as const) {
    await q(
      `insert into entities (id, user_id, title, profile_id, properties) values ($1,$2,'A finding',$3,$4::jsonb)`,
      [id, OWNER, FINDING_KIND, JSON.stringify(props)]
    );
  }
  const session = (subject: string, outputs: unknown[]) =>
    q(
      `insert into focus_sessions (id, user_id, title, subject_entity_id, expected_outputs) values ($1,$2,'Fix it',$3,$4::jsonb)`,
      [randomUUID(), OWNER, subject, JSON.stringify(outputs)]
    );
  await session(FINDING, [
    {
      key: "pull-request",
      label: "The PR",
      ref: { url: `https://github.com/Synap-core/backend/pull/${PR}` },
    },
    // A retired PR is not a recorded fix.
    {
      key: "pr-backend-2299",
      label: "Closed unmerged",
      retiredAt: "2026-12-19T00:00:00.000Z",
      ref: { url: "https://github.com/Synap-core/backend/pull/2299" },
    },
  ]);
  await session(UNRECORDED_FINDING, [
    // Another repo's PR with the same number is not a backend PR.
    {
      key: "pr-app-bases-2301",
      label: "App",
      ref: { url: `https://github.com/Synap-core/app-bases/pull/${PR}` },
    },
  ]);

  const def = SYNAP_CORE_DEFINITION.skills.find((s) => s.name === VERB) as
    | { parameters?: unknown; metadata?: unknown; intent?: string | null }
    | undefined;
  if (!def) throw new Error(`${VERB} is not in SYNAP_CORE_DEFINITION`);
  await q(
    `insert into skills (id, user_id, name, kind, scope, status, approved, execution_mode, parameters, metadata, intent)
     values ($1,$2,$3,'builtin','pod','active',true,'sync',$4::jsonb,$5::jsonb,$6)`,
    [
      randomUUID(),
      OWNER,
      VERB,
      JSON.stringify(def.parameters ?? {}),
      JSON.stringify(def.metadata ?? {}),
      def.intent ?? null,
    ]
  );
}, 120_000);

beforeEach(() => {
  h.proposals.length = 0;
  h.rule = null;
  h.purposes = [];
  h.enrolled = true;
  h.authVia = "pod-jwt";
  h.cp = "https://cp.test";
  cpCalls = [];
  cpThrows = null;
  cpAnswer = {
    status: 200,
    body: {
      reportId: TICKET,
      pr: PR,
      url: `https://github.com/Synap-core/backend/pull/${PR}`,
      mergedAt: "2026-12-20T10:00:00.000Z",
      resolved: [TICKET],
      repliedOnly: [],
    },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      if (cpThrows) throw cpThrows;
      cpCalls.push({
        url,
        headers: init.headers as Record<string, string>,
        redirect: init.redirect,
        body: JSON.parse(String(init.body)),
      });
      return new Response(JSON.stringify(cpAnswer.body), {
        status: cpAnswer.status,
        headers: { "content-type": "application/json" },
      });
    })
  );
});

const handler = () => BUILTIN_VERBS[VERB]!;
const asOwner = { userId: OWNER, workspaceId: null };

/** The refusal's class and code, or "ran" when nothing was thrown. */
async function refusal(p: Promise<unknown>) {
  try {
    await p;
    return { ran: true } as const;
  } catch (e) {
    const err = e as {
      name?: string;
      errorClass?: string;
      code?: string;
      message?: string;
    };
    return {
      name: err.name,
      errorClass: err.errorClass,
      code: err.code,
      message: err.message ?? "",
    };
  }
}

describe("agent_report.mark_fixed: who may run it", () => {
  it("refuses an agent caller, and nothing reaches the CP", async () => {
    const out = await refusal(
      handler()(
        { findingId: FINDING, pr: PR },
        { ...asOwner, agentUserId: AGENT }
      )
    );
    expect(out).toMatchObject({
      name: "VerbRefusal",
      errorClass: "permission",
    });
    expect(cpCalls).toHaveLength(0);
  });

  it("refuses a member who is not a pod admin, and nothing reaches the CP", async () => {
    const out = await refusal(
      handler()(
        { findingId: FINDING, pr: PR },
        { userId: MEMBER, workspaceId: null }
      )
    );
    expect(out).toMatchObject({
      name: "VerbRefusal",
      errorClass: "permission",
    });
    expect(out).toMatchObject({ message: expect.stringMatching(/pod admin/) });
    expect(cpCalls).toHaveLength(0);
  });

  it("proposeOnly: an agent's run is a proposal, even under a person's auto rule", async () => {
    h.rule = { verdict: "auto" };
    const out = await executeCapability({
      verbId: VERB,
      parameters: { findingId: FINDING, pr: PR },
      workspaceId: null,
      userId: OWNER,
      agentUserId: AGENT,
      idempotencyKey: randomUUID(),
    });
    expect(out.kind).toBe("proposed");
    expect(h.proposals).toHaveLength(1);
    expect(cpCalls).toHaveLength(0);
  });
});

describe("agent_report.mark_fixed: what the pod's records must hold", () => {
  it("refuses a finding without a cpTicketId (a report id is never a parameter)", async () => {
    const out = await refusal(
      handler()({ findingId: BARE_FINDING, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "missing_field",
      code: "NO_REPORT_ID",
    });
    expect(cpCalls).toHaveLength(0);
  });

  it("recorded PR: refuses when the finding's session records no PR at all", async () => {
    const finding = await recordWith({ cpTicketId: TICKET });
    await sessionFor(finding, [{ key: "notes", label: "Notes" }]);
    const out = await refusal(
      handler()({ findingId: finding, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "missing_field",
      code: "PR_NOT_RECORDED",
    });
    expect(out).toMatchObject({ message: expect.stringMatching(/ref\.url/) });
    expect(cpCalls).toHaveLength(0);
  });

  it("recorded PR: another repo's PR with the same number does not count", async () => {
    const out = await refusal(
      handler()({ findingId: UNRECORDED_FINDING, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "missing_field",
      code: "PR_NOT_RECORDED",
    });
    expect(cpCalls).toHaveLength(0);
  });

  it("recorded PR: a PR recorded on ANOTHER finding's session does not count", async () => {
    // FINDING's session records backend#PR; this finding has no session.
    const finding = await recordWith({ cpTicketId: TICKET });
    const out = await refusal(
      handler()({ findingId: finding, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "missing_field",
      code: "PR_NOT_RECORDED",
    });
    expect(cpCalls).toHaveLength(0);
  });

  it("PR number: refuses a number that is not the recorded one", async () => {
    const out = await refusal(
      handler()({ findingId: FINDING, pr: PR + 1 }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "validation",
      code: "PR_MISMATCH",
    });
    expect(out).toMatchObject({
      message: expect.stringContaining(`recorded: #${PR})`),
    });
    expect(cpCalls).toHaveLength(0);
  });

  it("retired slot: a PR on a retired output is not a recorded fix", async () => {
    const out = await refusal(
      handler()({ findingId: FINDING, pr: 2299 }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "validation",
      code: "PR_MISMATCH",
    });
    expect(cpCalls).toHaveLength(0);
  });

  it("finding: refuses an id that names no record", async () => {
    const out = await refusal(
      handler()({ findingId: randomUUID(), pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "target_missing",
      code: "FINDING_NOT_FOUND",
    });
    expect(cpCalls).toHaveLength(0);
  });

  it("finding: refuses a deleted finding, even with its PR recorded", async () => {
    const finding = await recordWith({ cpTicketId: TICKET });
    await sessionFor(finding, [
      {
        key: "pull-request",
        label: "The PR",
        ref: { url: `https://github.com/Synap-core/backend/pull/${PR}` },
      },
    ]);
    await q(`update entities set deleted_at = now() where id = $1`, [finding]);
    const out = await refusal(
      handler()({ findingId: finding, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "target_missing",
      code: "FINDING_NOT_FOUND",
    });
    expect(cpCalls).toHaveLength(0);
  });
});

describe("agent_report.mark_fixed: a CP failure is never a success", () => {
  it.each([
    [403, "NOT_OPERATOR_POD", "permission", /operator's pod/],
    [404, "REPORT_NOT_FOUND", "target_missing", /no AI report/],
    [422, "PR_NOT_MERGED", "validation", /not merged into main/],
    [422, "PR_NOT_FOUND", "validation", /does not exist/],
    [502, "GITHUB_READ_FAILED", "transient", /could not read GitHub/],
  ] as const)(
    "a CP %i %s is refused (%s) with its own sentence",
    async (status, code, errorClass, sentence) => {
      cpAnswer = { status, body: { error: "cp says no", code } };
      const out = await refusal(
        handler()({ findingId: FINDING, pr: PR }, asOwner)
      );
      expect(out).toMatchObject({ name: "VerbRefusal", errorClass, code });
      expect(out).toMatchObject({ message: expect.stringMatching(sentence) });
      expect(cpCalls).toHaveLength(1);
    }
  );

  it("a 200 without the closed reports is refused, not read as done", async () => {
    cpAnswer = { status: 200, body: { ok: true } };
    const out = await refusal(
      handler()({ findingId: FINDING, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "provider",
      code: "CP_BAD_ANSWER",
    });
  });
});

describe("agent_report.mark_fixed: success", () => {
  it("returns the CP's facts and sent the right path, body and token purpose", async () => {
    const out = await handler()({ findingId: FINDING, pr: PR }, asOwner);
    expect(out).toEqual({
      status: "fixed",
      reportId: TICKET,
      pr: PR,
      url: `https://github.com/Synap-core/backend/pull/${PR}`,
      mergedAt: "2026-12-20T10:00:00.000Z",
      resolved: [TICKET],
      repliedOnly: [],
    });
    expect(cpCalls).toEqual([
      {
        url: `https://cp.test/pods/pod-1/agent-reports/${TICKET}/fixed`,
        headers: {
          Authorization: "Bearer pod-signed",
          "content-type": "application/json",
        },
        redirect: "error",
        body: { pr: PR },
      },
    ]);
    expect(h.purposes).toEqual(["reports"]);
  });

  it("an approved proposal's replay runs even with a criterionKey", async () => {
    const out = await handler()(
      { findingId: FINDING, pr: PR, criterionKey: "c" },
      { ...asOwner, proposalId: randomUUID() }
    );
    expect(out).toMatchObject({ status: "fixed", reportId: TICKET });
    expect(cpCalls).toHaveLength(1);
  });
});

describe("agent_report.mark_fixed: never a session criterion's check", () => {
  it("refuses a run that carries the evaluator's criterionKey, as the person, nothing sent", async () => {
    const out = await refusal(
      handler()(
        {
          findingId: FINDING,
          pr: PR,
          sessionId: randomUUID(),
          criterionKey: "c",
        },
        asOwner
      )
    );
    expect(out).toMatchObject({
      errorClass: "permission",
      code: "NOT_A_CHECK",
    });
    expect(cpCalls).toHaveLength(0);
  });
});

describe("agent_report.mark_fixed: the record must be a finding with a full report id", () => {
  it("refuses a record of another kind, even carrying a cpTicketId", async () => {
    const task = await recordWith({ cpTicketId: TICKET }, TASK_KIND);
    const out = await refusal(handler()({ findingId: task, pr: PR }, asOwner));
    expect(out).toMatchObject({
      errorClass: "validation",
      code: "NOT_A_FINDING",
    });
    expect(out).toMatchObject({ message: expect.stringContaining("task") });
    expect(cpCalls).toHaveLength(0);
  });

  it.each([
    ["a dot-dot path", ".."],
    ["a short prefix", "a1b2c3d4"],
    ["a slash", "a/b"],
    ["a query", "x?y"],
    ["an uppercase id", TICKET.toUpperCase()],
  ])("refuses %s as the report id, nothing sent", async (_label, id) => {
    const finding = await recordWith({ cpTicketId: id });
    const out = await refusal(
      handler()({ findingId: finding, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "validation",
      code: "BAD_REPORT_ID",
    });
    expect(cpCalls).toHaveLength(0);
  });
});

describe("agent_report.mark_fixed: what a refusal says about the CP", () => {
  it("a CP that does not answer MAY have closed the report: the sentence says so", async () => {
    cpThrows = new Error("The operation was aborted due to timeout");
    const out = await refusal(
      handler()({ findingId: FINDING, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "transient",
      code: "CP_UNREACHABLE",
    });
    expect(out).toMatchObject({ message: expect.stringContaining("MAY") });
  });

  it("the CP's own error text is cut to 200 characters", async () => {
    cpAnswer = { status: 502, body: { error: "x".repeat(1000), code: "X" } };
    const out = await refusal(
      handler()({ findingId: FINDING, pr: PR }, asOwner)
    );
    expect("message" in out && out.message).toContain("x".repeat(200));
    expect("message" in out && out.message).not.toContain("x".repeat(201));
  });
});

describe("agent_report.mark_fixed: the pod's own CP credential", () => {
  it("enrollment: a pod with no enrollment record is refused, nothing sent", async () => {
    h.enrolled = false;
    const out = await refusal(
      handler()({ findingId: FINDING, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "provider_setup",
      code: "POD_NOT_ENROLLED",
    });
    expect(cpCalls).toHaveLength(0);
  });

  it("pod-signed token: a legacy credential (not a pod JWT) is refused, nothing sent", async () => {
    h.authVia = "internal-key";
    const out = await refusal(
      handler()({ findingId: FINDING, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "provider_setup",
      code: "POD_NOT_ENROLLED",
    });
    expect(cpCalls).toHaveLength(0);
  });

  it.each([
    ["no CP URL", null],
    ["a plain-http CP URL", "http://cp.example.org"],
  ])("secure CP: %s is refused, nothing sent", async (_label, cp) => {
    h.cp = cp;
    const out = await refusal(
      handler()({ findingId: FINDING, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      name: "VerbRefusal",
      errorClass: "provider_setup",
      code: "NO_CONTROL_PLANE",
    });
    expect(cpCalls).toHaveLength(0);
  });
});

describe("agent_report.mark_fixed: every CP answer is checked", () => {
  it("CP answer: a 200 naming another PR is refused, not read as done", async () => {
    cpAnswer = {
      status: 200,
      body: {
        reportId: TICKET,
        pr: PR + 1,
        resolved: [TICKET],
        repliedOnly: [],
      },
    };
    const out = await refusal(
      handler()({ findingId: FINDING, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      errorClass: "provider",
      code: "CP_BAD_ANSWER",
    });
  });

  it("CP 401: refused as a permission refusal with its own sentence", async () => {
    cpAnswer = {
      status: 401,
      body: { error: "No pod token", code: "UNAUTHENTICATED" },
    };
    const out = await refusal(
      handler()({ findingId: FINDING, pr: PR }, asOwner)
    );
    expect(out).toMatchObject({
      name: "VerbRefusal",
      errorClass: "permission",
      code: "UNAUTHENTICATED",
    });
    expect(out).toMatchObject({
      message: expect.stringContaining("refused this pod (401"),
    });
  });

  it.each([400, 500, 503])(
    "CP fallback: a %i is refused with the status named, never a success",
    async (status) => {
      cpAnswer = {
        status,
        // A body that would read as done if the status were ignored.
        body: { reportId: TICKET, pr: PR, resolved: [TICKET], repliedOnly: [] },
      };
      const out = await refusal(
        handler()({ findingId: FINDING, pr: PR }, asOwner)
      );
      expect(out).toMatchObject({
        name: "VerbRefusal",
        errorClass: "provider",
        code: `CP_${status}`,
      });
      expect(out).toMatchObject({
        message: expect.stringContaining(`answered ${status}`),
      });
    }
  );
});
