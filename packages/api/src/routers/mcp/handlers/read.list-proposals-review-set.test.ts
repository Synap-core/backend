/**
 * `synap_list_proposals` hands the agent ONE link for the pending page it
 * listed (`reviewSetUrl`, pod admin's `/review?ids=`), so the person can
 * approve the set in one press. Driven through the real handler and the real
 * BASIC projection; only the row fetch is mocked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REVIEW_SET_MAX_IDS } from "@synap-core/types/proposals";

const h = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));

vi.mock(
  "../../../services/proposals/proposals-service.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    listCreatedProposals: vi.fn(async () => h.rows),
  })
);

import { readHandlers } from "./read.js";
import type { McpToolContext } from "./shared.js";
import { PROPOSAL_IDS_FILTER_MAX } from "../../proposals/scope-conditions.js";

const uuid = (n: number) =>
  `7a000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const row = (n: number) => ({
  id: uuid(n),
  proposalType: "create",
  targetType: "document",
  status: "pending",
  data: {},
  createdAt: new Date("2026-12-04T10:00:00.000Z"),
});

async function listed(args: Record<string, unknown> = {}) {
  const result = await readHandlers.synap_list_proposals!({
    toolName: "synap_list_proposals",
    args,
    userId: "user-1",
    apiKeyScopes: ["mcp.read"],
    caller: {} as McpToolContext["caller"],
    lensCaller: {} as McpToolContext["lensCaller"],
    workspaceAccessible: false,
  });
  const block = result.content?.[0];
  if (!block || block.type !== "text") throw new Error("expected text");
  return JSON.parse(block.text) as {
    proposals: Array<{ id: string }>;
    reviewSetUrl?: string;
  };
}

const env = { ...process.env };
beforeEach(() => {
  process.env.PUBLIC_URL = "https://pod.acme.synap.live";
  delete process.env.POD_ADMIN_URL;
});
afterEach(() => {
  process.env = { ...env };
});

describe("synap_list_proposals — one link for the pending set", () => {
  it("holds exactly the listed ids, on the pod admin review page", async () => {
    h.rows = [row(1), row(2), row(3)];
    const body = await listed();
    expect(body.proposals.map((p) => p.id)).toEqual([
      uuid(1),
      uuid(2),
      uuid(3),
    ]);
    const url = new URL(body.reviewSetUrl!);
    expect(url.origin).toBe("https://pod-admin.acme.synap.live");
    expect(url.pathname).toBe("/review");
    expect(url.searchParams.get("ids")?.split(",")).toEqual([
      uuid(1),
      uuid(2),
      uuid(3),
    ]);
  });

  it("is absent above the set's bound, and the bound fits the list filter", async () => {
    expect(REVIEW_SET_MAX_IDS).toBeLessThanOrEqual(PROPOSAL_IDS_FILTER_MAX);
    h.rows = Array.from({ length: REVIEW_SET_MAX_IDS + 1 }, (_, i) =>
      row(i + 1)
    );
    const body = await listed({ limit: REVIEW_SET_MAX_IDS + 1 });
    expect(body.proposals).toHaveLength(REVIEW_SET_MAX_IDS + 1);
    expect(body).not.toHaveProperty("reviewSetUrl");
  });

  it("is absent for decided proposals and for an empty page", async () => {
    h.rows = [row(1)];
    expect(await listed({ status: "approved" })).not.toHaveProperty(
      "reviewSetUrl"
    );
    h.rows = [];
    expect(await listed()).not.toHaveProperty("reviewSetUrl");
  });
});
