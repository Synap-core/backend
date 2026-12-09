import { describe, expect, it } from "vitest";

import {
  activeNavId,
  activeSectionId,
  agentHref,
  computerHref,
  consoleRedirects,
  NAV_ITEMS,
  NAV_SECTIONS,
  navFor,
  navHref,
  navItem,
  navLabel,
  navVisibleTo,
  pendingIssuerHref,
  SEARCH_DESTINATION,
  serverErrorHref,
} from "./console-nav";

describe("activeNavId", () => {
  it("matches an item's own page and its detail pages", () => {
    expect(activeNavId("/home")).toBe("home");
    expect(activeNavId("/workspaces")).toBe("spaces");
    expect(activeNavId("/workspaces/ws-1")).toBe("spaces");
    expect(activeNavId("/marketplace/some-pack")).toBe("marketplace");
    expect(activeNavId("/approvals")).toBe("approvals");
    expect(activeNavId("/rules")).toBe("rules");
  });

  it("matches on segment boundaries only", () => {
    expect(activeNavId("/sessions-archive")).toBeNull();
    expect(activeNavId("/homepage")).toBeNull();
  });

  it("returns null for pages outside the nav", () => {
    expect(activeNavId("/")).toBeNull();
    expect(activeNavId("/settings/security")).toBeNull();
  });
});

describe("navHref", () => {
  it("encodes params and drops undefined ones", () => {
    expect(navHref("members", { focus: "a b" })).toBe("/members?focus=a%20b");
    expect(navHref("review", { type: "access", focus: undefined })).toBe(
      "/review?type=access"
    );
    expect(navHref("home")).toBe("/home");
  });

  it("opens a computer on its own page, from every surface alike", () => {
    expect(computerHref("c 1")).toBe("/devices/c%201");
    expect(SEARCH_DESTINATION.computer.href("c 1")).toBe(computerHref("c 1"));
  });

  it("opens an agent on its own page, from every surface alike", () => {
    expect(agentHref("a 1")).toBe("/agents/a%201");
    expect(SEARCH_DESTINATION.agent.href("a 1")).toBe(agentHref("a 1"));
    // Its page sits under Agents in the nav.
    expect(activeNavId(agentHref("a1"))).toBe("agents");
  });

  it("routes pending issuers into Review's Access filter", () => {
    expect(pendingIssuerHref()).toBe("/review?type=access");
    expect(pendingIssuerHref("iss-1")).toBe("/review?type=access&focus=iss-1");
  });
});

describe("navFor: sections in groups (decision 8ec6b558)", () => {
  const sections = (role: "admin" | "member") =>
    navFor(role).map((g) => [g.label, g.sections.map((s) => s.section.id)]);

  it("shows an admin every section, present first, in its group", () => {
    expect(sections("admin")).toEqual([
      [null, ["home", "review"]],
      ["Your work", ["spaces", "projects"]],
      ["Your pod", ["display", "data", "engine"]],
      ["Your network", ["apps", "devices", "sources"]],
      ["Running the pod", ["people", "governance", "marketplace", "pod"]],
    ]);
  });

  it("shows a member the sections whose pages their reads are floored for", () => {
    // Pages open to members page by page, each after its reads were audited
    // (plan Lanes C and M, route-policy MEMBER_CONSOLE_PATHS). Display, Data,
    // Sources and Pod hold no page a member may open yet, so they are hidden.
    expect(sections("member")).toEqual([
      [null, ["home", "review"]],
      ["Your work", ["spaces", "projects"]],
      ["Your pod", ["engine"]],
      ["Your network", ["apps", "devices"]],
      ["Running the pod", ["people", "governance", "marketplace"]],
    ]);
    // A section with a page of its own leads a member to the first page they
    // may open (its own page stays an admin page) and lists only those pages.
    const rows = navFor("member").flatMap((g) => g.sections);
    const row = (id: string) => rows.find((s) => s.section.id === id);
    expect(row("spaces")?.href).toBe("/workspaces");
    expect(row("projects")?.href).toBe("/projects");
    expect(row("engine")?.href).toBe("/processes");
    expect(row("engine")?.pages.map((p) => p.id)).toEqual([
      "processes",
      "automations",
      "tools",
    ]);
    expect(row("people")?.href).toBe("/members");
    expect(row("people")?.pages.map((p) => p.id)).toEqual(["members"]);
    expect(row("governance")?.href).toBe("/rules");
    expect(row("governance")?.pages.map((p) => p.id)).toEqual(["rules"]);
    expect(row("marketplace")?.href).toBe("/marketplace");
    // Pod is never a member's.
    expect(row("pod")).toBeUndefined();
    const network = navFor("member").find((g) => g.id === "network");
    expect(network?.sections.map((s) => [s.section.id, s.href])).toEqual([
      ["apps", "/my-connections"],
      ["devices", "/my-devices"],
    ]);
    // Their pages are never an admin page.
    expect(network?.sections.flatMap((s) => s.pages)).toEqual([]);
  });

  it("lists, under a member's section, only the pages their role opens", () => {
    for (const group of navFor("member")) {
      for (const view of group.sections) {
        expect(view.pages.every((p) => navVisibleTo(p, "member"))).toBe(true);
      }
    }
  });

  it("places every page of the table exactly once: listed, landed on, folded, or outside", () => {
    const listed = NAV_SECTIONS.flatMap((s) => s.pages);
    const landed = NAV_SECTIONS.flatMap((s) => (s.landing ? [s.landing] : []));
    const placed = [...listed, ...landed];
    expect(new Set(placed).size).toBe(placed.length);
    const outside = NAV_ITEMS.filter(
      (i) => !i.within && !placed.includes(i.id as never)
    ).map((i) => i.id);
    // Settings › Review is yours, in the account menu (top-nav.tsx).
    expect(outside).toEqual(["settings"]);
  });

  it("never lists a section's landing page again under it", () => {
    for (const s of NAV_SECTIONS) {
      if (s.landing) expect(s.pages).not.toContain(s.landing);
    }
  });
});

