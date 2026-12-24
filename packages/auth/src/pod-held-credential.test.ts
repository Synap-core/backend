/**
 * The ONE pod-held-factor rule (account recovery, the Kratos settings hook and
 * the unlink confirm all ask it): a password/passkey, else an unused recovery
 * code; a failed read throws, never "no factor".
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BOOTSTRAP_PASSWORD_METADATA_KEY,
  accountHasPodHeldFactor,
  identityHasPodHeldCredential,
  kratosIdentityHasPodHeldCredential,
  passwordHashFingerprint,
  passwordNeverSet,
  recordBootstrapPasswordFingerprint,
} from "./pod-held-credential.js";
import { attachOidcCredentialToIdentity } from "./ory-kratos.js";

describe("identityHasPodHeldCredential", () => {
  it("a password or passkey is pod-held; Cloud oidc alone is not", () => {
    expect(
      identityHasPodHeldCredential({ credentials: { password: {} } })
    ).toBe(true);
    expect(identityHasPodHeldCredential({ credentials: { passkey: {} } })).toBe(
      true
    );
    expect(identityHasPodHeldCredential({ credentials: { oidc: {} } })).toBe(
      false
    );
    expect(identityHasPodHeldCredential(null)).toBe(false);
  });
});

describe("accountHasPodHeldFactor", () => {
  it("a credential answers without reading the codes", async () => {
    const unusedRecoveryCodes = vi.fn(async () => 0);
    await expect(
      accountHasPodHeldFactor("kid", {
        podHeldCredential: async () => true,
        unusedRecoveryCodes,
      })
    ).resolves.toBe(true);
    expect(unusedRecoveryCodes).not.toHaveBeenCalled();
  });

  it("without one, an unused recovery code is a pod-held factor", async () => {
    const podHeldCredential = vi.fn(async () => false);
    await expect(
      accountHasPodHeldFactor("kid", {
        podHeldCredential,
        unusedRecoveryCodes: async () => 2,
      })
    ).resolves.toBe(true);
    expect(podHeldCredential).toHaveBeenCalledWith("kid");
    await expect(
      accountHasPodHeldFactor("kid", {
        podHeldCredential,
        unusedRecoveryCodes: async () => 0,
      })
    ).resolves.toBe(false);
  });

  it("a failed read throws", async () => {
    await expect(
      accountHasPodHeldFactor("kid", {
        podHeldCredential: async () => false,
        unusedRecoveryCodes: async () => {
          throw new Error("db down");
        },
      })
    ).rejects.toThrow("db down");
  });
});

/**
 * Contract b64cc9f4, Pod item 2: a password NOBODY EVER SET (the random one a
 * federated door creates) is not a pod-held factor, and a password a person
 * set always is. Every shape below is what Kratos v1.3.1's admin
 * `GET /admin/identities/{id}?include_credential=password` returns.
 */
const BOOT_HASH = "$argon2id$v=19$m=65536,t=1,p=1$c2FsdA$Ym9vdHN0cmFw";
const PERSON_HASH = "$argon2id$v=19$m=65536,t=1,p=1$bmV3$cGVyc29uLXNldA";
const T0 = "2026-11-20T10:00:00.000000Z";

function identity(opts: {
  hash?: string;
  createdVia?: string | null;
  fingerprint?: string | null;
  identityCreated?: string;
  passwordCreated?: string;
  passwordUpdated?: string;
  extra?: Record<string, unknown>;
}) {
  return {
    id: "kid",
    created_at: opts.identityCreated ?? T0,
    metadata_public:
      opts.createdVia === null
        ? null
        : {
            createdVia: opts.createdVia ?? "federated-initial-owner-bootstrap",
          },
    metadata_admin:
      opts.fingerprint == null
        ? null
        : {
            [BOOTSTRAP_PASSWORD_METADATA_KEY]: {
              fingerprint: opts.fingerprint,
              recordedAt: T0,
            },
          },
    credentials: {
      password: {
        type: "password",
        identifiers: ["owner@example.com"],
        config: { hashed_password: opts.hash ?? BOOT_HASH },
        created_at: opts.passwordCreated ?? "2026-11-20T10:00:00.004211Z",
        updated_at: opts.passwordUpdated ?? "2026-11-20T10:00:00.004211Z",
      },
      ...opts.extra,
    },
  };
}

describe("a password nobody ever set (A: the recorded fingerprint)", () => {
  const fp = passwordHashFingerprint(BOOT_HASH);

  it("the bootstrap hash still in place: never set, not pod-held", () => {
    const i = identity({ fingerprint: fp });
    expect(passwordNeverSet(i)).toBe(true);
    expect(identityHasPodHeldCredential(i)).toBe(false);
  });

  // Catches: a person's REAL password read as never set. A set password has a
  // new salt and hash, whatever its timestamps say.
  it("a password a person set (new hash) is pod-held", () => {
    const i = identity({ fingerprint: fp, hash: PERSON_HASH });
    expect(passwordNeverSet(i)).toBe(false);
    expect(identityHasPodHeldCredential(i)).toBe(true);
  });

  // The CP OIDC attach PUT re-imports the SAME hash string and resets the
  // credential's timestamps: (A) must not care.
  it("timestamps reset by the OIDC attach do not matter under (A)", () => {
    const i = identity({
      fingerprint: fp,
      passwordCreated: "2026-11-27T08:00:00Z",
      passwordUpdated: "2026-11-27T08:00:00Z",
    });
    expect(passwordNeverSet(i)).toBe(true);
  });

  it("a fingerprint is never overruled by the (B) timestamps", () => {
    // B would say "never set" (fresh timestamps), A says the hash moved.
    const i = identity({ fingerprint: fp, hash: PERSON_HASH });
    expect(passwordNeverSet(i)).toBe(false);
  });

  it("an unreadable hash (credential config redacted) counts the password", () => {
    const i = identity({ fingerprint: fp });
    (i.credentials.password as { config: unknown }).config = {};
    expect(passwordNeverSet(i)).toBe(false);
    expect(identityHasPodHeldCredential(i)).toBe(true);
  });

  it("a passkey always counts, never-set password or not", () => {
    const i = identity({ fingerprint: fp, extra: { passkey: { config: {} } } });
    expect(identityHasPodHeldCredential(i)).toBe(true);
  });
});

