/**
 * `POST /setup/agent` with a KEY: what the key's person may make it do.
 * Pre-launch audit, 2026-10-28 (rule: `services/privileged-mint.ts`).
 *
 * F7 — a `setup.agent` key is an OPERATOR credential: it names any human as
 *   the new agent's owner (`linkedUserId`, an email works) and mints an ACTIVE
 *   key reading as that human. Any member could mint the scope, so any member
 *   could read any other human's brain. Now the key is operator-grade only
 *   while its person is a pod admin; any other holder is an ordinary key.
 * F6 — a non-uuid `linkedUserId` was resolved (and its 409 listed every
 *   human's id, email and name) for EVERY caller, an agent's key included,
 *   though a surface key's `linkedUserId` is ignored. Now never looked up for
 *   a surface key.
 * F5 — a surface key named ANY workspace id and its new agent became an
 *   editor there. Now the key's person must own or administer that space and
 *   the key must reach it; a non-member gets the same 404 as a missing space.
 *
 * Through the REAL route. Mocked: key lookup, identity, who is a pod admin,
 * the provisioning door, the proposal filer, the grant helpers, the db.
 * Negative control: restore `setup.ts` from main and the refusals here fail.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it, vi } from "vitest";

const MEMBER = "0aaaaaaa-0000-4000-8000-000000000001";
const ADMIN = "0aaaaaaa-0000-4000-8000-000000000002";
const VICTIM = "0aaaaaaa-0000-4000-8000-000000000003";
const POD_OWNER = "0aaaaaaa-0000-4000-8000-000000000004";
const NEW_AGENT = "0bbbbbbb-0000-4000-8000-000000000002";
const WS = "0ddddddd-0000-4000-8000-000000000004";
const OTHER_WS = "0ddddddd-0000-4000-8000-000000000005";
const VICTIM_EMAIL = "victim@example.test";

const h = vi.hoisted(() => ({
  podAdmins: new Set<string>(),
  /** Answers to `workspaceMembers.findFirst`, in call order. */
  memberAnswers: [] as Array<{ role?: string; userId?: string } | undefined>,
  inserts: [] as Array<Record<string, unknown>>,
  podOwner: null as string | null,
}));

const validateApiKey = vi.fn();
const resolveKeyIdentity = vi.fn();
const provisionSurfaceAgentKey = vi.fn();
const fileAgentConnectProposal = vi.fn();
const liveGrantsOfKey = vi.fn();
const attachGrantsOrRevoke = vi.fn();
const revokeApiKeys = vi.fn();
const usersFindMany = vi.fn();

// The engine set is a data read (installed agent templates over the
// built-in floor); this suite's stub db has no templates: the floor.
vi.mock("../../../services/agent-templates/installed.js", async () => {
  const { SURFACE_HARNESS_SLUGS } = await import("@synap-core/types/agents");
  return {
    loadEngineAgentTypes: async () => new Set<string>(SURFACE_HARNESS_SLUGS),
    // No installed template names a starting tool surface here.
    loadTemplateToolSurface: async () => null,
  };
});
vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async (userId: string) => h.podAdmins.has(userId)),
}));
vi.mock("../../../services/api-keys.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../services/api-keys.js")>();
  return {
    ...actual,
    apiKeyService: {
      ...actual.apiKeyService,
      validateApiKey,
      invalidateVerificationCache: vi.fn(),
    },
  };
});
vi.mock("../../../access/key-identity.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../access/key-identity.js")>()),
  resolveKeyIdentity,
}));
vi.mock(
  "../../../services/agent-identity-service.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../services/agent-identity-service.js")
    >()),
    provisionSurfaceAgentKey,
  })
);
vi.mock("../../../services/agent-connect.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../services/agent-connect.js")
  >()),
  fileAgentConnectProposal,
}));
vi.mock("../../../services/key-grant.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../services/key-grant.js")>()),
  liveGrantsOfKey,
  attachGrantsOrRevoke,
}));
vi.mock("../../../services/capabilities/pod-owner.js", async (o) => ({
  ...(await o<typeof import("../../../services/capabilities/pod-owner.js")>()),
  resolvePodOwnerUserId: async () => h.podOwner,
}));
vi.mock("@synap/database/api-key-revocation", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@synap/database/api-key-revocation")
  >()),
  revokeApiKeys,
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    db: {
      query: {
        users: {
          findFirst: async () => ({ id: MEMBER }),
          findMany: usersFindMany,
        },
        workspaces: {
          findFirst: async () => ({ id: WS }),
        },
        workspaceMembers: {
          findFirst: async () => h.memberAnswers.shift(),
        },
      },
      insert: () => ({
        values: async (v: Record<string, unknown>) => {
          h.inserts.push(v);
        },
      }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    },
  };
});