describe("activeSectionId", () => {
  it("names the section of a page it lists, and of its own page", () => {
    expect(activeSectionId("/members")).toBe("people");
    expect(activeSectionId("/agents/a1")).toBe("people");
    expect(activeSectionId("/people")).toBe("people");
    expect(activeSectionId("/kinds")).toBe("data");
    expect(activeSectionId("/data")).toBe("data");
    expect(activeSectionId("/automations/a1")).toBe("engine");
    expect(activeSectionId("/approvals/limits")).toBe("governance");
    expect(activeSectionId("/audit")).toBe("pod");
  });

  it("names the section a page lands on, and a member's own page", () => {
    expect(activeSectionId("/workspaces/w1")).toBe("spaces");
    expect(activeSectionId("/devices/d1")).toBe("devices");
    expect(activeSectionId("/my-devices")).toBe("devices");
    expect(activeSectionId("/my-connections")).toBe("apps");
    expect(activeSectionId("/display/looks/kinds")).toBe("display");
  });

  it("puts History under Requests, the present before the past", () => {
    expect(activeNavId("/history")).toBe("review");
    expect(activeSectionId("/history")).toBe("review");
  });

  it("is null outside the sections", () => {
    expect(activeSectionId("/settings/security")).toBeNull();
    expect(activeSectionId("/sessions-archive")).toBeNull();
  });
});

describe("folded pages", () => {
  it("folds Daily write limits and Calibration into Approvals: lit by it, never listed", () => {
    const listed = NAV_SECTIONS.flatMap((s) => s.pages);
    expect(listed).toContain("approvals");
    expect(listed).not.toContain("writeLimits");
    expect(listed).not.toContain("calibration");
    expect(activeNavId("/approvals/limits")).toBe("approvals");
    expect(activeNavId("/approvals/calibration")).toBe("approvals");
    expect(navHref("writeLimits")).toBe("/approvals/limits");
    expect(navHref("calibration")).toBe("/approvals/calibration");
  });

  it("lists Automations under Engine, its own row again", () => {
    expect(navItem("automations").within).toBeUndefined();
    expect(activeNavId("/automations/a1")).toBe("automations");
    expect(navHref("automations", { filter: "never-ran" })).toBe(
      "/automations?filter=never-ran"
    );
  });

  it("sends Automations' old /rules links to /automations, and keeps /rules for Rules", () => {
    const redirects = consoleRedirects();
    expect(redirects).toContainEqual({
      source: "/rules/:id",
      destination: "/automations/:id",
      permanent: false,
    });
    for (const key of ["filter", "process"]) {
      expect(
        redirects.some(
          (r) =>
            r.source === "/rules" &&
            r.destination === "/automations" &&
            r.has?.[0]?.key === key
        ),
        key
      ).toBe(true);
    }
    // The bare page is Rules now, never redirected away.
    expect(redirects.filter((r) => r.source === "/rules" && !r.has)).toEqual(
      []
    );
    expect(navHref("rules")).toBe("/rules");
  });

  it("keeps Agents & work's old link on the grid; /governance is a section page now", () => {
    const redirects = consoleRedirects();
    expect(redirects).toContainEqual({
      source: "/governance/agents",
      destination: "/approvals?view=work",
      permanent: false,
    });
    expect(redirects.filter((r) => r.source === "/governance")).toEqual([]);
    expect(redirects.filter((r) => r.source === "/people")).toEqual([]);
  });

  it("never redirects a section's own page or a member's page away", () => {
    const sources = new Set(
      consoleRedirects()
        .filter((r) => !r.has)
        .map((r) => r.source)
    );
    const hrefs = NAV_SECTIONS.flatMap((s) =>
      s.memberHref ? [s.href, s.memberHref] : [s.href]
    );
    expect(hrefs.filter((h) => sources.has(h))).toEqual([]);
  });
});

