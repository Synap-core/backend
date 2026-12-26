/**
 * PATCH /entities/:id to a state that only a waiting update of the space adds,
 * over the REAL Hub REST router and the REAL tRPC error door
 * (`errorCatchingMiddleware`, where a refusal becomes an answer) and the REAL
 * lookup (`stateWaitsHint`: who may see what, which options the update adds).
 * Stubbed: the entity write itself (it throws the typed refusal the database
 * layer throws), the database reads, the engine's dry run, and the space's
 * membership.
 *
 * Rows: someone who may accept it gets the link; another member is told to
 * ask a pod admin; a value nobody adds reads as ever. Every row carries the
 * machine code in the BODY (and the old fields stay), except the plain one.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "0aaaaaaa-0000-4000-8000-000000000001";
const WS = "0bbbbbbb-0000-4000-8000-000000000002";
const ENTITY = "0ccccccc-0000-4000-8000-000000000003";

const h = vi.hoisted(() => ({
  role: "editor" as string | undefined,
  admin: false,
  rows: [] as unknown[][],
  /** What the update page lists for the space under test. */
  offered: true as boolean,
  ws: "",
  added: [{ key: "booked", label: "Meeting booked" }] as Array<{
    key: string;
    label: string;
  }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      query: {
        entities: {
          findFirst: async () => ({ id: ENTITY, workspaceId: WS }),
        },
      },
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => h.rows.shift() ?? [] }),
        }),
      }),
    },
    readTemplateState: () => ({ slug: "crm" }),
    reconcileWorkspaceFromDefinition: async () => ({
      properties: {
        enumsUpdated: [{ profile: "lead", slug: "stage", added: h.added }],
      },
    }),
  };
});
vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getWorkspaceRole: async () => h.role,
  isPodAdmin: async () => h.admin,
}));
// Who can accept: an admin writes in this space and no one else is needed.
vi.mock("../../../services/package-updates/space-writers.js", () => ({
  spacesWritableBy: async (_users: string[], ids: string[]) => new Set(ids),
  waitsForOf: async () => new Map(),
}));
vi.mock("../../../services/package-updates/standing.js", () => {
  const list = async () => [
    {
      kind: "workspace",
      slug: "crm",
      hasUpdate: h.offered,
      workspaceIds: [h.ws],
    },
  ];
  return { listSpacePackages: list, listInstalledPackages: list };
});
vi.mock("../../../services/template-apply/template-items.js", async (io) => ({
  ...(await io<Record<string, unknown>>()),
  templateLayersFor: async () => ({ layerOne: {}, layerTwo: {} }),
  readTemplateItems: async () => ({
    names: [],
    left: [],
    settled: [],
    moves: [],
    removed: [],
    doubles: [],
    unread: null,
  }),
}));

const typed = vi.hoisted(() => ({ refusal: null as unknown }));
vi.mock("./_shared.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./_shared.js")>();
  return {
    ...actual,
    verifyWorkspaceReadAccess: async () => true,
    getCaller: async () => {
      const { t } = await import("../../../init-trpc.js");
      const { errorCatchingMiddleware } = await import("../../../trpc.js");
      const router = t.router({
        updateEntity: t.procedure.use(errorCatchingMiddleware).mutation(() => {
          throw typed.refusal;
        }),
      });
      return { entities: router.createCaller({ userId: USER } as never) };
    },
  };
});

const { registerEntitiesRoutes } = await import("./entities.js");
const { stateWaitsCodeMiddleware } =
  await import("../_middleware/state-waits-code.js");
const { PropertyValidationError } = await import("@synap/database");

const PLAIN =
  "Property validation failed: Property 'stage': Value 'booked' not in enum: lead, won";

function makeApp() {
  const app = new OpenAPIHono();
  app.use("*", stateWaitsCodeMiddleware);
  app.use("*", async (c, next) => {
    c.set("userId" as never, USER as never);
    c.set("scopes" as never, ["hub-protocol.write"] as never);
    await next();
  });
  registerEntitiesRoutes(app as never);
  return app;
}

async function patch(value: string) {
  h.ws = randomUUID();
  typed.refusal = (() => {
    const e = new PropertyValidationError(
      [
        {
          field: "property_0",
          message: `Property 'stage': Value '${value}' not in enum: lead, won`,
        },
      ],
      "p-lead",
      [{ field: "stage", rejected: [value] }],
      h.ws
    );
    e.message = `Property validation failed: Property 'stage': Value '${value}' not in enum: lead, won`;
    return e;
  })();
  const res = await makeApp().request(`/entities/${ENTITY}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ metadata: { stage: value } }),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

// db.select reads, in order: the lookup's profile slug, then the space's row.
const reads = () => [
  [{ slug: "lead" }],
  [{ settings: {}, packageSlug: "crm" }],
];

beforeEach(() => {
  h.role = "editor";
  h.admin = false;
  h.rows = reads();
  h.added = [{ key: "booked", label: "Meeting booked" }];
  h.offered = true;
  typed.refusal = null;
});

describe("PATCH /entities/:id to a state a waiting update adds", () => {
  it("someone who may accept it gets the link and the code", async () => {
    h.admin = true;
    const { status, body } = await patch("booked");
    expect(status).toBe(400);
    expect(body.error).toBe(
      `${PLAIN}. An update of this space adds this state. Accept it first: /open/update/crm`
    );
    expect(body).toMatchObject({
      reasonCode: "STATE_WAITS_FOR_UPDATE",
      code: "STATE_WAITS_FOR_UPDATE",
      reviewUrl: "/open/update/crm",
    });
  });

  it("another member is told to ask a pod admin, with the code and no link", async () => {
    const { status, body } = await patch("booked");
    expect(status).toBe(400);
    expect(body.error).toBe(
      `${PLAIN}. An update of this space adds this state. Ask a pod admin to accept this space's update.`
    );
    expect(body.reasonCode).toBe("STATE_WAITS_FOR_UPDATE");
    expect(body).not.toHaveProperty("reviewUrl");
  });

  it("a value nobody will add reads as ever, with no code", async () => {
    h.admin = true;
    const { status, body } = await patch("nowhere");
    expect(status).toBe(400);
    expect(body).toEqual({
      error: PLAIN.replace("'booked'", "'nowhere'"),
    });
  });

  it("someone who cannot see the space learns nothing more", async () => {
    h.role = undefined;
    const { body } = await patch("booked");
    expect(body).toEqual({ error: PLAIN });
  });

  it("an update the page does not offer is not promised", async () => {
    h.admin = true;
    h.offered = false;
    const { body } = await patch("booked");
    expect(body).toEqual({ error: PLAIN });
  });
});
