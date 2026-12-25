/**
 * `synap_get_entity` without `entityId` says `entityId` (ticket 2d61ff7c).
 * Past the handler the id is the entities router's `id`, so a call without it
 * failed on a field named `id` — read as "you passed nothing" — while the
 * tool's schema names `entityId`. REAL: the handler; it answers before any
 * read, so nothing is stubbed. An `{ id }` that carries an id is not missing
 * one: it is read as `entityId` (`harmless-forms.ts`).
 */
import { describe, it, expect } from "vitest";
import { parseToolArgs } from "../define-tool.js";
import { readHandlers } from "./read.js";

/** The call as the door runs it: the input check, then the handler. */
async function call(args: Record<string, unknown>): Promise<{
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
}> {
  const input = parseToolArgs("synap_get_entity", args);
  if (!input.ok) return input.result;
  return readHandlers.synap_get_entity!({
    toolName: "synap_get_entity",
    args: input.args,
    userId: "u1",
    apiKeyScopes: ["mcp.read"],
  } as never);
}

describe("synap_get_entity — a missing entityId is named entityId", () => {
  it.each([{}, { entityId: " " }, { id: " " }])(
    "%j is refused naming `entityId`, never `id`",
    async (args) => {
      const res = await call(args);
      expect(res.isError).toBe(true);
      const text = (res.content[0] as { text: string }).text;
      expect(text).toContain("entityId");
      expect(text).not.toMatch(/"path":\["id"\]/);
    }
  );

  it("an id sent as `id` is the entityId, and the handler sees only that", () => {
    const id = "0667d277-0000-4000-8000-000000000000";
    const input = parseToolArgs("synap_get_entity", { id });
    expect(input).toMatchObject({ ok: true, args: { entityId: id } });
    expect(input.ok && input.args).not.toHaveProperty("id");
  });
});