describe("consoleRedirects", () => {
  const rules = consoleRedirects();

  it("emits every legacy URL from the brief as a temporary redirect", () => {
    expect(
      rules.map((r) => [
        r.source,
        r.has?.[0] ? `${r.has[0].key}=${r.has[0].value}` : null,
        r.destination,
        r.permanent,
      ])
    ).toEqual([
      ["/audit", "section=queue", "/review", false],
      ["/audit", "section=proposals", "/review", false],
      ["/rules", "filter=(?<filter>.+)", "/automations", false],
      ["/rules", "process=(?<process>.+)", "/automations", false],
      ["/trust-keys", "section=api-keys", "/keys", false],
      ["/marketplace", "tab=installed", "/tools?type=capabilities", false],
      ["/marketplace", "tab=tools", "/tools?type=capabilities", false],
      ["/trust-keys", "section=secrets", "/security?section=secrets", false],
      [
        "/sessions",
        "focus=(?<id>[A-Za-z0-9_-]{1,64})",
        "/open/session/:id",
        false,
      ],
      ["/runs", "focus=(?<id>[A-Za-z0-9_-]{1,64})", "/open/:id", false],
      ["/overview", null, "/home", false],
      ["/templates", null, "/processes", false],
      ["/templates/:id", null, "/processes/:id", false],
      ["/rules/:id", null, "/automations/:id", false],
      ["/governance/agents", null, "/approvals?view=work", false],
      ["/computers", null, "/devices", false],
      ["/computers/:id", null, "/devices/:id", false],
      ["/my-computers", null, "/my-devices", false],
      ["/my-computers/:id", null, "/my-devices/:id", false],
      ["/origins", null, "/applications", false],
      ["/connectors", null, "/sources", false],
      ["/trust-keys", null, "/security", false],
      ["/sessions/:id", null, "/open/session/:id", false],
      ["/sessions", null, "/home", false],
      ["/runs", null, "/home", false],
    ]);
  });

  it("sends Jobs and Runs out of the console: one object to its /open page, a list to Home", () => {
    // Founder, 16 Nov 2026: no work status in pod admin.
    expect(NAV_ITEMS.map((i) => i.href)).not.toContain("/sessions");
    expect(NAV_ITEMS.map((i) => i.href)).not.toContain("/runs");
    const focus = rules.find(
      (r) => r.source === "/sessions" && r.has?.[0]?.key === "focus"
    );
    // The capture is what fills `:id`: a value outside `/open`'s id charset
    // falls through to the bare rule (Home), never into a broken `/open` URL.
    const capture = new RegExp(`^${focus?.has?.[0]?.value}$`);
    expect(capture.exec("4f1c-aa_9")?.groups?.id).toBe("4f1c-aa_9");
    expect(capture.exec("a/b")).toBeNull();
  });

  it("sends a Runs focus, which named a FLOW, to the resolver, never to a run page", () => {
    // `/runs?focus=` was a rule's or a template's id (runs/page.tsx at
    // 16 Nov 2026): `/open/<id>` types it and opens that flow.
    const runs = rules.find(
      (r) => r.source === "/runs" && r.has?.[0]?.key === "focus"
    );
    expect(runs?.destination).toBe("/open/:id");
  });

  it("puts every query-narrowed rule before any bare-path rule", () => {
    const firstBare = rules.findIndex((r) => !r.has);
    expect(rules.slice(firstBare).every((r) => !r.has)).toBe(true);
  });
});

