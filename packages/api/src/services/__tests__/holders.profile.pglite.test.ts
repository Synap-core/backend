/**
 * `grantRoles.holders` (`listGrantRoleHolders`) at the founder pod's size:
 * 52 agents with keys (16 on 4 computers, two of them cut to read), the 4
 * computers, 4 people with 2 keys each (one matched by value), 3 apps, the
 * built-in roles and 3 stored roles. One call as a pod admin, timed under a
 * CPU profile (`node:inspector`); prints the total, the db round trips and
 * the top functions by self time, and the answer's hash so a later fix can
 * prove the answer did not change.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHash } from "node:crypto";
import { Session } from "node:inspector/promises";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
  roundTrips: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  const query = client.query.bind(client) as (...a: unknown[]) => unknown;
  (client as unknown as { query: unknown }).query = (...a: unknown[]) => {
    h.roundTrips++;
    return query(...a);
  };
  h.client = client as unknown as typeof h.client;
  return { ...actual, db: drizzle(client, { schema }) };
});

import * as database from "@synap/database";
import {
  apiKeys,
  apps,
  grantRoles,
  grants,
  podMembers,
  users,
  workspaceMembers,
  workspaces,
} from "@synap/database/schema";
import { GRANT_PRESETS } from "@synap-core/types/grants";
import { listGrantRoleHolders } from "../grant-role-holders.js";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";

/** A stable uuid per name, so two runs print the same answer hash. */
const id = (name: string) => {
  const x = createHash("sha1").update(name).digest("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-4${x.slice(13, 16)}-8${x.slice(17, 20)}-${x.slice(20, 32)}`;
};

const OWNER = id("owner");
const PEOPLE = [OWNER, ...[1, 2, 3].map((i) => id(`person-${i}`))];
const POD_ADMIN_SPACE = id("pod-admin-space");
const SPACES = Array.from({ length: 6 }, (_, i) => id(`space-${i}`));
const READ = ["entity.*.read", "document.read", "view.read"];
const NORMAL = [
  ...GRANT_PRESETS.find((p) => p.id === "agent-read-propose")!.grant
    .permissions,
];
const STORED = [
  { id: id("role-0"), name: "Reviewer", permissions: READ, ws: null },
  {
    id: id("role-1"),
    name: "Sales writer",
    permissions: [...READ, "entity.create", "entity.update"],
    ws: [SPACES[0]!, SPACES[1]!],
  },
  { id: id("role-2"), name: "Archivist", permissions: READ, ws: [SPACES[2]!] },
];
const COMPUTERS = Array.from({ length: 4 }, (_, i) => ({
  id: id(`mac-${i}`),
  // Two hold everything, two are cut to read.
  permissions: i < 2 ? ["*"] : READ,
}));
const AGENTS = Array.from({ length: 52 }, (_, i) => ({
  id: id(`agent-${i}`),
  name: `Agent ${String(i).padStart(2, "0")}`,
  type: ["claude-code", "codex", "assistant", "openclaw", "custom"][i % 5]!,
  host: i < 16 ? COMPUTERS[i % 4]!.id : null,
}));

const grantRows: Array<Record<string, unknown>> = [];
const keyRows: Array<Record<string, unknown>> = [];
let keyN = 0;
const grantTo = (
  userId: string,
  onBehalfOf: string,
  g: {
    permissions: readonly string[];
    roleId?: string;
    presetId?: string;
    workspaceIds?: string[];
  }
) => {
  const keyId = id(`key-${keyN++}`);
  keyRows.push({
    id: keyId,
    userId,
    keyName: `Key ${keyN}`,
    keyPrefix: "synap_hub_live_",
    keyHash: "x",
    isActive: true,
  });
  grantRows.push({
    apiKeyId: keyId,
    principalUserId: userId,
    onBehalfOf,
    permissions: [...g.permissions],
    workspaceIds: g.workspaceIds ?? null,
    roleId: g.roleId ?? null,
    presetId: g.presetId ?? null,
    createdBy: onBehalfOf,
    // Each later grant is OLDER, so an agent's first grant is its newest: the
    // role the pinned answer shows for the agents holding two roles.
    createdAt: new Date(Date.UTC(2026, 0, 1) - keyN * 1000),
  });
};

beforeAll(async () => {
  await h.client!.exec(
    pgliteSchemaDdl([
      users,
      workspaces,
      workspaceMembers,
      podMembers,
      apiKeys,
      grants,
      grantRoles,
      apps,
    ])
  );
  const db = database.db;
  await db.insert(users).values(
    PEOPLE.map((p, i) => ({
      id: p,
      email: `${p}@x`,
      name: `Person ${i}`,
      userType: "human",
    })) as never
  );
  await db.insert(workspaces).values({
    id: POD_ADMIN_SPACE,
    name: "Pod Admin",
    ownerId: OWNER,
    systemSlug: "pod-admin",
    settings: {},
  } as never);
  await db
    .insert(workspaceMembers)
    .values({ workspaceId: POD_ADMIN_SPACE, userId: OWNER, role: "owner" });
  await db.insert(podMembers).values({ userId: OWNER, podRole: "owner" });
  await db.insert(grantRoles).values(
    STORED.map((r) => ({
      id: r.id,
      scope: "pod",
      createdBy: OWNER,
      name: r.name,
      permissions: [...r.permissions],
      workspaceIds: r.ws,
    })) as never
  );
  await db.insert(users).values([
    ...COMPUTERS.map((c, i) => ({
      id: c.id,
      email: `${c.id}@x`,
      name: `Mac ${i}`,
      userType: "agent",
      agentType: "machine",
      createdByUserId: OWNER,
    })),
    ...AGENTS.map((a) => ({
      id: a.id,
      email: `${a.id}@x`,
      name: a.name,
      userType: "agent",
      agentType: a.type,
      createdByUserId: OWNER,
      hostUserId: a.host,
    })),
  ] as never);

  for (const c of COMPUTERS)
    grantTo(c.id, OWNER, { permissions: c.permissions });
  AGENTS.forEach((a, i) => {
    const onBehalfOf = PEOPLE[i % 4]!;
    if (i % 4 === 0)
      // Normal, held as given.
      grantTo(a.id, onBehalfOf, {
        permissions: NORMAL,
        presetId: "agent-read-propose",
      });
    else if (i % 4 === 1)
      // Normal, customised (a part dropped): its computer is read.
      grantTo(a.id, onBehalfOf, {
        permissions: NORMAL.slice(0, NORMAL.length - 3),
        presetId: "agent-read-propose",
      });
    else if (i % 4 === 2)
      // A stored role, held or cut to read.
      grantTo(a.id, onBehalfOf, {
        permissions: i % 8 === 2 ? STORED[i % 3]!.permissions : READ,
        roleId: STORED[i % 3]!.id,
        workspaceIds: STORED[i % 3]!.ws ?? undefined,
      });
    else if (i % 8 === 3)
      // Read-only site, given and held.
      grantTo(a.id, onBehalfOf, {
        permissions: READ,
        presetId: "read-only-site",
      });
    // No lineage: matched by its permissions.
    else grantTo(a.id, onBehalfOf, { permissions: ["*"] });
    // A second key for a few agents.
    if (i % 6 === 0)
      grantTo(a.id, onBehalfOf, {
        permissions: NORMAL,
        presetId: "agent-read-propose",
      });
  });
  // People's own keys: two each, one by value and one from a role.
  for (const p of PEOPLE) {
    grantTo(p, p, { permissions: ["*"] });
    grantTo(p, p, { permissions: READ, presetId: "read-only-site" });
  }
  // Three apps, each with its own agent user and key.
  for (let i = 0; i < 3; i++) {
    const appUser = id(`app-user-${i}`);
    await db.insert(users).values({
      id: appUser,
      email: `${appUser}@x`,
      name: `App ${i}`,
      userType: "agent",
      agentType: "app",
      createdByUserId: OWNER,
    } as never);
    await db.insert(apps).values({
      ownerUserId: OWNER,
      publicId: `app_${id(`app-${i}`)}`,
      name: `App ${i}`,
      agentUserId: appUser,
    } as never);
    grantTo(appUser, OWNER, { permissions: READ, presetId: "read-only-site" });
  }
  await db.insert(apiKeys).values(keyRows as never);
  await db.insert(grants).values(grantRows as never);
}, 300_000);

afterAll(async () => {
  await h.client?.close();
});

interface ProfileNode {
  id: number;
  callFrame: { functionName: string; url: string; lineNumber: number };
  hitCount?: number;
}

describe("listGrantRoleHolders at the founder pod's size", () => {
  it("prints the time, db round trips and top functions by self time", async () => {
    // Warm the module graph and the first query plans; not what is measured.
    await listGrantRoleHolders({ viewerId: OWNER });

    const session = new Session();
    session.connect();
    await session.post("Profiler.enable");
    await session.post("Profiler.start");
    h.roundTrips = 0;
    const t0 = performance.now();
    const r = await listGrantRoleHolders({ viewerId: OWNER });
    const ms = performance.now() - t0;
    const trips = h.roundTrips;
    const { profile } = (await session.post("Profiler.stop")) as {
      profile: { nodes: ProfileNode[]; startTime: number; endTime: number };
    };
    session.disconnect();

    const nodes = profile.nodes;
    const samples = nodes.reduce((s, n) => s + (n.hitCount ?? 0), 0) || 1;
    const perSample = (profile.endTime - profile.startTime) / 1000 / samples;
    const self = new Map<string, number>();
    for (const n of nodes) {
      const f = n.callFrame;
      const key = `${f.functionName || "(anonymous)"} ${f.url.replace(/^.*\/(packages|node_modules)\//, "$1/")}:${f.lineNumber + 1}`;
      self.set(key, (self.get(key) ?? 0) + (n.hitCount ?? 0) * perSample);
    }
    const total = [...self.values()].reduce((a, b) => a + b, 0) || 1;
    const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15);
    const holders = r.roles.reduce((s, x) => s + x.holders.length, 0);
    const byState = r.roles
      .flatMap((x) => x.holders)
      .reduce<Record<string, number>>((m, x) => {
        m[x.state] = (m[x.state] ?? 0) + 1;
        return m;
      }, {});
    const answerHash = createHash("sha256")
      .update(JSON.stringify(r))
      .digest("hex")
      .slice(0, 16);

    console.log(
      [
        "HOLDERS-PROFILE",
        `total_ms=${ms.toFixed(0)} roles=${r.roles.length} holders=${holders} states=${JSON.stringify(byState)}`,
        `db_round_trips=${trips}`,
        `answer_hash=${answerHash}`,
        "top 15 by self time:",
        ...top.map(
          ([k, v]) =>
            `  ${v.toFixed(0).padStart(7)} ms ${((v / total) * 100).toFixed(1).padStart(5)}%  ${k}`
        ),
        "END-HOLDERS-PROFILE",
      ].join("\n")
    );

    // Non-vacuity: a pod's worth of holders, in more than one state.
    // The answer before the normalising cache (devbox ux2-holders-speed).
    // Moved 2 Jan 2027: the "Normal" preset lists the two credential acts that
    // always ask (`AI_ALWAYS_ASKS_1_JAN`), and the answer prints each role's
    // permissions. Who holds what did not move: 48 `holds`, 19 `customised`.
    expect(answerHash).toBe("482acfef026d04a6");
    expect(byState).toEqual({ holds: 48, customised: 19 });
    expect(r.scope).toBe("pod");
    expect(r.canManage).toBe(true);
    expect(holders).toBeGreaterThan(55);
    expect(Object.keys(byState)).toContain("holds");
    expect(Object.keys(byState).length).toBeGreaterThan(1);
  }, 900_000);
});

