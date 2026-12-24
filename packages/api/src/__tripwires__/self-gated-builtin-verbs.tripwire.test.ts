/**
 * TRIPWIRE — every SELF-GATED builtin verb files its own review.
 *
 * `SELF_GATED_BUILTIN_VERBS` (execute-capability.ts) lets a verb RUN when the
 * outer capability gate would have filed a generic `capability.run`
 * proposal, on one promise: the verb hands `mustPropose` to an inner gate
 * that files a proposal and acts on nothing. A verb added to the set without
 * keeping that promise would turn every review into an action — an app's
 * send would go out with no one approving it.
 *
 * Two halves:
 *  1. Each listed verb has a PROBE here that drives its real handler under
 *     `mustPropose` and sees the inner gate receive it. A verb with no probe
 *     fails: adding one to the set means adding its proof.
 *  2. The outer door: on a `propose` verdict, `executeCapability` runs a
 *     self-gated verb with `mustPropose` and returns ITS proposal (never a
 *     capability-run row); any other verdict is untouched (a dry-run runs
 *     nothing).
 *
 * The inner gate's own half (`mustPropose` files a messaging.external.send
 * proposal and the provider is never called) runs for real on PGlite in
 * `connectors/channel-send.pglite.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  sendInputs: [] as Array<Record<string, unknown>>,
  installInputs: [] as Array<Record<string, unknown>>,
  connectInputs: [] as Array<Record<string, unknown>>,
  designInputs: [] as Array<Record<string, unknown>>,
  retireInputs: [] as Array<Record<string, unknown>>,
  packInputs: [] as Array<Record<string, unknown>>,
  packAnswer: null as null | Record<string, unknown>,
  retireAnswer: { status: "proposed", proposalId: "inner-proposal" } as Record<
    string,
    unknown
  >,
  gateDecision: {
    decision: "propose",
    reasonCode: "APP_OUTWARD_INTENT",
  } as Record<string, unknown>,
  skillRow: {} as Record<string, unknown>,
  capabilityProposals: [] as Array<Record<string, unknown>>,
}));

const CHANNEL = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  // One select shape serves both reads: the skill row (execute-capability)
  // and the channel row (messaging.send with a channelId).
  const rows = (table: unknown) =>
    table === (actual as Record<string, unknown>).channels
      ? [
          {
            id: CHANNEL,
            workspaceId: null,
            channelType: "external",
            metadata: { accountId: "acc-1" },
          },
        ]
      : [h.skillRow];
  return {
    ...actual,
    getWorkspaceMembership: async () => ({ role: "owner" }),
    db: {
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            const r = rows(table);
            return {
              limit: async () => r,
              orderBy: () => ({ limit: async () => r }),
              then: (resolve: (v: unknown) => unknown) => resolve(r),
            };
          },
        }),
      }),
    },
  };
});
vi.mock("../connectors/external-dispatch.js", () => ({
  sendExternalMessage: async (input: Record<string, unknown>) => {
    h.sendInputs.push(input);
    return input.mustPropose
      ? { success: false, proposed: true, proposalId: "inner-proposal" }
      : { success: true };
  },
}));
// market.install's inner gate is the install door's own trust decision: with
// `mustPropose` it files a capability.install and installs nothing.
vi.mock("../services/capabilities/marketplace-install.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  runMarketInstall: async (input: Record<string, unknown>) => {
    h.installInputs.push(input);
    return input.mustPropose
      ? {
          status: "proposed",
          proposalId: "inner-proposal",
          reviewUrl: "/open/inner-proposal",
        }
      : { status: "installed", result: {} };
  },
}));
// inbound_source.connect files its own `webhook/inbound_source.connect` under
// EVERY verdict (its preflight and filing run for real on PGlite in
// `services/webhooks/connect-inbound-source.pglite.test.ts`).
vi.mock("../services/webhooks/connect-inbound-source.js", () => ({
  proposeInboundSourceConnect: async (input: Record<string, unknown>) => {
    h.connectInputs.push(input);
    return { status: "proposed", proposalId: "inner-proposal" };
  },
}));
// design.apply's inner gate is the governed entity door, told `forcePropose`
// under `mustPropose` (`applyDesign`; its own suite drives that half).
vi.mock("../services/designs/design-door.js", () => ({
  applyDesign: async (ctx: Record<string, unknown>) => {
    h.designInputs.push(ctx);
    return ctx.mustPropose
      ? { status: "proposed", proposalId: "inner-proposal", reviewUrl: null }
      : { status: "applied", designId: "d1" };
  },
}));
// The retire doors file a PENDING retire proposal under EVERY verdict and have
// no execute branch (their filing runs for real on PGlite in
// `services/pod-hygiene/__tests__/retire-*.pglite.test.ts`). The probe is that
// the router's propose door was reached with the request, and nothing else.
const retireRouter = (door: string) => ({
  createCaller: () => ({
    proposeRetire: async (input: Record<string, unknown>) => {
      h.retireInputs.push({ door, ...input });
      return h.retireAnswer;
    },
  }),
});
vi.mock("../routers/profiles.js", () => ({
  profilesRouter: retireRouter("profile"),
}));
vi.mock("../routers/property-defs.js", () => ({
  propertyDefsRouter: retireRouter("property_def"),
}));
// pod_hygiene.propose_pack files ONE pending cleanup pack under EVERY verdict
// and applies nothing (its filing, measuring and refusals run for real on
// PGlite in `services/pod-hygiene/__tests__/propose-pack.pglite.test.ts`).
vi.mock("../services/pod-hygiene/propose-pack.js", () => ({
  proposeCleanupPack: async (input: Record<string, unknown>) => {
    h.packInputs.push(input);
    return (
      h.packAnswer ?? {
        status: "proposed",
        proposalId: "inner-proposal",
        filed: 1,
        refused: [],
        failed: [],
        suppressed: [],
        truncated: {},
        superseded: [],
      }
    );
  },
}));
vi.mock("../services/capabilities/market-sources.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveMarketSource: async () => ({ official: true }),
  listMarketSources: async () => [],
}));
vi.mock("../services/capabilities/gate-capability-execution.js", () => ({
  gateCapabilityExecution: async () => h.gateDecision,
  CAPABILITY_RUN_PROPOSAL: { targetType: "capability", proposalType: "run" },
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createPendingProposal: async (input: Record<string, unknown>) => {
    h.capabilityProposals.push(input);
    return { id: "outer-proposal" };
  },
}));

const { SELF_GATED_BUILTIN_VERBS, executeCapability } =
  await import("../services/capabilities/execute-capability.js");
const { BUILTIN_VERBS } =
  await import("../services/capabilities/builtin-verbs.js");

/** Per verb: params that reach its inner gate, and what proves it got `mustPropose`. */
const PROBES: Record<
  string,
  {
    params: Record<string, unknown>;
    innerGateSaw: () => unknown;
    /** The acting space, for a verb that requires one. */
    workspaceId?: string;
  }
