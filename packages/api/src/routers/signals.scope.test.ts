/**
 * `signals.list` / `signals.count` — SCOPE FORWARDING and FAILED-HALF
 * REPORTING.
 *
 * The signals router owns no access logic: it calls `proposals.groups`,
 * `notifCenter.list` and `events.read` through their own routers and the
 * services behind the other doors (`listOwedSlots`, `listSessionsAwaitingReview`,
 * `listActivity`, `listLandedOutputs`). So the thing that can actually break
 * when a scope is added is a scope silently NOT being forwarded — a pod-wide
 * list wearing a container's label — and a failed half silently reading as
 * empty. Those are what these tests pin.
 *
 * DB-FREE: every downstream door is mocked at its module boundary (partial
 * mocks via `importOriginal`) and the assertions read the FORWARDED INPUT.
 * The container FILTER of notifications is behavioural and lives in the
 * PGlite suites (`signals.needs-you-session-pointer.pglite.test.ts`,
 * `signals.lens-page.pglite.test.ts`).
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

const groupsSpy = vi.fn();
const notifListSpy = vi.fn();
const eventsReadSpy = vi.fn();
const owedSpy = vi.fn();
const owedCountSpy = vi.fn();
const reviewSpy = vi.fn();
const activitySpy = vi.fn();
const landedSpy = vi.fn();

vi.mock("./proposals.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./proposals.js")>()),
  proposalsRouter: { createCaller: () => ({ groups: groupsSpy }) },
}));

vi.mock("./notif-center.js", () => ({
  notifCenterRouter: { createCaller: () => ({ list: notifListSpy }) },
}));

vi.mock("./events.js", () => ({
  eventsRouter: { createCaller: () => ({ read: eventsReadSpy }) },
}));

vi.mock("../services/focus-sessions/owed-outputs.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listOwedSlots: async (...args: unknown[]) => {
    owedSpy(...args);
    return [];
  },
  // THE owed number, counted in SQL (decision a93a7086): same lens as the page.
  countNeedsYouOwed: async (...args: unknown[]) => {
    owedCountSpy(...args);
    return {
      folds: {
        needsYou: 0,
        working: 0,
        stopped: 0,
        stoppedSessions: 0,
        reviewLater: 0,
        fromSystem: 0,
        changesToReview: 0,
      },
      total: 0,
      headline: new Set(),
      openPrSessionIds: new Set(),
    };
  },
}));

const issuersSpy = vi.fn();
const appRequestsSpy = vi.fn();
const keyRequestsSpy = vi.fn();
vi.mock("../services/signals/access-requests.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  listPendingIssuers: async (...args: unknown[]) => issuersSpy(...args),
  listPendingAppRequests: async (...args: unknown[]) => appRequestsSpy(...args),
  listPendingKeyRequests: async (...args: unknown[]) => keyRequestsSpy(...args),
  // The AIs held on their old limit (one limit per AI): pinned by their own
  // suite (`access-requests.pglite.test.ts`); none here (this file's db is a
  // stub with no `pod_settings`).
  listHeldAgents: async () => ({ rows: [], truncated: false }),
}));
const brokenConnectionsSpy = vi.fn();
// The sessions waiting on a permission (D-R1): pinned by their own suites
// (`needs-you-folds.tripwire.test.ts`, `permission-sessions.pglite.test.ts`);
// none here (this file creates no session_runners table).
vi.mock("../services/signals/permission-sessions.js", () => ({
  // 0497: the population read the router calls (terminal waits + nobody runs).
  listSessionsWaitingOnYouToRun: async () => ({
    sessions: [],
    truncated: false,
  }),
  listSessionsWaitingForPermission: async () => ({
    sessions: [],
    truncated: false,
  }),
}));
vi.mock("../services/signals/broken-connections.js", () => ({
  listBrokenConnections: async (...args: unknown[]) =>
    brokenConnectionsSpy(...args),
}));
// Guides an install left off: pinned by their own PGlite suite
// (`guides-left-off.pglite.test.ts`); none here.
vi.mock(
  "../services/capabilities/guides-left-off.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    listGuidesOff: async () => [],
  })
);
// What recent approvals landed that needs the person: pinned by its own
// PGlite suite (`landed-needs.pglite.test.ts`); none here.
vi.mock("../services/signals/landed-needs.js", () => ({
  listLandedNeedsPerson: async () => ({ rows: [], truncated: false }),
}));
// An agent's proposed decisions, the same half's other read: pinned by their
// own PGlite suite (`proposed-decisions.pglite.test.ts`); none here.
vi.mock("../services/signals/proposed-decisions.js", () => ({
  listProposedDecisionsPerson: async () => ({ rows: [], truncated: false }),
}));
// The viewer's open space invites: pinned by their own PGlite suite
// (`space-invites.pglite.test.ts`); none here.
vi.mock("../services/signals/space-invites.js", () => ({
  listOpenSpaceInvites: async () => ({ rows: [], truncated: false }),
}));
// The "Make them goals" card's read: pinned by its own PGlite suite
// (`signals.convertible-goals.pglite.test.ts`); none here.
vi.mock("../services/signals/convertible-goals.js", () => ({
  listConvertibleGoals: async () => ({
    rows: [],
    truncated: false,
    newestAt: null,
  }),
}));

vi.mock("../services/projects/project-needs-you.js", () => ({
  listSessionsAwaitingReview: async (...args: unknown[]) => {
    reviewSpy(...args);
    return { sessions: [], truncated: false };
  },
}));

vi.mock("../services/activity/list-activity.js", () => ({
  listActivity: async (...args: unknown[]) => activitySpy(...args),
}));

// The page's request context (`include: ["context"]`): its parts are pinned
// by its own PGlite suite (`needs-you-context.pglite.test.ts`); here, the
// router's wiring: never read unless asked, read ONCE for the whole page.
const contextSpy = vi.fn();
vi.mock("../services/signals/needs-you-context.js", () => ({
  readNeedsYouContext: async (...args: unknown[]) => contextSpy(...args),
}));

vi.mock("../services/outputs/landed-outputs.js", () => ({
  LANDED_OUTPUTS_MAX_LIMIT: 100,
  listLandedOutputs: async (...args: unknown[]) => landedSpy(...args),
}));

// Partial mock: keep every real export and replace ONLY the connection.
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    orderBy: () => chain,
    limit: () => Promise.resolve([]),
  };
  return { ...actual, db: chain };
});

const { signalsRouter } = await import("./signals.js");

const ctx = { userId: "user-1", authenticated: true } as never;
const caller = () => signalsRouter.createCaller(ctx);

const S = "11111111-1111-4111-8111-111111111111";
const P = "22222222-2222-4222-8222-222222222222";
const A = "33333333-3333-4333-8333-333333333333";
const T = "66666666-6666-4666-8666-666666666666";

beforeEach(() => {
  vi.clearAllMocks();
  groupsSpy.mockResolvedValue({
    groups: [],
    distinct: 0,
    scanTruncated: false,
  });
  notifListSpy.mockResolvedValue({ notifications: [] });
  issuersSpy.mockResolvedValue({ rows: [], truncated: false });
  appRequestsSpy.mockResolvedValue({ rows: [], truncated: false });
  keyRequestsSpy.mockResolvedValue({ rows: [], truncated: false });
  brokenConnectionsSpy.mockResolvedValue({ rows: [], truncated: false });
  eventsReadSpy.mockResolvedValue([]);
  activitySpy.mockResolvedValue({ items: [], nextCursor: null });
  landedSpy.mockResolvedValue({
    items: [],
    pending: { count: 0, samples: [] },
    nextCursor: null,
    truncated: false,
  });
});

describe("signals.list — needs-you lens forwards the scope to every half", () => {
  it("forwards session / project / track / automation to proposals.groups, split per session", async () => {
    await caller().list({
      lens: "needs-you",
      sessionId: S,
      projectId: P,
      trackId: T,
      automationId: A,
    });
    expect(groupsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: S,
        projectId: P,
        trackId: T,
        automationId: A,
        status: "pending",
        splitBySession: true,
      })
    );
  });

  it("KEEPS the notification half under a container scope — narrowed IN SQL by the door, before its limit", async () => {
    await caller().list({ lens: "needs-you", sessionId: S });
    // The container read, plus the pod's health read for the banner.
    expect(notifListSpy).toHaveBeenCalledTimes(2);
    expect(notifListSpy).toHaveBeenCalledWith(
      expect.objectContaining({ container: { sessionId: S } })
    );
    expect(notifListSpy).toHaveBeenCalledWith(
      expect.not.objectContaining({ container: expect.anything() })
    );
    expect(notifListSpy).toHaveBeenCalledWith(
      expect.objectContaining({ category: "system" })
    );
  });

  it("at the floor ONE notification read serves the rows and the banner, unnarrowed", async () => {
    await caller().list({ lens: "needs-you" });
    expect(notifListSpy).toHaveBeenCalledTimes(1);
    expect(notifListSpy).toHaveBeenCalledWith(
      expect.not.objectContaining({ container: expect.anything() })
    );
  });

  it("forwards session + track to the owed read and to the review read", async () => {
    await caller().list({ lens: "needs-you", sessionId: S, trackId: T });
    expect(owedSpy).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: S, trackId: T, needsYouLens: true })
    );
    expect(owedCountSpy).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: S, trackId: T })
    );
    expect(reviewSpy).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: S, trackId: T })
    );
  });

  it("reads sessions awaiting review at POD scope too", async () => {
    await caller().list({ lens: "needs-you" });
    expect(reviewSpy).toHaveBeenCalledTimes(1);
    const [arg] = reviewSpy.mock.calls[0] as [Record<string, unknown>];
    expect(arg.projectId).toBeUndefined();
    expect(arg.workspaceId).toBeUndefined();
  });

  it("under an AUTOMATION scope only the proposal half runs — nothing is returned unnarrowed", async () => {
    await caller().list({ lens: "needs-you", automationId: A });
    expect(groupsSpy).toHaveBeenCalledTimes(1);
    expect(notifListSpy).not.toHaveBeenCalled();
    expect(owedSpy).not.toHaveBeenCalled();
    expect(reviewSpy).not.toHaveBeenCalled();
  });

  it("THROWS when a half fails — a failed read is never an empty tray", async () => {
    notifListSpy.mockRejectedValue(new Error("notif down"));
    await expect(caller().list({ lens: "needs-you" })).rejects.toThrow(
      "notif down"
    );
  });
});

describe("signals.list — history lens (Happened)", () => {
  it("forwards session / project / track to the activity ledger", async () => {
    await caller().list({
      lens: "history",
      workspaceId: "ws-1",
      sessionId: S,
      projectId: P,
      trackId: T,
    });
    expect(activitySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceLens: "ws-1",
        sessionId: S,
        projectId: P,
        trackId: T,
      })
    );
  });

  it("forwards sessionId to events.read", async () => {
    await caller().list({ lens: "history", sessionId: S });
    expect(eventsReadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: S })
    );
  });

  it("SUPPRESSES the events half under trackId rather than returning it unnarrowed", async () => {
    await caller().list({ lens: "history", trackId: T });
    expect(eventsReadSpy).not.toHaveBeenCalled();
    expect(activitySpy).toHaveBeenCalledTimes(1);
  });

  it("reads a project's events through its filed records and sessions (events.read projectId)", async () => {
    await caller().list({ lens: "history", projectId: P });
    expect(eventsReadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: P })
    );
    expect(activitySpy).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: P })
    );
  });

  it("passes the cursor as the ledger's and the events' exclusive upper bound", async () => {
    const cursor = "2026-10-01T00:00:00.000Z";
    await caller().list({ lens: "history", cursor });
    expect(activitySpy).toHaveBeenCalledWith(
      expect.objectContaining({ until: cursor })
    );
    expect(eventsReadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ until: new Date(cursor) })
    );
  });

  it("follows no automation (the ledger cannot narrow by it)", async () => {
    const r = await caller().list({ lens: "history", automationId: A });
    expect(r.signals).toEqual([]);
    expect(activitySpy).not.toHaveBeenCalled();
    expect(eventsReadSpy).not.toHaveBeenCalled();
  });
});

describe("signals.list — produced lens", () => {
  it("forwards every lens to outputs.landed's service", async () => {
    await caller().list({
      lens: "produced",
      workspaceId: "ws-1",
      projectId: P,
      trackId: T,
      sessionId: S,
    });
    expect(landedSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceLens: "ws-1",
        projectId: P,
        trackId: T,
        sessionId: S,
      })
    );
  });
});

describe("signals.list — page lens reports failed halves per class", () => {
  it("a failed ledger marks ONLY Happened unreadable; the other classes stay readable", async () => {
    activitySpy.mockRejectedValue(new Error("ledger down"));
    const { page } = await caller().list({ lens: "page" });
    expect(page!.happened.unreadable).toEqual(["activity"]);
    expect(page!.happened.truncated).toBe(true);
    expect(page!.happened.hasMore).toBe(true);
    expect(page!.blocking.unreadable).toEqual([]);
    expect(page!.produced.unreadable).toEqual([]);
  });

  it("a failed notification read marks Blocking + Proposed and says the banner is NOT MEASURED", async () => {
    notifListSpy.mockRejectedValue(new Error("notif down"));
    const { page } = await caller().list({ lens: "page" });
    expect(page!.blocking.unreadable).toContain("notifications");
    expect(page!.proposed.unreadable).toContain("notifications");
    expect(page!.status).toBeNull();
    expect(page!.statusUnreadable).toBe(true);
    expect(page!.happened.unreadable).toEqual([]);
  });

  it("classes: [blocking] reads no liveness, outputs or activity, and says those classes were not asked", async () => {
    const { page } = await caller().list({
      lens: "page",
      classes: ["blocking"],
    });
    expect(activitySpy).not.toHaveBeenCalled();
    expect(eventsReadSpy).not.toHaveBeenCalled();
    expect(landedSpy).not.toHaveBeenCalled();
    expect(page!.happening.notAsked).toBe(true);
    expect(page!.produced.notAsked).toBe(true);
    expect(page!.happened.notAsked).toBe(true);
    // Blocking is read as ever: not marked, its needs-you number counted.
    expect(page!.blocking.notAsked).toBeUndefined();
    expect(owedSpy).toHaveBeenCalled();
  });

  it("classes without blocking or proposed skip the needs-you read; the banner is read alone", async () => {
    // Never a shared answer: "not called" must mean not read.
    const fresh = signalsRouter.createCaller({
      userId: "user-1",
      authenticated: true,
      freshAttention: true,
    } as never);
    notifListSpy.mockResolvedValue({
      notifications: [
        {
          id: "h1",
          type: "pod.resource_warning",
          category: "system",
          title: "Storage at 91% capacity",
          sourceType: "system",
          sourceId: null,
          createdAt: new Date(Date.UTC(2026, 9, 4, 10, 1)),
        },
      ],
    });
    const { page } = await fresh.list({
      lens: "page",
      classes: ["happening", "produced", "happened"],
    });
    expect(groupsSpy).not.toHaveBeenCalled();
    expect(owedSpy).not.toHaveBeenCalled();
    expect(reviewSpy).not.toHaveBeenCalled();
    expect(notifListSpy).toHaveBeenCalledTimes(1);
    expect(notifListSpy.mock.calls[0]![0]).toMatchObject({
      category: "system",
    });
    expect(page!.blocking.notAsked).toBe(true);
    expect(page!.proposed.notAsked).toBe(true);
    expect(page!.happening.notAsked).toBeUndefined();
    expect(page!.produced.notAsked).toBeUndefined();
    expect(page!.happened.notAsked).toBeUndefined();
    expect(page!.status).toMatchObject({ title: "Storage at 91% capacity" });
    expect(page!.statusUnreadable).toBe(false);

    notifListSpy.mockRejectedValue(new Error("notif down"));
    const failed = await fresh.list({ lens: "page", classes: ["produced"] });
    expect(failed.page!.status).toBeNull();
    expect(failed.page!.statusUnreadable).toBe(true);
  });

  it("without classes the page reads every class (the default is unchanged)", async () => {
    const { page } = await caller().list({ lens: "page" });
    expect(page!.blocking.notAsked).toBeUndefined();
    expect(page!.proposed.notAsked).toBeUndefined();
    expect(activitySpy).toHaveBeenCalled();
    expect(landedSpy).toHaveBeenCalled();
    expect(page!.happened.notAsked).toBeUndefined();
    expect(page!.produced.notAsked).toBeUndefined();
  });

  it("a failed outputs read marks Produced", async () => {
    landedSpy.mockRejectedValue(new Error("outputs down"));
    const { page } = await caller().list({ lens: "page" });
    expect(page!.produced.unreadable).toEqual(["outputs"]);
    expect(page!.produced.rows).toEqual([]);
  });

  it("a project the caller cannot see is unreadable, never an empty Produced", async () => {
    landedSpy.mockResolvedValue(null);
    const { page } = await caller().list({ lens: "page", projectId: P });
    expect(page!.produced.unreadable).toEqual(["outputs"]);
  });

  it("the status banner folds repeated health rows into ONE issue and keeps them out of Blocking", async () => {
    const at = (m: number) => new Date(Date.UTC(2026, 9, 4, 10, m));
    const health = (id: string, m: number, title: string) => ({
      id,
      type: "pod.resource_warning",
      category: "system",
      title,
      sourceType: "system",
      sourceId: null,
      createdAt: at(m),
    });
    // Storage is the health example: `system.intelligence_degraded` is an
    // operator notice since P4 (registry `informational`) — the "op" row below
    // must reach NEITHER the banner NOR Blocking.
    notifListSpy.mockResolvedValue({
      notifications: [
        health("h1", 1, "Storage at 91% capacity"),
        health("h2", 3, "Storage at 93% capacity"),
        health("h3", 2, "Storage at 92% capacity"),
        {
          id: "op",
          type: "system.intelligence_degraded",
          category: "system",
          title: "Operator check: AI service degraded",
          sourceType: "system",
          sourceId: null,
          createdAt: at(5),
        },
      ],
    });
    const { page } = await caller().list({ lens: "page" });
    expect(page!.status).toMatchObject({
      title: "Storage at 93% capacity",
      issues: [
        {
          type: "pod.resource_warning",
          repeatCount: 3,
          notificationIds: ["h1", "h2", "h3"],
        },
      ],
    });
    expect(page!.status!.issues).toHaveLength(1);
    expect(page!.blocking.total).toBe(0);
    expect(page!.blocking.rows).toEqual([]);

    // signals.status (homes S8): the SAME banner, without the page's halves.
    const banner = await caller().status({});
    expect(banner).toEqual({
      status: page!.status,
      statusUnreadable: false,
    });
    expect(banner.status!.issues).toHaveLength(1);
  });

  it("signals.status: a failed health read is UNREADABLE, never a calm no-issue", async () => {
    notifListSpy.mockRejectedValue(new Error("notif down"));
    expect(await caller().status({})).toEqual({
      status: null,
      statusUnreadable: true,
    });
  });

  it("honours per-class caps and reports totals + hasMore past them", async () => {
    notifListSpy.mockResolvedValue({
      notifications: Array.from({ length: 4 }, (_, i) => ({
        id: `n${i}`,
        type: "chat.mention",
        category: "inbox",
        title: `Mention ${i}`,
        sourceType: "entity",
        sourceId: `e${i}`,
        createdAt: new Date(Date.UTC(2026, 9, 4, 10, i)),
      })),
    });
    const { page } = await caller().list({
      lens: "page",
      caps: { blocking: 2 },
    });
    expect(page!.blocking.rows).toHaveLength(2);
    expect(page!.blocking.total).toBe(4);
    expect(page!.blocking.hasMore).toBe(true);
  });
});

describe("signals.count — the same reader, the same scope", () => {
  it("forwards the container scope to every half", async () => {
    await caller().count({ sessionId: S });
    expect(groupsSpy).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: S })
    );
    expect(notifListSpy).toHaveBeenCalledWith(
      expect.objectContaining({ container: { sessionId: S } })
    );
    expect(owedSpy).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: S })
    );
  });

  it("is unchanged for the pod-wide badge's proposal call", async () => {
    await caller().count();
    expect(notifListSpy).toHaveBeenCalledTimes(1);
    const [arg] = groupsSpy.mock.calls[0] as [Record<string, unknown>];
    expect(arg).toEqual(
      expect.objectContaining({ status: "pending", workspaceId: undefined })
    );
  });
});

describe("signals.countByProject — the rail's badges, one round-trip", () => {
  const P1 = "44444444-4444-4444-8444-444444444444";
  const P2 = "55555555-5555-4555-8555-555555555555";

  it("is `count` per project: each call carries its own projectId, none is pod-wide", async () => {
    const out = await caller().countByProject({ projectIds: [P1, P2, P1] });
    expect(out.map((r) => r.projectId)).toEqual([P1, P2]);
    const forwarded = groupsSpy.mock.calls.map(([a]) => a.projectId);
    expect(forwarded.sort()).toEqual([P1, P2].sort());
    expect(out.every((r) => r.status === "ok")).toBe(true);
  });

  it("DRAFTS DON'T COUNT, THEIR ASKS DO (founder 2026-10-22): proposals under a draft stay out; the owed half reads the needs-you lens", async () => {
    await caller().countByProject({ projectIds: [P1] });
    expect(groupsSpy).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: P1, excludeDraftSessions: true })
    );
    expect(owedSpy).toHaveBeenCalledWith(
      expect.objectContaining({ needsYouLens: true })
    );
    expect(owedSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ excludeDrafts: true })
    );
  });

  it("reports a project whose count failed as unavailable, never as zero", async () => {
    groupsSpy.mockImplementation(async (a: { projectId?: string }) => {
      if (a.projectId === P2) throw new Error("boom");
      return { groups: [], distinct: 0, scanTruncated: false };
    });
    const out = await caller().countByProject({ projectIds: [P1, P2] });
    expect(out.find((r) => r.projectId === P1)?.status).toBe("ok");
    expect(out.find((r) => r.projectId === P2)).toEqual({
      projectId: P2,
      status: "unavailable",
    });
  });
});

describe("signals.list — a data change is a DATA line (work + data)", () => {
  const at = new Date("2026-10-04T10:00:00.000Z");
  const row = (over: Record<string, unknown>) => ({
    id: "ev",
    timestamp: at,
    type: "entity.create.completed",
    subjectType: "entity",
    subjectId: "e1",
    source: "sync",
    data: { profileSlug: "contact" },
    ...over,
  });

  it("reads full rows and names the act, the record's kind and a non-default writer", async () => {
    eventsReadSpy.mockResolvedValue([
      row({ id: "a" }),
      row({
        id: "b",
        type: "entities.update.completed",
        source: "api",
        data: {},
      }),
    ]);
    const r = await caller().list({ lens: "history" });
    expect(eventsReadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ lean: false })
    );
    const byId = new Map(r.signals.map((s) => [s.id, s]));
    expect(byId.get("event:a")?.event).toEqual({
      action: "create",
      objectKind: "contact",
      origin: "sync",
    });
    // Plural subject normalised; the column default writer is no name.
    expect(byId.get("event:b")?.event).toEqual({
      action: "update",
      objectKind: "entity",
      origin: null,
    });
  });

  it("the governance phases of a change are no line at all (one change = one line), filtered before the limit", async () => {
    eventsReadSpy.mockResolvedValue([
      row({ id: "r", type: "entity.create.requested" }),
      row({ id: "v", type: "entity.create.validated" }),
      row({ id: "c" }),
    ]);
    const r = await caller().list({ lens: "history" });
    // Asked of the door in SQL (data lines only)…
    expect(eventsReadSpy).toHaveBeenCalledWith(
      expect.objectContaining({ dataLines: true })
    );
    // …and `happenedItemOfEvent` stays the authority over what came back.
    expect(r.signals.map((s) => s.id)).toEqual(["event:c"]);
  });
});

describe("signals.list — history lens, partial on request (time plan slice 10)", () => {
  const event = {
    id: "ev",
    timestamp: new Date("2026-12-13T10:00:00.000Z"),
    type: "entity.create.completed",
    subjectType: "entity",
    subjectId: "e1",
    source: "api",
    data: { profileSlug: "contact" },
  };

  it("one failed half: the other half's rows, the failed one named", async () => {
    activitySpy.mockRejectedValue(new Error("ledger down"));
    eventsReadSpy.mockResolvedValue([event]);
    const r = await caller().list({ lens: "history", partial: true });
    expect(r.signals.map((s) => s.id)).toEqual(["event:ev"]);
    expect(r.unreadable).toEqual(["activity"]);
  });

  it("without the flag, one failed half still fails the read", async () => {
    activitySpy.mockRejectedValue(new Error("ledger down"));
    eventsReadSpy.mockResolvedValue([event]);
    await expect(caller().list({ lens: "history" })).rejects.toThrow(
      "ledger down"
    );
  });

  it("every half failed: the read fails, never an empty page", async () => {
    activitySpy.mockRejectedValue(new Error("ledger down"));
    eventsReadSpy.mockRejectedValue(new Error("events down"));
    await expect(
      caller().list({ lens: "history", partial: true })
    ).rejects.toThrow("ledger down");
  });

  it("under a track only the ledger is read: its failure is the whole read", async () => {
    activitySpy.mockRejectedValue(new Error("ledger down"));
    await expect(
      caller().list({ lens: "history", trackId: T, partial: true })
    ).rejects.toThrow("ledger down");
  });

  it("nothing failed: no unreadable marker", async () => {
    eventsReadSpy.mockResolvedValue([event]);
    const r = await caller().list({ lens: "history", partial: true });
    expect(r).not.toHaveProperty("unreadable");
  });
});

describe("signals — the access-request halves (pending issuers, app requests)", () => {
  const issuer = {
    id: "iss-1",
    displayName: "auth.example.com",
    issuerUrl: "https://auth.example.com",
    createdAt: new Date("2026-10-12T08:00:00Z"),
  };
  const app = {
    id: "req-1",
    displayName: "Acme CRM",
    requestedOrigin: "https://crm.acme.test",
    createdAt: new Date("2026-10-12T09:00:00Z"),
    expiresAt: new Date("2026-10-12T09:30:00Z"),
  };

  it("are read at the FLOOR only — never under a space, project, track or session lens", async () => {
    await caller().list({ lens: "needs-you" });
    expect(issuersSpy).toHaveBeenCalledTimes(1);
    expect(appRequestsSpy).toHaveBeenCalledTimes(1);
    expect(keyRequestsSpy).toHaveBeenCalledTimes(1);
    for (const scope of [
      { workspaceId: "ws-1" },
      { workspaceId: null },
      { projectId: P },
      { trackId: T },
      { sessionId: S },
      { automationId: A },
    ]) {
      vi.clearAllMocks();
      await caller().list({ lens: "needs-you", ...scope });
      expect(issuersSpy, JSON.stringify(scope)).not.toHaveBeenCalled();
      expect(appRequestsSpy, JSON.stringify(scope)).not.toHaveBeenCalled();
      expect(keyRequestsSpy, JSON.stringify(scope)).not.toHaveBeenCalled();
    }
  });

  // Rules out: a key request waiting 24 h that the person can only reach by
  // its link (decision 68d37853, answer 25: pending requests in needs-you).
  it("the viewer's own key request is one row, a part of the one number", async () => {
    keyRequestsSpy.mockResolvedValue({
      rows: [
        {
          id: "kr-1",
          requestedName: "Dev loop poster",
          requesterName: "devbox",
          createdAt: new Date("2026-10-12T10:00:00Z"),
          expiresAt: new Date("2026-10-13T10:00:00Z"),
        },
      ],
      truncated: false,
    });
    const r = await caller().list({ lens: "needs-you" });
    expect(r.signals.map((s) => [s.kind, s.target, s.title])).toEqual([
      [
        "access-request",
        { kind: "key-request", id: "kr-1" },
        'Create API key "Dev loop poster"',
      ],
    ]);
    expect(keyRequestsSpy).toHaveBeenCalledWith(
      expect.objectContaining({ personUserId: expect.any(String) })
    );
    expect((await caller().count()).requests).toBe(1);
  });

  it("list and count carry them as one row each, and `requests` is a part of the one number", async () => {
    issuersSpy.mockResolvedValue({ rows: [issuer], truncated: false });
    appRequestsSpy.mockResolvedValue({ rows: [app], truncated: false });
    const r = await caller().list({ lens: "needs-you" });
    expect(r.signals.map((s) => [s.kind, s.target])).toEqual([
      ["access-request", { kind: "connection-request", id: "req-1" }],
      ["access-request", { kind: "issuer", id: "iss-1" }],
    ]);
    const c = await caller().count();
    expect(c.requests).toBe(2);
    expect(c.needsYou).toBe(
      c.decisions +
        c.notifications +
        c.blocked +
        c.review +
        c.captures +
        c.requests
    );
  });

  it("a FAILED half is unreadable (the tray throws), never an empty answer", async () => {
    issuersSpy.mockRejectedValue(new Error("issuers down"));
    await expect(caller().list({ lens: "needs-you" })).rejects.toThrow(
      "issuers down"
    );
    const r = await caller().list({ lens: "page" });
    expect(r.page?.blocking.unreadable).toEqual(["issuers"]);
  });

  it("a capped scan makes the number a floor", async () => {
    appRequestsSpy.mockResolvedValue({ rows: [app], truncated: true });
    expect((await caller().count()).truncated).toBe(true);
  });

  // UI plan 2026-10-31 (ba328893 DP6): a broken connection was an ask the pod
  // never counted: the phone drew its own Reconnect card beside the one
  // number. It is the pod's own health (`secrets.connection_state`), so it is
  // one row of the population, read for its person at the floor.
  describe("a broken tool connection", () => {
    const gmail = {
      capabilityId: "cap-gmail",
      name: "Gmail",
      brokenAt: new Date("2026-10-12T07:00:00Z"),
    };

    it("is ONE row with its door, its age and its verb, and a part of the one number", async () => {
      brokenConnectionsSpy.mockResolvedValue({
        rows: [gmail],
        truncated: false,
      });
      const r = await caller().list({ lens: "needs-you" });
      expect(
        r.signals.map((s) => [s.kind, s.target, s.title, s.package, s.waitKind])
      ).toEqual([
        [
          "access-request",
          { kind: "capability", id: "cap-gmail" },
          'Reconnect Tool "Gmail"',
          "access",
          "access",
        ],
      ]);
      expect(r.signals[0]!.occurredAt).toEqual(gmail.brokenAt);
      expect(brokenConnectionsSpy).toHaveBeenCalledWith(
        expect.objectContaining({ userId: expect.any(String) })
      );
      const c = await caller().count();
      expect(c.requests).toBe(1);
      expect(c.needsYou).toBe(1);
      // The outside readers' door (Hub GET /needs-you, MCP synap_needs_you)
      // reads the same population: the row is in the headline.
      const classified = await caller().needsYou();
      expect(classified.rows.needs_you.map((s) => s.target)).toEqual([
        { kind: "capability", id: "cap-gmail" },
      ]);
      expect(classified.count.needsYou).toBe(1);
    });

    it("is read at the FLOOR only — never under a lens", async () => {
      await caller().list({ lens: "needs-you" });
      expect(brokenConnectionsSpy).toHaveBeenCalledTimes(1);
      for (const scope of [
        { workspaceId: "ws-1" },
        { projectId: P },
        { trackId: T },
        { sessionId: S },
      ]) {
        vi.clearAllMocks();
        await caller().list({ lens: "needs-you", ...scope });
        expect(
          brokenConnectionsSpy,
          JSON.stringify(scope)
        ).not.toHaveBeenCalled();
      }
    });

    it("a FAILED read is unreadable, never an empty answer; a capped scan is a floor", async () => {
      brokenConnectionsSpy.mockRejectedValue(new Error("secrets down"));
      await expect(caller().list({ lens: "needs-you" })).rejects.toThrow(
        "secrets down"
      );
      const r = await caller().list({ lens: "page" });
      expect(r.page?.blocking.unreadable).toEqual(["broken-connections"]);
      brokenConnectionsSpy.mockResolvedValue({
        rows: [gmail],
        truncated: true,
      });
      expect((await caller().count()).truncated).toBe(true);
    });
  });

  it("`kinds` keeps just those rows, cut from the one order", async () => {
    issuersSpy.mockResolvedValue({ rows: [issuer], truncated: false });
    groupsSpy.mockResolvedValue({
      groups: [
        {
          fingerprint: "fp",
          proposalType: "create",
          targetType: "entity",
          targetLabel: "Acme",
          class: "objectWork",
          lifetimeHours: null,
          reviewLater: false,
          count: 1,
          sampleProposalIds: ["p-1"],
          sources: [],
          latestAt: new Date("2026-10-12T10:00:00Z"),
          workspaceIds: [],
          sessionId: null,
          agent: null,
          reasonCounts: {},
          attentionFloorCount: 0,
        },
      ],
      distinct: 1,
      scanTruncated: false,
    });
    const all = await caller().list({ lens: "needs-you" });
    expect(all.signals.map((s) => s.kind)).toEqual([
      "proposal-cluster",
      "access-request",
    ]);
    const only = await caller().list({
      lens: "needs-you",
      kinds: ["access-request"],
    });
    expect(only.signals.map((s) => s.id)).toEqual(["access:issuer:iss-1"]);
  });
});

describe("signals.needsYou — include context", () => {
  const broken = [
    {
      capabilityId: "cap-a",
      name: "Gmail",
      brokenAt: new Date("2026-10-12T07:00:00Z"),
    },
    {
      capabilityId: "cap-b",
      name: "Slack",
      brokenAt: new Date("2026-10-12T08:00:00Z"),
    },
  ];

  it("not asked: no context read and no `context` key, the answer as before", async () => {
    brokenConnectionsSpy.mockResolvedValue({ rows: broken, truncated: false });
    const r = await caller().needsYou();
    expect(contextSpy).not.toHaveBeenCalled();
    expect("context" in r).toBe(false);
  });

  it("asked: ONE read for every row of every fold, with the reader and its item count", async () => {
    brokenConnectionsSpy.mockResolvedValue({ rows: broken, truncated: false });
    const read = { timelineItems: 6, sessions: {}, rows: {} };
    contextSpy.mockResolvedValue(read);
    const r = await caller().needsYou({
      include: ["context"],
      timelineItems: 6,
    });
    expect(contextSpy).toHaveBeenCalledTimes(1);
    const [rows, reader] = contextSpy.mock.calls[0]! as [
      Array<{ id: string }>,
      { userId: string; timelineItems?: number },
    ];
    const all = Object.values(r.rows)
      .flat()
      .map((s) => s.id);
    expect(all).toHaveLength(2);
    expect(rows.map((s) => s.id).sort()).toEqual([...all].sort());
    expect(reader).toMatchObject({ userId: "user-1", timelineItems: 6 });
    expect(r.context).toEqual(read);
  });
});

describe("signals.needsYou — opt-in fold paging and lean rows", () => {
  // Seven broken tools: seven distinct headline rows, newest first by age.
  const broken = Array.from({ length: 7 }, (_, i) => ({
    capabilityId: `cap-${i}`,
    name: `Tool ${i}`,
    brokenAt: new Date(Date.UTC(2026, 9, 12, 7, i)),
  }));
  const seed = () =>
    brokenConnectionsSpy.mockResolvedValue({ rows: broken, truncated: false });

  it("a call that sends none of fold / offset / detail is answered as it always was", async () => {
    seed();
    const r = await caller().needsYou();
    expect(Object.keys(r)).toEqual(["lens", "count", "rows", "truncated"]);
    expect(Object.keys(r.rows)).toEqual([
      "needs_you",
      "working",
      "stopped",
      "review_later",
      "from_system",
      "changes_to_review",
    ]);
    expect(r.rows.needs_you).toHaveLength(7);
    expect("paging" in r).toBe(false);
    // `detail: "full"` is the same answer, byte for byte.
    expect(JSON.stringify(await caller().needsYou({ detail: "full" }))).toBe(
      JSON.stringify(r)
    );
    expect(r.rows.needs_you.every((s) => s.access !== undefined)).toBe(true);
  });

  it("pages ONE fold through a queue larger than a page: right total / nextOffset, no row lost or repeated", async () => {
    seed();
    const whole = (await caller().needsYou()).rows.needs_you.map((s) => s.id);
    const seen: string[] = [];
    let offset = 0;
    const pages: Array<{ total: number; offset: number; next?: number }> = [];
    for (let guard = 0; guard < 10; guard++) {
      const r = await caller().needsYou({
        fold: "needs_you",
        limit: 3,
        ...(offset ? { offset } : {}),
      });
      expect(r.paging).toMatchObject({ fold: "needs_you", offset });
      pages.push({
        total: r.paging!.total,
        offset: r.paging!.offset,
        next: r.paging!.nextOffset,
      });
      expect(r.truncated).toBe(r.paging!.nextOffset !== undefined);
      // The other folds are [], their numbers are in `count.folds`.
      expect(r.rows.working).toEqual([]);
      seen.push(...r.rows.needs_you.map((s) => s.id));
      if (r.paging!.nextOffset === undefined) break;
      offset = r.paging!.nextOffset;
    }
    expect(pages).toEqual([
      { total: 7, offset: 0, next: 3 },
      { total: 7, offset: 3, next: 6 },
      { total: 7, offset: 6, next: undefined },
    ]);
    expect(seen).toEqual(whole);
  });

  it("lean keeps what a triager reads and drops the rest", async () => {
    seed();
    const lean = await caller().needsYou({ fold: "needs_you", detail: "lean" });
    const full = await caller().needsYou({ fold: "needs_you" });
    const row = lean.rows.needs_you[0]!;
    expect(row.id).toBe(full.rows.needs_you[0]!.id);
    expect(row.title).toBe(full.rows.needs_you[0]!.title);
    expect("access" in row).toBe(false);
    expect(JSON.stringify(lean).length).toBeLessThan(
      JSON.stringify(full).length
    );
    // Lean without a fold: every fold, lean.
    const all = await caller().needsYou({ detail: "lean" });
    expect("access" in all.rows.needs_you[0]!).toBe(false);
    expect("paging" in all).toBe(false);
  });

  it("an offset without a fold is refused, saying so; an unknown fold is refused with the valid ones", async () => {
    seed();
    await expect(caller().needsYou({ offset: 3 })).rejects.toThrow(
      /pass `fold` too/
    );
    await expect(
      caller().needsYou({ fold: "nonsense" as never })
    ).rejects.toThrow(/needs_you/);
    await expect(
      caller().needsYou({ fold: "nonsense" as never })
    ).rejects.toThrow(/changes_to_review/);
  });
});
