import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  consoleShown,
  isBannedAdminPath,
  isMatcherExcluded,
  isMemberConsolePath,
  isSelfService,
  MATCHER_EXCLUDED_PREFIXES,
  parseConsoleRole,
  parseViewAs,
  routeAccess,
  showsConsoleRole,
  stampedConsoleRole,
  type PodConsoleView,
} from "./route-policy";

const PROXY_SOURCE = readFileSync(
  fileURLToPath(new URL("../proxy.ts", import.meta.url)),
  "utf8"
);

/** The `config.matcher` string literal, read from source (Next reads it statically too). */
function matcherLiteral(): string {
  const m = PROXY_SOURCE.match(/"(\/\(\(\?!([^)]*)\)\.\*\))"/);
  if (!m) throw new Error("proxy.ts matcher literal not found");
  return m[1];
}

describe("proxy matcher literal ↔ route-policy", () => {
  it("lists exactly MATCHER_EXCLUDED_PREFIXES", () => {
    const inner = matcherLiteral().match(/\(\?!([^)]*)\)/)?.[1] ?? "";
    expect(inner.split("|")).toEqual([...MATCHER_EXCLUDED_PREFIXES]);
  });

  it("agrees with isMatcherExcluded on real and near-miss paths", () => {
    // Next anchors the matcher; `.` in the literal is a regex wildcard, which
    // is why the comparison runs the literal itself rather than trusting it.
    const re = new RegExp(`^${matcherLiteral()}$`);
    for (const path of [
      "/",
      "/home",
      "/review",
      "/api/health",
      "/api-keys",
      "/apps/abc",
      "/login",
      "/login-history",
      "/invites",
      "/recovery",
      "/setup",
      "/forbidden",
      "/favicon.ico",
      "/_next/static/x.js",
      "/workspaces",
      "/settings/security",
    ]) {
      expect(re.test(path), path).toBe(!isMatcherExcluded(path));
    }
  });

  it("the proxy gates with route-policy, not an inline copy", () => {
    expect(PROXY_SOURCE).toMatch(/from "\.\/lib\/route-policy"/);
    expect(PROXY_SOURCE).not.toMatch(/const isSelfService\s*=/);
  });
});

describe("isSelfService (moved verbatim from proxy.ts)", () => {
  it.each([
    "/shared/6f1c2a3b-0000-4000-8000-000000000001",
    "/connect",
    "/my-connections",
    "/apps/app_123",
    "/my-vault",
    "/my-vault/6f1c2a3b-0000-4000-8000-000000000001",
    "/accounts",
    "/accounts/connect",
    "/my-devices",
    "/my-devices/c1",
    "/my-notifications",
    "/settings/security",
    "/settings/security/passkeys",
    "/link-cloud",
    "/oauth/consent",
    "/approve-agent",
    "/approve-agents",
    "/approve-agent/x",
    "/device",
    "/keys/requests/r1",
    "/access/requests/6f1c2a3b-0000-4000-8000-000000000001",
    "/script-once/6f1c2a3b-0000-4000-8000-000000000001",
    "/connection-requests/abc",
    "/proposal/p1",
    "/open/entity/e1",
  ])("%s is self-service", (path) => {
    expect(isSelfService(path)).toBe(true);
  });

  it.each([
    "/",
    "/home",
    "/review",
    "/connectors",
    "/connect/x",
    "/apps",
    "/my-connections/x",
    "/my-notifications/x",
    "/accounts/x",
    "/settings",
    "/link-cloud/x",
    "/device/x",
    "/keys",
    "/keys/new",
    "/keys/requests",
    "/access",
    "/access/requests",
    "/script-once",
    "/proposal",
    "/open",
    "/workspaces",
    "/computers",
    "/devices",
    "/devices/c1",
  ])("%s is not self-service", (path) => {
    expect(isSelfService(path)).toBe(false);
  });
});

