import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const accessReceiptFind = vi.fn();
  const identityLinkFind = vi.fn();
  const userFind = vi.fn();
  const workspaceFind = vi.fn();
  const projectFind = vi.fn();
  const workspaceMemberFind = vi.fn();
  const projectMemberFind = vi.fn();
  const insertedValues: Array<Record<string, unknown>> = [];
  const insert = vi.fn(() => ({
    values: vi.fn((values: Record<string, unknown>) => {
      insertedValues.push(values);
      return {
        returning: vi.fn(async () => [
          { ...values, id: values.id ?? "generated-row-id" },
        ]),
        onConflictDoNothing: vi.fn(() => ({
          returning: vi.fn(async () => [values]),
        })),
        onConflictDoUpdate: vi.fn(async () => undefined),
      };
    }),
  }));
  // `findUserDefaultWorkspaceId` (the ONE ordered default-workspace lookup)
  // reads through `tx.select(...)…limit(1)`.
  const defaultWorkspaceRows = vi.fn(
    async (): Promise<Array<{ workspaceId: string }>> => []
  );
  const selectChain: Record<string, unknown> = {};
  for (const k of ["from", "innerJoin", "where", "orderBy"]) {
    selectChain[k] = vi.fn(() => selectChain);
  }
  selectChain.limit = defaultWorkspaceRows;
  // An awaited `select…where` (the pod-admin owner read) resolves to these.
  const podAdminOwnerRows = vi.fn(
    (): Array<{ userId: string; role?: string }> => []
  );
  selectChain.then = (resolve: (rows: unknown) => unknown) =>
    resolve(podAdminOwnerRows());
  const tx = {
    execute: vi.fn(async () => undefined),
    select: vi.fn(() => selectChain),
    query: {
      federatedAccessReceipts: { findFirst: accessReceiptFind },
      federatedIdentityLinks: { findFirst: identityLinkFind },
      issuerIdentityLinkReceipts: { findFirst: vi.fn() },
      users: { findFirst: userFind },
      workspaces: { findFirst: workspaceFind },
      projects: { findFirst: projectFind },
      workspaceMembers: { findFirst: workspaceMemberFind },
      projectMembers: { findFirst: projectMemberFind },
    },
    insert,
    update: vi.fn(() => ({
      set: vi.fn(() => ({ where: vi.fn(async () => undefined) })),
    })),
  };
  return {
    defaultWorkspaceRows,
    podAdminOwnerRows,
    accessReceiptFind,
    identityLinkFind,
    userFind,
    workspaceFind,
    projectFind,
    workspaceMemberFind,
    projectMemberFind,
    insertedValues,
    insert,
    tx,
  };
});

vi.mock("../client-pg.js", () => ({
  db: {
    transaction: (callback: (tx: typeof mocks.tx) => unknown) =>
      callback(mocks.tx),
  },
}));

vi.mock("@synap-core/core", () => ({
  createLogger: () => ({ info: vi.fn() }),
}));

import {
  activateFederatedMember,
  PodOwnerNotClaimedError,
  seedAdminUser,
} from "./user-provisioning.js";
import { projectPodUserAccess } from "./pod-user-access.js";

const baseInput = {
  commandId: "grant-1",
  issuerId: "issuer-a",
  issuerSubject: "external-user-1",
  kratosIdentityId: "pod-user-1",
  email: "person@example.com",
  role: "viewer" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.insertedValues.length = 0;
  mocks.accessReceiptFind.mockResolvedValue(undefined);
  mocks.identityLinkFind.mockResolvedValue(undefined);
  mocks.userFind.mockResolvedValue(undefined);
  mocks.workspaceFind.mockResolvedValue(undefined);
  mocks.projectFind.mockResolvedValue(undefined);
  mocks.workspaceMemberFind.mockResolvedValue(undefined);
  mocks.projectMemberFind.mockResolvedValue(undefined);
  mocks.defaultWorkspaceRows.mockResolvedValue([]);
  mocks.podAdminOwnerRows.mockReturnValue([]);
});

