/**
 * Onboarding start reads (A5) through the REAL procedures on PGlite: when
 * onboarding is due (`startState.due`), the starts list (bundled, offline),
 * `recordStartStep` (deep merge, transitions, never replaces the completed
 * list) and the cloud pull with a mocked CP (ok / empty / not-linked / failed,
 * and a non-owner email gets no answers).
 *
 * The secure-access step reads the owner's ways in through the presence
 * service (mocked: Kratos is not here); its rule is the pure model's,
 * `packages/types/src/onboarding/start.test.ts`.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  admins: new Set<string>(),
  link: null as null | { podId: string; url: string | null },
  fetch: vi.fn(),
  waysIn: 0 as number | Error,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const schema = await import("@synap/database/schema");
  h.db = drizzle(client, { schema });
  return {
    ...actual,
    // `db` too: the connected-AI count reads through `apiKeys.list`'s own
    // helper, which uses the exported handle.
    db: h.db,
    getDb: async () => h.db,
    readControlPlaneLink: async () => h.link,
    podCpAuthHeaders: async () => ({
      via: "pod-jwt",
      headers: { Authorization: "Bearer test" },
      bearer: "test",
    }),
  };
});

vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));
vi.mock("../services/presence/proof.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // `presenceWaysIn` counts a passkey as one way: N ways = N device keys.
  presenceFactorCounts: async () => {
    if (h.waysIn instanceof Error) throw h.waysIn;
    return { passkeys: 0, deviceKeys: h.waysIn, totp: false, recoveryCodes: 0 };
  },
}));

const startOf = (order: number, views: string[]) => ({
  order,
  label: `Start ${order}`,
  promise: "A promise.",
  suggestFor: ["founder"],
  profile: "deal",
  views,
});
vi.mock("@synap-core/workspace-templates", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listWorkspaceTemplates: () => [
    {
      meta: {
        slug: "crm",
        icon: "briefcase",
        start: startOf(2, ["a", "b", "c"]),
      },
    },
    { meta: { slug: "content-os", icon: "pen", start: startOf(1, ["only"]) } },
    { meta: { slug: "broken", icon: "x", start: { order: 3 } } },
    { meta: { slug: "plain", icon: "x" } },
  ],
}));

import { onboardingRouter } from "./onboarding.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const ADMIN = "admin-1";
const MEMBER = "member-1";
const OWNER_EMAIL = "ada@ex.com";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const caller = (userId: string) =>
  onboardingRouter.createCaller({ authenticated: true, userId } as never);

async function seedJourney(
  userId: string,
  status: string,
  progress: Record<string, unknown>
) {
  await q(
    `insert into onboarding_journeys (id, user_id, lens_kind, lens_key, template_version, status, progress, evidence, offered_at, created_at, updated_at)
     values ($1, $2, 'pod', 'pod', '1', $3, $4::jsonb, '{"meaningfulEntityIds":[],"completedCriteria":[]}'::jsonb, now(), now(), now())`,
    [randomUUID(), userId, status, JSON.stringify(progress)]
  );
}

async function progressOf(userId: string) {
  const { rows } = await q<{ status: string; progress: any }>(
    `select status, progress from onboarding_journeys where user_id = $1`,
    [userId]
  );
  return rows[0];
}

const addTool = (over: { status?: string; methodOf?: string | null } = {}) =>
  q(
    `insert into tools (id, created_by, name, kind, status, method_of) values ($1, $2, 'Notion', 'api', $3, $4)`,
    [randomUUID(), ADMIN, over.status ?? "active", over.methodOf ?? null]
  );

const addProject = (userId: string, name = "Launch") =>
  q(`insert into projects (id, user_id, name) values ($1, $2, $3)`, [
    randomUUID(),
    userId,
    name,
  ]);

/** An AI connected for ADMIN: an agent user holding a key linked to them. */
async function addAgentKey(
  over: {
    holderKind?: "agent" | "machine" | "app";
    active?: boolean;
    revoked?: boolean;
    keyType?: string;
    instanceId?: string | null;
    expired?: boolean;
  } = {}
) {
  const holder = randomUUID();
  const kind = over.holderKind ?? "agent";
  await q(
    `insert into users (id, email, name, user_type, agent_type) values ($1, $2, 'Claude', 'agent', $3)`,
    [holder, `${holder}@agent.test`, kind === "machine" ? "machine" : kind]
  );
  if (kind === "app") {
    await q(
      `insert into apps (id, owner_user_id, public_id, name, agent_user_id) values (gen_random_uuid(), $1, $2, 'Invoicer', $3)`,
      [ADMIN, `app_${holder.slice(0, 8)}`, holder]
    );
  }
  const id = randomUUID();
  await q(
    `insert into api_keys (id, user_id, key_name, key_prefix, key_hash, key_type, scope, linked_user_id, is_active, revoked_at, expires_at, instance_id, usage_count, created_at)
     values ($1, $2, 'k', 'synap_hub_test_', $3, $4, '{hub-protocol.read}', $5, $6, $7, $8, $9, 0, now())`,
    [
      id,
      holder,
      `hash-${id}`,
      over.keyType ?? "hub_inbound",
      ADMIN,
      over.active ?? true,
      over.revoked ? new Date() : null,
      over.expired ? new Date(Date.now() - 86_400_000) : null,
      over.instanceId ?? null,
    ]
  );
}