describe("one holder, two roles", () => {
  it("shows the newest grant's role, then the higher grant id", async () => {
    const db = database.db;
    const agent = id("two-role-agent");
    await db.insert(users).values({
      id: agent,
      email: `${agent}@x`,
      name: "Two roles",
      userType: "agent",
      agentType: "custom",
      createdByUserId: OWNER,
    } as never);
    const [older, newer] = ["two-role-a", "two-role-b"].map(id);
    await db.insert(apiKeys).values(
      [older!, newer!].map((keyId) => ({
        id: keyId,
        userId: agent,
        keyName: keyId,
        keyPrefix: "synap_hub_live_",
        keyHash: "x",
        isActive: true,
      })) as never
    );
    const grantId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const give = (n: number, apiKeyId: string, presetId: string, at: number) =>
      db.insert(grants).values({
        id: grantId(n),
        apiKeyId,
        principalUserId: agent,
        onBehalfOf: OWNER,
        permissions: [...READ],
        presetId,
        createdBy: OWNER,
        createdAt: new Date(Date.UTC(2026, 0, at)),
      } as never);
    const rolesOfAgent = async () =>
      (await listGrantRoleHolders({ viewerId: OWNER })).roles
        .filter((r) => r.holders.some((x) => x.id === agent))
        .map((r) => r.roleId);

    // The older grant is stored first: the order a plain read returns them.
    await give(1, older!, "agent-read-propose", 1);
    await give(2, newer!, "read-only-site", 2);
    expect(await rolesOfAgent()).toEqual(["read-only-site"]);

    // Given at the same instant: the higher grant id.
    await h.client!.query(
      `update grants set created_at = now() where principal_user_id = $1`,
      [agent]
    );
    expect(await rolesOfAgent()).toEqual(["read-only-site"]);
    await h.client!.query(`update grants set id = $1 where id = $2`, [
      grantId(3),
      grantId(1),
    ]);
    expect(await rolesOfAgent()).toEqual(["agent-read-propose"]);
  });
});
