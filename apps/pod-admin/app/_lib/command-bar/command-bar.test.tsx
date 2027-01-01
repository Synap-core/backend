/**
 * The ONE command bar (⌘K) for every signed-in page (`command-bar.tsx`): who
 * gets it, with which role, that it is mounted once above both route groups
 * (the console and `/open`), and that focus goes back where it was.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ConsoleRole } from "../../../lib/route-policy";
import { isSelfService, routeAccess } from "../../../lib/route-policy";
import {
  pageResults,
  reachableSearchCategories,
} from "../../(admin)/components/search-modal";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import {
  CommandBarProvider,
  useCommandBar,
  type CommandBarSlotProps,
} from "./command-bar";
import {
  commandBarEnabled,
  commandBarRole,
  handedQuery,
  returnFocus,
} from "./command-bar-model";

/** Stands in for the palette: what it was handed, and what it would search. */
function ProbeBar({ isOpen }: CommandBarSlotProps) {
  const role = useConsoleRole();
  return (
    <span
      data-bar="1"
      data-open={String(isOpen)}
      data-role={role}
      data-searches={reachableSearchCategories(role).join(",")}
    />
  );
}

function Trigger() {
  return <span data-trigger={useCommandBar() ? "on" : "off"} />;
}

function draw(signedIn: boolean, role: ConsoleRole): string {
  return renderToStaticMarkup(
    <CommandBarProvider
      signedIn={signedIn}
      role={role}
      initialOpen
      bar={(p) => <ProbeBar {...p} />}
    >
      <Trigger />
    </CommandBarProvider>
  );
}

// Spaces and Members are member pages since Lane M: a member searches their
// own spaces (`workspaces.list`) and the people of their spaces
// (`listPodMembers`), never the admin reads.
const ADMIN_DOORS = ["agent", "computer", "issuer", "api-key", "audit"];

describe("who gets the bar", () => {
  it("a member on an /open page (or a reader the pod gave no role) gets it, searching only what a member may open", () => {
    // `/open/*` is signed-in self-service: where the pod gave no role the
    // proxy stamps none, which `parseConsoleRole` reads as member.
    expect(routeAccess("/open/entity/e1")).toBe("signed-in");
    expect(isSelfService("/open/entity/e1")).toBe(true);
    const out = draw(true, "member");
    expect(out).toContain('data-bar="1"');
    expect(out).toContain('data-open="true"');
    expect(out).toContain('data-role="member"');
    expect(out).toContain('data-trigger="on"');
    const searches = /data-searches="([^"]*)"/.exec(out)![1]!.split(",");
    expect(searches).toContain("proposal");
    expect(searches).toEqual(expect.arrayContaining(["workspace", "person"]));
    for (const door of ADMIN_DOORS) expect(searches).not.toContain(door);
  });

  it("an admin gets the admin bar", () => {
    const out = draw(true, "admin");
    expect(out).toContain('data-role="admin"');
    const searches = /data-searches="([^"]*)"/.exec(out)![1]!.split(",");
    expect(searches).toEqual(expect.arrayContaining(["person", "audit"]));
  });

  it("a signed-out reader gets no bar and no trigger (no listener, no request)", () => {
    const out = draw(false, "member");
    expect(out).not.toContain("data-bar");
    expect(out).toContain('data-trigger="off"');
  });

  it("a shell's report counts as signed in, and its role wins over the proxy's", () => {
    expect(commandBarEnabled(false, null)).toBe(false);
    expect(commandBarEnabled(true, null)).toBe(true);
    expect(commandBarEnabled(false, "member")).toBe(true);
    // The page the reader is on now shows the member console.
    expect(commandBarRole("admin", "member")).toBe("member");
    // The page they are on now shows the admin one.
    expect(commandBarRole("member", "admin")).toBe("admin");
    expect(commandBarRole("member", null)).toBe("member");
  });
});

