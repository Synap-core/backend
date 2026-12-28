/**
 * `presence.totp`: who may start adding an authenticator app, and what the
 * router tells the service about the sign-in. Someone who signs in with Synap
 * Cloud never holds a fresh sign-in at the pod, so asking them for one refused
 * them for ever (founder, 28 Dec 2026): a held factor is their way.
 *
 * No live Postgres or Kratos: the services are mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  held: vi.fn(),
  begin: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: { query: { users: { findFirst: async () => ({ email: "a@x.test" }) } } },
}));
vi.mock("../services/presence/proof.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  hasProofFactor: (userId: string) => h.held(userId),
  presencePodOrigin: () => "https://pod.example.test",
}));
vi.mock("../services/presence/totp.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  beginTotpEnrolment: (args: unknown) => h.begin(args),
  confirmTotpEnrolment: (args: unknown) => h.confirm(args),
}));
vi.mock("../services/presence/factors.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notifyFactorChanged: vi.fn(async () => undefined),
}));
vi.mock("../services/agent-connect.js", () => ({
  openAgentConnectProposal: vi.fn(async () => null),
}));
vi.mock("../utils/audit-log.js", () => ({ auditLog: vi.fn() }));
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn(async () => false),
}));

import { presenceRouter } from "./presence.js";

const PERSON = "11111111-1111-4111-8111-111111111111";
const APP = "22222222-2222-4222-8222-222222222222";
const signedInWith = (method: string) =>
  presenceRouter.createCaller({
    authenticated: true,
    userId: PERSON,
    sessionKind: "kratos",
    session: {
      id: "kratos-session",
      identity: { id: PERSON },
      authentication_methods: [
        { method, completed_at: new Date().toISOString() },
      ],
    },
  } as never);

beforeEach(() => {
  h.held.mockReset();
  h.begin.mockReset().mockResolvedValue({ id: APP });
  h.confirm.mockReset().mockResolvedValue({ id: APP, label: "App" });
});

describe("presence.totp", () => {
  it("a Synap Cloud sign-in starts when a factor is already held", async () => {
    h.held.mockResolvedValue(true);
    await expect(
      signedInWith("oidc").totp.begin({ label: "App" })
    ).resolves.toEqual({ id: APP });
  });

  it("GUARDRAIL: a first factor still needs a sign-in at the pod", async () => {
    h.held.mockResolvedValue(false);
    await expect(
      signedInWith("oidc").totp.begin({ label: "App" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.begin).not.toHaveBeenCalled();
    await signedInWith("password").totp.begin({ label: "App" });
    expect(h.begin).toHaveBeenCalledOnce();
  });

  it("GUARDRAIL: a failed read of the factors starts nothing", async () => {
    h.held.mockRejectedValue(new Error("unreadable"));
    await expect(
      signedInWith("oidc").totp.begin({ label: "App" })
    ).rejects.toThrow();
    expect(h.begin).not.toHaveBeenCalled();
  });

  it("GUARDRAIL: the service is told whether the sign-in was made at the pod", async () => {
    for (const [method, freshSignIn] of [
      ["oidc", false],
      ["password", true],
    ] as const) {
      await signedInWith(method).totp.confirm({ id: APP, code: "123456" });
      expect(h.confirm).toHaveBeenLastCalledWith(
        expect.objectContaining({ freshSignIn })
      );
    }
  });
});