const { registerSetupRoutes } = await import("./setup.js");

const connect = (body: Record<string, unknown>) => {
  const app = new OpenAPIHono();
  registerSetupRoutes(app as never);
  return app.request("/setup/agent", {
    method: "POST",
    headers: {
      authorization: "Bearer synap_hub_not_a_jwt",
      "content-type": "application/json",
    },
    body: JSON.stringify({ agentType: "claude-code", ...body }),
  });
};

const everywhere = {
  permissions: ["*"] as string[],
  workspaceIds: null as string[] | null,
  projectIds: null as string[] | null,
  entityIds: null as string[] | null,
  /** More scopes of the calling key, beside the one above. */
  extra: [] as Array<Record<string, unknown>>,
};
const PROJECT = "0eeeeeee-0000-4000-8000-000000000006";

/** The calling key: held by `person`, with `scope`. */
function key(person: string, scope: string[]) {
  validateApiKey.mockResolvedValue({
    id: "caller-key",
    userId: person,
    linkedUserId: null,
    isActive: true,
    scope,
  });
  // The shape resolveKeyIdentity returns for a person's key (key-identity.ts):
  // /setup/agent reads principal.hostUserId (the computer an AI runs on).
  resolveKeyIdentity.mockResolvedValue({
    effectiveUserId: person,
    isAgent: false,
    principal: { id: person, kind: "human", hostUserId: null },
  });
}

beforeEach(() => {
  delete process.env.PROVISIONING_TOKEN;
  for (const m of [
    validateApiKey,
    resolveKeyIdentity,
    provisionSurfaceAgentKey,
    fileAgentConnectProposal,
    liveGrantsOfKey,
    attachGrantsOrRevoke,
    revokeApiKeys,
    usersFindMany,
  ])
    m.mockReset();
  h.podAdmins = new Set([ADMIN]);
  h.memberAnswers = [];
  h.inserts = [];
  h.podOwner = ADMIN;
  everywhere.permissions = ["*"];
  everywhere.workspaceIds = null;
  everywhere.projectIds = null;
  everywhere.entityIds = null;
  everywhere.extra = [];
  usersFindMany.mockResolvedValue([
    { id: VICTIM, email: VICTIM_EMAIL, name: "Victim" },
    { id: ADMIN, email: "admin@example.test", name: "Admin" },
  ]);
  liveGrantsOfKey.mockImplementation(async () => [
    {
      permissions: everywhere.permissions,
      workspaceIds: everywhere.workspaceIds,
      projectIds: everywhere.projectIds,
      entityIds: everywhere.entityIds,
      expiresAt: null,
    },
    ...everywhere.extra,
  ]);
  provisionSurfaceAgentKey.mockImplementation(
    async (opts: { onAgentUserResolved?: (id: string) => Promise<void> }) => {
      await opts.onAgentUserResolved?.(NEW_AGENT);
      return {
        agentUserId: NEW_AGENT,
        registration: { outcome: "CONNECTED_VERIFIED" },
        apiKey: { id: "new-key", expiresAt: null },
        plainKey: "synap_hub_new",
      };
    }
  );
  fileAgentConnectProposal.mockResolvedValue({ proposalId: "prop-1" });
});

