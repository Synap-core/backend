/**
 * WHOEVER ACTS FOR A PERSON acts only while that person holds access to the
 * pod: their own key, their agent's (linked to them, or held in its own name),
 * an app's agent. Asked when the key is used, at the one place that looks a key
 * up, so every door answers the same. The key itself is left alone, and works
 * again once its person is back.
 *
 * Real on PGlite: the key lookup (with its cache), the memberships, the key's
 * identity and grant, and each door. Only the database handle is replaced.
 *
 * An AI turn's delegation is `_middleware/turn-rights.pglite.test.ts`'s; a
 * realtime key, `packages/realtime`'s `api-key-auth.pglite.test.ts`; webhooks
 * and automations, `packages/jobs`.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, randomBytes, randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { OpenAPIHono } from "@hono/zod-openapi";
import { Hono } from "hono";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { router } from "../trpc.js";
import { apiKeyProcedure } from "../middleware/api-key-auth.js";
import { externalApiKeyAuth } from "../routers/external/middleware.js";
import { hubAuthMiddleware } from "../routers/hub-protocol/_middleware/auth.js";
import { registerAuthRoutes } from "../routers/hub-protocol/rest/auth.js";
import { registerSetupRoutes } from "../routers/hub-protocol/rest/setup.js";
import { mcpHttpApp } from "../routers/mcp/http-handler.js";
import { apiKeyService } from "../services/api-keys.js";
import { describeKeyForHolder } from "../services/key-holder-state.js";
import { NO_ACCESS_MESSAGE } from "../utils/auth-error.js";
import {
  GUEST_REFUSED_MESSAGE,
  refuseGuestSession,
} from "./guest-containment.js";
import { podAccessOf } from "./pod-access.js";

const PERSON = randomUUID();
const AGENT = randomUUID(); // the person's
const APP_AGENT = randomUUID(); // an app's, connected by the person
const NOBODYS = randomUUID(); // an agent nobody owns
const GUEST = randomUUID();
const OUTSIDE = randomUUID(); // an outside user of the person's integration
const SPACE = randomUUID();
const PROJECT = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const held: Array<{ id: string; secret: string }> = [];
/** A live key with full access, held by `holder` for `linked`. */
async function key(
  holder: string,
  linked: string | null = null,
  type = "user_pat",
  parent: string | null = null
): Promise<string> {
  const id = randomUUID();
  const secret = `synap_user_${randomBytes(24).toString("hex")}`;
  await q(
    `insert into api_keys (id, user_id, linked_user_id, key_name, key_prefix, key_hash,
       key_lookup_hash, key_type, parent_key_id, scope, is_active, usage_count, created_at)
     values ($1,$2,$3,'k','synap_user_',$4,$5,$6,$7,
       '{hub-protocol.read,hub-protocol.write,mcp.read}',true,0,now())`,
    [
      id,
      holder,
      linked,
      `hash-${id}`,
      createHash("sha256").update(secret).digest("hex"),
      type,
      parent,
    ]
  );
  await q(
    `insert into grants (id, api_key_id, principal_user_id, on_behalf_of, permissions, created_by, created_at)
     values ($1,$2,$3,$4,'{*}',$4,now())`,
    [randomUUID(), id, holder, linked ?? holder]
  );
  held.push({ id, secret });
  return secret;
}

