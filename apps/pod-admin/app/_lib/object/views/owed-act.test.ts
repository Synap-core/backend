/**
 * What the owner does about a `session-permission` row on its session's own
 * page: a finished run is work waiting for its review (the page's next
 * move), never "answer it in the terminal" (plan 25a50ba4 L2, finding
 * 78c71db2).
 */
import { describe, expect, it } from "vitest";
import { owedActOf, type OwedActSignal } from "./owed-act";

const S = "11111111-1111-4111-8111-111111111111";
const row = (over: Partial<OwedActSignal>): OwedActSignal => ({
  kind: "session-permission",
  target: { kind: "session", id: S },
  ...over,
});

describe("owedActOf — a session-permission row", () => {
  it("a finished run (try_it) is the page's own next move", () => {
    expect(owedActOf(row({ waitKind: "try_it" }), S)).toEqual({
      kind: "move",
    });
  });

  it("a dropped dependency (decide) is the page's own next move, never the terminal", () => {
    expect(owedActOf(row({ waitKind: "decide" }), S)).toEqual({
      kind: "move",
    });
  });

  it("an agent nobody runs offers its start; a live dialog, the terminal", () => {
    const agent = { agentUserId: "a1", name: "Hermes" };
    expect(
      owedActOf(
        row({ waitKind: "agent_not_running", notRunningAgent: agent }),
        S
      )
    ).toEqual({ kind: "start", agent });
    expect(owedActOf(row({ waitKind: "approval" }), S)).toEqual({
      kind: "terminal",
    });
  });
});
