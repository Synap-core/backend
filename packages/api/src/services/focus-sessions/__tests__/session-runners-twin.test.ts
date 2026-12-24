import { describe, it, expect } from "vitest";
import { markTwins, type SessionRunner } from "../session-runners.js";

const run = (over: Partial<SessionRunner>): SessionRunner => ({
  harness: "claude-code",
  conversationId: "C-1",
  cwd: null,
  agentUserId: null,
  machineUserId: null,
  processId: "",
  processHost: null,
  processStartedAt: null,
  twin: [],
  firstSeenAt: "2026-10-28T10:00:00.000Z",
  lastSeenAt: "2026-10-28T10:00:00.000Z",
  live: true,
  state: null,
  stateSince: null,
  model: null,
  provider: null,
  conversation: null,
  ...over,
});

describe("markTwins", () => {
  const a = run({ processId: "a:1:1700000000000", processHost: "a" });
  const b = run({ processId: "b:2:1700000001000", processHost: "b" });

  it("two live processes of one conversation (id case folded) mark each other", () => {
    const [x, y] = markTwins([a, { ...b, conversationId: "c-1" }]);
    expect(x!.twin.map((t) => t.host)).toEqual(["b"]);
    expect(y!.twin.map((t) => t.host)).toEqual(["a"]);
  });

  it("the same process twice, a runner with no process, a stale copy and another conversation are not twins", () => {
    for (const other of [
      run({ processId: a.processId }),
      run({ processId: "" }),
      run({ processId: b.processId, live: false }),
      run({ processId: b.processId, conversationId: "other" }),
      run({ processId: b.processId, harness: "codex" }),
    ]) {
      expect(markTwins([a, other]).every((r) => r.twin.length === 0)).toBe(
        true
      );
    }
  });

  it("a worker's run that named no conversation is a twin only of a run on the same key", () => {
    // 0497: a run that died before its harness named its conversation is
    // keyed on its key alone (harness and id '').
    const keyOnly = (processId: string) =>
      run({
        harness: "",
        conversationId: "",
        processId,
        processHost: processId,
      });
    const x = keyOnly("x:1:1");
    const y = keyOnly("y:2:2");
    const z = keyOnly("z:3:3");
    const keys = new Map<SessionRunner, string>([
      [x, "11111111-1111-1111-1111-111111111111"],
      [y, "22222222-2222-2222-2222-222222222222"],
      [z, "11111111-1111-1111-1111-111111111111"],
    ]);
    const [mx, my, mz] = markTwins([x, y, z], (r) => keys.get(r) ?? null);
    // Two keys' runs share no conversation: y is nobody's twin.
    expect(my!.twin).toEqual([]);
    expect(mx!.twin.map((t) => t.host)).toEqual(["z:3:3"]);
    expect(mz!.twin.map((t) => t.host)).toEqual(["x:1:1"]);
    // No key known: never a twin.
    expect(markTwins([x, z]).every((r) => r.twin.length === 0)).toBe(true);
  });
});