describe("activateFederatedMember", () => {
  it("creates only project membership for a project-scoped issuer command", async () => {
    mocks.projectFind.mockResolvedValue({
      id: "project-1",
      workspaceId: null,
      status: "active",
    });

    const result = await activateFederatedMember({
      ...baseInput,
      scopeKind: "project",
      projectId: "project-1",
    });

    expect(result).toMatchObject({
      scopeKind: "project",
      workspaceId: null,
      projectId: "project-1",
      membershipCreated: true,
    });
    expect(mocks.insertedValues).toContainEqual(
      expect.objectContaining({
        projectId: "project-1",
        userId: "pod-user-1",
        role: "viewer",
      })
    );
    expect(mocks.insertedValues).not.toContainEqual(
      expect.objectContaining({ workspaceId: expect.any(String) })
    );
  });

  it("never downgrades a member who already has broader access", async () => {
    // Existing editor; re-invited as viewer. Must keep editor and succeed
    // idempotently — the previous behaviour threw here, turning a returning
    // member's re-invite into a hard redemption failure.
    mocks.projectFind.mockResolvedValue({
      id: "project-1",
      workspaceId: null,
      status: "active",
    });
    mocks.projectMemberFind.mockResolvedValue({
      id: "member-1",
      role: "editor",
    });

    const result = await activateFederatedMember({
      ...baseInput,
      role: "viewer",
      scopeKind: "project",
      projectId: "project-1",
    });

    expect(result).toMatchObject({
      role: "editor", // preserved, not downgraded to the invited "viewer"
      membershipCreated: false,
    });
    // No membership UPDATE — an update here would be a downgrade. (A new
    // membership insert is impossible: the code only inserts when none exists.)
    expect(mocks.tx.update).not.toHaveBeenCalled();
  });

  it("upgrades an existing member when the invited role is higher", async () => {
    mocks.projectFind.mockResolvedValue({
      id: "project-1",
      workspaceId: null,
      status: "active",
    });
    mocks.projectMemberFind.mockResolvedValue({
      id: "member-1",
      role: "viewer",
    });

    const result = await activateFederatedMember({
      ...baseInput,
      role: "admin",
      scopeKind: "project",
      projectId: "project-1",
    });

    expect(result).toMatchObject({
      role: "admin",
      membershipCreated: false,
    });
    expect(mocks.tx.update).toHaveBeenCalled();
  });

  it("rejects system workspaces before writing membership", async () => {
    mocks.workspaceFind.mockResolvedValue({
      id: "pod-admin",
      systemSlug: "pod-admin",
      archivedAt: null,
    });

    await expect(
      activateFederatedMember({
        ...baseInput,
        scopeKind: "workspace",
        workspaceId: "pod-admin",
      })
    ).rejects.toThrow("workspace cannot accept members");
    expect(mocks.workspaceMemberFind).not.toHaveBeenCalled();
  });

  it("keeps identical command IDs isolated by issuer", async () => {
    mocks.projectFind.mockResolvedValue({
      id: "project-1",
      workspaceId: null,
      status: "active",
    });

    await activateFederatedMember({
      ...baseInput,
      scopeKind: "project",
      projectId: "project-1",
    });
    mocks.projectMemberFind.mockResolvedValue({
      id: "member-1",
      role: "viewer",
    });
    await activateFederatedMember({
      ...baseInput,
      issuerId: "issuer-b",
      scopeKind: "project",
      projectId: "project-1",
    });

    const receipts = mocks.insertedValues.filter(
      (value) => value.commandId === "grant-1"
    );
    expect(receipts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ issuerId: "issuer-a" }),
        expect.objectContaining({ issuerId: "issuer-b" }),
      ])
    );
  });
});

