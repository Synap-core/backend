/**
 * Status pushes of one subject are posted in the order they were emitted,
 * however long each one's audience takes (a listeners request that times out
 * answers after a later one).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const { statusAudience, postToBridge } = vi.hoisted(() => ({
  statusAudience: vi.fn<() => Promise<string[]>>(),
  postToBridge: vi.fn((_body: string) => undefined),
}));
vi.mock("../status-floor.js", () => ({ statusAudience }));
vi.mock("../../../utils/domain-event-bridge.js", () => ({ postToBridge }));

import {
  PREVIOUS_PUSH_WAIT_MS,
  sendStatusPush,
  statusSignalPush,
} from "../status-realtime.js";

const push = (subjectId: string, year: number) =>
  statusSignalPush({
    signal: "stuck",
    subjectType: "playbook_run",
    subjectId,
    facetId: null,
    role: null,
    beganAt: `${year}-01-01T00:00:00.000Z`,
    raisedAt: new Date(`${year}-01-01T00:00:00.000Z`),
  })!;

/** The next audience asked, answered by hand. */
function held() {
  let answer!: (readers: string[]) => void;
  let fail!: (err: Error) => void;
  statusAudience.mockImplementationOnce(
    () =>
      new Promise<string[]>((resolve, reject) => {
        answer = resolve;
        fail = reject;
      })
  );
  return { answer: () => answer(["reader"]), fail: () => fail(new Error("x")) };
}

const posted = () =>
  postToBridge.mock.calls.map(([body]) => {
    const { data } = JSON.parse(body) as {
      data: { subjectId: string; beganAt: string };
    };
    return `${data.subjectId} ${data.beganAt.slice(0, 4)}`;
  });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("status pushes keep their subject's emit order", () => {
  beforeEach(() => {
    postToBridge.mockClear();
    statusAudience.mockReset();
  });

  it("a later push waits for an earlier one; another subject does not", async () => {
    const slow = held();
    const fast = held();
    const other = held();
    const all = [
      sendStatusPush(push("run-a", 2001)),
      sendStatusPush(push("run-a", 2002)),
      sendStatusPush(push("run-b", 2003)),
    ];
    fast.answer();
    other.answer();
    await tick();
    expect(posted()).toEqual(["run-b 2003"]);
    slow.answer();
    await Promise.all(all);
    expect(posted()).toEqual(["run-b 2003", "run-a 2001", "run-a 2002"]);
  });

  it("an earlier audience that never settles holds the later push only so long", async () => {
    vi.useFakeTimers();
    try {
      const stuck = held();
      const next = held();
      const first = sendStatusPush(push("run-d", 2001));
      const second = sendStatusPush(push("run-d", 2002));
      next.answer();
      await vi.advanceTimersByTimeAsync(PREVIOUS_PUSH_WAIT_MS - 1);
      expect(posted()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(posted()).toEqual(["run-d 2002"]);
      stuck.answer();
      await Promise.all([first, second]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed earlier audience does not hold or drop the later push", async () => {
    const broken = held();
    const next = held();
    const all = [
      sendStatusPush(push("run-c", 2001)),
      sendStatusPush(push("run-c", 2002)),
    ];
    next.answer();
    broken.fail();
    await Promise.all(all);
    expect(posted()).toEqual(["run-c 2002"]);
  });
});