describe("SEARCH_DESTINATION", () => {
  it("builds focus receivers on the new routes", () => {
    expect(SEARCH_DESTINATION.person.href("u1")).toBe("/members?focus=u1");
    expect(SEARCH_DESTINATION.issuer.href("i1")).toBe("/security?focus=i1");
    expect(SEARCH_DESTINATION["api-key"].href("k1")).toBe("/keys?focus=k1");
    expect(SEARCH_DESTINATION.proposal.href("p1")).toBe("/review?focus=p1");
    expect(SEARCH_DESTINATION.audit.href("e1")).toBe("/audit?focus=e1");
    expect(SEARCH_DESTINATION.workspace.href("w1")).toBe(
      "/workspaces?focus=w1"
    );
    expect(SEARCH_DESTINATION.entity.href("e1")).toBe("/entities?focus=e1");
  });

  it("labels the result chip with the nav's word", () => {
    expect(navLabel(SEARCH_DESTINATION.workspace.nav)).toBe("Spaces");
    expect(navLabel(SEARCH_DESTINATION.issuer.nav)).toBe("Pod security");
  });
});

describe("Projects (decision 8ec6b558)", () => {
  it("is a section of Your work, landing on the grid, for an admin and a member", () => {
    const work = (role: "admin" | "member") =>
      navFor(role).find((g) => g.id === "work");
    for (const role of ["admin", "member"] as const) {
      const projects = work(role)?.sections.find(
        (s) => s.section.id === "projects"
      );
      expect(projects?.href, role).toBe("/projects");
      expect(projects?.pages, role).toEqual([]);
    }
    // A member's grid reads `projects.cards` (floored), Lane M.
    expect(navItem("projects").audience).toBe("member");
  });

  it("lights Projects up on the grid and on a project's own page", () => {
    expect(navHref("projects")).toBe("/projects");
    expect(navLabel("projects")).toBe("Projects");
    expect(activeNavId("/projects")).toBe("projects");
    expect(activeNavId("/projects/p-1")).toBe("projects");
    expect(activeSectionId("/projects/p-1")).toBe("projects");
  });
});

describe("Pod section", () => {
  it("lists health, security, keys, storage, backups, updates, the AI it calls, errors and the audit log last, admin-only", () => {
    const pod = navFor("admin")
      .flatMap((g) => g.sections)
      .find((s) => s.section.id === "pod");
    expect(pod?.href).toBe("/pod");
    expect(pod?.pages.map((i) => [i.id, i.audience])).toEqual([
      ["health", "admin"],
      ["security", "admin"],
      ["keys", "admin"],
      ["storage", "admin"],
      ["backups", "admin"],
      ["updates", "admin"],
      ["intelligence", "admin"],
      ["errors", "admin"],
      ["audit", "admin"],
    ]);
    expect(navLabel("updates")).toBe("Pod updates");
    expect(activeNavId("/updates")).toBe("updates");
    expect(navLabel("health")).toBe("Pod health");
    expect(activeNavId("/health")).toBe("health");
    expect(navLabel("storage")).toBe("Storage");
    expect(activeNavId("/disk")).toBe("storage");
    // A pod's edge answers /storage itself: no console page may live there.
    expect(navHref("storage")).toBe("/disk");
  });

  it("opens a server error on its own page, the path a 5xx body links to", () => {
    expect(serverErrorHref("a74f6adc-012e")).toBe("/errors/a74f6adc-012e");
    expect(activeNavId("/errors/a74f6adc-012e")).toBe("errors");
  });
});

describe("Display (plan ed393d79 W2, decision D1)", () => {
  const display = (role: "admin" | "member") =>
    navFor(role)
      .flatMap((g) => g.sections)
      .find((s) => s.section.id === "display");

  it("is an admin's section with its four parts listed, never a member's yet", () => {
    expect(display("admin")?.pages.map((p) => p.href)).toEqual([
      "/display/views",
      "/display/pages",
      "/display/looks",
      "/display/blocks",
    ]);
    expect(display("member")).toBeUndefined();
  });

  it("opens /display and lights up its part, and the old tab addresses as Display", () => {
    expect(navHref("display")).toBe("/display");
    expect(navLabel("display")).toBe("Display");
    expect(activeNavId("/display")).toBe("display");
    expect(activeNavId("/display/views")).toBe("displayViews");
    expect(activeNavId("/display/blocks/cells")).toBe("displayBlocks");
    expect(activeNavId("/display/renderers")).toBe("display");
  });
});
