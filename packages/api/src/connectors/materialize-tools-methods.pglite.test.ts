/**
 * A refresh of the connections never re-applies an INSTALLED package, on a real
 * Postgres (PGlite, `tools` created from its drizzle definition).
 *
 * The defect: a tool with ways to connect keeps its verbs on its anchor and its
 * credentialRef on a way row. Both callers read the way row's empty verb list,
 * took the package for "not installed", and applied the catalog's newest version
 * at each refresh: an update landed with nobody approving it.
 *
 * Stubbed: the catalog (one `spotify` package) and the governed apply (the
 * assertion target).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
  applies: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const mocked = { ...(await importOriginal<Record<string, unknown>>()) };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});

const definition = {
  key: "spotify",
  name: "spotify",
  skills: [],
  tools: [
    {
      name: "spotify",
      kind: "provider",
      methods: [{ key: "synap_app", credentialRef: "nango://spotify" }],
    },
  ],
};
vi.mock("../services/capabilities/cp-template-client.js", () => ({
  fetchCPCapabilityTemplate: async () => definition,
  fetchCPCapabilityTemplates: async () => [
    { key: "spotify", name: "spotify", definition },
  ],
}));
vi.mock("../services/capabilities/create-from-definition.js", () => ({
  createCapabilityFromDefinition: async () => {
    holder.applies += 1;
    return { created: { container: null }, proposals: [] };
  },
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { proposals, tools } from "@synap/database/schema";
import {
  installedProviderRefs,
  materializeConnectorTools,
  type MaterializableConnector,
} from "./materialize-tools.js";
import type { Context } from "../types/context.js";

const REF = "nango://spotify";
const ctx = { userId: "user-1", authenticated: true } as unknown as Context;
const connector: MaterializableConnector = {
  listConnectionsResult: async () => ({
    ok: true as const,
    connections: [{ provider: "spotify", connectionId: "conn-1" }],
  }),
  listIntegrationsResult: async () => ({ ok: true as const, integrations: [] }),
};

/** Columns only: these reads need no default, key or constraint. */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    const type = c.getSQLType();
    const plain = /vector/.test(type) || c.columnType === "PgEnumColumn";
    return `"${c.name}" ${plain ? "text" : type}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}

let client: PGlite;

beforeEach(async () => {
  holder.applies = 0;
  client = new PGlite();
  for (const table of [tools, proposals])
    await client.exec(ddlFor(table as unknown as PgTable));
  holder.db = drizzle(client);
});

/** The anchor holds the verbs, the way row the credentialRef. */
async function seedMethodTool(verbs: unknown[]): Promise<void> {
  const anchorId = randomUUID();
  await client.query(
    `insert into tools (id, name, capabilities) values ($1, 'spotify', $2::jsonb)`,
    [anchorId, JSON.stringify(verbs)]
  );
  await client.query(
    `insert into tools (id, name, credential_ref, method_of, capabilities)
     values ($1, 'spotify:synap_app', $2, $3, '[]'::jsonb)`,
    [randomUUID(), REF, anchorId]
  );
}

describe("a refresh keeps the installed version of a tool with ways to connect", () => {
  it("does not apply the package again when its anchor carries verbs", async () => {
    await seedMethodTool([{ id: "spotify_list_playlists" }]);
    const result = await materializeConnectorTools(ctx, connector);
    expect(holder.applies).toBe(0);
    expect(result.applied).toEqual([]);
    expect(result.synced).toBe(1);
  });

  it("names it installed, so the connections list does not materialize it", async () => {
    await seedMethodTool([{ id: "spotify_list_playlists" }]);
    expect(await installedProviderRefs([REF, "nango://notion"])).toEqual(
      new Set([REF])
    );
  });

  it("still applies it when the anchor carries no verb yet", async () => {
    await seedMethodTool([]);
    expect(await installedProviderRefs([REF])).toEqual(new Set());
    const result = await materializeConnectorTools(ctx, connector);
    expect(holder.applies).toBe(1);
    expect(result.applied).toEqual(["spotify"]);
  });

  it("a tool without ways to connect is still read from its own row", async () => {
    await client.query(
      `insert into tools (id, name, credential_ref, capabilities)
       values ($1, 'Spotify', $2, '[{"id":"v"}]'::jsonb)`,
      [randomUUID(), REF]
    );
    await materializeConnectorTools(ctx, connector);
    expect(holder.applies).toBe(0);
    expect(await installedProviderRefs([REF])).toEqual(new Set([REF]));
  });
});
