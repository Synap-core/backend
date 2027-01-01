import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { resolveObjectNounPlural } from "@synap-core/types/vocabulary";
import {
  CONSOLE_APP_VIAS,
  CONSOLE_PAGES,
  CONSOLE_REVIEW_TYPES,
  consolePath,
  type ConsoleTarget,
} from "@synap-core/types/console";

import {
  agentHref,
  computerHref,
  consoleRedirects,
  DIAGNOSE_DESTINATION,
  DIAGNOSE_IN_APP,
  NAV_ITEMS,
  NAV_SECTIONS,
  SETTINGS_GROUPS,
  navFor,
  navItem,
  navHref,
  pendingIssuerHref,
  SEARCH_DESTINATION,
  settingsFor,
  WORK_MOVED_TO_APP,
  type NavId,
  type SettingsPage,
} from "../lib/console-nav";
import {
  isBannedAdminPath,
  isMatcherExcluded,
  isSelfService,
  routeAccess,
} from "../lib/route-policy";
import {
  APP_VIAS,
  appHref,
} from "../app/(admin)/applications/_lib/app-inventory";
import { REVIEW_FILTERS } from "../app/(admin)/review/_lib/review-rows";

/**
 * The console's IA invariants. Each one is a defect that typechecks:
 *
 *   • an admin page under a self-service or matcher-excluded prefix renders
 *     with the wrong gate (or none) and nothing errors;
 *   • a moved page whose old URL is not redirected breaks every bookmark;
 *   • a palette category or diagnose section without a nav home links nowhere;
 *   • a nav word that forks from the vocabulary registry is the hand-written
 *     label map `.claude/rules/vocabulary.md` forbids.
 */

const NAV_IDS = new Set(NAV_ITEMS.map((i) => i.id));

