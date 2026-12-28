/**
 * Split mode, the all role (one process, as before the split): every side-effect reactor the
 * source defines is registered in this process, and an entity moved here
 * sends its hold-resume and reactions jobs (finding 89d03b7b). Before the
 * fix these two reactors were registered by the pg-boss workers starter
 * only, so an entity moved through a split API woke no hold and fired no
 * reaction, and its delivery was still recorded complete. Mocks and what
 * runs for real: ./role-boot.ts.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  const send = vi.fn(async (..._args: unknown[]) => "job-id");
  const target: Record<PropertyKey, unknown> = { send };
  // Any other pg-boss method is a no-op spy; `then` stays undefined so the
  // fake is never mistaken for a promise.
  const boss = new Proxy(target, {
    get(t, p) {
      if (p === "then") return undefined;
      if (!(p in t)) t[p] = vi.fn(async () => null);
      return t[p];
    },
  });
  (globalThis as Record<string, unknown>).__synap_pg_boss__ = boss;
  return { send };
});

vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  startBoss: vi.fn(async () => undefined),
  createAllQueues: vi.fn(async () => undefined),
  registerAllWorkers: vi.fn(async () => undefined),
  registerCronSchedules: vi.fn(async () => undefined),
  startLocalSyncDriver: vi.fn(),
}));
// Partial mocks: the starters import other members of these modules (the
// IoC slots read `resolvePodUpdateSettings`), which stay real.
vi.mock("../../startup-hooks.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  startupHooksSettled: new Promise<void>(() => undefined),
}));
vi.mock("../../pod-updates/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readLastUpdate: vi.fn(async () => ({ read: "absent" })),
}));
vi.mock("../../status/heal-events.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  startHealNoticeWatch: vi.fn(),
}));

import { HOLD_RESUME_QUEUE } from "@synap/jobs/workers/hold-resume.js";
import { REACTIONS_QUEUE } from "@synap/jobs/workers/reactions.js";
import { WAITS_QUEUE } from "@synap/jobs/workers/waits-wake.js";
import {
  JOBS_REACTORS,
  bootListening,
  moveEntityInThisProcess,
  reactorIdsInSource,
  registeredReactorIds,
  type BootResult,
} from "./role-boot.js";

let boot: BootResult;
beforeAll(async () => {
  boot = await bootListening("all");
}, 120_000);

describe("SYNAP_PROCESS_ROLE=all", () => {
  it("boots its listening starters without a failure", () => {
    expect(boot.started).toContain("side-effect-reactors");
    expect(boot.errors).toEqual([]);
  });

  it("registers every reactor the source defines, each once", async () => {
    const ids = await registeredReactorIds();
    const inSource = reactorIdsInSource();
    // Non-vacuity, low on purpose: each reactor that becomes a built-in rule
    // takes one away.
    expect(inSource.length).toBeGreaterThanOrEqual(10);
    expect(inSource).toEqual(expect.arrayContaining([...JOBS_REACTORS]));
    expect(
      inSource.filter((id) => !ids.includes(id)),
      "reactors defined in packages/*/src but not registered in this role"
    ).toEqual([]);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it("an entity moved in this process sends its hold-resume, reactions and waits jobs", async () => {
    fake.send.mockClear();
    const result = await moveEntityInThisProcess();
    expect(result.delivered).toEqual(
      expect.arrayContaining(JOBS_REACTORS.map((id) => `transition:${id}`))
    );
    expect(result.complete).toBe(true);
    const queues = fake.send.mock.calls.map((c) => c[0]);
    expect(queues).toContain(HOLD_RESUME_QUEUE);
    expect(queues).toContain(REACTIONS_QUEUE);
    // Its fact keys, for the Waits that wait on it (Waits plan W2).
    expect(queues).toContain(WAITS_QUEUE);
  });

  it("keeps the one-process order: the jobs reactors register last, as before the split", async () => {
    const ids = await registeredReactorIds();
    expect(ids.slice(-JOBS_REACTORS.length)).toEqual([...JOBS_REACTORS]);
  });
});
