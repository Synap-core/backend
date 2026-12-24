/**
 * `pod_health.read_section` (pod health W2, lane G; finding 4cf42221): the
 * capability verb a playbook run on the pod's own AI names to read a health
 * section, since it cannot name `synap_diagnose`. Driven through the REGISTERED
 * handler (`BUILTIN_VERBS`, its zod params) on PGlite (`health_snapshots` from
 * migration 0476's SQL), the registry's metrics replaced by fakes so both
 * doors read the same rows:
 *  - an agent acting for an owner, under a full-access grant, gets the section
 *    EQUAL to what `diagnoseRouter({type})` (the synap_diagnose door) returns;
 *  - a narrowed access limit (a `*` pinned to a space, or a narrower
 *    permission) gets `{status:'withheld', section, reason, allowed:[],
 *    permission:'health.read', request}`, and no metric is read; the reason
 *    names the permission, never "full access" or a settings page;
 *  - a narrow key that holds the named permission `health.read` reads it
 *    (Approvals v2 wave 1), the pod-admin floor still in force;
 *  - the withheld carries the access request the refusal filed;
 *  - a plain member is refused, with or without a narrowed key;
 *  - a failed snapshot read rejects: never an empty "ok";
 *  - a section outside the two, or an extra key, is refused by the params.
 * Not driven: `executeCapability` in front of it (the read-only auto-run is
 * pinned by `builtin-verbs-read.test.ts`), and the run-start check
 * (`run-tools-missing.test.ts`).
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  admins: new Set<string>(),
  /** The section metrics both doors read (the registry's, replaced). */
  metrics: [] as unknown[],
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
      resolve(
        here,
        "../../../../../database/migrations/0476_health_snapshots.sql"
      ),
      "utf8"
    )
  );
  h.client = client as unknown as typeof h.client;
  const pg = drizzle(client, { schema });
  return { ...actual, db: pg, getDb: async () => pg };
});

vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));

vi.mock("../../health/metrics/registry.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    metricsOf: (section: string) =>
      (h.metrics as Array<{ section: string }>).filter(
        (m) => m.section === section
      ),
  };
});

import { randomUUID } from "node:crypto";
import { db, grantOfScope, runWithGrant, type KeyGrant } from "@synap/database";
import { fakeMetric } from "../../health/__tests__/fakes.js";
import type { MetricReading } from "../../health/metrics/types.js";
import { writeSnapshots } from "../../health/snapshots.js";
import {
  BUILTIN_VERBS,
  BUILTIN_VERB_PARAM_SCHEMAS,
} from "../../capabilities/builtin-verbs.js";
import {
  HEALTH_FORBIDDEN_MESSAGE,
  readHealthSection,
} from "../health-section.js";
import { diagnoseRouter } from "../index.js";

const VERB = "pod_health.read_section";
const OWNER = randomUUID();
const MEMBER = randomUUID();
const AGENT = randomUUID();
const NOW = new Date("2026-12-04T12:00:00.000Z");
const MIN = 60_000;
const H = 60 * MIN;
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

const FULL: KeyGrant = grantOfScope({ permissions: ["*"] });
const PINNED: KeyGrant = grantOfScope({
  permissions: ["*"],
  workspaceIds: [randomUUID()],
});
const NARROW: KeyGrant = grantOfScope({ permissions: ["entity.read"] });

const stored = (over: Partial<MetricReading>): MetricReading => ({
  key: "work.a",
  section: "work",
  label: "A",
  unit: "count",
  windowDays: 7,
  at: ago(10 * MIN),
  value: 1,
  exact: true,
  mark: "ok",
  reason: "Fine.",
  ...over,
});

/** The verb as the capability door runs it: the registered handler. */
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

let a: ReturnType<typeof fakeMetric>;
let b: ReturnType<typeof fakeMetric>;
let r: ReturnType<typeof fakeMetric>;

beforeAll(() => {
  h.admins.add(OWNER);
});
afterAll(async () => {
  await h.client!.close();
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await h.client!.exec(`DELETE FROM health_snapshots`);
  a = fakeMetric({ key: "work.a" });
  b = fakeMetric({ key: "work.b" });
  r = fakeMetric({ key: "reactions.c" });
  h.metrics = [a, b, r];
  await writeSnapshots(
    [
      stored({ key: "work.a", at: ago(30 * H), value: 4 }),
      stored({ key: "work.a", value: 5 }),
      stored({
        key: "work.b",
        label: "B",
        at: ago(20 * MIN),
        value: 9,
        mark: "attention",
        reason: "Nine sessions have not moved in a week.",
      }),
      stored({
        key: "reactions.c",
        section: "reactions",
        label: "C",
        value: 0,
        mark: "degraded",
        reason: "No automation ran.",
      }),
    ],
    db
  );
});
afterEach(() => {
  vi.useRealTimers();
});

