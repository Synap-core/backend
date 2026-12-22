import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./_shared.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./_shared.js")>()),
  getCaller: vi.fn(),
  hasScope: vi.fn(() => true),
  logger: { error: vi.fn() },
  resolveActorId: vi.fn(),
}));

import { registerProfilesRoutes } from "./profiles.js";
import { getCaller } from "./_shared.js";
import type { HubHono, HubVariables } from "./_shared.js";

const WORKSPACE_ID = "11111111-1111-4111-8111-111111111111";

function buildApp(): HubHono {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read"]);
    await next();
  });
  registerProfilesRoutes(app);
  return app;
}

describe("GET /profiles digest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("preserves kind-versus-role metadata in the lightweight digest", async () => {
    vi.mocked(getCaller).mockResolvedValue({
      profiles: {
        listProfiles: vi.fn().mockResolvedValue({
          profiles: [
            {
              id: "profile-role",
              slug: "investor",
              displayName: "Investor",
              entityScope: "workspace",
              scope: "shared",
              profileKind: "role",
              applicableKinds: ["person", "company"],
              // `description`/`icon` are NOT top-level columns on a Profile row
              // (schema/profiles.ts) — they live in uiHints. A real caller can
              // never hand this route the top-level fields this fixture used
              // to assert; this is the actual live shape.
              uiHints: {
                hidden: true,
                description: "An investable relationship",
                icon: "coins",
              },
            },
          ],
        }),
      },
    } as never);

    const response = await buildApp().request(
      `/profiles?userId=user-1&workspaceId=${WORKSPACE_ID}`
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual([
      {
        id: "profile-role",
        slug: "investor",
        displayName: "Investor",
        entityScope: "workspace",
        scope: "shared",
        description: "An investable relationship",
        icon: "coins",
        profileKind: "role",
        applicableKinds: ["person", "company"],
      },
    ]);
  });

  it("lists the named space's own kinds first, in both shapes, and drops none", async () => {
    const row = (
      slug: string,
      displayName: string,
      workspaceId: string | null
    ) => ({ id: `id-${slug}`, slug, displayName, workspaceId });
    vi.mocked(getCaller).mockResolvedValue({
      profiles: {
        listProfiles: vi.fn().mockResolvedValue({
          profiles: [
            row("task", "Task", null),
            row("asset", "Asset", "22222222-2222-4222-8222-222222222222"),
            row("zebra", "Zebra", WORKSPACE_ID),
            row("mango", "Mango", WORKSPACE_ID),
          ],
        }),
      },
    } as never);
    const url = `/profiles?userId=user-1&workspaceId=${WORKSPACE_ID}`;
    const expected = ["mango", "zebra", "asset", "task"];

    const digest = (await (await buildApp().request(url)).json()) as Array<{
      slug: string;
    }>;
    expect(digest.map((p) => p.slug)).toEqual(expected);

    const full = (await (
      await buildApp().request(`${url}&detail=full`)
    ).json()) as { profiles: Array<{ slug: string }> };
    expect(full.profiles.map((p) => p.slug)).toEqual(expected);
  });
});
