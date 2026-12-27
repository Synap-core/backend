/**
 * The delivery of a stored inbound webhook (pipeline-health W1): the
 * `external_webhook.received` fan-out is built FROM the stored row; what did
 * not reach the queue is settled incomplete (owed, for the sweeper) and the
 * retry skips the reactors already delivered; a space-less source fires
 * nothing and says why.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  rows: new Map<string, any>(),
  settled: [] as any[],
  fanned: [] as any[],
  /** Reactor ids that fail on their next call (then succeed). */
  failOnce: new Set<string>(),
  queueDown: false,
  prunes: 0,
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {},
    claimInboundDelivery: async (_db: unknown, id: string) =>
      h.rows.get(id) ?? null,
    settleInboundDelivery: async (_db: unknown, id: string, r: any) => {
      h.settled.push({ id, ...r });
      const row = h.rows.get(id);
      if (row) row.delivered = r.delivered;
    },
    listDueInboundDeliveries: async () => [...h.rows.keys()],
    pruneInboundDeliveries: async () => {
      h.prunes++;
      return 0;
    },
  })
);
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }),
}));
vi.mock("../side-effects.js", () => ({
  fanOutSideEffects: async (p: any, skip: ReadonlySet<string>) => {
    if (h.queueDown) return { delivered: [], failed: [], queueDown: true };
    const delivered: string[] = [];
    const failed: string[] = [];
    for (const id of ["automation-trigger-match", "webhook-delivery"]) {
      if (skip.has(id)) continue;
      if (h.failOnce.delete(id)) {
        failed.push(id);
        continue;
      }
      h.fanned.push({ reactor: id, payload: p });
      delivered.push(id);
    }
    return { delivered, failed, queueDown: false };
  },
}));

import {
  dispatchInboundDelivery,
  dispatchDueInboundDeliveries,
  INBOUND_NO_WORKSPACE,
  N8N_INBOX_SOURCE,
  CODE_HOST_EVENTS_SOURCE,
  inboundSourceHandlerMissing,
  registerInboundSourceHandler,
} from "../inbound-delivery.js";

function row(over: Record<string, unknown> = {}) {
  return {
    id: "row-1",
    subscriptionId: "sub-1",
    userId: "owner-1",
    workspaceId: "ws-1",
    deliveryId: "gh-1",
    event: "pull_request",
    payload: { action: "closed", number: 7 },
    delivered: [] as string[],
    attempts: 1,
    ...over,
  };
}

beforeEach(() => {
  h.rows.clear();
  h.settled.length = 0;
  h.fanned.length = 0;
  h.failOnce.clear();
  h.queueDown = false;
});

