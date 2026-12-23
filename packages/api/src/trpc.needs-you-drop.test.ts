/**
 * A person's own tRPC write drops their kept needs-you answers
 * (`needsYouDropMiddleware` on `protectedProcedure`, `attention-share.ts`), so
 * their next count reads the change; an agent's write, a read, and another
 * person's write do not.
 *
 * Through the REAL `protectedProcedure` chain. The share is the module's one
 * share, swapped for one that keeps (under the test runner it keeps nothing).
 * No live Postgres: the middlewares' reads are mocked as in
 * `trpc.sensitive-actions.test.ts`.
 *
 * Negative control: remove `.use(needsYouDropMiddleware)` from
 * `protectedProcedure` and the person row goes red (the kept answer stays).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@synap/database", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    db: { select: () => ({ from: () => ({ where: async () => [] }) }) },
  };
});
vi.mock("./utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("./utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn(async () => false),
}));
vi.mock("./services/signals/attention-share.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("./services/signals/attention-share.js")
    >();
  return {
    ...actual,
    attentionShare: actual.createAttentionShare({ keepMs: 60_000 }),
  };
});

import { protectedProcedure, router } from "./trpc.js";
import type { Context } from "./types/context.js";
import {
  attentionReadKey,
  attentionShare,
} from "./services/signals/attention-share.js";

const PERSON = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";

const app = router({
  write: protectedProcedure.mutation(() => "written"),
  read: protectedProcedure.query(() => "read"),
});

const as = (userId: string, agentUserId?: string): Context => ({
  db: null,
  authenticated: true,
  userId,
  ...(agentUserId ? { agentUserId } : {}),
});

const keyOf = (userId: string) =>
  attentionReadKey({
    ctx: { userId },
    request: {},
    scope: {},
    clusterLimit: 100,
    withheld: [],
  });

const compute = vi.fn(async () => ({ needsYou: 1 }));

/** Reads `userId`'s count through the share: true when it computed. */
async function computed(userId: string): Promise<boolean> {
  const before = compute.mock.calls.length;
  await attentionShare.read(keyOf(userId), compute, () => true);
  return compute.mock.calls.length > before;
}

beforeEach(async () => {
  attentionShare.dropUser(PERSON);
  attentionShare.dropUser(OTHER);
  compute.mockClear();
  // Each row starts with the person's answer kept.
  expect(await computed(PERSON)).toBe(true);
  expect(await computed(PERSON)).toBe(false);
});

describe("needsYouDropMiddleware", () => {
  it("the person's own write drops their kept answer", async () => {
    await app.createCaller(as(PERSON)).write();
    expect(await computed(PERSON)).toBe(true);
  });

  it("an agent's write on the person's behalf keeps it (bounded by the keep time)", async () => {
    await app.createCaller(as(PERSON, AGENT)).write();
    expect(await computed(PERSON)).toBe(false);
  });

  it("a read keeps it", async () => {
    await app.createCaller(as(PERSON)).read();
    expect(await computed(PERSON)).toBe(false);
  });

  it("another person's write keeps it", async () => {
    await app.createCaller(as(OTHER)).write();
    expect(await computed(PERSON)).toBe(false);
  });
});
