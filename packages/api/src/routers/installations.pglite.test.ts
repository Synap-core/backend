/**
 * `installations.*` through the REAL rules on PGlite: the step-up gate and
 * the presence mode, `requestInstallation`, the roster and the owner floor
 * (only the permission gate's answer and the catalog are stubbed). Pins:
 *
 *   - founder, 6 Dec 2026: installing or updating from pod admin needs a
 *     proof of presence. On a pod in `enforce` (the default), a signed-in
 *     pod-admin session with no proof is refused BY THE GATE (its refusal
 *     names this call, `action:installations.request:<digest>`, so the
 *     person is offered the passkey for exactly it). A pod-admin session's
 *     fresh sign-in is no step-up here;
 *   - checking or removing (`installations.maintain`) needs no proof;
 *   - "Installs from the pod" off: refused by the real service, with why;
 *   - another person's computer: not found; an agent's session: refused;
 *   - another person's installations: never in `list` or `forCapability`.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  class EventRepository {
    async append(e: unknown) {
      return e;
    }
  }
  return { ...actual, db, getDb: async () => db, EventRepository };
});
vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
// The proof-factor hint of the refusal reads Kratos: none here.
vi.mock("@synap/auth", () => ({
  kratosAdmin: {
    getIdentity: async () => ({ data: { credentials: {} } }),
    listIdentitySessions: async () => ({ data: [] }),
    disableSession: async () => undefined,
  },
}));
// The person's own ask applies (the permission engine has its own suites).
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
// Synap's catalog: empty (the capability under test is on the pod).
vi.mock("../services/capabilities/marketplace-install.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  lookupCatalogEntry: async () => null,
  resolveCatalogDefinition: async () => null,
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { PRESENCE_REQUIRED } from "@synap-core/types/presence";
import { writePresenceMode } from "../services/presence/mode.js";
import { definitionDigestOf } from "../services/installations/install-consent.js";
import { router } from "../trpc.js";
import { installationsRouter } from "./installations.js";
import { HOST_RUNNER_KEYS_SQL } from "../__tests__/host-runner-keys.js";

/**
 * Mounted as the pod mounts it, so each call's path is `installations.<proc>`:
 * the step-up gate reads `SENSITIVE_ACTIONS` by that full path (a caller of
 * the bare router would name it `request`, and no gate would run).
 */
const served = router({ installations: installationsRouter });

const here = dirname(fileURLToPath(import.meta.url));
const RECORDER = JSON.parse(
  readFileSync(
    resolve(
      here,
      "../../../types/src/capability-manifest/__fixtures__/screen-recorder.computer.json"
    ),
    "utf8"
  )
) as Record<string, unknown>;
const KEY = "screen-recorder";
const DIGEST = definitionDigestOf(RECORDER);

const PERSON = randomUUID();
const STRANGER = randomUUID();
const MAC = randomUUID();
const STRANGER_MAC = randomUUID();
const AGENT = randomUUID();

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const signedIn = (userId: string) =>
  served.createCaller({
    authenticated: true,
    userId,
    session: { id: "s" },
  } as never).installations;

/** An agent's session: the person's id, acting agent set. */
const agentSession = () =>
  served.createCaller({
    authenticated: true,
    userId: PERSON,
    agentUserId: AGENT,
    session: { id: "s" },
  } as never).installations;

const install = {
  capabilityKey: KEY,
  computerId: MAC,
  action: "install" as const,
  definitionDigest: DIGEST,
  settings: { storage: "~/Recordings" },
};

const meta = (hostsServices: boolean) =>
  JSON.stringify({ platform: "darwin", arch: "arm64", hostsServices });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `INSERT INTO users (id, email, name, user_type, agent_type, created_by_user_id, host_user_id, agent_metadata) VALUES
      ($1, 'a@x', 'person', 'human', NULL, NULL, NULL, '{}'::jsonb),
      ($2, 's@x', 'stranger', 'human', NULL, NULL, NULL, '{}'::jsonb),
      ($3, 'm@x', 'Mac', 'agent', 'machine', $1, NULL, $6::jsonb),
      ($4, 'sm@x', 'Stranger Mac', 'agent', 'machine', $2, NULL, $7::jsonb),
      ($5, 'c@x', 'Claude Code', 'agent', 'claude-code', $1, $3, '{}'::jsonb)`,
    [PERSON, STRANGER, MAC, STRANGER_MAC, AGENT, meta(false), meta(true)]
  );
  // A pod-wide row is read by a person with a seat (`podReaderWhere`).
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member'), (gen_random_uuid(), $2, 'member')`,
    [PERSON, STRANGER]
  );
  await q(HOST_RUNNER_KEYS_SQL);
  await q(
    `INSERT INTO capabilities (id, name, template_key, created_by, metadata) VALUES ($1, 'Synap Recorder', $2, $3, $4::jsonb)`,
    [randomUUID(), KEY, PERSON, JSON.stringify({ computer: RECORDER })]
  );
  // The stranger's own installation of it, on their own computer.
  await q(
    `INSERT INTO installations (user_id, kind, capability_key, machine_user_id, status, desired_state, manifest, settings)
     VALUES ($1, 'tool', $2, $3, 'installed', 'installed', $4::jsonb, '{}'::jsonb)`,
    [STRANGER, KEY, STRANGER_MAC, JSON.stringify(RECORDER)]
  );
}, 60_000);

