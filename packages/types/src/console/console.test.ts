import { describe, expect, it } from "vitest";
import {
  CONSOLE_DOORS_PATH,
  CONSOLE_FEATURE_MARKS,
  CONSOLE_PAGE_FEATURES,
  CONSOLE_PAGES,
  DESKTOP_PLACE_CONSOLE_PAGE,
  POD_ADMIN_SYSTEM_SLUG,
  accessRequestConsoleTarget,
  consoleLink,
  consoleRoleFromWorkspaces,
  consoleViewFor,
  readViewAs,
  viewAsLevels,
  desktopPlaceConsoleTarget,
  isPodAdminMembership,
  consoleHref,
  consolePageServed,
  consolePath,
  consoleTargetAudience,
  consoleTargetVisibleTo,
  consoleVerbLabel,
  publishedConsoleOrigin,
  type ConsoleTarget,
} from "./index.js";
import { UIPreferencesSchema } from "../preferences/schemas.js";

const ORIGIN = "https://pod-admin.example.org";

describe("publishedConsoleOrigin", () => {
  it("reads podAdminUrl from the /doors body as a bare origin", () => {
    expect(
      publishedConsoleOrigin({ email: true, podAdminUrl: `${ORIGIN}/` })
    ).toBe(ORIGIN);
    expect(
      publishedConsoleOrigin({ podAdminUrl: "http://localhost:3005" })
    ).toBe("http://localhost:3005");
  });

  it("never guesses: absent, empty, non-http or garbage is null", () => {
    for (const body of [
      null,
      undefined,
      "https://x",
      {},
      { podAdminUrl: "" },
      { podAdminUrl: 42 },
      { podAdminUrl: "javascript:alert(1)" },
      { podAdminUrl: "ftp://pod-admin.example.org" },
      { podAdminUrl: "not a url" },
    ]) {
      expect(publishedConsoleOrigin(body), JSON.stringify(body)).toBeNull();
    }
  });
});

describe("consoleHref", () => {
  it("builds page links on the origin", () => {
    expect(consoleHref(ORIGIN, { page: "members" })).toBe(`${ORIGIN}/members`);
    expect(consoleHref(`${ORIGIN}/`, { page: "governance" })).toBe(
      `${ORIGIN}/approvals`
    );
    expect(consoleHref(ORIGIN, { page: "accountSecurity" })).toBe(
      `${ORIGIN}/settings/security`
    );
  });

  it("links the console's sign-in page for anyone, with no focus", () => {
    expect(consoleHref(`${ORIGIN}/`, { page: "signIn" })).toBe(
      `${ORIGIN}/login`
    );
    expect(
      consoleHref(ORIGIN, {
        page: "signIn",
        focus: "x",
      } as unknown as ConsoleTarget)
    ).toBe(`${ORIGIN}/login`);
    expect(consoleTargetVisibleTo({ page: "signIn" }, "member")).toBe(true);
    expect(consoleHref(null, { page: "signIn" })).toBeNull();
    expect(consoleHref("javascript:alert(1)", { page: "signIn" })).toBeNull();
  });

  it("encodes focus and Review's type", () => {
    expect(consoleHref(ORIGIN, { page: "keys", focus: "a b&c=d" })).toBe(
      `${ORIGIN}/keys?focus=a%20b%26c%3Dd`
    );
    expect(
      consoleHref(ORIGIN, { page: "review", type: "access", focus: "iss-1" })
    ).toBe(`${ORIGIN}/review?type=access&focus=iss-1`);
  });

  it("builds object pages with encoded segments", () => {
    expect(consoleHref(ORIGIN, { page: "computer", id: "m/1" })).toBe(
      `${ORIGIN}/devices/m%2F1`
    );
    expect(consoleHref(ORIGIN, { page: "agent", id: "a/1" })).toBe(
      `${ORIGIN}/agents/a%2F1`
    );
    expect(consoleHref(ORIGIN, { page: "space", id: "w/1" })).toBe(
      `${ORIGIN}/workspaces/w%2F1`
    );
    expect(
      consoleHref(ORIGIN, { page: "application", via: "sign-in", id: "dcr_1" })
    ).toBe(`${ORIGIN}/applications/sign-in/dcr_1`);
    expect(consoleHref(ORIGIN, { page: "connectionRequest", id: "r1" })).toBe(
      `${ORIGIN}/connection-requests/r1`
    );
  });

  it("is null without a usable origin", () => {
    for (const origin of [null, undefined, "", "javascript:x", "pod.example"]) {
      expect(consoleHref(origin, { page: "home" })).toBeNull();
    }
  });

  it("never passes through unknown params or values", () => {
    const loose = {
      page: "review",
      type: "everything",
      focus: "",
      return: "https://evil.example",
    } as unknown as ConsoleTarget;
    expect(consoleHref(ORIGIN, loose)).toBe(`${ORIGIN}/review`);
    // A page that does not read ?focus= never gets one.
    expect(
      consoleHref(ORIGIN, {
        page: "backups",
        focus: "x",
      } as unknown as ConsoleTarget)
    ).toBe(`${ORIGIN}/backups`);
    // `type` is Review's alone.
    expect(
      consoleHref(ORIGIN, {
        page: "keys",
        type: "access",
      } as unknown as ConsoleTarget)
    ).toBe(`${ORIGIN}/keys`);
  });

  it("refuses unknown pages and malformed objects", () => {
    for (const t of [
      { page: "trust-keys" },
      { page: "toString" },
      { page: "computer", id: "  " },
      { page: "agent", id: "" },
      { page: "space" },
      { page: "application", via: "oauth", id: "x" },
      { page: "connectionRequest" },
    ]) {
      expect(consolePath(t as unknown as ConsoleTarget), t.page).toBeNull();
    }
  });
});