/** Make ONE table's read fail for real (the table is gone), run, put it back. */
async function withBrokenTable(table: string, run: () => Promise<void>) {
  await h.client!.exec(`alter table ${table} rename to ${table}_gone`);
  try {
    await run();
  } finally {
    await h.client!.exec(`alter table ${table}_gone rename to ${table}`);
  }
}

const addSpace = (settings: object = {}, systemSlug: string | null = null) =>
  q(
    `insert into workspaces (id, archived_at, system_slug, settings) values ($1, null, $2, $3::jsonb)`,
    [randomUUID(), systemSlug, JSON.stringify(settings)]
  );

/** The plain General space a fresh pod is born with: what `ensureGeneralSpace` inserts (no systemSlug). */
const addGeneral = (name = "General") =>
  q(
    `insert into workspaces (id, archived_at, system_slug, settings, name, workspace_type) values ($1, null, null, $2::jsonb, $3, 'personal')`,
    [randomUUID(), JSON.stringify({ workspaceVisibility: "pod_visible" }), name]
  );

const cpAnswers = (over: Record<string, unknown> = {}) => ({
  v: 1,
  owner: { email: OWNER_EMAIL, adminEmail: null, name: "Ada" },
  answers: { start: "crm", workingOn: "a newsletter", identity: ["founder"] },
  experiments: { setupPath: "quick" },
  billing: { tier: "solo", paidAt: null },
  ...over,
});
const cpOk = (body: unknown) =>
  h.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => body });

