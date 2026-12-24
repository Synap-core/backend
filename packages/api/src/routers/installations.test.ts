/**
 * `installations.*` — pod admin's door to the one install flow (decision
 * 8023c577). The rules it asks are the services' own, tested in their
 * suites (request-installation, tool-install-settings); this pins what the
 * DOOR adds:
 *
 *   - a capability the pod does not have yet is checked first (settings,
 *     the computer, the permission) and added to the pod ONLY when that
 *     check refused it for the one reason left ("not on the pod yet"), then
 *     asked again: never a half-added tool when a setting is wrong;
 *   - a refusal is an answer with its problems by key, for the form;
 *   - only a signed-in person asks (a key never), and only for one of their
 *     own computers;
 *   - when the second ask fails AFTER the tool was added, the answer says
 *     it was added (`addedToPod`), refused or thrown;
 *   - the ask names the definition digest of the card; another is refused
 *     before anything is asked or added;
 *   - `forCapability` answers null for a capability with nothing to install
 *     on a computer (an answer, not a failure), and each computer carries
 *     its system as `process.platform` (the consent is keyed by it).
 *
 * The proof of presence is the step-up gate's (stubbed here to pass; the
 * real gate refusing a pod-admin session is in installations.pglite.test.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => ({
  onPod: null as null | Record<string, unknown>,
  catalog: null as null | Record<string, unknown>,
  asks: [] as Array<Record<string, unknown>>,
  answers: [] as Array<Record<string, unknown> | Error>,
  added: [] as Array<Record<string, unknown>>,
  computers: [
    {
      id: "pc-1",
      ownerUserId: "person-1",
      name: "Studio Mac",
      os: "darwin",
      arch: "arm64",
      installsFromPod: true,
      hostRunnerKey: true,
    },
  ],
}));

vi.mock("../utils/audit-log.js", () => ({ auditLog: async () => null }));
// The step-up gate passes (its refusal is pinned on PGlite), and its pass is accepted.
vi.mock("../services/presence/gate.js", () => ({
  passPresenceForAction: async () => ({
    verdict: { method: "passkey" },
    pass: {},
  }),
}));
vi.mock("../services/presence/pass.js", () => ({
  assertPresencePass: () => undefined,
}));
// The capability's name on the pod and the names of `list`: one row.
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const rows = [{ name: "Synap Recorder", key: "screen-recorder" }];
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "from", "where", "limit"]) chain[m] = () => chain;
  chain.then = (ok: (v: unknown) => unknown) => Promise.resolve(rows).then(ok);
  return { ...actual, db: chain };
});
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: async () => false,
}));
vi.mock(
  "../services/installations/installations.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadInstallableCapability: async () => h.onPod,
    loadPersonsComputer: async (personId: string, id: string) =>
      h.computers.find((c) => c.id === id && c.ownerUserId === personId) ??
      null,
    listInstallations: async () => [],
  })
);
vi.mock(
  "../services/installations/request-installation.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    loadCatalogCapability: async () => h.catalog,
    listPersonsComputers: async () => h.computers,
    requestInstallation: async (input: Record<string, unknown>) => {
      h.asks.push(input);
      const next = h.answers.shift();
      if (!next) throw new Error("no answer queued");
      if (next instanceof Error) throw next;
      return next;
    },
  })
);
vi.mock("../services/capabilities/marketplace-install.js", () => ({
  runMarketInstall: async (input: Record<string, unknown>) => {
    h.added.push(input);
    return { status: "installed", result: {} };
  },
}));

import { router } from "../trpc.js";
import { installationsRouter } from "./installations.js";

/**
 * Mounted as the pod mounts it, so each call's path is `installations.<proc>`:
 * the step-up gate reads `SENSITIVE_ACTIONS` by that full path (a caller of
 * the bare router would name it `request`, and no gate would run).
 */
const served = router({ installations: installationsRouter });
import { definitionDigestOf } from "../services/installations/install-consent.js";

