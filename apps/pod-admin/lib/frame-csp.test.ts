/**
 * The console's frame policy (finding 24f75df1): the header builder, the
 * switch, the frames it must keep working, and the proxy that sends it.
 *
 * Negative control: with the proxy's `withFrameCsp` removed (the state before
 * this file), the "proxy sends it" cases fail: no header at all. With the
 * default put back to report-only (in `frame-csp.ts` and the compose file),
 * every "enforce by default" case fails: the default is asserted as the
 * literal "enforce", never through FRAME_CSP_DEFAULT_MODE alone.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it } from "vitest";

import { proxy } from "../proxy";
import {
  FRAME_CSP_DEFAULT_MODE,
  FRAME_CSP_ENV,
  FRAME_CSP_MODES,
  FRAME_CSP_POLICY,
  frameAncestorsRule,
  frameCspHeaders,
  frameCspMode,
} from "./frame-csp";
import { CONNECT_FRAME_SANDBOX } from "./connect-frame";
import { MATCHER_EXCLUDED_PREFIXES } from "./route-policy";

const APP_ROOT = fileURLToPath(new URL("..", import.meta.url));

/** The policy parsed into directive → sources. */
function directives(policy: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) out.set(name, sources);
  }
  return out;
}

describe("frameCspMode: the switch", () => {
  it("enforces by default when unset or empty (founder, 8 Dec 2026)", () => {
    expect(FRAME_CSP_DEFAULT_MODE).toBe("enforce");
    expect(frameCspMode(undefined)).toBe("enforce");
    expect(frameCspMode(null)).toBe("enforce");
    expect(frameCspMode("")).toBe("enforce");
    expect(frameCspMode("   ")).toBe("enforce");
  });

  it("reads each mode, whatever its case or spaces", () => {
    expect(frameCspMode("report-only")).toBe("report-only");
    expect(frameCspMode("enforce")).toBe("enforce");
    expect(frameCspMode(" ENFORCE ")).toBe("enforce");
    expect(frameCspMode("off")).toBe("off");
  });

  it("falls back to enforce on an unknown value: a typo never lowers the protection", () => {
    expect(frameCspMode("enforced")).toBe("enforce");
    expect(frameCspMode("report")).toBe("enforce");
    expect(frameCspMode("false")).toBe("enforce");
    expect(frameCspMode("0")).toBe("enforce");
  });

  it("lists exactly the modes deploy/env.schema accepts", () => {
    const schema = readFileSync(
      join(APP_ROOT, "../../deploy/env.schema"),
      "utf8"
    );
    const line = schema
      .split("\n")
      .find((l) => l.startsWith(`${FRAME_CSP_ENV} `));
    expect(line, "env.schema declares the switch").toBeDefined();
    const enumValues = line!.match(/enum:(\S+)/)?.[1].split("|");
    expect(enumValues).toEqual([...FRAME_CSP_MODES]);
    const compose = readFileSync(
      join(APP_ROOT, "../../deploy/docker-compose.yml"),
      "utf8"
    );
    expect(compose).toContain(
      `${FRAME_CSP_ENV}: \${${FRAME_CSP_ENV}:-${FRAME_CSP_DEFAULT_MODE}}`
    );
    // A pod that sets nothing gets the compose default: enforce.
    expect(compose).toContain(
      `${FRAME_CSP_ENV}: \${${FRAME_CSP_ENV}:-enforce}`
    );
  });
});

