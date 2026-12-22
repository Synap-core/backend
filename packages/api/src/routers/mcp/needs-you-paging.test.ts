/**
 * `synap_needs_you` paging (findings 40df8ee6, c918009d): ONE fold as a
 * top-level page the reply cap can continue, lean rows, and an input that says
 * what it takes. Pure: the pieces (`needs-you-page.ts`, the tool's schema, the
 * cap); the router's own wiring is in `signals.scope.test.ts`.
 *
 * Negative controls (each seen red with its fix reverted):
 *  - `hoistFold` leaving `rows` nested: the cap-walk case loses rows;
 *  - `pageFold` reading `list.slice(0, limit)`: the paging case repeats rows;
 *  - `leanSignal` returning the row whole: the lean case keeps `access`;
 *  - the tool without `fold` in its schema: the unknown-fold case passes
 *    everything and the hint case names a parameter the tool lacks.
 */
import { describe, it, expect, vi } from "vitest";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { NEEDS_YOU_FOLDS } from "@synap-core/types/needs-you/rule";
import {
  hoistFold,
  leanSignal,
  NEEDS_YOU_FOLD_KEYS,
  pageFold,
  type NeedsYouFoldKey,
} from "../../services/signals/needs-you-page.js";
import type { Signal } from "../../services/signals/needs-you-union.js";
import { capReply } from "./reply-cap.js";
import { toolDefinition } from "./define-tool.js";
import { tools } from "./tools/index.js";

const needsYouSpy = vi.fn();
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  getDb: vi.fn(async () => ({}) as never),
}));
vi.mock("../hub-protocol/utils.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createHubProtocolCallerContext: vi.fn(async () => ({})),
}));
vi.mock("../signals.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  signalsRouter: { createCaller: () => ({ needsYou: needsYouSpy }) },
}));
const { readHandlers } = await import("./handlers/read.js");

const call = (args: Record<string, unknown>) =>
  readHandlers.synap_needs_you!({
    toolName: "synap_needs_you",
    args,
    userId: "u1",
    apiKeyScopes: ["mcp.read"],
    agentUserId: undefined,
  } as never) as Promise<CallToolResult>;
const bodyOf = (r: CallToolResult) =>
  JSON.parse((r.content[0] as { text: string }).text) as Record<string, any>;

const row = (i: number, extra: Partial<Signal> = {}): Signal =>
  ({
    id: `slot:s-${i}:q`,
    kind: "owed-slot",
    title: `Ask ${i}`,
    count: 1,
    occurredAt: new Date(2026, 11, 1, 0, i),
    target: { kind: "session", id: `s-${i}` },
    category: "ai",
    groupKey: `session:s-${i}`,
    ageBucket: "recent",
    repeatCount: 1,
    ...extra,
  }) as Signal;

describe("the fold list is the rule's own", () => {
  it("is the headline plus NEEDS_YOU_FOLDS, never a second list", () => {
    expect([...NEEDS_YOU_FOLD_KEYS]).toEqual(["needs_you", ...NEEDS_YOU_FOLDS]);
  });
});

describe("pageFold counted", () => {
  it("states what the badge counts beyond the rows it can page", () => {
    const list = Array.from({ length: 5 }, (_, i) => row(i));
    const { paging } = pageFold("needs_you", list, 0, 3, 12);
    expect(paging.total).toBe(5);
    expect(paging.counted).toBe(12);
    expect(paging.unlisted).toBe(7);
    // Nothing to say when the page holds the whole count.
    const whole = pageFold("needs_you", list, 0, 3, 5).paging;
    expect(whole.counted).toBeUndefined();
  });
});

describe("pageFold", () => {
  const list = Array.from({ length: 7 }, (_, i) => row(i));
  it("walks the list with no row lost or repeated; nextOffset only while more exists", () => {
    const seen: string[] = [];
    let offset = 0;
    for (let guard = 0; guard < 10; guard++) {
      const { page, paging } = pageFold("needs_you", list, offset, 3);
      expect(paging).toMatchObject({ fold: "needs_you", total: 7, offset });
      seen.push(...page.map((s) => s.id));
      if (paging.nextOffset === undefined) {
        expect("nextOffset" in paging).toBe(false);
        break;
      }
      offset = paging.nextOffset;
    }
    expect(seen).toEqual(list.map((s) => s.id));
  });
  it("past the end is an empty last page, not an error", () => {
    const { page, paging } = pageFold("working", list, 50, 3);
    expect(page).toEqual([]);
    expect(paging.nextOffset).toBeUndefined();
  });
});

describe("leanSignal", () => {
  it("keeps what a triager reads and drops the heavy parts", () => {
    const full = row(1, {
      why: "needs the key",
      priority: "P1",
      access: { subject: "capability", name: "Gmail", from: "" },
      proposalIds: ["p1"],
    } as Partial<Signal>);
    const lean = leanSignal(full);
    expect(lean).toMatchObject({
      id: full.id,
      title: "Ask 1",
      why: "needs the key",
      priority: "P1",
      groupKey: "session:s-1",
      ageBucket: "recent",
    });
    expect("access" in lean).toBe(false);
    expect("proposalIds" in lean).toBe(false);
    expect(JSON.stringify(lean).length).toBeLessThan(
      JSON.stringify(full).length
    );
  });
});

