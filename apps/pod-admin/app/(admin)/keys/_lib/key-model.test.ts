import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isLiveKey,
  categoryLabel,
  categorize,
  holderHref,
  holderName,
  keyHref,
  keyStatus,
  managedKeys,
  normalizeScopes,
  isPodAppAccessKey,
  keySpaceOptions,
  keyTypeCounts,
  queryKeys,
  type UnifiedKey,
  keysOfHolderHref,
  KEY_STATUS_FILTERS,
} from "./key-model";
import { en, fr } from "./copy";

const key = (over: Partial<UnifiedKey>): UnifiedKey => ({
  id: "k1",
  keyName: "k",
  keyPrefix: "synap_",
  isActive: true,
  ...over,
});

describe("categorize", () => {
  it.each([
    [{ keyType: "is_internal" }, "system"],
    [{ keyType: "service" }, "service"],
    [{ keyType: "hub_inbound", linkedUserId: "u1" }, "agent"],
    [
      {
        keyType: "hub_inbound",
        linkedUserId: "u1",
        hubId: "integration:cli:abc",
      },
      "cli",
    ],
    [{ keyType: "hub_inbound" }, "system"],
    [{ keyType: "system" }, "system"],
    [{ keyType: "user_pat" }, "operator"],
    [{ keyType: null }, "operator"],
    // A person's app sign-in token is held by the person, yet it is an app's.
    [{ keyType: "app_person", holder: { kind: "person", name: "Ada" } }, "app"],
  ] as const)("%o → %s", (over, expected) => {
    expect(categorize(key(over))).toBe(expected);
  });

  // App and computer keys are minted `user_pat` (app-connect.ts,
  // machine-connect.ts): only the holder keeps them out of "Operator".
  it.each([
    [{ keyType: "user_pat", holder: { kind: "app", name: "Invoicer" } }, "app"],
    [
      { keyType: "user_pat", holder: { kind: "computer", name: "Studio" } },
      "computer",
    ],
    [
      { keyType: "user_pat", holder: { kind: "agent", name: "Claude" } },
      "agent",
    ],
    [
      { keyType: "user_pat", holder: { kind: "person", name: "Ada" } },
      "operator",
    ],
    [{ keyType: "user_pat", holder: null }, "operator"],
    // keyType still wins where it is the real signal.
    [{ keyType: "service", holder: { kind: "agent", name: "x" } }, "service"],
    [
      { keyType: "is_internal", holder: { kind: "agent", name: "x" } },
      "system",
    ],
  ] as const)("holder %o → %s", (over, expected) => {
    expect(categorize(key(over))).toBe(expected);
  });

  it("labels app, computer and agent with the vocabulary's nouns", () => {
    expect(categoryLabel("app")).toBe("Connected app");
    expect(categoryLabel("computer")).toBe("Computer");
    expect(categoryLabel("agent")).toBe("Agent");
    // The rest come from the keys catalog, in en and fr (P2 slice 8).
    expect(categoryLabel("cli")).toBe("Command line");
    setAmbientCatalogLocale("fr");
    try {
      expect(categoryLabel("cli")).toBe("Ligne de commande");
      expect(categoryLabel("system")).toBe("Système");
    } finally {
      setAmbientCatalogLocale("en");
    }
  });
});

describe("holderName", () => {
  it("names the app, computer or agent that holds a key, never a person", () => {
    expect(holderName(key({ holder: { kind: "app", name: "Invoicer" } }))).toBe(
      "Invoicer"
    );
    expect(holderName(key({ holder: { kind: "person", name: "Ada" } }))).toBe(
      null
    );
    expect(holderName(key({ holder: { kind: "computer", name: "  " } }))).toBe(
      null
    );
    expect(holderName(key({}))).toBe(null);
  });
});

describe("holderHref", () => {
  it("opens an app's key on its app page; other holders have none here", () => {
    expect(
      holderHref(
        key({ holder: { kind: "app", name: "Invoicer", appId: "app_x" } })
      )
    ).toBe("/applications/key/app_x");
    // An older pod sends no id: no link rather than a broken one.
    expect(holderHref(key({ holder: { kind: "app", name: "Invoicer" } }))).toBe(
      null
    );
    // An agent's key with no holder id has nowhere to open.
    expect(holderHref(key({ holder: { kind: "agent", name: "Claude" } }))).toBe(
      null
    );
  });
});

