/**
 * MCP `synap_run_capability` passes a verb's refusal CODE on as a field
 * (`reasonCode`) on its error answer. The code no longer rides in the
 * sentence (`refuse()` in `services/pdf/stirling-client.ts`), and the PDF
 * verbs' descriptions tell agents to read `reasonCode`, so this door
 * dropping it would leave an agent with no code at all.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../services/capabilities/execute-capability.js", () => ({
  executeCapability: async () => ({
    kind: "error",
    message: "The PDF engine is off on this pod, so nothing ran.",
    errorClass: "provider",
    reasonCode: "PDF_ENGINE_OFF",
  }),
}));

const { capabilityHandlers } = await import("./capability.js");

describe("synap_run_capability: a refusal's code is a field", () => {
  it("the error answer carries reasonCode beside the sentence and class", async () => {
    const out = await capabilityHandlers.synap_run_capability!({
      toolName: "synap_run_capability",
      args: { verbId: "pdf.compress", parameters: { fileId: "f1" } },
      userId: "user-1",
      apiKeyScopes: ["mcp.read", "mcp.write"],
      agentUserId: null,
      requestedWorkspaceId: null,
    } as never);
    const text = (out as { content: Array<{ text: string }> }).content[0]!.text;
    expect(JSON.parse(text)).toMatchObject({
      error: "The PDF engine is off on this pod, so nothing ran.",
      errorClass: "provider",
      reasonCode: "PDF_ENGINE_OFF",
    });
  });
});
