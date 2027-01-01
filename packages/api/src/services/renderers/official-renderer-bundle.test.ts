/**
 * The official renderer bundle's fetch and admission
 * (`installOfficialRendererBundle`): the Control Plane is the delivery gate,
 * Synap's signed index the authenticity check. Nothing is installed on any
 * refusal.
 *   - no CONTROL_PLANE_URL (a pod no control plane knows) → renderer_bundle_no_control_plane,
 *     nothing fetched;
 *   - a CONTROL_PLANE_URL over plain http (but localhost / 127.0.0.1) →
 *     renderer_bundle_insecure_control_plane, no credential minted;
 *   - no pod-signed credential (none, or only the legacy key) →
 *     renderer_bundle_pod_not_enrolled, nothing fetched;
 *   - CP 403 OFFICIAL_BUNDLE_PLAN_REQUIRED → renderer_bundle_plan_required, and
 *     CP 403 OFFICIAL_BUNDLE_POD_NOT_LIVE → renderer_bundle_pod_not_live;
 *   - CP 403 POD_JWT_REQUIRED → renderer_bundle_pod_not_enrolled;
 *   - AUTHENTICITY, through the real `assertOfficialDefinition` and
 *     `checkOfficialListing`: a definition the signed index lists under
 *     (`renderer-bundle`, slug) with the row's version and digest installs;
 *     a tampered one, an unlisted one, a version the index does not list are
 *     refused under enforcement (MARKET_OFFICIAL_UNVERIFIED); report mode
 *     logs and installs, as for every official kind; no trust anchor
 *     installs; a definition naming another slug or a row at another version
 *     than asked is refused in every mode;
 *   - VERSION: the CP row's `package.version` is what is checked and stored,
 *     never `_meta.version`;
 *   - the OUTCOME REPORT (plan fcd104ef §4.E): once the CP delivered a
 *     version, the attempt is reported (installed, or install_failed with
 *     its machine reason) with the install's timings; a refused fetch is
 *     not; the report is never awaited and never fails the install;
 *   - the METADATA read (`?meta=1`, lane I1 contract, plan ad703ccd §3b.1):
 *     the newest row or one version's, parsed; the same refusals; a malformed
 *     answer throws (an unread version is never "no update").
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";

const h = vi.hoisted(() => ({
  base: "https://cp.test" as string | null,
  auth: null as null | Record<string, unknown>,
  authCalls: 0,
  hashPasses: 0,
  signature: null as Record<string, unknown> | null,
  digests: new Map<string, { version: string; contentHash: string }>(),
  install: vi.fn(async (_def: unknown, opts: { version: string }) => ({
    slug: "synap-renderers",
    version: opts.version,
    setSha256: "x",
    cells: [],
  })),
  report: vi.fn(async (_report: Record<string, unknown>) => "sent"),
  installedVersion: vi.fn(
    async (_slug: string): Promise<string | null> => "h-000000000001"
  ),
  /** The part this pod runs: `full` (the default: a pod on a full bundle never reads the public part), `public`, or null (none). */
  installedPart: vi.fn(
    async (_slug: string): Promise<"full" | "public" | null> => "full"
  ),
}));

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  podCpAuthHeaders: async () => {
    h.authCalls += 1;
    return h.auth;
  },
  readMarketplaceSources: async () => ({
    sources: [],
    official: null,
    status: {},
    tombstones: {},
    officialSignature: h.signature,
  }),
  readOfficialCatalogDigest: async (kind: string, slug: string) => {
    const d = h.digests.get(`${kind}|${slug}`);
    return d
      ? { kind, slug, ...d, requiredTier: null, syncedAt: new Date() }
      : null;
  },
}));
// Counts every digest pass: `officialContentHash` canonicalises exactly once
// per hash, and the canonical form is imported across modules (a spy on
// `officialContentHash` itself would miss the call inside the index check).
vi.mock("@synap-core/types/marketplace-source", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@synap-core/types/marketplace-source")
    >();
  return {
    ...actual,
    canonicalDefinitionJson: (
      ...args: Parameters<typeof actual.canonicalDefinitionJson>
    ) => {
      h.hashPasses += 1;
      return actual.canonicalDefinitionJson(...args);
    },
  };
});
vi.mock("@synap-core/core/control-plane-url", () => ({
  controlPlaneBaseUrl: () => h.base,
}));
vi.mock("./install-renderer-bundle.js", () => ({
  installRendererBundle: h.install,
  readInstalledRendererBundleVersion: h.installedVersion,
  installedRendererBundlePart: h.installedPart,
}));
// The report's own transport is covered in renderer-bundle-outcome.test.ts.
vi.mock("./renderer-bundle-outcome.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reportRendererBundleOutcome: h.report,
}));
// The update row is the install doors' bookkeeping (its own pglite tests).
vi.mock("./renderer-bundle-update-state.js", () => ({
  clearAfterRendererBundleInstall: async () => undefined,
}));

