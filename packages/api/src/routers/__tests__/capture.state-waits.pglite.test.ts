/**
 * A lead captured with a state that only a waiting update adds keeps its kind.
 *
 * Capture salvages a refused typed capture by checking the TYPE of the error
 * the entity door threw (`cause instanceof PropertyValidationError`) and
 * retrying the same kind with its properties dropped; any other error sends
 * the capture to the plain `note` kind. The door now adds a sentence ("an
 * update of this space adds this state") to that error: it must stay the same
 * error object, or a refused lead is saved as a plain note.
 *
 * Driven through the REAL `capture.thought` and the REAL error door
 * (`errorCatchingMiddleware`, with the lookup's answer stubbed). Stubbed: the
 * intelligence service (it classifies the text as a lead with the state), and
 * the entity door's write (first call refused with the typed error the
 * database layer throws, the retry accepted), recording each call.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  creates: [] as Array<{ profileSlug: string; properties: unknown }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  const profile = (slug: string) => ({
    id: `p-${slug}`,
    slug,
    displayName: slug,
    profileKind: "kind",
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    // A short body stays inline: the body store is not under test.
    EntityBodyService: class {
      async setBody(input: { text: string }) {
        return { inlineContent: input.text };
      }
    },
    ProfileResolutionService: class {
      async getAccessibleProfiles() {
        return [profile("note"), profile("lead")];
      }
      async getEffectiveLifecycles() {
        return new Map();
      }
      async getEffectiveProperties() {
        return [];
      }
      async getEntityScope() {
        return "pod";
      }
    },
  };
});
vi.mock("../../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: async () => ({
    client: {
      structure: async () => ({
        entities: [
          {
            profileSlug: "lead",
            title: "Booked lead",
            properties: { stage: "booked" },
            confidence: 1,
          },
        ],
      }),
    },
  }),
}));
vi.mock("../../services/package-updates/state-waits.js", () => ({
  STATE_WAITS_FOR_UPDATE: "STATE_WAITS_FOR_UPDATE",
  stateWaitsHint: async () => ({
    sentence: "An update of this space adds this state.",
  }),
}));
vi.mock("../entities.js", async () => {
  const { z } = await import("zod");
  const { t } = await import("../../init-trpc.js");
  const { errorCatchingMiddleware } = await import("../../trpc.js");
  const { PropertyValidationError } = await import("@synap/database");
  return {
    entitiesRouter: t.router({
      create: t.procedure
        .use(errorCatchingMiddleware)
        .input(z.any())
        .mutation(({ input }) => {
          h.creates.push({
            profileSlug: input.profileSlug,
            properties: input.properties,
          });
          // The refused write: the typed error the database layer throws.
          if (input.profileSlug === "lead" && input.properties?.stage) {
            const e = new PropertyValidationError(
              [
                {
                  field: "property_0",
                  message:
                    "Property 'stage': Value 'booked' not in enum: lead, won",
                },
              ],
              "p-lead",
              [{ field: "stage", rejected: ["booked"] }],
              "0bbbbbbb-0000-4000-8000-000000000002"
            );
            throw e;
          }
          return { id: randomUUID() };
        }),
    }),
  };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";

const { captureRouter } = await import("../capture.js");

const USER = randomUUID();
const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    return `"${c.name}" ${type}${key}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of tables) await h.client!.exec(ddlFor(t));
  await h.client!.query(
    `insert into users (id, email, user_type) values ($1,'me@x','human')`,
    [USER]
  );
}, 120_000);

describe("capture of a lead with a state that waits", () => {
  it("keeps the kind (properties dropped) and is not saved as a plain note", async () => {
    const caller = captureRouter.createCaller({
      authenticated: true,
      userId: USER,
      workspaceId: null,
      sessionId: null,
      agentUserId: null,
    } as never);
    const out = (await caller.thought({
      content: "Booked a meeting with Acme, moving them to booked",
    })) as {
      profileSlug: string;
      propertiesDropped?: true;
      degradedFrom?: string;
    };

    expect(out.profileSlug).toBe("lead");
    expect(out.propertiesDropped).toBe(true);
    expect(out.degradedFrom).toBeUndefined();
    expect(h.creates.map((c) => c.profileSlug)).toEqual(["lead", "lead"]);
    expect(h.creates.map((c) => c.profileSlug)).not.toContain("note");
  });
});
