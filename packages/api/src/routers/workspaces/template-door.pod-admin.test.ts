/**
 * The tRPC template doors (`installFromCatalog`, `ensureTemplate` once its
 * gate grants, `createFromDefinition`, `reconcileFromDefinition`,
 * `applyDefinition`) all apply through `applyTemplateForTrpc`, and their
 * reply cannot carry a request. A template reaches the whole pod (finding
 * e5d12f7d; founder, 8 Dec 2026: "It is a request: a pod admin approves it"),
 * so the door lets only a pod admin through: a member, a space owner
 * included, is refused before anything is applied, and asks through the
 * doors that file a request. A plain named space is not a template.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  admins: new Set<string>(["admin-1"]),
  applied: [] as unknown[],
}));

vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));
vi.mock("../../services/template-apply/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Reached: record it, and stop the door there.
  applyTemplate: async (input: unknown) => {
    h.applied.push(input);
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "SENTINEL" });
  },
}));

import { applyTemplateForTrpc } from "./template-door.js";

const door = (userId: string, over: Record<string, unknown> = {}) =>
  applyTemplateForTrpc({
    userId,
    source: "trpc.test",
    definition: {
      profiles: [{ slug: "deal" }],
      _meta: { slug: "crm" },
    } as never,
    identity: { packageSlug: "crm", templateId: "crm", createdBy: "user" },
    ...over,
  } as never);

beforeEach(() => {
  h.applied.length = 0;
});

describe("the tRPC template doors are a pod admin's", () => {
  it("a member is refused before anything is applied", async () => {
    await expect(door("member-1")).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringContaining(
        "Only a pod admin can install a template"
      ),
    });
    expect(h.applied).toEqual([]);
  });

  it("a caller-written definition with content is a template too", async () => {
    await expect(
      door("member-1", {
        definition: { capabilities: [{ key: "notes" }] },
        identity: { createdBy: "user" },
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.applied).toEqual([]);
  });

  it("a pod admin's install reaches the apply", async () => {
    await expect(door("admin-1")).rejects.toThrow("SENTINEL");
    expect(h.applied).toHaveLength(1);
  });

  it("a member's plain named space is not a template", async () => {
    await expect(
      door("member-1", {
        definition: { workspaceName: "Scratch" },
        identity: { createdBy: "user", workspaceName: "Scratch" },
      })
    ).rejects.toThrow("SENTINEL");
    expect(h.applied).toHaveLength(1);
  });
});