describe("pod_health.read_section", () => {
  it("an agent acting for an owner, full access, reads the work section EQUAL to what synap_diagnose returns", async () => {
    const viaVerb = (await runVerb(
      { section: "work" },
      { userId: OWNER, agentUserId: AGENT },
      FULL
    )) as { status: string; section: string; report: unknown };
    const viaDiagnose = await runWithGrant(FULL, () =>
      diagnoseRouter({ userId: OWNER, type: "work" })
    );
    expect(viaVerb.status).toBe("ok");
    expect(viaVerb.section).toBe("work");
    expect(viaVerb.report).toEqual(viaDiagnose);
    // Not vacuous: the report carries the marks, the KPIs and the trend.
    expect(viaVerb.report).toMatchObject({
      mode: "class",
      type: "work",
      summary: "Work: worth a look. Nine sessions have not moved in a week.",
      detail: {
        section: "work",
        status: "attention",
        source: "stored",
        metrics: [
          {
            key: "work.a",
            value: 5,
            trend: [
              { day: "2026-12-03", value: 4, mark: "ok" },
              { day: "2026-12-04", value: 5, mark: "ok" },
            ],
          },
          { key: "work.b", value: 9, mark: "attention" },
        ],
      },
    });
  });

  it("the reactions section too, and with no grant in force (an in-process run)", async () => {
    const viaVerb = (await runVerb(
      { section: "reactions" },
      { userId: OWNER },
      null
    )) as { status: string; report: unknown };
    expect(viaVerb.status).toBe("ok");
    expect(viaVerb.report).toEqual(
      await diagnoseRouter({ userId: OWNER, type: "reactions" })
    );
    expect(viaVerb.report).toMatchObject({
      summary: "Reactions and automations: act now. No automation ran.",
    });
  });

  it.each([
    ["a * pinned to a space", PINNED],
    ["a narrower permission", NARROW],
  ])(
    "an owner's key with %s gets withheld, with the reason and what it may read, and no metric is read",
    async (_label, grant) => {
      const out = await runVerb(
        { section: "work" },
        { userId: OWNER, agentUserId: AGENT },
        grant
      );
      expect(out).toEqual({
        status: "withheld",
        section: "work",
        reason: expect.stringMatching(
          /^Work reads pod-wide health numbers, which no grant bounds yet\. .*withheld \(this is not "all good"\)/
        ),
        allowed: [],
        // Approvals v2 wave 1: what to ask for, named (no key in this run,
        // so nothing was filed).
        permission: "health.read",
        request: null,
      });
      // Never a dead end: it names the permission, never "full access" or a
      // settings page.
      const reason = (out as { reason: string }).reason;
      expect(reason).toContain("'health.read'");
      expect(reason).not.toMatch(/full access|Your AI|Settings|Keys page/i);
      expect([a.reads, b.reads, r.reads]).toEqual([[], [], []]);
    }
  );

  it("a narrow key that holds the named permission health.read reads the section, EQUAL to synap_diagnose under it", async () => {
    const HEALTH = grantOfScope({
      permissions: ["entity.read", "health.read"],
    });
    const viaVerb = (await runVerb(
      { section: "work" },
      { userId: OWNER, agentUserId: AGENT },
      HEALTH
    )) as { status: string; report: unknown };
    expect(viaVerb.status).toBe("ok");
    expect(viaVerb.report).toEqual(
      await runWithGrant(HEALTH, () =>
        diagnoseRouter({ userId: OWNER, type: "work" })
      )
    );
    expect(viaVerb.report).toMatchObject({ type: "work" });
    // The floor holds: a member's key with health.read is still refused.
    await expect(
      runVerb({ section: "work" }, { userId: MEMBER }, HEALTH)
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("the withheld carries the request the refusal filed, and says where the person allows it", async () => {
    const out = await readHealthSection(OWNER, "reactions", {
      grant: NARROW,
      fileRequest: async (permission) => {
        expect(permission).toBe("health.read");
        return "req-health-1";
      },
    });
    expect(out).toMatchObject({
      status: "withheld",
      permission: "health.read",
      request: { kind: "access_request", id: "req-health-1", status: "open" },
    });
    expect((out as { reason: string }).reason).toContain(
      "Filed a request: req-health-1. The person allows it with one approval"
    );
    expect([a.reads, b.reads, r.reads]).toEqual([[], [], []]);
  });

  it("a plain member is refused, with full access or a narrowed key, and no metric is read", async () => {
    for (const grant of [FULL, PINNED, null]) {
      await expect(
        runVerb({ section: "work" }, { userId: MEMBER }, grant)
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: HEALTH_FORBIDDEN_MESSAGE,
      });
    }
    expect([a.reads, b.reads]).toEqual([[], []]);
  });

  it("a failed read is an error, never an empty answer", async () => {
    await h.client!.exec(`ALTER TABLE health_snapshots RENAME TO hs_away`);
    try {
      await expect(
        runVerb({ section: "work" }, { userId: OWNER }, FULL)
      ).rejects.toThrow();
    } finally {
      await h.client!.exec(`ALTER TABLE hs_away RENAME TO health_snapshots`);
    }
  });

  it("a metric whose live read fails says so (value null), never 0 or ok", async () => {
    const broken = fakeMetric({
      key: "work.broken",
      value: async () => {
        throw new Error("boom");
      },
    });
    h.metrics = [a, broken];
    const out = (await runVerb(
      { section: "work" },
      { userId: OWNER },
      FULL
    )) as {
      report: { detail: { metrics: Array<Record<string, unknown>> } };
    };
    expect(out.report.detail.metrics[1]).toMatchObject({
      key: "work.broken",
      value: null,
      mark: "attention",
    });
  });

  it("the params take exactly one of the two sections", async () => {
    // The advertised params: one key (the catalog coherence tripwire checks
    // it is advertised); the handler parses them strictly.
    expect(Object.keys(BUILTIN_VERB_PARAM_SCHEMAS[VERB]!.shape)).toEqual([
      "section",
    ]);
    for (const bad of [
      { section: "usage" },
      {},
      { section: "work", workspaceId: randomUUID() },
    ]) {
      await expect(runVerb(bad, { userId: OWNER }, FULL)).rejects.toThrow();
    }
    expect([a.reads, b.reads]).toEqual([[], []]);
  });
});
