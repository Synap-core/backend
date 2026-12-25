/**
 * synap_match_playbooks — a SIGNAL-LESS call is refused, loudly.
 *
 * Measured on the live pod (2026-09-20): a caller that passed `intent`
 * instead of `intentText` got 15 candidates, every one tied at the ranker's
 * floor score. Nothing in the MCP layer rejects an unknown key, so the
 * mistyped argument simply vanished and the tool answered a question nobody
 * asked — a plausible, ranked, meaningless list.
 *
 * The refusal is the house error door (`toolError` → `isError: true` TEXT the
 * model can read and retry from), and it names the argument.
 *
 * WHAT THIS DOES NOT COVER, measured: a mistyped argument ALONGSIDE a real
 * signal (e.g. `intent` + `profileSlug`) still ranks on what was understood.
 * The last case below pins that boundary rather than implying coverage.
 */

import { describe, it, expect, vi } from "vitest";

const { matchForEntity, readStartables } = vi.hoisted(() => ({
  matchForEntity: vi.fn(),
  readStartables: vi.fn(async (): Promise<unknown> => null),
}));
vi.mock("../../../services/playbooks/startable.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../services/playbooks/startable.js")
  >()),
  readStartables,
}));

vi.mock("../../playbooks.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../playbooks.js")>()),
  playbooksRouter: { createCaller: () => ({ matchForEntity }) },
}));
vi.mock("../../hub-protocol/utils.js", () => ({
  createHubProtocolCallerContext: vi.fn(async () => ({})),
}));
vi.mock("../../hub-protocol/rest/_shared.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../hub-protocol/rest/_shared.js")
  >()),
  getUserMemberWorkspaceIds: vi.fn(async () => ["ws-1"]),
}));

import { buildHandlers } from "./build.js";
import { REPLY_CAP_CHARS } from "../reply-cap-budget.js";
import type { McpToolContext } from "./shared.js";

const ctx = (args: Record<string, unknown>): McpToolContext =>
  ({
    toolName: "synap_match_playbooks",
    args,
    userId: "user-1",
    apiKeyScopes: ["mcp.read"],
    caller: {} as McpToolContext["caller"],
    lensCaller: {} as McpToolContext["lensCaller"],
    workspaceAccessible: true,
  }) as McpToolContext;

const run = (args: Record<string, unknown>) =>
  buildHandlers.synap_match_playbooks!(ctx(args));

