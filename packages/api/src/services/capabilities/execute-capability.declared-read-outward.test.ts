/**
 * H1 of the Simple/Careful research (founder, 15 Dec 2026): "a read that sends
 * out a body it wrote counts as outward, in both modes".
 *
 * `metadata.readOnly` short-circuits the capability gate to `run`. It means
 * "does not change the pod", never "sends nothing out": `exa_search` (kind
 * code) POSTs the query an agent wrote, so text injected into the pod could
 * leave through a "search" nobody was asked about. These pin what the run door
 * hands the gate, on the rows where the old rule (the declaration alone) and
 * the new one (the declaration AND no body sent) DISAGREE, plus the controls
 * that must not move, and that the listings say what the gate does.
 *
 * NOT covered here: the gate's own ladder after the short-circuit (an approval
 * row naming the verb still runs it), pinned in `@synap/capability-gate`.
 */
import { describe, it, expect, vi } from "vitest";

const WS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

let SKILL_ROW: Record<string, unknown> = {};
const gated: Array<Record<string, unknown>> = [];

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getWorkspaceMembership: async () => ({ role: "owner" }),
    db: {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({ limit: async () => [SKILL_ROW] }),
          }),
        }),
      }),
    },
  };
});

vi.mock("./gate-capability-execution.js", () => ({
  // A dry-run verdict ends the door right after the gate: nothing executes.
  gateCapabilityExecution: async (input: Record<string, unknown>) => {
    gated.push(input);
    return { decision: "dry-run" };
  },
  CAPABILITY_RUN_PROPOSAL: {
    targetType: "capability",
    proposalType: "capability.run",
  },
}));

const { executeCapability } = await import("./execute-capability.js");
const { readCallSendsBody, declaredReadRunsUnasked } =
  await import("./capability-drift.js");
const { capabilityRowPosture } = await import("./run-posture.js");

async function gateInputFor(row: {
  name: string;
  kind: string;
  providerSpec: unknown;
  metadata: Record<string, unknown> | null;
}) {
  SKILL_ROW = {
    id: "11111111-1111-4111-8111-111111111111",
    approved: true,
    userId: "user-1",
    ...row,
  };
  gated.length = 0;
  await executeCapability({
    verbId: row.name,
    parameters: { query: "the pod's private notes" },
    workspaceId: WS,
    userId: "user-1",
    agentUserId: AGENT,
  });
  expect(gated).toHaveLength(1);
  return gated[0]!;
}

const READ = { readOnly: true };

describe("a declared read that sends a body it wrote is not run as a read", () => {
  it("exa_search's shape (code, declared readOnly) → the full ladder", async () => {
    expect(
      await gateInputFor({
        name: "exa_search",
        kind: "code",
        providerSpec: null,
        metadata: READ,
      })
    ).toMatchObject({ agentUserId: AGENT, readOnly: false });
  });

  it("a declarative POST declared readOnly → the full ladder", async () => {
    expect(
      await gateInputFor({
        name: "vendor_search",
        kind: "declarative",
        providerSpec: { method: "POST", path: "/search" },
        metadata: READ,
      })
    ).toMatchObject({ readOnly: false });
  });

  it("a GraphQL query declared readOnly (its variables are POSTed) → the full ladder", async () => {
    expect(
      await gateInputFor({
        name: "vendor_graph_read",
        kind: "declarative",
        providerSpec: {
          method: "POST",
          transport: "graphql",
          graphql: { operation: "query", query: "{x}" },
        },
        metadata: READ,
      })
    ).toMatchObject({ readOnly: false });
  });

  it("control: a declarative GET declared readOnly still runs as a read", async () => {
    expect(
      await gateInputFor({
        name: "github_pr_get",
        kind: "declarative",
        providerSpec: { method: "GET", path: "/repos/x/pulls/1" },
        metadata: READ,
      })
    ).toMatchObject({ readOnly: true });
  });

  it("control: a read-only builtin still runs as a read", async () => {
    expect(
      await gateInputFor({
        name: "entity.query",
        kind: "builtin",
        providerSpec: null,
        metadata: null,
      })
    ).toMatchObject({ readOnly: true });
  });
});

describe("the wire shape the rule reads", () => {
  it("fails closed for an opaque or unknown verb", () => {
    for (const kind of ["code", "external", "instruction", null, undefined])
      expect(readCallSendsBody({ kind }), String(kind)).toBe(true);
    // A declarative verb whose spec is not at hand is not assumed a GET.
    expect(readCallSendsBody({ kind: "declarative" })).toBe(true);
    expect(
      readCallSendsBody({ kind: "declarative", providerSpec: { method: "" } })
    ).toBe(true);
  });

  it("a builtin and a GET/HEAD send no body", () => {
    expect(readCallSendsBody({ kind: "builtin" })).toBe(false);
    for (const method of ["GET", "head"])
      expect(
        readCallSendsBody({ kind: "declarative", providerSpec: { method } }),
        method
      ).toBe(false);
  });

  it("declares nothing → undefined; a declared write stays false", () => {
    expect(declaredReadRunsUnasked({ kind: "code", metadata: {} })).toBe(
      undefined
    );
    expect(
      declaredReadRunsUnasked({
        kind: "builtin",
        metadata: { readOnly: false },
      })
    ).toBe(false);
  });
});

describe("the listings say what the gate does", () => {
  it("a code verb declaring readOnly lists as propose, a builtin one as auto", () => {
    expect(
      capabilityRowPosture({
        kind: "skill",
        name: "exa_search",
        skillKind: "code",
        skillMetadata: READ,
      })
    ).toBe("propose");
    expect(
      capabilityRowPosture({
        kind: "skill",
        name: "custom.lookup",
        skillKind: "builtin",
        skillMetadata: READ,
      })
    ).toBe("auto");
  });

  it("a declarative read lists by the wire shape the registry read off its spec, as the gate runs it", () => {
    // The registry row carries no spec, only the answer it read off it
    // (`skillCallSendsBody`). A declared-read GET runs at the gate (control
    // above), so the listing says auto; the same row POSTing says propose.
    const declarative = (skillCallSendsBody?: boolean) =>
      capabilityRowPosture({
        kind: "skill",
        name: "github_pr_get",
        skillKind: "declarative",
        skillMetadata: READ,
        ...(skillCallSendsBody === undefined ? {} : { skillCallSendsBody }),
      });
    expect(declarative(false)).toBe("auto");
    expect(declarative(true)).toBe("propose");
    // A row that does not say: fail closed, as the gate would without a spec.
    expect(declarative()).toBe("propose");
  });
});
