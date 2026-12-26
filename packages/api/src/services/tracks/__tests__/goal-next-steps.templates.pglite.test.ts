/**
 * EVERY PLAYBOOK THE CATALOG SHIPS, named by a goal for its one check, on an
 * empty project: the call the pod offers is one the start door takes, or the
 * reply says which record to make first, and with that record the same call is
 * taken.
 *
 * Derived from the real templates through the real converter, so a new playbook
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
  scope?: string;
  subjectProfile?: { profileSlug?: string } | null;
  params?: Param[];
  criteria?: Array<{ key: string; check: { kind: string } }>;
  stages?: unknown[];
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
/** What a goal can offer: a goal's own template is started another way. */
const offered = [...shipped.values()].filter((p) => p.scope !== "project");
const CHECK = {
  key: "moved",
  statement: "It is done.",
  check: { kind: "judge" },
};

/** The roles a record wears; every other kind is what a record is. */
const roles = new Set(
  defs
    .flatMap((d) => d.profiles ?? [])
    .filter((p) => p.profileKind === "role")
    .map((p) => p.slug)
);

const OWNER = "11111111-1111-4111-8111-111111111111";
const AGENT = "33333333-3333-4333-8333-333333333333";
const HOME = randomUUID();
const OTHER = randomUUID();
const idOf = new Map<string, string>();
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function insertPlaybook(
  p: Pb,
  over: { scope?: string; metadata?: unknown } = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into playbooks (id, name, created_by, workspace_id, status, scope, executor, goal_template, version, criteria, stages, params, expected_outputs, subject_profile, metadata, created_at, updated_at)
     values ($1, $2, $3, $4, 'active', $5, $6, $7, 1, $8::jsonb, $9::jsonb, $10::jsonb, '[]'::jsonb, $11::jsonb, $12::jsonb, now(), now())`,
    [
      id,
      p.name,
      OWNER,
      HOME,
      over.scope ?? "session",
      p.executor ?? "is-agent",
      p.goalTemplate ?? "Do it",
      JSON.stringify(p.criteria ?? []),
      JSON.stringify(p.stages ?? []),
      JSON.stringify(p.params ?? []),
      p.subjectProfile ? JSON.stringify(p.subjectProfile) : null,
      JSON.stringify(over.metadata ?? {}),
    ]
  );
  return id;
}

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
  const kinds = new Set(
    [...shipped.values()].flatMap((p) => p.subjectProfile?.profileSlug ?? [])
  );
  for (const slug of kinds) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, workspace_id, user_id, is_active) values ($1, $2, $2, $3, $4, $5, true)`,
      [randomUUID(), slug, roles.has(slug) ? "role" : "kind", HOME, OWNER]
    );
  }
  for (const p of offered) idOf.set(p.name, await insertPlaybook(p));
  // A record of another kind, for a playbook that asks for one besides its own.
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, created_at) values ($1, $2, $3, 'another-kind', 'Another', '{}'::jsonb, now())`,
    [OTHER, OWNER, HOME]
  );
}, 180_000);

/** A goal whose one check this playbook moves, in a project that holds nothing. */
async function emptyGoal(p: Pb) {
  const [projectId, trackId] = [randomUUID(), randomUUID()];
  const template = await insertPlaybook(
    { name: `Goal of ${p.name}` },
    {
      scope: "project",
      metadata: { goal: { movedBy: { [CHECK.key]: [p.name] } } },
    }
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name, status, created_at, updated_at) values ($1, $2, $3, 'Empty', 'active', now(), now())`,
    [projectId, OWNER, HOME]
  );
  await q(
    `insert into project_tracks (id, project_id, user_id, name, definition_snapshot, method_version, status, criteria, params, stage_history, metadata, created_at, updated_at)
     values ($1, $2, $3, 'Goal', $4::jsonb, '1', 'active', $5::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, now(), now())`,
    [
      trackId,
      projectId,
      OWNER,
      JSON.stringify({ playbookId: template }),
      JSON.stringify([CHECK]),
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
    if (p?.type === "entity") return OTHER;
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

describe("the call offered for a shipped playbook is one the start takes", () => {
  it("non-vacuity: the playbooks are read", () => {
    expect(offered.length).toBeGreaterThanOrEqual(60);
    expect(offered.map((p) => p.name)).toContain("Bill a client");
  });

  const firstMade: string[] = [];
  it.each(offered.map((p) => ({ name: p.name, p })))("$name", async ({ p }) => {
    const { projectId, trackId } = await emptyGoal(p);
    const steps = await nextOf(trackId);
    const args = steps.call!.arguments;
    expect(args.templateId).toBe(idOf.get(p.name));
    const kind = p.subjectProfile?.profileSlug;
    const says = steps.next.includes(`FIRST: you see no ${kind} in this`);

    // One that runs by itself is launched, by another door: only its call.
    if (args.launch) {
      expect(says).toBe(JSON.stringify(args).includes("you made first>"));
      expect(JSON.stringify(args)).not.toContain("<id of one");
      return;
    }
    const bare = filled(args, p.params ?? [], null);
    if (!says) {
      // Nothing is said to be missing: it starts as it stands.
      expect(JSON.stringify(args)).not.toContain("<id of");
      expect((await start(bare)).status).toBe("created");
      return;
    }
    firstMade.push(p.name);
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
    // The offer names every call that makes it, the project it is filed in, and
    // for a role the one that gives it: what is done below is what it says.
    const role = roles.has(kind!);
    expect(way).toContain(
      role
        ? `give it the role "${kind}" (synap_create_entity, projectId ${projectId}, then synap_attach_facet)`
        : `(synap_create_entity, profileSlug "${kind}", projectId ${projectId})`
    );
    expect(why).toContain(way);
    // One from elsewhere goes into the goal's project too, or it never counts.
    expect(way).toContain(
      `filed into this project too (synap_file_into_project, projectId ${projectId})`
    );

    // Made first, as it says: the same call is taken.
    const record = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, profile_id, title, status, properties, created_at) values ($1, $2, $3, $4, (select id from profiles where slug = $4), 'Made first', 'new', '{}'::jsonb, now())`,
      [record, OWNER, HOME, role ? "company" : kind]
    );
    if (role) {
      await q(
        `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, status, properties, created_at, updated_at) values ($1, $2, (select id from profiles where slug = $3), $4, $5, 'new', '{}'::jsonb, now(), now())`,
        [randomUUID(), record, kind, OWNER, HOME]
      );
    }
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, created_at) values ($1, $2, $3, $4, $5, 'belongs_to_project', now())`,
      [randomUUID(), OWNER, HOME, record, projectId]
    );
    // Another record is not one: refused, with the same way out.
    await expect(start(filled(args, p.params ?? [], OTHER))).rejects.toThrow(
      way.slice("Use ".length)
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
    expect(firstMade).toContain("Bill a client");
    expect(firstMade.length).toBeGreaterThan(30);
    expect(firstMade.length).toBeLessThan(offered.length);
  });
});