describe("installations.request — a proof of presence (founder, 6 Dec 2026)", () => {
  // The pod runs `enforce` by default (no stored setting).
  it("a pod-admin session with no proof is refused by the gate, naming this call", async () => {
    const err = await signedIn(PERSON)
      .request(install)
      .then(
        () => null,
        (e: unknown) => e
      );
    expect(err).toMatchObject({ code: "FORBIDDEN" });
    const cause = (
      err as { cause?: { reasonCode?: string; proposalId?: string } }
    ).cause;
    expect(cause?.reasonCode).toBe(PRESENCE_REQUIRED);
    // The gate's subject (what the passkey challenge names), not the
    // handler's "no pass" refusal: the step-up ran for THIS call.
    expect(cause?.proposalId).toMatch(
      /^action:installations\.request:[0-9a-f]{64}$/
    );
    // Nothing was recorded.
    expect(
      await q(`SELECT id FROM installations WHERE machine_user_id = $1`, [MAC])
    ).toEqual([]);
  });

  it("checking or removing needs no proof (everyday)", async () => {
    const out = await signedIn(PERSON).maintain({
      capabilityKey: KEY,
      computerId: MAC,
      action: "verify",
    });
    // Answered by the real service (nothing is installed to check), not refused by the gate.
    expect(out).toMatchObject({ status: "refused", code: "NOT_INSTALLED" });
  });
});

describe("installations.* — the real rules (report mode: the proof is recorded missing, not asked)", () => {
  beforeAll(async () => {
    await writePresenceMode({ mode: "report", changedBy: PERSON });
  });

  it('"Installs from the pod" off: refused by the service, with why', async () => {
    const out = await signedIn(PERSON).request(install);
    expect(out).toMatchObject({
      status: "refused",
      code: "CANNOT_INSTALL",
      reason: "INSTALLS_FROM_POD_OFF",
      addedToPod: false,
    });
    expect((out as { error: string }).error).toMatch(/Installs from the pod/);
  });

  it("a definition other than the one the card showed is refused", async () => {
    const out = await signedIn(PERSON).request({
      ...install,
      definitionDigest: "0".repeat(64),
    });
    expect(out).toMatchObject({
      status: "refused",
      code: "DEFINITION_CHANGED",
    });
  });

  it("another person's computer is not found", async () => {
    await expect(
      signedIn(PERSON).request({ ...install, computerId: STRANGER_MAC })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      signedIn(PERSON).maintain({
        capabilityKey: KEY,
        computerId: STRANGER_MAC,
        action: "remove",
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("an agent's session is refused on both writes", async () => {
    await expect(agentSession().request(install)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      agentSession().maintain({
        capabilityKey: KEY,
        computerId: MAC,
        action: "verify",
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("another person's installations never show", async () => {
    expect(await signedIn(PERSON).list({ computerId: STRANGER_MAC })).toEqual(
      []
    );
    expect(await signedIn(PERSON).list({})).toEqual([]);
    const out = await signedIn(PERSON).forCapability({ capabilityKey: KEY });
    expect(out?.installations).toEqual([]);
    expect(out?.computers.map((c) => c.id)).toEqual([MAC]);
    // The stranger sees their own, named as the pod lists the capability.
    expect(await signedIn(STRANGER).list({})).toEqual([
      expect.objectContaining({
        computerId: STRANGER_MAC,
        capabilityName: "Synap Recorder",
      }),
    ]);
  });

  it("forCapability: the name on the pod, the digest the card sends back, os per computer", async () => {
    const out = await signedIn(PERSON).forCapability({ capabilityKey: KEY });
    expect(out).toMatchObject({
      name: "Synap Recorder",
      onPod: true,
      definitionDigest: DIGEST,
    });
    expect(out?.computers[0]).toMatchObject({
      os: "darwin",
      canInstall: false,
    });
  });
});