/** The reply the handler writes for a folded read, as `ok()` does. */
function foldedReply(
  all: Signal[],
  fold: NeedsYouFoldKey,
  offset: number,
  limit: number
): CallToolResult {
  const { page, paging } = pageFold(fold, all, offset, limit);
  const rows = {
    needs_you: [],
    working: [],
    stopped: [],
    review_later: [],
    from_system: [],
    changes_to_review: [],
  } as Record<NeedsYouFoldKey, Signal[]>;
  rows[fold] = page;
  const answer = hoistFold({
    lens: "needs-you" as const,
    count: { needsYou: all.length },
    rows,
    truncated: paging.nextOffset !== undefined,
    paging,
  });
  return { content: [{ type: "text", text: JSON.stringify(answer) }] };
}

describe("a page over the reply cap continues at a CORRECT nextOffset", () => {
  // ~1.8k characters a row, as measured on the founder's pod.
  const all = Array.from({ length: 40 }, (_, i) =>
    row(i, { why: "w".repeat(1500) })
  );
  it("walks the whole queue through the cap: no row lost, none repeated", () => {
    const seen: string[] = [];
    let offset = 0;
    let capped = 0;
    for (let guard = 0; guard < 60; guard++) {
      const out = capReply(
        "synap_needs_you",
        foldedReply(all, "needs_you", offset, 30)
      );
      const text = (out.content[0] as { text: string }).text;
      expect(text.length).toBeLessThanOrEqual(16_000);
      const body = JSON.parse(text) as {
        rows: Array<{ id: string }>;
        paging: { offset: number; nextOffset?: number };
        fit?: { omitted: Record<string, number> };
      };
      if (body.fit) capped++;
      seen.push(...body.rows.map((r) => r.id));
      if (body.paging.nextOffset === undefined) break;
      expect(body.paging.nextOffset).toBe(offset + body.rows.length);
      offset = body.paging.nextOffset;
    }
    expect(capped).toBeGreaterThan(0);
    expect(seen).toEqual(all.map((s) => s.id));
  });
});

describe("the tool's input", () => {
  it("refuses an unknown fold, naming the valid ones", async () => {
    const list = await tools.list();
    const schema = list.find((t) => t.name === "synap_needs_you")!
      .inputSchema as { properties: Record<string, { enum?: string[] }> };
    expect(schema.properties.fold?.enum).toEqual([...NEEDS_YOU_FOLD_KEYS]);
    expect(Object.keys(schema.properties)).toEqual(
      expect.arrayContaining(["fold", "offset", "detail"])
    );
    expect(schema.properties.detail?.enum).toEqual(["lean", "full"]);
  });
  it("its narrow hint names the parameters that page it, and the description says each page re-reads", () => {
    const def = toolDefinition("synap_needs_you")!;
    expect(def.narrow).toContain("`fold`");
    expect(def.narrow).toContain("nextOffset");
    expect(def.description).toContain("re-reads the attention");
  });
});

describe("the handler", () => {
  const nested = (paging?: Record<string, unknown>) => ({
    lens: "needs-you",
    count: { needsYou: 2 },
    rows: {
      needs_you: [row(1), row(2)],
      working: [],
      stopped: [],
      review_later: [],
      from_system: [],
      changes_to_review: [],
    },
    truncated: false,
    ...(paging ? { paging } : {}),
  });

  it("a call with none of fold / offset / detail forwards none and answers the nested shape unchanged", async () => {
    needsYouSpy.mockReset().mockResolvedValue(nested());
    const out = bodyOf(await call({ limit: 5 }));
    expect(needsYouSpy.mock.calls[0]![0]).toEqual({ limit: 5 });
    expect(Object.keys(out.rows)).toContain("working");
    expect(Array.isArray(out.rows)).toBe(false);
    expect("paging" in out).toBe(false);
    expect("fold" in out).toBe(false);
  });

  it("a folded call forwards fold / offset / detail and answers that fold as a TOP-LEVEL list with its paging", async () => {
    const paging = { fold: "needs_you", total: 9, offset: 2, nextOffset: 4 };
    needsYouSpy.mockReset().mockResolvedValue(nested(paging));
    const out = bodyOf(
      await call({ fold: "needs_you", offset: 2, limit: 2, detail: "lean" })
    );
    expect(needsYouSpy.mock.calls[0]![0]).toEqual({
      limit: 2,
      fold: "needs_you",
      offset: 2,
      detail: "lean",
    });
    expect(out.rows.map((r: { id: string }) => r.id)).toEqual([
      "slot:s-1:q",
      "slot:s-2:q",
    ]);
    expect(out.paging).toEqual(paging);
    expect(out.fold).toBe("needs_you");
  });

  it("an offset without a fold is refused, before any read", async () => {
    needsYouSpy.mockReset();
    const r = await call({ offset: 3 });
    expect(r.isError).toBe(true);
    expect((r.content[0] as { text: string }).text).toContain("pass `fold`");
    expect(needsYouSpy).not.toHaveBeenCalled();
  });
});