describe("seedAdminUser", () => {
  it("persists an issuer-qualified identity link for a managed owner", async () => {
    mocks.userFind.mockResolvedValue({ id: "pod-user-1" });
    // The local Pod-admin workspace is created once, while the owner already
    // has a regular workspace. This keeps the test focused on the issuer link
    // rather than exercising personal-workspace/twin provisioning.
    mocks.workspaceFind.mockResolvedValueOnce(undefined);
    mocks.defaultWorkspaceRows.mockResolvedValue([
      { workspaceId: "workspace-1" },
    ]);
    mocks.workspaceMemberFind
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue({ role: "owner" });

    const result = await seedAdminUser({
      kratosIdentityId: "pod-user-1",
      email: "person@example.com",
      federatedIdentity: {
        issuerId: "issuer-a",
        issuerSubject: "external-user-1",
      },
    });

    expect(result).toEqual({
      userId: "pod-user-1",
      workspaceId: "workspace-1",
      alreadyExisted: true,
      // Made by this call: its caller gives it the defaults too.
      podAdminSpaceCreated: expect.any(String),
    });
    expect(mocks.insertedValues).toContainEqual(
      expect.objectContaining({
        issuerId: "issuer-a",
        issuerSubject: "external-user-1",
        userId: "pod-user-1",
      })
    );
    expect(mocks.insertedValues).toContainEqual(
      expect.objectContaining({
        systemSlug: "pod-admin",
        workspaceType: "operational",
        settings: expect.objectContaining({
          systemSlug: "pod-admin",
          surfaceClass: "admin",
        }),
      })
    );
  });

  it("allows the same external subject to be linked independently per issuer", async () => {
    mocks.userFind.mockResolvedValue({ id: "pod-user-1" });
    mocks.workspaceFind
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: "pod-admin" });
    mocks.defaultWorkspaceRows.mockResolvedValue([
      { workspaceId: "workspace-1" },
    ]);
    mocks.workspaceMemberFind
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue({ role: "owner" });

    for (const issuerId of ["issuer-a", "issuer-b"]) {
      await seedAdminUser({
        kratosIdentityId: "pod-user-1",
        email: "person@example.com",
        federatedIdentity: {
          issuerId,
          issuerSubject: "shared-subject",
        },
      });
    }

    const identityLinks = mocks.insertedValues.filter(
      (value) => value.issuerSubject === "shared-subject"
    );
    expect(identityLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ issuerId: "issuer-a" }),
        expect.objectContaining({ issuerId: "issuer-b" }),
      ])
    );
  });
});

describe("seedAdminUser — initialPodAdmin (A4: a lab's confirming admin)", () => {
  const adminInput = {
    kratosIdentityId: "pod-admin-2",
    email: "founder@example.com",
    federatedIdentity: { issuerId: "issuer-a", issuerSubject: "cp-admin-1" },
    initialPodAdmin: true,
  };

  it("is refused before the Pod has an owner, writing nothing", async () => {
    mocks.podAdminOwnerRows.mockReturnValue([]);
    await expect(seedAdminUser(adminInput)).rejects.toBeInstanceOf(
      PodOwnerNotClaimedError
    );
    expect(mocks.insertedValues).toEqual([]);
  });

  it("is refused for the owner's own identity, writing nothing", async () => {
    mocks.podAdminOwnerRows.mockReturnValue([{ userId: "owner-1" }]);
    mocks.identityLinkFind.mockResolvedValue({ userId: "owner-1" });
    await expect(seedAdminUser(adminInput)).rejects.toThrow(
      "the initial admin is the Pod owner"
    );
    await expect(
      seedAdminUser({ ...adminInput, kratosIdentityId: "owner-1" })
    ).rejects.toThrow("the initial admin is the Pod owner");
    expect(mocks.insertedValues).toEqual([]);
  });

  it("joins pod-admin as ADMIN next to the owner, never as owner", async () => {
    mocks.podAdminOwnerRows.mockReturnValue([{ userId: "owner-1" }]);
    mocks.workspaceFind.mockResolvedValue({
      id: "pod-admin-ws",
      workspaceType: "operational",
      settings: { systemSlug: "pod-admin", surfaceClass: "admin" },
    });
    mocks.workspaceMemberFind.mockResolvedValue(undefined);

    await seedAdminUser(adminInput);

    expect(mocks.insertedValues).toContainEqual(
      expect.objectContaining({
        workspaceId: "pod-admin-ws",
        userId: "pod-admin-2",
        role: "admin",
      })
    );
    expect(mocks.insertedValues).toContainEqual(
      expect.objectContaining({
        issuerId: "issuer-a",
        issuerSubject: "cp-admin-1",
        userId: "pod-admin-2",
      })
    );
    expect(mocks.insertedValues).not.toContainEqual(
      expect.objectContaining({ role: "owner" })
    );
  });
});