describe("keyStatus", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-12T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("revoked wins over any expiry", () => {
    expect(
      keyStatus({ isActive: false, expiresAt: "2030-01-01T00:00:00Z" })
    ).toEqual({ kind: "down", label: "Revoked" });
  });

  it("past expiry is expired", () => {
    expect(
      keyStatus({ isActive: true, expiresAt: "2026-10-11T00:00:00Z" })
    ).toEqual({ kind: "stale", label: "Expired" });
  });

  it("within a week is expiring soon", () => {
    expect(
      keyStatus({ isActive: true, expiresAt: "2026-10-15T00:00:00Z" })
    ).toEqual({ kind: "stale", label: "Expiring soon" });
  });

  it("no expiry or a far one is active", () => {
    expect(keyStatus({ isActive: true })).toEqual({
      kind: "healthy",
      label: "Works",
      quiet: true,
    });
    expect(
      keyStatus({ isActive: true, expiresAt: "2027-01-01T00:00:00Z" })
    ).toEqual({
      kind: "healthy",
      label: "Works",
      quiet: true,
    });
  });

  // Deny by default (P5): an active key with no live grant may touch nothing.
  // Rules out: "Active" read off isActive + expiry alone (the Synap AI key
  // before the person sets its access said "Active").
  it.each(["ungranted", "ended"] as const)(
    "an active key whose access is %s says No access, a warning",
    (access) => {
      expect(keyStatus({ isActive: true, access })).toEqual({
        kind: "stale",
        label: en["status.noAccess"],
      });
      // It outranks "expiring soon": the key does nothing already.
      expect(
        keyStatus({ isActive: true, expiresAt: "2026-10-15T00:00:00Z", access })
      ).toEqual({ kind: "stale", label: "No access" });
    }
  );

  it("a granted key stays Active; revoked and expired still win over no access", () => {
    expect(keyStatus({ isActive: true, access: "granted" })).toEqual({
      kind: "healthy",
      label: "Works",
      quiet: true,
    });
    expect(keyStatus({ isActive: false, access: "ungranted" }).label).toBe(
      "Revoked"
    );
    expect(
      keyStatus({
        isActive: true,
        expiresAt: "2026-10-11T00:00:00Z",
        access: "ungranted",
      }).label
    ).toBe("Expired");
  });

  it("No access has its copy in both catalogs", () => {
    expect(en["status.noAccess"]).toBe("No access");
    expect(fr["status.noAccess"]).toBe("Aucun accès");
  });
});