describe("access requests", () => {
  it("routes a pending issuer to Review's Access view", () => {
    expect(accessRequestConsoleTarget({ kind: "issuer", id: "i1" })).toEqual({
      page: "review",
      type: "access",
      focus: "i1",
    });
  });

  it("routes an app's connection request to its own page", () => {
    expect(
      accessRequestConsoleTarget({ kind: "connection-request", id: "r1" })
    ).toEqual({ page: "connectionRequest", id: "r1" });
  });

  // Rules out: a pending key request in needs-you with no door (finding
  // d99517f7's sibling): its person decides it on its own page.
  it("routes a key request to its review page, for its person (member)", () => {
    const t = accessRequestConsoleTarget({ kind: "key-request", id: "k 1" });
    expect(t).toEqual({ page: "keyRequest", id: "k 1" });
    expect(consoleHref(ORIGIN, t!)).toBe(`${ORIGIN}/keys/requests/k%201`);
    expect(consoleTargetVisibleTo(t!, "member")).toBe(true);
    expect(consoleVerbLabel(t!)).toBe("Review in console");
  });

  // Access P3: a refused key's request to widen it is decided on its own
  // Review page, by the key's owner or a pod admin (a member opens theirs).
  it("routes a widen request to its review page (member)", () => {
    const t = accessRequestConsoleTarget({ kind: "access-request", id: "a1" });
    expect(t).toEqual({ page: "accessRequest", id: "a1" });
    expect(consoleHref(ORIGIN, t!)).toBe(`${ORIGIN}/access/requests/a1`);
    expect(consoleTargetVisibleTo(t!, "member")).toBe(true);
    expect(consoleVerbLabel(t!)).toBe("Review in console");
  });

  it("is null for anything else", () => {
    expect(accessRequestConsoleTarget({ kind: "entity", id: "e" })).toBeNull();
    expect(accessRequestConsoleTarget({ kind: "issuer", id: "" })).toBeNull();
    expect(accessRequestConsoleTarget(null)).toBeNull();
  });
});

describe("audience (admin links for admins only)", () => {
  it("shows member pages to everyone", () => {
    for (const t of [
      { page: "home" },
      { page: "review" },
      { page: "review", type: "changes" },
      { page: "accountSecurity" },
      // Read-only for a member (decision 8ec6b558): reads floored on them.
      { page: "tools" },
      { page: "tools", focus: "c" },
      { page: "rules" },
      // Lane M: read-only lists floored on them; an install is a request.
      { page: "automations" },
      { page: "members", focus: "u" },
      // Their own agents; one agent's page stays an admin's (below).
      { page: "agents" },
      { page: "marketplace" },
      // Their own sources (`connectors.sources` mine).
      { page: "sources" },
    ] as ConsoleTarget[]) {
      expect(consoleTargetVisibleTo(t, "member"), t.page).toBe(true);
    }
  });

  it("hides admin pages, Review's Access view and object pages from members", () => {
    for (const t of [
      { page: "keys", focus: "k" },
      { page: "review", type: "access", focus: "i" },
      { page: "computer", id: "m" },
      { page: "agent", id: "a" },
      { page: "space", id: "w" },
      { page: "application", via: "key", id: "a" },
      { page: "connectionRequest", id: "r" },
    ] as ConsoleTarget[]) {
      expect(consoleTargetAudience(t), t.page).toBe("admin");
      expect(consoleTargetVisibleTo(t, "member"), t.page).toBe(false);
      expect(consoleTargetVisibleTo(t, "admin"), t.page).toBe(true);
    }
  });

  it("fails closed on an unknown page", () => {
    expect(
      consoleTargetAudience({ page: "nope" } as unknown as ConsoleTarget)
    ).toBe("admin");
  });
});

