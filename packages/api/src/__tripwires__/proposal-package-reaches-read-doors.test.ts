import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ProposalBasicSchema,
  toProposalBasic,
} from "../routers/hub-protocol/rest/_codecs/proposal.js";
import { reviewPackageOfRow } from "../services/proposals/review-package-of-row.js";

/**
 * The review PACKAGE reaches the single-proposal door and the summary list.
 *
 * `proposals.list` stamped `package` and the `package` filter read it, but
 * `proposals.get` (so `synap_get_proposal`) carried none and the summary rows
 * (REST `view=basic`, MCP `synap_list_proposals`) carried none: a row the
 * `bookkeeping` filter returned read as unpackaged. Both now stamp the ONE
 * derivation (`reviewPackageOfRow`), asserted here by VALUE, not by shape.
 */

const base = {
  id: "p1",
  targetId: "t1",
  status: "pending",
  workspaceId: null,
  data: {},
};

describe("toProposalBasic (REST view=basic, MCP summary list) stamps the package", () => {
  // Rows whose packages DIFFER: a stamp that always said one package would
  // fail all but one of them.
  const ROWS = [
    {
      proposalType: "update",
      targetType: "focus_session",
      agentUserId: "agent-1",
      expected: "bookkeeping",
    },
    {
      proposalType: "update",
      targetType: "focus_session",
      agentUserId: null,
      expected: "data-changes",
    },
    {
      proposalType: "update",
      targetType: "playbook",
      agentUserId: "agent-1",
      expected: "how-things-work",
    },
    {
      proposalType: "dev.deploy_approval",
      targetType: "dev",
      agentUserId: "agent-1",
      expected: "releases",
    },
  ] as const;

  for (const r of ROWS) {
    it(`${r.targetType}/${r.proposalType} by ${r.agentUserId ?? "a person"} files under ${r.expected}`, () => {
      const row = { ...base, ...r };
      const basic = toProposalBasic(row);
      expect(basic.package).toBe(r.expected);
      // The same value the `package` filter compares against.
      expect(basic.package).toBe(reviewPackageOfRow(row));
      expect(() => ProposalBasicSchema.parse(basic)).not.toThrow();
    });
  }
});

describe("proposals.get stamps the package", () => {
  const src = readFileSync(
    fileURLToPath(new URL("../routers/proposals.ts", import.meta.url)),
    "utf8"
  );
  const start = src.indexOf("  get: protectedProcedure");
  const end = src.indexOf("approvalProgress: protectedProcedure", start);
  const body = src.slice(start, end);

  it("finds the procedure it guards", () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
  });

  it("reads the package through the one derivation", () => {
    expect(body).toMatch(/package:\s*reviewPackageOfRow\(proposal\)/);
  });
});