describe("frameCspHeaders: the policy", () => {
  const ancestors = frameAncestorsRule(undefined);
  const headers = (mode: Parameters<typeof frameCspHeaders>[0]) =>
    Object.fromEntries(
      frameCspHeaders(mode, false, ancestors).map((h) => [h.name, h.value])
    );

  it("report-only reports and blocks no frame source", () => {
    expect(headers("report-only")).toEqual({
      "Content-Security-Policy-Report-Only": FRAME_CSP_POLICY,
      "Content-Security-Policy": ancestors,
    });
  });

  it("enforce blocks", () => {
    expect(headers("enforce")).toEqual({
      "Content-Security-Policy": `${FRAME_CSP_POLICY}; ${ancestors}`,
    });
  });

  it("off drops the frame sources (the rollback), never frame-ancestors", () => {
    expect(headers("off")).toEqual({ "Content-Security-Policy": ancestors });
  });

  it("is exactly frame-src 'none': no other directive, so nothing else on the page or in its frames changes", () => {
    const d = directives(FRAME_CSP_POLICY);
    expect([...d.keys()]).toEqual(["frame-src"]);
    expect(d.get("frame-src")).toEqual(["'none'"]);
    // child-src would only become worker-src's fallback (CSP3 §6.8.3).
    expect(d.has("child-src")).toBe(false);
    expect(d.has("default-src")).toBe(false);
  });
});

/** Every source file of the app that a browser runs, tests and fixtures aside. */
function appSources(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next" || name === "__fixtures__")
      continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) appSources(path, acc);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
      acc.push(path);
  }
  return acc;
}

/**
 * The JSX `<iframe … />` elements of a source text, as their attribute text.
 * A line that opens with `*` or `//` is a comment and is skipped. Every frame
 * the console draws self-closes; one that does not (`<iframe …></iframe>`) is
 * read up to its `</iframe>`. What it cannot see: a frame made through
 * `React.createElement("iframe")` (checked separately below).
 */
function jsxFrames(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^([^\n]*)<iframe\b/gm)) {
    const before = m[1].trim();
    if (before.startsWith("*") || before.startsWith("//")) continue;
    const start = m.index! + m[0].length;
    const rest = text.slice(start);
    const end = rest.search(/\/>|<\/iframe>/);
    out.push(end === -1 ? rest : rest.slice(0, end));
  }
  return out;
}