describe("dispatchInboundDelivery", () => {
  it("fans out the event FROM the stored row and settles it complete", async () => {
    h.rows.set("row-1", row());
    expect(await dispatchInboundDelivery("row-1")).toBe(true);

    const trigger = h.fanned.find(
      (f) => f.reactor === "automation-trigger-match"
    );
    expect(trigger.payload).toEqual({
      subjectType: "external_webhook",
      action: "received",
      subjectId: "sub-1",
      userId: "owner-1",
      workspaceId: "ws-1",
      data: {
        subscriptionId: "sub-1",
        payload: { action: "closed", number: 7 },
        event: "pull_request",
        deliveryId: "gh-1",
        inboundDeliveryId: "row-1",
      },
    });
    expect(h.settled).toEqual([
      {
        id: "row-1",
        delivered: ["automation-trigger-match", "webhook-delivery"],
        complete: true,
        error: null,
      },
    ]);
  });

  it("leaves event + deliveryId absent when the sender sent none", async () => {
    h.rows.set("row-1", row({ deliveryId: null, event: null }));
    await dispatchInboundDelivery("row-1");
    const data = h.fanned[0].payload.data;
    expect(data).not.toHaveProperty("event");
    expect(data).not.toHaveProperty("deliveryId");
  });

  it("a reactor that fails leaves the row owed; the retry sends ONLY what is still owed", async () => {
    h.rows.set("row-1", row());
    h.failOnce.add("automation-trigger-match");

    expect(await dispatchInboundDelivery("row-1")).toBe(false);
    expect(h.settled[0]).toMatchObject({
      complete: false,
      delivered: ["webhook-delivery"],
      error: "automation-trigger-match",
    });

    const before = h.fanned.length;
    expect(await dispatchInboundDelivery("row-1")).toBe(true);
    const retried = h.fanned.slice(before).map((f) => f.reactor);
    expect(retried).toEqual(["automation-trigger-match"]);
    expect(h.settled[1]).toMatchObject({
      complete: true,
      delivered: ["webhook-delivery", "automation-trigger-match"],
    });
  });

  it("a queue that is down leaves the row owed, with the reason", async () => {
    h.rows.set("row-1", row());
    h.queueDown = true;
    expect(await dispatchInboundDelivery("row-1")).toBe(false);
    expect(h.settled[0]).toMatchObject({
      complete: false,
      error: "queue unavailable",
    });
  });

  it("a source with no space fires nothing and is settled with the reason", async () => {
    h.rows.set("row-1", row({ workspaceId: null }));
    expect(await dispatchInboundDelivery("row-1")).toBe(true);
    expect(h.fanned).toHaveLength(0);
    expect(h.settled[0]).toMatchObject({
      complete: true,
      error: INBOUND_NO_WORKSPACE,
    });
  });

  it("a row it cannot claim (done, or held) is left alone", async () => {
    expect(await dispatchInboundDelivery("row-missing")).toBe(false);
    expect(h.fanned).toHaveLength(0);
    expect(h.settled).toHaveLength(0);
  });

  it("the sweeper delivers every due row", async () => {
    h.rows.set("row-1", row());
    h.rows.set("row-2", row({ id: "row-2", deliveryId: "gh-2" }));
    const r = await dispatchDueInboundDeliveries();
    expect(r).toEqual({ due: 2, delivered: 2, pruned: 0 });
  });

  // The revert that turns it red: prune at every sweep again.
  it("the sweeper prunes once an hour, not every minute", async () => {
    const start = Date.now() + 10 * 3_600_000;
    const at = vi.spyOn(Date, "now");
    try {
      h.prunes = 0;
      for (const minute of [0, 1, 59, 60, 61]) {
        at.mockReturnValue(start + minute * 60_000);
        await dispatchDueInboundDeliveries();
      }
      expect(h.prunes).toBe(2);
    } finally {
      at.mockRestore();
    }
  });

  it("an n8n inbox row fans out inbox_item.received FROM the row (0500)", async () => {
    h.rows.set(
      "row-n",
      row({
        id: "row-n",
        subscriptionId: null,
        source: N8N_INBOX_SOURCE,
        deliveryId: "gmail:me@x:msg-1",
        event: "inbox_item",
        payload: {
          provider: "gmail",
          account: "me@x",
          externalId: "msg-1",
          type: "email",
          title: "Invoice",
          timestamp: "2026-12-09T10:00:00.000Z",
          data: { from: "a@b" },
        },
      })
    );
    expect(await dispatchInboundDelivery("row-n")).toBe(true);
    const trigger = h.fanned.find(
      (f) => f.reactor === "automation-trigger-match"
    );
    expect(trigger?.payload).toMatchObject({
      subjectType: "inbox_item",
      action: "received",
      subjectId: "row-n",
      userId: "owner-1",
      workspaceId: "ws-1",
      data: {
        provider: "gmail",
        externalId: "msg-1",
        title: "Invoice",
        rawData: { from: "a@b" },
        inboundDeliveryId: "row-n",
      },
    });
    expect(h.settled[0]).toMatchObject({ complete: true });
  });

  it("an n8n inbox row the queue did not take stays owed", async () => {
    h.queueDown = true;
    h.rows.set(
      "row-n",
      row({ id: "row-n", subscriptionId: null, source: N8N_INBOX_SOURCE })
    );
    expect(await dispatchInboundDelivery("row-n")).toBe(false);
    expect(h.settled[0]).toMatchObject({ complete: false });
  });

  describe("a door with its own act (github-app)", () => {
    const codeHostRow = () =>
      row({
        id: "row-c",
        subscriptionId: null,
        source: CODE_HOST_EVENTS_SOURCE,
        workspaceId: null,
      });

    it("runs the door's handler FROM the row, fans nothing out, settles complete", async () => {
      const seen: unknown[] = [];
      registerInboundSourceHandler(CODE_HOST_EVENTS_SOURCE, async (r) => {
        seen.push(r.id);
      });
      h.rows.set("row-c", codeHostRow());
      expect(await dispatchInboundDelivery("row-c")).toBe(true);
      expect(seen).toEqual(["row-c"]);
      expect(h.fanned).toEqual([]);
      expect(h.settled).toEqual([
        { id: "row-c", delivered: [], complete: true, error: null },
      ]);
    });

    it("a handler's note settles complete with the reason", async () => {
      registerInboundSourceHandler(
        CODE_HOST_EVENTS_SOURCE,
        async () => "issues opened maps to no fact: stored only"
      );
      h.rows.set("row-c", codeHostRow());
      expect(await dispatchInboundDelivery("row-c")).toBe(true);
      expect(h.settled[0]).toMatchObject({
        complete: true,
        error: "issues opened maps to no fact: stored only",
      });
    });

    it("a handler that throws leaves the row owed, never settled as 'no space'", async () => {
      registerInboundSourceHandler(CODE_HOST_EVENTS_SOURCE, async () => {
        throw new Error("write failed");
      });
      h.rows.set("row-c", codeHostRow());
      expect(await dispatchInboundDelivery("row-c")).toBe(false);
      expect(h.settled).toEqual([
        { id: "row-c", delivered: [], complete: false, error: "write failed" },
      ]);
    });

    // Revert `inboundFailureText` to `err.message` and the body is on the row.
    it("a failed query leaves its database code on the row, never its parameters", async () => {
      registerInboundSourceHandler(CODE_HOST_EVENTS_SOURCE, async () => {
        throw new Error(
          'Failed query: insert into "messages" values ($1)\nparams: a private message',
          { cause: { code: "23505" } }
        );
      });
      h.rows.set("row-c", codeHostRow());
      expect(await dispatchInboundDelivery("row-c")).toBe(false);
      expect(h.settled[0]).toMatchObject({
        complete: false,
        error: "database query failed (23505)",
      });
    });

    it("a source with no handler in this process stays owed", async () => {
      h.rows.set(
        "row-x",
        row({ id: "row-x", subscriptionId: null, source: "unregistered-door" })
      );
      expect(await dispatchInboundDelivery("row-x")).toBe(false);
      expect(h.settled[0]).toMatchObject({
        complete: false,
        error: inboundSourceHandlerMissing("unregistered-door"),
      });
      expect(h.fanned).toEqual([]);
    });
  });
});