const joins = (person: string) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'viewer')`,
    [randomUUID(), SPACE, person]
  );
/** Their last seat goes, by whichever door. */
const leaves = (person: string) =>
  q(`delete from workspace_members where user_id = $1`, [person]);

const hub = new Hono();
hub.use("/api/hub/*", hubAuthMiddleware as never);
hub.all("/api/hub/*", (c) => c.json({ ok: true }));
/** The two doors that read a key themselves, outside hub auth. */
const keyOnly = new OpenAPIHono();
registerAuthRoutes(keyOnly as never);
registerSetupRoutes(keyOnly as never);
const external = new Hono();
external.use("*", externalApiKeyAuth("hub-protocol.read") as never);
external.get("/", (c) => c.json({ ok: true }));
/** A door a person's own session opens, reads and writes. */
const own = new Hono();
own.use("*", async (c, next) => {
  c.set("userId" as never, c.req.header("x-person") as never);
  return next();
});
own.use("*", refuseGuestSession);
own.all("/", (c) => c.json({ ok: true }));
const trpc = router({ ping: apiKeyProcedure.query(() => "ok") });

const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });
const DOORS: Record<string, (secret: string) => Promise<string>> = {
  "the Hub": async (secret) => {
    const res = await hub.request("/api/hub/entities", {
      headers: bearer(secret),
    });
    const body = (await res.json()) as { reason?: string };
    return res.status === 200 ? "in" : `${res.status} ${body.reason}`;
  },
  MCP: async (secret) => {
    const res = await mcpHttpApp.request("/", {
      method: "POST",
      headers: {
        ...bearer(secret),
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    const body = (await res.json()) as { error?: { message: string } };
    return body.error?.message ?? "in";
  },
  "the external API": async (secret) => {
    const res = await external.request("/", { headers: bearer(secret) });
    return res.status === 200 ? "in" : String(res.status);
  },
  tRPC: (secret) =>
    trpc
      .createCaller({
        req: new Request("http://pod.test/trpc", { headers: bearer(secret) }),
      } as never)
      .ping()
      .then(
        () => "in",
        (err: { code?: string }) => String(err.code)
      ),
};
const REFUSED: Record<string, string> = {
  "the Hub": "401 no_access",
  MCP: NO_ACCESS_MESSAGE,
  "the external API": "401",
  tRPC: "UNAUTHORIZED",
};
/** What each door answers this key. */
const answers = async (secret: string) => {
  const out: Record<string, string> = {};
  for (const [door, ask] of Object.entries(DOORS))
    out[door] = await ask(secret);
  return out;
};
const IN = Object.fromEntries(Object.keys(DOORS).map((door) => [door, "in"]));

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [PERSON, GUEST, OUTSIDE])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
  for (const [id, type, owner] of [
    [AGENT, "claude-code", PERSON],
    [APP_AGENT, `app_${randomBytes(8).toString("hex")}`, PERSON],
    [NOBODYS, "capture", null],
  ])
    await q(
      `insert into users (id, email, user_type, agent_type, created_by_user_id) values ($1,$2,'agent',$3,$4)`,
      [id, `${id}@agent.test`, type, owner]
    );
  // Open to the whole pod: it is not the space's own door that refuses.
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Team',$2,'{"workspaceVisibility":"pod_visible"}'::jsonb)`,
    [SPACE, randomUUID()]
  );
  await q(
    `insert into projects (id, name, workspace_id, status) values ($1,'Shared',$2,'active')`,
    [PROJECT, SPACE]
  );
  await q(
    `insert into project_members (project_id, user_id, role) values ($1,$2,'guest')`,
    [PROJECT, GUEST]
  );
}, 120_000);

beforeEach(async () => {
  held.length = 0;
  await leaves(PERSON);
  await joins(PERSON);
});

describe("a key acts for its person only while they hold access to the pod", () => {
  it.each([
    ["the person's own key", PERSON, null],
    ["their agent's key", AGENT, PERSON],
    ["a key their agent holds in its own name", AGENT, null],
    ["the key of an app they connected", APP_AGENT, PERSON],
  ])("%s, at every door", async (_who, holder, linked) => {
    const secret = await key(holder, linked);
    expect(await answers(secret)).toEqual(IN);

    // The key was just used, so its lookup is cached: that changes nothing.
    await leaves(PERSON);
    expect(await answers(secret)).toEqual(REFUSED);

    // Nothing was taken from the key, and it works again once they are back.
    const { rows } = await q(
      `select is_active, revoked_at from api_keys where id = $1`,
      [held[0]!.id]
    );
    expect(rows).toEqual([{ is_active: true, revoked_at: null }]);
    await joins(PERSON);
    expect(await answers(secret)).toEqual(IN);
  });

  it("at the next use, not when the 30 s memory of the key's lookup ends", async () => {
    const secret = await key(PERSON);
    const status = async () =>
      (await apiKeyService.getApiKeyStatus(secret)).status;
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    try {
      expect(await status()).toBe("valid");
      // The lookup IS remembered: a row switched off by hand is not seen yet.
      await q(`update api_keys set is_active = false`);
      expect(await status()).toBe("valid");
      await q(`update api_keys set is_active = true`);

      await leaves(PERSON);
      expect(await status()).toBe("no_access"); // still remembered
      vi.setSystemTime(start + 31_000);
      expect(await status()).toBe("no_access"); // looked up again
      await joins(PERSON);
      expect(await status()).toBe("valid");
    } finally {
      vi.useRealTimers();
    }
  });

  it("its holder is told why", async () => {
    const secret = await key(PERSON);
    const state = async () =>
      (await describeKeyForHolder(secret, "http://pod.test/")).state;
    expect(await state()).toBe("active");
    await leaves(PERSON);
    expect(await state()).toBe("no_access");
  });

  it("the two doors open to a key alone: one says why, one refuses", async () => {
    const secret = await key(AGENT, PERSON);
    const { id } = held[0]!;
    const ask = async (path: string) => {
      const res = await keyOnly.request(path, { headers: bearer(secret) });
      return [res.status, await res.json()];
    };
    const state = "/auth/key-state";
    const pending = `/setup/agent/pending/${id}`;
    expect(await ask(state)).toMatchObject([200, { state: "active" }]);
    expect(await ask(pending)).toEqual([200, { status: "active" }]);

    await leaves(PERSON);
    // What the key itself is, and nothing of the person or the pod.
    expect(await ask(state)).toEqual([
      200,
      {
        state: "no_access",
        keyId: id,
        keyIdPrefix: id.slice(0, 8),
        agentType: "claude-code",
        instanceId: null,
        instanceLabel: null,
        createdAt: expect.any(String),
        expiresAt: null,
      },
    ]);
    expect(await ask(pending)).toEqual([401, { error: "Unauthorized" }]);
  });

  it("the AI service's own key, for a person it names", async () => {
    const secret = await key("system", null, "is_internal");
    const asked = async () => {
      const res = await hub.request("/api/hub/entities", {
        headers: { ...bearer(secret), "x-delegated-operator-id": PERSON },
      });
      return [res.status, ((await res.json()) as { reason?: string }).reason];
    };
    expect(await asked()).toEqual([200, undefined]);
    await leaves(PERSON);
    expect(await asked()).toEqual([401, "no_access"]);
  });

  it("an outside user's key lasts as long as the person whose integration it is", async () => {
    await key(PERSON);
    // The outside user holds no seat of their own.
    const secret = await key(OUTSIDE, null, "user_pat", held[0]!.id);
    expect(await answers(secret)).toEqual(IN);
    await leaves(PERSON);
    expect(await answers(secret)).toEqual(REFUSED);
  });

  it("a pod invite alone is access, a recorded removal is not", async () => {
    const secret = await key(PERSON);
    await leaves(PERSON);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), PERSON]
    );
    try {
      expect(await answers(secret)).toEqual(IN);
      await q(`update pod_members set removed_at = now() where user_id = $1`, [
        PERSON,
      ]);
      expect(await answers(secret)).toEqual(REFUSED);
    } finally {
      await q(`delete from pod_members where user_id = $1`, [PERSON]);
    }
  });
});

