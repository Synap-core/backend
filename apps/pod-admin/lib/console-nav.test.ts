import { describe, expect, it } from "vitest";

import {
  activeNavId,
  activeSectionId,
  agentHref,
  computerHref,
  consoleRedirects,
  NAV_GROUPS,
  NAV_ITEMS,
  NAV_SECTIONS,
  navFor,
  navSection,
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
    expect(activeNavId("/knowhow/rules")).toBe("rules");
    expect(activeNavId("/knowhow/rules/r1")).toBe("rules");
    expect(activeNavId("/knowhow/skills/s1")).toBe("skills");
    expect(activeNavId("/knowhow/personalities/critic")).toBe("personalities");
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

describe("Display holds Views, Pages and Building blocks (founder, 21 Dec 2026)", () => {
  it("is one section between Data and Engine, listing the three pages, never three peer sections or a page of Data", () => {
    const pod = NAV_GROUPS.find((g) => g.id === "pod");
    expect(pod?.sections.map((s) => s.id)).toEqual([
      "data",
      "display",
      "engine",
      "tools",
      "knowhow",
    ]);
    const display = NAV_SECTIONS.find((s) => s.id === "display");
    expect(display?.pages).toEqual(["views", "pages", "buildingBlocks"]);
    // No page of its own: the row opens its first page.
    expect(display?.landing).toBeUndefined();
    expect(display?.href).toBe("/views");
    expect(
      NAV_SECTIONS.filter(
        (s) => s.id === "views" || s.id === "pages" || s.id === "buildingBlocks"
      )
    ).toEqual([]);
    const data = NAV_SECTIONS.find((s) => s.id === "data");
    expect(data?.pages).toEqual(["kinds", "entities", "documents"]);
  });

  it("shows a member the section with Pages only, opening on it", () => {
    const rows = navFor("member").flatMap((g) => g.sections);
    const row = rows.find((s) => s.section.id === "display");
    expect(row?.href).toBe("/pages");
    expect(row?.pages.map((p) => p.id)).toEqual(["pages"]);
    const admin = navFor("admin")
      .flatMap((g) => g.sections)
      .find((s) => s.section.id === "display");
    expect(admin?.href).toBe("/views");
    expect(admin?.pages.map((p) => p.id)).toEqual([
      "views",
      "pages",
      "buildingBlocks",
    ]);
  });
});

describe("navFor: sections in groups (decision 8ec6b558)", () => {
  const sections = (role: "admin" | "member") =>
    navFor(role).map((g) => [g.label, g.sections.map((s) => s.section.id)]);

  it("shows an admin every section, present first, in its group", () => {
    // The founder's sidebar (10–11 Dec 2026, plan 3f986963 revision 4).
    expect(sections("admin")).toEqual([
      [null, ["home", "review"]],
      ["Your work", ["spaces", "projects"]],
      ["Your pod", ["data", "display", "engine", "tools", "knowhow"]],
      ["Team", ["people", "agents", "permissions"]],
      ["Your network", ["apps", "devices", "sources", "aiProviders"]],
      ["Running the pod", ["marketplace", "status", "safety", "updates"]],
    ]);
  });

  it("shows an owner who keeps operations off the full member console (founder, 15 Dec 2026)", () => {
    // Shown the member console, the admin gate kept: the full Your pod and
    // Team groups, and Apps, Devices and Sources from Your network, each section
    // whole and leading where an admin's does (they open every page).
    // AI providers and Running the pod stay out.
    const owner = navFor("member", "admin");
    expect(
      owner.map((g) => [g.label, g.sections.map((s) => s.section.id)])
    ).toEqual([
      [null, ["home", "review"]],
      ["Your work", ["spaces", "projects"]],
      ["Your pod", ["data", "display", "engine", "tools", "knowhow"]],
      ["Team", ["people", "agents", "permissions"]],
      ["Your network", ["apps", "devices", "sources"]],
    ]);
    const admin = navFor("admin").flatMap((g) => g.sections);
    for (const view of owner.flatMap((g) => g.sections)) {
      const same = admin.find((s) => s.section.id === view.section.id);
      expect(view.href, view.section.id).toBe(same?.href);
      expect(
        view.pages.map((p) => p.id),
        view.section.id
      ).toEqual(same?.pages.map((p) => p.id));
    }
  });

  it("shows a plain member the same console with only the doors they may open", () => {
    // No dead doors: a section is drawn when a page under it is the
    // member's to open, and lists only those. Agents and Permissions hold
    // none, so they are omitted; Data holds Documents, Display Pages only; Apps and Devices lead to the member's own self-service pages, Sources to their own list.
    expect(sections("member")).toEqual([
      [null, ["home", "review"]],
      ["Your work", ["spaces", "projects"]],
      ["Your pod", ["data", "display", "engine", "tools", "knowhow"]],
      ["Team", ["people"]],
      ["Your network", ["apps", "devices", "sources"]],
    ]);
    const rows = navFor("member").flatMap((g) => g.sections);
    const row = (id: string) => rows.find((s) => s.section.id === id);
    expect(row("engine")?.href).toBe("/processes");
    expect(row("engine")?.pages.map((p) => p.id)).toEqual([
      "processes",
      "automations",
    ]);
    // Data's own page (the data map) is an admin page: a member's Data
    // row lands on Documents, its first page; Pages is a peer section.
    expect(row("data")?.href).toBe("/documents");
    expect(row("data")?.pages.map((p) => p.id)).toEqual(["documents"]);
    expect(row("display")?.href).toBe("/pages");
    expect(row("tools")?.href).toBe("/tools");
    expect(row("knowhow")?.href).toBe("/knowhow/skills");
    // Personalities is an admin page: not listed.
    expect(row("knowhow")?.pages.map((p) => p.id)).toEqual(["skills", "rules"]);
    expect(row("people")?.href).toBe("/members");
    expect(row("apps")?.href).toBe("/my-connections");
    expect(row("devices")?.href).toBe("/my-devices");
  });

  it("keeps AI providers and Running the pod out of the member console, whoever is shown it", () => {
    for (const opens of ["member", "admin"] as const) {
      const ids = navFor("member", opens).flatMap((g) =>
        g.sections.map((s) => s.section.id)
      );
      for (const id of [
        "aiProviders",
        "marketplace",
        "status",
        "safety",
        "updates",
      ]) {
        expect(ids, `${opens}: ${id}`).not.toContain(id);
      }
    }
    // An admin keeps every one of those rows.
    const admin = navFor("admin").flatMap((g) =>
      g.sections.map((s) => s.section.id)
    );
    for (const id of ["sources", "aiProviders", "marketplace", "status"]) {
      expect(admin, id).toContain(id);
    }
  });

  it("lists Sources in the member menu: their own sources", () => {
    const ids = navFor("member").flatMap((g) =>
      g.sections.map((s) => s.section.id)
    );
    expect(ids).toContain("sources");
  });

  it("keeps Marketplace open to a member by link, out of their menu", () => {
    expect(navVisibleTo(navItem("marketplace"), "member")).toBe(true);
    expect(navSection("marketplace").memberMenu).toBe(false);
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
    expect(activeSectionId("/kinds")).toBe("data");
    expect(activeSectionId("/documents")).toBe("data");
    expect(activeSectionId("/data")).toBe("data");
    expect(activeSectionId("/automations/a1")).toBe("engine");
    expect(activeSectionId("/knowhow/rules")).toBe("knowhow");
    expect(activeSectionId("/knowhow/skills/s1")).toBe("knowhow");
    expect(activeSectionId("/knowhow/personalities")).toBe("knowhow");
    expect(activeSectionId("/knowhow")).toBe("knowhow");
    expect(activeSectionId("/approvals/limits")).toBe("permissions");
    expect(activeSectionId("/health")).toBe("status");
    expect(activeSectionId("/status")).toBe("status");
    expect(activeSectionId("/audit")).toBe("safety");
    expect(activeSectionId("/safety")).toBe("safety");
  });

  it("names the section a page lands on, and a member's own page", () => {
    expect(activeSectionId("/workspaces/w1")).toBe("spaces");
    expect(activeSectionId("/devices/d1")).toBe("devices");
    expect(activeSectionId("/my-devices")).toBe("devices");
    expect(activeSectionId("/my-connections")).toBe("apps");
    expect(activeSectionId("/building-blocks/in-use")).toBe("display");
    expect(activeSectionId("/views")).toBe("display");
    expect(activeSectionId("/pages")).toBe("display");
    expect(activeSectionId("/members")).toBe("people");
    expect(activeSectionId("/agents/a1")).toBe("agents");
    expect(activeSectionId("/access")).toBe("permissions");
    expect(activeSectionId("/tools")).toBe("tools");
    expect(activeSectionId("/intelligence/providers/p1")).toBe("aiProviders");
    expect(activeSectionId("/updates")).toBe("updates");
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
  it("folds Daily write limits and Calibration into Exceptions: lit by it, never listed", () => {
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

  it("sends Automations' old /rules links to /automations, and the bare /rules to Rules", () => {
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
    // The bare page moved under Know-how (11 Dec 2026): it lands there,
    // after the narrower Automations rules above (emitted first).
    expect(redirects.filter((r) => r.source === "/rules" && !r.has)).toEqual([
      { source: "/rules", destination: "/knowhow/rules", permanent: false },
    ]);
    const bare = redirects.findIndex((r) => r.source === "/rules" && !r.has);
    const narrow = redirects.findIndex((r) => r.source === "/rules" && r.has);
    expect(narrow).toBeGreaterThanOrEqual(0);
    expect(narrow).toBeLessThan(bare);
    expect(navHref("rules")).toBe("/knowhow/rules");
    // A rule's old focused link keeps its focus on the new page (its row is
    // `useFocusRow`'s), and is matched before the bare rule.
    const focused = redirects.findIndex(
      (r) => r.source === "/rules" && r.has?.[0]?.key === "focus"
    );
    expect(redirects[focused]).toEqual({
      source: "/rules",
      destination: "/knowhow/rules?focus=:focus",
      permanent: false,
      has: [
        { type: "query", key: "focus", value: "(?<focus>[A-Za-z0-9_-]{1,64})" },
      ],
    });
    expect(focused).toBeLessThan(bare);
    const id = "0b2c6c1e-4d1a-4f7e-9a3b-2c1d0e9f8a7b";
    expect(
      new RegExp(`^${redirects[focused]!.has![0]!.value}$`).exec(id)?.groups
        ?.focus
    ).toBe(id);
  });

  it("sends Tools' old Instructions filter to Know-how › Skills", () => {
    expect(consoleRedirects()).toContainEqual({
      source: "/tools",
      destination: "/knowhow/skills",
      permanent: false,
      has: [{ type: "query", key: "type", value: "instructions" }],
    });
    // Tools itself and its other filters stay where they are.
    expect(
      consoleRedirects().filter((r) => r.source === "/tools" && !r.has)
    ).toEqual([]);
  });

  it("keeps Agents & work's old link on the grid", () => {
    expect(consoleRedirects()).toContainEqual({
      source: "/governance/agents",
      destination: "/approvals?view=work",
      permanent: false,
    });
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
      ["/tools", "type=instructions", "/knowhow/skills", false],
      [
        "/rules",
        "focus=(?<focus>[A-Za-z0-9_-]{1,64})",
        "/knowhow/rules?focus=:focus",
        false,
      ],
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
      ["/rules", null, "/knowhow/rules", false],
      ["/governance/agents", null, "/approvals?view=work", false],
      ["/computers", null, "/devices", false],
      ["/computers/:id", null, "/devices/:id", false],
      ["/my-computers", null, "/my-devices", false],
      ["/my-computers/:id", null, "/my-devices/:id", false],
      ["/origins", null, "/applications", false],
      ["/connectors", null, "/sources", false],
      ["/trust-keys", null, "/security", false],
      ["/people", null, "/members", false],
      ["/governance", null, "/permissions", false],
      ["/pod", null, "/status", false],
      ["/sessions/:id", null, "/open/session/:id", false],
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
    // falls through to the `/sessions` page, which has no `root` and sends it Home
    // (no bare `/sessions` redirect: it would hide `?root=`), never into a broken
    // `/open` URL.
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
    expect(SEARCH_DESTINATION.person.label).toBe(navLabel("members"));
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

describe("Running the pod: Status, Safety and Updates (founder, 10–11 Dec 2026)", () => {
  const row = (id: string) =>
    navFor("admin")
      .flatMap((g) => g.sections)
      .find((s) => s.section.id === id);

  it("splits the old Pod section: Status, then Safety with the audit log last, then Updates, admin-only", () => {
    expect(row("status")?.href).toBe("/status");
    expect(row("status")?.pages.map((i) => [i.id, i.audience])).toEqual([
      ["health", "admin"],
      ["storage", "admin"],
      ["errors", "admin"],
    ]);
    expect(row("safety")?.href).toBe("/safety");
    expect(row("safety")?.pages.map((i) => [i.id, i.audience])).toEqual([
      ["security", "admin"],
      ["keys", "admin"],
      ["backups", "admin"],
      ["audit", "admin"],
    ]);
    expect(row("updates")?.href).toBe("/updates");
    expect(row("updates")?.pages).toEqual([]);
    expect(navSection("updates").landing).toBe("updates");
    expect(navLabel("updates")).toBe("Pod updates");
    expect(activeNavId("/updates")).toBe("updates");
    expect(navLabel("health")).toBe("Pod health");
    expect(activeNavId("/health")).toBe("health");
    expect(navLabel("storage")).toBe("Storage");
    expect(activeNavId("/disk")).toBe("storage");
    // A pod's edge answers /storage itself: no console page may live there.
    expect(navHref("storage")).toBe("/disk");
  });

  it("sends the old Pod page to Status, whose page keeps its read-outs", () => {
    expect(consoleRedirects().filter((r) => r.source === "/pod")).toEqual([
      { source: "/pod", destination: "/status", permanent: false },
    ]);
  });

  it("opens a server error on its own page, the path a 5xx body links to", () => {
    expect(serverErrorHref("a74f6adc-012e")).toBe("/errors/a74f6adc-012e");
    expect(activeNavId("/errors/a74f6adc-012e")).toBe("errors");
  });
});

describe("Views and Building blocks (founder, 19-20 Dec 2026)", () => {
  const row = (id: string, role: "admin" | "member") =>
    navFor(role)
      .flatMap((g) => g.sections)
      .find((s) => s.section.id === id);

  it("are three pages of the Display section for an admin, none a member's row of its own", () => {
    expect(row("display", "admin")?.pages.map((p) => p.href)).toEqual([
      "/views",
      "/pages",
      "/building-blocks",
    ]);
    for (const id of ["views", "buildingBlocks"]) {
      expect(row(id, "admin"), id).toBeUndefined();
      expect(row(id, "member"), id).toBeUndefined();
    }
  });

  it("opens each and lights it up, its parts and the interim places too", () => {
    expect(navLabel("views")).toBe("Views");
    expect(navLabel("buildingBlocks")).toBe("Building blocks");
    expect(activeNavId("/views")).toBe("views");
    expect(activeNavId("/building-blocks")).toBe("buildingBlocks");
    expect(activeNavId("/building-blocks/cells/cell%3Aa")).toBe(
      "buildingBlocks"
    );
    expect(activeNavId("/building-blocks/renderers")).toBe("buildingBlocks");
  });

  it("says Display only as the section's name, and the old Display page is no address", () => {
    // The section is Display (founder, 21 Dec 2026); no page item or href is.
    const words = NAV_ITEMS.flatMap((i) => [i.id, i.label, i.href]);
    expect(words.filter((w) => /display/i.test(w))).toEqual([]);
    expect(navSection("display").label).toBe("Display");
  });

  it("keeps Pages out of Data: a member's page, the Documents list with an html preset", () => {
    expect(navSection("data").pages).toEqual([
      "kinds",
      "entities",
      "documents",
    ]);
    expect(navItem("pages").audience).toBe("member");
    expect(navItem("pages").href).toBe("/pages");
    expect(navLabel("pages")).toBe("Pages");
    expect(activeNavId("/pages")).toBe("pages");
  });
});

describe("Team, Know-how and AI providers (founder, 10–11 Dec 2026)", () => {
  const row = (id: string, role: "admin" | "member" = "admin") =>
    navFor(role)
      .flatMap((g) => g.sections)
      .find((s) => s.section.id === id);

  it("puts People, Agents and Permissions in Team; Permissions lands on its roles-first home and lists Roles and Exceptions", () => {
    expect(row("people")?.href).toBe("/members");
    expect(navLabel("members")).toBe("People");
    expect(row("agents")?.href).toBe("/agents");
    expect(row("permissions")?.href).toBe("/permissions");
    expect(navSection("permissions").landing).toBe("permissions");
    expect(row("permissions")?.pages.map((p) => p.id)).toEqual([
      "permRoles",
      "approvals",
    ]);
    expect(navLabel("permRoles")).toBe("Roles");
    expect(navLabel("approvals")).toBe("Exceptions");
    // Limits and Calibration stay folded under Exceptions (its tabs).
    expect(navItem("writeLimits").within).toBe("approvals");
    expect(navItem("calibration").within).toBe("approvals");
  });

  it("keeps Who can do what one click down: its own address, lit as Permissions, never a row", () => {
    expect(navHref("whoCan")).toBe("/access");
    expect(navItem("whoCan").within).toBe("permissions");
    expect(NAV_SECTIONS.flatMap((s) => s.pages)).not.toContain("whoCan");
    expect(activeNavId("/access")).toBe("permissions");
    expect(activeSectionId("/access")).toBe("permissions");
    // A role's page lights Roles, not the home.
    expect(activeNavId("/permissions/roles/agent-read-propose")).toBe(
      "permRoles"
    );
    expect(activeNavId("/permissions")).toBe("permissions");
  });

  it("lists Skills, Rules and Personalities under Know-how, a section with its own page", () => {
    expect(row("knowhow")?.href).toBe("/knowhow");
    expect(navSection("knowhow").landing).toBeUndefined();
    expect(row("knowhow")?.pages.map((p) => p.id)).toEqual([
      "skills",
      "rules",
      "personalities",
    ]);
    // Every Know-how page lives under its own address, so the section
    // lights up on each of them and on their objects' pages.
    for (const id of ["skills", "rules", "personalities"] as const) {
      expect(navHref(id).startsWith("/knowhow/"), id).toBe(true);
    }
    expect(NAV_SECTIONS.map((s) => s.id)).not.toContain("governance");
  });

  it("gives Tools its own row, out of Engine", () => {
    expect(row("tools")?.href).toBe("/tools");
    expect(navSection("tools").landing).toBe("tools");
    expect(navSection("engine").pages).not.toContain("tools");
  });

  it("names the Intelligence page AI providers, on its own route", () => {
    expect(row("aiProviders")?.href).toBe("/intelligence");
    expect(navLabel("intelligence")).toBe("AI providers");
    expect(activeNavId("/intelligence/services/s1")).toBe("intelligence");
  });

  it("sends People and agents' page to People, and Rules and access' to Permissions", () => {
    const bare = (source: string) =>
      consoleRedirects().filter((r) => r.source === source && !r.has);
    expect(bare("/people")).toEqual([
      { source: "/people", destination: "/members", permanent: false },
    ]);
    // Follows Permissions' row wherever it lands.
    expect(bare("/governance")).toEqual([
      {
        source: "/governance",
        destination: navSection("permissions").href,
        permanent: false,
      },
    ]);
  });

  it("never widens what a member sees: the same pages or fewer", () => {
    // Every page a member's sidebar reaches (a row's landing or a listed
    // page), against what it reached before the regroup (backend 66e87602):
    // a regroup moves rows, it never opens a page.
    const pages = (role: "admin" | "member") =>
      navFor(role)
        .flatMap((g) => g.sections)
        .flatMap((s) => [
          ...(s.section.landing ? [s.section.landing] : []),
          ...s.pages.map((p) => p.id),
        ])
        .filter((id) => navVisibleTo(navItem(id as never), role))
        .sort();
    expect(pages("member")).toEqual(
      [
        "automations",
        // Data › Documents (founder, 17 Dec 2026): their own floor.
        "documents",
        // Data › Pages (founder, 19-20 Dec 2026): the same floored door
        // with the html preset.
        "pages",
        "home",
        "members",
        "processes",
        "projects",
        "review",
        "rules",
        "skills",
        // Sources: their own list (route-policy).
        "sources",
        "spaces",
        "tools",
        // Engine, Tools and Know-how came back to the member console
        // (founder, 15 Dec 2026), pages a member already opened by link;
        // Marketplace stays out of it.
      ].sort()
    );
    // A member's row never leads to an admin hub.
    const hubs = NAV_SECTIONS.filter((s) => !s.landing).map((s) => s.href);
    const memberRows = navFor("member")
      .flatMap((g) => g.sections)
      .map((s) => s.href);
    expect(memberRows.filter((h) => hubs.includes(h))).toEqual([]);
  });
});