describe("consoleVerbLabel (per-action wording)", () => {
  it("says Review for a decision", () => {
    expect(
      consoleVerbLabel({ page: "review", type: "access", focus: "i" })
    ).toBe("Review in console");
    expect(consoleVerbLabel({ page: "connectionRequest", id: "r" })).toBe(
      "Review in console"
    );
  });

  it("says Manage for one thing or a settings page", () => {
    expect(consoleVerbLabel({ page: "keys", focus: "k" })).toBe(
      "Manage in console"
    );
    expect(consoleVerbLabel({ page: "computer", id: "m" })).toBe(
      "Manage in console"
    );
    expect(consoleVerbLabel({ page: "backups" })).toBe("Manage in console");
    expect(consoleVerbLabel({ page: "members" })).toBe("Manage in console");
  });

  it("says See all for a whole list", () => {
    expect(consoleVerbLabel({ page: "keys" })).toBe("See all in console");
    expect(consoleVerbLabel({ page: "home" })).toBe("See all in console");
  });
});

describe("consoleLink", () => {
  it("links a member page for anyone, labelled by its verb", () => {
    expect(consoleLink(ORIGIN, null, { page: "review" })).toEqual({
      href: `${ORIGIN}/review`,
      label: "Review in console",
    });
  });

  it("hides an admin page from a member and from an unknown role", () => {
    expect(consoleLink(ORIGIN, "member", { page: "keys" })).toBeNull();
    expect(consoleLink(ORIGIN, undefined, { page: "keys" })).toBeNull();
    expect(consoleLink(ORIGIN, "admin", { page: "keys" })?.href).toBe(
      `${ORIGIN}/keys`
    );
  });

  it("shows nothing without an origin or a target", () => {
    expect(consoleLink(null, "admin", { page: "keys" })).toBeNull();
    expect(consoleLink(ORIGIN, "admin", null)).toBeNull();
  });

  // L8 (focus wave, 5 Nov): a member's desktop computer row had no door,
  // though /my-devices/<id> is where a member manages their own computer.
  it("sends a member's computer to its member page, an admin's to the admin one", () => {
    for (const role of ["member", null, undefined] as const) {
      expect(
        consoleLink(ORIGIN, role, { page: "computer", id: "m/1" })
      ).toEqual({
        href: `${ORIGIN}/my-devices/m%2F1`,
        label: "Manage in console",
      });
    }
    expect(
      consoleLink(ORIGIN, "admin", { page: "computer", id: "m/1" })?.href
    ).toBe(`${ORIGIN}/devices/m%2F1`);
    expect(
      consoleLink(ORIGIN, "member", { page: "computer", id: " " })
    ).toBeNull();
  });
});

describe("the doors path", () => {
  it("is the pod's public account-recovery read", () => {
    expect(CONSOLE_DOORS_PATH).toBe("/api/account-recovery/doors");
  });
});

describe("DESKTOP_PLACE_CONSOLE_PAGE", () => {
  it("names only console pages", () => {
    for (const page of Object.values(DESKTOP_PLACE_CONSOLE_PAGE)) {
      expect(CONSOLE_PAGES[page], page).toBeDefined();
    }
  });

  it("reads a desktop path from a link, any case, slashes trimmed", () => {
    expect(desktopPlaceConsoleTarget("settings/developer")).toEqual({
      page: "keys",
    });
    expect(desktopPlaceConsoleTarget(" /Settings/Vault/ ")).toEqual({
      page: "myVault",
    });
    expect(desktopPlaceConsoleTarget("marketplace")).toEqual({
      page: "marketplace",
    });
  });

  it("has nothing for a place no console page covers", () => {
    for (const path of [
      "settings/subscription",
      "data",
      "",
      null,
      "toString",
    ]) {
      expect(desktopPlaceConsoleTarget(path), String(path)).toBeNull();
    }
  });
});

describe("isPodAdminMembership / consoleRoleFromWorkspaces", () => {
  it("is an owner or admin of the pod-admin system space", () => {
    expect(
      isPodAdminMembership({ systemSlug: POD_ADMIN_SYSTEM_SLUG, role: "owner" })
    ).toBe(true);
    expect(
      isPodAdminMembership({
        settings: { systemSlug: "pod-admin" },
        role: "admin",
      })
    ).toBe(true);
    expect(
      isPodAdminMembership({ systemSlug: "pod-admin", role: "editor" })
    ).toBe(false);
    expect(isPodAdminMembership({ systemSlug: "home", role: "owner" })).toBe(
      false
    );
  });

  it("reads the person's role from their workspace list; unknown until read", () => {
    expect(consoleRoleFromWorkspaces(null)).toBeNull();
    expect(consoleRoleFromWorkspaces([])).toBe("member");
    expect(
      consoleRoleFromWorkspaces([
        { systemSlug: "home", role: "owner" },
        { systemSlug: "pod-admin", role: "admin" },
      ])
    ).toBe("admin");
  });
});