describe("synap_match_playbooks — no signal, no match", () => {
  it("refuses a call with NO signal and names the argument", async () => {
    const result = await run({});
    expect(result.isError).toBe(true);
    const block = result.content?.[0];
    if (!block || block.type !== "text") throw new Error("expected text");
    // The message must be actionable: the right spelling, and the other door.
    expect(block.text).toContain("intentText");
    expect(block.text).toContain("synap_list_playbooks");
    // Nothing was ranked — the refusal happens before any lookup.
    expect(matchForEntity).not.toHaveBeenCalled();
  });

  it("refuses the MEASURED mistype — `intent` instead of `intentText`", async () => {
    const result = await run({ intent: "plan next content" });
    expect(result.isError).toBe(true);
    expect(matchForEntity).not.toHaveBeenCalled();
  });

  it("refuses a BLANK intentText — whitespace is not a signal", async () => {
    const result = await run({ intentText: "   " });
    expect(result.isError).toBe(true);
    expect(matchForEntity).not.toHaveBeenCalled();
  });

  it("a real signal still ranks — profileSlug alone is enough", async () => {
    matchForEntity.mockResolvedValue([]);
    const result = await run({ profileSlug: "post", workspaceId: "ws-1" });
    expect(result.isError).toBeUndefined();
    expect(matchForEntity).toHaveBeenCalledWith(
      expect.objectContaining({ profileSlug: "post" })
    );
  });

  it("the agent door caps, trims and drops a one-shared-word tail", async () => {
    const row = (id: string, score: number) => ({
      id,
      score,
      goalTemplate: "g".repeat(900),
      signals: [{ type: "intent" }, { type: "anyKind" }],
    });
    matchForEntity.mockResolvedValue([
      row("strong", 20),
      ...Array.from({ length: 18 }, (_, i) => row(`tail-${i}`, 1.5)),
    ]);
    const result = await run({ intentText: "fix wave", workspaceId: "ws-1" });
    const block = result.content?.[0];
    if (!block || block.type !== "text") throw new Error("expected text");
    const rows = JSON.parse(block.text) as Array<{
      id: string;
      goalTemplate: string;
    }>;
    expect(rows.map((r) => r.id)).toEqual(["strong"]);
    expect(rows[0]!.goalTemplate.length).toBeLessThan(250);
  });

  it("lists what else can be started, so a wish in other words finds it", async () => {
    const startable = (id: string, name: string, scope: string | null) => ({
      id,
      name,
      scope,
      description: `${name}, explained. More.`,
      params:
        scope === "project"
          ? [{ name: "clients", label: "How many clients?" }]
          : [],
    });
    readStartables.mockResolvedValueOnce({
      goals: [startable("g1", "Sign the first clients", "project")],
      work: [
        startable("ranked", "Win a deal", null),
        startable("w1", "Qualify a lead", null),
      ],
    });
    matchForEntity.mockResolvedValue([
      { id: "ranked", score: 5, signals: [{ type: "intent" }] },
    ]);
    const result = await run({
      intentText: "Je veux mes premiers clients",
      workspaceId: "ws-1",
    });
    const block = result.content?.[0];
    if (!block || block.type !== "text") throw new Error("expected text");
    const body = JSON.parse(block.text);
    expect(body.playbooks.map((p: { id: string }) => p.id)).toEqual(["ranked"]);
    // Each once: the ranked row is not listed again.
    expect(body.alsoStartable).toMatchObject({
      goals: [
        {
          id: "g1",
          name: "Sign the first clients",
          for: "Sign the first clients, explained",
          params: { clients: "How many clients?" },
        },
      ],
      work: ["w1 Qualify a lead: Qualify a lead, explained"],
    });
    expect(body.alsoStartable.work).toHaveLength(1);
  });

  it("a pod with hundreds of playbooks: the reply stays under its cap, names before details, the rest counted", async () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        name: `Playbook number ${i}`,
        scope: null,
        description: `${"What it does, in some words ".repeat(4)}.`,
      }));
    const list = async (n: number) => {
      readStartables.mockResolvedValueOnce({ goals: [], work: many(n) });
      matchForEntity.mockResolvedValue([]);
      const result = await run({ intentText: "clients", workspaceId: "ws-1" });
      const block = result.content?.[0];
      if (!block || block.type !== "text") throw new Error("expected text");
      expect(block.text.length).toBeLessThan(REPLY_CAP_CHARS);
      return JSON.parse(block.text).alsoStartable as {
        work: string[];
        moreWork?: number;
      };
    };
    expect((await list(20)).work[0]).toMatch(/number 0: What it does/);
    const names = await list(200);
    expect(names.work).toHaveLength(200);
    expect(names.work[0]).toMatch(/number 0$/);
    const cut = await list(400);
    expect(cut.work.length + cut.moreWork!).toBe(400);
    expect(cut.moreWork).toBeGreaterThan(0);
  });

  it("a failed list says so and keeps the ranked rows", async () => {
    readStartables.mockRejectedValueOnce(new Error("down"));
    matchForEntity.mockResolvedValue([
      { id: "ranked", score: 5, signals: [{ type: "intent" }] },
    ]);
    const result = await run({ intentText: "clients", workspaceId: "ws-1" });
    const block = result.content?.[0];
    if (!block || block.type !== "text") throw new Error("expected text");
    expect(JSON.parse(block.text)).toEqual({
      playbooks: [expect.objectContaining({ id: "ranked" })],
      alsoStartable: {
        status: "unavailable",
        note: expect.stringContaining("could not be read"),
      },
    });
  });

  it("BOUNDARY: a mistype beside a real signal is still silently dropped", async () => {
    // Not an endorsement — a measurement. The MCP layer has no unknown-key
    // rejection, so `intent` is ignored and the call ranks on profileSlug.
    matchForEntity.mockResolvedValue([]);
    const result = await run({
      intent: "plan next content",
      profileSlug: "post",
      workspaceId: "ws-1",
    });
    expect(result.isError).toBeUndefined();
    expect(matchForEntity).toHaveBeenCalledWith(
      expect.not.objectContaining({ intentText: expect.anything() })
    );
  });
});
