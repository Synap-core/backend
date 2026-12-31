/**
 * `marketplace` router — the pod-owned catalog door. The cache read, the
 * definition resolver, the install core and the source sync are each proven
 * in their own tests; here, the procedure wiring around them:
 *   • list reads only the sources that may serve now and names each entry's
 *     source and trust; `intent` keeps the packages that serve it, by the
 *     one test `findByIntent` uses;
 *   • get returns the row with its on-demand definition — never fetched for a
 *     showcase source — and a source that cannot serve is a field;
 *   • preflight discloses code / network reach and asks for the extra confirm
 *     on a trusted source only; a showcase has no preflight, and an added
 *     source's slug it does not list is NOT_FOUND (never Synap's entry);
 *   • an agent, an app or any key reads only Synap's catalog and trusted
 *     sources that let agents propose, and never the list of sources;
 *   • install: a person installs, an agent files the proposal path, any other
 *     key is refused; a person's confirms reach the core, an agent's never do;
 *     a person's install turns its actions on (`enableOnInstall: "all"`, from
 *     the server context), an agent's never does;
 *   • sources.*: reading is pod-admin; every CHANGE is a signed-in person's —
 *     an agent or any key is refused before anything is read or written; a
 *     key swapped between check and confirm is never pinned; a removed id
 *     re-added under another key is held on the key-change review.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import type * as Database from "@synap/database";
import { TRPCError } from "@trpc/server";

const m = vi.hoisted(() => ({
  query: vi.fn(),
  lookup: vi.fn(),
  resolve: vi.fn(),
  run: vi.fn(),
  preflight: vi.fn(),
  /** What the check of the pack's automations says. */
  refused: vi.fn(),
  /** What its capabilities need from the person. */
  needs: vi.fn(),
  stamps: vi.fn(),
  counts: vi.fn(),
  membership: vi.fn(),
  views: vi.fn(),
  fetchIndex: vi.fn(),
  verify: vi.fn(),
  syncNow: vi.fn(),
  deleteRows: vi.fn(),
  update: vi.fn(),
  record: vi.fn(),
  clear: vi.fn(),
  read: vi.fn(),
  isAdmin: vi.fn(),
  conn: vi.fn(),
  /** The caller's role in the space named. */
  spaceRole: vi.fn(),
}));

