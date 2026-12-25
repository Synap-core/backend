/**
 * EVERY CHECK OF EVERY GOAL THE CATALOG SHIPS, on an empty project: the call
 * the pod offers for it is one the start door takes, or the reply says which
 * record to make first, and with that record the same call is taken.
 *
 * Derived from the real templates through the real converter, so a new goal
 * joins by existing. Real, on PGlite: the next step as an AI reads it
 * (`synap_list_tracks`), the matcher, the read floors and THE start
 * (`createFocusSession`). Given: the lifecycle of the kinds, the approval (it
 * would file the start as a proposal), the session's room.
 */
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});
vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    ProfileResolutionService: class extends (actual.ProfileResolutionService as new (
      db: unknown
    ) => object) {
      async getEffectiveLifecycle() {
        return {
          propertySlug: "stage",
          options: [
            { key: "new", category: "open" },
            { key: "won", category: "done" },
          ],
          unclassified: [],
          initialStatus: "new",
        };
      }
    },
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock(
  "../../focus-sessions/ensure-session-channel.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    ensureSessionChannel: async () => null,
  })
);
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: () => undefined,
}));

import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import { trackHandlers } from "../../../routers/mcp/handlers/track.js";
import type { McpToolContext } from "../../../routers/mcp/handlers/shared.js";
import { createFocusSession } from "../../focus-sessions/create-session.js";
import type { GoalNextSteps } from "../goal-next-steps.js";

const SRC = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../../../synap-app/packages/workspace-templates/src"
);
interface Param {
  name: string;
  type: string;
  label?: string;
  options?: string[];
}
interface Pb {
  name: string;
  goalTemplate?: string;
  executor?: string;
  subjectProfile?: { profileSlug?: string } | null;
  params?: Param[];
  criteria?: Array<{ key: string; check: { kind: string } }>;
  stages?: unknown[];
  metadata?: {
    goal?: { movedBy?: Record<string, string[]> };
  } | null;
}
interface Def {
  profiles?: Array<{ slug: string; profileKind?: string }>;
  playbooks?: Pb[];
}
/** The Arch's leftovers are parked (founder, 2026-10-12). */
const PARKED = ["grants", "blockchain-ecosystem"];
const { toPackageDefinition } = await import(
  /* @vite-ignore */ join(SRC, "define.ts")
);
const { WORKSPACE_TEMPLATES } = await import(
  /* @vite-ignore */ join(SRC, "templates.ts")
);
const defs = Object.keys(WORKSPACE_TEMPLATES)
  .filter((slug) => !PARKED.includes(slug))
  .map((slug) => toPackageDefinition(slug) as Def);
const shipped = new Map(
  defs.flatMap((d) => d.playbooks ?? []).map((p) => [p.name, p])
);
const goals = [...shipped.values()].filter((p) => p.metadata?.goal);
/** The checks an AI is given a playbook for. A person's own is never a call. */
const moved = goals.flatMap((g) =>
  (g.criteria ?? []).flatMap((check) => {
    const by = g.metadata!.goal!.movedBy?.[check.key] ?? [];
    return check.check.kind !== "human" && by.length > 0
      ? [{ goal: g.name, check: check.key, template: g, criterion: check, by }]
      : [];
  })
);

const OWNER = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const HOME = randomUUID();
const idOf = new Map<string, string>();
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(linksUniqueEdgeDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'Owner', 'human'), ($2, 'g@x.test', 'Agent', 'agent')`,
    [OWNER, AGENT]
  );
  await q(
    `insert into workspaces (id, name, owner_id) values ($1, 'Home', $2)`,
    [HOME, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), HOME, OWNER]
  );
  const roles = new Set(
    defs
      .flatMap((d) => d.profiles ?? [])
      .filter((p) => p.profileKind === "role")
      .map((p) => p.slug)
  );
  const kinds = new Set(
    [...shipped.values()].flatMap((p) => p.subjectProfile?.profileSlug ?? [])
  );
  for (const slug of kinds) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, workspace_id, user_id, is_active) values ($1, $2, $2, $3, $4, $5, true)`,
      [randomUUID(), slug, roles.has(slug) ? "role" : "kind", HOME, OWNER]
    );
  }
  for (const p of shipped.values()) {
    const id = randomUUID();
    idOf.set(p.name, id);
    await q(
      `insert into playbooks (id, name, created_by, workspace_id, status, scope, executor, goal_template, version, criteria, stages, params, expected_outputs, subject_profile, metadata, created_at, updated_at)
       values ($1, $2, $3, $4, 'active', $5, $6, $7, 1, $8::jsonb, $9::jsonb, $10::jsonb, '[]'::jsonb, $11::jsonb, $12::jsonb, now(), now())`,
      [
        id,
        p.name,
        OWNER,
        HOME,
        p.metadata?.goal ? "project" : "session",
        p.executor ?? "is-agent",
        p.goalTemplate ?? "Do it",
        JSON.stringify(p.criteria ?? []),
        JSON.stringify(p.stages ?? []),
        JSON.stringify(p.params ?? []),
        p.subjectProfile ? JSON.stringify(p.subjectProfile) : null,
        JSON.stringify(p.metadata ?? {}),
      ]
    );
  }
}, 180_000);