import { officialContentHash } from "@synap/jobs/workers/marketplace-source-verify.js";
import {
  fetchOfficialRendererBundleMeta,
  installOfficialRendererBundle,
  officialRendererBundleCoverage,
  RENDERER_BUNDLE_INSECURE_CONTROL_PLANE,
  RENDERER_BUNDLE_NO_CONTROL_PLANE,
  RENDERER_BUNDLE_PLAN_REQUIRED,
  RENDERER_BUNDLE_POD_NOT_ENROLLED,
  RENDERER_BUNDLE_VERSION_GONE,
  RENDERER_BUNDLE_POD_NOT_LIVE,
  RENDERER_BUNDLE_PUBLIC_PART_REFUSED,
  SYNAP_RENDERERS_SLUG,
} from "./official-renderer-bundle.js";
import { RENDERER_BUNDLE_PUBLIC_PARTS } from "./renderer-bundle-part.js";

const POD_JWT = {
  via: "pod-jwt",
  headers: { Authorization: "Bearer pod.jwt" },
  bearer: "pod.jwt",
};
/** `_meta.version` is NOT the row's: the CP ignores it, so does the pod. */
const DEFINITION = {
  _meta: {
    slug: "synap-renderers",
    version: "1.0.0-build",
    kind: "renderer-bundle",
  },
  bundleApi: 1,
  reactVersion: "19.2.3",
  kitExports: ["Card"],
};
const HASH = officialContentHash("renderer-bundle", DEFINITION);
const VERSION = `h-${HASH.slice(0, 12)}`;
const TAMPERED = { ...DEFINITION, kitExports: ["Card", "Exfiltrate"] };

const KEY = (() => {
  const jwk = generateKeyPairSync("ed25519").publicKey.export({
    format: "jwk",
  }) as { x: string };
  return Buffer.from(jwk.x, "base64url").toString("base64");
})();
const okStatus = () => ({
  state: "ok",
  lastCheckAt: new Date().toISOString(),
  lastOkAt: new Date().toISOString(),
  validUntil: new Date(Date.now() + 7 * 864e5).toISOString(),
  keysVersion: null,
  keyFingerprint: "f".repeat(64),
  packageCount: 1,
  unverifiedRows: 0,
  message: null,
});
const ENV = [
  "SYNAP_CATALOG_PUBLIC_KEYS",
  "SYNAP_CATALOG_ENFORCE_SIGNATURE",
  "SYNAP_CATALOG_ALLOW_EXPIRED",
] as const;
const saved: Record<string, string | undefined> = {};
/** Operator keys set: the index is checked; `enforce` refuses. */
const signed = (enforce: boolean) => {
  process.env.SYNAP_CATALOG_PUBLIC_KEYS = KEY;
  if (enforce) process.env.SYNAP_CATALOG_ENFORCE_SIGNATURE = "1";
};

const fetchMock = vi.fn();
function answer(status: number, body: unknown) {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })
  );
}
/** The CP's row: `package.version` is the row's, `h-` + 12 hex of the digest. */
const served = (definition: unknown = DEFINITION, version = VERSION) =>
  answer(200, {
    package: {
      slug: "synap-renderers",
      version,
      displayName: "Synap renderers",
      description: "",
      category: "renderer-bundle",
      definition,
    },
  });