describe("a password nobody ever set (B: no fingerprint, older identities)", () => {
  it("federated, created with the identity, never updated: never set", () => {
    const i = identity({});
    expect(passwordNeverSet(i)).toBe(true);
    expect(identityHasPodHeldCredential(i)).toBe(false);
  });

  it("the CP attach in the same bootstrap request (seconds later) still reads never set", () => {
    const i = identity({
      passwordCreated: "2026-11-20T10:00:03.5Z",
      passwordUpdated: "2026-11-20T10:00:03.5Z",
    });
    expect(passwordNeverSet(i)).toBe(true);
  });

  // Catches: a person's settings change. Kratos keeps created_at and moves
  // updated_at on every identity update.
  it("a password updated after creation counts", () => {
    const i = identity({ passwordUpdated: "2026-11-21T09:00:00Z" });
    expect(passwordNeverSet(i)).toBe(false);
    expect(identityHasPodHeldCredential(i)).toBe(true);
  });

  // An admin PUT (the later CP attach backfill, an operator password set)
  // re-imports the password with fresh created_at = updated_at: far from the
  // identity's creation, so it counts (fails closed).
  it("a password (re)created long after the identity counts", () => {
    const i = identity({
      passwordCreated: "2026-11-25T09:00:00Z",
      passwordUpdated: "2026-11-25T09:00:00Z",
    });
    expect(passwordNeverSet(i)).toBe(false);
  });

  it("an identity no federated door created counts its password", () => {
    expect(
      passwordNeverSet(identity({ createdVia: "self-registration" }))
    ).toBe(false);
    expect(passwordNeverSet(identity({ createdVia: null }))).toBe(false);
  });

  it("missing timestamps count the password", () => {
    const i = identity({});
    delete (i.credentials.password as { updated_at?: string }).updated_at;
    expect(passwordNeverSet(i)).toBe(false);
  });

  // Catches: (B) reaching NEW identities. From the cutoff on every identity
  // carries an (A) fingerprint; one without (its record failed) keeps its
  // password counted, whatever its timestamps say.
  it("an identity created after the fallback cutoff with no fingerprint counts its password", () => {
    const after = "2027-01-02T10:00:00.000000Z";
    const i = identity({
      identityCreated: after,
      passwordCreated: "2027-01-02T10:00:00.004211Z",
      passwordUpdated: "2027-01-02T10:00:00.004211Z",
    });
    expect(passwordNeverSet(i)).toBe(false);
    expect(identityHasPodHeldCredential(i)).toBe(true);
  });
});

describe("Kratos reads and writes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Catches: reading the identity without its password config, which makes
  // (A) unreadable and every new pod's owner look like it holds a password.
  it("the pod-held read asks Kratos for the password config", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () =>
        identity({ fingerprint: passwordHashFingerprint(BOOT_HASH) }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(kratosIdentityHasPodHeldCredential("kid")).resolves.toBe(
      false
    );
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain(
      "include_credential=password"
    );
  });

  it("records the fingerprint of the hash, never the hash, keeping other metadata", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ...identity({ createdVia: "federated-access-grant" }),
          metadata_admin: { other: 1 },
        }),
      })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    const now = new Date("2026-11-29T12:00:00Z");
    await expect(
      recordBootstrapPasswordFingerprint("kid", now)
    ).resolves.toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toMatch(/\/admin\/identities\/kid$/);
    expect(init.method).toBe("PATCH");
    const body = String(init.body);
    expect(body).not.toContain(BOOT_HASH);
    expect(JSON.parse(body)).toEqual([
      {
        op: "add",
        path: "/metadata_admin",
        value: {
          other: 1,
          [BOOTSTRAP_PASSWORD_METADATA_KEY]: {
            fingerprint: passwordHashFingerprint(BOOT_HASH),
            recordedAt: now.toISOString(),
          },
        },
      },
    ]);
  });

  it("a failed record never throws (the identity falls back to B)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("down");
      })
    );
    await expect(recordBootstrapPasswordFingerprint("kid")).resolves.toEqual({
      ok: false,
      reason: "network",
    });
  });

  // The CP OIDC attach (a full-replace PUT) must carry the fingerprint and the
  // same hash forward, or every owner whose attach ran would look like they
  // set a password.
  it("the CP OIDC attach keeps the fingerprint and the hash", async () => {
    const before = identity({
      fingerprint: passwordHashFingerprint(BOOT_HASH),
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ...before,
          schema_id: "default",
          state: "active",
        }),
      })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    await attachOidcCredentialToIdentity({
      kratosIdentityId: "kid",
      provider: "cp",
      subject: "cp-user-1",
    });
    const put = JSON.parse(
      String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body)
    );
    const after = {
      ...before,
      metadata_admin: put.metadata_admin,
      credentials: {
        ...before.credentials,
        password: {
          ...before.credentials.password,
          config: put.credentials.password.config,
          created_at: "2026-11-27T08:00:00Z",
          updated_at: "2026-11-27T08:00:00Z",
        },
      },
    };
    expect(passwordNeverSet(after)).toBe(true);
  });
});
