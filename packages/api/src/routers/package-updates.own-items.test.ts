/**
 * The update doors answer everybody: a pod admin for the pod, anybody else as
 * the owner of their own items (`own`), which is what narrows every read and
 * write behind them. The real procedures run; the services are stubbed and
 * tell whom they were asked for.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../context.js";

const USER = "0aaaaaaa-0000-4000-8000-000000000001";
const h = vi.hoisted(() => ({ podAdmin: false, asked: [] as unknown[] }));
const saw = (viewer: unknown, answer: unknown) => {
  h.asked.push(viewer);
  return answer;
};

vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async () => h.podAdmin,
}));
vi.mock("../services/package-updates/plan.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listPackageUpdates: async (v: unknown) => saw(v, {}),
  getPackageUpdatePlan: async (_slug: string, v: unknown) => saw(v, {}),
}));
vi.mock("../services/package-updates/apply.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  applyPackageUpdate: async (_c: unknown, _i: unknown, v: unknown) =>
    saw(v, { status: "applied", receipt: null }),
  undoPackageUpdate: async (_c: unknown, _i: unknown, v: unknown) =>
    saw(v, { status: "applied", receipt: null }),
}));
vi.mock("../services/package-updates/receipts.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listPackageUpdateReceipts: async () => [
    { appliedBy: { id: "somebody" }, changes: [] },
  ],
}));
vi.mock(
  "../services/package-updates/space-update-notices.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    syncSpaceUpdateNotices: async () => undefined,
  })
);
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: async () => false,
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

const { packageUpdatesRouter } = await import("./package-updates.js");
const caller = () =>
  packageUpdatesRouter.createCaller({
    authenticated: true,
    userId: USER,
    workspaceId: null,
  } as unknown as Context);
const DOORS: Array<[string, () => Promise<unknown>]> = [
  ["list", () => caller().list()],
  ["get", () => caller().get({ slug: "x" })],
  [
    "applyUpdate",
    () =>
      caller().applyUpdate({ slug: "x", expectedVersion: "h", choices: {} }),
  ],
  [
    "undo",
    () => caller().undo({ receiptId: "11111111-1111-4111-8111-111111111111" }),
  ],
];

beforeEach(() => {
  h.podAdmin = false;
  h.asked = [];
});

describe("packageUpdates, for a person who is no pod admin", () => {
  it.each(DOORS)("%s answers for their own items alone", async (_n, call) => {
    await call();
    expect(h.asked).toEqual([{ userId: USER, own: true }]);
  });

  it.each(DOORS)("%s answers a pod admin for the pod", async (_n, call) => {
    h.podAdmin = true;
    await call();
    expect(h.asked).toEqual([{ userId: USER }]);
  });

  it("history holds nothing of what somebody else accepted", async () => {
    expect(await caller().history()).toEqual([]);
    h.podAdmin = true;
    expect(await caller().history()).toHaveLength(1);
  });

  it.each([
    [
      "answerPart",
      () => caller().answerPart({ id: "p", answer: "yes", shownItems: [] }),
    ],
    ["pauseUpdates", () => caller().pauseUpdates({ slug: "x", paused: true })],
    [
      "nameTemplate",
      () =>
        caller().nameTemplate({
          slug: "x",
          workspaceId: "11111111-1111-4111-8111-111111111111",
        }),
    ],
  ])("%s stays a pod admin's", async (_name, call) => {
    await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