describe("somebody with a place that is not a live seat is in, by key and by session", () => {
  const person = async () => {
    const id = randomUUID();
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
    return id;
  };
  const space = async (owner: string, over: string, slug: string | null) => {
    const id = randomUUID();
    await q(
      `insert into workspaces (id, name, owner_id, settings, system_slug, archived_at)
       values ($1,'S',$2,'{}'::jsonb,$3,${over})`,
      [id, owner, slug]
    );
    return id;
  };
  const PLACES: Array<[string, (id: string) => Promise<unknown>]> = [
    [
      "the owner the Pod Admin space names, with no seat there",
      (id) => space(id, "null", "pod-admin"),
    ],
    [
      "a member of an archived space",
      async (id) =>
        q(
          `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'viewer')`,
          [randomUUID(), await space(randomUUID(), "now()", null), id]
        ),
    ],
    [
      "a member of a project that is not active",
      async (id) => {
        const project = randomUUID();
        await q(
          `insert into projects (id, name, status) values ($1,'Done','completed')`,
          [project]
        );
        return q(
          `insert into project_members (project_id, user_id, role) values ($1,$2,'viewer')`,
          [project, id]
        );
      },
    ],
  ];

  it.each(PLACES)("%s", async (_who, give) => {
    const id = await person();
    const secret = await key(id);
    const session = async () => {
      const statuses: number[] = [];
      for (const method of ["GET", "POST"])
        statuses.push(
          (await own.request("/", { method, headers: { "x-person": id } }))
            .status
        );
      return [await podAccessOf(id), ...statuses];
    };
    // CONTROL: with no place at all, out.
    expect(await answers(secret)).toEqual(REFUSED);
    expect(await session()).toEqual(["none", 200, 403]);

    await give(id);
    expect(await answers(secret)).toEqual(IN);
    expect(await session()).toEqual(["member", 200, 200]);
  });
});

describe("what the question leaves as it was", () => {
  it("an agent nobody owns is the pod's own", async () => {
    const status = await apiKeyService.getApiKeyStatus(await key(NOBODYS));
    expect(status.status).toBe("valid");
  });

  it("a guest's key meets the guest refusal, in its own words", async () => {
    const res = await hub.request("/api/hub/entities", {
      headers: bearer(await key(GUEST)),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: GUEST_REFUSED_MESSAGE });
  });

  it("a revoked key of somebody who left is a revoked key", async () => {
    const secret = await key(PERSON);
    await q(
      `update api_keys set is_active = false, revoked_at = now() where id = $1`,
      [held[0]!.id]
    );
    await leaves(PERSON);
    const status = await apiKeyService.getApiKeyStatus(secret);
    expect(status.status).toBe("revoked");
  });
});

it("a failed read of the person's access is an error, never a yes", async () => {
  const secret = await key(PERSON);
  await q(`alter table workspace_members rename to workspace_members_away`);
  try {
    await expect(apiKeyService.validateApiKey(secret)).rejects.toThrow();
  } finally {
    await q(`alter table workspace_members_away rename to workspace_members`);
  }
});