// The proof-of-presence mode (W3 slice 3) is a pod setting read from the
// database this file mocks: follow the env, as before the setting existed.
vi.mock("../services/presence/mode.js", async () =>
  (
    await import("../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: async () => false,
}));
vi.mock("../utils/workspace-role.js", () => ({
  isPodAdmin: (...a: unknown[]) => m.isAdmin(...a),
  getWorkspaceRole: async () => m.spaceRole(),
}));
vi.mock("../utils/tier-check.js", () => ({
  assertPackageTierAccess: async () => undefined,
}));
vi.mock("../services/preflight-compose-target.js", () => ({
  resolvePreflightComposeTarget: async () => undefined,
}));
vi.mock("../services/automations/refused-in-package.js", () => ({
  automationsRefusedLines: async () => m.refused() ?? [],
}));
// Its own reads: `create-from-definition.setup-guards.test.ts`.
vi.mock("../services/capabilities/pack-needs-setup.js", () => ({
  packNeedsSetup: async () => m.needs() ?? { accounts: [], unread: [] },
}));
vi.mock("../services/capabilities/catalog-cache-query.js", () => ({
  queryCatalogCache: (...a: unknown[]) => m.query(...a),
}));
vi.mock("../services/capabilities/marketplace-install.js", () => ({
  lookupCatalogEntry: (...a: unknown[]) => m.lookup(...a),
  resolveCatalogDefinition: (...a: unknown[]) => m.resolve(...a),
  resolveInstalledFlag: async () => undefined,
  runMarketInstall: (...a: unknown[]) => m.run(...a),
  resolveMarketInstallReach: async () => "space",
}));
// The person's live connections (the broker read): what `connect` is judged by.
vi.mock("../services/capabilities/capability-catalog.js", async (orig) => ({
  ...(await orig<object>()),
  loadConnState: (...a: unknown[]) => m.conn(...a),
}));
vi.mock("../services/capabilities/market-sources.js", () => ({
  listMarketSources: (...a: unknown[]) => m.views(...a),
  provenanceSlug: (_source: unknown, slug: string) => slug,
}));
vi.mock("@synap/jobs", () => ({
  CATALOG_KINDS: [
    "capability",
    "automation",
    "template",
    "cell",
    "skill",
    "view",
  ],
  fetchSourceIndex: (...a: unknown[]) => m.fetchIndex(...a),
  verifyIndex: (...a: unknown[]) => m.verify(...a),
  syncCatalogSourceNow: (...a: unknown[]) => m.syncNow(...a),
  deleteSourceRows: (...a: unknown[]) => m.deleteRows(...a),
}));
// Its own reads: `kinds-in-the-way.pglite.test.ts`.
vi.mock("../services/template-apply/kinds-in-the-way.js", () => ({
  kindsInTheWaySay: async (conflicts: Array<{ slug: string }>) =>
    conflicts.map((c) => `${c.slug} is in the way`),
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof Database>();
  const grouped = {
    from: () => grouped,
    where: () => grouped,
    groupBy: async () => m.counts(),
  };
  return {
    ...actual,
    db: { select: () => grouped },
    getCatalogSyncStamps: (...a: unknown[]) => m.stamps(...a),
    getWorkspaceMembership: (...a: unknown[]) => m.membership(...a),
    preflightWorkspaceFromDefinition: (...a: unknown[]) => m.preflight(...a),
    readMarketplaceSources: (...a: unknown[]) => m.read(...a),
    updateMarketplaceSources: (...a: unknown[]) => m.update(...a),
    recordMarketplaceSourceStatus: (...a: unknown[]) => m.record(...a),
    clearMarketplaceSourceStatus: (...a: unknown[]) => m.clear(...a),
  };
});

import { marketplaceRouter } from "./marketplace.js";

const CP = "https://cp.synap.live";
const WS = "11111111-1111-4111-8111-111111111111";
const FP = "3b9e41c0d27a88f10c5e6b93e4a27a12".padEnd(64, "0");

function caller(extra: Record<string, unknown> = {}) {
  return marketplaceRouter.createCaller({
    authenticated: true,
    userId: "user-1",
    session: { identity: { id: "user-1" } },
    ...extra,
  } as never);
}

/** The principals that may NEVER change a source, whatever role they hold. */
const NOT_A_PERSON: Record<string, Record<string, unknown>> = {
  agent: { agentUserId: "agent-1", keyType: "agent" },
  "API key": { keyType: "user_pat", session: null },
  "service key": { keyType: "service", session: null },
  "Hub key": { isHubProtocol: true, session: null },
  "key with a session": { keyType: "user_pat" },
};

const entry = (
  slug: string,
  name: string,
  kind = "capability",
  source = CP,
  listing: Record<string, unknown> | null = null
) => ({
  source,
  kind,
  slug,
  name,
  description: null,
  version: "1.0.0",
  tier: null,
  vendor: null,
  tags: null,
  contentHash: null,
  definition: null,
  listing,
});

function descriptor(over: Record<string, unknown> = {}) {
  return {
    id: "synap",
    cacheKey: CP,
    url: CP,
    name: "Synap",
    trust: "official",
    official: true,
    enabled: true,
    lockedOff: false,
    publicKey: null,
    keyFingerprint: null,
    agentsMayPropose: true,
    addedBy: null,
    addedAt: null,
    ...over,
  };
}
const SYNAP = {
  source: descriptor(),
  gate: { trust: "official", blocked: null },
  status: null,
};
const ACME = {
  source: descriptor({
    id: "acme",
    cacheKey: "acme",
    url: "https://acme.test/synap-index.json",
    name: "Acme",
    trust: "trusted",
    official: false,
    publicKey: "k",
    keyFingerprint: FP,
    agentsMayPropose: false,
  }),
  gate: { trust: "trusted", agentsMayPropose: false, blocked: null },
  status: {
    state: "ok",
    lastSyncAt: "2026-10-13T08:00:00.000Z",
    validUntil: "2030-01-01T00:00:00Z",
    packageCount: 1,
    lastOkAt: null,
    message: null,
  },
};
const SHOW = {
  source: descriptor({
    id: "show",
    cacheKey: "show",
    url: "https://show.test/synap-index.json",
    name: "Show",
    trust: "showcase",
    official: false,
    agentsMayPropose: false,
  }),
  gate: { trust: "showcase", blocked: null },
  status: {
    state: "ok",
    lastSyncAt: null,
    validUntil: "2030-01-01T00:00:00Z",
    packageCount: 1,
    lastOkAt: null,
    message: null,
  },
};
const BLOCKED = {
  ...ACME,
  source: { ...ACME.source, id: "gone", cacheKey: "gone", name: "Gone" },
  gate: { trust: "trusted", blocked: "key changed" },
  status: { ...ACME.status, state: "key_changed", pendingFingerprint: "ff" },
};

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.isAdmin.mockResolvedValue(true);
  m.conn.mockResolvedValue({
    providerConn: new Map(),
    providerAvailable: null,
    providerConnFault: null,
    vaultExists: new Set(),
    vaultMeta: new Map(),
    reauthConnIds: new Set(),
    broker: null,
  });
  m.views.mockResolvedValue([SYNAP, ACME, SHOW, BLOCKED]);
  m.counts.mockResolvedValue([
    { source: CP, count: 3 },
    { source: "acme", count: 1 },
  ]);
  m.stamps.mockResolvedValue({
    [`${CP}::capability`]: {
      lastSyncAt: "2026-10-13T08:00:00.000Z",
      lastStatus: "ok",
      lastCount: 2,
    },
    [`${CP}::template`]: {
      lastSyncAt: "2026-10-13T08:10:00.000Z",
      lastStatus: "ok",
      lastCount: 1,
    },
  });
  m.membership.mockResolvedValue({ role: "owner" });
  m.syncNow.mockResolvedValue(undefined);
  m.update.mockImplementation(
    async (fn: (c: unknown) => { result: unknown }) =>
      fn({
        sources: [
          { ...ACME.source, trust: "trusted", publicKey: "k", enabled: true },
        ],
        official: null,
        tombstones: {},
      }).result
  );
  m.read.mockResolvedValue({
    sources: [],
    official: null,
    status: {},
    tombstones: {},
  });
});