describe("queryKeys status filter: expiry only", () => {
  // `live` holds expired keys too: it says what it leaves out, never "Active".
  it("names the default filter by its exception", () => {
    expect(KEY_STATUS_FILTERS[0]).toEqual({
      key: "live",
      label: "Not revoked",
    });
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-12T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("a key with no access that expires soon is still in the expiring filter", () => {
    const soon = key({
      id: "soon",
      expiresAt: "2026-10-15T00:00:00Z",
      access: "ungranted",
    });
    expect(
      queryKeys(
        [soon],
        { search: "", type: null, status: "expiring" },
        "recent"
      ).map((k) => k.id)
    ).toEqual(["soon"]);
  });
});

describe("normalizeScopes", () => {
  it("accepts an array, a comma list, or nothing", () => {
    expect(normalizeScopes(["a", "b"])).toEqual(["a", "b"]);
    expect(normalizeScopes("a, b,,c ")).toEqual(["a", "b", "c"]);
    expect(normalizeScopes(null)).toEqual([]);
    expect(normalizeScopes("")).toEqual([]);
  });
});

describe("holderHref", () => {
  it("opens a computer's key on its computer (the key's holder id)", () => {
    expect(
      holderHref(
        key({ userId: "c 1", holder: { kind: "computer", name: "devbox" } })
      )
    ).toBe("/devices/c%201");
  });

  it("opens an agent's key on its agent page (the key's holder id)", () => {
    expect(
      holderHref(
        key({ userId: "ag 1", holder: { kind: "agent", name: "Claude" } })
      )
    ).toBe("/agents/ag%201");
  });

  it("is null for every other holder, and for a computer key with no holder id", () => {
    for (const kind of ["app", "person"] as const)
      expect(
        holderHref(key({ userId: "u", holder: { kind, name: "x" } }))
      ).toBeNull();
    expect(
      holderHref(key({ holder: { kind: "computer", name: "devbox" } }))
    ).toBeNull();
    expect(holderHref(key({ userId: "u", holder: null }))).toBeNull();
  });
});

describe("keyHref", () => {
  it("opens the holder's page first, even for a space key", () => {
    expect(
      keyHref(
        key({
          userId: "c1",
          workspaceId: "ws1",
          holder: { kind: "computer", name: "devbox" },
        })
      )
    ).toBe("/devices/c1");
  });

  it("opens a space key with no holder page on its space's keys tab", () => {
    expect(
      keyHref(
        key({
          id: "k 1",
          workspaceId: "ws1",
          holder: { kind: "person", name: "x" },
        })
      )
    ).toBe("/keys?space=ws1&focus=k%201");
  });

  it("is null for a pod-wide key with no holder page", () => {
    expect(keyHref(key({ workspaceId: null, holder: null }))).toBeNull();
    expect(keyHref(key({}))).toBeNull();
  });
});

describe("a pod app's access key is the app's, not a key to manage", () => {
  const podAppKey = key({
    id: "pod",
    keyType: "hub_inbound",
    linkedUserId: "me",
    holder: { kind: "app", name: "Studio", appId: "app_1" },
  });
  const appConnectKey = key({
    id: "ac",
    keyType: "user_pat",
    holder: { kind: "app", name: "My app", appId: "app_2" },
  });
  const signIn = key({
    id: "si",
    keyType: "app_person",
    holder: { kind: "person", name: "Ada" },
  });
  const cli = key({
    id: "cli",
    keyType: "hub_inbound",
    linkedUserId: "me",
    hubId: "integration:cli:1",
    holder: { kind: "person", name: "Ada" },
  });

  it("recognises only the pod app's hourly key", () => {
    expect(isPodAppAccessKey(podAppKey)).toBe(true);
    expect(isPodAppAccessKey(appConnectKey)).toBe(false);
    expect(isPodAppAccessKey(signIn)).toBe(false);
    expect(isPodAppAccessKey(cli)).toBe(false);
  });

  it("leaves it out of the keys list, live or revoked, and keeps the rest", () => {
    const revokedPod = { ...podAppKey, id: "pod-old", isActive: false };
    expect(
      managedKeys([podAppKey, appConnectKey, signIn, cli, revokedPod]).map(
        (k) => k.id
      )
    ).toEqual(["ac", "si", "cli"]);
  });

  it("a sign-in token keeps its App badge", () => {
    expect(categoryLabel(categorize(signIn))).toBe(categoryLabel("app"));
  });
});

describe("queryKeys — the list toolbar", () => {
  const DAY = 86_400_000;
  const now = Date.now();
  const keys: UnifiedKey[] = [
    key({
      id: "a",
      keyName: "beta deploy",
      keyType: "service",
      createdAt: new Date(now - 3 * DAY),
      lastUsedAt: new Date(now - DAY),
      scope: ["hub-protocol.read"],
    }),
    key({
      id: "b",
      keyName: "Alpha laptop",
      holder: { kind: "computer", name: "Antoine's Mac" } as never,
      createdAt: new Date(now - DAY),
      expiresAt: new Date(now + 2 * DAY),
    }),
    key({
      id: "c",
      keyName: "gamma",
      isActive: false,
      createdAt: new Date(now - 5 * DAY),
    }),
    key({
      id: "d",
      keyName: "delta",
      expiresAt: new Date(now - DAY),
      createdAt: new Date(now - 2 * DAY),
      lastUsedAt: new Date(now - 3 * DAY),
    }),
  ];
  const ids = (ks: UnifiedKey[]) => ks.map((k) => k.id);
  const q = { search: "", type: null, status: "live" as const };

  it("Active (the default) is every key not revoked, newest first", () => {
    expect(ids(queryKeys(keys, q, "recent"))).toEqual(["b", "d", "a"]);
  });

  it("status: expiring soon, expired, revoked, all", () => {
    expect(
      ids(queryKeys(keys, { ...q, status: "expiring" }, "recent"))
    ).toEqual(["b"]);
    expect(ids(queryKeys(keys, { ...q, status: "expired" }, "recent"))).toEqual(
      ["d"]
    );
    expect(ids(queryKeys(keys, { ...q, status: "revoked" }, "recent"))).toEqual(
      ["c"]
    );
    expect(queryKeys(keys, { ...q, status: "all" }, "recent")).toHaveLength(4);
  });

  it("type narrows to one category", () => {
    expect(ids(queryKeys(keys, { ...q, type: "computer" }, "recent"))).toEqual([
      "b",
    ]);
    expect(ids(queryKeys(keys, { ...q, type: "service" }, "recent"))).toEqual([
      "a",
    ]);
  });

  it("search matches name, holder, type and scopes, every word, any case", () => {
    expect(ids(queryKeys(keys, { ...q, search: "MAC" }, "recent"))).toEqual([
      "b",
    ]);
    expect(
      ids(queryKeys(keys, { ...q, search: "service read" }, "recent"))
    ).toEqual(["a"]);
    expect(queryKeys(keys, { ...q, search: "beta nope" }, "recent")).toEqual(
      []
    );
  });

  it("orders by oldest, name (case-blind) and last use (never used last)", () => {
    expect(ids(queryKeys(keys, q, "oldest"))).toEqual(["a", "d", "b"]);
    expect(ids(queryKeys(keys, q, "name"))).toEqual(["b", "a", "d"]);
    expect(ids(queryKeys(keys, q, "last-used"))).toEqual(["a", "d", "b"]);
  });

  it("type counts follow the search and status, not the type filter", () => {
    const counts = keyTypeCounts(keys, { search: "", status: "all" });
    expect(counts.get("computer")).toBe(1);
    expect(counts.get("service")).toBe(1);
    expect(counts.get("operator")).toBe(2);
    expect(
      keyTypeCounts(keys, { search: "mac", status: "live" }).get("service")
    ).toBeUndefined();
  });
});

describe("keysOfHolderHref: an agent's page opens its keys", () => {
  it("narrows the Keys list to the holder, and the list reads it as its search", () => {
    const href = keysOfHolderHref("Scout & Co");
    expect(href).toBe("/keys?q=Scout%20%26%20Co");
    expect(new URL(href, "https://pod.test").searchParams.get("q")).toBe(
      "Scout & Co"
    );
  });
});

describe("queryKeys space filter (a space's Keys door)", () => {
  const keys = [
    key({ id: "here", workspaceId: "ws1" }),
    key({ id: "there", workspaceId: "ws2" }),
    key({ id: "podwide", workspaceId: null }),
  ];
  const ids = (space: string | null) =>
    queryKeys(keys, { search: "", type: null, status: "all", space }, "name")
      .map((k) => k.id)
      .sort();

  it("keeps only the keys confined to the space, all of them without one", () => {
    expect(ids("ws1")).toEqual(["here"]);
    expect(ids(null)).toEqual(["here", "podwide", "there"]);
  });
});

describe("keySpaceOptions", () => {
  const spaces = [
    { id: "ws1", name: "B" },
    { id: "ws2", name: "A" },
    { id: "ws3", name: "C" },
  ];
  it("offers the spaces holding a key, and the chosen one even with none", () => {
    const keys = [key({ workspaceId: "ws1" })];
    expect(keySpaceOptions(spaces, keys, null).map((o) => o.id)).toEqual([
      "ws1",
    ]);
    expect(keySpaceOptions(spaces, keys, "ws3").map((o) => o.id)).toEqual([
      "ws1",
      "ws3",
    ]);
  });
});

describe("isLiveKey: which keys offer Rotate", () => {
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  it.each([
    ["no expiry", { isActive: true, expiresAt: null }, true],
    ["a later expiry", { isActive: true, expiresAt: at(60_000) }, true],
    ["expired", { isActive: true, expiresAt: at(-60_000) }, false],
    ["revoked or switched off", { isActive: false, expiresAt: null }, false],
  ])("%s", (_state, key, live) => {
    expect(isLiveKey(key)).toBe(live);
  });
});
