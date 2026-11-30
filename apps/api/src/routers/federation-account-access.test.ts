/**
 * `POST /api/federation/account-access` (contract b64cc9f4, Pod item 4),
 * driven through the real route with fake dependencies. Each refusal names
 * the check it proves; the claims are exactly what the Control Plane signs
 * (`buildAccountAccessAssertion` + `signBoundCpJwt` in
 * synap-control-plane-api: type, purpose, intent, commandId, sub, aud, plus
 * iss, jti, iat, exp ≤ 5 min).
 */
import { describe, expect, it } from "vitest";
import type { CloudTrustMode } from "@synap-core/types/account-recovery";
import {
  ACCOUNT_ACCESS_PER_IDENTITY,
  createAccountAccessRouter,
  defaultAccountAccessLimiter,
  type AccountAccessDeps,
  type AccountAccessIssuer,
} from "./federation-account-access.js";

const CP = "https://api.synap.example";
const POD = "https://pod.example.test";
const SCOPES = [
  "auth:exchange-user",
  "identity:link-user",
  "membership:grant",
  "source-config:write",
];
const KRATOS_CODE = "481516";
const OWNER = { userId: "user-owner", identityId: "kratos-owner" };

let jtiSeq = 0;
function claims(over: Record<string, unknown> = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return {
    type: "federated_assertion",
    purpose: "account-access",
    intent: "setup",
    commandId: "cmd-1",
    sub: "cp-user-1",
    aud: POD,
    iss: CP,
    jti: `jti-${++jtiSeq}`,
    iat,
    exp: iat + 300,
    ...over,
  };
}