describe("View as: the level a person views the console as (decision 7020a986)", () => {
  it("offers a person their own level and those below, never above", () => {
    expect(viewAsLevels("owner")).toEqual(["owner", "admin", "member"]);
    expect(viewAsLevels("admin")).toEqual(["admin", "member"]);
    expect(viewAsLevels(null)).toEqual(["member"]);
  });

  it("is the person's own level when nothing is stored, or it is malformed", () => {
    for (const prefs of [
      null,
      undefined,
      {},
      { console: null },
      { console: "member" },
      { console: {} },
      { console: { viewAs: "MEMBER" } },
      { console: { showOperations: "false" } },
      { review: { groupBy: "package" } },
    ]) {
      const say = JSON.stringify(prefs);
      expect(readViewAs("owner", prefs), say).toBe("owner");
      expect(readViewAs("admin", prefs), say).toBe("admin");
      expect(readViewAs(null, prefs), say).toBe("member");
    }
  });

  it("is what the person stored, never above their role", () => {
    const stored = (viewAs: string) => ({ console: { viewAs } });
    expect(readViewAs("owner", stored("admin"))).toBe("admin");
    expect(readViewAs("owner", stored("member"))).toBe("member");
    expect(readViewAs("admin", stored("member"))).toBe("member");
    expect(readViewAs("admin", stored("owner"))).toBe("admin");
    expect(readViewAs(null, stored("owner"))).toBe("member");
  });

  it("keeps the member console for an owner who had turned operations off, until they choose again", () => {
    const off = { console: { showOperations: false } };
    expect(readViewAs("owner", off)).toBe("member");
    expect(readViewAs("owner", { console: { showOperations: true } })).toBe(
      "owner"
    );
    expect(
      readViewAs("owner", {
        console: { showOperations: false, viewAs: "owner" },
      })
    ).toBe("owner");
    // An invalid new choice is still a new choice: their own level.
    expect(
      readViewAs("owner", {
        console: { showOperations: false, viewAs: "boss" },
      })
    ).toBe("owner");
    // The switch never changed what an admin sees.
    expect(readViewAs("admin", off)).toBe("admin");
  });

  it("shows the admin console to an owner or an admin, the member one to whoever views as a member", () => {
    expect(consoleViewFor("owner", "owner")).toBe("admin");
    expect(consoleViewFor("owner", "admin")).toBe("admin");
    expect(consoleViewFor("admin", "admin")).toBe("admin");
    expect(consoleViewFor("owner", "member")).toBe("member");
    expect(consoleViewFor("admin", "member")).toBe("member");
    // No pod role: the member console, whatever the level says.
    expect(consoleViewFor(null, "member")).toBe("member");
    expect(consoleViewFor(null, "owner")).toBe("member");
  });

  it("survives a whole uiPreferences write (the schema strips unknown keys)", () => {
    const parsed = UIPreferencesSchema.parse({
      console: { viewAs: "member" },
      sidebarCollapsed: true,
    });
    expect(readViewAs("owner", parsed)).toBe("member");
  });
});

describe("console page feature marks (an older pod does not serve every page)", () => {
  it("keeps the wire names a client compares", () => {
    expect(CONSOLE_PAGE_FEATURES).toEqual({
      governance: "approvals-page",
      writeLimits: "approvals-limits-calibration",
      calibration: "approvals-limits-calibration",
    });
    expect([...CONSOLE_FEATURE_MARKS].sort()).toEqual([
      "approvals-limits-calibration",
      "approvals-page",
    ]);
  });

  it("names Approvals' tuning pages and the review settings", () => {
    expect(consolePath({ page: "writeLimits" })).toBe("/approvals/limits");
    expect(consolePath({ page: "calibration" })).toBe("/approvals/calibration");
    expect(consolePath({ page: "reviewSettings" })).toBe("/settings/review");
    expect(CONSOLE_PAGES.reviewSettings.audience).toBe("member");
  });

  it("serves a marked page only where the pod lists its mark", () => {
    const newer = ["agent-seats", "approvals-page"];
    expect(consolePageServed("governance", newer)).toBe(true);
    expect(consolePageServed("writeLimits", newer)).toBe(false);
    expect(
      consolePageServed("calibration", [
        ...newer,
        "approvals-limits-calibration",
      ])
    ).toBe(true);
    // An older pod: no `features`, or only the agent seats.
    expect(consolePageServed("governance", undefined)).toBe(false);
    expect(consolePageServed("governance", ["agent-seats"])).toBe(false);
  });

  it("serves an unmarked page on every pod", () => {
    expect(consolePageServed("reviewSettings", undefined)).toBe(true);
    expect(consolePageServed("tools", null)).toBe(true);
  });
});
