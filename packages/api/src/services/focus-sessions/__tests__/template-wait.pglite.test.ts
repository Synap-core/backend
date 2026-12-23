/**
 * AN ASK ABOUT A PACKAGE UPDATE CLOSES WHEN THE SPACE IS CURRENT (finding
 * 4724d07b: "Builder space update applied" stayed open after the update),
 * on PGlite.
 *
 * Real: the slot door that binds the question's Wait, the Waits evaluator,
 * fan-out and sweep (`@synap/jobs` `workers/waits.ts`), the close
 * (`closeAskOnWait`), the ONE finisher of a template apply
 * (`finishTemplateApply`) with its wake, the ONE template-state writer and
 * template health (`isSpaceTemplateCurrent`), registered as apps/api does.
 *
 * Stubbed: the queue (recorded, drained by hand), the room line, the pending
 * data changes and the catalog's sync stamps (none).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  sent: [] as Array<{ queue: string; data: unknown }>,
  lines: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    pendingTemplateDataChanges: async () => [],
    getCatalogSyncStamps: async () => ({}),
    EventRepository: class {
      async append() {
        return {};
      }
    },
  };
});

vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({
    send: async (queue: string, data: unknown) => {
      h.sent.push({ queue, data });
      return "job";
    },
  }),
  dispatchLifecycleTransition: vi.fn(async () => true),
  emitSideEffects: vi.fn(async () => undefined),
  registerReactor: vi.fn(),
}));

vi.mock("../../playbooks/stage-child.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  roomLine: async (_session: unknown, content: string): Promise<string> => {
    h.lines.push(content);
    return "message";
  },
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { db, writeTemplateState } from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import {
  WAITS_QUEUE,
  handleWaits,
  registerAskCloser,
  registerTemplateCurrentReader,
  type WaitsJobData,
} from "@synap/jobs/workers/waits.js";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import { finishTemplateApply } from "../../template-apply-finisher.js";
import { isSpaceTemplateCurrent } from "../../template-health.js";
import { vetAskResolvesWhen } from "../ask-resolves-when.js";
import { closeAskOnWait } from "../close-ask.js";
import { updateExpectedOutputsLocked } from "../delegate-output.js";

// A bare slug reads the OFFICIAL catalog's rows only: pin its URL.
const CP = "https://cp.example.test";
process.env.CONTROL_PLANE_URL = CP;

const USER = "u1";
const KEY = "apply-update";
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const catalog = (slug: string, version: string) =>
  q(
    `insert into cp_catalog_cache (id, source, kind, slug, name, version) values ($1, $2, 'template', $3, $3, $4)`,
    [randomUUID(), CP, slug, version]
  );

/** A space of the person's at h-1 of its own template; the catalog is at h-2. */
async function spaceBehind(
  name: string,
  packs?: Array<{ slug: string; version: string | null }>
): Promise<string> {
  const id = randomUUID();
  const slug = `pkg-${id.slice(0, 8)}`;
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1, $2, $3, $4, $5::jsonb)`,
    [
      id,
      name,
      USER,
      slug,
      JSON.stringify({
        template: { slug, version: "h-1", state: "active", at: "t0", packs },
      }),
    ]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), id, USER]
  );
  await catalog(slug, "h-2");
  return id;
}

/** An act ask of the person's that closes once `workspaceId` is current. */
async function ask(workspaceId: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, status, channel_id, expected_outputs, updated_at)
     values ($1, $2, 'g', 'active', $3, $4::jsonb, now())`,
    [
      id,
      USER,
      randomUUID(),
      JSON.stringify([{ key: KEY, label: "Apply the update", kind: "fact" }]),
    ]
  );
  await updateExpectedOutputsLocked(
    id,
    (current) =>
      current.map((o) => ({
        ...o,
        owner: "human",
        blockedReason: "permission",
        ask: { mode: "act", steps: ["Apply it"] },
        resolvesWhen: { moves: `template:${workspaceId}` },
        owedSince: new Date().toISOString(),
      })) as ExpectedOutput[],
    { actor: { kind: "agent" as const, userId: USER, agentUserId: "a1" } }
  );
  return id;
}

const slotOf = async (sessionId: string) =>
  (
    await q<{ expected_outputs: ExpectedOutput[] }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [sessionId]
    )
  ).rows[0]!.expected_outputs[0]!;

const apply = (workspaceId: string, layerOneFailures: string[] = []) =>
  finishTemplateApply({
    workspaceId,
    userId: USER,
    built: false,
    pendingVersionStamp: "h-2",
    post: {},
    layerOneFailures,
  });

const waitsSends = () => h.sent.filter((s) => s.queue === WAITS_QUEUE);