describe("member console", () => {
  it.each([
    "/",
    "/home",
    "/review",
    "/history",
    "/settings/review",
    // Read-only, reads floored on the caller (decision 8ec6b558, Lane C audit).
    "/tools",
    "/knowhow/skills",
    "/knowhow/rules",
    // Lane M: lists floored on the caller, admin acts not drawn for them.
    "/workspaces",
    "/projects",
    "/processes",
    "/automations",
    "/members",
    "/marketplace",
    // Data › Documents: the member's own floor (founder, plan v4 D5).
    "/documents",
    // Data › Pages: the same floored door with an html preset.
    "/pages",
    // One catalog package's page: a member's install there is a request.
    "/marketplace/linear",
    "/marketplace/crm-pack",
    // Decision 7020a986: Interfaces, Data and their agents, each page asking
    // an admin's whole-pod read for an admin only.
    "/interfaces",
    "/interfaces/apps",
    "/views",
    "/building-blocks",
    "/building-blocks/cells",
    "/building-blocks/cells/cell%3Aa",
    "/building-blocks/in-use",
    "/building-blocks/renderers",
    "/data",
    "/entities",
    "/agents",
    // The invited member's setup.
    "/welcome",
    // The desktop app's palette: the bar every signed-in page has.
    "/desktop/palette",
    // One space's update, for its owner: its doors refuse anyone else.
    "/workspaces/1/updates/crm",
    // One package's update: its doors answer a member for their own items.
    "/marketplace/updates/linear",
  ])("%s opens for any member", (path) => {
    expect(isMemberConsolePath(path)).toBe(true);
    expect(routeAccess(path)).toBe("signed-in");
  });

  it.each([
    "/homepage",
    "/reviews",
    "/home/anything",
    "/review/abc",
    "/history/abc",
    "/settings/review/x",
    "/workspaces/1",
    // One space's update opens for its owner; nothing beside or under it.
    "/workspaces/1/updates",
    "/workspaces/1/updates/crm/x",
    "/workspaces/1/members/crm",
    // Opened exactly: a page added under them is an admin page until its
    // reads are audited. The rest of the decision's pages wait on a floor
    // (Lane C and Lane M audits): their reads are pod-admin only or wider
    // than decided.
    "/tools/x",
    "/rules",
    "/knowhow/rules/x",
    "/knowhow/skills/x",
    "/knowhow/personalities",
    "/toolsx",
    "/projects/1",
    "/processes/1",
    "/automations/1",
    "/members/x",
    "/workspacesx",
    // The Marketplace's own page that is not a package, and nothing deeper.
    "/marketplace/updates",
    "/marketplace/updates/linear/x",
    "/marketplace/linear/x",
    "/marketplacex",
    // Exact: nothing under Welcome opens until its reads are audited.
    "/welcome/x",
    "/welcomex",
    // Nothing else under it opens until its reads are audited.
    "/desktop",
    "/desktop/palette/x",
    "/display",
    // Nothing deeper than the audited parts of Interfaces, Data and Agents.
    "/interfaces/x",
    "/interfaces/apps/x",
    "/views/x",
    "/building-blocks/x",
    "/building-blocks/cells/a/b",
    "/data/x",
    "/entities/x",
    // One agent's console page: a member's is /open/agent/<id>.
    "/agents/a1",
    // What the pod looks like and who owns it is set by whoever runs it.
    "/settings",
    "/settings/look",
    "/settings/renderers",
    "/settings/pod",
    "/settings/ownership",
    "/kinds",
    "/engine",
    "/applications",
    "/devices",
    "/people",
    "/sources/x/y",
    "/governance",
    "/pod",
    "/knowhow",
    "/status",
    "/safety",
    "/access",
    "/approvals",
    "/intelligence",
  ])("%s stays admin", (path) => {
    expect(isMemberConsolePath(path)).toBe(false);
    expect(routeAccess(path)).toBe("admin");
  });

  it("public paths never reach the gate", () => {
    expect(routeAccess("/login")).toBe("public");
    expect(routeAccess("/api/health")).toBe("public");
  });
});

describe("Sources is a member page: their own list, one page per source", () => {
  it.each(["/sources", "/sources/c1", "/sources/add"])(
    "%s is a signed-in page",
    (path) => {
      expect(isMemberConsolePath(path)).toBe(true);
      expect(routeAccess(path)).toBe("signed-in");
    }
  );
});

