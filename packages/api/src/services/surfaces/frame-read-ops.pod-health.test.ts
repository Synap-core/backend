/**
 * The pod's health by section (`pod.health`, frame contract 28), driven
 * through the frame read table (`runFrameReadOp`) into the ONE section read
 * (`readHealthSection` → `diagnoseHealthSection`) and the registry's rule
 * (`sectionMark`, `sectionTrend`), with only the pod-admin check, the
 * registry's metric list and the stored readings stood in (no database).
 *
 * Rows, each ruling out a wrong outcome:
 *  - an admin reads the index: each section's key and name, no metric read
 *    (rules out "the index reads every section");
 *  - an admin reads one section: its mark, reason, measured count, 14-day
 *    strip and metrics, through the allowlist (rules out "the frame gets the
 *    raw report" and "the cell judges the section a second way");
 *  - a section where nothing has a value is "worth a look" with measured 0
 *    (rules out "unmeasured reads as all good", R7);
 *  - a member gets FORBIDDEN, for the index and a section, and no metric is
 *    read (rules out "any member reads the pod's health");
 *  - a key the grant fences gets `withheld`, never "all good";
 *  - a section the registry does not list is BAD_REQUEST;
 *  - a read that fails is an error, never `{status: "ok", metrics: []}`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  admin: true,
  metrics: [] as unknown[],
  failRead: false,
}));

vi.mock("../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async () => h.admin),
}));
vi.mock("../health/metrics/registry.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../health/metrics/registry.js")>();
  return {
    ...actual,
    metricsOf: (section: string) =>
      (h.metrics as Array<{ section: string }>).filter(
        (m) => m.section === section
      ),
  };
});
vi.mock("../health/snapshots.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Nothing stored: every metric is read live (a fresh pod).
  readLatestReadings: vi.fn(async () => {
    if (h.failRead) throw new Error("connection refused");
    return new Map();
  }),
  readTrends: vi.fn(async () => new Map()),
}));

import { runWithGrant, type KeyGrant } from "@synap/database";
import { POD_HEALTH_TREND_DAYS } from "@synap-core/types/cell-bridge";
import { fakeMetric } from "../health/__tests__/fakes.js";
import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const CTX = { authenticated: true, userId: "owner-1" } as unknown as Context;

const read = (params: Record<string, string> = {}) =>
  runFrameReadOp(CTX, "pod.health", params, null);

async function codeOf(p: Promise<unknown>): Promise<string> {
  const err = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(TRPCError);
  return (err as TRPCError).code;
}

let stuck: ReturnType<typeof fakeMetric>;
let missed: ReturnType<typeof fakeMetric>;

beforeEach(() => {
  h.admin = true;
  h.failRead = false;
  stuck = fakeMetric({
    key: "work.stuck",
    label: "Stuck sessions",
    value: {
      value: 2,
      mark: "attention",
      reason: "Two sessions are stuck.",
      sample: [
        { kind: "session", id: "s-1", label: "Ship it", note: "6 days" },
        { kind: "automation", id: "a-1", label: "Nightly" },
      ],
    },
  });
  missed = fakeMetric({ key: "reactions.missed" });
  h.metrics = [stuck, missed];
});

describe("pod.health", () => {
  it("an admin reads the index: each section's key and name, and no metric is read", async () => {
    expect(await read()).toEqual({
      kind: "index",
      sections: [
        { key: "work", name: "Work" },
        { key: "reactions", name: "Reactions and automations" },
      ],
    });
    expect([stuck.reads, missed.reads]).toEqual([[], []]);
  });

  it("an admin reads one section: its mark, reason, measured count, 14-day strip and metrics", async () => {
    const answer = (await read({ section: "work" })) as Record<string, unknown>;
    expect(answer).toMatchObject({
      kind: "section",
      status: "ok",
      section: "work",
      name: "Work",
      mark: "attention",
      reason: "Two sessions are stuck.",
      source: "live",
      measured: 1,
    });
    expect(typeof answer.checkedAt).toBe("string");
    const trend = answer.trend as Array<{ mark: unknown }>;
    expect(trend).toHaveLength(POD_HEALTH_TREND_DAYS);
    // Nothing stored: no day has a reading, so no day has a mark.
    expect(trend.every((d) => d.mark === null)).toBe(true);
    const [metric] = answer.metrics as Array<Record<string, unknown>>;
    expect(metric).toMatchObject({
      key: "work.stuck",
      label: "Stuck sessions",
      value: 2,
      mark: "attention",
      error: null,
      sample: [
        { kind: "session", id: "s-1", label: "Ship it", note: "6 days" },
        { kind: "automation", id: "a-1", label: "Nightly", note: null },
      ],
    });
    // Only the section asked for is read.
    expect([stuck.reads.length, missed.reads.length]).toEqual([1, 0]);
  });

  it("a section where nothing has a value is worth a look with measured 0, never all good", async () => {
    h.metrics = [
      fakeMetric({
        key: "work.stuck",
        value: { value: null, mark: "neutral", reason: "No sessions yet." },
      }),
    ];
    expect(await read({ section: "work" })).toMatchObject({
      status: "ok",
      mark: "attention",
      reason: "Nothing is measured here yet.",
      measured: 0,
    });
  });

  it("a member gets FORBIDDEN, for the index and for a section, and no metric is read", async () => {
    h.admin = false;
    expect(await codeOf(read())).toBe("FORBIDDEN");
    expect(await codeOf(read({ section: "work" }))).toBe("FORBIDDEN");
    expect(stuck.reads).toEqual([]);
  });

  it("a key the grant fences gets the section withheld, with why, never all good", async () => {
    const fenced = {
      scopes: [
        {
          permissions: ["session.read"],
          workspaceIds: ["ws-1"],
          projectIds: null,
          entityIds: null,
        },
      ],
      clientId: null,
    } as unknown as KeyGrant;
    const answer = (await runWithGrant(fenced, () =>
      read({ section: "work" })
    )) as Record<string, unknown>;
    expect(answer).toMatchObject({
      kind: "section",
      status: "withheld",
      section: "work",
      name: "Work",
    });
    expect(answer.reason).toMatch(/withheld \(this is not "all good"\)/);
    expect("metrics" in answer).toBe(false);
    expect(stuck.reads).toEqual([]);
  });

  it("a section the registry does not list is BAD_REQUEST", async () => {
    expect(await codeOf(read({ section: "machine" }))).toBe("BAD_REQUEST");
    expect(await codeOf(read({ section: "" }))).toBe("BAD_REQUEST");
  });

  it("a read that fails is an error, never an ok section with no metrics", async () => {
    h.failRead = true;
    await expect(read({ section: "work" })).rejects.toThrow(
      /connection refused/
    );
  });
});