describe("F7 — a setup.agent key acts for another human only for a pod admin", () => {
  it("a MEMBER's setup.agent key naming the victim by email mints nothing", async () => {
    key(MEMBER, ["setup.agent"]);
    const res = await connect({ linkedUserId: VICTIM_EMAIL });
    expect(res.status).toBe(401);
    expect(provisionSurfaceAgentKey).not.toHaveBeenCalled();
  });

  it("with hub-protocol.write too it is an ordinary key: the agent is the MEMBER's own, pending approval", async () => {
    key(MEMBER, ["setup.agent", "hub-protocol.write"]);
    const res = await connect({ linkedUserId: VICTIM_EMAIL });
    expect(res.status).toBe(200);
    expect(provisionSurfaceAgentKey).toHaveBeenCalledWith(
      expect.objectContaining({
        linkedUserId: MEMBER,
        pendingApproval: true,
      })
    );
    expect(provisionSurfaceAgentKey).not.toHaveBeenCalledWith(
      expect.objectContaining({ linkedUserId: VICTIM })
    );
  });

  it("control: a pod admin's setup.agent key binds the named human", async () => {
    key(ADMIN, ["setup.agent"]);
    await connect({ linkedUserId: VICTIM_EMAIL });
    expect(provisionSurfaceAgentKey).toHaveBeenCalledWith(
      expect.objectContaining({
        linkedUserId: VICTIM,
        pendingApproval: false,
      })
    );
  });
});

describe("F6 — a surface key never looks up humans", () => {
  it.each(["x", VICTIM_EMAIL, "Victim"])(
    "linkedUserId %j: no lookup, no candidate list, the key's own person",
    async (named) => {
      key(MEMBER, ["hub-protocol.write"]);
      const res = await connect({ linkedUserId: named });
      expect(res.status).toBe(200);
      expect(usersFindMany).not.toHaveBeenCalled();
      expect(await res.text()).not.toContain(VICTIM_EMAIL);
      expect(provisionSurfaceAgentKey).toHaveBeenCalledWith(
        expect.objectContaining({ linkedUserId: MEMBER })
      );
    }
  );
});

