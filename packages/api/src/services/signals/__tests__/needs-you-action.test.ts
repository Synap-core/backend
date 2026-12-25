/**
 * What each needs-you row can do (decision ff90e1a7): the three shapes of a
 * session nobody runs, an ask's own answers, and a STATUS (nothing to do),
 * which is neither listed nor counted.
 */
import { describe, expect, it } from "vitest";
import {
  countNeedsYou,
  signalFromOwedSlot,
  signalFromPermissionSession,
  statusesOf,
  unionNeedsYou,
  type NotificationSignalInput,
  type PermissionSessionSignalInput,
} from "../needs-you-union.js";

const AT = new Date("2026-12-20T10:00:00.000Z");
const NOW = new Date("2026-12-20T12:00:00.000Z");

const nobody = (
  over: Partial<NonNullable<PermissionSessionSignalInput["notRunning"]>> = {}
): PermissionSessionSignalInput => ({
  id: "s-1",
  title: "Ship",
  goal: null,
  runnerState: null,
  notRunning: { agentUserId: "a-1", agentName: "Claude Code", ...over },
  since: AT,
});

const actionOf = (row: PermissionSessionSignalInput) =>
  signalFromPermissionSession(row, NOW).action;

describe("a session nobody runs", () => {
  it("a held cannot-run code: the code's door, hand-off beside it", () => {
    expect(
      actionOf(nobody({ cannotRun: "GITHUB_PUSH_NOT_GRANTED" }))
    ).toMatchObject({
      door: "pod-admin:settings/review#github-push",
      secondary: ["session:hand-off"],
    });
  });

  it("an open block: its fix, hand-off beside it", () => {
    expect(
      actionOf(
        nobody({
          blockFix: { door: "pod-admin:code-host/connect", label: "Connect" },
        })
      )
    ).toEqual({
      kind: "door",
      door: "pod-admin:code-host/connect",
      label: "Connect",
      secondary: ["session:hand-off"],
    });
  });

  it("a fix that names what it opens keeps the ref on the primary door", () => {
    const fix = {
      door: "access-request:allow" as const,
      label: "Allow",
      ref: "request-1",
    };
    expect(actionOf(nobody({ blockFix: fix }))).toEqual({
      kind: "door",
      ...fix,
      secondary: ["session:hand-off"],
    });
  });

  it("no known reason: hand off, or cancel", () => {
    expect(actionOf(nobody())).toEqual({
      kind: "door",
      door: "session:hand-off",
      label: "Hand to another agent",
      secondary: ["session:cancel"],
    });
  });

  it("a fix that IS hand-off never offers it twice", () => {
    expect(
      actionOf(nobody({ cannotRun: "WORKER_PROTOCOL_NOT_TAKEN" }))
    ).toMatchObject({
      door: "session:hand-off",
      secondary: ["session:cancel"],
    });
  });
});

describe("an ask", () => {
  it("a confirm answers on the card; a slot with no ask opens its session", () => {
    const base = {
      sessionId: "s",
      label: "Ship it",
      owedSince: AT.toISOString(),
    };
    expect(
      signalFromOwedSlot(
        { ...base, ask: { mode: "confirm", prompt: "Ship it now?" } },
        NOW
      ).action
    ).toMatchObject({
      kind: "answer",
      question: "Ship it now?",
      answers: [{ key: "yes" }, { key: "no" }],
    });
    expect(signalFromOwedSlot(base, NOW).action).toMatchObject({
      kind: "door",
      door: "session:open",
    });
  });
});

describe("an alert with no object still has a door", () => {
  it.each([
    [
      "pod.update_rollback_failed",
      "pod-update:u",
      "pod-admin:settings/updates",
    ],
    ["pod.service_heal_exhausted", "pod-heal:api:t", "pod-admin:health"],
    ["connector.sync.failed", null, "connections:open"],
    ["connector.sync.failed", "a:b:gmail", "target:open"],
  ])("%s (%s) opens %s", (type, sourceId, door) => {
    const [row] = unionNeedsYou({
      clusters: [],
      owedSlots: [],
      notifications: [
        {
          id: "n",
          type,
          title: "Alert",
          category: "system",
          sourceType: type.startsWith("connector") ? "connector" : "system",
          sourceId,
          createdAt: AT,
        },
      ],
    });
    expect(row?.action).toMatchObject({ door });
  });
});

describe("a status: nothing to do, so no card and no count", () => {
  const notifications: NotificationSignalInput[] = [
    {
      id: "n-1",
      title: "Sync failed",
      category: "system",
      sourceType: "connector",
      sourceId: "conn-1",
      createdAt: AT,
    },
  ];
  const permissionSessions: PermissionSessionSignalInput[] = [
    {
      id: "s-done",
      title: "Done work",
      goal: null,
      runnerState: null,
      finished: { agentUserId: "a-1", agentName: "Hermes" },
      since: AT,
    },
  ];
  const args = {
    clusters: [],
    owedSlots: [],
    notifications,
    permissionSessions,
    now: NOW,
  };

  it("is listed as a status only", () => {
    expect(unionNeedsYou(args)).toEqual([]);
    expect(statusesOf(args).map((s) => s.id)).toEqual([
      "permission:s-done",
      "notification:n-1",
    ]);
  });

  it("is not in the badge", () => {
    const count = countNeedsYou({
      ...args,
      distinctClusters: 0,
      clustersTruncated: false,
      notificationsTruncated: false,
      owedTruncated: false,
    });
    expect(count.needsYou).toBe(0);
    expect(count.permission).toBe(0);
    expect(count.notifications).toBe(0);
  });
});
