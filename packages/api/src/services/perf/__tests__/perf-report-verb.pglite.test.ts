/**
 * `perf.report` (0570), driven through the REGISTERED handler
 * (`BUILTIN_VERBS`, its zod params) on PGlite with the real migration, under
 * real request grants (`runWithGrant`):
 *  - the pod owner (no key: an automation or a session) and an agent acting
 *    for the owner under a full-access key read the report, the measured
 *    numbers included;
 *  - a plain member is REFUSED (FORBIDDEN), never served an empty report;
 *  - an agent key with no limit that holds `perf.read` reads it; without it
 *    the refusal names the permission (the standard AI list never matches);
 *  - a key limited to a space, project or object is refused even holding
 *    `perf.read`, and files no request (none would help);
 *  - a reversed window and an unknown argument are refused;
 *  - the statements' text, unreadable here (PGlite has no
 *    pg_stat_statements), is said in `queryTextUnavailable` while the
 *    numbers stand.
 * Not driven: `executeCapability` in front of it (the read-only auto-run is
 * pinned by `builtin-verbs-read.test.ts`).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | { close: () => Promise<void> },
  admins: new Set<string>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { dirname, resolve } = await import("node:path");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const here = dirname(fileURLToPath(import.meta.url));
  const client = new PGlite();
  await client.exec(
    readFileSync(
      resolve(here, "../../../../../database/migrations/0570_perf_report.sql"),
      "utf8"
    )
  );
  h.client = client;
  const pg = drizzle(client, { schema });
  return { ...actual, db: pg, getDb: async () => pg };
});

vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));

import { randomUUID } from "node:crypto";
import {
  db,
  grantOfScope,
  runWithGrant,
  takeStatementSnapshot,
  type KeyGrant,
  type PerfDb,
  type PerfReport,
} from "@synap/database";
import {
  agentKeyGrantPermissions,
  aiDefaultCapabilities,
  GRANT_PRESETS,
  isFullAccess,
} from "@synap-core/types/grants";
import {
  BUILTIN_VERBS,
  BUILTIN_VERB_PARAM_SCHEMAS,
} from "../../capabilities/builtin-verbs.js";
import {
  PERF_FORBIDDEN_MESSAGE,
  PERF_LIMITED_KEY_MESSAGE,
  holdsPerfRead,
  perfPermissionMissingMessage,
  perfReadRefusal,
} from "../perf-report.js";
import {
  accessRequestDecider,
  isAdminFloorPermission,
} from "../../access-requests/decider.js";
import { perfReportParams } from "../perf-report-params.js";

const VERB = "perf.report";
const OWNER = randomUUID();
const MEMBER = randomUUID();
const AGENT = randomUUID();
const now = Date.now();
const T1 = new Date(now - 20 * 60_000);
const T2 = new Date(now - 10 * 60_000);

const FULL: KeyGrant = grantOfScope({ permissions: ["*"] });
const PINNED: KeyGrant = grantOfScope({
  permissions: ["*"],
  workspaceIds: [randomUUID()],
});
/** The list a standard agent key carries. */
const STANDARD = agentKeyGrantPermissions(aiDefaultCapabilities()).permissions;
const UNGRANTED: KeyGrant = grantOfScope({ permissions: STANDARD });
const GRANTED: KeyGrant = grantOfScope({
  permissions: [...STANDARD, "perf.read"],
});
/** Keys that list the permission but are limited to part of the pod. */
const NARROWED_HOLDERS: Record<string, KeyGrant> = {
  space: grantOfScope({
    permissions: ["perf.read"],
    workspaceIds: [randomUUID()],
  }),
  project: grantOfScope({
    permissions: ["perf.read"],
    projectIds: [randomUUID()],
  }),
  object: grantOfScope({
    permissions: ["perf.read"],
    entityIds: [randomUUID()],
  }),
  "one limited scope beside an open one": {
    scopes: [
      { permissions: ["perf.read"] },
      { permissions: ["entity.read"], workspaceIds: [randomUUID()] },
    ],
    clientId: null,
  },
};

function runVerb(
  params: Record<string, unknown>,
  ctx: { userId: string; agentUserId?: string | null },
  grant: KeyGrant | null
): Promise<unknown> {
  const handler = BUILTIN_VERBS[VERB];
  if (!handler) throw new Error(`${VERB} is not registered`);
  const run = () =>
    handler(params, {
      userId: ctx.userId,
      workspaceId: null,
      agentUserId: ctx.agentUserId ?? null,
    });
  return grant ? runWithGrant(grant, run) : run();
}

beforeAll(async () => {
  h.admins.add(OWNER);
  const counters = (calls: number, ms: number) => async () => ({
    statsResetMs: 1,
    counters: { "77|10|16384|1": [calls, ms, 0] as [number, number, number] },
  });
  await takeStatementSnapshot(db as unknown as PerfDb, T1, counters(1, 10));
  await takeStatementSnapshot(db as unknown as PerfDb, T2, counters(5, 90));
});
afterAll(async () => {
  await h.client!.close();
});

