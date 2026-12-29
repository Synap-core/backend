import { describe, expect, it } from "vitest";
import {
  holdOf,
  labelled,
  whoWears,
  type KnownAgent,
} from "./personality-wearers";

const agent = (a: Partial<KnownAgent> & { id: string }): KnownAgent => ({
  name: a.id,
  synapAi: false,
  mine: false,
  detail: null,
  ...a,
});

describe("who wears a personality", () => {
  const agents = new Map(
    [
      agent({ id: "claude", name: "Claude Code", mine: true }),
      agent({ id: "ai", name: "Synap AI", mine: true, synapAi: true }),
      agent({ id: "muse", name: "Muse" }),
      agent({ id: "idle", name: "Idle", mine: true }),
    ].map((a) => [a.id, a])
  );

  it("lists only the agents that wear it, default apart from 'can also be', the reader's first", () => {
    const worn = whoWears(
      [
        { agentUserId: "muse", name: "Muse", isDefault: false },
        { agentUserId: "claude", name: "Claude Code", isDefault: true },
        { agentUserId: "ai", name: "Synap AI", isDefault: false },
      ],
      agents,
      "An agent with no name"
    )!;
    expect(worn.defaults.map((w) => w.id)).toEqual(["claude"]);
    expect(worn.also.map((w) => w.id)).toEqual(["ai", "muse"]);
    expect([...worn.defaults, ...worn.also].map((w) => w.id)).not.toContain(
      "idle"
    );
  });

  it("is unknown while its holders are unread, never nobody", () => {
    expect(whoWears(undefined, agents, "x")).toBeNull();
    expect(whoWears([], agents, "x")).toEqual({ defaults: [], also: [] });
  });

  it("keeps usedBy's name for an agent the list does not name, read-only", () => {
    const worn = whoWears(
      [{ agentUserId: "far", name: null, synapAi: true, isDefault: true }],
      agents,
      "An agent with no name"
    )!;
    expect(worn.defaults[0]).toMatchObject({
      name: "An agent with no name",
      synapAi: true,
      mine: false,
    });
  });

  it("tells namesakes apart by their detail, and only namesakes", () => {
    expect(
      labelled([
        { name: "Codex", detail: "Studio" },
        { name: "codex", detail: "Laptop" },
        { name: "Hermes", detail: "Studio" },
      ]).map((a) => a.label)
    ).toEqual(["Codex · Studio", "codex · Laptop", "Hermes"]);
  });

  it("reads how one agent holds it", () => {
    const holders = [{ agentUserId: "claude", name: null, isDefault: true }];
    expect(holdOf(holders, "claude")).toBe("default");
    expect(holdOf(holders, "muse")).toBe("none");
  });
});