describe("marketplace.list", () => {
  it("reads only sources that may serve now, and names each entry's source and trust", async () => {
    m.query.mockResolvedValue([
      entry("zeta", "Zeta"),
      entry("alpha", "Alpha"),
      entry("crm", "CRM", "template", "acme"),
    ]);
    const out = await caller().list({ limit: 2 });
    expect(m.query).toHaveBeenCalledWith(
      expect.objectContaining({ sources: [CP, "acme", "show"] })
    );
    expect(out.entries.map((e) => e.id)).toEqual(["alpha", "acme/crm"]);
    expect(out.entries[1]).toMatchObject({
      objectKind: "workspace",
      source: "acme",
      sourceName: "Acme",
      trust: "trusted",
    });
    expect(out.total).toBe(3);
    expect(out.nextCursor).toBe(2);
    expect(out.sources[0]).toMatchObject({
      id: "synap",
      name: "Synap",
      lastSyncAt: "2026-10-13T08:10:00.000Z",
      packageCount: 3,
      state: "ok",
    });
    expect(out.sources.find((s) => s.id === "gone")).toMatchObject({
      state: "key_changed",
      blocked: "key changed",
      pendingFingerprint: "ff",
    });
  });

  it("filters to one source by id", async () => {
    m.query.mockResolvedValue([]);
    await caller().list({ query: "z", kind: "capability", source: "acme" });
    expect(m.query).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "z",
        kind: "capability",
        sources: ["acme"],
      })
    );
  });

  it("intent keeps only the packages that serve it, one that declares it first", async () => {
    m.query.mockResolvedValue([
      // Serves it by its words only ("transcribe media" in the description).
      {
        ...entry("whisper-notes", "Whisper notes"),
        description: "Notes that transcribe media you drop in.",
      },
      // Declares it (`provides`), and sorts last by name: the fact still leads.
      {
        ...entry("media-transcribe", "Zeta transcriber"),
        definition: { provides: ["transcribe_media"] },
      },
      // "transcribe" alone is not the intent: never a loose hit.
      {
        ...entry("audio-kit", "Audio kit"),
        description: "Record and transcribe.",
      },
      entry("crm", "CRM", "template"),
    ]);
    const out = await caller().list({ intent: "transcribe_media" });
    expect(out.entries.map((e) => e.slug)).toEqual([
      "media-transcribe",
      "whisper-notes",
    ]);
    expect(out.total).toBe(2);
  });

  it("a blank intent filters nothing", async () => {
    m.query.mockResolvedValue([entry("zeta", "Zeta"), entry("alpha", "Alpha")]);
    const out = await caller().list({ intent: "  " });
    expect(out.entries.map((e) => e.slug)).toEqual(["alpha", "zeta"]);
  });

  it("Synap's catalog stays listed through a signature freeze; the sources say why, once", async () => {
    const sentence =
      "Synap's catalog failed its signature check: bad. Installs and automatic updates from it are paused; what is already listed stays listed.";
    m.views.mockResolvedValue([
      {
        ...SYNAP,
        gate: { trust: "official", blocked: sentence },
        signature: {
          standing: {
            mode: "enforce",
            verified: false,
            blocked: sentence,
            notice: sentence,
          },
          status: { state: "bad_signature", keyFingerprint: FP },
        },
      },
      ACME,
    ]);
    m.query.mockResolvedValue([]);
    const out = await caller().list({});
    expect(m.query).toHaveBeenCalledWith(
      expect.objectContaining({ sources: [CP, "acme"] })
    );
    expect(out.sources[0]).toMatchObject({
      id: "synap",
      state: "bad_signature",
      blocked: sentence,
      message: sentence,
      // Not verified: no fingerprint is claimed.
      keyFingerprint: null,
    });
  });

  it("Synap's row carries the signature notice and, once verified, the signing key", async () => {
    const unsigned =
      "Synap's catalog isn't signed yet. Installs work as before.";
    m.views.mockResolvedValue([
      {
        ...SYNAP,
        signature: {
          standing: {
            mode: "unsigned",
            verified: false,
            blocked: null,
            notice: unsigned,
          },
          status: null,
        },
      },
    ]);
    m.query.mockResolvedValue([]);
    expect((await caller().list({})).sources[0]).toMatchObject({
      state: "ok",
      blocked: null,
      message: unsigned,
      keyFingerprint: null,
    });
    m.views.mockResolvedValue([
      {
        ...SYNAP,
        signature: {
          standing: {
            mode: "enforce",
            verified: true,
            blocked: null,
            notice: null,
          },
          status: { state: "ok", keyFingerprint: FP },
        },
      },
    ]);
    expect((await caller().list({})).sources[0]).toMatchObject({
      state: "ok",
      message: null,
      keyFingerprint: FP,
    });
  });

  it("Synap's catalog switched off lists nothing", async () => {
    m.views.mockResolvedValue([
      {
        ...SYNAP,
        source: descriptor({ enabled: false }),
        gate: {
          trust: "official",
          blocked: "Synap's catalog is turned off on this pod.",
        },
      },
    ]);
    m.query.mockResolvedValue([]);
    await caller().list({});
    expect(m.query).toHaveBeenCalledWith(
      expect.objectContaining({ sources: [] })
    );
  });

  it("a blocked source lists nothing, even when asked for by name", async () => {
    m.query.mockResolvedValue([]);
    await caller().list({ source: "gone" });
    expect(m.query).toHaveBeenCalledWith(
      expect.objectContaining({ sources: [] })
    );
  });
});