describe("perf.report — who reads it", () => {
  it("the owner with no key, and an agent for the owner with a full-access key, read the measured report", async () => {
    for (const [ctx, grant] of [
      [{ userId: OWNER }, null],
      [{ userId: OWNER, agentUserId: AGENT }, FULL],
    ] as const) {
      const report = (await runVerb({}, ctx, grant)) as PerfReport;
      expect(report.statements.status).toBe("measured");
      expect(report.statements.totalExecMs).toBe(80);
      expect(report.statements.top[0]).toMatchObject({
        queryid: "77",
        calls: 4,
        execMs: 80,
        share: 1,
        query: null,
      });
      expect(report.statements.queryTextUnavailable).toMatch(
        /pg_stat_statements/
      );
    }
  });

  it("a plain member is refused, with or without a key, never served an empty report", async () => {
    for (const grant of [null, FULL, GRANTED, UNGRANTED]) {
      await expect(
        runVerb({}, { userId: MEMBER }, grant)
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: PERF_FORBIDDEN_MESSAGE,
      });
    }
  });

  it("an agent key with no limit that holds perf.read reads the report", async () => {
    const report = (await runVerb(
      {},
      { userId: OWNER, agentUserId: AGENT },
      GRANTED
    )) as PerfReport;
    expect(report.statements.status).toBe("measured");
    expect(report.statements.totalExecMs).toBe(80);
  });

  it("the same key without it is refused, told which permission to ask for", async () => {
    expect(perfPermissionMissingMessage()).toContain("'perf.read'");
    expect(perfPermissionMissingMessage()).not.toMatch(/limited to/);
    await expect(
      runVerb({}, { userId: OWNER, agentUserId: AGENT }, UNGRANTED)
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: perfPermissionMissingMessage(),
    });
  });

  it("a key limited to a space, project or object is refused, even holding perf.read", async () => {
    for (const [name, grant] of [
      ["pinned *", PINNED] as const,
      ...Object.entries(NARROWED_HOLDERS),
    ]) {
      await expect(
        runVerb({}, { userId: OWNER, agentUserId: AGENT }, grant),
        name
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: PERF_LIMITED_KEY_MESSAGE,
      });
    }
  });

  it("files the key's request only where allowing it would open the report", async () => {
    const fileRequest = vi.fn(async () => "req-1");
    const ask = (userId: string, grant: KeyGrant) =>
      perfReadRefusal(userId, { grant, fileRequest });
    expect(await ask(OWNER, GRANTED)).toBeNull();
    expect(await ask(MEMBER, UNGRANTED)).toEqual({
      message: PERF_FORBIDDEN_MESSAGE,
    });
    expect(await ask(OWNER, PINNED)).toEqual({
      message: PERF_LIMITED_KEY_MESSAGE,
    });
    expect(fileRequest).not.toHaveBeenCalled();
    expect(await ask(OWNER, UNGRANTED)).toMatchObject({
      permission: "perf.read",
      request: { id: "req-1" },
      message: expect.stringContaining("req-1"),
    });
    expect(fileRequest).toHaveBeenCalledWith("perf.read");
    // A filing that fails is still a refusal naming the permission.
    fileRequest.mockRejectedValueOnce(new Error("db down"));
    expect(await ask(OWNER, UNGRANTED)).toEqual({
      permission: "perf.read",
      message: perfPermissionMissingMessage(),
    });
  });

  it("no built-in role short of full access holds it, nor any wildcard that does not name perf", () => {
    const limited = GRANT_PRESETS.filter((r) => !isFullAccess(r.grant));
    expect(limited.length).toBeGreaterThanOrEqual(3);
    for (const permissions of [
      STANDARD,
      ...limited.map((r) => r.grant.permissions),
      ["*"],
      ["entity.*.read", "entity.*", "event.*", "capability.*.run"],
      ["perf.report", "perf.update", "performance.read"],
    ])
      expect(
        holdsPerfRead(grantOfScope({ permissions })),
        permissions.join(",").slice(0, 60)
      ).toBe(false);
    expect(holdsPerfRead(GRANTED)).toBe(true);
  });

  it("only a pod admin may allow it", () => {
    expect(isAdminFloorPermission("perf.read")).toBe(true);
    expect(
      accessRequestDecider({ permissions: ["perf.read"], personIsAdmin: false })
    ).toBe("admin");
  });
});

describe("perf.report — arguments", () => {
  it("refuses a reversed window and an unknown argument", async () => {
    await expect(
      runVerb(
        { since: T2.toISOString(), until: T1.toISOString() },
        { userId: OWNER },
        null
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(BUILTIN_VERB_PARAM_SCHEMAS[VERB]).toBe(perfReportParams);
    expect(perfReportParams.safeParse({ window: "1h" }).success).toBe(false);
  });

  it("an explicit window before the measurements reads nothing measured yet", async () => {
    const report = (await runVerb(
      {
        since: new Date(now - 3 * 3_600_000).toISOString(),
        until: new Date(now - 2 * 3_600_000).toISOString(),
      },
      { userId: OWNER },
      null
    )) as PerfReport;
    expect(report.statements.status).toBe("not_measured_yet");
    expect(report.statements.totalExecMs).toBeNull();
  });
});
