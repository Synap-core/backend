import { describe, it, expect, vi, afterEach } from "vitest";
import {
  catalogDetailHref,
  catalogFreshness,
  catalogKindLabel,
  countNoun,
  describeInstall,
  installBlockedHint,
  tabLabel,
} from "./catalog-model";
import { createT } from "@synap-core/types/i18n";
import { en, fr } from "./install-copy";

afterEach(() => vi.useRealTimers());

describe("catalogKindLabel", () => {
  it("names each catalog kind from the registry, tool-family kinds apart", () => {
    expect(catalogKindLabel("workspace")).toBe("Space");
    expect(catalogKindLabel("automation")).toBe("Automation");
    expect(catalogKindLabel("cell")).toBe("Cell");
    expect(catalogKindLabel("capability")).toBe("Capability");
    expect(catalogKindLabel("skill")).toBe("Skill");
  });
});

describe("countNoun", () => {
  it("uses the registry's singular and plural", () => {
    expect(countNoun("automation", 1)).toBe("1 automation");
    expect(countNoun("automation", 3)).toBe("3 automations");
    expect(countNoun("view", 2)).toBe("2 views");
    // A capability's actions (its verbs) are not a registry kind: their
    // curated plural, never the singular (founder dogfood of B1: "9 action").
    expect(countNoun("verb", 1)).toBe("1 action");
    expect(countNoun("verb", 9)).toBe("9 actions");
  });
});

describe("catalogDetailHref", () => {
  it("carries kind and source, and encodes a cell's package/key slug", () => {
    expect(
      catalogDetailHref({
        kind: "cell",
        slug: "charts/bar",
        source: "https://cp.synap.live",
      })
    ).toBe(
      "/marketplace/charts%2Fbar?kind=cell&source=https%3A%2F%2Fcp.synap.live"
    );
  });
});

describe("catalogFreshness", () => {
  const now = new Date("2026-10-13T12:00:00.000Z");
  const source = {
    source: "https://cp.synap.live",
    name: "Synap",
    enabled: true,
    lastSyncAt: "2026-10-13T11:55:00.000Z",
    unreachable: false,
  };

  it("is null with no enabled source (the empty state speaks instead)", () => {
    expect(catalogFreshness([])).toBeNull();
    expect(catalogFreshness([{ ...source, enabled: false }])).toBeNull();
  });

  it("says where the catalog is from and when it was refreshed", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    expect(catalogFreshness([source])).toBe("From Synap · refreshed 5m ago.");
  });

  it("says plainly when the source could not be reached", () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    expect(catalogFreshness([{ ...source, unreachable: true }])).toMatch(
      /^Couldn't reach Synap at the last attempt \(5m ago\)/
    );
  });

  it("says a source that never synced has not synced yet", () => {
    expect(catalogFreshness([{ ...source, lastSyncAt: null }])).toMatch(
      /has not synced yet/
    );
  });
});