describe("marketplace.get", () => {
  it("returns the row with its definition resolved on demand", async () => {
    m.lookup.mockResolvedValue(entry("crm", "CRM", "template"));
    m.resolve.mockResolvedValue({ workspaceName: "CRM" });
    const out = await caller().get({ kind: "template", slug: "crm" });
    expect(m.lookup).toHaveBeenCalledWith("template", "crm", undefined);
    expect(out).toMatchObject({
      name: "CRM",
      source: "synap",
      trust: "official",
      installMode: "install",
      definition: { workspaceName: "CRM" },
      definitionError: null,
      installed: null,
    });
  });

  it("never fetches a showcase entry — it opens the publisher's page", async () => {
    m.lookup.mockResolvedValue(
      entry("crm", "CRM", "template", "show", {
        definitionUrl: "https://show.test/crm.json",
        sha256: "a",
        installUrl: "https://show.test/install",
      })
    );
    const out = await caller().get({
      kind: "template",
      slug: "crm",
      source: "show",
    });
    expect(m.resolve).not.toHaveBeenCalled();
    expect(out).toMatchObject({
      installMode: "open_site",
      openUrl: "https://show.test/install",
      definition: null,
      id: "show/crm",
    });
  });

  it("reports a definition the source cannot serve as a field, not a failure", async () => {
    m.lookup.mockResolvedValue(entry("crm", "CRM", "template"));
    m.resolve.mockRejectedValue(new Error("Marketplace source unreachable"));
    const out = await caller().get({ kind: "template", slug: "crm" });
    expect(out.definition).toBeNull();
    expect(out.definitionError).toBe("Marketplace source unreachable");
  });

  it("is NOT_FOUND for an entry the cache does not hold", async () => {
    m.lookup.mockResolvedValue(null);
    await expect(
      caller().get({ kind: "capability", slug: "nope" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("marketplace — what an agent or a key may read", () => {
  const OPTED_IN = {
    ...ACME,
    source: {
      ...ACME.source,
      id: "open",
      cacheKey: "open",
      name: "Open",
      agentsMayPropose: true,
    },
    gate: { ...ACME.gate, agentsMayPropose: true },
  };

  beforeEach(() => {
    m.views.mockResolvedValue([SYNAP, ACME, SHOW, OPTED_IN]);
  });

  for (const [who, ctx] of Object.entries(NOT_A_PERSON)) {
    it(`list from an ${who}: Synap and opted-in sources only, no source list`, async () => {
      m.query.mockResolvedValue([]);
      const out = await caller(ctx).list();
      expect(m.query).toHaveBeenCalledWith(
        expect.objectContaining({ sources: [CP, "open"] })
      );
      expect(out.sources).toEqual([]);
    });
  }

  it("asking for a hidden source by name reads nothing", async () => {
    m.query.mockResolvedValue([]);
    await caller(NOT_A_PERSON.agent).list({ source: "show" });
    expect(m.query).toHaveBeenCalledWith(
      expect.objectContaining({ sources: [] })
    );
  });

  it("get and preflight of a hidden source are NOT_FOUND — nothing fetched", async () => {
    m.lookup.mockResolvedValue(
      entry("charts/bar", "Bar", "cell", "acme", {
        definitionUrl: "x",
        sha256: "y",
      })
    );
    for (const run of [
      () =>
        caller(NOT_A_PERSON["API key"]).get({
          kind: "cell",
          slug: "charts/bar",
          source: "acme",
        }),
      () =>
        caller(NOT_A_PERSON.agent).preflight({
          kind: "cell",
          slug: "charts/bar",
          source: "acme",
        }),
    ]) {
      await expect(run()).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect(m.resolve).not.toHaveBeenCalled();
  });

  it("a person still reads every source", async () => {
    m.query.mockResolvedValue([]);
    const out = await caller().list();
    expect(m.query).toHaveBeenCalledWith(
      expect.objectContaining({ sources: [CP, "acme", "show", "open"] })
    );
    expect(out.sources.map((s) => s.id)).toEqual([
      "synap",
      "acme",
      "show",
      "open",
    ]);
  });
});

describe("marketplace.preflight", () => {
  it("says who has to ask an admin: not a pod admin, not the space's owner", async () => {
    m.lookup.mockResolvedValue(entry("digest", "Digest", "automation"));
    m.resolve.mockResolvedValue({ automations: [{ name: "Digest" }] });
    const needs = async (isAdmin: boolean, role: string) => {
      m.isAdmin.mockResolvedValue(isAdmin);
      m.spaceRole.mockReturnValue(role);
      const out = await caller().preflight({
        kind: "automation",
        slug: "digest",
        workspaceId: WS,
      });
      return out.needsAdmin;
    };
    expect(await needs(false, "editor")).toBe(true);
    expect(await needs(false, "owner")).toBe(false);
    expect(await needs(true, "editor")).toBe(false);
  });

  it("an added source's slug it does not list is NOT_FOUND — never Synap's entry", async () => {
    m.lookup.mockResolvedValue(null);
    await expect(
      caller().preflight({ kind: "capability", slug: "gmail", source: "acme" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(m.resolve).not.toHaveBeenCalled();
  });

  it("with no cache row, Synap's catalog still re-resolves by key", async () => {
    m.lookup.mockResolvedValue(null);
    m.resolve.mockResolvedValue({ key: "gmail", tools: [] });
    const out = await caller().preflight({ kind: "capability", slug: "gmail" });
    expect(out).toMatchObject({ source: "synap", trust: "official" });
  });

  it("blocks a space-bound kind until a space is named", async () => {
    m.lookup.mockResolvedValue(entry("digest", "Digest", "automation"));
    m.resolve.mockResolvedValue({
      automations: [{ name: "Digest", triggerType: "cron" }],
    });
    const out = await caller().preflight({
      kind: "automation",
      slug: "digest",
    });
    expect(out.ok).toBe(false);
    expect(out.blockers).toEqual(["Choose the space to add it to."]);

    const named = await caller().preflight({
      kind: "automation",
      slug: "digest",
      workspaceId: WS,
    });
    expect(named.ok).toBe(true);
    expect(m.membership).toHaveBeenCalled();
  });

  it("refuses a space the caller is not a member of", async () => {
    m.lookup.mockResolvedValue(entry("digest", "Digest", "automation"));
    m.resolve.mockResolvedValue({ automations: [{ name: "Digest" }] });
    m.membership.mockResolvedValue(null);
    await expect(
      caller().preflight({
        kind: "automation",
        slug: "digest",
        workspaceId: WS,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("runs the workspace preflight core for a template", async () => {
    m.lookup.mockResolvedValue(entry("crm", "CRM", "template"));
    m.resolve.mockResolvedValue({ profiles: [{ slug: "deal" }] });
    const report = {
      dryRun: true,
      ok: false,
      profiles: {
        conflicts: [
          { slug: "contact", existingKind: "kind", declaredKind: "role" },
        ],
      },
    };
    m.preflight.mockResolvedValue(report);
    const out = await caller().preflight({ kind: "template", slug: "crm" });
    expect(out.workspace).toBe("creates");
    expect(out.report).toEqual(report);
    // The person reads what is in the way, not only that something is.
    expect(out.blockers).toContain("contact is in the way");
    expect(out.ok).toBe(false);
  });

  it("a template: says which automations the install will refuse", async () => {
    m.lookup.mockResolvedValue(entry("crm", "CRM", "template"));
    m.resolve.mockResolvedValue({ profiles: [{ slug: "deal" }] });
    m.preflight.mockResolvedValue({ dryRun: true, ok: true });
    m.refused.mockReturnValue(['Automation "Chase" will not be added: why']);
    const out = await caller().preflight({ kind: "template", slug: "crm" });
    expect(out.notices).toContain('Automation "Chase" will not be added: why');
  });

  it("a template: names what needs the person's own account, and stops nothing", async () => {
    m.lookup.mockResolvedValue(entry("crm", "CRM", "template"));
    m.resolve.mockResolvedValue({ profiles: [{ slug: "deal" }] });
    m.preflight.mockResolvedValue({ dryRun: true, ok: true });
    const read = () => caller().preflight({ kind: "template", slug: "crm" });
    expect((await read()).needsAccounts).toBeUndefined();
    m.needs.mockReturnValueOnce({ accounts: ["Apify"], unread: ["unipile"] });
    const out = await read();
    expect(out).toMatchObject({ ok: true, needsAccounts: ["Apify"] });
    expect(out.notices.join()).toContain("Could not check");
  });

  it("discloses code and network reach; asks for the extra confirm on a TRUSTED source only", async () => {
    const cell = {
      key: "bar",
      code: "export default 1",
      externalHosts: ["api.acme.test"],
    };
    m.resolve.mockResolvedValue(cell);
    m.lookup.mockResolvedValue(
      entry("charts/bar", "Bar", "cell", "acme", {
        definitionUrl: "x",
        sha256: "y",
      })
    );
    const trusted = await caller().preflight({
      kind: "cell",
      slug: "charts/bar",
      source: "acme",
    });
    expect(trusted.risks).toMatchObject({
      code: ["bar"],
      networkHosts: ["api.acme.test"],
    });
    expect(trusted.requires).toEqual({
      code: true,
      network: true,
      connectors: false,
    });
    expect(trusted).toMatchObject({ source: "acme", trust: "trusted" });

    m.lookup.mockResolvedValue(entry("charts/bar", "Bar", "cell"));
    const official = await caller().preflight({
      kind: "cell",
      slug: "charts/bar",
    });
    expect(official.risks.code).toEqual(["bar"]);
    expect(official.requires).toEqual({
      code: false,
      network: false,
      connectors: false,
    });
  });

  it("a capability that needs an account says how it connects BEFORE the install, and what only an admin can set up", async () => {
    m.lookup.mockResolvedValue(entry("github", "GitHub"));
    m.resolve.mockResolvedValue({
      profiles: [],
      capability: {
        key: "github",
        tools: [
          {
            name: "github",
            methods: [
              {
                key: "synap_app",
                label: "Synap's GitHub App",
                credentialRef: "nango://github",
                acts: "bot",
              },
            ],
          },
        ],
        skills: [{ name: "github_pr_get", requires: ["github"] }],
      },
    });
    m.conn.mockResolvedValue({
      providerConn: new Map(),
      providerAvailable: new Set(["notion"]),
      providerConnFault: null,
      vaultExists: new Set(),
      vaultMeta: new Map(),
      reauthConnIds: new Set(),
      broker: true,
    });
    const out = await caller().preflight({
      kind: "capability",
      slug: "github",
    });
    expect(out.connect).toMatchObject({
      recommended: "synap_app",
      connected: false,
      ways: [{ key: "synap_app", provider: "github", acts: "bot" }],
    });
    expect(out.setup).toEqual([
      { need: "not_offered", provider: "github", who: "admin" },
    ]);
    // Connecting is its own step now: no "connect after install" notice.
    expect(out.notices.join(" ")).not.toMatch(/after install/);

    m.conn.mockResolvedValue({
      providerConn: new Map([["github", "conn-1"]]),
      providerAvailable: new Set(["github"]),
      providerConnFault: null,
      vaultExists: new Set(),
      vaultMeta: new Map(),
      reauthConnIds: new Set(),
      broker: true,
    });
    const linked = await caller().preflight({
      kind: "capability",
      slug: "github",
    });
    expect(linked.connect).toMatchObject({
      connected: true,
      connectedWay: "synap_app",
    });
    expect(linked.setup).toEqual([]);
  });

  it("a package with no account to connect has no connect step", async () => {
    m.lookup.mockResolvedValue(entry("charts/bar", "Bar", "cell"));
    m.resolve.mockResolvedValue({ key: "bar" });
    const out = await caller().preflight({ kind: "cell", slug: "charts/bar" });
    expect(out.connect).toBeNull();
    expect(out.setup).toEqual([]);
  });

  it("a showcase entry has no preflight", async () => {
    m.lookup.mockResolvedValue(
      entry("crm", "CRM", "template", "show", {
        definitionUrl: "x",
        sha256: "y",
      })
    );
    await expect(
      caller().preflight({ kind: "template", slug: "crm", source: "show" })
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(m.resolve).not.toHaveBeenCalled();
  });
});

describe("marketplace.install", () => {
  it("a person installs directly through runMarketInstall, with their confirms", async () => {
    m.run.mockResolvedValue({ status: "installed", result: { kind: "view" } });
    const out = await caller().install({
      kind: "view",
      slug: "boards",
      source: "acme",
      workspaceId: WS,
      acknowledge: { code: true },
    });
    expect(out.status).toBe("installed");
    expect(m.run).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "view",
        slug: "boards",
        source: "acme",
        userId: "user-1",
        workspaceId: WS,
        agentUserId: null,
        acknowledge: { code: true },
        // Their Install click is the presence: it turns the actions on
        // (founder 13 Dec 2026, card tools-on-by-default on session 97983dfa).
        enableOnInstall: "all",
      })
    );
  });

  it("an agent's install takes the proposal path; its 'confirms' are dropped", async () => {
    m.run.mockResolvedValue({
      status: "proposed",
      proposalId: "p-1",
      reviewUrl: "/open/p-1",
    });
    const out = await caller({
      agentUserId: "agent-1",
      keyType: "agent",
    }).install({
      kind: "capability",
      slug: "gmail",
      acknowledge: { code: true, network: true },
    });
    expect(out.status).toBe("proposed");
    expect(m.run).toHaveBeenCalledWith(
      expect.objectContaining({
        agentUserId: "agent-1",
        acknowledge: undefined,
        // An agent's call turns nothing on, whatever it asks.
        enableOnInstall: "none",
      })
    );
  });

  // Catches: Pod updates' Renderers row with no person door (before, only an
  // agent's `market.install` could ask for Synap's renderers).
  it("a person installs Synap's renderer bundle through the same core", async () => {
    m.run.mockResolvedValue({
      status: "installed",
      result: { kind: "renderer-bundle", slug: "synap-renderers" },
    });
    const out = await caller().install({
      kind: "renderer-bundle",
      slug: "synap-renderers",
    });
    expect(out.status).toBe("installed");
    expect(m.run).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "renderer-bundle",
        slug: "synap-renderers",
        userId: "user-1",
        agentUserId: null,
      })
    );
  });

  it("refuses any other key before the install core runs", async () => {
    const err = await caller({ keyType: "service", session: null })
      .install({ kind: "capability", slug: "gmail" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(TRPCError);
    expect((err as TRPCError).code).toBe("FORBIDDEN");
    expect(m.run).not.toHaveBeenCalled();
  });
});

describe("marketplace.sources — who may change a source", () => {
  const mutations = {
    add: (c: ReturnType<typeof caller>) =>
      c.sources.add({ url: "https://acme.test" }),
    confirm: (c: ReturnType<typeof caller>) =>
      c.sources.confirm({
        url: "https://acme.test",
        trust: "trusted",
        keyFingerprint: FP,
      }),
    update: (c: ReturnType<typeof caller>) =>
      c.sources.update({ id: "acme", agentsMayPropose: true }),
    disable: (c: ReturnType<typeof caller>) =>
      c.sources.disable({ id: "synap", enabled: false }),
    remove: (c: ReturnType<typeof caller>) => c.sources.remove({ id: "acme" }),
    approveKeyChange: (c: ReturnType<typeof caller>) =>
      c.sources.approveKeyChange({ id: "acme", keyFingerprint: FP }),
  };

  for (const [who, ctx] of Object.entries(NOT_A_PERSON)) {
    for (const [name, run] of Object.entries(mutations)) {
      it(`refuses ${name} from an ${who}, before reading or writing anything`, async () => {
        const err = await run(caller(ctx)).catch((e) => e);
        expect(err).toBeInstanceOf(TRPCError);
        expect((err as TRPCError).code).toBe("FORBIDDEN");
        expect(m.fetchIndex).not.toHaveBeenCalled();
        expect(m.update).not.toHaveBeenCalled();
        expect(m.deleteRows).not.toHaveBeenCalled();
      });
    }
  }

  it("refuses a person who does not administer the pod", async () => {
    m.isAdmin.mockResolvedValue(false);
    await expect(mutations.remove(caller())).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(caller().sources.list()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(m.update).not.toHaveBeenCalled();
  });
});

describe("marketplace.sources — adding one", () => {
  const verified = (fingerprint: string | null, id = "acme") => ({
    ok: true,
    publicKey: fingerprint ? "k" : null,
    fingerprint,
    index: {
      source: { id, name: "Acme Labs", homepage: "https://acme.test" },
      expires: "2030-01-01T00:00:00Z",
      packages: [{}, {}],
    },
  });

  beforeEach(() => {
    m.fetchIndex.mockResolvedValue({
      ok: true,
      indexUrl: "https://new.test/synap-index.json",
      indexBytes: new Uint8Array(),
      signature: "sig",
    });
  });

  it("add returns who signs it, and writes nothing", async () => {
    m.verify.mockReturnValue(verified(FP, "new"));
    const out = await caller().sources.add({ url: "https://new.test" });
    expect(out).toMatchObject({
      id: "new",
      name: "Acme Labs",
      packageCount: 2,
      signed: true,
      keyFingerprint: FP,
      conflict: null,
    });
    expect(m.verify).toHaveBeenCalledWith(
      expect.objectContaining({ pinnedKey: null })
    );
    expect(m.update).not.toHaveBeenCalled();
  });

  it("add names an id already on the pod", async () => {
    m.verify.mockReturnValue(verified(FP, "acme"));
    const out = await caller().sources.add({ url: "https://new.test" });
    expect(out.conflict).toMatch(/already uses/);
  });

  it("add turns a refused index into a plain sentence", async () => {
    m.verify.mockReturnValue({
      ok: false,
      reason: "expired",
      message: "The index expired.",
    });
    await expect(
      caller().sources.add({ url: "https://new.test" })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "The index expired.",
    });
  });

  it("confirm pins the key ONLY when it is still the one the person confirmed", async () => {
    m.verify.mockReturnValue(verified("ffff".padEnd(64, "f"), "new"));
    await expect(
      caller().sources.confirm({
        url: "https://new.test",
        trust: "trusted",
        keyFingerprint: FP,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("confirm stores the pinned key, trust and who added it, then syncs", async () => {
    m.verify.mockReturnValue(verified(FP, "new"));
    m.views.mockResolvedValue([
      SYNAP,
      ACME,
      { ...ACME, source: { ...ACME.source, id: "new", cacheKey: "new" } },
    ]);
    await caller().sources.confirm({
      url: "https://new.test",
      trust: "trusted",
      keyFingerprint:
        "3B9E 41C0 D27A 88F1 0C5E 6B93 E4A2 7A12".toLowerCase() +
        "0".repeat(32),
      agentsMayPropose: true,
    });
    const next = m.update.mock.results[0];
    expect(next).toBeDefined();
    const written = (
      m.update.mock.calls[0]![0] as (c: unknown) => {
        sources: Array<Record<string, unknown>>;
      }
    )({
      sources: [],
      official: null,
      tombstones: {},
    }).sources[0];
    expect(written).toMatchObject({
      id: "new",
      url: "https://new.test/synap-index.json",
      trust: "trusted",
      publicKey: "k",
      keyFingerprint: FP,
      agentsMayPropose: true,
      addedBy: "user-1",
      enabled: true,
    });
    expect(m.syncNow).toHaveBeenCalledWith("new");
  });

  it("an unsigned source can only be a showcase", async () => {
    m.verify.mockReturnValue(verified(null, "new"));
    await expect(
      caller().sources.confirm({
        url: "https://new.test",
        trust: "trusted",
        keyFingerprint: null,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await caller()
      .sources.confirm({
        url: "https://new.test",
        trust: "showcase",
        keyFingerprint: null,
      })
      .catch(() => undefined);
    const written = (
      m.update.mock.calls[0]![0] as (c: unknown) => {
        sources: Array<Record<string, unknown>>;
      }
    )({
      sources: [],
      official: null,
      tombstones: {},
    }).sources[0];
    expect(written).toMatchObject({
      trust: "showcase",
      publicKey: null,
      agentsMayPropose: false,
    });
  });

  it("refuses an id that is already taken, inside the settings lock", async () => {
    m.verify.mockReturnValue(verified(FP, "acme"));
    await expect(
      caller().sources.confirm({
        url: "https://new.test",
        trust: "trusted",
        keyFingerprint: FP,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("marketplace.sources — a removed id added again", () => {
  const OLD_FP = "dddd".padEnd(64, "d");
  const NEW_FP = "eeee".padEnd(64, "e");
  const TOMBSTONE = {
    publicKey: "old-key",
    keyFingerprint: OLD_FP,
    removedAt: "2026-10-01T00:00:00Z",
  };
  const verified = (fingerprint: string | null) => ({
    ok: true,
    publicKey: fingerprint ? "new-key" : null,
    fingerprint,
    index: {
      source: { id: "old", name: "Old Labs" },
      expires: "2030-01-01T00:00:00Z",
      packages: [],
    },
  });
  /** Run the confirm's locked mutate against a pod that remembers `old`. */
  const mutateWith = (tombstones: Record<string, unknown>) =>
    (
      m.update.mock.calls[0]![0] as (c: unknown) => {
        sources: Array<Record<string, unknown>>;
        tombstones?: Record<string, unknown>;
        result: unknown;
      }
    )({ sources: [], official: null, tombstones });

  beforeEach(() => {
    m.fetchIndex.mockResolvedValue({
      ok: true,
      indexUrl: "https://old.test/synap-index.json",
      indexBytes: new Uint8Array(),
      signature: "sig",
    });
    m.read.mockResolvedValue({
      sources: [],
      official: null,
      status: {},
      tombstones: { old: TOMBSTONE },
    });
    m.update.mockImplementation(
      async (fn: (c: unknown) => { result: unknown }) =>
        fn({ sources: [], official: null, tombstones: { old: TOMBSTONE } })
          .result
    );
  });

  it("remove remembers the key the id was pinned to, under the same lock", async () => {
    m.update.mockResolvedValue(null);
    await caller().sources.remove({ id: "acme" });
    const out = (
      m.update.mock.calls[0]![0] as (c: unknown) => {
        sources: unknown[];
        tombstones?: Record<string, Record<string, unknown>>;
      }
    )({
      sources: [{ ...ACME.source }],
      official: null,
      tombstones: {},
    });
    expect(out.sources).toEqual([]);
    expect(out.tombstones?.acme).toMatchObject({
      publicKey: "k",
      keyFingerprint: FP,
    });
  });

  it("an unsigned showcase leaves no memory", async () => {
    m.update.mockResolvedValue(null);
    await caller().sources.remove({ id: "acme" });
    const out = (
      m.update.mock.calls[0]![0] as (c: unknown) => {
        tombstones?: unknown;
      }
    )({
      sources: [{ ...ACME.source, publicKey: null, keyFingerprint: null }],
      official: null,
      tombstones: {},
    });
    expect(out.tombstones).toBeUndefined();
  });

  it("add tells the person the id had another key; the same key is silent", async () => {
    m.verify.mockReturnValue(verified(NEW_FP));
    const changed = await caller().sources.add({ url: "https://old.test" });
    expect(changed).toMatchObject({
      conflict: null,
      previousKeyFingerprint: OLD_FP,
    });

    m.verify.mockReturnValue(verified(OLD_FP));
    const same = await caller().sources.add({ url: "https://old.test" });
    expect(same).toMatchObject({
      conflict: null,
      previousKeyFingerprint: null,
    });
  });

  it("add and confirm refuse an unsigned index for an id a signed source had", async () => {
    m.verify.mockReturnValue(verified(null));
    const preview = await caller().sources.add({ url: "https://old.test" });
    expect(preview.conflict).toMatch(/isn't signed, so it can't take that id/);
    await expect(
      caller().sources.confirm({
        url: "https://old.test",
        trust: "showcase",
        keyFingerprint: null,
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(m.record).not.toHaveBeenCalled();
  });

  it("a DIFFERENT key: added pinned to the old key, held on the key-change review", async () => {
    m.verify.mockReturnValue(verified(NEW_FP));
    await caller().sources.confirm({
      url: "https://old.test",
      trust: "trusted",
      keyFingerprint: NEW_FP,
    });
    const out = mutateWith({ old: TOMBSTONE, other: TOMBSTONE });
    expect(out.result).toBe("key_changed");
    expect(out.sources[0]).toMatchObject({
      id: "old",
      publicKey: "old-key",
      keyFingerprint: OLD_FP,
    });
    // The pinned key now carries the memory.
    expect(out.tombstones).toEqual({ other: TOMBSTONE });
    expect(m.record).toHaveBeenCalledWith(
      "old",
      expect.objectContaining({
        state: "key_changed",
        pendingPublicKey: "new-key",
        pendingFingerprint: NEW_FP,
      })
    );
    expect(m.syncNow).toHaveBeenCalledWith("old");
  });

  it("the SAME key: added as usual, no review", async () => {
    m.verify.mockReturnValue(verified(OLD_FP));
    await caller().sources.confirm({
      url: "https://old.test",
      trust: "trusted",
      keyFingerprint: OLD_FP,
    });
    const out = mutateWith({ old: TOMBSTONE });
    expect(out.result).toBe("fresh");
    expect(out.sources[0]).toMatchObject({
      publicKey: "new-key",
      keyFingerprint: OLD_FP,
    });
    expect(out.tombstones).toEqual({});
    expect(m.record).toHaveBeenCalledWith(
      "old",
      expect.objectContaining({ state: "pending", message: null })
    );
  });
});

describe("marketplace.sources — changing one", () => {
  it("Synap's source can be turned off, never removed", async () => {
    await expect(
      caller().sources.remove({ id: "synap" })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await caller().sources.disable({ id: "synap", enabled: false });
    const written = (
      m.update.mock.calls[0]![0] as (c: unknown) => {
        official: Record<string, unknown>;
      }
    )({
      sources: [],
      official: null,
      tombstones: {},
    }).official;
    expect(written).toMatchObject({ enabled: false, changedBy: "user-1" });
  });

  it("the console cannot turn on a catalog the server switched off", async () => {
    m.views.mockResolvedValue([
      { ...SYNAP, source: descriptor({ lockedOff: true, enabled: false }) },
    ]);
    await expect(
      caller().sources.disable({ id: "synap", enabled: true })
    ).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
  });

  it("remove drops the setting, the rows and the status", async () => {
    await caller().sources.remove({ id: "acme" });
    expect(m.deleteRows).toHaveBeenCalledWith("acme");
    expect(m.clear).toHaveBeenCalledWith("acme");
  });

  it("the agent opt-in only sticks on a trusted source", async () => {
    m.update.mockImplementation(
      async (fn: (c: unknown) => { sources: unknown[]; result: unknown }) => {
        const out = fn({
          sources: [
            {
              ...ACME.source,
              trust: "showcase",
              publicKey: null,
              agentsMayPropose: false,
            },
          ],
          official: null,
          tombstones: {},
        });
        m.record(out.sources);
        return out.result;
      }
    );
    await caller().sources.update({ id: "acme", agentsMayPropose: true });
    expect(m.record.mock.calls[0]![0]).toMatchObject([
      { agentsMayPropose: false },
    ]);
    await expect(
      caller().sources.update({ id: "acme", trust: "trusted" })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("approveKeyChange pins the new key only when it is the one the person compared", async () => {
    m.fetchIndex.mockResolvedValue({
      ok: true,
      indexUrl: "u",
      indexBytes: new Uint8Array(),
      signature: "s",
    });
    m.verify.mockReturnValue({
      ok: true,
      publicKey: "new-key",
      fingerprint: "aaaa".padEnd(64, "a"),
      index: {
        source: { id: "acme", name: "Acme" },
        expires: "2030-01-01T00:00:00Z",
        packages: [],
      },
    });
    await expect(
      caller().sources.approveKeyChange({ id: "acme", keyFingerprint: FP })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(m.update).not.toHaveBeenCalled();

    await caller().sources.approveKeyChange({
      id: "acme",
      keyFingerprint: "aaaa".padEnd(64, "a"),
    });
    expect(m.verify).toHaveBeenCalledWith(
      expect.objectContaining({ expectedSourceId: "acme" })
    );
    const written = (
      m.update.mock.calls[0]![0] as (c: unknown) => {
        sources: Array<Record<string, unknown>>;
      }
    )({
      sources: [{ ...ACME.source }],
      official: null,
      tombstones: {},
    }).sources[0];
    expect(written).toMatchObject({
      publicKey: "new-key",
      keyFingerprint: "aaaa".padEnd(64, "a"),
    });
    expect(m.record).toHaveBeenCalledWith(
      "acme",
      expect.objectContaining({ state: "pending", pendingFingerprint: null })
    );
    expect(m.syncNow).toHaveBeenCalledWith("acme");
  });
});
