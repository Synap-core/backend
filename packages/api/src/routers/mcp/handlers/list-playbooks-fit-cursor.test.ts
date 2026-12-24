/**
 * `synap_list_playbooks` never drops rows (report 93d28c99): a page the reply
 * cap trims must advance `nextCursor` only past the rows it RETURNED. The door
 * keeps its cursor after the page's last row, so before the fix every row the
 * fit cut from the page's end was skipped for good. The door is stubbed with a
 * real keyset (createdAt desc, id asc), and the walk must see every row once.
 */
import { describe, it, expect, vi } from "vitest";
import {
  decodeDefinitionCursor,
  encodeDefinitionCursor,
} from "../../../utils/keyset-cursor.js";

const ROWS = Array.from({ length: 40 }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  name: `Playbook ${i}`,
  status: "active",
  workspaceId: null,
  version: 1,
  createdAt: new Date(Date.UTC(2026, 0, 1) - i * 60_000),
  // Big enough that detail:'full' pages overflow the reply cap.
  goalTemplate: "x ".repeat(600) + i,
}));

vi.mock("../../hub-protocol/playbook-doors.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listPlaybooksDoor: async (
    _i: unknown,
    input: { limit?: number; cursor?: string }
  ) => {
    const limit = input.limit ?? 25;
    let start = 0;
    if (input.cursor) {
      const c = decodeDefinitionCursor(input.cursor);
      start = ROWS.findIndex((r) => r.id === c.id) + 1;
    }
    const page = ROWS.slice(start, start + limit);
    const last = page.at(-1);
    return {
      playbooks: page,
      nextCursor:
        start + limit < ROWS.length && last
          ? encodeDefinitionCursor({ at: last.createdAt, id: last.id })
          : null,
    };
  },
}));
vi.mock("@synap/jobs/utils/playbook-scorecard.js", () => ({
  computePlaybookScorecards: async () => ({}),
  compactScorecard: () => null,
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDb: async () => ({}),
}));

import { buildHandlers } from "./build.js";
import { capReply, REPLY_CAP_CHARS } from "../reply-cap.js";
import type { McpToolContext } from "./shared.js";

async function call(args: Record<string, unknown>) {
  const ctx = {
    toolName: "synap_list_playbooks",
    args,
    userId: "user-1",
    apiKeyScopes: ["mcp.read"],
  } as unknown as McpToolContext;
  const res = (await buildHandlers.synap_list_playbooks!(ctx)) as never;
  const capped = capReply("synap_list_playbooks", res) as {
    content: Array<{ text: string }>;
  };
  const text = capped.content[0]!.text;
  return { text, body: JSON.parse(text) as Record<string, any> };
}

describe("synap_list_playbooks: a trimmed page resumes at the first omitted row", () => {
  it("walking nextCursor over trimmed pages yields every playbook once", async () => {
    const ids: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    let trimmed = 0;
    do {
      const { text, body } = await call({
        detail: "full",
        limit: 25,
        ...(cursor ? { cursor } : {}),
      });
      expect(text.length).toBeLessThanOrEqual(REPLY_CAP_CHARS);
      if (body.fit) trimmed++;
      ids.push(...body.playbooks.map((p: { id: string }) => p.id));
      cursor = body.nextCursor ?? undefined;
      if (++pages > 40) throw new Error("paging never ended");
    } while (cursor);
    expect(trimmed).toBeGreaterThan(0);
    expect(ids).toEqual(ROWS.map((r) => r.id));
  });

  it("a trimmed page's cursor sits on the last row it returned", async () => {
    const { body } = await call({ detail: "full", limit: 25 });
    const shown = body.playbooks.length;
    expect(shown).toBeLessThan(25);
    expect(decodeDefinitionCursor(body.nextCursor).id).toBe(
      ROWS[shown - 1]!.id
    );
  });

  it("an untrimmed page keeps the door's own cursor", async () => {
    const { body } = await call({ limit: 3 });
    expect(body.playbooks).toHaveLength(3);
    expect(decodeDefinitionCursor(body.nextCursor).id).toBe(ROWS[2]!.id);
  });
});
