/**
 * An approved template install that stops before its space exists says
 * which template, step and kind — on the stored row AND to the approver
 * (report 7aed31fc, 2026-12-17).
 *
 * Measured: approving `market.install {slug: "finance", kind: "template"}`
 * ended `approval_failed` with "Couldn't apply — an internal error occurred."
 * while the Hub door for the same apply named the step. This drives the REAL
 * classifier and the REAL `dispatchProposalApproval` (the ONE catch every
 * approval door goes through: tRPC `proposals.approve` / `batchApprove`, the
 * Hub approve route and the MCP approve tool all reach it through
 * `applyProposalApproval`), so the three doors cannot disagree.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { TRPCError } from "@trpc/server";
import {
  classifyThrownFailure,
  safeFailureSentence,
  type ProposalFailureMeta,
} from "./failure-classification.js";
import {
  dispatchProposalApproval,
  proposalExecRegistry,
  type ProposalExecutorArgs,
} from "./execution-registry.js";
import { attachTemplateInstallContext } from "../../utils/template-install-failure.js";

const STEP =
  "Workspace creation failed at step 'relations[revenue-stream->company]': " +
  "Profile slug 'company' was not found in profileMap after profile creation — this is a bug";
const FINANCE_SENTENCE =
  'Couldn\'t install the template "Finance" — it stopped at step relations ' +
  '(revenue-stream → company): the kind "company" wasn\'t found on this pod. ' +
  "Try again once Synap is updated, or report it to Synap.";

const marked = (message: string, name?: string) => {
  const err = new Error(message);
  if (name) err.name = name;
  return attachTemplateInstallContext(err, {
    slug: "finance",
    name: "Finance",
  });
};

describe("classifyThrownFailure — a template install's layer-1 failure", () => {
  it("non-vacuity: the same error UNMARKED is the old constant sentence", () => {
    const err = new Error(STEP);
    const meta = classifyThrownFailure(err);
    expect(meta.errorClass).toBe("unknown");
    expect(safeFailureSentence(err, meta)).toBe(
      "Couldn't apply — an internal error occurred."
    );
  });

  it("marked: the class stays `unknown`, the sentence names template, step and kind", () => {
    const err = marked(STEP);
    const meta = classifyThrownFailure(err);
    // No class's fix applies (the AI cannot revise a catalog package; a retry
    // repeats it): the person's, `not_fixable`, as before.
    expect(meta.errorClass).toBe("unknown");
    expect(safeFailureSentence(err, meta)).toBe(FINANCE_SENTENCE);
    // The agent still gets the redacted raw text, agent-only.
    expect(meta.detail).toContain("profileMap");
  });

  it("the catalog's own text never yields an AI-fixable missing field", () => {
    const err = marked(
      "Definition validation failed for 'finance' (1 error):\n  • 'workspaceName' is required"
    );
    const meta = classifyThrownFailure(err);
    // Unmarked, the regex reads `missing_field` (handed back to the AI).
    expect(classifyThrownFailure(new Error(err.message)).errorClass).toBe(
      "missing_field"
    );
    expect(meta.errorClass).toBe("unknown");
    expect(meta.missingFields).toBeUndefined();
    expect(safeFailureSentence(err, meta)).toMatch(
      /^Couldn't install the template "Finance" — its definition isn't valid/
    );
  });

  it("a declared class keeps its own sentence (a TRPCError from the apply)", () => {
    const err = attachTemplateInstallContext(
      new TRPCError({
        code: "FORBIDDEN",
        message: "Only a pod admin can install this.",
      }),
      { slug: "finance", name: "Finance" }
    );
    const meta = classifyThrownFailure(err);
    expect(meta.errorClass).toBe("permission");
    expect(safeFailureSentence(err, meta)).toBe(
      "Only a pod admin can install this."
    );
  });
});

function args(): ProposalExecutorArgs {
  return {
    proposal: {
      id: "p1",
      targetType: "capability",
      targetId: "market:template:finance",
      proposalType: "capability.install",
      workspaceId: null,
      sessionId: null,
      projectId: null,
      agentUserId: "agent-1",
      data: { slug: "finance", kind: "template" },
    } as ProposalExecutorArgs["proposal"],
    payload: null,
    userId: "user-1",
    input: { proposalId: "p1" } as ProposalExecutorArgs["input"],
    ctx: {} as ProposalExecutorArgs["ctx"],
    deps: {} as ProposalExecutorArgs["deps"],
  };
}

let stored: { reason: string; meta?: ProposalFailureMeta } | null = null;
const onFailed = async (
  _id: string,
  reason: string,
  meta?: ProposalFailureMeta
) => {
  stored = { reason, ...(meta ? { meta } : {}) };
};

beforeEach(() => {
  proposalExecRegistry._reset();
  stored = null;
});
afterEach(() => proposalExecRegistry._reset());

describe("dispatchProposalApproval — the stored row and the approver read the same sentence", () => {
  it("a DependencyResolutionError from the install", async () => {
    const err = marked(
      "Definition validation failed for 'crm' (1 error):\n" +
        "  • entityLink: targetProfileSlug 'offer' not in definition.profiles or system profiles",
      "DependencyResolutionError"
    );
    proposalExecRegistry.register({
      key: "capability.install",
      async execute() {
        throw err;
      },
    });
    let caught: unknown;
    try {
      await dispatchProposalApproval(args(), onFailed);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(TRPCError);
    const thrown = caught as TRPCError;
    const expected =
      'Couldn\'t install the template "Finance" — "crm", a template it depends on, ' +
      'names the kind "offer", which this pod doesn\'t have. ' +
      "Try again once Synap is updated, or report it to Synap.";
    expect(stored?.reason).toBe(expected);
    // ONE derivation: what the approver is thrown is what the row stores.
    expect(thrown.message).toBe(expected);
    expect(stored?.meta?.errorClass).toBe("unknown");
    expect(thrown.code).toBe("INTERNAL_SERVER_ERROR");
    // The original stays the server logger's only.
    expect(thrown.cause).toBe(err);
  });

  it("the create door's step error", async () => {
    proposalExecRegistry.register({
      key: "capability.install",
      async execute() {
        throw marked(STEP);
      },
    });
    await expect(dispatchProposalApproval(args(), onFailed)).rejects.toThrow(
      FINANCE_SENTENCE
    );
    expect(stored?.reason).toBe(FINANCE_SENTENCE);
  });
});
