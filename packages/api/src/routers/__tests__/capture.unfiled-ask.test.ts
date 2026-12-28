/**
 * Capture files no question: an agent's captured body holding a question
 * DEFINITION (`:::synap-ask` + an `ask` props block) is refused 400, never
 * written (`@synap/database` `ask-definition-guard.ts`). Capture stamps its
 * bodies `human`, so the body writer cannot see the agent: the refusal in
 * capture.ts is the only guard on this path.
 *
 * Rows, each ruling a wrong outcome out:
 *  - `resolveCapturedBody` (the body step of `capture.thought` and of
 *    `capture.execute`'s materialization) with an agent: refused 400 with the
 *    body fix, and `setBody` never called (rules out "the body is written,
 *    then the entity create refuses": a stray document);
 *  - the same body from a person: written as it is;
 *  - WIRING (source order, since driving `capture.execute` end to end needs
 *    Postgres): `capture.execute` refuses before its governance gate, and
 *    `capture.thought` resolves the body (and so refuses) before any entity
 *    write.
 *
 * Cannot see: a body that reaches the entity door by another field than
 * `content` / `properties.content`.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
}));

import { EntityBodyService } from "@synap/database";
import { resolveCapturedBody } from "../capture.js";

const DEFINITION = [
  ":::synap-ask",
  "```json",
  '{"key":"ship","ask":{"mode":"confirm"}}',
  "```",
  "",
  "Ship it?",
  ":::",
].join("\n");

let setBody: ReturnType<typeof vi.fn>;
beforeEach(() => {
  setBody = vi.fn(async () => ({ inlineContent: "kept" }));
  vi.spyOn(EntityBodyService.prototype, "setBody").mockImplementation(
    setBody as never
  );
});

const resolve = (agentUserId: string | null) =>
  resolveCapturedBody({
    content: `Plan.\n\n${DEFINITION}\n`,
    userId: "person-1",
    workspaceId: null,
    sessionId: null,
    // The body door opens a transaction for a new document and its fact.
    db: { transaction: async (fn: (tx: object) => unknown) => fn({}) } as never,
    agentUserId,
  });

describe("capture refuses an agent's unfiled question definition", () => {
  it("an agent's body: 400 with the body fix, and nothing is written", async () => {
    await expect(resolve("agent-1")).rejects.toMatchObject({
      code: "BAD_REQUEST",
      statusCode: 400,
      message: expect.stringContaining("synap_create_document({entityId})"),
    });
    expect(setBody).not.toHaveBeenCalled();
  });

  it("a person's body is written as it is", async () => {
    await expect(resolve(null)).resolves.toEqual({
      documentId: undefined,
      inlineContent: "kept",
    });
    expect(setBody).toHaveBeenCalledTimes(1);
  });
});

describe("capture's refusal sits before its gate and its writes (wiring)", () => {
  const src = readFileSync(new URL("../capture.ts", import.meta.url), "utf8");
  const slice = (from: string, to: string) => {
    const a = src.indexOf(from);
    const b = src.indexOf(to, a);
    expect(a, from).toBeGreaterThan(0);
    expect(b, to).toBeGreaterThan(a);
    return src.slice(a, b);
  };

  it("capture.execute refuses before checkPermissionOrPropose", () => {
    const execute = slice(
      "\n  execute: podProcedure",
      "\n  executeWithSchema: podProcedure"
    );
    const guard = execute.search(/\bassertNoUnfiledAskDefinition\s*\(/);
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(execute.indexOf("checkPermissionOrPropose("));
    // It reads both bodies: `content` and the inline `properties.content`.
    const end = execute.indexOf('"body"', guard);
    expect(end).toBeGreaterThan(guard);
    const call = execute.slice(guard, end);
    expect(call).toMatch(/e\.content\b/);
    expect(call).toMatch(/e\.properties\b[^]*?\.content\b/);
  });

  it("capture.thought resolves (and so refuses) the body before any entity write", () => {
    const thought = slice(
      "\n  thought: podProcedure",
      "\n  knownSourceHashes: podProcedure"
    );
    const body = thought.indexOf("resolveCapturedBody({");
    expect(body).toBeGreaterThan(-1);
    expect(thought.slice(body, body + 400)).toContain(
      "agentUserId: ctx.agentUserId"
    );
    expect(body).toBeLessThan(thought.search(/\.create\(\s*\{/));
  });
});