const install = (version: string | null = VERSION) =>
  installOfficialRendererBundle({
    slug: "synap-renderers",
    version,
    userId: "user-1",
  });
const refusal = async (p: Promise<unknown>) => {
  const err = (await p.catch((e: unknown) => e)) as {
    code?: string;
    cause?: { reasonCode?: string; code?: string };
  };
  return {
    code: err.code,
    reason: err.cause?.reasonCode ?? err.cause?.code,
  };
};

beforeEach(() => {
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  h.base = "https://cp.test";
  h.auth = POD_JWT;
  h.authCalls = 0;
  h.signature = okStatus();
  h.digests = new Map([
    [
      "renderer-bundle|synap-renderers",
      { version: VERSION, contentHash: HASH },
    ],
  ]);
  h.install.mockClear();
  h.installedPart.mockReset();
  h.installedPart.mockImplementation(async () => "full");
  delete process.env.SYNAP_CATALOG_SOURCE;
  h.report.mockClear();
  h.report.mockImplementation(async () => "sent");
  h.hashPasses = 0;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("installOfficialRendererBundle: delivery", () => {
  it("a pod with no control plane is refused before any fetch", async () => {
    h.base = null;
    expect(await refusal(install())).toEqual({
      code: "FORBIDDEN",
      reason: RENDERER_BUNDLE_NO_CONTROL_PLANE,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.install).not.toHaveBeenCalled();
  });

  it("a control plane over plain http is refused before any credential is minted", async () => {
    for (const base of [
      "http://cp.example.com",
      "http://10.0.0.5:3000",
      "ftp://cp.example.com",
      "not a url",
    ]) {
      h.base = base;
      expect(await refusal(install()), base).toEqual({
        code: "FORBIDDEN",
        reason: RENDERER_BUNDLE_INSECURE_CONTROL_PLANE,
      });
    }
    expect(h.authCalls).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.install).not.toHaveBeenCalled();
  });

  it("http on localhost or 127.0.0.1 is development, and goes on", async () => {
    for (const base of ["http://localhost:3000", "http://127.0.0.1:3000"]) {
      h.base = base;
      served();
      await install();
      expect(fetchMock.mock.calls.at(-1)![0]).toBe(
        `${base}/internal/renderer-bundles/synap-renderers/${VERSION}`
      );
    }
    expect(h.install).toHaveBeenCalledTimes(2);
  });

  it("a pod with no pod-signed credential is refused before any fetch", async () => {
    for (const auth of [
      null,
      { via: "internal-key", headers: { "X-Internal-Key": "k" } },
    ]) {
      h.auth = auth;
      expect(await refusal(install())).toEqual({
        code: "FORBIDDEN",
        reason: RENDERER_BUNDLE_POD_NOT_ENROLLED,
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the control plane's plan and not-running refusals keep their own reasons", async () => {
    for (const [code, reason] of [
      ["OFFICIAL_BUNDLE_PLAN_REQUIRED", RENDERER_BUNDLE_PLAN_REQUIRED],
      ["OFFICIAL_BUNDLE_POD_NOT_LIVE", RENDERER_BUNDLE_POD_NOT_LIVE],
    ] as const) {
      answer(403, { error: "no", code });
      expect(await refusal(install()), code).toEqual({
        code: "FORBIDDEN",
        reason,
      });
    }
    expect(h.install).not.toHaveBeenCalled();
  });

  it("the control plane asking for a pod-signed token reads as not enrolled", async () => {
    answer(403, { error: "no", code: "POD_JWT_REQUIRED" });
    expect(await refusal(install())).toEqual({
      code: "FORBIDDEN",
      reason: RENDERER_BUNDLE_POD_NOT_ENROLLED,
    });
  });

  it("an unknown bundle is NOT_FOUND", async () => {
    answer(404, { error: "Renderer bundle not found" });
    expect((await refusal(install())).code).toBe("NOT_FOUND");
  });

  it("an exact version the control plane no longer holds says a newer one replaced it", async () => {
    answer(404, { error: "Renderer bundle not found" });
    const err = (await install("h-gone").catch((e: unknown) => e)) as Error;
    expect(await refusal(Promise.reject(err))).toEqual({
      code: "NOT_FOUND",
      reason: RENDERER_BUNDLE_VERSION_GONE,
    });
    expect(err.message).toContain("a newer version replaced it");
    expect(err.message).toContain("h-gone");
  });

  it("a row with no version is not installed", async () => {
    answer(200, { package: { definition: DEFINITION } });
    expect((await refusal(install())).code).toBe("INTERNAL_SERVER_ERROR");
    expect(h.install).not.toHaveBeenCalled();
  });

  it("fetches with the pod-signed token and installs from source synap at the row's version", async () => {
    served();
    await install();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      `https://cp.test/internal/renderer-bundles/synap-renderers/${VERSION}`
    );
    expect((init as RequestInit).headers).toEqual(POD_JWT.headers);
    expect(h.install).toHaveBeenCalledWith(DEFINITION, {
      userId: "user-1",
      source: "synap",
      version: VERSION,
      contentHash: HASH,
      timer: expect.objectContaining({ time: expect.any(Function) }),
    });

    served();
    await install(null);
    expect(fetchMock.mock.calls[1]![0]).toBe(
      "https://cp.test/internal/renderer-bundles/synap-renderers"
    );
  });
});

describe("installOfficialRendererBundle: authenticity (the signed index)", () => {
  it("enforce: listed with the row's version and digest installs", async () => {
    signed(true);
    served();
    const out = await install();
    expect(out.version).toBe(VERSION);
    expect(h.install).toHaveBeenCalledTimes(1);
  });

  it("enforce: the definition is hashed ONCE, and the install gets that hash", async () => {
    signed(true);
    served();
    h.hashPasses = 0;
    await install();
    expect(h.hashPasses).toBe(1);
    expect(h.install.mock.calls[0]?.[1]).toMatchObject({ contentHash: HASH });
  });

  it("no trust anchor: still hashed once, for the install", async () => {
    h.digests.clear();
    served();
    h.hashPasses = 0;
    await install();
    expect(h.hashPasses).toBe(1);
    expect(h.install.mock.calls[0]?.[1]).toMatchObject({ contentHash: HASH });
  });

  it("enforce: a definition changed after signing is refused", async () => {
    signed(true);
    served(TAMPERED);
    expect(await refusal(install())).toEqual({
      code: "PRECONDITION_FAILED",
      reason: "MARKET_OFFICIAL_UNVERIFIED",
    });
    expect(h.install).not.toHaveBeenCalled();
  });

  it("enforce: a bundle the signed index does not list is refused", async () => {
    signed(true);
    h.digests.clear();
    served();
    expect(await refusal(install())).toEqual({
      code: "PRECONDITION_FAILED",
      reason: "MARKET_OFFICIAL_UNVERIFIED",
    });
    // Listed under another kind is not listed.
    h.digests.set("template|synap-renderers", {
      version: VERSION,
      contentHash: HASH,
    });
    served();
    expect((await refusal(install())).code).toBe("PRECONDITION_FAILED");
    expect(h.install).not.toHaveBeenCalled();
  });

  it("enforce: a row version the signed index does not list is refused", async () => {
    signed(true);
    served(DEFINITION, "h-000000000000");
    expect((await refusal(install("h-000000000000"))).code).toBe(
      "PRECONDITION_FAILED"
    );
    expect(h.install).not.toHaveBeenCalled();
  });

  it("report mode: a tampered or unlisted bundle is logged and installed, as every official kind", async () => {
    signed(false);
    served(TAMPERED);
    await install();
    h.digests.clear();
    served();
    await install();
    expect(h.install).toHaveBeenCalledTimes(2);
  });

  it("no trust anchor: installed unchecked, as every official kind", async () => {
    h.digests.clear();
    served(TAMPERED);
    await install();
    expect(h.install).toHaveBeenCalledTimes(1);
  });

  it("every mode: another slug, or a row at another version than asked, is refused", async () => {
    answer(200, {
      package: {
        version: VERSION,
        definition: { ...DEFINITION, _meta: { slug: "other" } },
      },
    });
    expect(await refusal(install())).toEqual({
      code: "PRECONDITION_FAILED",
      reason: "MARKET_OFFICIAL_UNVERIFIED",
    });
    served(DEFINITION, "h-111111111111");
    expect((await refusal(install())).code).toBe("PRECONDITION_FAILED");
    expect(h.install).not.toHaveBeenCalled();
  });

  it("enforce: Synap's catalog frozen, nothing installs", async () => {
    signed(true);
    h.signature = { ...okStatus(), state: "bad_signature", message: "no" };
    served();
    expect((await refusal(install())).code).toBe("PRECONDITION_FAILED");
    expect(h.install).not.toHaveBeenCalled();
  });
});

describe("fetchOfficialRendererBundleMeta (?meta=1)", () => {
  const META = {
    slug: "synap-renderers",
    version: VERSION,
    contentHash: HASH,
    publishedAt: "2026-11-22T10:00:00.000Z",
    retired: false,
  };

  it("reads the newest row's metadata with the pod-signed token", async () => {
    answer(200, { package: META });
    expect(
      await fetchOfficialRendererBundleMeta({ slug: "synap-renderers" })
    ).toEqual({
      slug: "synap-renderers",
      version: VERSION,
      contentHash: HASH,
      publishedAt: new Date(META.publishedAt),
      retired: false,
      // An answer with no notes (a control plane that sends none yet).
      changes: null,
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      "https://cp.test/internal/renderer-bundles/synap-renderers?meta=1"
    );
    expect((init as RequestInit).headers).toEqual(POD_JWT.headers);
  });

  // Catches: the notes the control plane sends never reaching the pass, or a
  // malformed note failing the whole read.
  it("reads the row's release notes when sent, dropping a malformed one", async () => {
    answer(200, {
      package: {
        ...META,
        changes: [
          { date: "2026-12-08", summary: "Tables are rebuilt." },
          { date: "yesterday", summary: "Not a date." },
        ],
      },
    });
    expect(
      (await fetchOfficialRendererBundleMeta({ slug: "synap-renderers" }))
        .changes
    ).toEqual([{ date: "2026-12-08", summary: "Tables are rebuilt." }]);
  });

  it("reads one version's row, retired included", async () => {
    answer(200, { package: { ...META, retired: true } });
    const meta = await fetchOfficialRendererBundleMeta({
      slug: "synap-renderers",
      version: VERSION,
    });
    expect(meta.retired).toBe(true);
    expect(fetchMock.mock.calls[0]![0]).toBe(
      `https://cp.test/internal/renderer-bundles/synap-renderers/${VERSION}?meta=1`
    );
  });

  it("the same refusals as the fetch", async () => {
    answer(403, { code: "OFFICIAL_BUNDLE_PLAN_REQUIRED" });
    expect(
      await refusal(
        fetchOfficialRendererBundleMeta({ slug: "synap-renderers" })
      )
    ).toEqual({ code: "FORBIDDEN", reason: RENDERER_BUNDLE_PLAN_REQUIRED });
    h.auth = null;
    expect(
      await refusal(
        fetchOfficialRendererBundleMeta({ slug: "synap-renderers" })
      )
    ).toEqual({ code: "FORBIDDEN", reason: RENDERER_BUNDLE_POD_NOT_ENROLLED });
  });

  // Catches: a half-read answer taken for "nothing new".
  it("a malformed answer throws, field by field", async () => {
    for (const broken of [
      { ...META, version: undefined },
      { ...META, contentHash: "" },
      { ...META, publishedAt: "not a date" },
      { ...META, retired: "no" },
      { ...META, slug: "acme-renderers" },
    ]) {
      answer(200, { package: broken });
      expect(
        (
          await refusal(
            fetchOfficialRendererBundleMeta({ slug: "synap-renderers" })
          )
        ).code
      ).toBe("INTERNAL_SERVER_ERROR");
    }
    // The definition is never asked for by a metadata read.
    expect(h.install).not.toHaveBeenCalled();
  });
});

describe("installOfficialRendererBundle: the outcome report (plan fcd104ef §4.E)", () => {
  it("a landed install reports installed, with the version, the set and the install's timings", async () => {
    served();
    await installOfficialRendererBundle({
      slug: "synap-renderers",
      version: VERSION,
      userId: "user-1",
      appliedBy: "automatic",
    });
    expect(h.report).toHaveBeenCalledTimes(1);
    const report = h.report.mock.calls[0]![0] as {
      summary: { phasesMs: Record<string, number>; totalMs: number };
    };
    expect(report).toMatchObject({
      slug: "synap-renderers",
      version: VERSION,
      phase: "installed",
      appliedBy: "automatic",
      setSha256: "x",
      summary: { outcome: "installed" },
    });
    expect(Object.keys(report.summary.phasesMs)).toEqual(
      expect.arrayContaining(["fetch", "parse", "admit"])
    );
    expect(report.summary.totalMs).toBeGreaterThanOrEqual(0);
  });

  it("a delivered version that fails to install reports install_failed with its machine reason, its own sentence and the version it kept", async () => {
    signed(true);
    served(TAMPERED);
    const failure = (await install().catch((e: unknown) => e)) as {
      message: string;
      cause?: { code?: string };
    };
    expect(failure.cause?.code).toBe("MARKET_OFFICIAL_UNVERIFIED");
    // Sent after the install gave up (the installed version is read first).
    await vi.waitFor(() => expect(h.report).toHaveBeenCalledTimes(1));
    expect(h.installedVersion).toHaveBeenCalledWith("synap-renderers");
    const report = h.report.mock.calls[0]![0] as { message?: string };
    expect(report).toMatchObject({
      slug: "synap-renderers",
      version: VERSION,
      phase: "install_failed",
      reasonCode: "MARKET_OFFICIAL_UNVERIFIED",
      appliedBy: "person",
      fromVersion: "h-000000000001",
      summary: { outcome: "failed" },
    });
    // The pod's own sentence: the TRPCError the install threw.
    expect(report.message).toBeTruthy();
    expect(report.message).toBe(failure.message);
  });

  it("a failed install whose installed version cannot be read is still reported, without it", async () => {
    h.installedVersion.mockRejectedValueOnce(new Error("db down"));
    signed(true);
    served(TAMPERED);
    await refusal(install());
    await vi.waitFor(() => expect(h.report).toHaveBeenCalledTimes(1));
    const report = h.report.mock.calls[0]![0] as Record<string, unknown>;
    expect(report.phase).toBe("install_failed");
    expect(report.fromVersion).toBeUndefined();
  });

  it("a refused or failed fetch is not reported: the control plane already knows", async () => {
    answer(403, { error: "no", code: "OFFICIAL_BUNDLE_PLAN_REQUIRED" });
    await install().catch(() => undefined);
    fetchMock.mockRejectedValueOnce(new Error("socket hang up"));
    await install().catch(() => undefined);
    expect(h.report).not.toHaveBeenCalled();
  });

  it("the report is not awaited: a report that never settles or fails does not hold or fail the install", async () => {
    h.report.mockImplementation(() => new Promise(() => undefined));
    served();
    expect((await install()).version).toBe(VERSION);
    h.report.mockImplementation(async () => "failed");
    served();
    expect((await install()).version).toBe(VERSION);
    expect(h.report).toHaveBeenCalledTimes(2);
  });
});

// ─── The public part (design 543b45b7, founder 14 Dec 2026) ──────────────────
describe("the public part: read when there is no plan or no control plane", () => {
  const PUBLIC_SLUG = "synap-renderers-public";
  const PUBLIC_DEF = {
    _meta: { slug: PUBLIC_SLUG, version: "x", kind: "renderer-bundle" },
    bundleApi: 1,
    reactVersion: "19.2.3",
    kitExports: ["SpatialButton"],
    part: "public",
    partOf: "synap-renderers",
    license: { spdx: "Apache-2.0", text: "Apache License 2.0" },
  };
  const PUBLIC_HASH = officialContentHash("renderer-bundle", PUBLIC_DEF);
  const PUBLIC_VERSION = `h-${PUBLIC_HASH.slice(0, 12)}`;
  const PUBLISHED = "2026-12-14T10:00:00.000Z";
  /** The catalog's public read: the whole row, its definition included. */
  const publicServed = (definition: unknown = PUBLIC_DEF) =>
    answer(200, {
      package: {
        slug: PUBLIC_SLUG,
        version: PUBLIC_VERSION,
        category: "renderer-bundle",
        versionPublishedAt: PUBLISHED,
        retired: null,
        definition,
      },
    });
  beforeEach(() => {
    h.installedPart.mockImplementation(async () => null);
    h.digests.set(`renderer-bundle|${PUBLIC_SLUG}`, {
      version: PUBLIC_VERSION,
      contentHash: PUBLIC_HASH,
    });
    signed(true);
  });
  const installNewest = () =>
    installOfficialRendererBundle({
      slug: "synap-renderers",
      userId: "user-1",
    });

  it("names Synap's own pack: the one pair is (synap-renderers, synap-renderers-public)", () => {
    expect(RENDERER_BUNDLE_PUBLIC_PARTS).toEqual({
      [SYNAP_RENDERERS_SLUG]: PUBLIC_SLUG,
    });
  });

  it("no control plane: the public part is read from Synap's catalog with no token, admitted against its own signed row and installed AS the pack", async () => {
    h.base = null;
    publicServed();
    await install(PUBLIC_VERSION);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      `https://api.synap.live/api/packages/${PUBLIC_SLUG}/${PUBLIC_VERSION}`
    );
    // The pod's level and nothing else: no token.
    expect((init as RequestInit | undefined)?.headers).toEqual({
      "X-Synap-Template-Level": expect.stringMatching(/^[1-9]\d*$/),
    });
    expect(h.authCalls).toBe(0);
    expect(h.install).toHaveBeenCalledTimes(1);
    const [def, opts] = h.install.mock.calls[0]! as unknown as [
      Record<string, unknown>,
      { version: string; contentHash: string },
    ];
    expect(def._meta).toMatchObject({ slug: "synap-renderers" });
    expect(def.part).toBe("public");
    expect(opts).toMatchObject({
      version: PUBLIC_VERSION,
      contentHash: PUBLIC_HASH,
    });
  });

  it("no plan: the control plane's refusal sends the pod to the public part on that same control plane", async () => {
    answer(403, { error: "no", code: "OFFICIAL_BUNDLE_PLAN_REQUIRED" });
    publicServed();
    await installNewest();
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "https://cp.test/internal/renderer-bundles/synap-renderers",
      `https://cp.test/api/packages/${PUBLIC_SLUG}?category=renderer-bundle`,
    ]);
    expect(h.install).toHaveBeenCalledTimes(1);
  });

  it("not enrolled: the public part, read with no token", async () => {
    h.auth = null;
    publicServed();
    await installNewest();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.install).toHaveBeenCalledTimes(1);
  });

  it("no public part in the catalog yet: the pod's own refusal stands (no plan), never 'not found'", async () => {
    answer(403, { error: "no", code: "OFFICIAL_BUNDLE_PLAN_REQUIRED" });
    answer(404, { error: "Package not found" });
    expect(await refusal(installNewest())).toEqual({
      code: "FORBIDDEN",
      reason: RENDERER_BUNDLE_PLAN_REQUIRED,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(h.install).not.toHaveBeenCalled();
  });

  it("a pod that runs the full bundle (its plan ended) keeps it: the refusal stands, nothing is read", async () => {
    h.installedPart.mockImplementation(async () => "full");
    answer(403, { error: "no", code: "OFFICIAL_BUNDLE_PLAN_REQUIRED" });
    expect(await refusal(installNewest())).toEqual({
      code: "FORBIDDEN",
      reason: RENDERER_BUNDLE_PLAN_REQUIRED,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.install).not.toHaveBeenCalled();
  });

  it("never for a pod that is not running, and never with the catalog switched off", async () => {
    answer(403, { error: "no", code: "OFFICIAL_BUNDLE_POD_NOT_LIVE" });
    expect((await refusal(installNewest())).reason).toBe(
      RENDERER_BUNDLE_POD_NOT_LIVE
    );
    process.env.SYNAP_CATALOG_SOURCE = "off";
    h.base = null;
    expect((await refusal(installNewest())).reason).toBe(
      RENDERER_BUNDLE_NO_CONTROL_PLANE
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.install).not.toHaveBeenCalled();
  });

  it("a public part that names another pack is refused, nothing installed", async () => {
    h.base = null;
    const other = { ...PUBLIC_DEF, partOf: "someone-else" };
    h.digests.set(`renderer-bundle|${PUBLIC_SLUG}`, {
      version: PUBLIC_VERSION,
      contentHash: officialContentHash("renderer-bundle", other),
    });
    publicServed(other);
    expect(await refusal(installNewest())).toEqual({
      code: "PRECONDITION_FAILED",
      reason: RENDERER_BUNDLE_PUBLIC_PART_REFUSED,
    });
    expect(h.install).not.toHaveBeenCalled();
  });

  it("the public part's own slug never installs as a second pack, even on a plan pod the control plane serves it to", async () => {
    answer(200, {
      package: {
        slug: PUBLIC_SLUG,
        version: PUBLIC_VERSION,
        category: "renderer-bundle",
        definition: PUBLIC_DEF,
      },
    });
    expect(
      await refusal(
        installOfficialRendererBundle({
          slug: PUBLIC_SLUG,
          version: PUBLIC_VERSION,
          userId: "user-1",
        })
      )
    ).toEqual({
      code: "PRECONDITION_FAILED",
      reason: RENDERER_BUNDLE_PUBLIC_PART_REFUSED,
    });
    expect(h.install).not.toHaveBeenCalled();
  });

  it("coverage: a plan is yes, its want is no, and anything else is no answer", async () => {
    const ask = () => officialRendererBundleCoverage(SYNAP_RENDERERS_SLUG);
    answer(200, { package: {} });
    expect(await ask()).toEqual({ covered: true, reasonCode: null });
    expect(fetchMock.mock.calls[0]![0]).toBe(
      "https://cp.test/internal/renderer-bundles/synap-renderers?meta=1"
    );
    answer(403, { error: "no", code: "OFFICIAL_BUNDLE_PLAN_REQUIRED" });
    // Never the public part, which any pod may read.
    expect(await ask()).toEqual({
      covered: false,
      reasonCode: RENDERER_BUNDLE_PLAN_REQUIRED,
    });
    answer(403, { error: "no", code: "OFFICIAL_BUNDLE_POD_NOT_LIVE" });
    expect(await ask()).toEqual({
      covered: null,
      reasonCode: RENDERER_BUNDLE_POD_NOT_LIVE,
    });
    answer(500, { error: "down" });
    expect((await ask()).covered).toBeNull();
    h.base = null;
    expect(await ask()).toEqual({
      covered: null,
      reasonCode: RENDERER_BUNDLE_NO_CONTROL_PLANE,
    });
    expect(h.install).not.toHaveBeenCalled();
  });

  it("the metadata read falls back too: the newest public row, its digest computed from what was served", async () => {
    h.base = null;
    publicServed();
    expect(
      await fetchOfficialRendererBundleMeta({ slug: "synap-renderers" })
    ).toEqual({
      slug: "synap-renderers",
      version: PUBLIC_VERSION,
      contentHash: PUBLIC_HASH,
      publishedAt: new Date(PUBLISHED),
      retired: false,
      changes: null,
    });
  });
});