/** The "token" IS the claims: the fake verifier reads them back. */
function bearer(c: Record<string, unknown>) {
  return `Bearer ${Buffer.from(JSON.stringify(c)).toString("base64url")}`;
}
function read(token: string): Record<string, unknown> | null {
  try {
    return JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function world(
  opts: {
    trust?: CloudTrustMode;
    federationIssuer?: string | null;
    issuer?: Partial<AccountAccessIssuer> | null;
    signatureValid?: boolean;
    linked?: Record<string, string>;
    kratosFails?: boolean;
  } = {}
) {
  const used = new Set<string>();
  const logs: string[] = [];
  const audits: Array<{ userId: string; change: string; data?: unknown }> = [];
  const notices: unknown[] = [];
  const kratos: string[] = [];
  const linkLookups: Array<[string, string]> = [];
  const log = (obj: Record<string, unknown>, msg?: string) => {
    logs.push(`${msg ?? ""} ${JSON.stringify(obj)}`);
  };
  const issuer: AccountAccessIssuer | null =
    opts.issuer === null
      ? null
      : {
          id: "issuer-cp",
          issuerUrl: CP,
          status: "approved",
          allowedScopes: SCOPES,
          ...opts.issuer,
        };
  const deps: AccountAccessDeps = {
    logger: { info: log, warn: log, error: log },
    audience: () => POD,
    decodeShortLived: (token) => {
      const c = read(token);
      if (!c || typeof c.jti !== "string") return null;
      const life = (c.exp as number) - (c.iat as number);
      return life > 0 && life <= 300 ? c : null;
    },
    normalizeIssuerUrl: (value) => {
      try {
        const u = new URL(value);
        return u.protocol === "https:"
          ? `${u.origin}${u.pathname.replace(/\/+$/, "")}`
          : null;
      } catch {
        return null;
      }
    },
    findIssuer: async (url) =>
      issuer && url === issuer.issuerUrl ? issuer : null,
    requiredScopes: () => SCOPES,
    verify: async (token, issuerUrl, audience) => {
      const c = read(token);
      if (opts.signatureValid === false) return null;
      return c && c.iss === issuerUrl && c.aud === audience ? c : null;
    },
    consumeJti: async (issuerId, jti) => {
      const key = `${issuerId}:${jti}`;
      if (used.has(key)) return "replayed";
      used.add(key);
      return "consumed";
    },
    readCloudSignInSettings: async () => ({
      trust: opts.trust ?? "sign_in_recovery",
      federationIssuer:
        opts.federationIssuer === undefined ? CP : opts.federationIssuer,
    }),
    findLinkedUserId: async (issuerId, subject) => {
      linkLookups.push([issuerId, subject]);
      const links = opts.linked ?? { "issuer-cp:cp-user-1": OWNER.userId };
      return links[`${issuerId}:${subject}`] ?? null;
    },
    findAccountByIdentity: async (id) =>
      id === OWNER.userId ? { ...OWNER } : null,
    createKratosRecovery: async (identityId) => {
      if (opts.kratosFails) throw new Error("Kratos recovery code failed: 500");
      kratos.push(identityId);
      return {
        recoveryLink: `${"https://pod-admin.example.test"}/recovery?flow=flow-1`,
        recoveryCode: KRATOS_CODE,
        expiresAt: "2026-11-29T12:15:00.000Z",
      };
    },
    audit: async (entry) => {
      audits.push(entry);
    },
    notify: async (entry) => {
      notices.push(entry);
    },
  };
  const router = createAccountAccessRouter(deps, defaultAccountAccessLimiter());
  const call = (authorization?: string) =>
    router.request("/account-access", {
      method: "POST",
      headers: authorization ? { Authorization: authorization } : {},
    });
  return { call, logs, audits, notices, kratos, linkLookups };
}

async function refused(res: Response, status: number, error: string) {
  expect(res.status).toBe(status);
  const body = await res.json();
  // Exactly the AccountAccessError shape: the CP maps `error`.
  expect(Object.keys(body).sort()).toEqual(["error", "message", "ok"]);
  expect(body.ok).toBe(false);
  expect(body.error).toBe(error);
}

describe("POST /account-access — the provider's one-time link", () => {
  it("issues a link for the linked person: continueUrl, expiresAt, audited, notified", async () => {
    const w = world();
    const res = await w.call(bearer(claims({ intent: "recover" })));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: true,
      continueUrl: `https://pod-admin.example.test/recovery?flow=flow-1#code=${KRATOS_CODE}`,
      expiresAt: "2026-11-29T12:15:00.000Z",
    });
    expect(w.kratos).toEqual([OWNER.identityId]);
    expect(w.audits).toEqual([
      {
        userId: OWNER.userId,
        change: "account_recovery.provider_link_issued",
        data: { intent: "recover", issuer: CP, commandId: "cmd-1" },
      },
    ]);
    expect(w.notices).toEqual([
      { userId: OWNER.userId, intent: "recover", commandId: "cmd-1" },
    ]);
  });

  // The link is a live credential: never in a log line or an audit entry.
  it("never logs or audits the link or its code", async () => {
    const w = world();
    await w.call(bearer(claims()));
    const written = `${w.logs.join("\n")}${JSON.stringify(w.audits)}${JSON.stringify(w.notices)}`;
    expect(written).not.toContain(KRATOS_CODE);
    expect(written).not.toContain("flow=flow-1");
  });

  it("refuses without a bearer assertion", async () => {
    const w = world();
    await refused(await w.call(), 401, "invalid_assertion");
    await refused(await w.call("Basic abc"), 401, "invalid_assertion");
  });

  // Catches: an assertion living longer than the federated cap.
  it("refuses a long-lived assertion before any lookup", async () => {
    const w = world();
    const c = claims();
    await refused(
      await w.call(bearer({ ...c, exp: (c.iat as number) + 3600 })),
      401,
      "invalid_assertion"
    );
    expect(w.linkLookups).toEqual([]);
  });

  describe("trust: only while the owner allows recovery", () => {
    for (const trust of ["sign_in", "off"] as const) {
      it(`refuses at "${trust}" and mints nothing`, async () => {
        const w = world({ trust });
        await refused(
          await w.call(bearer(claims())),
          409,
          "recovery_not_allowed"
        );
        expect(w.kratos).toEqual([]);
        expect(w.audits).toEqual([]);
      });
    }
  });

  describe("issuer: only this pod's approved federation issuer", () => {
    it("refuses an approved issuer that is not the pod's federation issuer", async () => {
      const w = world({ federationIssuer: "https://other-cp.example" });
      await refused(await w.call(bearer(claims())), 401, "issuer_not_trusted");
      expect(w.kratos).toEqual([]);
    });

    it("refuses when the pod has no federation issuer", async () => {
      const w = world({ federationIssuer: null });
      await refused(await w.call(bearer(claims())), 401, "issuer_not_trusted");
    });

    it("compares the pushed issuer in canonical form (a trailing slash is the same issuer)", async () => {
      const w = world({ federationIssuer: `${CP}/` });
      expect((await w.call(bearer(claims()))).status).toBe(200);
    });

    it("refuses an issuer the pod has not approved", async () => {
      await refused(
        await world({ issuer: { status: "pending" } }).call(bearer(claims())),
        401,
        "issuer_not_trusted"
      );
      await refused(
        await world({ issuer: null }).call(bearer(claims())),
        401,
        "issuer_not_trusted"
      );
    });

    it("refuses an approved issuer without the Control Plane scopes", async () => {
      const w = world({ issuer: { allowedScopes: ["identity:link-user"] } });
      await refused(await w.call(bearer(claims())), 401, "issuer_not_trusted");
    });
  });

  describe("assertion", () => {
    it("refuses a bad signature", async () => {
      const w = world({ signatureValid: false });
      await refused(await w.call(bearer(claims())), 401, "invalid_assertion");
      expect(w.kratos).toEqual([]);
    });

    it("refuses another purpose, an unknown intent, or a missing commandId", async () => {
      const w = world();
      for (const over of [
        { purpose: "access-grant" },
        { intent: "takeover" },
        { commandId: undefined },
      ]) {
        await refused(
          await w.call(bearer(claims(over))),
          401,
          "invalid_assertion"
        );
      }
      expect(w.kratos).toEqual([]);
    });

    // Catches: a replayed assertion minting a second link.
    it("refuses a replay of the same assertion", async () => {
      const w = world();
      const c = claims();
      expect((await w.call(bearer(c))).status).toBe(200);
      await refused(await w.call(bearer(c)), 401, "invalid_assertion");
      expect(w.kratos).toHaveLength(1);
    });
  });

  describe("account: by the federated link, never by email", () => {
    it("finds the person by (issuer id, sub) only", async () => {
      const w = world();
      await w.call(bearer(claims({ email: "owner@example.test" })));
      expect(w.linkLookups).toEqual([["issuer-cp", "cp-user-1"]]);
    });

    it("refuses a subject nobody on the pod is linked to", async () => {
      const w = world();
      await refused(
        await w.call(bearer(claims({ sub: "cp-user-2" }))),
        404,
        "unknown_account"
      );
      expect(w.kratos).toEqual([]);
    });
  });

  it("rate limits links per person", async () => {
    const w = world();
    for (let i = 0; i < ACCOUNT_ACCESS_PER_IDENTITY.limit; i += 1) {
      expect((await w.call(bearer(claims()))).status).toBe(200);
    }
    await refused(await w.call(bearer(claims())), 429, "rate_limited");
    expect(w.kratos).toHaveLength(ACCOUNT_ACCESS_PER_IDENTITY.limit);
  });

  it("answers 503 when Kratos cannot mint the link", async () => {
    const w = world({ kratosFails: true });
    await refused(await w.call(bearer(claims())), 503, "recovery_unavailable");
    expect(w.audits).toEqual([]);
  });
});