describe("console nav", () => {
  it("leaves no page behind a bare redirect: a redirected address has no page.tsx", () => {
    // Next applies next.config redirects before the file system, so a page
    // left at a redirected address (the old /pod, /people, /governance) is
    // dead code nobody can open.
    const adminDir = fileURLToPath(new URL("../app/(admin)", import.meta.url));
    const bare = consoleRedirects()
      .filter((r) => !r.has && !r.source.includes(":"))
      .map((r) => r.source);
    expect(bare).toEqual(
      expect.arrayContaining(["/pod", "/people", "/governance"])
    );
    expect(
      bare.filter((s) => existsSync(join(adminDir, s, "page.tsx")))
    ).toEqual([]);
  });

  it("points every nav item at a page that exists", () => {
    const adminDir = fileURLToPath(new URL("../app/(admin)", import.meta.url));
    const missing = NAV_ITEMS.filter(
      (i) => !existsSync(join(adminDir, i.href, "page.tsx"))
    ).map((i) => i.href);
    expect(missing).toEqual([]);
  });

  it("points every section of its own at a page that exists", () => {
    // Decision 8ec6b558: a section without a landing item has a page of its
    // own (`/data`, `/status`…) or opens one of its pages (Team). A missing
    // page is a dead row; one under a self-service or matcher-excluded prefix
    // renders with the wrong gate.
    const adminDir = fileURLToPath(new URL("../app/(admin)", import.meta.url));
    const own = NAV_SECTIONS.filter((s) => !s.landing);
    expect(own.length).toBeGreaterThan(3);
    expect(
      own
        .filter((s) => !existsSync(join(adminDir, s.href, "page.tsx")))
        .map((s) => s.href)
    ).toEqual([]);
    expect(
      own
        .filter(
          (s) =>
            isSelfService(s.href) ||
            isMatcherExcluded(s.href) ||
            isBannedAdminPath(s.href)
        )
        .map((s) => s.href)
    ).toEqual([]);
  });

  it("opens a section's own page to members exactly when their menu leads there", () => {
    // A page a member's row opens must let them in; one it does not (Engine,
    // Know-how, Status) must stay an admin's: opening it is an audit of its
    // reads, never a nav edit.
    const memberRows = new Set(
      navFor("member").flatMap((g) => g.sections.map((s) => s.href))
    );
    const wrong = NAV_SECTIONS.filter((s) => !s.landing)
      .filter(
        (s) => (routeAccess(s.href) === "signed-in") !== memberRows.has(s.href)
      )
      .map((s) => s.href);
    expect(wrong).toEqual([]);
  });

  it("points every page of Settings at a page that exists, gated for whom it is", () => {
    const app = fileURLToPath(new URL("../app", import.meta.url));
    const pages: SettingsPage[] = SETTINGS_GROUPS.flatMap(
      (g): SettingsPage[] => [...g.pages]
    );
    expect(pages.length).toBeGreaterThan(15);
    const missing = pages.filter(
      (p) =>
        !existsSync(join(app, p.href, "page.tsx")) &&
        !existsSync(join(app, "(admin)", p.href, "page.tsx"))
    );
    expect(missing.map((p) => p.href)).toEqual([]);
    // Sources is a member's page too (their own), only not in their Settings.
    const open = pages.filter(
      (p) => p.audience !== "member" && routeAccess(p.href) !== "admin"
    );
    expect(open.map((p) => p.href)).toEqual(["/sources"]);
  });

  it("offers each viewer only doors the route policy opens for them: no dead doors", () => {
    // Derived from routeAccess itself, never the nav's own audience: every
    // row and listed page of the menu and of Settings must open for the
    // viewer's session. A member's gate is the signed-in tier; an admin's is
    // any gated page.
    for (const role of ["admin", "member"] as const) {
      const hrefs = [
        ...navFor(role)
          .flatMap((g) => g.sections)
          .flatMap((s) => [s.href, ...s.pages.map((p) => p.href)]),
        ...settingsFor(role, role === "admin" ? "owner" : "member").flatMap(
          (g) => g.pages.map((p) => p.href)
        ),
      ];
      // Non-vacuous: every viewer is drawn a real sidebar.
      expect(hrefs.length, role).toBeGreaterThan(8);
      const dead = hrefs.filter((h) =>
        role === "member"
          ? routeAccess(h) === "admin"
          : routeAccess(h) === "public"
      );
      expect(dead, role).toEqual([]);
    }
    // Self-check: the scan sees an admin page as dead for a member.
    expect(routeAccess("/kinds")).toBe("admin");
  });

  it("has unique ids and unique hrefs", () => {
    expect(NAV_IDS.size).toBe(NAV_ITEMS.length);
    expect(new Set(NAV_ITEMS.map((i) => i.href)).size).toBe(NAV_ITEMS.length);
  });

  it("never puts an admin page under a self-service or banned prefix", () => {
    const bad = NAV_ITEMS.filter((i) => i.audience === "admin").flatMap((i) =>
      [i.href, ...(i.match ?? [])].filter(
        (p) => isSelfService(p) || isMatcherExcluded(p) || isBannedAdminPath(p)
      )
    );
    expect(bad).toEqual([]);
  });

  it("gives members only the pages whose reads were audited as floored", () => {
    // A page joins this list only after every read behind it was audited as
    // floored on the caller (decision 8ec6b558, plan Lanes C and M; each
    // reason sits beside its path in route-policy MEMBER_CONSOLE_PATHS),
    // never by a nav edit alone.
    const memberIds = NAV_ITEMS.filter((i) => i.audience === "member").map(
      (i) => i.id
    );
    expect([...memberIds].sort()).toEqual(
      [
        // Decision 7020a986: a member sees what an admin does of Interfaces,
        // Data and Team, their own rows only (route-policy says how).
        "agents",
        "buildingBlocks",
        "entities",
        "views",
        "yourApps",
        "automations",
        // Data › Documents: `documents.list` floored on the caller
        // (founder, 17 Dec 2026; route-policy).
        "documents",
        "history",
        "home",
        "marketplace",
        "members",
        // Data › Pages (founder, 19-20 Dec 2026): the same floored
        // `documents.list`, the html preset (route-policy).
        "pages",
        "processes",
        "projects",
        "review",
        "rules",
        "settings",
        // Your network › Sources: `connectors.sources` with `whose: "mine"`,
        // floored on the caller; the pod-wide lens is the admin's (route-policy).
        "sources",
        // Know-how › Skills: Tools' own floored `skills.list` read (route-policy).
        "skills",
        "spaces",
        "tools",
      ].sort()
    );
  });

  it("never draws the pod admin's whole-pod read on a page a member opens", () => {
    // Lane M: each opened page reads the member's floored twin when the
    // viewer is a member (`useConsoleRole`); the admin read is gated on the
    // role. A page that calls it unconditionally would answer a member with
    // FORBIDDEN (or, if the gate were ever widened, a leak).
    const adminDir = fileURLToPath(new URL("../app/(admin)", import.meta.url));
    const gated: Array<[string, string]> = [
      ["workspaces/page.tsx", "workspaces.adminOverview"],
      ["projects/page.tsx", "projects.adminList"],
      ["processes/page.tsx", "workspaces.adminListAll"],
      ["automations/page.tsx", "workspaces.adminListAll"],
      // The People list and a person's page read pod roles through
      // `usePodRoles`.
      ["members/_lib/use-pod-roles.ts", "access.list"],
      // The ⌘K palette searches Spaces for a member too (a member page).
      ["components/search-modal.tsx", "workspaces.adminListAll"],
    ];
    for (const [file, read] of gated) {
      const src = readFileSync(join(adminDir, file), "utf8");
      const at = src.indexOf(`trpc.${read}.useQuery(`);
      expect(at, `${file} still reads ${read}`).toBeGreaterThan(-1);
      // The call's options name the role gate within the same call: an
      // `enabled:` that requires `isAdmin` (never `!isAdmin`).
      const call = src.slice(at, src.indexOf(");", at));
      expect(call, `${file}: ${read} is not gated on the role`).toMatch(
        /enabled:[^,\n]*(?<![!\w])isAdmin\b/
      );
    }
  });

  it("a person's door is their page, never the People list with ?focus", () => {
    // Lane T5: `/members/[id]` replaced the drawer the list opened on focus.
    const app = fileURLToPath(new URL("../app", import.meta.url));
    // The one other door: a MEMBER has no person page, so the palette's
    // member branch lands them on the list, on that row.
    const MEMBER_BRANCH = /: navHref\("members", \{ focus: p\.id \}\)/;
    const offenders = (readdirSync(app, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) =>
        /navHref\(\s*"members",\s*\{\s*focus/.test(
          readFileSync(join(app, f), "utf8").replace(MEMBER_BRANCH, "")
        )
      );
    expect(offenders).toEqual([]);
  });

  it("opens every member page to a member's session, and no admin page", () => {
    // The nav and the proxy decide together: a `member` item whose path the
    // proxy refuses sends every member to /forbidden; an `admin` item whose
    // path the proxy opens shows a page to members that no audit opened.
    const member = NAV_ITEMS.filter((i) => i.audience === "member");
    expect(member.length).toBeGreaterThan(3);
    expect(
      member.filter((i) => routeAccess(i.href) !== "signed-in").map((i) => i.id)
    ).toEqual([]);
    expect(
      NAV_ITEMS.filter(
        (i) => i.audience === "admin" && routeAccess(i.href) !== "admin"
      ).map((i) => i.id)
    ).toEqual([]);
  });

  it("turns every legacy entry, a page's or a section's, into a redirect", () => {
    const rules = consoleRedirects();
    const owners = [...NAV_ITEMS, ...NAV_SECTIONS];
    expect(NAV_SECTIONS.some((s) => s.legacy?.length)).toBe(true);
    for (const item of owners) {
      for (const legacy of item.legacy ?? []) {
        expect(
          rules.some(
            (r) =>
              r.source === legacy.source &&
              r.destination === (legacy.destination ?? item.href) &&
              r.permanent === false &&
              (legacy.query
                ? r.has?.[0]?.key === legacy.query.key &&
                  r.has[0].value === legacy.query.value
                : r.has === undefined)
          ),
          `${item.id} ← ${legacy.source}`
        ).toBe(true);
      }
    }
  });

  it("never redirects a live nav page or section page away", () => {
    const hrefs = new Set([
      ...NAV_ITEMS.map((i) => i.href),
      ...NAV_SECTIONS.map((s) => s.href),
    ]);
    const bareSources = consoleRedirects()
      .filter((r) => !r.has)
      .map((r) => r.source);
    expect(bareSources.filter((s) => hrefs.has(s))).toEqual([]);
  });

  it("uses the registry's plural for every kind-backed label", () => {
    const forked = NAV_ITEMS.filter(
      (i) => i.kind && resolveObjectNounPlural(i.kind) !== i.label
    ).map((i) => `${i.id}: ${i.label} ≠ ${resolveObjectNounPlural(i.kind)}`);
    expect(forked).toEqual([]);
  });

  it("uses the registry's plural for every kind-backed palette heading", () => {
    const forked = Object.entries(SEARCH_DESTINATION)
      .filter(([, d]) => d.kind && resolveObjectNounPlural(d.kind) !== d.label)
      .map(([c, d]) => `${c}: ${d.label} ≠ ${resolveObjectNounPlural(d.kind)}`);
    expect(forked).toEqual([]);
  });

  it("pins the client places that name a kind", () => {
    // Requests IS the proposal kind's word: without `kind` the guard above
    // could not see it fork.
    expect(navItem("review").kind).toBe("proposal");
    expect(SEARCH_DESTINATION.proposal.kind).toBe("proposal");
  });
});

describe("every door has a nav home", () => {
  it("maps every search category to a nav item", () => {
    for (const [category, dest] of Object.entries(SEARCH_DESTINATION)) {
      expect(NAV_IDS.has(dest.nav), category).toBe(true);
    }
  });

  it("maps every diagnose section the server emits to a nav item or the app's Work", () => {
    // Read from the server's source, not a copy: a section added there must
    // be placed here before Home can route it.
    const dir = fileURLToPath(
      new URL("../../../packages/api/src/services/diagnose", import.meta.url)
    );
    const keys = new Set<string>();
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      const src = readFileSync(join(dir, file), "utf8");
      for (const m of src.matchAll(/\bkey:\s*"([a-z_]+)"/g)) keys.add(m[1]);
    }
    expect(keys.size).toBeGreaterThan(5);
    const unplaced = [...keys].filter(
      (k) => !(k in DIAGNOSE_DESTINATION) && !DIAGNOSE_IN_APP.has(k)
    );
    expect(unplaced).toEqual([]);
    for (const [key, nav] of Object.entries(DIAGNOSE_DESTINATION)) {
      expect(NAV_IDS.has(nav), key).toBe(true);
      expect(DIAGNOSE_IN_APP.has(key), `${key} placed twice`).toBe(false);
    }
    for (const key of DIAGNOSE_IN_APP) {
      expect(keys.has(key), `${key} is not a server section`).toBe(true);
    }
  });
});

/**
 * `@synap-core/types/console` is the table clients (desktop, Relay, app kits)
 * build console links from. They cannot import this app, so these pins are
 * what stops a client link from naming a page that moved, a `?focus=` the page
 * ignores, or an admin page shown to a member.
 */
describe("the client link contract (@synap-core/types/console)", () => {
  const appDir = fileURLToPath(new URL("../app", import.meta.url));
  const navByHref = new Map(NAV_ITEMS.map((i) => [i.href, i]));
  const pages = Object.entries(CONSOLE_PAGES) as Array<
    [
      keyof typeof CONSOLE_PAGES,
      (typeof CONSOLE_PAGES)[keyof typeof CONSOLE_PAGES],
    ]
  >;

  it("names no page that left the console for the app", () => {
    // Jobs and Runs (`WORK_MOVED_TO_APP`): a client link to one would only
    // ever reach a redirect. Their pages are gone, too.
    const moved = WORK_MOVED_TO_APP.filter((r) => !r.has).map((r) => r.source);
    expect(moved).toEqual(expect.arrayContaining(["/runs"]));
    expect(pages.filter(([, p]) => moved.includes(p.path))).toEqual([]);
    for (const path of moved.filter((m) => !m.includes(":"))) {
      expect(existsSync(join(appDir, "(admin)", path, "page.tsx")), path).toBe(
        false
      );
    }
  });

  it("serves /sessions?root= as a page and sends a bare /sessions Home through it", () => {
    // Decision proposal 5dc0467e (founder, 20 Dec 2026) overrides the 16 Nov
    // removal of the Jobs list for ONE page: a session's branches. No bare
    // redirect may shadow it (Next applies redirects before pages); the old
    // `?focus=` bookmark still lands on its object, and the page itself
    // answers a missing root with Home.
    const redirects = consoleRedirects();
    expect(redirects.filter((r) => r.source === "/sessions" && !r.has)).toEqual(
      []
    );
    expect(
      redirects.find((r) => r.source === "/sessions" && r.has)?.destination
    ).toBe("/open/session/:id");
    const page = readFileSync(
      join(appDir, "(admin)", "sessions", "page.tsx"),
      "utf8"
    );
    expect(page).toMatch(/redirect\("\/home"\)/);
    expect(page).toMatch(/searchParams/);
    expect(page).toMatch(/\broot\b/);
  });

  /** The source directory of a console route: in `(admin)`, the person's own
   * Settings pages included, or outside it (the receiver pages). */
  function routeDir(path: string): string {
    const shell = join(appDir, "(admin)", path);
    return existsSync(shell) ? shell : join(appDir, path);
  }

  /** Every source file of a page, its sub-routes (`[id]`) excluded. */
  function pageSources(dir: string): string {
    return readdirSync(dir, { withFileTypes: true, recursive: true })
      .filter((e) => /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name))
      .map((e) => join(e.parentPath, e.name))
      .filter((f) => !f.slice(dir.length).includes("["))
      .map((f) => readFileSync(f, "utf8"))
      .join("\n");
  }

  it("names only real console routes: a nav page or a signed-in/public one", () => {
    const unknown = pages
      .filter(
        ([, p]) =>
          !navByHref.has(p.path) &&
          !(
            routeAccess(p.path) !== "admin" &&
            existsSync(join(routeDir(p.path), "page.tsx"))
          )
      )
      .map(([id]) => id);
    expect(unknown).toEqual([]);
  });

  it("never marks a page a member would be refused as a member page", () => {
    const wrong = pages
      .filter(([, p]) => {
        const nav = navByHref.get(p.path);
        return nav
          ? nav.audience !== p.audience
          : p.audience === "admin" || routeAccess(p.path) === "admin";
      })
      .map(([id]) => id);
    expect(wrong).toEqual([]);
  });

  it("sends ?focus= only to pages that receive it, spelled like navHref", () => {
    for (const [id, p] of pages) {
      const reads = /useFocusRow\(|get\("focus"\)/.test(
        pageSources(routeDir(p.path))
      );
      expect(reads, `${id} focus`).toBe(p.focus);
      const nav = navByHref.get(p.path);
      if (p.focus && nav) {
        expect(
          consolePath({ page: id, focus: "a b/c" } as ConsoleTarget),
          id
        ).toBe(navHref(nav.id as NavId, { focus: "a b/c" }));
      }
    }
  });

  it("sends ?type= only with views Review reads", () => {
    expect(pageSources(routeDir(CONSOLE_PAGES.review.path))).toMatch(
      /get\("type"\)/
    );
    const unread = CONSOLE_REVIEW_TYPES.filter(
      (t) => !REVIEW_FILTERS.includes(t)
    );
    expect(unread).toEqual([]);
    expect(
      consolePath({ page: "review", type: "access", focus: "iss 1" })
    ).toBe(pendingIssuerHref("iss 1"));
  });

  it("opens every grid card's own page, gated as an admin page", () => {
    // The Spaces, Projects and Kinds grids (decision 8ec6b558) link each
    // card to its thing's page by path: a missing page is a dead card, one
    // outside the admin tier shows an admin read to members.
    const doors = [
      [navHref("spaces"), "[id]"],
      [navHref("projects"), "[id]"],
      [navHref("kinds"), "[slug]"],
    ] as const;
    for (const [list, param] of doors) {
      expect(existsSync(join(appDir, "(admin)", list, "page.tsx")), list).toBe(
        true
      );
      expect(
        existsSync(join(appDir, "(admin)", list, param, "page.tsx")),
        `${list}/${param}`
      ).toBe(true);
      expect(routeAccess(`${list}/x`), list).toBe("admin");
    }
  });

  it("addresses object pages the way the console does", () => {
    expect(consolePath({ page: "computer", id: "m 1" })).toBe(
      computerHref("m 1")
    );
    expect(consolePath({ page: "agent", id: "a 1" })).toBe(agentHref("a 1"));
    expect(existsSync(join(appDir, "(admin)/agents/[id]/page.tsx"))).toBe(true);
    expect(consolePath({ page: "space", id: "w 1" })).toBe(
      `${navHref("spaces")}/w%201`
    );
    expect(existsSync(join(appDir, "(admin)/workspaces/[id]/page.tsx"))).toBe(
      true
    );
    expect([...CONSOLE_APP_VIAS]).toEqual([...APP_VIAS]);
    for (const via of APP_VIAS) {
      expect(consolePath({ page: "application", via, id: "a/1" })).toBe(
        appHref(via, "a/1")
      );
    }
    expect(existsSync(join(appDir, "(admin)/devices/[id]/page.tsx"))).toBe(
      true
    );
    // A member's own computer: gated by its address, so a member is never
    // refused though the page sits in the console shell.
    const mine = consolePath({ page: "myComputer", id: "m 1" });
    expect(mine).toBe("/my-devices/m%201");
    expect(routeAccess(mine as string)).not.toBe("admin");
    expect(existsSync(join(appDir, "(admin)/my-devices/[id]/page.tsx"))).toBe(
      true
    );
    expect(
      existsSync(join(appDir, "(admin)/applications/[via]/[id]/page.tsx"))
    ).toBe(true);
    const request = consolePath({ page: "connectionRequest", id: "r1" });
    expect(request).toBe("/connection-requests/r1");
    expect(isSelfService(request as string)).toBe(true);
    expect(
      existsSync(join(appDir, "connection-requests/[requestId]/page.tsx"))
    ).toBe(true);
    // A request to widen a key (Access P3): its owner decides it, admin or not.
    const widen = consolePath({ page: "accessRequest", id: "r1" });
    expect(widen).toBe("/access/requests/r1");
    expect(isSelfService(widen as string)).toBe(true);
    expect(existsSync(join(appDir, "access/requests/[id]/page.tsx"))).toBe(
      true
    );
  });
});
