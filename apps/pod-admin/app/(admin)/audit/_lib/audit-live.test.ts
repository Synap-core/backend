/**
 * The audit log's read (`audit-live.ts`).
 *
 * Rows, each ruling out a wrong outcome:
 *  - every selected action is sent to `system.listAuditLogs` as `actions[]`
 *    (rules out "only the first action reaches the server", the time-dimension
 *    wave's finding of 14 Dec 2026: the others were dropped on a page of 50
 *    rows already fetched for the first one); none selected sends none;
 *  - a push the person's room carries (a pod-wide record changed, a proposal
 *    decided) refreshes the audit read at once, through the console's ONE
 *    socket; a burst folds into one trailing refresh a minute (rules out "a
 *    refresh per push", the load the 60 s timer it replaces did not have);
 *  - a push while the audit read is in flight waits for it;
 *  - CONTROL: an entity push refreshes no needs-you read, and a session push
 *    no audit read (each read keeps its own events and its own window).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startAttentionLive,
  type AttentionCaches,
  type AttentionSocket,
} from "../../components/attention-live";
import type { AuditFilters } from "./filter-bar";
import {
  AUDIT_REFRESH_WINDOW_MS,
  auditLiveRead,
  auditQueryInput,
} from "./audit-live";

const FILTERS: AuditFilters = {
  fromDate: "2026-12-01T00:00:00.000Z",
  toDate: "2026-12-14T23:59:59.999Z",
  userIds: [],
  workspaceIds: [],
  actions: [],
};

describe("auditQueryInput", () => {
  it("sends every selected action", () => {
    const input = auditQueryInput(
      { ...FILTERS, actions: ["create", "approve", "delete"] },
      0,
      null
    );
    expect(input.actions).toEqual(["create", "approve", "delete"]);
    expect(input).not.toHaveProperty("action");
  });

  it("sends no action filter when none is selected", () => {
    expect(auditQueryInput(FILTERS, 0, null).actions).toBeUndefined();
  });

  it("sends one workspace or person only when exactly one is selected, and pages by 50", () => {
    const one = auditQueryInput(
      { ...FILTERS, workspaceIds: ["ws-1"], userIds: ["u-1"] },
      2,
      null
    );
    expect([one.workspaceId, one.userId, one.offset, one.limit]).toEqual([
      "ws-1",
      "u-1",
      100,
      50,
    ]);
    const many = auditQueryInput(
      { ...FILTERS, workspaceIds: ["ws-1", "ws-2"], userIds: ["u-1", "u-2"] },
      0,
      null
    );
    expect([many.workspaceId, many.userId]).toEqual([undefined, undefined]);
  });
});

class FakeSocket implements AttentionSocket {
  handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  active = true;
  connect = vi.fn();
  disconnect = vi.fn();
  on(event: string, listener: (...args: unknown[]) => void) {
    const list = this.handlers.get(event) ?? [];
    list.push(listener);
    this.handlers.set(event, list);
    return this;
  }
  emit(event: string, ...args: unknown[]) {
    for (const l of this.handlers.get(event) ?? []) l(...args);
  }
}

async function start(busy: () => boolean = () => false) {
  const socket = new FakeSocket();
  const needsYou = vi.fn();
  const audit = vi.fn();
  const caches: AttentionCaches = {
    signals: {
      count: { invalidate: needsYou },
      list: { invalidate: vi.fn() },
      countByProject: { invalidate: vi.fn() },
    },
    proposals: { list: { invalidate: vi.fn() } },
  };
  const stop = startAttentionLive({
    askTicket: async () => ({ ticket: "synap_pt_abc", userId: "person-1" }),
    caches,
    random: () => 0.5,
    also: [auditLiveRead({ invalidate: audit, busy })],
    open: () => socket,
  });
  await vi.advanceTimersByTimeAsync(0);
  return { socket, needsYou, audit, stop };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the audit read on the console's socket", () => {
  it.each(["entity:updated", "entity:created", "proposal:reviewed"])(
    "%s refreshes the audit read at once",
    async (event) => {
      const { socket, audit, stop } = await start();
      socket.emit(event);
      expect(audit).toHaveBeenCalledTimes(1);
      stop();
    }
  );

  it("a burst folds into one trailing refresh a minute", async () => {
    const { socket, audit, stop } = await start();
    for (let i = 0; i < 20; i++) socket.emit("entity:updated");
    expect(audit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(AUDIT_REFRESH_WINDOW_MS - 1);
    expect(audit).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(audit).toHaveBeenCalledTimes(2);
    stop();
  });

  it("a push while the audit read is in flight waits for it", async () => {
    let reading = true;
    const { socket, audit, stop } = await start(() => reading);
    socket.emit("entity:updated");
    expect(audit).toHaveBeenCalledTimes(0);
    reading = false;
    await vi.advanceTimersByTimeAsync(AUDIT_REFRESH_WINDOW_MS);
    expect(audit).toHaveBeenCalledTimes(1);
    stop();
  });

  it("CONTROL: an entity push refreshes no needs-you read; a session push no audit read", async () => {
    const { socket, needsYou, audit, stop } = await start();
    socket.emit("entity:updated");
    expect(needsYou).toHaveBeenCalledTimes(0);
    socket.emit("focus_session:updated");
    expect(needsYou).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(1);
    stop();
  });

  it("stopping refreshes nothing after", async () => {
    const { socket, audit, stop } = await start();
    stop();
    socket.emit("entity:updated");
    await vi.advanceTimersByTimeAsync(AUDIT_REFRESH_WINDOW_MS * 2);
    expect(audit).toHaveBeenCalledTimes(0);
  });
});