describe("F5 — a surface key adds its AI only to a space its person administers", () => {
  it("not a member: the same 404 as a missing space, nothing minted or inserted", async () => {
    key(MEMBER, ["hub-protocol.write"]);
    h.memberAnswers = [undefined];
    const res = await connect({ workspaceId: WS });
    expect(res.status).toBe(404);
    expect(provisionSurfaceAgentKey).not.toHaveBeenCalled();
    expect(h.inserts).toEqual([]);
  });

  it("an editor: 403, nothing minted", async () => {
    key(MEMBER, ["hub-protocol.write"]);
    h.memberAnswers = [{ role: "editor" }];
    const res = await connect({ workspaceId: WS });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("WORKSPACE_ADMIN_REQUIRED");
    expect(provisionSurfaceAgentKey).not.toHaveBeenCalled();
  });

  it("an admin whose key is confined to another space: 403, nothing minted", async () => {
    key(MEMBER, ["hub-protocol.write"]);
    everywhere.workspaceIds = [OTHER_WS];
    h.memberAnswers = [{ role: "admin" }];
    const res = await connect({ workspaceId: WS });
    expect(res.status).toBe(403);
    expect(provisionSurfaceAgentKey).not.toHaveBeenCalled();
  });

  // W3a (decision 51ad8d1e F3): the AI becomes an editor of the WHOLE space,
  // which a project or object pin with no space does not cover. Before, such
  // a key read as reaching every space and added its AI to any it administers.
  it("an admin whose key is pinned to a project, with no space: 403, nothing minted", async () => {
    key(MEMBER, ["hub-protocol.write"]);
    everywhere.projectIds = [PROJECT];
    h.memberAnswers = [{ role: "admin" }];
    const res = await connect({ workspaceId: WS });
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("WORKSPACE_ADMIN_REQUIRED");
    expect(provisionSurfaceAgentKey).not.toHaveBeenCalled();
    expect(h.inserts).toEqual([]);
  });

  it("an admin whose key is pinned to objects, with no space: 403, nothing minted", async () => {
    key(MEMBER, ["hub-protocol.write"]);
    everywhere.entityIds = ["0fffffff-0000-4000-8000-000000000007"];
    h.memberAnswers = [{ role: "admin" }];
    const res = await connect({ workspaceId: WS });
    expect(res.status).toBe(403);
    expect(provisionSurfaceAgentKey).not.toHaveBeenCalled();
  });

  it("an owner whose key names the space beside a project: 403 (a project pin covers no space whole)", async () => {
    key(MEMBER, ["hub-protocol.write"]);
    everywhere.workspaceIds = [WS];
    everywhere.projectIds = [PROJECT];
    h.memberAnswers = [{ role: "owner" }];
    const res = await connect({ workspaceId: WS });
    expect(res.status).toBe(403);
    expect(provisionSurfaceAgentKey).not.toHaveBeenCalled();
  });

  it("an admin whose key has an empty project list, or is the deny-all grant: 403", async () => {
    for (const set of [
      () => (everywhere.projectIds = []),
      () => (everywhere.permissions = []),
    ]) {
      everywhere.projectIds = null;
      everywhere.permissions = ["*"];
      set();
      key(MEMBER, ["hub-protocol.write"]);
      h.memberAnswers = [{ role: "admin" }];
      const res = await connect({ workspaceId: WS });
      expect(res.status).toBe(403);
    }
    expect(provisionSurfaceAgentKey).not.toHaveBeenCalled();
  });

  it("control: a project pin beside an UNPINNED scope adds the agent (the unpinned scope covers the space)", async () => {
    key(MEMBER, ["hub-protocol.write"]);
    everywhere.projectIds = [PROJECT];
    everywhere.extra = [
      {
        permissions: ["*"],
        workspaceIds: null,
        projectIds: null,
        entityIds: null,
        expiresAt: null,
      },
    ];
    h.memberAnswers = [{ role: "owner" }, { userId: MEMBER }, undefined];
    const res = await connect({ workspaceId: WS });
    expect(res.status).toBe(200);
    expect(provisionSurfaceAgentKey).toHaveBeenCalled();
  });

  it("an admin of a space with NO owner row: no membership is written, for the agent or a human", async () => {
    key(MEMBER, ["hub-protocol.write"]);
    // caller's membership, the owner lookup (none)
    h.memberAnswers = [{ role: "admin" }, undefined];
    const res = await connect({ workspaceId: WS });
    expect(res.status).toBe(200);
    expect(h.inserts).toEqual([]);
  });

  it("control: the space's owner sets the agent up", async () => {
    key(MEMBER, ["hub-protocol.write"]);
    h.memberAnswers = [{ role: "owner" }, { userId: MEMBER }];
    const res = await connect({ workspaceId: WS });
    expect(res.status).toBe(200);
    expect(provisionSurfaceAgentKey).toHaveBeenCalled();
    // The agent holds no seat: it acts through its person's membership.
    expect(h.inserts).toEqual([]);
  });
});

describe("an operator's key sets an agent up, and writes no seat", () => {
  it("for a space with no owner row: the agent is made, nobody is seated", async () => {
    key(ADMIN, ["setup.agent"]);
    const res = await connect({ workspaceId: WS, linkedUserId: VICTIM_EMAIL });
    expect(res.status).toBe(200);
    expect(provisionSurfaceAgentKey).toHaveBeenCalledWith(
      expect.objectContaining({ createdByUserId: VICTIM, linkedUserId: VICTIM })
    );
    expect(h.inserts).toEqual([]);
  });

  it.each([{}, { workspaceId: WS }])(
    "for the whole pod (%j): the pod's owner answers for it",
    async (space) => {
      key(ADMIN, ["setup.agent"]);
      h.podOwner = POD_OWNER;
      const res = await connect({ podWide: true, ...space });
      expect(res.status).toBe(200);
      expect(provisionSurfaceAgentKey).toHaveBeenCalledWith(
        expect.objectContaining({ createdByUserId: POD_OWNER, podWide: true })
      );
      expect(h.inserts).toEqual([]);
    }
  );
});
