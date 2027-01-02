import { describe, expect, it } from "vitest";

import {
  activeNavId,
  activeSectionId,
  activeSettingsPage,
  agentHref,
  computerHref,
  consoleRedirects,
  isSettingsPath,
  MENU_SECTIONS,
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
  sectionPagesFor,
  serverErrorHref,
  SETTINGS_GROUPS,
  settingsFor,
  settingsHref,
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

describe("Interfaces holds Apps, Pages, Views and Building blocks (decision 7020a986)", () => {
  it("is one section of Your work with a page of its own, the same for an admin and a member", () => {
    for (const role of ["admin", "member"] as const) {
      const work = navFor(role).find((g) => g.id === "work");
      const row = work?.sections.find((s) => s.section.id === "interfaces");
      expect(row?.href, role).toBe("/interfaces");
      expect(
        row?.pages.map((p) => [p.id, p.href]),
        role
      ).toEqual([
        ["yourApps", "/interfaces/apps"],
        ["pages", "/pages"],
        ["views", "/views"],
        ["buildingBlocks", "/building-blocks"],
      ]);
    }
    expect(navSection("interfaces").landing).toBeUndefined();
  });

  it("lights up on each of its pages, and its own page is no page's", () => {
    for (const path of [
      "/interfaces",
      "/interfaces/apps",
      "/pages",
      "/views",
      "/building-blocks/cells/cell%3Aa",
    ]) {
      expect(activeSectionId(path), path).toBe("interfaces");
      expect(activeSectionId(path, "member"), path).toBe("interfaces");
    }
    expect(activeNavId("/interfaces")).toBeNull();
    expect(activeNavId("/interfaces/apps")).toBe("yourApps");
  });

  it("leaves no section, page or word of the old Display", () => {
    const words = [
      ...NAV_ITEMS.flatMap((i) => [i.id, i.label, i.href]),
      ...NAV_SECTIONS.flatMap((x) => [x.id, x.label, x.href]),
    ];
    expect(words.filter((w) => /display/i.test(w))).toEqual([]);
  });
});

describe("navFor: the menu (decisions 8ec6b558, 7020a986)", () => {
  const sections = (role: "admin" | "member") =>
    navFor(role).map((g) => [g.label, g.sections.map((s) => s.section.id)]);

  it("shows an admin what they open every day, present first, in its group", () => {
    expect(sections("admin")).toEqual([
      [null, ["home", "review"]],
      ["Your work", ["spaces", "projects", "interfaces"]],
      [
        "Your pod",
        ["data", "engine", "knowhow", "tools", "team", "marketplace"],
      ],
    ]);
  });

  it("shows a member the same groups without what only an admin runs", () => {
    expect(sections("member")).toEqual([
      [null, ["home", "review"]],
      ["Your work", ["spaces", "projects", "interfaces"]],
      ["Your pod", ["data", "knowhow", "tools", "team"]],
    ]);
  });

  it("lists each section's pages for each of them", () => {
    const listed = (role: "admin" | "member") =>
      Object.fromEntries(
        navFor(role)
          .flatMap((g) => g.sections)
          .filter((s) => s.pages.length > 0)
          .map((s) => [s.section.id, [s.href, s.pages.map((p) => p.id)]])
      );
    const interfaces = [
      "/interfaces",
      ["yourApps", "pages", "views", "buildingBlocks"],
    ];
    expect(listed("admin")).toEqual({
      interfaces,
      data: ["/data", ["kinds", "entities", "documents"]],
      engine: ["/engine", ["processes", "automations"]],
      knowhow: ["/knowhow", ["skills", "rules", "personalities"]],
      team: ["/members", ["members", "agents"]],
    });
    expect(listed("member")).toEqual({
      interfaces,
      data: ["/data", ["entities", "documents"]],
      // No Engine: the processes they can run are part of what they know how
      // to do. The section's own page is an admin's.
      knowhow: ["/processes", ["processes", "skills", "rules"]],
      team: ["/members", ["members", "agents"]],
    });
  });

  it("keeps out of a member's menu pages they still open by link or search", () => {
    const inMenu = navFor("member").flatMap((g) =>
      g.sections.flatMap((s) => [s.href, ...s.pages.map((p) => p.href)])
    );
    for (const id of ["automations", "marketplace", "sources"] as const) {
      expect(navVisibleTo(navItem(id), "member"), id).toBe(true);
      expect(inMenu, id).not.toContain(navHref(id));
    }
  });

  it("lists, under a member's section, only the pages their role opens", () => {
    for (const section of NAV_SECTIONS) {
      expect(
        sectionPagesFor(section, "member").every((p) =>
          navVisibleTo(p, "member")
        ),
        section.id
      ).toBe(true);
      // `memberPages` never names a page the filter then drops in silence.
      for (const id of section.memberPages ?? []) {
        expect(navVisibleTo(navItem(id), "member"), id).toBe(true);
      }
    }
  });

  it("places every page of the table once for an admin: in the menu, in Settings, or folded", () => {
    const placed = MENU_SECTIONS.flatMap((s) => [
      ...s.pages,
      ...(s.landing ? [s.landing] : []),
    ]);
    expect(new Set(placed).size).toBe(placed.length);
    const lost = NAV_ITEMS.filter(
      (i) =>
        !i.within && !placed.includes(i.id as never) && !isSettingsPath(i.href)
    ).map((i) => i.id);
    expect(lost).toEqual([]);
    // And never in both.
    expect(placed.filter((id) => isSettingsPath(navHref(id)))).toEqual([]);
  });

  it("never lists a section's landing page again under it", () => {
    for (const s of NAV_SECTIONS) {
      if (s.landing) expect(s.pages).not.toContain(s.landing);
    }
  });
});

describe("Settings (decision 7020a986)", () => {
  const ids = (
    role: "admin" | "member",
    level: "owner" | "admin" | "member" | null
  ) => settingsFor(role, level).map((g) => [g.id, g.pages.map((p) => p.id)]);
  const YOU = [
    "you",
    [
      "profile",
      "language",
      "myConnections",
      "myDevices",
      "notifications",
      "mySecrets",
      "review",
    ],
  ];

  it("shows a member their own pages only, whatever the level says", () => {
    expect(ids("member", "member")).toEqual([YOU]);
    // An owner viewing as a member; a level no one stamped.
    expect(ids("member", "owner")).toEqual([YOU]);
    expect(ids("member", null)).toEqual([YOU]);
  });

  it("shows an admin the pod's too, and Ownership to the owner alone", () => {
    const running = ["status", "safety", "updates", "audit"];
    const pod = [
      YOU,
      ["pod", ["look", "renderers", "podDefaults"]],
      ["access", ["roles", "exceptions"]],
      [
        "connections",
        ["connectedApps", "sources", "devices", "aiProviders", "keys"],
      ],
    ];
    for (const level of ["admin", null] as const) {
      expect(ids("admin", level)).toEqual([...pod, ["running", running]]);
    }
    expect(ids("admin", "owner")).toEqual([
      ...pod,
      ["running", [...running, "ownership"]],
    ]);
  });

  it("has unique ids and addresses", () => {
    const pages = SETTINGS_GROUPS.flatMap(
      (g): { id: string; href: string }[] => [...g.pages]
    );
    expect(new Set(pages.map((p) => p.id)).size).toBe(pages.length);
    expect(new Set(pages.map((p) => p.href)).size).toBe(pages.length);
    expect(settingsHref("profile")).toBe("/settings/security");
    expect(settingsHref("ownership")).toBe("/settings/ownership");
  });

  it("owns every address of its pages, the ones below and the parts elsewhere", () => {
    for (const [path, page] of [
      ["/settings/security", "profile"],
      ["/settings/security/passkeys", "profile"],
      ["/settings/language", "language"],
      ["/my-connections", "myConnections"],
      ["/apps/app_1", "myConnections"],
      ["/my-devices/d1", "myDevices"],
      ["/my-vault/s1", "mySecrets"],
      ["/permissions/roles/r1", "roles"],
      ["/access", "roles"],
      ["/approvals/limits", "exceptions"],
      ["/applications/key/k1", "connectedApps"],
      ["/sources/s1", "sources"],
      ["/disk", "status"],
      ["/health", "status"],
      ["/errors/e1", "status"],
      ["/backups", "safety"],
      ["/security", "safety"],
      ["/updates", "updates"],
    ] as const) {
      expect(activeSettingsPage(path), path).toBe(page);
      expect(isSettingsPath(path), path).toBe(true);
      // The menu lights nothing there.
      for (const role of ["admin", "member"] as const) {
        expect(activeSectionId(path, role), path).toBeNull();
      }
    }
  });

  it("owns nothing else", () => {
    for (const path of [
      "/home",
      "/settings",
      "/marketplace",
      "/knowhow/rules",
      "/members/u1",
      "/agents",
      "/keysmith",
      "/my-devices-old",
      "/open/entity/e1",
    ]) {
      expect(isSettingsPath(path), path).toBe(false);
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
  });

  it("names the section a page lands on", () => {
    expect(activeSectionId("/workspaces/w1")).toBe("spaces");
    expect(activeSectionId("/tools")).toBe("tools");
    expect(activeSectionId("/marketplace/linear")).toBe("marketplace");
  });

  it("lights Team on people and on agents", () => {
    for (const role of ["admin", "member"] as const) {
      expect(activeSectionId("/members", role)).toBe("team");
      expect(activeSectionId("/members/u1", role)).toBe("team");
      expect(activeSectionId("/agents", role)).toBe("team");
      expect(activeSectionId("/agents/a1", role)).toBe("team");
    }
  });

  it("follows the menu the viewer has: a process is Know-how's for a member", () => {
    expect(activeSectionId("/processes")).toBe("engine");
    expect(activeSectionId("/processes", "member")).toBe("knowhow");
    // Theirs to open, but no row of their menu.
    expect(activeSectionId("/automations", "member")).toBeNull();
    expect(activeSectionId("/marketplace", "member")).toBeNull();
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
    expect(settingsHref("exceptions")).toBe(navHref("approvals"));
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
      ["/start/tools", null, "/home", false],
      ["/start/projects", null, "/home", false],
      ["/start/apps", null, "/home", false],
      ["/start/defaults", null, "/home", false],
      ["/templates", null, "/processes", false],
      ["/templates/:id", null, "/processes/:id", false],
      ["/rules/:id", null, "/automations/:id", false],
      ["/rules", null, "/knowhow/rules", false],
      ["/governance", null, "/permissions", false],
      ["/governance/agents", null, "/approvals?view=work", false],
      ["/computers", null, "/devices", false],
      ["/computers/:id", null, "/devices/:id", false],
      ["/my-computers", null, "/my-devices", false],
      ["/my-computers/:id", null, "/my-devices/:id", false],
      ["/origins", null, "/applications", false],
      ["/connectors", null, "/sources", false],
      ["/trust-keys", null, "/security", false],
      ["/people", null, "/members", false],
      ["/pod", null, "/status", false],
      ["/sessions/:id", null, "/open/session/:id", false],
      ["/runs", null, "/home", false],
      ["/settings", null, "/settings/security", false],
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
    expect(SEARCH_DESTINATION.person.href("u1")).toBe("/members/u1");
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

describe("Status and Safety: sections Settings opens, with a page of their own", () => {
  it("still lists their parts on their page, the audit log last, admin-only", () => {
    const parts = (id: "status" | "safety") =>
      sectionPagesFor(navSection(id), "admin").map((i) => [i.id, i.audience]);
    expect(navSection("status").href).toBe("/status");
    expect(parts("status")).toEqual([
      ["health", "admin"],
      ["storage", "admin"],
      ["errors", "admin"],
    ]);
    expect(navSection("safety").href).toBe("/safety");
    expect(parts("safety")).toEqual([
      ["security", "admin"],
      ["keys", "admin"],
      ["backups", "admin"],
      ["audit", "admin"],
    ]);
    for (const id of ["status", "safety"] as const) {
      expect(MENU_SECTIONS.map((s) => s.id)).not.toContain(id);
      expect(sectionPagesFor(navSection(id), "member")).toEqual([]);
    }
  });

  it("names the pod's pages", () => {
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

describe("Views, Building blocks and Pages (founder, 19-20 Dec 2026)", () => {
  it("opens each and lights it up, its parts too", () => {
    expect(navLabel("views")).toBe("Views");
    expect(navLabel("buildingBlocks")).toBe("Building blocks");
    expect(activeNavId("/views")).toBe("views");
    expect(activeNavId("/building-blocks")).toBe("buildingBlocks");
    expect(activeNavId("/building-blocks/cells/cell%3Aa")).toBe(
      "buildingBlocks"
    );
    expect(activeNavId("/building-blocks/renderers")).toBe("buildingBlocks");
  });

  it("keeps Pages out of Data: a member's page, the Documents list with an html preset", () => {
    expect(navSection("data").pages).not.toContain("pages");
    expect(navItem("pages").audience).toBe("member");
    expect(navItem("pages").href).toBe("/pages");
    expect(navLabel("pages")).toBe("Pages");
    expect(activeNavId("/pages")).toBe("pages");
  });
});

describe("Team, Know-how, access and AI providers", () => {
  const row = (id: string, role: "admin" | "member" = "admin") =>
    navFor(role)
      .flatMap((g) => g.sections)
      .find((s) => s.section.id === id);

  it("names people, agents, roles and exceptions", () => {
    expect(row("team")?.href).toBe("/members");
    expect(navLabel("members")).toBe("People");
    expect(navLabel("agents")).toBe("Agents");
    expect(settingsHref("roles")).toBe(navHref("permissions"));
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
    expect(activeSettingsPage("/access")).toBe("roles");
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
    expect(settingsHref("aiProviders")).toBe("/intelligence");
    expect(navLabel("intelligence")).toBe("AI providers");
    expect(activeNavId("/intelligence/services/s1")).toBe("intelligence");
  });

  it("sends People and agents' page to People, and Rules and access' to Permissions", () => {
    const bare = (source: string) =>
      consoleRedirects().filter((r) => r.source === source && !r.has);
    expect(bare("/people")).toEqual([
      { source: "/people", destination: "/members", permanent: false },
    ]);
    expect(bare("/governance")).toEqual([
      {
        source: "/governance",
        destination: navHref("permissions"),
        permanent: false,
      },
    ]);
  });
});
