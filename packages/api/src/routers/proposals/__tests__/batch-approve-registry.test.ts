/**
 * `proposals.batchApprove` must route through the proposal-execution registry.
 *
 * THE BUG (live, user-facing): `batchApprove` inlined ONLY the generic
 * `.validated`-emit path, flipped the row to APPROVED and emitted
 * `emitProposalReviewed` — it never resolved or ran an executor. So "Approve
 * all" (ProposalsCell / ProposalReviewBoard, rendered in the browser's
 * Sessions/Workflows ground cell) silently did NOTHING for every proposal type
 * whose subject the materializer worker has no case for — automation/execute,
 * document/create, channel/*, property_def/create, focus_session/create|update,
 * project/create|archive, skill/create, automation/create, playbook/*,
 * messaging.external.send, capability.run|install|enable, provider.action —
 * and ran the WRONG (generic) path for the ~13 subjects it does handle.
 *
 * THE FIX: both approve doors now call ONE function, `applyProposalApproval`
 * (proposals.ts), whose tail is `dispatchProposalApproval` (execution-registry
 * .ts) — resolve → execute → APPROVAL_FAILED-on-throw → re-throw. A batch
 * approve is exactly N single approves.
 *
 * Same no-DB style as execute-executors.test.ts / workspace-create-executor
 * .test.ts (the api suite needs live Postgres for anything touching the db):
 * the runtime dispatch is proven EXECUTABLY against the real
 * `dispatchProposalApproval`, and the wiring of the two callers is proven
 * structurally against the source.
 *
 * Coverage:
 *   (a) the regression — a key with NO materializer case (automation/execute)
 *       really does invoke its SPECIFIC executor through the shared door
 *   (b) both doors call the one function; batch no longer inlines its own
 *       status flip / audit emit
 *   (c) partial failure — item 3 of 10 throwing sinks neither 1-2 nor 4-10
 *   (d) per-item failure is VISIBLE (APPROVAL_FAILED + rejectionReason + the
 *       item's `error`), never silent
 *   (e) idempotency per item
 *   (f) the client return contract is unchanged
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { readFileSync } from "fs";
import { join } from "path";
import {
  proposalExecRegistry,
  dispatchProposalApproval,
  type ProposalExecutorArgs,
  type ProposalExecutor,
  type ProposalExecutorResult,
} from "../execution-registry.js";
import { readExecutorsSource } from "./read-executors-source.js";
import { stripComments } from "../../../../../../scripts/strip-comments.mjs";

// What the approver's own role lets their yes do reads the pod: it has its own
// test (`approved-act-happens.pglite.test.ts`). Here a yes is enough.
vi.mock("../../../services/proposals/approved-act.js", () => ({
  runApprovedAct: (_proposal: unknown, _userId: string, run: () => unknown) =>
    run(),
}));

// vitest cwd is the api package root (mirrors execute-executors.test.ts).
const API_SRC = join(process.cwd(), "src");
function readSrc(relFromApiSrc: string): string {
  return readFileSync(join(API_SRC, relFromApiSrc), "utf8");
}
function readRepo(relFromApiRoot: string): string {
  return readFileSync(join(process.cwd(), relFromApiRoot), "utf8");
}

const ROUTER = readSrc("routers/proposals.ts");
// Wave 5 router-decomposition (2026-08-12) moved `applyProposalApproval` (and
// the `dispatchProposalApproval` tail it drives) out of proposals.ts into
// proposals/apply-approval.ts — a path re-key, not a behavior change. Read
// both so the structural assertions below still see the same source.
const APPLY_APPROVAL = readSrc("routers/proposals/apply-approval.ts");
const EXECUTORS = readExecutorsSource(API_SRC);

/** `batchApprove`'s body (up to the next procedure) and its per-item door. */
const BATCH_APPROVE_BLOCK = (() => {
  const start = ROUTER.indexOf("batchApprove: protectedProcedure");
  const end = ROUTER.indexOf("batchReject: protectedProcedure", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const item = ROUTER.indexOf("type ApproveManyItem = {");
  expect(item, "the per-item door vanished — scan is blind").toBeGreaterThan(
    -1
  );
  return (
    ROUTER.slice(start, end) +
    ROUTER.slice(item, ROUTER.indexOf("export const proposalsRouter", item))
  );
})();

/** `approve`'s body (up to the next procedure). */
const APPROVE_BLOCK = (() => {
  const start = ROUTER.indexOf("\n  approve: protectedProcedure");
  const end = ROUTER.indexOf("\n  revise: protectedProcedure", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return ROUTER.slice(start, end);
})();

/** A minimal proposal row of the given type. */
function proposalRow(
  id: string,
  targetType: string,
  proposalType: string
): ProposalExecutorArgs["proposal"] {
  return {
    id,
    targetType,
    targetId: `${id}-target`,
    proposalType,
    workspaceId: "ws-1",
    sessionId: null,
    projectId: null,
    agentUserId: "agent-1",
    // Asked for the person who approves (every filing door writes it).
    subjectUserId: "user-1",
    sourceMessageId: null,
    data: { source: "test" },
  };
}

function args(
  proposal: ProposalExecutorArgs["proposal"]
): ProposalExecutorArgs {
  return {
    proposal,
    payload: null,
    userId: "user-1",
    input: { proposalId: proposal.id },
    ctx: {} as ProposalExecutorArgs["ctx"],
    deps: {} as ProposalExecutorArgs["deps"],
  };
}

const noopOnFailed = async () => {};

beforeEach(() => proposalExecRegistry._reset());
afterEach(() => proposalExecRegistry._reset());

// ───────────────────────────────────────────────────────────────────────────
// (a) THE REGRESSION. A batched proposal whose key has NO materializer case
//     must invoke its SPECIFIC executor. Executable against the real dispatch.
// ───────────────────────────────────────────────────────────────────────────
describe("(a) a key with no materializer case runs its specific executor", () => {
  it("the materializer genuinely has no 'automation' case (why this matters)", () => {
    const materializer = readRepo("../jobs/src/workers/materializer.ts");
    expect(materializer).not.toContain('case "automation":');
    // …so the generic `.validated`-emit path — all batchApprove used to do —
    // provably cannot run an automation. Only the executor can.
  });

  it("an `automation/execute` executor exists to be resolved", () => {
    expect(EXECUTORS).toMatch(/key:\s*["']automation\/execute["']/);
  });

  it("dispatchProposalApproval RUNS it (not the catch-all)", async () => {
    const ran: string[] = [];
    proposalExecRegistry.register({
      key: "*/*",
      async execute() {
        ran.push("catch-all");
        return { success: true };
      },
    });
    proposalExecRegistry.register({
      key: "automation/execute",
      async execute() {
        ran.push("automation/execute");
        return { success: true };
      },
    });

    const result = await dispatchProposalApproval(
      args(proposalRow("p1", "automation", "execute")),
      noopOnFailed
    );

    expect(result).toEqual({ success: true });
    // The whole bug: this used to be [] for a batch approve, and would be
    // ["catch-all"] if the specific executor were shadowed.
    expect(ran).toEqual(["automation/execute"]);
  });

  it("every no-materializer-case key resolves to a SPECIFIC executor", async () => {
    // The ~20 keys the old inlined batch path silently no-op'd. Each must beat
    // the catch-all. (`capability.*` / `provider.action` / `messaging.*` are
    // proposalType-only keys — the second lookup step in resolve().)
    const registered = new Set<string>();
    proposalExecRegistry.register({
      key: "*/*",
      async execute() {
        registered.add("catch-all");
        return { success: true };
      },
    });
    for (const key of [
      "document/create",
      "channel/create_branch",
      "channel/merge_branch",
      "channel/create_external",
      "channel/bind",
      "property_def/create",
      "focus_session/create",
      "focus_session/update",
      "project/create",
      "project/archive",
      "skill/create",
      "automation/create",
      "automation/execute",
      "playbook/create",
      "playbook/promote",
      "messaging.external.send",
      "capability.run",
      "capability.install",
      "capability.enable",
      "provider.action",
      "capability/run",
    ]) {
      // Every one of these keys is really registered in approve-executors.ts…
      expect(EXECUTORS).toContain(`key: "${key}"`);
      proposalExecRegistry.register({
        // The loop iterates plain strings; the registry key type is the
        // door vocabulary. Narrow at the seam rather than typing the array.
        key: key as ProposalExecutor["key"],
        async execute() {
          registered.add(key);
          return { success: true };
        },
      });
    }

    // …and each is what the shared dispatch actually reaches.
    for (const [targetType, proposalType] of [
      ["document", "create"],
      ["channel", "create_branch"],
      ["channel", "merge_branch"],
      ["channel", "create_external"],
      ["channel", "bind"],
      ["property_def", "create"],
      ["focus_session", "create"],
      ["focus_session", "update"],
      ["project", "create"],
      ["project", "archive"],
      ["skill", "create"],
      ["automation", "create"],
      ["automation", "execute"],
      ["playbook", "create"],
      ["playbook", "promote"],
      ["message", "messaging.external.send"],
      ["capability", "capability.run"],
      ["capability", "capability.install"],
      ["capability", "capability.enable"],
      ["provider", "provider.action"],
      ["capability", "run"],
    ] as const) {
      await dispatchProposalApproval(
        args(
          proposalRow(
            `p-${targetType}-${proposalType}`,
            targetType,
            proposalType
          )
        ),
        noopOnFailed
      );
    }

    expect(registered.has("catch-all")).toBe(false);
    expect(registered.size).toBe(21);
  });

  it("an unregistered key still throws NOT_IMPLEMENTED (no silent success)", async () => {
    await expect(
      dispatchProposalApproval(
        args(proposalRow("p-x", "no_such_type", "no_such_verb")),
        noopOnFailed
      )
    ).rejects.toThrow(/not yet implemented/i);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// (b) ONE door, two callers — the anti-drift invariant.
// ───────────────────────────────────────────────────────────────────────────
describe("(b) approve and batchApprove share one implementation", () => {
  it("batchApprove calls applyProposalApproval", () => {
    expect(BATCH_APPROVE_BLOCK).toContain("await applyProposalApproval({");
  });

  it("single approve calls the same function", () => {
    // Scoped to the `approve` procedure and blind to the statement around the
    // call: it was `return await …` until #365 (F3 "allow today") kept the
    // result as `const approved = await …`. The call is what must hold, not
    // its line. The interactive door opts in to the background hand-off for
    // a large graph (`background: true`) — the same function, the same gates.
    // That its result is what approve returns is pinned behaviourally in
    // approve-acting-agent-floor.test.ts (the CONTROL case).
    const call = APPROVE_BLOCK.match(
      /await applyProposalApproval\(\{([^}]*)\}\)/
    );
    expect(
      call,
      "approve no longer dispatches through applyProposalApproval"
    ).not.toBeNull();
    expect(call![1]).toMatch(/\bproposal,/);
    expect(call![1]).toMatch(/\bbackground: true\b/);
    // Exactly two call sites: the two approve doors. A third would be drift.
    expect(ROUTER.match(/await applyProposalApproval\(/g)?.length).toBe(2);
    expect(BATCH_APPROVE_BLOCK).toMatch(/await applyProposalApproval\(/);
  });

  it("applyProposalApproval's tail IS the registry dispatch", () => {
    const start = APPLY_APPROVAL.indexOf(
      "export async function applyProposalApproval("
    );
    expect(start).toBeGreaterThan(-1);
    const fn = APPLY_APPROVAL.slice(start);
    expect(fn).toContain("return await dispatchProposalApproval(");
    expect(fn).toContain("ProposalStatus.APPROVAL_FAILED");
  });

  it("batchApprove no longer inlines its own materialization tail", () => {
    // The precise shape of the bug: a hand-rolled `.validated` emit + status
    // flip + reviewed-emit, with no executor resolution anywhere.
    expect(BATCH_APPROVE_BLOCK).not.toContain("auditLog(");
    expect(BATCH_APPROVE_BLOCK).not.toContain("isRequestShapedProposalData");
    expect(BATCH_APPROVE_BLOCK).not.toContain("ProposalStatus.APPROVED,");
    expect(BATCH_APPROVE_BLOCK).not.toContain("emitProposalReviewed(");
  });

  it("the registry is resolved from exactly one place in the router", () => {
    expect(ROUTER).not.toContain("proposalExecRegistry.resolve(");
    expect(APPLY_APPROVAL).not.toContain("proposalExecRegistry.resolve(");
    expect(APPLY_APPROVAL.match(/dispatchProposalApproval\(/g)?.length).toBe(1);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// (c)+(d) partial failure: one item's throw must not sink the batch, and must
//         be VISIBLE. Executable mirror of batchApprove's loop driving the REAL
//         dispatch.
// ───────────────────────────────────────────────────────────────────────────
describe("(c/d) partial failure is isolated and visible", () => {
  /** Faithful mirror of batchApprove's per-item try/catch loop. */
  async function runBatch(
    ids: string[],
    failed: Array<{ proposalId: string; reason: string }>
  ) {
    // Mirrors the door's loop, INCLUDING its per-item `errorCode` derivation.
    // ⚠️ This is a COPY of `batchApprove`'s body, so it proves the dispatch
    // contract, never the router itself — the router's own guarantee is the
    // source scan in `__tripwires__/batch-approve-is-diff-scoped.test.ts`.
    const results: Array<{
      proposalId: string;
      success: boolean;
      error?: string;
      errorCode?: TRPCError["code"];
    }> = [];
    for (const proposalId of ids) {
      try {
        const result = await dispatchProposalApproval(
          args(proposalRow(proposalId, "automation", "execute")),
          async (id, errorMessage) => {
            failed.push({ proposalId: id, reason: errorMessage });
          }
        );
        results.push({ proposalId, success: result.success });
      } catch (error) {
        results.push({
          proposalId,
          success: false,
          error: error instanceof Error ? error.message : "Unknown error",
          errorCode:
            error instanceof TRPCError ? error.code : "INTERNAL_SERVER_ERROR",
        });
      }
    }
    return results;
  }

  it("item 3 of 10 throwing leaves 1-2 done and 4-10 still attempted", async () => {
    const executed: string[] = [];
    proposalExecRegistry.register({
      key: "automation/execute",
      async execute({ proposal }) {
        if (proposal.id === "p3") throw new Error("automation was deleted");
        executed.push(proposal.id);
        return { success: true };
      },
    });

    const failed: Array<{ proposalId: string; reason: string }> = [];
    const ids = Array.from({ length: 10 }, (_, i) => `p${i + 1}`);
    const results = await runBatch(ids, failed);

    expect(results).toHaveLength(10);
    expect(results.filter((r) => r.success).map((r) => r.proposalId)).toEqual([
      "p1",
      "p2",
      "p4",
      "p5",
      "p6",
      "p7",
      "p8",
      "p9",
      "p10",
    ]);
    // 4-10 really RAN — not merely reported success.
    expect(executed).toEqual([
      "p1",
      "p2",
      "p4",
      "p5",
      "p6",
      "p7",
      "p8",
      "p9",
      "p10",
    ]);
  });

  it("the failing item surfaces APPROVAL_FAILED + reason + a per-item error", async () => {
    proposalExecRegistry.register({
      key: "automation/execute",
      async execute({ proposal }) {
        if (proposal.id === "p3") throw new Error("automation was deleted");
        return { success: true };
      },
    });

    const failed: Array<{ proposalId: string; reason: string }> = [];
    const results = await runBatch(["p1", "p2", "p3"], failed);

    // Visible in the DB write the dispatch performs… E1 error-scrub: the
    // PERSISTED reason (passed to onApprovalFailed → rejectionReason) is
    // scrubbed to a generic message for a non-TRPCError, so raw pg/provider text
    // never lands in the stored proposal.
    expect(failed).toEqual([
      {
        proposalId: "p3",
        reason: "Couldn't apply — an internal error occurred.",
      },
    ]);
    // …and in the payload the client renders.
    //
    // CORRECTED (approval-error-redaction wave). This assertion used to read
    // `error: "automation was deleted"` and explain that the throw is re-thrown
    // UNCHANGED so "only the persisted reason is scrubbed". That pinned the
    // leak as correct: `init-trpc.ts` puts `shape.message` on the wire verbatim
    // and `batchApprove` copies `error.message` into `item.error`, so a raw
    // provider body — which routinely echoes the Authorization header that
    // produced it — reached the approver's screen on exactly the path that had
    // just decided it was too dangerous to STORE. The per-item error is now the
    // SAME safe classified sentence as the stored reason: one derivation, so
    // the screen and the row can never disagree.
    expect(results[2]).toEqual({
      proposalId: "p3",
      success: false,
      error: "Couldn't apply — an internal error occurred.",
      // A plain `Error` carries no tRPC code of its own; the CLASS supplies one
      // (`unknown` → INTERNAL_SERVER_ERROR), which is the same honest reading
      // of "this was not a governance refusal".
      errorCode: "INTERNAL_SERVER_ERROR",
    });
    // And the raw text is not reachable from what the client got.
    expect(JSON.stringify(results)).not.toContain("automation was deleted");
  });

  it("batchApprove's loop really is per-item try/catch (no early abort)", () => {
    const tryIdx = BATCH_APPROVE_BLOCK.indexOf("try {");
    const callIdx = BATCH_APPROVE_BLOCK.indexOf(
      "await applyProposalApproval({"
    );
    const catchIdx = BATCH_APPROVE_BLOCK.indexOf("} catch (error) {");
    expect(tryIdx).toBeGreaterThan(-1);
    expect(tryIdx).toBeLessThan(callIdx);
    expect(callIdx).toBeLessThan(catchIdx);
    // The catch pushes a failed result and lets the loop continue — it must not
    // rethrow, which would abort the remaining items.
    // Strip line comments before scanning: the catch explains where its
    // `errorCode` comes from, and the word "throw" in PROSE is not a rethrow.
    // (A guard that reads comments is a guard that fires on documentation.)
    const catchBody = stripComments(BATCH_APPROVE_BLOCK.slice(catchIdx), "ts");
    expect(catchBody).toContain("success: false");
    expect(catchBody).not.toContain("throw ");
  });

  it("the loop is sequential (awaited in-order), not Promise.all", () => {
    expect(BATCH_APPROVE_BLOCK).toContain(
      "for (const proposalId of input.proposalIds)"
    );
    expect(BATCH_APPROVE_BLOCK).not.toContain("Promise.all");
    expect(BATCH_APPROVE_BLOCK).not.toContain("Promise.allSettled");
  });
});

// ───────────────────────────────────────────────────────────────────────────
// (e) idempotency per item — the same guard single approve has.
// ───────────────────────────────────────────────────────────────────────────
describe("(e) idempotency per item", () => {
  it("batchApprove skips every terminal status before dispatching", () => {
    // The one undecided list (pending, approval_failed) through the shared
    // predicate; a hand-written pair is refused by undecided-statuses-one-list.
    expect(BATCH_APPROVE_BLOCK).toContain(
      "if (!isProposalUndecided(proposal.status)) {"
    );
    const guardIdx = BATCH_APPROVE_BLOCK.indexOf("Already ${proposal.status}");
    const callIdx = BATCH_APPROVE_BLOCK.indexOf(
      "await applyProposalApproval({"
    );
    expect(guardIdx).toBeGreaterThan(-1);
    expect(guardIdx).toBeLessThan(callIdx);
  });

  it("the executor's own already-APPROVED guard still short-circuits", async () => {
    let runs = 0;
    let status: "pending" | "approved" = "pending";
    proposalExecRegistry.register({
      key: "automation/execute",
      async execute(): Promise<ProposalExecutorResult> {
        if (status === "approved")
          return { success: true, alreadyApproved: true };
        runs++;
        status = "approved";
        return { success: true };
      },
    });

    const a = args(proposalRow("p1", "automation", "execute"));
    expect(await dispatchProposalApproval(a, noopOnFailed)).toEqual({
      success: true,
    });
    expect(await dispatchProposalApproval(a, noopOnFailed)).toEqual({
      success: true,
      alreadyApproved: true,
    });
    expect(runs).toBe(1);
  });
});

// ───────────────────────────────────────────────────────────────────────────
// (g) APPROVAL_FAILED: the terminal-failure path is recorded, surfaced, and
//     never mistaken for a successful approve by the outcome telemetry.
// ───────────────────────────────────────────────────────────────────────────
describe("(g) executor throw on approve -> APPROVAL_FAILED, never reported as approved", () => {
  it("onApprovalFailed gets (proposalId, message), the error is re-thrown, and reportProposalOutcome/emitAiCorrection never fire", async () => {
    proposalExecRegistry.register({
      key: "automation/execute",
      async execute() {
        // Real executors call deps.reportProposalOutcome (approve-executors.ts's
        // reportApproved helper) ONLY after the risky work succeeds — never
        // before. A throw here must leave it uncalled, exactly like this fake.
        throw new Error("automation was deleted");
      },
    });

    const reportProposalOutcome = vi.fn();
    // emitAiCorrection is not part of the registry-dispatch deps bag at all
    // (it's only invoked from applyProposalApproval's composite-proposal
    // branch in proposals.ts, which returns before ever reaching
    // dispatchProposalApproval) — so the registry path can't fire it by
    // construction. reportProposalOutcome IS deps-injected here, so it's the
    // one worth asserting directly.
    const a = args(proposalRow("p1", "automation", "execute"));
    a.deps = { ...a.deps, reportProposalOutcome } as typeof a.deps;

    const onApprovalFailed = vi.fn(async () => {});

    // CORRECTED (approval-error-redaction wave): it still THROWS — a silently
    // failing item is the bug this dispatch exists to prevent — but with the
    // SAFE classified sentence, not the raw executor text. The original rides
    // as `cause`, which only the server-side logger reads.
    const thrown = await dispatchProposalApproval(a, onApprovalFailed).then(
      () => null,
      (e: unknown) => e
    );
    expect(thrown).toBeInstanceOf(TRPCError);
    expect((thrown as TRPCError).message).toBe(
      "Couldn't apply — an internal error occurred."
    );
    expect(((thrown as TRPCError).cause as Error).message).toBe(
      "automation was deleted"
    );

    // The DB write proposals.ts's onApprovalFailed performs (status flip to
    // APPROVAL_FAILED + rejectionReason) is driven by exactly these args.
    // E1 error-scrub: a NON-TRPCError throw is a raw internal error that may
    // carry pg-constraint text / provider payloads / PII, so the persisted
    // rejectionReason is scrubbed to a fixed generic message — and so is what
    // is thrown at the caller (asserted above).
    expect(onApprovalFailed).toHaveBeenCalledTimes(1);
    // UPDATED (failure-explainability wave): the 3rd `failure` arg used to be
    // `undefined` for any throw that classified as nothing — which is exactly
    // the defect. An unclassified failure is now `errorClass: "unknown"` plus
    // the REDACTED raw text, so the agent can explain what the user's scrubbed
    // sentence deliberately withholds. The scrubbed sentence itself is
    // UNCHANGED, which is the half this test was really guarding.
    expect(onApprovalFailed).toHaveBeenCalledWith(
      "p1",
      "Couldn't apply — an internal error occurred.",
      { errorClass: "unknown", detail: "automation was deleted" },
      // The error itself, for the owner-only record of its cause
      // (`recordProposalFault`, plan 8032a127 D5); never stored on the row.
      expect.objectContaining({ message: "automation was deleted" })
    );
    // …and the raw text reaches the PERSISTED payload only through `detail`,
    // never through the user-facing sentence. (`onApprovalFailed` is a
    // zero-arg `vi.fn`, so its recorded call tuple is typed `[]` — read it
    // through `unknown[]` rather than destructuring a length-0 tuple.)
    const sentence = (
      onApprovalFailed.mock.calls[0] as unknown as unknown[]
    )[1];
    expect(String(sentence)).not.toContain("automation was deleted");
    expect(reportProposalOutcome).not.toHaveBeenCalled();
  });

  it("a TRPCError throw is authored + safe, so its message survives the scrub verbatim", async () => {
    proposalExecRegistry.register({
      key: "automation/execute",
      async execute() {
        // Hand-thrown TRPCErrors are the executor's OWN safe, user-facing copy
        // ("target no longer exists") — the allowlist preserves them so the
        // review UI still shows the actionable reason.
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Couldn't apply — target no longer exists",
        });
      },
    });

    const a = args(proposalRow("p1", "automation", "execute"));
    const onApprovalFailed = vi.fn(async () => {});

    await expect(dispatchProposalApproval(a, onApprovalFailed)).rejects.toThrow(
      "Couldn't apply — target no longer exists"
    );

    expect(onApprovalFailed).toHaveBeenCalledTimes(1);
    // UPDATED (failure-explainability wave): the author-written TRPCError
    // message still survives VERBATIM — that is what this test guards. The 3rd
    // arg is no longer `undefined`: the error CODE now classifies the failure
    // (NOT_FOUND → target_missing), which is what gives the row its recovery
    // affordance instead of leaving it blank.
    expect(onApprovalFailed).toHaveBeenCalledWith(
      "p1",
      "Couldn't apply — target no longer exists",
      expect.objectContaining({ errorClass: "target_missing" }),
      expect.any(TRPCError)
    );
  });
});

// ───────────────────────────────────────────────────────────────────────────
// (f) the client contract must not regress.
// ───────────────────────────────────────────────────────────────────────────
describe("(f) return shape is unchanged", () => {
  it("still returns { results: [{ proposalId, success, error? }] }", () => {
    expect(BATCH_APPROVE_BLOCK).toContain("const results: ApproveManyItem[]");
    expect(BATCH_APPROVE_BLOCK).toContain("type ApproveManyItem = {");
    expect(BATCH_APPROVE_BLOCK).toContain("proposalId: string;");
    expect(BATCH_APPROVE_BLOCK).toContain("success: boolean;");
    expect(BATCH_APPROVE_BLOCK).toContain("error?: string;");
    // ADDITIVE (2026-09-08): the per-item tRPC code, so a client can tell a
    // stale-revision CONFLICT from any other refusal without matching prose.
    expect(BATCH_APPROVE_BLOCK).toContain('errorCode?: TRPCError["code"];');
    expect(BATCH_APPROVE_BLOCK).toContain("return { results };");
    // No field was removed from what the consumer destructures. The success
    // push is now its own arm (the failure arm carries the code), so the
    // literal moved — it did not disappear.
    //
    // ADDITIVE (2026-09-12): an approved graph's failed edges ride on the
    // success item as an OPTIONAL `relationsFailed`, so the push became a
    // multi-line object. The contract is unchanged — `proposalId` and
    // `success: true` are still both on that push — which is what is pinned.
    expect(BATCH_APPROVE_BLOCK).toMatch(
      /return \{\s*proposalId,\s*success: true,/
    );
    expect(BATCH_APPROVE_BLOCK).toContain(
      'relationsFailed?: ProposalExecutorResult["relationsFailed"];'
    );
  });
});