> = {
  "messaging.send": {
    params: { channelId: CHANNEL, content: "hello" },
    innerGateSaw: () => h.sendInputs.at(-1)?.mustPropose,
  },
  "market.install": {
    params: { kind: "capability", slug: "cal-com" },
    innerGateSaw: () => h.installInputs.at(-1)?.mustPropose,
  },
  // Its handler proposes with or without `mustPropose`: the probe is that the
  // proposal door was reached with the request, and nothing else ran.
  "inbound_source.connect": {
    params: {
      workspaceId: "33333333-3333-4333-8333-333333333333",
      name: "Architech contact form",
      project: "thearchitech",
      urlEnvKey: "CONTACT_WEBHOOK_URL",
      secretEnvKey: "CONTACT_WEBHOOK_SECRET",
    },
    innerGateSaw: () => h.connectInputs.length === 1,
  },
  "design.apply": {
    params: {
      designId: "44444444-4444-4444-8444-444444444444",
      baseUpdatedAt: "2026-11-19T00:00:00.000Z",
      ops: [{ op: "remove_block", id: "Text-1" }],
    },
    innerGateSaw: () => h.designInputs.at(-1)?.mustPropose,
  },
  // Decision 0653dca7: a capability.run in front of a retire door was a
  // second approval that retired nothing.
  "profile.propose_retire": {
    params: { profileId: "55555555-5555-4555-8555-555555555555" },
    workspaceId: "33333333-3333-4333-8333-333333333333",
    innerGateSaw: () =>
      h.retireInputs.length === 1 && h.retireInputs[0]!.door === "profile",
  },
  "property_def.propose_retire": {
    params: { propertyDefId: "66666666-6666-4666-8666-666666666666" },
    innerGateSaw: () =>
      h.retireInputs.length === 1 && h.retireInputs[0]!.door === "property_def",
  },
  // Pod health W2: the agent's analysis pack is its own review.
  "pod_hygiene.propose_pack": {
    params: {
      items: [
        {
          action: "close_session",
          subjectId: "77777777-7777-4777-8777-777777777777",
          analysis: { verdict: "evidence", claim: "Idle since August." },
        },
      ],
    },
    innerGateSaw: () => h.packInputs.length === 1,
  },
};