describe("onboarding start reads (real procedures, PGlite)", () => {
  beforeAll(async () => {
    await h.client!.exec(pgliteAllTablesDdl());
    await h.client!.exec(
      `create unique index onboarding_journeys_user_lens_version_unique on onboarding_journeys (user_id, lens_key, template_version);`
    );
    vi.stubGlobal("fetch", h.fetch);
  });

  beforeEach(async () => {
    await h.client!.exec(
      `delete from onboarding_journeys; delete from tools; delete from projects; delete from api_keys; delete from users; delete from pod_members; delete from workspaces;`
    );
    await q(
      `insert into users (id, email) values ($1, $2), ($3, 'other@ex.com')`,
      [ADMIN, OWNER_EMAIL, MEMBER]
    );
    // A person reads pod-wide rows through their seat (`podReaderWhere`).
    await q(
      `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member'), (gen_random_uuid(), $2, 'member')`,
      [ADMIN, MEMBER]
    );
    h.admins = new Set([ADMIN]);
    h.link = { podId: "pod-1", url: "https://cp.example" };
    h.fetch.mockReset();
    h.waysIn = 0;
    cpOk(cpAnswers());
  });

  describe("startState.due (the four cases of the gate)", () => {
    it("an admin on an empty pod with no journey: due", async () => {
      await addSpace({}, "pod-admin"); // a system space is not a space
      expect((await caller(ADMIN).startState()).due).toBe(true);
    });

    it("a fresh pod holds only its plain General space (and the console): due; Général too", async () => {
      await addSpace({}, "pod-admin");
      await addGeneral();
      expect((await caller(ADMIN).startState()).due).toBe(true);
      await h.client!.exec(`delete from workspaces`);
      await addGeneral("Général");
      expect((await caller(ADMIN).startState()).due).toBe(true);
    });

    it("General does not hide a space the person made: not due once there is another", async () => {
      await addGeneral();
      await addSpace();
      expect((await caller(ADMIN).startState()).due).toBe(false);
      // A personal space merely NAMED like General but not pod-visible is the person's own.
      await h.client!.exec(`delete from workspaces`);
      await q(
        `insert into workspaces (id, archived_at, system_slug, settings, name, workspace_type) values ($1, null, null, '{}'::jsonb, 'General', 'personal')`,
        [randomUUID()]
      );
      expect((await caller(ADMIN).startState()).due).toBe(false);
    });

    it("an existing pod with spaces: not due, even with an `offered` row from an unrelated values write", async () => {
      await addSpace();
      expect((await caller(ADMIN).startState()).due).toBe(false);
      await seedJourney(ADMIN, "offered", {
        completedActionIds: [],
        values: { firstRun: { focus: "x" } },
      });
      expect((await caller(ADMIN).startState()).due).toBe(false);
    });

    it("a non-admin is never due and never triggers the CP pull", async () => {
      const s = await caller(MEMBER).startState();
      expect(s.due).toBe(false);
      expect(s.cloud).toBeNull();
      expect(h.fetch).not.toHaveBeenCalled();
    });

    it("whoever runs the pod keeps their setup while they view the console as a member", async () => {
      await addSpace({}, "pod-admin"); // an empty pod: due for whoever runs it
      const own = await caller(ADMIN).startState();
      expect(own.due).toBe(true);
      await q(
        `insert into user_preferences (user_id, ui_preferences) values ($1, '{"console":{"viewAs":"member"}}'::jsonb)`,
        [ADMIN]
      );
      const asMember = await caller(ADMIN).startState();
      await q(`delete from user_preferences where user_id = $1`, [ADMIN]);
      expect(asMember.due).toBe(true);
      expect(asMember.steps).toEqual(own.steps);
      expect(asMember.next).toEqual(own.next);
    });

    it.each([
      ["offered", true],
      ["active", true],
      ["paused", true],
      ["completed", false],
      ["dismissed", false],
    ])("an admin with a %s start journey: due=%s", async (status, due) => {
      await addSpace(); // spaces exist: the start journey alone decides
      await seedJourney(ADMIN, status, {
        completedActionIds: [],
        values: { start: { v: 1 } },
      });
      expect((await caller(ADMIN).startState()).due).toBe(due);
    });
  });

  describe("listStarts (bundled, offline)", () => {
    it("lists valid starts in order, skips a broken or absent one, never calls the network", async () => {
      const starts = await caller(ADMIN).listStarts();
      expect(starts.map((s) => s.slug)).toEqual(["content-os", "crm"]);
      expect(h.fetch).not.toHaveBeenCalled();
    });
  });

  describe("recordStartStep", () => {
    it("deep-merges, keeps foreign step ids, and writes the model's prefix", async () => {
      await seedJourney(ADMIN, "offered", {
        currentActionId: "tools",
        completedActionIds: ["relay:tools", "start:intent"],
        values: {
          tools: [{ name: "Notion" }],
          start: {
            v: 1,
            intent: { slug: "old", source: "here", at: "t0", keep: "me" },
          },
        },
      });
      await caller(ADMIN).recordStartStep({
        step: "intent",
        patch: { slug: "crm", source: "here" },
      });
      const row = await progressOf(ADMIN);
      expect(row!.status).toBe("active");
      expect(row!.progress.values.tools).toEqual([{ name: "Notion" }]);
      const intent = row!.progress.values.start.intent;
      expect(intent).toMatchObject({ slug: "crm", source: "here", keep: "me" });
      expect(intent.at).not.toBe("t0");
      // `relay:` ids survive; start ids are the model's prefix. Nothing is
      // installed yet, so the tools step comes next.
      expect(row!.progress.completedActionIds).toEqual([
        "relay:tools",
        "start:intent",
      ]);
      expect(row!.progress.currentActionId).toBe("start:tools");
      await caller(ADMIN).recordStartStep({ step: "tools", patch: {} });
      const after = await progressOf(ADMIN);
      expect(after!.progress.values.start.tools.at).toEqual(expect.any(String));
      expect(after!.progress.currentActionId).toBe("start:projects");
    });

    it("walks the admin trail in order: intent, tools, projects, ai, access, then done; apps is never next", async () => {
      await caller(ADMIN).recordStartStep({
        step: "intent",
        patch: { slug: "crm", source: "here" },
      });
      for (const [step, nextId] of [
        ["tools", "start:projects"],
        ["projects", "start:ai"],
        ["ai", "start:access"],
      ] as const) {
        await caller(ADMIN).recordStartStep({ step, patch: {} });
        expect((await progressOf(ADMIN))!.progress.currentActionId).toBe(
          nextId
        );
      }
      expect((await caller(ADMIN).startState()).next).toBe("start:access");
    });

    it("an owner who already holds two ways in finishes on the ai step: access is never recorded", async () => {
      h.waysIn = 2;
      for (const [step, patch] of [
        ["intent", { slug: "crm", source: "here" }],
        ["tools", {}],
        ["projects", {}],
        ["apps", {}],
        ["ai", {}],
      ] as const) {
        await caller(ADMIN).recordStartStep({ step, patch });
      }
      const row = await progressOf(ADMIN);
      expect(row!.status).toBe("completed");
      expect(row!.progress.completedActionIds).toEqual([
        "start:intent",
        "start:tools",
        "start:projects",
        "start:apps",
        "start:ai",
        "start:access",
      ]);
      expect(row!.progress.values.start.access).toBeUndefined();
    });

    it("a failed count keeps the secure-access step open, never skipped", async () => {
      h.waysIn = new Error("kratos: 503");
      for (const [step, patch] of [
        ["intent", { slug: "crm", source: "here" }],
        ["tools", {}],
        ["projects", {}],
        ["apps", {}],
        ["ai", {}],
      ] as const) {
        await caller(ADMIN).recordStartStep({ step, patch });
      }
      const row = await progressOf(ADMIN);
      expect(row!.status).toBe("active");
      expect(row!.progress.currentActionId).toBe("start:access");
      const state = await caller(ADMIN).startState();
      expect(state.next).toBe("start:access");
      expect(state.facts!.waysIn).toBeNull();
    });

    it("tools, projects, apps, ai and access record nothing but going past them; defaults is no step any more", async () => {
      await caller(ADMIN).recordStartStep({
        step: "intent",
        patch: { slug: "crm", source: "here" },
      });
      await expect(
        caller(ADMIN).recordStartStep({ step: "tools", patch: { n: 2 } })
      ).rejects.toBeTruthy();
      await expect(
        caller(ADMIN).recordStartStep({ step: "defaults", patch: {} })
      ).rejects.toBeTruthy();
      const values = (await progressOf(ADMIN))!.progress.values.start;
      expect(values.tools).toBeUndefined();
      expect(values.defaults).toBeUndefined();
      await expect(
        caller(ADMIN).recordStartStep({ step: "ai", patch: { n: 2 } })
      ).rejects.toBeTruthy();
    });

    it("going past the access step (last) finishes the journey: completed, and no longer due", async () => {
      for (const [step, patch] of [
        ["intent", { slug: "crm", source: "here" }],
        ["tools", {}],
        ["projects", {}],
        ["apps", {}],
        ["ai", {}],
        ["access", {}],
      ] as const) {
        await caller(ADMIN).recordStartStep({ step, patch });
      }
      const row = await progressOf(ADMIN);
      expect(row!.status).toBe("completed");
      expect(row!.progress.completedActionIds).toEqual([
        "start:intent",
        "start:tools",
        "start:projects",
        "start:apps",
        "start:ai",
        "start:access",
      ]);
      const state = await caller(ADMIN).startState();
      expect(state.next).toBeNull();
      expect(state.due).toBe(false);
    });

    it("takes the steps in any order, once the first question is answered", async () => {
      await expect(
        caller(ADMIN).recordStartStep({ step: "tools", patch: {} })
      ).rejects.toMatchObject({ code: "CONFLICT" }); // intent is next
      await caller(ADMIN).recordStartStep({
        step: "intent",
        patch: { slug: "crm", source: "here" },
      });
      await caller(ADMIN).recordStartStep({ step: "access", patch: {} });
      await caller(ADMIN).recordStartStep({ step: "ai", patch: {} });
      expect((await caller(ADMIN).startState()).next).toBe("start:tools");
      // A step that is no longer pod admin's is unknown, not recordable.
      await expect(
        caller(ADMIN).recordStartStep({
          step: "path",
          patch: { kind: "quick" },
        })
      ).rejects.toBeTruthy();
      // A choice already made can be changed.
      await caller(ADMIN).recordStartStep({ step: "tools", patch: {} });
      await caller(ADMIN).recordStartStep({
        step: "intent",
        patch: { slug: "content-os", source: "here" },
      });
      expect((await progressOf(ADMIN))!.progress.values.start.intent.slug).toBe(
        "content-os"
      );
    });

    it("completes without the apps step ever being recorded", async () => {
      await caller(ADMIN).recordStartStep({
        step: "intent",
        patch: { slug: "crm", source: "here" },
      });
      for (const step of ["access", "ai", "projects"] as const) {
        await caller(ADMIN).recordStartStep({ step, patch: {} });
        expect((await progressOf(ADMIN))!.status).toBe("active");
      }
      await caller(ADMIN).recordStartStep({ step: "tools", patch: {} });
      const row = await progressOf(ADMIN);
      expect(row!.status).toBe("completed");
      // Passed over, not made up: the stored values never say it was seen.
      expect(row!.progress.values.start.apps).toBeUndefined();
    });

    it("a journey whose every step is done by facts still waits for one record to complete", async () => {
      await caller(ADMIN).recordStartStep({
        step: "intent",
        patch: { slug: "crm", source: "here" },
      });
      await addTool();
      await addProject(ADMIN);
      await addAgentKey();
      h.waysIn = 2;
      const s = await caller(ADMIN).startState();
      expect([s.due, s.next]).toEqual([true, "start:done"]);
      await caller(ADMIN).recordStartStep({ step: "access", patch: {} });
      expect((await caller(ADMIN).startState()).due).toBe(false);
    });

    it("a ready-made space installed from anywhere settles its step, and the journey completes with no projects record", async () => {
      await caller(ADMIN).recordStartStep({
        step: "intent",
        patch: { slug: "crm", source: "here" },
      });
      await addSpace({}, "pod-admin");
      await addGeneral();
      const projects = async () =>
        (await caller(ADMIN).startState()).steps.find(
          (x) => x.id === "start:projects"
        )!.done;
      // What every pod is born with is not a space someone started from.
      expect(await projects()).toBe(false);
      await addSpace();
      expect(await projects()).toBe(true);
      for (const step of ["tools", "ai", "access"] as const) {
        await caller(ADMIN).recordStartStep({ step, patch: {} });
      }
      const row = await progressOf(ADMIN);
      expect(row!.status).toBe("completed");
      expect(row!.progress.values.start.projects).toBeUndefined();
    });

    it.each([null, "offered", "completed", "dismissed"])(
      "a pod with old spaces, journey %s: reading neither opens, completes nor writes it",
      async (status) => {
        await addSpace();
        if (status) {
          await seedJourney(ADMIN, status, {
            completedActionIds: [],
            values: {},
          });
        }
        expect((await caller(ADMIN).startState()).due).toBe(false);
        expect((await progressOf(ADMIN))?.status ?? null).toBe(status);
      }
    );

    it("a journey under way on a pod with old spaces stays open: only the person's next act can complete it", async () => {
      await addSpace();
      const at = { at: "t0" };
      await seedJourney(ADMIN, "active", {
        completedActionIds: [],
        values: {
          start: {
            v: 1,
            intent: { slug: "crm", source: "here", at: "t0" },
            tools: at,
            ai: at,
          },
        },
      });
      const s = await caller(ADMIN).startState();
      expect([s.due, s.next]).toEqual([true, "start:access"]);
      expect((await progressOf(ADMIN))!.status).toBe("active");
    });

    it("refuses a non-admin, an unknown start, a derived step and a completed journey", async () => {
      await expect(
        caller(MEMBER).recordStartStep({
          step: "intent",
          patch: { slug: "crm", source: "here" },
        })
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(
        caller(ADMIN).recordStartStep({
          step: "intent",
          patch: { slug: "nope", source: "here" },
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        caller(ADMIN).recordStartStep({ step: "done", patch: {} })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await seedJourney(ADMIN, "completed", {
        completedActionIds: [],
        values: {},
      });
      await expect(
        caller(ADMIN).recordStartStep({
          step: "intent",
          patch: { slug: "crm", source: "here" },
        })
      ).rejects.toMatchObject({ code: "CONFLICT" });
    });

    it("a cloud intent copies what the CP said, read on the pod; it is refused when the cloud answer is not ok", async () => {
      await caller(ADMIN).recordStartStep({
        step: "intent",
        patch: { slug: "crm", source: "cloud" },
      });
      const cloud = (await progressOf(ADMIN))!.progress.values.start.cloud;
      expect(cloud).toMatchObject({ start: "crm", workingOn: "a newsletter" });
      expect(cloud.readAt).toBeTruthy();

      await h.client!.exec(`delete from onboarding_journeys;`);
      cpOk(cpAnswers({ answers: null }));
      await expect(
        caller(ADMIN).recordStartStep({
          step: "intent",
          patch: { slug: "crm", source: "cloud" },
        })
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    });
  });

  describe("startState.facts: tools and projects are read from the pod", () => {
    it("an empty pod: 0 and 0, nothing done; the wire carries the facts", async () => {
      const s = await caller(ADMIN).startState();
      expect(s.facts).toEqual({
        agentsConnected: 0,
        toolsInstalled: 0,
        projectsCount: 0,
        spacesCount: 0,
        waysIn: 0,
      });
      expect(s.steps.map((x) => x.id)).toEqual([
        "start:intent",
        "start:tools",
        "start:projects",
        "start:apps",
        "start:ai",
        "start:access",
        "start:done",
      ]);
      expect(s.steps.filter((x) => x.done)).toEqual([]);
    });

    it("a connected AI (an agent or a computer holding a live key for the person) marks the ai step done with nothing recorded", async () => {
      await addAgentKey();
      await addAgentKey({ holderKind: "machine" });
      const s = await caller(ADMIN).startState();
      expect(s.facts!.agentsConnected).toBe(2);
      expect(s.steps.find((x) => x.id === "start:ai")!.done).toBe(true);
    });

    it("a key waiting for approval, a revoked, an expired, an app's, the Synap AI limit key and the internal key are not connected AIs", async () => {
      await addAgentKey({ active: false });
      await addAgentKey({ active: false, revoked: true });
      await addAgentKey({ expired: true });
      await addAgentKey({ holderKind: "app" });
      await addAgentKey({ keyType: "service", instanceId: "synap-ai" });
      await addAgentKey({ keyType: "is_internal" });
      const s = await caller(ADMIN).startState();
      expect(s.facts!.agentsConnected).toBe(0);
      expect(s.steps.find((x) => x.id === "start:ai")!.done).toBe(false);
    });

    it("a failed keys read is null, never 0 and never done; the tools and projects reads share the table, so they read null with it", async () => {
      await addAgentKey();
      await withBrokenTable("api_keys", async () => {
        const s = await caller(ADMIN).startState();
        expect(s.facts!.agentsConnected).toBeNull();
        // The access layer's own predicate for tools and projects joins
        // `api_keys` (an agent acts through its keyholder), so a broken keys
        // table fails those counts too: honest nulls, never a false 0.
        expect(s.facts!.toolsInstalled).toBeNull();
        expect(s.facts!.projectsCount).toBeNull();
        expect(s.steps.find((x) => x.id === "start:ai")!.done).toBe(false);
      });
    });

    it("an installed tool marks the tools step done with nothing recorded; a retired tool and a method row do not count", async () => {
      await addTool({ status: "inactive" });
      const anchor = randomUUID();
      await addTool({ methodOf: anchor });
      let s = await caller(ADMIN).startState();
      expect(s.facts!.toolsInstalled).toBe(0);
      expect(s.steps.find((x) => x.id === "start:tools")!.done).toBe(false);
      await addTool();
      s = await caller(ADMIN).startState();
      expect(s.facts!.toolsInstalled).toBe(1);
      expect(s.steps.find((x) => x.id === "start:tools")!.done).toBe(true);
    });

    it("a project the person owns marks the projects step done; another person's does not", async () => {
      await addProject(MEMBER);
      let s = await caller(ADMIN).startState();
      expect(s.facts!.projectsCount).toBe(0);
      expect(s.steps.find((x) => x.id === "start:projects")!.done).toBe(false);
      await addProject(ADMIN);
      s = await caller(ADMIN).startState();
      expect(s.facts!.projectsCount).toBe(1);
      expect(s.steps.find((x) => x.id === "start:projects")!.done).toBe(true);
    });

    it("a FAILED read is null and never marks the step done; an empty read is 0", async () => {
      await withBrokenTable("tools", async () => {
        await withBrokenTable("projects", async () => {
          const s = await caller(ADMIN).startState();
          expect(s.facts!.toolsInstalled).toBeNull();
          expect(s.facts!.projectsCount).toBeNull();
          expect(s.steps.find((x) => x.id === "start:tools")!.done).toBe(false);
          expect(s.steps.find((x) => x.id === "start:projects")!.done).toBe(
            false
          );
        });
      });
    });

    it("a member gets no steps and no facts", async () => {
      const s = await caller(MEMBER).startState();
      expect(s.steps).toEqual([]);
      expect(s.facts).toBeNull();
    });

    it("a journey stored by the old model (defaults, a start:defaults pointer) resolves from facts: next is tools, and the next record rewrites the trail without start:defaults", async () => {
      await seedJourney(ADMIN, "active", {
        currentActionId: "start:defaults",
        completedActionIds: [
          "relay:x",
          "start:intent",
          "start:access",
          "start:defaults",
          "start:zzz-unknown",
        ],
        values: {
          start: {
            v: 1,
            intent: { slug: "crm", source: "here", at: "t0" },
            access: { at: "t0" },
            defaults: { at: "t0" },
          },
        },
      });
      const s = await caller(ADMIN).startState();
      expect(s.next).toBe("start:tools");
      expect(s.steps.filter((x) => x.done).map((x) => x.id)).toEqual([
        "start:intent",
        "start:apps",
        "start:access",
      ]);
      await caller(ADMIN).recordStartStep({ step: "tools", patch: {} });
      const row = await progressOf(ADMIN);
      expect(row!.progress.completedActionIds).toEqual([
        "relay:x",
        "start:intent",
        "start:tools",
      ]);
      expect(row!.progress.currentActionId).toBe("start:projects");
      // The legacy pointer stays readable in the stored values.
      expect(row!.progress.values.start.defaults.at).toBe("t0");
    });
  });

  describe("startState.cloud (mocked CP): four states, never folded", () => {
    const cloud = async (userId = ADMIN) =>
      (await caller(userId).startState()).cloud;

    it("ok: the owner's answers, with the experiments", async () => {
      expect(await cloud()).toMatchObject({
        status: "ok",
        answers: { start: "crm", workingOn: "a newsletter" },
        experiments: { setupPath: "quick" },
      });
      expect(h.fetch.mock.calls[0]![0]).toBe(
        "https://cp.example/internal/onboarding-answers"
      );
    });

    it("ok on the admin email, case-insensitively", async () => {
      cpOk(
        cpAnswers({
          owner: { email: "someone@else.com", adminEmail: "ADA@ex.COM" },
        })
      );
      expect(await cloud()).toMatchObject({ status: "ok" });
    });

    it("a viewer who is not the owner gets no answers", async () => {
      h.admins.add(MEMBER); // an admin, but another person
      const state = await cloud(MEMBER);
      expect(state).toEqual({ status: "empty" });
      expect(JSON.stringify(state)).not.toContain("crm");
    });

    it("empty: no answers on the CP side is not a failure", async () => {
      cpOk(cpAnswers({ answers: null }));
      expect(await cloud()).toEqual({ status: "empty" });
    });

    it("not-linked: a pod with no Control Plane link never calls out", async () => {
      h.link = null;
      expect(await cloud()).toEqual({ status: "not-linked" });
      expect(h.fetch).not.toHaveBeenCalled();
    });

    it.each([
      [500, "server-error"],
      [403, "refused"],
      [401, "refused"],
      [404, "unknown-pod"],
    ])("failed: HTTP %s reads %s, not empty", async (status, reason) => {
      h.fetch.mockResolvedValue({ ok: false, status });
      expect(await cloud()).toEqual({ status: "failed", reason });
    });

    it("failed: an unreachable CP and an unreadable body", async () => {
      h.fetch.mockRejectedValue(new Error("ECONNRESET"));
      expect(await cloud()).toEqual({
        status: "failed",
        reason: "unreachable",
      });
      cpOk({ nonsense: true });
      expect(await cloud()).toEqual({ status: "failed", reason: "invalid" });
    });

    it("is asked only while the intent step is open", async () => {
      await caller(ADMIN).recordStartStep({
        step: "intent",
        patch: { slug: "crm", source: "here" },
      });
      h.fetch.mockClear();
      const s = await caller(ADMIN).startState();
      expect(s.cloud).toBeNull();
      expect(s.starts).toBeUndefined();
      expect(h.fetch).not.toHaveBeenCalled();
    });
  });
});