/** The goal, with this one check, in a project that holds nothing. */
async function emptyGoal(c: (typeof moved)[number]) {
  const [projectId, trackId] = [randomUUID(), randomUUID()];
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at) values ($1, $2, $3, 'Empty', 'active', now(), now())`,
    [projectId, OWNER, HOME]
  );
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, params, stage_history, metadata, created_at, updated_at)
     values ($1, $2, $3, $4, $5::jsonb, '1', 'active', $6::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [
      trackId,
      projectId,
      OWNER,
      c.goal,
      JSON.stringify({ playbookId: idOf.get(c.goal) }),
      JSON.stringify([c.criterion]),
    ]
  );
  return { projectId, trackId };
}

async function nextOf(trackId: string): Promise<GoalNextSteps> {
  const r = await trackHandlers.synap_list_tracks!({
    userId: OWNER,
    apiKeyScopes: ["mcp.read", "mcp.write"],
    agentUserId: undefined,
    keyType: null,
    keyWorkspaceId: null,
    toolName: "synap_list_tracks",
    args: { trackId },
  } as unknown as McpToolContext);
  return (
    JSON.parse((r.content[0] as { text: string }).text) as {
      nextSteps: GoalNextSteps;
    }
  ).nextSteps;
}

/** The call as an AI sends it: each `<…>` filled, the record's with `record`. */
function filled(
  args: Record<string, unknown>,
  declared: readonly Param[],
  record: string | null
) {
  const isRecord = (v: unknown) =>
    typeof v === "string" && v.startsWith("<id of ");
  const value = (name: string, v: unknown): unknown => {
    if (isRecord(v)) return record;
    if (typeof v !== "string" || !/^<.*>$/.test(v)) return v;
    const p = declared.find((d) => d.name === name);
    if (p?.options?.length) return p.options[0];
    return p?.type === "number" ? 3 : p?.type === "boolean" ? true : "Said";
  };
  const params = args.params as Record<string, unknown> | undefined;
  return {
    ...args,
    subjectEntityId: isRecord(args.subjectEntityId)
      ? record
      : (args.subjectEntityId ?? null),
    ...(params
      ? {
          params: Object.fromEntries(
            Object.entries(params)
              .map(([k, v]) => [k, value(k, v)] as const)
              .filter(([, v]) => v !== null)
          ),
        }
      : {}),
  };
}

const start = (args: Record<string, unknown>) =>
  createFocusSession({
    ...args,
    goal: `Its outcome ${randomUUID()}`,
    userId: OWNER,
    agentUserId: AGENT,
    requireCriteria: true,
    matchTemplate: false,
    forceCreate: true,
  } as unknown as Parameters<typeof createFocusSession>[0]);

describe("the call offered for a check of a shipped goal is one the start takes", () => {
  it("non-vacuity: the goals and their checks are read", () => {
    expect(goals.length).toBeGreaterThanOrEqual(16);
    expect(moved.length).toBeGreaterThanOrEqual(35);
    expect(moved.flatMap((m) => m.by).filter((n) => !shipped.has(n))).toEqual(
      []
    );
  });

  const refused: string[] = [];
  it.each(moved)("$goal: $check", async (c) => {
    const { projectId, trackId } = await emptyGoal(c);
    const steps = await nextOf(trackId);
    const args = steps.call!.arguments;
    const name = [...idOf].find(([, id]) => id === args.templateId)?.[0];
    expect(c.by, "one the goal names for it").toContain(name);
    const p = shipped.get(name!)!;
    const kind = p.subjectProfile?.profileSlug;
    const says = steps.next.includes(`FIRST: you see no ${kind} in this`);

    const bare = filled(args, p.params ?? [], null);
    if (!says) {
      // Nothing is said to be missing: it starts as it stands.
      expect(JSON.stringify(args)).not.toContain("<id of");
      expect((await start(bare)).status).toBe("created");
      return;
    }
    refused.push(`${c.goal}: ${c.check}`);
    // Called directly, the start says the same: which record, and the way out.
    const why = await start(bare).then(
      () => "started",
      (e: Error) => e.message
    );
    expect(why).toMatch(/works on one .+, and none was named\. Nothing was/);
    const way = steps.next.slice(
      steps.next.indexOf("Use one that fits"),
      steps.next.indexOf("subjectEntityId.") + "subjectEntityId.".length
    );
    expect(way).toContain(`"${kind}"`);
    expect(why).toContain(way);

    // Made first, as it says: the same call is taken.
    const record = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties, created_at) values ($1, $2, $3, $4, (select id from profiles where slug = $4), 'Made first', 'new', '{}'::jsonb, now())`,
      [record, OWNER, HOME, kind]
    );
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, created_at) values ($1, $2, $3, $4, $5, 'belongs_to_project', now())`,
      [randomUUID(), OWNER, HOME, record, projectId]
    );
    // The next reading lists it, with nothing to make any more.
    const again = await nextOf(trackId);
    expect(again.next).not.toContain("FIRST: you see no");
    expect(again.records).toEqual([`Made first (${record})`]);
    for (const call of [args, again.call!.arguments]) {
      expect((await start(filled(call, p.params ?? [], record))).status).toBe(
        "created"
      );
    }
  });

  it("both cases were met", () => {
    expect(refused.length).toBeGreaterThan(20);
    expect(refused.length).toBeLessThan(moved.length);
  });
});