beforeEach(() => {
  h.sendInputs.length = 0;
  h.installInputs.length = 0;
  h.connectInputs.length = 0;
  h.designInputs.length = 0;
  h.retireInputs.length = 0;
  h.packInputs.length = 0;
  h.packAnswer = null;
  h.retireAnswer = { status: "proposed", proposalId: "inner-proposal" };
  h.capabilityProposals.length = 0;
  h.gateDecision = { decision: "propose", reasonCode: "APP_OUTWARD_INTENT" };
});

describe("every self-gated builtin verb hands mustPropose to its inner gate", () => {
  it("market.install is self-gated: an agent's install files its own capability.install", () => {
    // Finding 91a3bfd3: a generic capability.run of market.install replayed as
    // the approver installed directly and failed "Needs setup" with no form.
    expect(SELF_GATED_BUILTIN_VERBS.has("market.install")).toBe(true);
  });

  it("inbound_source.connect is self-gated: a propose verdict files its own card", () => {
    // Decision abaaa696: a generic capability.run would store the call's
    // parameters and its approval would write the run result to recall.
    expect(SELF_GATED_BUILTIN_VERBS.has("inbound_source.connect")).toBe(true);
  });

  it("the retire doors are self-gated: one approval retires, never two", () => {
    // Decision 0653dca7 (founder, 29 Nov 2026): "Propose retire" asked to
    // approve a run whose approval filed a second retire proposal.
    expect(SELF_GATED_BUILTIN_VERBS.has("profile.propose_retire")).toBe(true);
    expect(SELF_GATED_BUILTIN_VERBS.has("property_def.propose_retire")).toBe(
      true
    );
  });

  it("pod_hygiene.propose_pack is self-gated: an agent's analysis pack is ONE review", () => {
    // Pod health W2: a capability.run in front of the filing door would be a
    // second approval in front of the pack the person reviews item by item.
    expect(SELF_GATED_BUILTIN_VERBS.has("pod_hygiene.propose_pack")).toBe(true);
  });

  it("design.apply is self-gated: one entity proposal carries the design's diff", () => {
    // Plan 0fc746f4 §2.6: a capability.run in front of the entity door would
    // be a second gate showing the ops, not the design.
    expect(SELF_GATED_BUILTIN_VERBS.has("design.apply")).toBe(true);
  });

  it("the set is not empty and every member has a probe", () => {
    expect(SELF_GATED_BUILTIN_VERBS.size).toBeGreaterThan(0);
    for (const verb of SELF_GATED_BUILTIN_VERBS) {
      expect(
        PROBES[verb],
        `no probe for self-gated verb "${verb}"`
      ).toBeDefined();
      expect(BUILTIN_VERBS[verb], `no handler for "${verb}"`).toBeDefined();
    }
  });

  it.each([...SELF_GATED_BUILTIN_VERBS])(
    "%s, run with mustPropose, passes it to the inner gate",
    async (verb) => {
      const probe = PROBES[verb]!;
      await BUILTIN_VERBS[verb]!(probe.params, {
        userId: "owner-1",
        workspaceId: probe.workspaceId ?? null,
        mustPropose: true,
      });
      expect(probe.innerGateSaw()).toBe(true);
    }
  );
});

describe("the outer door hands a propose verdict down, never a capability run", () => {
  it.each([...SELF_GATED_BUILTIN_VERBS])(
    "%s: a propose verdict returns the verb's own proposal",
    async (verb) => {
      h.skillRow = {
        id: "11111111-1111-4111-8111-111111111111",
        name: verb,
        approved: true,
        userId: "owner-1",
        kind: "builtin",
        providerSpec: null,
        parameters: null,
        metadata: null,
      };
      const out = await executeCapability({
        verbId: verb,
        parameters: PROBES[verb]!.params,
        workspaceId: PROBES[verb]!.workspaceId ?? null,
        userId: "owner-1",
      });
      expect(out).toMatchObject({
        kind: "proposed",
        proposalId: "inner-proposal",
      });
      expect(PROBES[verb]!.innerGateSaw()).toBe(true);
      expect(h.capabilityProposals).toHaveLength(0);
    }
  );

  it("a dry-run verdict stays a dry-run: the verb never runs", async () => {
    h.gateDecision = { decision: "dry-run" };
    h.skillRow = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "messaging.send",
      approved: true,
      userId: "owner-1",
      kind: "builtin",
      providerSpec: null,
      parameters: null,
      metadata: null,
    };
    const out = await executeCapability({
      verbId: "messaging.send",
      parameters: { channelId: CHANNEL, content: "hello" },
      workspaceId: null,
      userId: "owner-1",
    });
    expect(out.kind).toBe("dry-run");
    expect(h.sendInputs).toHaveLength(0);
  });
});