/** Run every queued Waits job, as the worker would. */
async function drain(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const next = h.sent.findIndex((s) => s.queue === WAITS_QUEUE);
    if (next < 0) return;
    const [job] = h.sent.splice(next, 1);
    await handleWaits(job!.data as WaitsJobData);
  }
  throw new Error("drain: the Waits queue never emptied");
}

/** The one sweeper's tick, and the jobs it sends. */
async function sweep(): Promise<void> {
  await handleWaits({});
  await drain();
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await q(
    `insert into users (id, email, locale) values ($1, 'p@x.test', 'en')`,
    [USER]
  );
}, 120_000);

beforeEach(() => {
  h.sent = [];
  h.lines = [];
  registerAskCloser((executor, input) => closeAskOnWait(executor, input));
  registerTemplateCurrentReader(isSpaceTemplateCurrent);
});

describe("resolvesWhen template:<space>", () => {
  it("closes when THAT space becomes current, never for another space's update", async () => {
    const builder = await spaceBehind("Builder");
    const other = await spaceBehind("Other");
    const onBuilder = await ask(builder);
    const onOther = await ask(other);
    h.sent = [];

    expect(await apply(builder)).toMatchObject({ versionStamped: true });
    await drain();

    expect(await slotOf(onBuilder)).toMatchObject({
      retiredReason: "resolved",
      resolvedBy: { ref: `template:${builder}` },
    });
    expect(h.lines.join("\n")).toContain("“Builder” was up to date");
    // The other ask is judged too (the sweep reads every Wait), and stays.
    await sweep();
    expect((await slotOf(onOther)).retiredReason).toBeUndefined();

    await apply(other);
    await drain();
    expect((await slotOf(onOther)).retiredReason).toBe("resolved");
  });

  it("the sweep closes it when no wake was sent", async () => {
    const builder = await spaceBehind("Builder 2");
    const s = await ask(builder);
    await sweep();
    expect((await slotOf(s)).retiredReason).toBeUndefined();

    // The stamp lands by a path that wakes nothing (as the boot pass does).
    h.sent = [];
    await writeTemplateState(
      db,
      builder,
      { state: "active", version: "h-2" },
      { userId: USER }
    );
    expect(waitsSends()).toEqual([]);

    await sweep();
    expect((await slotOf(s)).retiredReason).toBe("resolved");
  });

  it("finishTemplateApply wakes the space's Waits once, and only when it converged", async () => {
    const id = await spaceBehind("Builder 3");
    expect(await apply(id, ["lifecycle:x: refused"])).toMatchObject({
      state: "partial",
    });
    expect(waitsSends()).toEqual([]);

    await apply(id);
    expect(waitsSends().map((s) => s.data)).toEqual([
      expect.objectContaining({ fanout: { refs: [`template:${id}`] } }),
    ]);
  });

  it("the door: already current is not asked; a space the person is not in is refused", async () => {
    const id = await spaceBehind("Builder 4");
    const vet = (workspaceId: string) =>
      vetAskResolvesWhen({
        ownerId: USER,
        slot: { label: "Apply the update" },
        resolvesWhen: { moves: `template:${workspaceId}` },
      });
    expect((await vet(id)).status).toBe("ok");
    await apply(id);
    expect(await vet(id)).toMatchObject({
      status: "already",
      line: expect.stringContaining("“Builder 4” was up to date"),
    });

    const theirs = await spaceBehind("Theirs");
    await q(`delete from workspace_members where workspace_id = $1`, [theirs]);
    expect(await vet(theirs)).toMatchObject({
      status: "refused",
      reason: expect.stringContaining("resolves_when_not_yours"),
    });
  });
});

describe("isSpaceTemplateCurrent: proven only", () => {
  it("a pack behind the catalog, or a template the catalog does not list, is not current", async () => {
    const pack = `pack-${randomUUID().slice(0, 8)}`;
    await catalog(pack, "h-p2");
    const behind = await spaceBehind("Packed", [
      { slug: pack, version: "h-p1" },
    ]);
    const done = await spaceBehind("Packed 2", [
      { slug: pack, version: "h-p2" },
      { slug: "never-a-template", version: "x" },
    ]);
    await apply(behind);
    await apply(done);
    expect(await isSpaceTemplateCurrent(behind)).toBe(false);
    expect(await isSpaceTemplateCurrent(done)).toBe(true);

    await q(`delete from cp_catalog_cache where slug = $1`, [
      `pkg-${done.slice(0, 8)}`,
    ]);
    expect(await isSpaceTemplateCurrent(done)).toBe(false);
    expect(await isSpaceTemplateCurrent(randomUUID())).toBe(false);
  });
});