describe("seedAdminUser — a fresh pod gets ONE plain general space (founder, 17 Dec 2026)", () => {
  it('a NEW owner on a pod with no domain space gets pod-admin and ONE pod-visible "General" space as its owner; no twin', async () => {
    mocks.userFind.mockResolvedValue(undefined);
    // pod-admin missing (created here), no default workspace, and the pod
    // holds no domain space (the awaited workspaces read returns none).
    mocks.workspaceFind.mockResolvedValue(undefined);
    mocks.defaultWorkspaceRows.mockResolvedValue([]);
    mocks.workspaceMemberFind.mockResolvedValue(undefined);
    mocks.podAdminOwnerRows.mockReturnValue([]);

    const result = await seedAdminUser({
      kratosIdentityId: "pod-user-new",
      email: "new-owner@example.com",
    });

    const workspaceRows = mocks.insertedValues.filter(
      (v) => "workspaceType" in v
    );
    expect(workspaceRows).toHaveLength(2);
    expect(workspaceRows[0]).toMatchObject({ systemSlug: "pod-admin" });
    const general = workspaceRows[1]!;
    expect(general).toMatchObject({
      name: "General",
      ownerId: "pod-user-new",
      workspaceType: "personal",
      settings: { workspaceVisibility: "pod_visible" },
    });
    expect(general).not.toHaveProperty("systemSlug");
    expect(result).toEqual({
      userId: "pod-user-new",
      workspaceId: general.id,
      alreadyExisted: false,
      // Tells the caller to give this new space its defaults: a pod start no
      // longer creates its report automation (`reconcileBaseDefaults`).
      generalSpaceCreated: true,
      podAdminSpaceCreated: expect.any(String),
    });
    expect(mocks.insertedValues).toContainEqual(
      expect.objectContaining({
        workspaceId: general.id,
        userId: "pod-user-new",
        role: "owner",
      })
    );
    expect(mocks.insertedValues).not.toContainEqual(
      expect.objectContaining({ agentTemplate: "twin" })
    );
  });

  it("names it by the owner's locale", async () => {
    mocks.userFind.mockResolvedValue({ id: "pod-user-fr", locale: "fr-FR" });
    mocks.workspaceFind.mockResolvedValue(undefined);
    mocks.workspaceMemberFind.mockResolvedValue(undefined);
    await seedAdminUser({
      kratosIdentityId: "pod-user-fr",
      email: "fr@example.com",
    });
    expect(
      mocks.insertedValues.filter((v) => "workspaceType" in v)[1]
    ).toMatchObject({ name: "Général" });
  });

  it("a pod that ever held a domain space (archived included) gets none: never a twin", async () => {
    mocks.userFind.mockResolvedValue(undefined);
    mocks.workspaceFind.mockResolvedValue(undefined);
    mocks.workspaceMemberFind.mockResolvedValue(undefined);
    // The awaited workspaces read: a domain space exists (an archived one is
    // still a row; the read takes no archive filter).
    mocks.podAdminOwnerRows.mockReturnValue([
      { workspaceType: "personal", systemSlug: null, settings: {} },
    ] as never);
    const result = await seedAdminUser({
      kratosIdentityId: "pod-user-new",
      email: "new-owner@example.com",
    });
    expect(result.workspaceId).toBeNull();
    expect(
      mocks.insertedValues.filter((v) => "workspaceType" in v)
    ).toHaveLength(1);
  });

  it("an initial admin never makes one (the owner's seed or the boot does)", async () => {
    mocks.podAdminOwnerRows.mockReturnValue([{ userId: "owner-1" }]);
    mocks.workspaceFind.mockResolvedValue({
      id: "pod-admin-ws",
      workspaceType: "operational",
      settings: { systemSlug: "pod-admin", surfaceClass: "admin" },
    });
    await seedAdminUser({
      kratosIdentityId: "pod-admin-2",
      email: "founder@example.com",
      federatedIdentity: { issuerId: "issuer-a", issuerSubject: "cp-admin-1" },
      initialPodAdmin: true,
    });
    expect(
      mocks.insertedValues.filter((v) => "workspaceType" in v)
    ).toHaveLength(0);
  });

  it("an EXISTING pod keeps its personal workspace (returned, untouched)", async () => {
    mocks.userFind.mockResolvedValue({ id: "pod-user-1" });
    mocks.workspaceFind.mockResolvedValueOnce({
      id: "pod-admin",
      workspaceType: "operational",
      settings: { systemSlug: "pod-admin", surfaceClass: "admin" },
    });
    mocks.defaultWorkspaceRows.mockResolvedValue([
      { workspaceId: "workspace-legacy" },
    ]);
    mocks.workspaceMemberFind.mockResolvedValue({ role: "owner" });

    const result = await seedAdminUser({
      kratosIdentityId: "pod-user-1",
      email: "person@example.com",
    });
    expect(result.workspaceId).toBe("workspace-legacy");
    expect(
      mocks.insertedValues.filter((v) => "workspaceType" in v)
    ).toHaveLength(0);
  });
});