/*
 * A retire door's other answers reach the agent as what they are (decision
 * 0653dca7): the review already waiting IS the answer, and a refusal is a
 * failed run carrying its reasons, never "did not file its review".
 */
describe("a retire door's other answers, past a propose verdict", () => {
  const run = () => {
    h.skillRow = {
      id: "11111111-1111-4111-8111-111111111111",
      name: "profile.propose_retire",
      approved: true,
      userId: "owner-1",
      kind: "builtin",
      providerSpec: null,
      parameters: null,
      metadata: null,
    };
    return executeCapability({
      verbId: "profile.propose_retire",
      parameters: PROBES["profile.propose_retire"]!.params,
      workspaceId: PROBES["profile.propose_retire"]!.workspaceId ?? null,
      userId: "owner-1",
    });
  };

  it("a retire already waiting is returned as the review, not a second one", async () => {
    h.retireAnswer = { status: "already_pending", proposalId: "waiting-one" };
    await expect(run()).resolves.toMatchObject({
      kind: "proposed",
      proposalId: "waiting-one",
    });
    expect(h.capabilityProposals).toHaveLength(0);
  });

  it("a kind still in use is a failed run that says why, and names the merge", async () => {
    h.retireAnswer = {
      status: "refused",
      reasons: ["3 records still use it"],
      mergeProposalId: "merge-1",
    };
    const out = await run();
    expect(out.kind).toBe("error");
    const message = (out as { message: string }).message;
    expect(message).toContain("3 records still use it");
    expect(message).toContain("merge-1");
    expect(h.capabilityProposals).toHaveLength(0);
  });
});

describe("pod_hygiene.propose_pack through the run door: the agent reads what was filed", () => {
  const PACK = "pod_hygiene.propose_pack";
  const params = {
    items: [
      {
        action: "close_session",
        subjectId: "77777777-7777-4777-8777-777777777777",
        analysis: { verdict: "evidence", claim: "Idle since August." },
      },
    ],
  };
  const run = () => {
    h.skillRow = {
      id: "11111111-1111-4111-8111-111111111111",
      name: PACK,
      approved: true,
      userId: "owner-1",
      kind: "builtin",
      providerSpec: null,
      parameters: null,
      metadata: null,
    };
    return executeCapability({
      verbId: PACK,
      parameters: params,
      workspaceId: null,
      userId: "owner-1",
    });
  };

  it("a proposed filing returns filed, refused, failed, suppressed, truncated and superseded", async () => {
    h.packAnswer = {
      status: "proposed",
      proposalId: "inner-proposal",
      filed: 2,
      refused: [{ ref: "close_session:x", reason: "Not idle" }],
      failed: [],
      suppressed: [{ ref: "close_session:y", reason: "open" }],
      truncated: { close_session: 1 },
      superseded: ["old-pack"],
    };
    const out = await run();
    expect(out).toMatchObject({
      kind: "proposed",
      proposalId: "inner-proposal",
      result: {
        filed: 2,
        refused: [{ ref: "close_session:x", reason: "Not idle" }],
        failed: [],
        suppressed: [{ ref: "close_session:y", reason: "open" }],
        truncated: { close_session: 1 },
        superseded: ["old-pack"],
      },
    });
    expect(h.capabilityProposals).toHaveLength(0);
  });

  it("nothing to file is a run that wrote nothing, its reasons kept", async () => {
    h.packAnswer = {
      status: "nothing_to_file",
      refused: [{ ref: "close_session:x", reason: "Not idle" }],
      failed: [],
      suppressed: [],
    };
    expect(await run()).toMatchObject({
      kind: "run",
      result: {
        status: "nothing_to_file",
        refused: [{ ref: "close_session:x", reason: "Not idle" }],
      },
    });
  });

  it("a filing that could measure nothing is a FAILED run, never applied", async () => {
    h.packAnswer = {
      status: "inspect_failed",
      refused: [],
      failed: [{ ref: "close_session:x", reason: "It could not be measured" }],
      suppressed: [],
    };
    const out = await run();
    expect(out.kind).toBe("error");
    expect(out).toMatchObject({
      message: expect.stringContaining("could not be measured"),
    });
  });
});