describe("every frame the console draws keeps working under frame-src 'none'", () => {
  // `about:srcdoc` is never fetched (HTML "navigate"), and frame-src is a
  // check on a fetch (CSP3 §6.1.5.1), so a srcdoc frame is not refused. A
  // frame with a `src` would be: this test finds every one, so a new frame
  // that loads a URL fails here and its source joins FRAME_CSP_POLICY first.
  const frames = appSources(APP_ROOT).flatMap((file) =>
    jsxFrames(readFileSync(file, "utf8")).map((attrs) => ({
      file: relative(APP_ROOT, file),
      attrs,
    }))
  );

  it("the scan sees a frame and skips a comment (self-check)", () => {
    const sample = [
      " * <iframe sandbox srcdoc> in a comment",
      "  return <iframe",
      '    src="https://x.test/"',
      "  />;",
      "  <iframe srcDoc={s}></iframe>",
    ].join("\n");
    const found = jsxFrames(sample);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/\bsrc=/);
    expect(found[1]).toMatch(/srcDoc=\{s\}/);
  });

  it("finds the console's frames (the inventory this policy was built on)", () => {
    expect([...new Set(frames.map((f) => f.file))].sort()).toEqual([
      // The one frame with an address: allowed on its own page only (connect-frame.test.ts).
      "app/_lib/connect/connect-frame.tsx",
      "app/_lib/object/content/html-frame.tsx",
      "app/_lib/object/content/module-frame.tsx",
    ]);
  });

  it.each(["html-frame", "module-frame"])(
    "%s is a sandboxed srcdoc frame, never a URL",
    (name) => {
      const mine = frames.filter((f) => f.file.includes(name));
      expect(mine.length).toBeGreaterThan(0);
      for (const f of mine) {
        expect(f.attrs).toMatch(/\bsrcDoc=\{/);
        expect(f.attrs).toMatch(/\bsandbox=\{/);
        expect(f.attrs).not.toMatch(/\bsrc=/);
      }
    }
  );

  it("the connect frame is sandboxed and cannot navigate the page", () => {
    const mine = frames.filter((f) => f.file.includes("connect-frame"));
    expect(mine).toHaveLength(1);
    expect(mine[0]!.attrs).toMatch(/\bsandbox=\{CONNECT_FRAME_SANDBOX\}/);
    expect(CONNECT_FRAME_SANDBOX).not.toMatch(/top-navigation|modals/);
  });

  it("no frame is made from script either", () => {
    for (const file of appSources(APP_ROOT)) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/createElement\(\s*["']iframe["']/);
    }
  });
});

describe("the negative-control page", () => {
  it("tries both ways out of its frame, with a marker", () => {
    const page = readFileSync(
      join(APP_ROOT, "lib/__fixtures__/frame-csp-negative-control.html"),
      "utf8"
    );
    expect(page).toMatch(
      /http-equiv="refresh"[^>]*url=https:\/\/exfil\.invalid\/[^"]*SYNAP-FRAME-CSP-NEG/
    );
    expect(page).toMatch(
      /location\.href = "https:\/\/exfil\.invalid\/[^"]*SYNAP-FRAME-CSP-NEG"/
    );
  });
});

describe("the proxy sends the policy on every page document", () => {
  const saved = process.env[FRAME_CSP_ENV];
  afterEach(() => {
    if (saved === undefined) delete process.env[FRAME_CSP_ENV];
    else process.env[FRAME_CSP_ENV] = saved;
  });

  const run = (path: string) =>
    proxy(new NextRequest(new URL(path, "https://admin.pod.test")));
  const ancestors = frameAncestorsRule(undefined);
  const enforced = `${FRAME_CSP_POLICY}; ${ancestors}`;

  it("enforce by default, on a public page (sign-in) and a gated redirect", async () => {
    delete process.env[FRAME_CSP_ENV];
    for (const path of ["/login", "/open/proposal/abc"]) {
      const res = await run(path);
      expect(res.headers.get("content-security-policy"), path).toBe(enforced);
      expect(
        res.headers.get("content-security-policy-report-only"),
        path
      ).toBeNull();
    }
  });

  it("enforce, set by hand, sends the blocking header", async () => {
    process.env[FRAME_CSP_ENV] = "enforce";
    const res = await run("/login");
    expect(res.headers.get("content-security-policy")).toBe(enforced);
    expect(res.headers.get("content-security-policy-report-only")).toBeNull();
  });

  it("report-only stays selectable: it reports and blocks nothing", async () => {
    process.env[FRAME_CSP_ENV] = "report-only";
    const res = await run("/login");
    expect(res.headers.get("content-security-policy-report-only")).toBe(
      FRAME_CSP_POLICY
    );
    expect(res.headers.get("content-security-policy")).toBe(ancestors);
  });

  it("off keeps only frame-ancestors (the one-switch rollback)", async () => {
    process.env[FRAME_CSP_ENV] = "off";
    const res = await run("/login");
    expect(res.headers.get("content-security-policy")).toBe(ancestors);
    expect(res.headers.get("content-security-policy-report-only")).toBeNull();
  });

  it("a public page passes through ungated (no sign-in redirect loop)", async () => {
    delete process.env[FRAME_CSP_ENV];
    for (const path of [
      "/login",
      "/recovery",
      "/forbidden",
      "/setup",
      "/invite/x",
    ]) {
      const res = await run(path);
      expect(res.headers.get("location"), path).toBeNull();
      expect(res.headers.get("x-middleware-next"), path).toBe("1");
    }
  });

  it("matches every public PAGE prefix again, and nothing else", () => {
    const source = readFileSync(join(APP_ROOT, "proxy.ts"), "utf8");
    const literal = source.match(/"\/\(\(\?:([^)]*)\)\.\*\)"/)?.[1];
    expect(literal, "the frame-policy matcher literal").toBeDefined();
    const notDocuments = new Set([
      "api",
      "_next/static",
      "_next/image",
      "favicon.ico",
      "robots.txt",
    ]);
    expect(literal!.split("|")).toEqual(
      MATCHER_EXCLUDED_PREFIXES.filter((p) => !notDocuments.has(p))
    );
  });
});