describe("describeInstall", () => {
  it("the guides an install left off go with it, whatever its kind", () => {
    const guidesOff = {
      count: 2,
      guides: [{ id: "g1", name: "Greet members", url: "/open/skill/g1" }],
      forOthers:
        "1 guide came with this and is off: a pod admin can turn it on.",
      message: "…",
    };
    for (const kind of ["template", "capability", "skill"])
      expect(
        describeInstall({
          status: "installed",
          result: { kind, guidesOff },
        } as never).guidesOff
      ).toEqual({
        guides: guidesOff.guides,
        forOthers: guidesOff.forOthers,
      });
    expect(
      describeInstall({
        status: "installed",
        result: { kind: "skill" },
      } as never)
    ).not.toHaveProperty("guidesOff");
  });

  it("a proposal is not an install", () => {
    const s = describeInstall({
      status: "proposed",
      proposalId: "p-1",
      reviewUrl: "https://pod/open/p-1",
    });
    expect(s).toMatchObject({ tone: "stale", proposalId: "p-1" });
    expect(s.sentence).toMatch(/Sent for review/);
  });

  it("a template names a new space apart from an existing one", () => {
    expect(
      describeInstall({
        status: "installed",
        result: { kind: "template", workspaceId: "ws-1", created: true },
      })
    ).toMatchObject({
      tone: "healthy",
      workspaceId: "ws-1",
      sentence: "A new space was created from this package.",
    });
    expect(
      describeInstall({
        status: "installed",
        result: { kind: "template", workspaceId: "ws-1", created: false },
      }).sentence
    ).toMatch(/^Already installed/);
  });

  it("a template whose living layers failed says so and how to resume", () => {
    const s = describeInstall({
      status: "installed",
      result: {
        kind: "template",
        workspaceId: "ws-1",
        created: true,
        layers: [
          {
            layer: "post-workspace",
            status: "failed",
            message: "A rule could not be saved.",
          },
        ],
      },
    });
    expect(s.tone).toBe("stale");
    expect(s.sentence).toContain("A rule could not be saved.");
    expect(s.sentence).toContain("Install again to resume.");
  });

  it("a template that only waits for the person's key says for what, never to install again", () => {
    const s = describeInstall({
      status: "installed",
      result: {
        kind: "template",
        workspaceId: "ws-1",
        created: true,
        layers: [
          { layer: "post-workspace", status: "failed", message: "1 item(s)" },
        ],
        waitsForSetup: ["Apify API token", "Unipile API key"],
      },
    });
    expect(s).toMatchObject({
      tone: "stale",
      workspaceId: "ws-1",
      waitsForSetup: ["Apify API token", "Unipile API key"],
      sentence:
        "The space is there. It waits for: Apify API token, Unipile API key.",
    });
  });

  it("automations report created, reused and failed items", () => {
    const s = describeInstall({
      status: "installed",
      result: {
        kind: "automation",
        automations: [
          { name: "A", status: "created" },
          { name: "B", status: "reused" },
          { name: "C", status: "error", message: "bad flow" },
        ],
      },
    });
    expect(s.tone).toBe("stale");
    expect(s.sentence).toBe(
      "Added 1 automation. 1 automation was already there. 1 automation could not be added: C (bad flow)."
    );
  });

  it("views report created, updated and failed", () => {
    expect(
      describeInstall({
        status: "installed",
        result: {
          kind: "view",
          created: ["Board"],
          updated: ["Calendar", "Table"],
          failed: [],
        },
      }).sentence
    ).toBe("Added 1 view. Updated 2 views.");
  });

  // The pod's real capability result: `created` is the applier's ledger (an
  // object, never a boolean) and `connection` the installed card's own. The
  // old test fed `created: false`, a shape the pod never sends, so "Installed."
  // with a healthy tone passed for a tool that could not run (founder dogfood,
  // 13 Dec 2026).
  const capability = (connection: unknown, status = "created") => ({
    status: "installed" as const,
    result: {
      kind: "capability",
      key: "github",
      created: { container: { id: "c-1", status }, tools: [] },
      webhooks: [],
      ...(connection === undefined ? {} : { connection }),
    },
  });

  it("a tool whose account is not connected is never healthy", () => {
    const s = describeInstall(capability({ required: true, state: "missing" }));
    expect(s.tone).toBe("stale");
    expect(s.sentence).toBe("Installed. Not connected yet.");
    expect(s.connection).toEqual({ required: true, state: "missing" });
  });

  it("reads healthy only when connected, or when it needs no connection", () => {
    expect(
      describeInstall(capability({ required: true, state: "connected" }))
    ).toMatchObject({ tone: "healthy", sentence: "Installed." });
    expect(
      describeInstall(capability({ required: false, state: null }))
    ).toMatchObject({
      tone: "healthy",
      connection: { required: false, state: null },
    });
  });

  it("says an expired, unavailable or unchecked connection", () => {
    expect(
      describeInstall(capability({ required: true, state: "expired" }))
    ).toMatchObject({
      tone: "stale",
      sentence: "Installed. Needs you to reconnect.",
    });
    const unavailable = capability({ required: true, state: "unavailable" });
    expect(describeInstall(unavailable).tone).toBe("stale");
    expect(
      describeInstall(capability({ required: true, state: "unverified" }))
    ).toMatchObject({
      tone: "stale",
      sentence: "Installed. Could not check the connection.",
    });
  });

  it("claims nothing when the pod reports no connection", () => {
    const s = describeInstall(capability(undefined));
    expect(s.tone).toBe("stale");
    expect(s.connection).toBeNull();
    expect(s.sentence).toMatch(/Could not check the connection/);
  });

  it("a tool already there says it was brought up to date, off the ledger", () => {
    expect(
      describeInstall(
        capability({ required: true, state: "connected" }, "reused")
      ).sentence
    ).toBe("Already on your pod — the install brought it up to date.");
  });
});

describe("installBlockedHint", () => {
  const t = createT("en", { en, fr });

  it("says why Add is disabled — first unmet condition wins", () => {
    expect(
      installBlockedHint(t, {
        ok: false,
        missing: ["Token"],
        unconfirmed: true,
      })
    ).toBe("It can't be added until the problems above are fixed.");
    expect(
      installBlockedHint(t, {
        ok: true,
        missing: ["Token", "Region"],
        unconfirmed: true,
      })
    ).toBe("Fill in Token, Region first.");
    expect(
      installBlockedHint(t, { ok: true, missing: [], unconfirmed: true })
    ).toBe("Tick each box above, then add it.");
  });

  it("is null when Add can be pressed", () => {
    expect(
      installBlockedHint(t, { ok: true, missing: [], unconfirmed: false })
    ).toBeNull();
  });

  it("speaks the console's language", () => {
    expect(
      installBlockedHint(createT("fr", { en, fr }), {
        ok: true,
        missing: ["Jeton"],
        unconfirmed: false,
      })
    ).toBe("Remplissez d’abord Jeton.");
  });
});

describe("tabLabel", () => {
  it("adds a known count, and stays bare when it is not loaded", () => {
    expect(tabLabel("Installed", 14)).toBe("Installed (14)");
    expect(tabLabel("Sources", 0)).toBe("Sources (0)");
    expect(tabLabel("Installed", undefined)).toBe("Installed");
  });
});
