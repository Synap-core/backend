import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  CONSOLE_OPERATIONS_HEADER,
  CONSOLE_ROLE_HEADER,
  consoleGate,
  consoleShown,
  isBannedAdminPath,
  isMatcherExcluded,
  isMemberConsolePath,
  isSelfService,
  MATCHER_EXCLUDED_PREFIXES,
  parseConsoleRole,
  parseOperationsChoice,
  routeAccess,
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
    "/connection-requests/abc",
    "/proposal/p1",
    "/open/entity/e1",
    "/make",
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
    "/proposal",
    "/open",
    "/make/x",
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
    // The old Display's two parts stay admin (pod admin reads).
    "/views",
    "/building-blocks",
    "/building-blocks/cells",
    "/data",
    "/kinds",
    "/entities",
    "/engine",
    "/applications",
    "/devices",
    "/people",
    "/sources/x/y",
    "/agents",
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

describe("consoleGate: what the viewer may open, from what the proxy stamped", () => {
  it("lets an owner who keeps operations off open admin pages while shown the member console", () => {
    // The stamp the proxy sends that owner (consoleShown above).
    const owner = consoleShown("admin", {
      podRole: "owner",
      showOperations: false,
      view: "member",
    });
    expect(owner.role).toBe("member");
    expect(consoleGate(owner.role, owner.operations)).toBe("admin");
  });

  it("opens no more than a member's pages for a plain member, whatever the view says", () => {
    const member = consoleShown("member", {
      podRole: "owner",
      showOperations: false,
      view: "member",
    });
    expect(consoleGate(member.role, member.operations)).toBe("member");
  });

  it("opens an admin's pages for whoever is shown the admin console", () => {
    expect(consoleGate("admin", null)).toBe("admin");
    expect(consoleGate("admin", "on")).toBe("admin");
  });

  it("opens a member's pages in a member preview (the role shrunk, the choice on or absent)", () => {
    expect(consoleGate("member", "on")).toBe("member");
    expect(consoleGate("member", null)).toBe("member");
  });
});

describe("consoleShown (founder, 15 Dec 2026: the owner sees the member console by default)", () => {
  const view = (
    podRole: "owner" | "admin" | null,
    showOperations: boolean,
    shown: "admin" | "member"
  ) => ({ podRole, showOperations, view: shown });

  it("shows the owner the member console, with their switch off, until they turn it on", () => {
    expect(consoleShown("admin", view("owner", false, "member"))).toEqual({
      role: "member",
      operations: "off",
      settled: true,
    });
    expect(consoleShown("admin", view("owner", true, "admin"))).toEqual({
      role: "admin",
      operations: "on",
      settled: true,
    });
  });

  it("always shows an admin the admin console, with no switch", () => {
    expect(consoleShown("admin", view("admin", false, "admin"))).toEqual({
      role: "admin",
      operations: null,
      settled: true,
    });
  });

  it("never shows a member more than the gate allows, whatever the view says", () => {
    for (const answer of [
      view("owner", true, "admin"),
      "unavailable",
      null,
    ] as const) {
      expect(consoleShown("member", answer)).toEqual({
        role: "member",
        operations: null,
        settled: true,
      });
    }
  });

  it("an unread view shows the probe's answer, unsettled", () => {
    for (const answer of ["unavailable", null] as const) {
      expect(consoleShown("admin", answer)).toEqual({
        role: "admin",
        operations: null,
        settled: false,
      });
    }
  });

  it("parses only on or off from the operations header", () => {
    expect(parseOperationsChoice("on")).toBe("on");
    expect(parseOperationsChoice("off")).toBe("off");
    expect(parseOperationsChoice(null)).toBeNull();
    expect(parseOperationsChoice("ON")).toBeNull();
  });

  it("the proxy never forwards either header from the client", () => {
    for (const header of ["CONSOLE_ROLE_HEADER", "CONSOLE_OPERATIONS_HEADER"]) {
      expect(PROXY_SOURCE).toContain(`requestHeaders.delete(${header})`);
    }
    expect(CONSOLE_ROLE_HEADER).not.toBe(CONSOLE_OPERATIONS_HEADER);
  });
});

describe("parseConsoleRole", () => {
  it("only an explicit admin header yields admin", () => {
    expect(parseConsoleRole("admin")).toBe("admin");
    expect(parseConsoleRole("member")).toBe("member");
    expect(parseConsoleRole(null)).toBe("member");
    expect(parseConsoleRole("ADMIN")).toBe("member");
  });
});
