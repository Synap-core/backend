/**
 * Report 32033cb8: `synap_get_document` with a `limit` the reply cap cannot
 * carry came back clipped by the cap while `nextOffset` advanced by the
 * REQUESTED limit, so the characters between were never returned and nothing
 * said so. The slice is now fitted in the handler: what is returned and where
 * `nextOffset` points are the same number, and the cap clips nothing.
 *
 * Negative control: with `fitDocumentSlice` returning `asked`, the contiguity
 * and "cap clips nothing" cases go red.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@synap/database", async (orig) => {
  const actual = await orig<typeof import("@synap/database")>();
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: async () => [],
  };
  return { ...actual, db: {}, getDb: async () => chain };
});
vi.mock("../../../access/index.js", async (orig) => ({
  ...(await orig<typeof import("../../../access/index.js")>()),
  scopedDb: () => ({ findMany: async () => [{ userId: "user-owner" }] }),
}));

import { readHandlers } from "./read.js";
import { capReply } from "../reply-cap.js";

const OWNER = "user-owner";
// Every char is distinct enough to prove order; newlines and quotes inflate JSON.
const BODY = Array.from({ length: 6_000 }, (_, i) => `line ${i} "q"\n`).join(
  ""
);

async function read(args: { limit?: number; offset?: number }) {
  const caller = {
    documents: {
      getDocument: async () => ({
        document: { id: "doc-1", title: "Big", content: BODY },
        sections: [],
      }),
    },
  };
  const raw = await readHandlers.synap_get_document!({
    toolName: "synap_get_document",
    args: { documentId: "doc-1", ...args },
    userId: OWNER,
    apiKeyScopes: ["mcp.read"],
    caller,
  } as never);
  // What the caller actually receives: the handler's reply through the cap.
  const capped = capReply("synap_get_document", raw);
  return JSON.parse((capped.content[0] as { text: string }).text);
}

describe("synap_get_document slices", () => {
  it("a limit above what one reply carries is fitted, never clipped by the cap", async () => {
    const out = await read({ limit: 50_000 });
    expect(out.fit).toBeUndefined();
    expect(out.document.content.length).toBeLessThan(50_000);
    expect(out.slice.limitApplied).toBe(out.document.content.length);
    expect(out.slice.nextOffset).toBe(out.document.content.length);
  });

  it("paging by nextOffset reassembles the whole body, nothing lost", async () => {
    let offset = 0;
    let joined = "";
    for (let i = 0; i < 50; i++) {
      const out = await read({ limit: 50_000, offset });
      expect(out.fit).toBeUndefined();
      expect(out.slice.offset).toBe(offset);
      joined += out.document.content;
      if (out.slice.nextOffset === undefined) break;
      offset = out.slice.nextOffset;
    }
    expect(joined).toBe(BODY);
  });

  it("a limit that fits is honoured exactly", async () => {
    const out = await read({ limit: 500, offset: 100 });
    expect(out.document.content).toBe(BODY.slice(100, 600));
    expect(out.slice.nextOffset).toBe(600);
    expect(out.slice).not.toHaveProperty("limitApplied");
  });
});
