/**
 * MCP carries the same `enhance` block as Hub REST (founder, 17 Dec 2026:
 * "ANY AI gets that logic"):
 *  - `synap_run_capability` on a capability that does not exist here answers
 *    with the outcome built by the REAL producer (`capabilityNotFound`), its
 *    `enhance` intact (the door forwards `ok(outcome)`);
 *  - a thrown limit (an unknown profile, the database's profile refusal once
 *    mapped) becomes an MCP error whose text leads with the suggestion and
 *    ends with the block as JSON (`toSafeToolError`);
 *  - any other thrown error gains no block.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock(
  "../../../services/capabilities/execute-capability.js",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../services/capabilities/execute-capability.js")
      >();
    return {
      ...actual,
      executeCapability: async (input: { verbId?: string }) =>
        actual.capabilityNotFound({ verbId: input.verbId }),
    };
  }
);

const { capabilityHandlers } = await import("./capability.js");
const { toSafeToolError } = await import("../tool-errors.js");
const { UnknownProfileSlugError } =
  await import("../../../utils/assert-known-profile-slug.js");
const { mapDbErrorToTRPC } = await import("../../../utils/error-mappers.js");
const { ProfileNotFoundError } = await import("@synap/database");

const textOf = (r: unknown) =>
  (r as { content: Array<{ text: string }> }).content[0]!.text;

describe("MCP: a limit carries the marketplace offer", () => {
  it("synap_run_capability on a missing verb: the answer carries enhance", async () => {
    const out = await capabilityHandlers.synap_run_capability!({
      toolName: "synap_run_capability",
      args: { verbId: "media.transcribe", parameters: {} },
      userId: "user-1",
      apiKeyScopes: ["mcp.read", "mcp.write"],
      agentUserId: null,
      requestedWorkspaceId: null,
    } as never);
    expect(JSON.parse(textOf(out))).toMatchObject({
      kind: "not_found",
      enhance: {
        limit: "capability",
        search: {
          verbId: "market.search",
          query: "media transcribe",
          kind: "capability",
        },
        install: { verbId: "market.install", proposes: true },
      },
    });
  });

  it("a thrown unknown profile: the error text leads with the suggestion and ends with the block", () => {
    const err = new UnknownProfileSlugError("podcast");
    const r = toSafeToolError(err, "synap_get_entities");
    expect(r.isError).toBe(true);
    const text = textOf(r);
    expect(text).toContain(err.enhance!.suggestion);
    const last = text.split("\n").pop()!;
    expect(last.startsWith("enhance: ")).toBe(true);
    expect(JSON.parse(last.slice("enhance: ".length))).toMatchObject({
      limit: "domain",
      search: { query: "podcast", kind: "template" },
    });
  });

  it("the database's profile refusal, mapped: the same block", () => {
    const r = toSafeToolError(
      mapDbErrorToTRPC(new ProfileNotFoundError("recipe", "u", "w")),
      "synap_create_entity"
    );
    expect(textOf(r)).toMatch(/\nenhance: \{"limit":"domain"/);
  });

  it("any other error gains no block", () => {
    const r = toSafeToolError(
      new Error("Entity e1 not found"),
      "synap_get_entity"
    );
    expect(textOf(r)).not.toContain("enhance:");
  });
});