const here = dirname(fileURLToPath(import.meta.url));
const RECORDER = JSON.parse(
  readFileSync(
    resolve(
      here,
      "../../../types/src/capability-manifest/__fixtures__/screen-recorder.computer.json"
    ),
    "utf8"
  )
) as Record<string, unknown>;

const caller = (userId = "person-1", signedIn = true) =>
  served.createCaller({
    authenticated: true,
    userId,
    ...(signedIn ? { session: { id: "s" } } : { keyType: "user_pat" }),
  } as never).installations;

const ASK = {
  capabilityKey: "screen-recorder",
  computerId: "pc-1",
  action: "install" as const,
  definitionDigest: definitionDigestOf(RECORDER),
  settings: { storage: "~/Recordings" },
};

beforeEach(() => {
  h.onPod = null;
  h.catalog = {
    name: "Screen recorder",
    installable: { manifest: RECORDER, kind: "tool" },
    runsOn: ["computer"],
  };
  h.asks = [];
  h.answers = [];
  h.added = [];
});

describe("installations.request", () => {
  it("on the pod already: one ask, applied", async () => {
    h.onPod = { manifest: RECORDER, kind: "tool" };
    h.answers.push({ status: "approved", installationId: "i-1", jobId: "j-1" });
    const out = await caller().request(ASK);
    expect(out).toEqual({
      status: "approved",
      installationId: "i-1",
      jobId: "j-1",
      addedToPod: false,
    });
    expect(h.asks).toHaveLength(1);
    expect(h.asks[0]).toMatchObject({
      userId: "person-1",
      agentUserId: null,
      capabilityKey: "screen-recorder",
      action: "install",
      settings: { storage: "~/Recordings" },
      fromCatalog: true,
    });
    expect(h.added).toEqual([]);
  });

  it("not on the pod: checked, added through the marketplace core, then installed", async () => {
    h.answers.push(
      {
        status: "refused",
        code: "NOT_INSTALLABLE",
        error: "screen-recorder is not on the pod yet",
        httpStatus: 409,
      },
      { status: "approved", installationId: "i-2", jobId: "j-2" }
    );
    const out = await caller().request(ASK);
    expect(out).toMatchObject({ status: "approved", addedToPod: true });
    expect(h.added).toEqual([
      {
        kind: "capability",
        slug: "screen-recorder",
        userId: "person-1",
        workspaceId: null,
        agentUserId: null,
      },
    ]);
    expect(h.asks).toHaveLength(2);
    expect(h.asks[1]).not.toHaveProperty("fromCatalog");
  });

  // Rules out: a tool added to the pod while its settings were refused.
  it("not on the pod and a setting is wrong: nothing added, problems by key", async () => {
    h.answers.push({
      status: "refused",
      code: "INVALID_SETTINGS",
      error: "The settings for screen-recorder are not valid",
      httpStatus: 400,
      problems: [{ key: "storage", message: "Storage folder is required" }],
    });
    const out = await caller().request({ ...ASK, settings: {} });
    expect(out).toEqual({
      status: "refused",
      code: "INVALID_SETTINGS",
      reason: null,
      error: "The settings for screen-recorder are not valid",
      problems: [{ key: "storage", message: "Storage folder is required" }],
      addedToPod: false,
    });
    expect(h.added).toEqual([]);
    expect(h.asks).toHaveLength(1);
  });

  it("a computer that cannot take it: refused with its reason, nothing added", async () => {
    h.answers.push({
      status: "refused",
      code: "CANNOT_INSTALL",
      reason: "INSTALLS_FROM_POD_OFF",
      error: 'Turn on "Installs from the pod" for Studio Mac first.',
      httpStatus: 409,
    });
    const out = await caller().request(ASK);
    expect(out).toMatchObject({
      status: "refused",
      code: "CANNOT_INSTALL",
      reason: "INSTALLS_FROM_POD_OFF",
      problems: [],
    });
    expect(h.added).toEqual([]);
  });

  // Rules out: consent given on one definition, another installed.
  it("a definition other than the card's: refused, nothing asked or added", async () => {
    const out = await caller().request({
      ...ASK,
      definitionDigest: "0".repeat(64),
    });
    expect(out).toMatchObject({
      status: "refused",
      code: "DEFINITION_CHANGED",
      addedToPod: false,
    });
    expect(h.asks).toEqual([]);
    expect(h.added).toEqual([]);
  });

  // Rules out: "nothing changed" said after the tool was added to the pod.
  it("added, then the second ask refuses: the refusal says it was added", async () => {
    h.answers.push(
      {
        status: "refused",
        code: "NOT_INSTALLABLE",
        error: "not on the pod yet",
        httpStatus: 409,
      },
      {
        status: "refused",
        code: "CANNOT_INSTALL",
        error: "the computer went away",
        httpStatus: 409,
      }
    );
    const out = await caller().request(ASK);
    expect(out).toMatchObject({
      status: "refused",
      code: "CANNOT_INSTALL",
      addedToPod: true,
    });
    expect(h.added).toHaveLength(1);
  });

  it("added, then the second ask throws: answered, saying it was added", async () => {
    h.answers.push(
      {
        status: "refused",
        code: "NOT_INSTALLABLE",
        error: "not on the pod yet",
        httpStatus: 409,
      },
      new Error("the database went away")
    );
    const out = await caller().request(ASK);
    expect(out).toMatchObject({
      status: "refused",
      code: "FAILED",
      error: "the database went away",
      addedToPod: true,
    });
  });

  it("maintain: a check or a removal is one ask, with no settings", async () => {
    h.onPod = { manifest: RECORDER, kind: "tool" };
    h.answers.push({ status: "approved", installationId: "i-1", jobId: "j" });
    const out = await caller().maintain({
      capabilityKey: "screen-recorder",
      computerId: "pc-1",
      action: "verify",
    });
    expect(out).toMatchObject({ status: "approved", addedToPod: false });
    expect(h.asks[0]).toMatchObject({ action: "verify", agentUserId: null });
    expect(h.asks[0]).not.toHaveProperty("settings");
    expect(h.asks[0]).not.toHaveProperty("fromCatalog");
  });

  it("a key never asks; another person's computer is not found", async () => {
    await expect(caller("person-1", false).request(ASK)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(caller("stranger").request(ASK)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(h.asks).toEqual([]);
  });
});

describe("installations.forCapability", () => {
  it("nothing to install on a computer: null", async () => {
    h.catalog = null;
    expect(
      await caller().forCapability({ capabilityKey: "web-read" })
    ).toBeNull();
  });

  it("the recorder: its computers with their system, settings, consent", async () => {
    const out = await caller().forCapability({
      capabilityKey: "screen-recorder",
    });
    expect(out).not.toBeNull();
    expect(out!.runsOn).toEqual(["computer"]);
    expect(out!.computers).toEqual([
      expect.objectContaining({
        id: "pc-1",
        os: "darwin",
        system: "macOS",
        canInstall: true,
      }),
    ]);
    expect(out!.settings?.fields.map((f) => f.key)).toEqual([
      "apps",
      "storage",
      "mode",
      "spoolLimitMb",
    ]);
    expect(out!.consent.loginItem?.name).toBe(
      "live.synap.tool.screen-recorder"
    );
    expect(out!.settingsProblem).toBeNull();
    expect(out!.name).toBe("Screen recorder");
    expect(out!.definitionDigest).toBe(definitionDigestOf(RECORDER));
  });

  // Rules out: a broken settings block read as "no settings".
  it("a settings block that fails the contract is said, never read as none", async () => {
    const broken = JSON.parse(JSON.stringify(RECORDER));
    broken.settings.fields[1].key = "Bad Key";
    h.onPod = { manifest: broken, kind: "tool" };
    const out = await caller().forCapability({
      capabilityKey: "screen-recorder",
    });
    expect(out!.settings).toBeNull();
    expect(out!.settingsProblem).toMatch(/settings/);
  });
});