describe("isBannedAdminPath", () => {
  it.each([
    "/api-keys",
    "/invites",
    "/login-history",
    "/setup-wizard",
    "/apps/x",
    "/approve-agents",
    "/open/x",
    "/proposal/x",
    "/connect",
    "/connection-requests/x",
    "/device",
    "/keys/requests/x",
    "/access/requests/x",
    "/script-once/x",
    "/my-anything",
    "/settings/security",
    "/link-cloud",
  ])("%s is banned for admin pages", (path) => {
    expect(isBannedAdminPath(path)).toBe(true);
  });

  it.each([
    "/keys",
    "/keys/new",
    "/access",
    "/members",
    "/sources",
    "/security",
    "/settings",
    "/review",
  ])("%s is allowed", (path) => {
    expect(isBannedAdminPath(path)).toBe(false);
  });
});

describe("consoleShown: View as (decision 7020a986)", () => {
  const view = (
    podRole: PodConsoleView["podRole"],
    viewAs: PodConsoleView["viewAs"]
  ): PodConsoleView => ({
    podRole,
    viewAs,
    view: viewAs === "member" ? "member" : "admin",
  });

  it("shows the owner and an admin the admin console, as their own role", () => {
    for (const role of ["owner", "admin"] as const) {
      expect(consoleShown("admin", view(role, role))).toEqual({
        role: "admin",
        podRole: role,
        viewAs: role,
        settled: true,
      });
    }
  });

  it("shows the member console to whoever views as a member, and says who they are", () => {
    for (const role of ["owner", "admin"] as const) {
      expect(consoleShown("admin", view(role, "member"))).toEqual({
        role: "member",
        podRole: role,
        viewAs: "member",
        settled: true,
      });
    }
    // An owner viewing as an admin keeps the admin console.
    expect(consoleShown("admin", view("owner", "admin"))).toMatchObject({
      role: "admin",
      viewAs: "admin",
    });
  });

  it("never shows more than the gate allows, whatever the view says", () => {
    for (const answer of [
      view("owner", "owner"),
      "unavailable",
      null,
    ] as const) {
      expect(consoleShown("member", answer)).toEqual({
        role: "member",
        podRole: null,
        viewAs: "member",
        settled: true,
      });
    }
    // A level above their role is their role.
    expect(consoleShown("admin", view("admin", "owner")).viewAs).toBe("admin");
  });

  it("an unread view shows the probe's answer, unsettled", () => {
    for (const answer of ["unavailable", null] as const) {
      expect(consoleShown("admin", answer)).toEqual({
        role: "admin",
        podRole: null,
        viewAs: "admin",
        settled: false,
      });
    }
  });

  it("reads the headers back, anything malformed as the smaller console", () => {
    expect(parseViewAs("owner", "member")).toEqual({
      podRole: "owner",
      viewAs: "member",
    });
    expect(parseViewAs(null, null)).toEqual({
      podRole: null,
      viewAs: "member",
    });
    expect(parseViewAs("OWNER", "boss")).toEqual({
      podRole: null,
      viewAs: "member",
    });
  });
});

describe("showsConsoleRole: self-service pages that follow the role", () => {
  it("is the receivers and the person's own Settings pages", () => {
    for (const path of [
      "/open/project/p1",
      "/proposal/p1",
      "/settings/security",
      "/my-connections",
      "/my-devices/d1",
      "/my-notifications",
      "/accounts",
      "/my-vault/s1",
    ]) {
      expect(isSelfService(path), path).toBe(true);
      expect(showsConsoleRole(path), path).toBe(true);
    }
  });

  it("is no page that only answers a request or signs someone in", () => {
    for (const path of ["/connect", "/oauth/consent", "/device", "/shared/x"]) {
      expect(showsConsoleRole(path), path).toBe(false);
    }
  });
});

describe("parseConsoleRole", () => {
  it("only an explicit admin header yields admin", () => {
    expect(parseConsoleRole("admin")).toBe("admin");
    expect(parseConsoleRole("member")).toBe("member");
    expect(parseConsoleRole(null)).toBe("member");
    expect(parseConsoleRole("ADMIN")).toBe("member");
  });

  it("tells a member from a role the pod never gave", () => {
    expect(stampedConsoleRole("admin")).toBe("admin");
    expect(stampedConsoleRole("member")).toBe("member");
    expect(stampedConsoleRole(null)).toBeNull();
    expect(stampedConsoleRole("ADMIN")).toBeNull();
  });
});