describe("seedAdminUser — the ONE ordered default-workspace lookup (RV1 S7)", () => {
  it("resolves the existing workspace via findUserDefaultWorkspaceId, not an unordered findFirst", async () => {
    mocks.userFind.mockResolvedValue({ id: "pod-user-1" });
    mocks.workspaceFind.mockResolvedValueOnce({
      id: "pod-admin",
      workspaceType: "operational",
      settings: { systemSlug: "pod-admin", surfaceClass: "admin" },
    });
    // An unordered findFirst would answer this; the ordered door must not.
    mocks.workspaceFind.mockResolvedValue({ id: "unordered-pick" });
    mocks.defaultWorkspaceRows.mockResolvedValue([
      { workspaceId: "ordered-pick" },
    ]);
    mocks.workspaceMemberFind.mockResolvedValue({ role: "owner" });
    const result = await seedAdminUser({
      kratosIdentityId: "pod-user-1",
      email: "person@example.com",
    });
    expect(result.workspaceId).toBe("ordered-pick");
    expect(mocks.tx.select).toHaveBeenCalled();
  });
});

describe("projectPodUserAccess", () => {
  it("excludes archived workspaces from user-facing scopes", () => {
    const access = projectPodUserAccess([
      {
        workspaceId: "archived-workspace",
        role: "viewer",
        systemSlug: null,
        workspaceArchivedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
      {
        workspaceId: "active-workspace",
        role: "editor",
        systemSlug: null,
        workspaceArchivedAt: null,
      },
    ]);

    expect(access.workspaceScopes).toEqual([
      {
        workspaceId: "active-workspace",
        role: "editor",
      },
    ]);
  });

  it("does not treat an archived pod-admin workspace as Pod-wide access", () => {
    const access = projectPodUserAccess([
      {
        workspaceId: "pod-admin",
        role: "owner",
        systemSlug: "pod-admin",
        workspaceArchivedAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ]);

    expect(access.podRole).toBe("member");
    expect(access.workspaceScopes).toEqual([]);
  });
});