describe("the fallback bar finds the pod's own pages", () => {
  const pages = [
    {
      id: "settings:renderers",
      title: "Renderers",
      path: "/settings/renderers",
      subtitle: "Settings",
      keywords: ["Settings"],
    },
    { id: "section:data", title: "Data", path: "/data" },
  ];
  const found = (words: string) => pageResults(pages, words).map((r) => r.href);

  it("by their name or where they belong, and none before words are typed", () => {
    expect(found("renderers")).toEqual(["/settings/renderers"]);
    expect(found("settings")).toEqual(["/settings/renderers"]);
    expect(found("  ")).toEqual([]);
  });
});

describe("what the bar opens on", () => {
  it("the words handed over (Home's pill), and nothing else: the chord and a press open it empty", () => {
    expect(handedQuery("crm")).toBe("crm");
    expect(handedQuery(undefined)).toBe("");
    expect(handedQuery({ type: "click" })).toBe("");
  });

  it("the provider hands the bar what `open` was given, through that rule", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./command-bar.tsx", import.meta.url)),
      "utf8"
    );
    expect(src).toContain("setInitialQuery(handedQuery(query))");
    expect(src).toContain(
      "bar({ isOpen, onClose: close, initialQuery, onWords })"
    );
  });
});

describe("focus goes back where it was", () => {
  it("to the element, an iframe included (the reader is back in the frame)", () => {
    const iframe = { isConnected: true, focus: vi.fn() };
    expect(returnFocus(iframe)).toBe(true);
    expect(iframe.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("nowhere when it left the page, or there was none", () => {
    const gone = { isConnected: false, focus: vi.fn() };
    expect(returnFocus(gone)).toBe(false);
    expect(gone.focus).not.toHaveBeenCalled();
    expect(returnFocus(null)).toBe(false);
  });
});

/** Every non-test source of the app, derived. */
const APP_ROOT = fileURLToPath(new URL("../../", import.meta.url));
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
      out.push(relative(APP_ROOT, path));
  }
  return out;
}

describe("mounted once, above both route groups", () => {
  const files = sources(APP_ROOT);
  const rendering = (tag: string) =>
    files.filter((f) =>
      new RegExp(`<${tag}\\b`).test(readFileSync(join(APP_ROOT, f), "utf8"))
    );

  it("scans the whole app (non-vacuous)", () => {
    expect(files.length).toBeGreaterThan(200);
    expect(files).toContain("(admin)/components/admin-shell.tsx");
    expect(files).toContain("open/[type]/[id]/page.tsx");
  });

  /** Files that draw `tag`, or import it to draw (a default component prop). */
  const using = (tag: string) =>
    files.filter((f) => {
      const text = readFileSync(join(APP_ROOT, f), "utf8");
      return (
        new RegExp(`<${tag}\\b`).test(text) ||
        new RegExp(`import\\s*\\{[^}]*\\b${tag}\\b[^}]*\\}\\s*from`).test(text)
      );
    });

  it("the palette is drawn by the bar alone, and the bar by the root providers alone", () => {
    // The resolved bar (frame contract 22) draws pod admin's own palette
    // or the renderer cell's warm frame (each its default `Builtin` /
    // `Frame`); the bar alone draws it.
    expect(using("SearchModal")).toEqual([
      "_lib/command-bar/resolved-command-bar.tsx",
    ]);
    expect(using("CommandBarFrame")).toEqual([
      "_lib/command-bar/resolved-command-bar.tsx",
    ]);
    expect(rendering("ResolvedCommandBar")).toEqual([
      "_lib/command-bar/command-bar.tsx",
    ]);
    expect(rendering("CommandBarProvider")).toEqual(["providers.tsx"]);
    // The root layout (every route, `/open` included) wraps every page in it.
    expect(rendering("Providers")).toEqual(["layout.tsx"]);
  });

  it("no shell keeps a ⌘K listener of its own", () => {
    const own = files.filter((f) => {
      const text = readFileSync(join(APP_ROOT, f), "utf8");
      return (
        f !== "_lib/command-bar/command-bar.tsx" &&
        /addEventListener\(\s*"keydown"/.test(text) &&
        /e\.key === "k"|isCommandBarChord/.test(text)
      );
    });
    expect(own).toEqual([]);
  });

  it("the /open page tells the bar the role the pod answered it", () => {
    expect(rendering("CommandBarRole")).toEqual(["open/[type]/[id]/page.tsx"]);
  });
});
